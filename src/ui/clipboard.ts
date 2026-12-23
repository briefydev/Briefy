// The picture on this machine's clipboard, read only when a key asks for it (`engine/draft-files.ts`), and never its
// text: what was copied last may be a password. Read by what the machine has, nothing installed for it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Clipped } from './client.js';

/** Runs a program and answers with what it wrote; one that is missing or fails throws. */
export type RunClip = (argv: readonly [string, ...string[]]) => Promise<Buffer>;

type Way = { readonly argv: readonly [string, ...string[]]; readonly read: (out: Buffer) => Buffer };
const PNG = 'image/png';
/** AppleScript writes data as `«data PNGf89504E47…»`. */
const HEX = /«data PNGf([0-9A-F]+)»/u;
const asIs = (out: Buffer): Buffer => out;
const WAYS: Readonly<Record<string, readonly Way[]>> = {
  darwin: [{ argv: ['/usr/bin/osascript', '-e', 'the clipboard as «class PNGf»'], read: (out) => Buffer.from(HEX.exec(out.toString('utf8'))?.[1] ?? '', 'hex') }],
  linux: [
    { argv: ['wl-paste', '--type', PNG], read: asIs },
    { argv: ['xclip', '-selection', 'clipboard', '-t', PNG, '-o'], read: asIs },
  ],
};

const RUN = { timeout: 10_000, killSignal: 'SIGKILL', maxBuffer: 64_000_000 } as const;
const programs: RunClip = async ([cmd, ...args]) => (await promisify(execFile)(cmd, args, { ...RUN, encoding: 'buffer' })).stdout;

const STARTS = Buffer.from('89504e47', 'hex');
const NONE = 'no picture on the clipboard';
/** Why a program gave no picture, null where it is not on this machine at all. */
const whyNot = (cause: unknown): string | null => {
  const { code, killed } = isObject(cause) ? cause : {};
  if (code === 'ENOENT') return null;
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'the picture on the clipboard is too large to paste';
  return killed === true ? 'the clipboard did not answer in time' : NONE;
};

/** What one way gives: the picture, why there is none, or null where its program is not here. */
const through = async (way: Way, run: RunClip): Promise<Clipped | null> => {
  const out = await tryCatch(() => run(way.argv));
  const png = out.ok ? way.read(out.value) : Buffer.alloc(0);
  if (png.subarray(0, STARTS.length).equals(STARTS)) return { kind: 'picture', png };
  const why = out.ok ? NONE : whyNot(out.error);
  return why === null ? null : { kind: 'none', why };
};

/** The first way this machine has that gives a picture; else why there is none. */
export const clippedPicture = async (o: { readonly platform?: string; readonly run?: RunClip } = {}): Promise<Clipped> => {
  let none: Clipped | null = null;
  for (const way of WAYS[o.platform ?? process.platform] ?? []) {
    const got = await through(way, o.run ?? programs);
    if (got?.kind === 'picture') return got;
    none ??= got;
  }
  return none ?? { kind: 'none', why: 'Briefy has no way to read a picture off the clipboard here: save it to a file and drop that' };
};
