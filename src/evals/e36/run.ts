// E36 — smoothness (R1, the contract with numbers): a keypress costs microseconds in the pure editor, a whole
// frame of the client renders within one screen refresh, and a 400-line conversation still renders in budget.
// It used to type one key into an *empty* screen, which is not the screen anybody complained about (§12): the
// frame is now measured under a stated load — 100 tasks on the board and a 400-line transcript already replayed
// — and the empty number is kept beside it so the cost of the load is visible rather than assumed.
// Note what the wall-clock number contains: a keypress is painted on the next tick (`engine/paint.ts` `schedule`),
// so it is the frame's own cost plus a timer — no frame-rate throttle to subtract. The load's cost is the
// difference between the two.
// Two things this number used to hide (2026-08-30): the loaded probe matched `❯ question 0` in the transcript
// before the composer had drawn `❯ q` at all — 0.07 ms that measured nothing — and the test stdout has no
// `rows`, so the renderer of the day shelled out to `tput` on every layout. The probe reads the composer itself
// (`composerShows`, since the you-lines came back as `❯ …`), the stub is given rows, and the eval runs the client
// in production mode like `bin/briefy.js` does.
import type { Stamped } from '../../core/events.js';
import { runClient } from '../../engine/loop.js';
import { fakeTerm } from '../../engine/fake.js';
import type { Client } from '../../ui/client.js';
import type { BoardRow } from '../../core/rpc.js';
import { boardRow } from '../board-fixture.js';
import { emptyEditor, keyToAction, reduceEditor } from '../../ui/editor.js';
import { conversationLines } from '../../ui/conversation.js';
import { initial, reduce } from '../../ui/state.js';
import { sleep } from '../../core/time.js';
import { OK_COLUMN, allPass, runEval, sampleOf, summarize, type Sample, write } from '../kit.js';

type Metrics = { readonly keyUs: number; readonly frameMs: number; readonly emptyFrameMs: number; readonly longFrameMs: number; readonly mountMs: number };

const KEY_MAX_US = 200;
const FRAME_MAX_MS = 16;
// **150 ms, on every machine.** The doubled cold-runner allowance that used to stand here was the answer to a
// single-sample measurement missing three times (287, 155.94, 222.02 ms) with every other metric green and a
// rerun green each time. The measurement was the problem, not the number: one descheduled mount *is* the whole
// reading when the reading is one mount. `measureMount` medians several, so the allowance has nothing left to
// buy and is gone — a budget restored rather than loosened (1.46, §25.77).
const MOUNT_MAX_MS = 150;
/** Enough mounts that one descheduled mount cannot be the middle one. Each costs about a mount, so this is the
 *  smallest odd count that survives a single outlier. */
const MOUNT_RUNS = 5;
const POLL_MS = 1;
const POLLS = 200;
const ROWS = 40;
const KEYPRESSES = 9;
/** Rounds of the whole measurement the gate may take before it is red (`measureRounds`). */
const ROUNDS = 5;
/** Between rounds: long enough for a burst of another process's work to end, short beside the eval. */
const ROUND_GAP_MS = 250;

const LONG_FRAME_MAX_MS = 40;
/** The 400-line frame is medianed for the mount's reason: one sample is whatever else the machine was doing. */
const LONG_RUNS = 5;
const PRESSES = 2000;
const BACKSPACE_EVERY = 7;
const EVERY_OTHER = 2;
const NONE = { ctrl: false, meta: false, backspace: false, delete: false, leftArrow: false, rightArrow: false, upArrow: false, downArrow: false };
const LINES = 400;
const LOAD_TASKS = 100;
const LOAD_LINES = 400;
const NS_PER_US = 1000;
const NS_PER_MS = 1_000_000;
const DECIMALS = 2;

const client: Client = { call: () => Promise.resolve({ ok: true, value: null }), attach: () => undefined, onEvent: () => () => undefined, close: () => undefined };

const measureKeys = (): number => {
  let e = emptyEditor();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < PRESSES; i += 1) {
    const a = keyToAction(i % BACKSPACE_EVERY === 0 ? '' : 'x', i % BACKSPACE_EVERY === 0 ? { ...NONE, backspace: true } : NONE);
    if (a) e = reduceEditor(e, a);
  }
  return Number(process.hrtime.bigint() - t0) / NS_PER_US / PRESSES;
};

