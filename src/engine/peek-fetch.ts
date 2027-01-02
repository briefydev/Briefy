// A finished task's first changed lines, for its card (task row 62, 2026-10-04). The conversation said `#1 done ·
// d diff · m merge` and the change itself was a key away, in a pane that takes the screen: what you were asked to
// merge was the one thing the room did not show. Each card that waits on a merge reads its change once, with the
// same `task.hunks` call the diff pane opens on (`harness/branch-diff.ts hunksAnswer`, the list and the files that
// fit), and keeps the first file's first changed lines (`screens/task-card.ts peekOf`).
//
// **Once per finish, newest first, and never into another repo** (the R20 review): what was asked is kept per
// attachment as the timeline's reads are (`timeline-fetch.ts`), and forgotten while its card runs again, so work that
// runs again is read again when it finishes (developer drive, 2026-12-10: a fix round's offer said `+118 −2`, the
// first finish's count, over `+199 −2`). Only the newest few cards are read: an attach onto
// a long conversation asked for every finished task's diff at once. An answer that fails is not asked again; the
// card simply draws without its peek. **Routed as the refresh routes** (task row 112): an answer for
// a project since left goes into that project's cache, and the call is the one the diff pane waits on when both read
// the same task at once (`effects.ts`, `attached-reads.ts sharedCalls`). Peeks stay only while that project's
// retained conversation or cards name their task, including when a delayed answer reaches its cache.
//
// **What `/merge` would meet rides on the peek** (`task.conflicts`, `land-fix.ts conflictsAhead`): asked once the peek is
// in, and again for the same cards when the set of cards waiting on a merge changes (a merge moved a branch) or the
// terminal takes focus back (a commit made beside Briefy), never on a timer. An answer that fails, a daemon too old to
// know the method included, draws no line.
import type { Client } from '../ui/client.js';
import type { Extra } from '../ui/live.js';
import { reviewAnswer } from '../ui/review-wire.js';
import type { Screen } from '../ui/state.js';
import { totalsOf } from '../ui/screens/diff.js';
import { lockSaid } from '../core/changes.js';
import { peekOf, readyTasks, runningTasks } from '../ui/screens/task-card.js';
import { askedFrom, oncePerAttachment, type Routed } from './attached-reads.js';
import { z } from 'zod';

const conflictAnswer = z.object({ said: z.string() });

/** The cards read on one attachment, newest first: the ones a person is looking at. */
const PEEKS_READ = 3;

type Deps = Pick<Routed<Extra>, 'setExtra' | 'asked'> & {
  readonly client: Pick<Client, 'call'>;
  readonly state: () => { readonly screen: Screen; readonly attached_seq: number; readonly extra: Extra; readonly attached: { readonly repo: string }; /** The terminal's focus: taken back, the cards' conflicts are asked again. */ readonly ui?: { readonly focused: boolean } };
  readonly changed: () => void;
};

/** Retention follows every remaining reference, not the three newest cards selected for reading. */
export const peeksKept = (peeks: Extra['peeks'], screen: Screen, repo: string): Extra['peeks'] => {
  const entries = Object.entries(peeks);
  if (entries.length === 0) return peeks;
  const tasks = new Set([
    ...screen.lines.flatMap((l) => l.kind === 'pair' && l.task !== undefined ? [l.task] : l.kind === 'compiled' ? [l.taskId] : []),
    ...[...screen.questions, ...screen.closing].flatMap((q) => q.taskId !== undefined && (q.repo === undefined || q.repo === repo) ? [q.taskId] : []),
  ]);
  const kept = entries.filter(([taskId]) => tasks.has(taskId));
  return kept.length === entries.length ? peeks : Object.fromEntries(kept);
};

/** `peeks` with the daemon's answer taken off the cards of `ids`. */
const unanswered = (peeks: Extra['peeks'], ids: readonly string[]): Extra['peeks'] =>
  Object.fromEntries(Object.entries(peeks).map(([id, peek]) => [id, !ids.includes(id) ? peek : { file: peek.file, files: peek.files, lines: peek.lines, ...(peek.totals === undefined ? {} : { totals: peek.totals }), ...(peek.locks === undefined ? {} : { locks: peek.locks }) }]));

