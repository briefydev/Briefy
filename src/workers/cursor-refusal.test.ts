// Cursor out of quota (task row 53), heard where its room can hear it: the daemon's forwarder, in the vendor's answer.
// The shapes are Cursor's own (2026.09.28): its agent's turn is `/agent.v1.AgentService/RunSSE`, a Connect stream an
// error ends as its last frame, with `aiserver.v1.ErrorDetails` among the error's details — and 2026.09.28 itself, run
// through this forwarder against a stand-in that ended the stream so, took it for its ActionRequiredError ('upgrade')
// and drew "Error: <title>" over the detail (2026-10-03, no model called).
import { createServer } from 'node:http';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { RoomNews } from './adapter.js';
import { claudeCodeAdapter } from './claude-code.js';
import { usageLimitIn } from './cursor-refusal.js';
import { jailedAt, rawSpawn, tempDir, until } from './fixture.js';
import { createLoginMask } from './egress-link.js';
import { type Masked } from './login-mask.js';
import { maskedRoom, portOf } from './mask-fixture.js';
import { roomDoor } from './room-door.js';
import { insideJail, onHost } from './jail-fixture.js';

/** Protobuf's varint, and one field: a varint (wire 0), or text or a message's bytes (wire 2). */
const varint = (n: number): Buffer => {
  const out: number[] = [];
  let left = n;
  while (left > 127) {
    out.push((left % 128) + 128);
    left = Math.floor(left / 128);
  }
  out.push(left);
  return Buffer.from(out);
};
const field = (no: number, value: number | string | Buffer): Buffer => {
  if (typeof value === 'number') return Buffer.concat([varint(no * 8), varint(value)]);
  const bytes = Buffer.from(value);
  return Buffer.concat([varint(no * 8 + 2), varint(bytes.length), bytes]);
};

/** Cursor's codes (`ErrorDetails.Error`): its usage limits, and what is not one. */
const FREE_USER_USAGE_LIMIT = 9;
const PRO_USER_USAGE_LIMIT = 10;
const PRO_USER_RATE_LIMIT_EXCEEDED = 8;
const PRO_USER_ONLY = 23;
const RATE_LIMITED = 50;

/** A Connect error as Cursor's server says one: its ErrorDetails — the code, then the title and detail it draws — in
 *  base64, unpadded as Connect writes it. */
const connectError = (code: number, title = 'Usage limit reached', detail = 'Upgrade to keep going'): unknown => {
  const details = Buffer.concat([field(1, code), field(2, Buffer.concat([field(1, title), field(2, detail)]))]);
  return { code: 'resource_exhausted', message: 'stand-in', details: [{ type: 'aiserver.v1.ErrorDetails', value: details.toString('base64').replace(/=+$/u, '') }] };
};

const END = 2;
const COMPRESSED = 1;
/** A Connect stream's frame: its flags, its length, its body. */
const frame = (flags: number, body: Buffer): Buffer => {
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
};
const STREAM = { 'content-type': 'application/connect+proto' };
/** The agent's stream: an answer's frame, then the end, carrying `error`. */
const stream = (error: unknown, o: { readonly zip?: (b: Buffer) => Buffer } = {}): Buffer =>
  Buffer.concat([frame(0, field(1, 'the model’s words so far')), frame(END | (o.zip === undefined ? 0 : COMPRESSED), (o.zip ?? ((b: Buffer) => b))(Buffer.from(JSON.stringify({ error }))))]);

/** What the reader says of an answer handed to it in chunks of `size` bytes. */
const heard = (answer: { readonly statusCode: number; readonly headers: Readonly<Record<string, string>> }, bytes: Buffer, size = bytes.length): string | null => {
  const hearing = usageLimitIn(answer);
  if (hearing === null) return null;
  for (let at = 0; at < bytes.length; at += size) hearing.chunk(bytes.subarray(at, at + size));
  return hearing.end();
};

