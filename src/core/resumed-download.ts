// A file fetched over a line that is slow or breaks (2026-12-16): on a Mac where the release's host gave 60 KB a second,
// the 80 MB binary met a ten-minute limit on every try, and each try began at nothing. So no clock is put on the whole
// of it. A connection ends when no byte has come for a while, the next asks on from the byte the file ends at, and only
// tries that bring nothing are counted. What came stays on disk for the next call, until its sha256 says it is not the file that was signed.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { attempt, err, ok, tryCatch, type Result } from './result.js';

const STALL_MS = 60_000;
const AGAIN_MS = 2_000;
/** Connections in a row that bring no byte, before the line is taken to be down. */
const EMPTY_TRIES = 5;
const PARTIAL_CONTENT = 206;
/** The server has nothing past the byte asked from: the file is already whole. */
const NOTHING_PAST = 416;
const NO_SUCH_FILE = 404;
const WHOLE = 100;

export type Download = { readonly url: string; readonly file: string; /** Each whole percent, as it is reached. */ readonly percent?: (p: number) => void; readonly stallMs?: number; readonly againMs?: number };

const sizeOf = async (file: string): Promise<number> => (await stat(file).catch(() => null))?.size ?? 0;

/** Aborts when `beat` was not called for `ms`. */
const stallClock = (ms: number): { readonly signal: AbortSignal; readonly beat: () => void; readonly end: () => void } => {
  const stop = new AbortController();
  const start = (): NodeJS.Timeout => setTimeout(() => { stop.abort(); }, ms);
  let timer = start();
  return { signal: stop.signal, beat: () => { clearTimeout(timer); timer = start(); }, end: () => { clearTimeout(timer); } };
};

/** A body's bytes as they come. */
async function* bytesIn(r: Response): AsyncGenerator<Uint8Array> {
  const body: AsyncIterable<Uint8Array> | null = r.body;
  if (body !== null) yield* body;
}

/** A body written on from byte `from`: whether all of it came. */
const written = async (r: Response, o: Download, from: number, beat: () => void): Promise<boolean> => {
  const length = Number(r.headers.get('content-length') ?? 0);
  const total = from + length;
  const out = await open(o.file, from === 0 ? 'w' : 'a');
  let at = from, said = -1;
  const say = (p: number): void => {
    if (p !== said) o.percent?.(p);
    said = p;
  };
  try {
    for await (const chunk of bytesIn(r)) {
      beat();
      await out.writeFile(chunk);
      at += chunk.length;
      if (length > 0) say(Math.floor((at * WHOLE) / total));
    }
  } finally {
    await out.close();
  }
  const whole = length === 0 || at >= total;
  if (whole) say(WHOLE);
  return whole;
};

/** One connection, asked on from the byte the file ends at. A server that sends the whole file anyway is written from
 *  the start. `null`: the server says there is no such file. */
const connection = async (o: Download): Promise<boolean | null> => {
  const had = await sizeOf(o.file);
  const clock = stallClock(o.stallMs ?? STALL_MS);
  try {
    const r = await fetch(o.url, { signal: clock.signal, headers: { 'accept-encoding': 'identity', ...(had === 0 ? {} : { range: `bytes=${String(had)}-` }) } });
    if (r.status === NOTHING_PAST) return true;
    if (!r.ok) return r.status === NO_SUCH_FILE ? null : false;
    return await written(r, o, r.status === PARTIAL_CONTENT ? had : 0, clock.beat);
  } finally {
    clock.end();
  }
};

/** `url` brought into `file`, on from what is already there: whether it all came. */
export const downloadOnto = async (o: Download): Promise<boolean> => {
  // A file on this machine is there or it is not.
  const tries = o.url.startsWith('file:') ? 1 : EMPTY_TRIES;
  for (let empty = 0; empty < tries;) {
    const before = await sizeOf(o.file);
    const got = await tryCatch(() => connection(o));
    if (got.ok && got.value !== false) return got.value === true;
    empty = (await sizeOf(o.file)) > before ? 0 : empty + 1;
    if (empty < tries) await pause(o.againMs ?? AGAIN_MS);
  }
  return false;
};

/** A file's sha256, or null where there is none to read. */
export const sha256Of = async (file: string): Promise<string | null> => {
  const hash = createHash('sha256');
  const read = await tryCatch(() => pipeline(createReadStream(file), hash));
  return read.ok ? hash.digest('hex') : null;
};

/** One file, kept at each of `urls`, brought into `file` from the first that gives it — the next goes on where the one
 *  before stopped — and matched to the sha256 that was signed. A file that is not that one is not kept. */
export const downloadSigned = async ({ urls, ...o }: Omit<Download, 'url'> & { readonly urls: readonly string[]; readonly sha256: string }): Promise<Result<void, string>> => {
  let came = false;
  for (const url of urls) came ||= await downloadOnto({ ...o, url });
  if (!came) return err(`did not download from ${urls.join(' or ')}`);
  const sum = String(await sha256Of(o.file));
  if (sum === o.sha256) return ok(undefined);
  await rm(o.file, { force: true });
  return err(`has the sha256 ${sum}, not the signed ${o.sha256}: nothing installed`);
};

/** The file in `folder` a download of `name` is kept in: this process's own, taken over from a process that ended
 *  mid-way, so no two write one file. */
export const partIn = async (folder: string, name: string): Promise<string> => {
  const named = (pid: string): string => join(folder, `.${name}.${pid}.download.partial`);
  const own = String(process.pid);
  await mkdir(folder, { recursive: true });
  const pids = (await readdir(folder)).flatMap((f) => (f.startsWith(`.${name}.`) ? (/\.(\d+)\.download\.partial$/u.exec(f)?.[1] ?? []) : []));
  const left = pids.includes(own) ? undefined : pids.find((pid) => !attempt(() => process.kill(Number(pid), 0)).ok);
  if (left !== undefined) await rename(named(left), named(own)).catch(() => undefined);
  return named(own);
};

/** `file` written out as a program at `to`, unpacked where it is gzipped. */
export const unpacked = (file: string, to: string, o: { readonly gzipped: boolean }): Promise<void> => {
  const out = createWriteStream(to, { mode: 0o755 });
  return o.gzipped ? pipeline(createReadStream(file), createGunzip(), out) : pipeline(createReadStream(file), out);
};