export const peekEffect = (d: Deps): (() => void) => {
  const attachment = (): number => d.state().attached_seq;
  // An answer lands where it was asked for: on screen, in the cache of the project left, or nowhere after a reconnect.
  /** The conflict line onto a peek already held: '' clears one a moved tip settled. */
  const asks = new Map<string, number>();
  const conflicts = (taskId: string): void => {
    // The newest ask wins: an older answer arriving after it would put back a conflict since settled, or drop one.
    const to = askedFrom(d), mine = (asks.get(taskId) ?? 0) + 1;
    asks.set(taskId, mine);
    void d.client.call('task.conflicts', { taskId }).then((r) => {
      const said = conflictAnswer.safeParse(r.ok ? r.value : null);
      if (!said.success || asks.get(taskId) !== mine) return;
      if (to.put((x) => {
        const peek = x.peeks[taskId];
        return peek === undefined || peek.conflicts === said.data.said ? x : { ...x, peeks: { ...x.peeks, [taskId]: { ...peek, conflicts: said.data.said } } };
      })) d.changed();
    }, () => undefined);
  };
  const read = (taskId: string): void => {
    const to = askedFrom(d);
    void d.client.call('task.hunks', { taskId }).then((r) => {
      const shaped = reviewAnswer.safeParse(r.ok ? r.value : null);
      const first = shaped.success ? shaped.data.hunks[0] : undefined;
      if (!shaped.success || first === undefined) return;
      const listed = shaped.data.files;
      const counted = listed === undefined ? peekOf(first, 1) : peekOf(first, listed.length, totalsOf(listed));
      const locks = lockSaid(shaped.data.quiet ?? []);
      const peek = locks === '' ? counted : { ...counted, locks };
      if (to.put((x) => {
        const peeks = { ...x.peeks, [taskId]: peek };
        const now = d.state();
        return { ...x, peeks: to.here() ? peeksKept(peeks, now.screen, now.attached.repo) : peeks };
      })) d.changed();
      conflicts(taskId);
    });
  };
  const fetch = oncePerAttachment({ seq: attachment, wanted: () => readyTasks(d.state().screen.lines).slice(-PEEKS_READ), read });
  let previous: { readonly screen: Screen; readonly peeks: Extra['peeks'] } | null = null;
  let asked: { readonly ready: string; readonly focused: boolean; readonly red: Screen['redOnMerge'] } = { ready: '', focused: true, red: {} };
  /** The cards' conflicts asked again where the cards waiting on a merge changed or the terminal took focus back, and a
   *  card's alone where a red merge of it came: the answer it held was asked before that red, so it goes, and the card
   *  says the client's own red until an answer asked after it is in. */
  const askAgain = (): void => {
    const { screen, extra, ui } = d.state();
    const ready = readyTasks(screen.lines).slice(-PEEKS_READ), now = { ready: ready.join(' '), focused: ui?.focused ?? true, red: screen.redOnMerge };
    const all = now.ready !== asked.ready || (now.focused && !asked.focused);
    const reddened = ready.filter((id) => now.red[id] !== undefined && now.red[id] !== asked.red[id]);
    if (reddened.some((id) => extra.peeks[id]?.conflicts !== undefined)) d.setExtra((x) => ({ ...x, peeks: unanswered(x.peeks, reddened) }));
    for (const taskId of ready) if (extra.peeks[taskId] !== undefined && (all || reddened.includes(taskId))) conflicts(taskId);
    asked = now;
  };
  return () => {
    askAgain();
    const { screen, extra, attached } = d.state();
    if (previous?.screen !== screen || previous.peeks !== extra.peeks) {
      const peeks = peeksKept(extra.peeks, screen, attached.repo);
      previous = { screen, peeks };
      if (peeks !== extra.peeks) d.setExtra((x) => ({ ...x, peeks }));
    }
    fetch.forget(runningTasks(screen.lines));
    fetch();
  };
};
