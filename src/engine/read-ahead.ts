// **Read ahead** (the owner, 2026-10-24: "Load ahead"): a worker opened from the board read its page and its diff
// only at ⏎ — 93-129 ms the first time, for a page of 1,000 events (1.1 MB) and four git calls in a row, against
// 11-26 ms once read. A board row that stays lit has its worker read before the ⏎ that opens it: a walk down the
// board passes rows quicker than `AHEAD_MS` and reads nothing, and at most `AHEAD_KEPT` pages read ahead are held.
import type { Ui } from '../ui/keymap.js';
import type { Tree } from '../ui/tree.js';

/** How long a row stays lit before its worker is read. */
const AHEAD_MS = 150;
/** Pages read ahead and not opened, held at most: each is up to a page of `WORKER.timelineEvents`. */
const AHEAD_KEPT = 3;

/** The board's lit row, where it is a task: a pull request's or a goal's row has no worker to read. */
export const litTask = (st: { readonly ui: Pick<Ui, 'boardAt'>; readonly tree: Tree }): string | null => {
  const at = st.ui.boardAt;
  return at !== null && st.tree.tasks[at] !== undefined ? at : null;
};

/** Run after every change: a lit row that has stayed lit `AHEAD_MS` is read, once per attachment and time it is lit. */
export const litAhead = (o: { readonly lit: () => string | null; readonly read: (taskId: string) => void; readonly delayMs?: number; readonly scope?: () => number }): (() => void) => {
  let lit: string | null = null;
  let scope: number | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return () => {
    const now = o.lit();
    const at = o.scope?.();
    if (now === lit && at === scope) return;
    lit = now;
    scope = at;
    if (timer !== null) clearTimeout(timer);
    timer = now === null ? null : setTimeout(() => {
      timer = null;
      if (o.lit() === now && o.scope?.() === at) o.read(now);
    }, o.delayMs ?? AHEAD_MS);
  };
};

/** What was read ahead, by task, for one attachment: taken by the read that would have asked, the oldest let go past
 *  `AHEAD_KEPT`, and all of it let go when the attachment moves. `drop` hears each one let go untaken. */
export const aheadKept = <T>(drop: (value: T) => void): { readonly clear: () => void; readonly has: (taskId: string, seq: number) => boolean; readonly put: (taskId: string, seq: number, value: T) => void; readonly take: (taskId: string, seq: number) => T | null } => {
  let on = -1;
  let kept: { readonly taskId: string; readonly value: T }[] = [];
  const clear = (): void => {
    for (const k of kept) drop(k.value);
    kept = [];
  };
  const at = (seq: number): void => {
    if (seq === on) return;
    clear();
    on = seq;
  };
  return {
    clear,
    has: (taskId, seq) => {
      at(seq);
      return kept.some((k) => k.taskId === taskId);
    },
    put: (taskId, seq, value) => {
      at(seq);
      kept.push({ taskId, value });
      while (kept.length > AHEAD_KEPT) {
        const gone = kept.shift();
        if (gone !== undefined) drop(gone.value);
      }
    },
    take: (taskId, seq) => {
      at(seq);
      const i = kept.findIndex((k) => k.taskId === taskId);
      return i < 0 ? null : (kept.splice(i, 1)[0]?.value ?? null);
    },
  };
};
