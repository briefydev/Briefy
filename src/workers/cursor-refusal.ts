// Cursor out of quota (task row 53), heard where a Cursor room can hear it: in the vendor's answer, as the daemon's
// forwarder carries it (`login-mask.ts`). Cursor itself has no words of its own for it — its screen draws the
// server's title over its detail ("Error: <title>", 2026.09.28 `error-display.ts`), its `stop` hook says only
// `status: "error"` — but the server's code is Cursor's own: the `aiserver.v1.ErrorDetails` a Connect error carries,
// which Cursor reads for its ActionRequiredError ('upgrade'). Read from 2026.09.28 and run through this forwarder
// against a stand-in (2026-10-03, no model called): the agent's turn is `/agent.v1.AgentService/RunSSE`, a Connect
// stream over HTTP/1.1, and an error ends it as the stream's last frame — which Cursor asks may come compressed
// (`connect-accept-encoding: gzip,br`). The model's own words are frames before it, and are never read.
import type { IncomingHttpHeaders } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Hearing, QuotaReader } from './login-mask.js';
import { turnedAway } from './login-mask-h2.js';

/** Cursor's own codes for a plan's usage spent (2026.09.28 `ErrorDetails.Error`), by name. Not its rate limits
 *  (RATE_LIMITED and the like), which pass, nor PRO_USER_ONLY, a model only a plan has — though Cursor asks an upgrade
 *  for each. */
const FREE_USER_USAGE_LIMIT = 9;
const PRO_USER_USAGE_LIMIT = 10;
const USAGE_LIMITS: ReadonlyMap<number, string> = new Map([
  [FREE_USER_USAGE_LIMIT, 'FREE_USER_USAGE_LIMIT'],
  [PRO_USER_USAGE_LIMIT, 'PRO_USER_USAGE_LIMIT'],
]);
const DETAILS = 'aiserver.v1.ErrorDetails';
/** Its fields read here: ErrorDetails' code and what it shows, and that one's title and detail. */
const CODE = 1;
const SHOWN = 2;
const TITLE = 1;
const DETAIL = 2;

/** A Connect frame's head — its flags, then its length — and the flags read here. */
const HEAD = 5;
const END_STREAM = 0b10;
const COMPRESSED = 0b01;
/** A single call's error is read whole up to this: Connect's are a few hundred bytes. */
const ERROR_MAX = 65_536;

/** Protobuf's wire types as ErrorDetails is made of them — a varint, or bytes with a length — and the fixed widths of
 *  the two others, stepped over. */
const VARINT = 0;
const LENGTH = 2;
const FIXED64 = 1;
const FIXED32 = 5;
const FIXED64_BYTES = 8;
const FIXED32_BYTES = 4;
const FIXED_BYTES: ReadonlyMap<number, number> = new Map([
  [FIXED64, FIXED64_BYTES],
  [FIXED32, FIXED32_BYTES],
]);
const PAYLOAD_BITS = 0x7f;
const MORE = 0x80;
const BASE = 128;
const WIRE = 8;

type Field = { readonly no: number; readonly value: number | Buffer; readonly next: number };

/** A varint at `at`: its value and where the next starts — or null past the end. */
const varintAt = (b: Buffer, at: number): { readonly value: number; readonly next: number } | null => {
  let value = 0;
  for (let i = at, scale = 1; i < b.length; i += 1, scale *= BASE) {
    const byte = b[i] ?? 0;
    value += (byte & PAYLOAD_BITS) * scale;
    if ((byte & MORE) === 0) return { value, next: i + 1 };
  }
  return null;
};

/** A length-delimited field's bytes, its length at `at`: the bytes, or null past the end. */
const bytesAt = (b: Buffer, no: number, at: number): Field | null => {
  const length = varintAt(b, at);
  const end = length === null ? b.length + 1 : length.next + length.value;
  return length === null || end > b.length ? null : { no, value: b.subarray(length.next, end), next: end };
};

/** The field at `at`, or null where the bytes are no message. A fixed-width one is stepped over, its value 0. */
const fieldAt = (b: Buffer, at: number): Field | null => {
  const tag = varintAt(b, at);
  if (tag === null) return null;
  const no = Math.floor(tag.value / WIRE);
  const wire = tag.value % WIRE;
  if (wire === LENGTH) return bytesAt(b, no, tag.next);
  const scalar = wire === VARINT ? varintAt(b, tag.next) : { value: 0, next: tag.next + (FIXED_BYTES.get(wire) ?? b.length) };
  return scalar === null || scalar.next > b.length ? null : { no, value: scalar.value, next: scalar.next };
};

