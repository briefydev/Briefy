// Keys through the input trace's own writer and reader (T62, `trace.ts`): a test that drives the client with
// PgUp should drive it with the bytes a terminal really sent, and the trace is where this project keeps those
// bytes. Writing the chunks and
// reading them back is the round trip, so a case cannot quietly assert a string that merely looks like a key.
//
// The file is written into a scratch directory and taken away inside the call: nothing to clean up afterwards,
// and no `afterEach` in every test that wants one.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cockpitSizes, type CockpitSizes } from '../core/rpc.js';
import { attempt } from '../core/result.js';
import type { Size } from './grid.js';
import { createInputTrace, type FrameTime } from './trace.js';

// The reader: the writer's grammar (`trace.ts`), read back.

type Traced = {
  readonly header: { readonly at: string; readonly program: string; readonly term: string; readonly size: Size; readonly sizes: CockpitSizes };
  /** Every chunk, in order, `at` in microseconds from the trace's start. */
  readonly inputs: readonly { readonly at: number; readonly bytes: string }[];
  readonly frames: readonly ({ readonly at: number } & FrameTime)[];
  readonly replies: readonly { readonly at: number; readonly text: string }[];
  /** Every resize, in order: the size the terminal had from that moment on. */
  readonly resizes: readonly { readonly at: number; readonly size: Size }[];
};

const HEADER = /^# briefy input trace at=(\S+) program=("(?:[^"\\]|\\.)*") term=("(?:[^"\\]|\\.)*") size=(\d+)x(\d+) sizes=(\{.*\}) for=/u;
/** A JSON string on a line, read back as the string it was — or nothing, for a line the writer never wrote. */
const stringOf = (json: string): string | null => {
  const read = attempt((): unknown => JSON.parse(json));
  return read.ok && typeof read.value === 'string' ? read.value : null;
};

/** The kept edges as the header carries them, through the wire's own schema (R9). */
const sizesOf = (json: string): CockpitSizes | null => {
  const read = attempt((): unknown => JSON.parse(json));
  const shaped = read.ok ? cockpitSizes.safeParse(read.value) : null;
  return shaped?.success === true ? shaped.data : null;
};

const headerOfLine = (line: string): Traced['header'] | null => {
  const m = HEADER.exec(line);
  if (!m) return null;
  const program = stringOf(m[2] ?? '');
  const term = stringOf(m[3] ?? '');
  const sizes = sizesOf(m[6] ?? '{}');
  if (program === null || term === null || sizes === null) return null;
  return { at: m[1] ?? '', program, term, size: { cols: Number(m[4]), rows: Number(m[5]) }, sizes };
};

/** The three numbers a frame line carries after its stamp. */
const FRAME_NUMBERS = 3;

type Line = { readonly kind: string; readonly at: number; readonly body: readonly string[] };

/** One line cut into its kind, its stamp and the rest — or nothing, for a line with no stamp a reader can use. */
const lineOf = (line: string): Line | null => {
  const [kind = '', at = '', ...body] = line.split(' ');
  const when = Number(at);
  return at === '' || !Number.isFinite(when) ? null : { kind, at: when, body };
};

const frameOf = (l: Line): ({ readonly at: number } & FrameTime) | null =>
  l.kind === 'f' && l.body.length === FRAME_NUMBERS ? { at: l.at, plan: Number(l.body[0]), paint: Number(l.body[1]), write: Number(l.body[2]) } : null;

const RESIZED = /^(\d+)x(\d+)$/u;
const resizeOf = (l: Line): { readonly at: number; readonly size: Size } | null => {
  const m = l.kind === 's' ? RESIZED.exec(l.body[0] ?? '') : null;
  return m === null ? null : { at: l.at, size: { cols: Number(m[1]), rows: Number(m[2]) } };
};

/** The trace read back, or null where the first line is not a header this writer wrote. A line that does not
 *  parse is skipped — a trace cut short by a dying client ends mid-line, and everything before it still counts. */
export const parseTrace = (text: string): Traced | null => {
  const [first = '', ...rest] = text.split('\n');
  const header = headerOfLine(first);
  if (header === null) return null;
  const lines = rest.map(lineOf).filter((l): l is Line => l !== null);
  const frames = lines.map(frameOf).filter((f) => f !== null);
  const texts = lines.flatMap((l) => {
    const text = l.kind === 'i' || l.kind === 'r' ? stringOf(l.body.join(' ')) : null;
    return text === null ? [] : [{ kind: l.kind, at: l.at, text }];
  });
  return {
    header,
    frames,
    inputs: texts.filter((t) => t.kind === 'i').map((t) => ({ at: t.at, bytes: t.text })),
    replies: texts.filter((t) => t.kind === 'r').map((t) => ({ at: t.at, text: t.text })),
    resizes: lines.map(resizeOf).filter((r) => r !== null),
  };
};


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
