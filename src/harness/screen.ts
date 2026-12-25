// A worker's real terminal on the wire (M17 17.2): the two controls a client has over it — the screen as data,
// raw keys into it — bound to the runner that holds the worker. Split from boot.ts, which was at its size. What the
// screen is on the wire is `core/frame.ts`'s, worked out where the terminal lives (rooms task row 3).
import { err, ok, type Result } from '../core/result.js';
import type { ScreenView } from '../core/rpc.js';
import type { Worker, WorkerScreen } from '../workers/adapter.js';
import type { TaskControls } from '../tools/types.js';

type ScreenOf = (taskId: string) => Result<WorkerScreen, string>;

/** A running worker's terminal, or why there is none. **Presence is the fact** (P1): a headless worker has no
 *  picture at all until `^A a` opens one on its session, and that is exactly what leaves the pane to Briefy's
 *  own rendering — so this asks the worker what it has now, never what its adapter is. */
export const screenOfLease = (taskId: string, lease: { readonly adapter: string; readonly worker: Pick<Worker, 'screen' | 'capability'> }): Result<WorkerScreen, string> =>
  lease.worker.screen === undefined ? err(`task #${taskId} runs headless on ${lease.adapter}: Briefy draws it — ^A a opens the vendor’s own terminal on its session`) : ok(lease.worker.screen);

/** The screen's last `tail` rows, the cursor kept on the row it was on: the live terminal a phone reads every second or
 *  so (`task.screen` with `tail`), its scrollback left at the machine. */
export const screenTail = (view: ScreenView, tail: number): ScreenView => {
  const cut = Math.max(0, view.rows.length - tail);
  return cut === 0 ? view : { ...view, rows: view.rows.slice(cut), cursor: { ...view.cursor, row: view.cursor.row - cut } };
};

/** `^A a` and Esc, on the worker the pane is showing (P1). An adapter whose sessions cannot be resumed says so
 *  rather than pretending: a key that reports success and changes nothing is the worst of both (R27). */
export const attachControls = (workerOf: (taskId: string) => Result<Pick<Worker, 'attach' | 'detach'>, string>): Pick<TaskControls, 'attach' | 'detach'> => ({
  attach: (taskId) => {
    const worker = workerOf(taskId);
    if (!worker.ok) return worker;
    const open = worker.value.attach;
    if (open === undefined) return err(`task #${taskId} runs on a worker whose session no terminal can join`);
    const screen = open();
    return screen.ok ? ok('') : err(screen.error);
  },
  detach: (taskId) => {
    const worker = workerOf(taskId);
    if (!worker.ok) return worker;
    worker.value.detach?.();
    return ok('');
  },
});

/** How many finished workers' screens the floor can still look at. */
const KEPT_SCREENS = 8;

/** The last screens of finished workers (17.3): what a worker drew stays on the floor after it is gone, newest
 *  kept, the oldest dropped past the limit. */
export const keptScreens = (): { readonly keep: (taskId: string, screen: WorkerScreen) => void; readonly screen: ScreenOf } => {
  const screens = new Map<string, WorkerScreen>();
  return {
    keep: (taskId, screen) => {
      screens.delete(taskId);
      screens.set(taskId, screen);
      const oldest = screens.keys().next().value;
      if (screens.size > KEPT_SCREENS && oldest !== undefined) screens.delete(oldest);
    },
    screen: (taskId) => {
      const kept = screens.get(taskId);
      return kept === undefined ? err(`task #${taskId} is not running`) : ok(kept);
    },
  };
};

/** `screen` and `keys` over the runner's own lookup; `noPool` is the answer when there is no runner at all. */
export const screenControls = (screenOf: ScreenOf | null, noPool: string): Pick<TaskControls, 'screen' | 'frame' | 'keys' | 'resize'> => {
  /** The task's screen with a program still behind it; `gone` says what a finished one cannot do. */
  const alive = (taskId: string, gone: string): Result<WorkerScreen, string> => {
    const s = screenOf === null ? err(noPool) : screenOf(taskId);
    if (!s.ok) return s;
    return s.value.live() ? s : err(`task #${taskId} has finished — ${gone}`);
  };
  return {
  screen: async (taskId) => {
    const s = screenOf === null ? err(noPool) : screenOf(taskId);
    return s.ok ? s.value.view() : s;
  },
  frame: async (taskId, since) => {
    const s = screenOf === null ? err(noPool) : screenOf(taskId);
    return s.ok ? s.value.frame(since) : s;
  },
  keys: (taskId, bytes, how) => {
    const s = alive(taskId, 'its screen stays, its keys are gone');
    if (!s.ok) return s;
    if (how?.elsewhere === true && s.value.restarts?.() === true) return err(`#${taskId} is starting again in the sandbox: send that again in a moment`);
    s.value.type(bytes);
    // Nothing to say: a keystroke that echoed a line into the conversation was the first by-hand drive's noise.
    return ok('');
  },
  resize: (taskId, size) => {
    const s = alive(taskId, 'its screen keeps its size');
    if (!s.ok) return s;
    // Already that size: nothing to do. A resize to its own size still ends the frame the program was drawing
    // (`core/vt.ts resize`), and a client tells a terminal its pane until the terminal says it is so (`resize-effect.ts`).
    if (s.value.size.cols === size.cols && s.value.size.rows === size.rows) return ok('');
    return s.value.resize(size) ? ok('') : err(`task #${taskId} has no terminal to size yet`);
  },
  };
};