/** A message's fields, each number's last value, or null for bytes that are no message. */
const fieldsOf = (b: Buffer): ReadonlyMap<number, number | Buffer> | null => {
  const fields = new Map<number, number | Buffer>();
  for (let at = 0; at < b.length; ) {
    const field = fieldAt(b, at);
    if (field === null) return null;
    fields.set(field.no, field.value);
    at = field.next;
  }
  return fields;
};

/** The text a message's field holds, '' where it holds none. */
const textOf = (fields: ReadonlyMap<number, number | Buffer> | null, no: number): string => {
  const value = fields?.get(no);
  return Buffer.isBuffer(value) ? value.toString('utf8') : '';
};

/** A usage limit in one of a Connect error's details, in Cursor's words — its title and detail, joined as it joins them
 *  for its error, else the error's own message, else the code's name — or null. */
const limitIn = (detail: unknown, message: string): string | null => {
  if (!isObject(detail) || detail['type'] !== DETAILS || typeof detail['value'] !== 'string') return null;
  const error = fieldsOf(Buffer.from(detail['value'], 'base64'));
  const code = USAGE_LIMITS.get(Number(error?.get(CODE)));
  if (code === undefined) return null;
  const custom = error?.get(SHOWN);
  const shown = Buffer.isBuffer(custom) ? fieldsOf(custom) : null;
  const words = [textOf(shown, TITLE), textOf(shown, DETAIL)].filter((w) => w !== '').join(' ');
  return [words, message, code].find((w) => w !== '') ?? code;
};

/** A Connect error's usage limit (`{ code, message, details }`), or null. */
const errorLimit = (error: unknown): string | null => {
  if (!isObject(error) || !Array.isArray(error['details'])) return null;
  const message = typeof error['message'] === 'string' ? error['message'] : '';
  return error['details'].reduce<string | null>((found, detail) => found ?? limitIn(detail, message), null);
};

/** JSON in bytes sent under `encoding` — gzip and brotli opened, as Cursor accepts them — or null. */
const jsonOf = (bytes: Buffer, encoding: string): unknown => {
  const read = attempt((): unknown => JSON.parse((encoding === 'gzip' ? gunzipSync(bytes) : encoding === 'br' ? brotliDecompressSync(bytes) : bytes).toString('utf8')));
  return read.ok ? read.value : null;
};

const encodingOf = (headers: IncomingHttpHeaders, name: string): string => String(headers[name] ?? 'identity');

/** The agent's stream heard as it passes: each frame counted past — the model's words never kept — but the stream's
 *  end, whose error is read. */
const streamHearing = (encoding: string): Hearing => {
  let pending = Buffer.alloc(0);
  let ending: { readonly flags: number; readonly body: Buffer } | null = null;
  return {
    chunk: (bytes) => {
      pending = Buffer.concat([pending, bytes]);
      while (pending.length >= HEAD && pending.length >= HEAD + pending.readUInt32BE(1)) {
        const size = HEAD + pending.readUInt32BE(1);
        const flags = pending[0] ?? 0;
        if ((flags & END_STREAM) !== 0) ending = { flags, body: Buffer.from(pending.subarray(HEAD, size)) };
        pending = pending.subarray(size);
      }
    },
    end: () => {
      if (ending === null) return null;
      const end = jsonOf(ending.body, (ending.flags & COMPRESSED) === 0 ? 'identity' : encoding);
      return isObject(end) ? errorLimit(end['error']) : null;
    },
  };
};

/** A single call's error heard whole: its body, kept up to `ERROR_MAX`. */
const errorHearing = (encoding: string): Hearing => {
  const kept: Buffer[] = [];
  let size = 0;
  return {
    chunk: (bytes) => {
      size += bytes.length;
      if (size <= ERROR_MAX) kept.push(bytes);
    },
    end: () => (size > ERROR_MAX ? null : errorLimit(jsonOf(Buffer.concat(kept), encoding))),
  };
};

/** Cursor's answers as the forwarder hears them for a usage limit: a Connect stream's end, or a single call's error. */
export const usageLimitIn: QuotaReader = (answer) => {
  const type = answer.headers['content-type'] ?? '';
  if (type.startsWith('application/connect+')) return streamHearing(encodingOf(answer.headers, 'connect-content-encoding'));
  return turnedAway(answer.statusCode ?? 0) && type.startsWith('application/json') ? errorHearing(encodingOf(answer.headers, 'content-encoding')) : null;
};
