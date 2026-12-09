// Keys through the input trace's own writer and reader (T62, `trace.ts`): a test that drives the client with
// PgUp should drive it with the bytes a terminal really sent, and the trace is where this project keeps those
// bytes — the owner's own gestures live under `evals/e77/traces` as permanent cases. Writing the chunks and
// reading them back is the round trip, so a case cannot quietly assert a string that merely looks like a key.
//
// The file is written into a scratch directory and taken away inside the call: nothing to clean up afterwards,
// and no `afterEach` in every test that wants one.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInputTrace, parseTrace } from './trace.js';

/** The terminal the header names; nothing here reads it back, and a trace has to have one. */
const SIZE = { cols: 120, rows: 40 };
const TRACE_AT = new Date('2026-09-23T00:00:00.000Z');
/** How far apart the chunks are stamped: a settle each, so no two of them ever read as one gesture. */
const APART_MS = 60;
const NS_PER_MS = 1_000_000;
const APART_NS = BigInt(APART_MS) * BigInt(NS_PER_MS);
const START = BigInt(0);

export const tracedKeys = (chunks: readonly string[]): readonly string[] => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-traced-'));
  const file = join(dir, 'input.trace');
  let clock = START;
  const trace = createInputTrace(file, { env: {}, size: SIZE, sizes: {}, now: () => clock, at: TRACE_AT });
  for (const bytes of chunks) {
    clock += APART_NS;
    trace.input(bytes);
  }
  trace.stop();
  const read = parseTrace(readFileSync(file, 'utf8'));
  rmSync(dir, { recursive: true, force: true });
  if (read === null) throw new Error('the trace did not read back');
  return read.inputs.map((i) => i.bytes);
};
