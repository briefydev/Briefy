// The input trace (T21, 2026-09-17): sixty seconds of exactly what the terminal sent and how long every frame
// took, written to `<home>/input.trace` when the client is started with `BRIEFY_TRACE_INPUT=1`. The owner's
// scroll "fluctuates" on their machine and not on the stand, and a week of fixes was aimed at guesses (R21:
// measure, never guess). This is the measurement: every input chunk as it arrived, with a microsecond stamp,
// so the gesture — a wheel's momentum burst, a trackpad's flick, a notch — is kept with its own timing; every
// frame's three numbers (`stalls.ts`: plan · compose+diff · write) so a slow terminal can be told from a slow
// frame; and the terminal's own answers (DEC 2026, the pointer protocol) so the first question is answered.
// E77 replayed the file on its stand until it was retired.
//
// Nothing here is on the hot path but a push onto an array: the file is written on a timer, and synchronously
// then, so a client that dies loses at most a quarter-second of trace. The reader is the tests' (`trace-fixture.ts`), beside the
// writer so the grammar is read in one place: a line is `i <µs> <bytes as JSON>`, `f <µs> <plan> <paint> <write>` in ms,
// `r <µs> <reply as JSON>`, or `s <µs> <cols>x<rows>` for a resize — the owner's first trace (2026-09-17) was
// captured in a window that grew from 120x30 to past 163x41 three seconds in, and without the line the stand
// replayed it at 120x30, where most of the gesture fell outside the screen and was judged on nothing; the
// header and the end line open with `#`.
import { appendFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { CockpitSizes } from '../core/rpc.js';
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

export type FrameTime = { readonly plan: number; readonly paint: number; readonly write: number };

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
