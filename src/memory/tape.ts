// A finished task's sealed stream — its tape — as bytes and lines (`store-events.ts`): made, fingerprinted and read back
// here, with nothing of the store in it, so the jobs thread can do the work (scale step 1, design 4.1: "never on the
// main loop: sealing or decoding tapes") while the daemon alone reads and writes the rows.
import { createHash } from 'node:crypto';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

/** A sealed line, its seq and type read without trusting its shape. */
export type Line = { readonly line: string; readonly seq: number; readonly type: string };

const lineOf = (line: string): Line => {
  const v: unknown = JSON.parse(line);
  const o = typeof v === 'object' && v !== null ? v : {};
  return { line, seq: 'seq' in o && typeof o.seq === 'number' ? o.seq : Number.NaN, type: 'type' in o && typeof o.type === 'string' ? o.type : '' };
};

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A tape as kept: its bytes and the fingerprint of what they hold. */
export type TapeBytes = { readonly body: Uint8Array; readonly hash: string };

/** The tape's lines, checked against the fingerprint it was sealed with. */
export const linesOf = (tape: TapeBytes, taskId: string): readonly string[] => {
  const text = zstdDecompressSync(tape.body).toString('utf8');
  if (sha256(text) !== tape.hash) throw new Error(`#${taskId}'s sealed log does not match the fingerprint it was sealed with — it changed after it was sealed`);
  return text === '' ? [] : text.split('\n');
};

/** A tape made of what it held and the rows moving in — none is in both, a seal deletes what it moved — in seq order:
 *  the stable sort keeps a fixture's equal seqs in the order they were written. */
export const tapeOf = (had: readonly string[], moving: readonly string[]): TapeBytes & { readonly events: number } => {
  const lines = [...had, ...moving].map(lineOf).sort((a, b) => a.seq - b.seq).map((l) => l.line);
  const text = lines.join('\n');
  return { body: zstdCompressSync(Buffer.from(text, 'utf8')), hash: sha256(text), events: lines.length };
};

/** A tape read back as lines, each with its seq and type: what a page of it is read from. */
export const decoded = (tape: TapeBytes, taskId: string): readonly Line[] => linesOf(tape, taskId).map(lineOf);