describe('Cursor out of quota, in the vendor’s answer', () => {
  it('is a usage limit its agent’s stream ends on, in the title and detail it draws, however the bytes arrive', () => {
    const limit = stream(connectError(PRO_USER_USAGE_LIMIT));
    expect(heard({ statusCode: 200, headers: STREAM }, limit)).toBe('Usage limit reached Upgrade to keep going');
    expect(heard({ statusCode: 200, headers: STREAM }, limit, 1)).toBe('Usage limit reached Upgrade to keep going');
    expect(heard({ statusCode: 200, headers: STREAM }, stream(connectError(FREE_USER_USAGE_LIMIT, 'Free plan used up', '')))).toBe('Free plan used up');
  });

  it('reads the stream’s end compressed, as Cursor asks it may be (`connect-accept-encoding: gzip,br`)', () => {
    expect(heard({ statusCode: 200, headers: { ...STREAM, 'connect-content-encoding': 'gzip' } }, stream(connectError(PRO_USER_USAGE_LIMIT), { zip: gzipSync }), 7)).toBe('Usage limit reached Upgrade to keep going');
    expect(heard({ statusCode: 200, headers: { ...STREAM, 'connect-content-encoding': 'br' } }, stream(connectError(PRO_USER_USAGE_LIMIT), { zip: brotliCompressSync }))).toBe('Usage limit reached Upgrade to keep going');
  });

  it('reads the same error answered to a single call', () => {
    expect(heard({ statusCode: 429, headers: { 'content-type': 'application/json' } }, Buffer.from(JSON.stringify(connectError(PRO_USER_USAGE_LIMIT))))).toBe('Usage limit reached Upgrade to keep going');
  });

  it('is never a throttle, a model only a plan has, the model’s own words, or an answer that went well', () => {
    for (const code of [RATE_LIMITED, PRO_USER_RATE_LIMIT_EXCEEDED, PRO_USER_ONLY]) expect(heard({ statusCode: 200, headers: STREAM }, stream(connectError(code)))).toBeNull();
    // The words the model streams are a frame like any other, never the stream's end — whatever they say.
    expect(heard({ statusCode: 200, headers: STREAM }, frame(0, Buffer.from(JSON.stringify({ error: connectError(PRO_USER_USAGE_LIMIT) }))))).toBeNull();
    expect(heard({ statusCode: 200, headers: STREAM }, frame(END, Buffer.from('{}')))).toBeNull();
    expect(heard({ statusCode: 200, headers: STREAM }, frame(END, Buffer.from('{"error":{"code":"resource_exhausted","details":[{"type":"aiserver.v1.ErrorDetails","value":"!!"}]}}')))).toBeNull();
    expect(heard({ statusCode: 200, headers: { 'content-type': 'application/json' } }, Buffer.from(JSON.stringify(connectError(PRO_USER_USAGE_LIMIT))))).toBeNull();
    expect(usageLimitIn({ statusCode: 200, headers: { 'content-type': 'application/proto' } })).toBeNull();
  });
});

/** A stand-in for Cursor's API that ends the agent's stream on `answer`. */
const vendor = async (answer: Buffer): Promise<number> => portOf(createServer((req, res) => {
  req.resume();
  req.on('end', () => res.writeHead(200, STREAM).end(answer));
}));

/** The agent's call through the forwarder, on the room's placeholder: the bytes the room was answered with. */
const run = async (m: Masked): Promise<Buffer> => {
  const res = await fetch(`${m.url}/agent.v1.AgentService/RunSSE`, { method: 'POST', headers: { authorization: `Bearer ${m.placeholder}`, ...STREAM } });
  return Buffer.from(await res.arrayBuffer());
};

describe.skipIf(insideJail())('a usage limit, heard by the forwarder', () => {
  it('is told to the room whose login carried the call, once, and the room is answered untouched', async () => {
    const answer = stream(connectError(PRO_USER_USAGE_LIMIT));
    const port = await vendor(answer);
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port, secure: false }, paths: { allow: ['/agent.v1.'] }, quota: 'cursor' }, 'the-real-token');
    const said: string[] = [];
    const off = m.heard?.((words) => said.push(words));
    expect(await run(m)).toEqual(answer);
    expect(said).toEqual(['Usage limit reached Upgrade to keep going']);
    // A room that stopped listening — closed — is told nothing more.
    off?.();
    await run(m);
    expect(said).toHaveLength(1);
  });

  it('is never listened for where the forwarder reads no refusal', async () => {
    const port = await vendor(stream(connectError(PRO_USER_USAGE_LIMIT)));
    expect((await maskedRoom({ upstream: { host: '127.0.0.1', port, secure: false } }, 'the-real-token')).heard).toBeUndefined();
  });
});

describe('a room whose login hears its vendor', () => {
  onHost('is told by its door that its CLI is out of quota, in the vendor’s words', async () => {
    const port = await vendor(stream(connectError(FREE_USER_USAGE_LIMIT, 'Out of free usage', 'Pick a plan')));
    const masks = createLoginMask({ upstream: { host: '127.0.0.1', port, secure: false }, paths: { allow: ['/agent.v1.'] }, quota: 'cursor' });
    await masks.ready();
    // The door's own: a program that waits, and the masked login it hands the room — a CLI would be told it in its env.
    const given: { masked: Masked | null } = { masked: null };
    const door = roomDoor({ ends: [], cli: 'node', versions: { oldest: '0', proven: '0' }, update: '', home: (r) => { given.masked = r.masked; return {}; }, args: () => ['-e', 'setTimeout(()=>{},20000)'], titles: null, floor: 'deny', masked: { masks, real: () => () => Promise.resolve('the-real-token') } })(claudeCodeAdapter.capability);
    const cwd = await tempDir();
    const news: RoomNews[] = [];
    const room = door.open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: await tempDir(), jail: jailedAt(cwd) }, { session: '', resume: false, cli: { file: process.execPath, version: '0', note: '' }, told: (n) => { news.push(n); return undefined; }, token: 'sealed' });
    if (given.masked === null) throw new Error('the door masked no login');
    await run(given.masked);
    expect(await until(() => news.some((n) => n.kind === 'refused'), 5000)).toBe(true);
    expect(news.filter((n) => n.kind === 'refused')).toEqual([{ kind: 'refused', words: 'Out of free usage Pick a plan' }]);
    await room.close();
  });
});