/** A hundred tasks, half of them running, as the board a developer actually leaves open. */
const loadedBoard = (): readonly BoardRow[] => Array.from({ length: LOAD_TASKS }, (_, i) => boardRow(i, i % EVERY_OTHER === 0 ? 'running' : 'done'));

/** The transcript a client replays on connect: what `^O` pages and the pane wraps. */
const loadedTail = (): Stamped[] =>
  Array.from({ length: LOAD_LINES }, (_, i): Stamped =>
    i % EVERY_OTHER === 0
      ? { type: 'turn.started', turnId: `t${String(i)}`, kind: 'chat', input: `question ${String(i)}`, seq: i, at: i }
      : { type: 'turn.delta', turnId: `t${String(i - 1)}`, text: `- answer **${String(i)}** with \`code\` and a longer sentence to wrap around the pane\n`, seq: i, at: i },
  );

const COLS = 100;

/** A client mounted on a fresh fake terminal, and what the mount cost. One spelling of the options, so the mount
 *  the mount gate measures is the mount the frame cases render into (R7). */
const mountClient = ({ loaded }: { readonly loaded: boolean }): { readonly app: ReturnType<typeof runClient>; readonly term: ReturnType<typeof fakeTerm>; readonly ms: number } => {
  const term = fakeTerm({ cols: COLS, rows: ROWS });
  const t = process.hrtime.bigint();
  const app = runClient({ client, candidate: 'f', repo: 'demo', pending: [], fronts: null, board: loaded ? loadedBoard() : [], profile: 'auto-edits', adapters: [], tail: loaded ? loadedTail() : [], windowTokens: 1, caps: { depth: '16' as const, mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' } }, term);
  return { app, term, ms: Number(process.hrtime.bigint() - t) / NS_PER_MS };
};

/** **The mount, medianed** (1.46, §25.77). The frame gate below has taken the median of its samples since it was
 *  written, for the reason written beside it — and at load average 20 it read 11.67 ms against its 16 ms budget
 *  while this gate, one sample, read 217.49 ms against 150 ms **in the same run, on the same machine, with every
 *  other metric green**. That is the whole argument for the statistic, measured rather than reasoned: one
 *  descheduled mount cannot move a median, and a mount that is genuinely slower moves every sample. */
const measureMount = (): number => {
  const samples: number[] = [];
  for (let i = 0; i < MOUNT_RUNS; i += 1) {
    const mounted = mountClient({ loaded: true });
    samples.push(mounted.ms);
    mounted.app.quit();
  }
  return summarize(samples).p50;
};

/** The composer holding exactly `n` typed `q`s. **Not a substring of the frame**: the transcript's you-lines are drawn
 *  `❯ question 396`, so `❯ q` was on the loaded screen before the first press, and that press read about a
 *  millisecond that measured nothing — one of nine samples flattering the median, the 2026-08-30 defect back. */
const composerShows = (n: number): RegExp => new RegExp(`❯ q{${String(n)}}(?!\\w)`, 'u');

const measureFrames = async ({ loaded }: { readonly loaded: boolean }): Promise<{ frameMs: number }> => {
  const { app, term } = mountClient({ loaded });
  const lastFrame = (): string => app.frame().join('\n');
  await sleep(POLL_MS);
  // Steady state: a keypress to the frame that shows it — the median of several, because one press on a shared
  // runner measures whatever else the runner was doing.
  const samples: number[] = [];
  for (let n = 1; n <= KEYPRESSES; n += 1) {
    const t3 = process.hrtime.bigint();
    term.feed('q');
    const shown = composerShows(n);
    for (let i = 0; i < POLLS && !shown.test(lastFrame()); i += 1) await sleep(POLL_MS);
    samples.push(Number(process.hrtime.bigint() - t3) / NS_PER_MS);
  }
  app.quit();
  return { frameMs: summarize(samples).p50 };
};

const measureLong = (): number => {
  let screen = initial('f');
  for (let i = 0; i < LINES; i += 1) {
    const e2: Stamped = i % EVERY_OTHER === 0 ? { type: 'turn.started', turnId: `t${String(i)}`, kind: 'chat', input: `question ${String(i)}`, seq: i, at: i } : { type: 'turn.delta', turnId: `t${String(i - 1)}`, text: `- answer **${String(i)}** with \`code\` and a longer sentence to wrap around the pane\n`, seq: i, at: i };
    screen = reduce(screen, e2);
  }
  const samples: number[] = [];
  for (let i = 0; i < LONG_RUNS; i += 1) {
    const t2 = process.hrtime.bigint();
    conversationLines({ screen, width: 80, now: 0, turnStartedAt: null, queue: [], welcome: [], look: { depth: '16', theme: 'clay' } });
    samples.push(Number(process.hrtime.bigint() - t2) / NS_PER_MS);
  }
  return summarize(samples).p50;
};

type Round = Metrics & { readonly ok: boolean };

const measureRound = async (): Promise<Round> => {
  const keyUs = measureKeys();
  const empty = await measureFrames({ loaded: false });
  const { frameMs } = await measureFrames({ loaded: true });
  const mountMs = measureMount();
  const longFrameMs = measureLong();
  return { keyUs, frameMs, emptyFrameMs: empty.frameMs, longFrameMs, mountMs, ok: keyUs <= KEY_MAX_US && frameMs <= FRAME_MAX_MS && longFrameMs <= LONG_FRAME_MAX_MS && mountMs <= MOUNT_MAX_MS };
};

/** **The whole measurement, in rounds** (2026-09-13). A median is what one descheduled sample cannot move (1.46), but
 *  a machine busy for a whole round moves every sample in it: under a parallel `npm run check` the loaded frame read
 *  27.05 ms against 16, twice in 39 runs, with 7–9 ms either side, and at load 60 the single 400-line sample read
 *  101.55 ms against 40. Another process's work only ever adds time — a round cannot read faster than the client
 *  draws — so one round inside every budget proves the client is, and a client really over a budget reads over in
 *  every round, a quiet one included. Rounds stop at the first inside, so a quiet machine pays for one; a red prints
 *  every round, so a regression reads as five alike rather than as noise. */
const measureRounds = async (): Promise<{ readonly rounds: readonly Round[]; readonly last: Round }> => {
  // The first render pays for module loading and a cold JIT; measuring the load against that would flatter it.
  await measureFrames({ loaded: false });
  let last = await measureRound();
  const rounds = [last];
  while (!last.ok && rounds.length < ROUNDS) {
    await sleep(ROUND_GAP_MS);
    last = await measureRound();
    rounds.push(last);
  }
  return { rounds, last };
};

const said = (r: Round): string =>
  `  ${r.ok ? 'ok ' : 'BAD'} key=${r.keyUs.toFixed(DECIMALS)} µs frame=${r.frameMs.toFixed(DECIMALS)} ms under ${String(LOAD_TASKS)} tasks + ${String(LOAD_LINES)} lines (empty ${r.emptyFrameMs.toFixed(DECIMALS)} ms) long=${r.longFrameMs.toFixed(DECIMALS)} ms mount=${r.mountMs.toFixed(DECIMALS)} ms`;

await runEval<Metrics>({
  id: 'e36',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'key', label: 'µs per keypress', align: 'right' },
    { key: 'frame', label: `ms per frame at ${String(LOAD_TASKS)} tasks + ${String(LOAD_LINES)} lines`, align: 'right' },
    { key: 'long', label: 'ms per 400-line frame', align: 'right' },
  ],
  footer: `gate: keypress ≤ ${String(KEY_MAX_US)} µs · key→frame under load ≤ ${String(FRAME_MAX_MS)} ms (median of ${String(KEYPRESSES)}) · 400-line conversation ≤ ${String(LONG_FRAME_MAX_MS)} ms (median of ${String(LONG_RUNS)}) · mount ≤ ${String(MOUNT_MAX_MS)} ms (median of ${String(MOUNT_RUNS)}) · one round of up to ${String(ROUNDS)} inside all four`,
  run: async () => {
    const { rounds, last } = await measureRounds();
    for (const r of rounds) write(said(r));
    const { ok, keyUs, frameMs, emptyFrameMs, longFrameMs, mountMs } = last;
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e36', candidate: 'client', caseId: 'smooth', ok, metrics: { keyUs, frameMs, emptyFrameMs, longFrameMs, mountMs } })];
    return [allPass('client', samples, { key: keyUs.toFixed(DECIMALS), frame: `${frameMs.toFixed(DECIMALS)} (empty ${emptyFrameMs.toFixed(DECIMALS)})`, long: longFrameMs.toFixed(DECIMALS) })];
  },
});
