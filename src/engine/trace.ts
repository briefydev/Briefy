// The input trace (T21, 2026-09-17): sixty seconds of exactly what the terminal sent and how long every frame
// took, written to `<home>/input.trace` when the client is started with `BRIEFY_TRACE_INPUT=1`. The owner's
// scroll "fluctuates" on their machine and not on the stand, and a week of fixes was aimed at guesses (R21:
// measure, never guess). This is the measurement: every input chunk as it arrived, with a microsecond stamp,
// so the gesture — a wheel's momentum burst, a trackpad's flick, a notch — is kept with its own timing; every
// frame's three numbers (`stalls.ts`: plan · compose+diff · write) so a slow terminal can be told from a slow
// frame; and the terminal's own answers (DEC 2026, the pointer protocol) so the first question is answered.
// E77 replays the file on its stand (`evals/e77/replay.ts`) — the owner's gesture becomes a permanent case.
//
// Nothing here is on the hot path but a push onto an array: the file is written on a timer, and synchronously
// then, so a client that dies loses at most a quarter-second of trace. The reader lives beside the writer so the
// grammar exists once (R7): a line is `i <µs> <bytes as JSON>`, `f <µs> <plan> <paint> <write>` in ms,
// `r <µs> <reply as JSON>`, or `s <µs> <cols>x<rows>` for a resize — the owner's first trace (2026-09-17) was
// captured in a window that grew from 120x30 to past 163x41 three seconds in, and without the line the stand
// replayed it at 120x30, where most of the gesture fell outside the screen and was judged on nothing; the
// header and the end line open with `#`.
import { appendFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { cockpitSizes, type CockpitSizes } from '../core/rpc.js';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import type { Env } from '../ui/caps.js';
import type { Size } from './grid.js';

/** How long a trace runs: long enough to scroll each of the three panes until it fluctuates, short enough that
 *  a forgotten variable does not fill the disk. */
const TRACE_MS = 60_000;
const FLUSH_MS = 250;
const NS_PER_US = 1000n;
const MS_PER_S = 1000;
const DECIMALS = 2;
const ON: ReadonlySet<string> = new Set(['1', 'true', 'on']);

type FrameTime = { readonly plan: number; readonly paint: number; readonly write: number };

export type InputTrace = {
  /** A chunk from the terminal, exactly as `Term.onInput` handed it over — before the decoder cuts it. */
  readonly input: (bytes: string) => void;
  /** A frame went out, and this is how its time was spent (`paint.ts`). */
  readonly painted: (f: FrameTime) => void;
  /** The terminal answered a query (`input.ts` `reply`): the DEC 2026 answer, the pointer protocol's. */
  readonly reply: (text: string) => void;
  /** The window changed size: the stand replays the gesture that follows at this size, not the header's. */
  readonly resized: (size: Size) => void;
  /** The end line, the last flush: called by the clock at `TRACE_MS`, and by the client on its way out. */
  readonly stop: () => void;
};

type Setting = { readonly size: Size; readonly sizes?: CockpitSizes | undefined; readonly env: Env };

/** `BRIEFY_TRACE_INPUT=1` names the home's own file; an absolute path names that file (E77's round trip writes
 *  into its scratch home); anything else is no trace at all. */
export const traceFileOf = (env: Env): string | null => {
  const asked = (env['BRIEFY_TRACE_INPUT'] ?? '').trim();
  if (asked === '') return null;
  if (isAbsolute(asked)) return asked;
  return ON.has(asked.toLowerCase()) ? paths.inputTrace : null;
};

/** The header: when, which terminal, how big, and the cockpit's kept edges — what the stand boots with. */
const headerOf = (o: Setting, at: Date): string =>
  `# briefy input trace at=${at.toISOString()} program=${JSON.stringify(o.env['TERM_PROGRAM'] ?? '')} term=${JSON.stringify(o.env['TERM'] ?? '')} size=${String(o.size.cols)}x${String(o.size.rows)} sizes=${JSON.stringify(o.sizes ?? {})} for=${String(TRACE_MS / MS_PER_S)}s`;

export const createInputTrace = (file: string, o: Setting & { readonly now?: () => bigint; readonly at?: Date }): InputTrace => {
  const now = o.now ?? ((): bigint => process.hrtime.bigint());
  const t0 = now();
  const us = (): string => String((now() - t0) / NS_PER_US);
  let lines: string[] = [headerOf(o, o.at ?? new Date())];
  let inputs = 0;
  let frames = 0;
  let open = true;
  const flush = (): void => {
    if (lines.length === 0) return;
    const chunk = `${lines.join('\n')}\n`;
    lines = [];
    // A home that cannot take the line is not a second problem to raise: the screen is the thing under test.
    attempt(() => {
      appendFileSync(file, chunk);
    });
  };
  const timer = setInterval(flush, FLUSH_MS);
  timer.unref();
  const stop = (): void => {
    if (!open) return;
    open = false;
    lines.push(`# end at=${us()} inputs=${String(inputs)} frames=${String(frames)}`);
    clearInterval(timer);
    clearTimeout(cap);
    flush();
  };
  const cap = setTimeout(stop, TRACE_MS);
  cap.unref();
  const put = (line: string): void => {
    if (open) lines.push(line);
  };
  return {
    input: (bytes) => {
      inputs += 1;
      put(`i ${us()} ${JSON.stringify(bytes)}`);
    },
    painted: (f) => {
      frames += 1;
      put(`f ${us()} ${f.plan.toFixed(DECIMALS)} ${f.paint.toFixed(DECIMALS)} ${f.write.toFixed(DECIMALS)}`);
    },
    reply: (text) => {
      put(`r ${us()} ${JSON.stringify(text)}`);
    },
    resized: (size) => {
      put(`s ${us()} ${String(size.cols)}x${String(size.rows)}`);
    },
    stop,
  };
};

/** The trace the environment asked for, or none: what `runClient` opens beside the stall watch. */
export const inputTrace = (o: Setting): InputTrace | null => {
  const file = traceFileOf(o.env);
  return file === null ? null : createInputTrace(file, o);
};

// ---- the reader: what E77's replay feeds its stand ----

export type Traced = {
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

const SIZE = /^(\d+)x(\d+)$/u;
const resizeOf = (l: Line): { readonly at: number; readonly size: Size } | null => {
  const m = l.kind === 's' ? SIZE.exec(l.body[0] ?? '') : null;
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
