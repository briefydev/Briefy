// The digest (P12): what Briefy decided while nobody was asked.
//
// Under `never ask me` no card is ever raised, so the one place the owner would have seen a question is gone —
// and a supervisor that decides in silence is indistinguishable from one that does nothing. This is the other
// half of the bargain: **one line per decision**, and one per decline naming the standing rule that would have
// lifted it. Nothing here is a summary or an opinion; every line comes off a `supervisor.decided` event that a
// gate emitted at the moment it decided, so the digest cannot say something the daemon did not do.
//
// It is deliberately not a screen. The room's away line (`ui/away.ts`) is another lane's, and what it needs from
// here is `digestLines` and a count — one more `· n decided, m parked` clause on the line it already draws.
import type { Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import { dayHeld, dayParkAsOf, dayParkStands, isDayPark } from './park.js';
import { byCost, costOf, markUndo, type Cost } from './reversal.js';
import { loopNumbers, numberLines, proposalKey, withdrawnIn } from './learned.js';
import { BUDGET } from '../core/budgets.js';

/** How many decisions a digest prints before it says how many more there were. A digest you scroll is the
 *  transcript again, which is the thing one line per decision exists to avoid. */
const SHOWN = 40;

/** One decision, one line. A decline names what it would have done and the rule that lifts it — "every decline
 *  names its lifting rule" is the whole promise of the item, and a line that omitted it would leave the owner
 *  with a refusal and no way out of it. */
export const decisionLine = (e: Stamped): string | null => {
  // **A question the supervisor answered on its merits** (part E item 3) says what it answered and why, because
  // that is the line a person reads before deciding whether to take it back with `^Z`. The event it comes off
  // is the same one `core/undo.ts` walks, so what is printed and what is reversible are one fact (R7).
  if (e.type === 'decision.made') return `#${e.taskId} answered “${e.question}”: ${e.answer} — ${e.reason}${e.rule === '' ? '' : ` (your rule: ${e.rule})`}`;
  if (e.type === 'decision.reversed') return `#${e.taskId} withdrew “${e.withdrawn}” on “${e.question}”${e.instead === '' ? ' — the question is yours again' : `: ${e.instead} stands instead`}`;
  if (e.type !== 'supervisor.decided') return null;
  const who = e.taskId === '' ? '' : `#${e.taskId} `;
  if (e.outcome === 'parked') return `${who}parked: ${e.what} — “${e.lift}” lets it through`;
  // No rule named is the dial at full-auto deciding (`never.ts nobodyAskedFor`), and the line says that instead.
  return `${who}decided: ${e.what} — ${e.rule === '' ? 'full-auto' : `your rule: ${e.rule}`}`;
};

/** **A merge briefy made on its own** (M16 16.4): a decision taken with nobody asked, exactly like the ones
 *  above, and one `^Z` really does put back — so it gets a line here rather than living only in the trace.
 *  Two things are reversible in this digest and they cost different amounts: withdrawing an answer is a
 *  keystroke, and undoing a merge is a commit on your branch. `reversal.ts` reads both off `core/undo.ts`
 *  rather than from the sentence, so the mark is true rather than decorative (R29). */
const autoLine = (e: Stamped): string | null => {
  if (e.type === 'task.merged' && e.auto) return `#${e.taskId} merged ${e.branch} on its own — nothing was asked`;
  // **Every step of a PR** (row 1): opened, fixed, answered, learnt, merged, stopped — each one a thing done on
  // GitHub in the owner's name, so each one is a line here.
  return e.type === 'task.alert' && e.kind === 'pr' ? `#${e.taskId} ${e.detail}` : null;
};

/** Every decision in this tail, oldest first. */
export const digestLines = (tail: readonly Stamped[]): readonly string[] => tail.flatMap((e) => {
  const line = decisionLine(e) ?? autoLine(e);
  return line === null ? [] : [line];
});

/** A decision that was routine **and** under a standing rule of yours: it was allowed, and a rule you wrote is
 *  the reason. Twenty of those are not twenty things to read — they are the rule working — so they fold into
 *  one clause per rule, printed with the rule's own words, which is what keeps the count reviewable rather
 *  than merely short. A **park** never folds, whatever rule is named beside it: a park is the half of the
 *  bargain that is still waiting for you.
 *
 *  **Routine is the gate's word, not the rule's** (R20 pass 6, B4). This read "allowed, with a rule named", and
 *  every allowed decision names one — so a `git push --force` folded into "N routine decisions" with the edits,
 *  and the line where two of the owner's rules disagreed went with it. The gate that had the request in hand
 *  says whether it was ordinary; nothing here guesses it from the sentence. */
const routineUnder = (e: Stamped): string | null =>
  e.type === 'supervisor.decided' && e.outcome === 'allowed' && e.routine && e.rule !== '' ? e.rule : null;

type Ranked = { readonly cost: Cost; readonly line: string };

type Sorted = { readonly folded: Map<string, number>; readonly days: Ranked[]; readonly ranked: Ranked[] };

/** What one decision becomes at `now`: a fold under a rule, the hoisted day's park, or a line to be ranked. */
const sortInto = (e: Stamped, into: Sorted, now: number): void => {
  const said = decisionLine(dayParkAsOf(e, now)) ?? autoLine(e);
  if (said === null) return;
  const rule = routineUnder(e);
  if (rule !== null) {
    into.folded.set(rule, (into.folded.get(rule) ?? 0) + 1);
    return;
  }
  const cost = costOf(e);
  const one: Ranked = { cost, line: markUndo(said, cost) };
  if (dayParkStands(e, now)) into.days.push(one);
  else into.ranked.push(one);
};

/** Every decision in this tail as the digest shows it: the day's park, which changes what you have to do next,
 *  hoisted above everything, the routine ones folded into a clause per rule, and the rest ranked by what
 *  taking them back would cost rather than by when they happened (`reversal.ts`).
 *
 *  **The day's spend is the first line** when the day's ceiling was reached: it is the reason nothing else on
 *  the list will start, and it is the daemon's whole day rather than one goal's. Only the **newest** day
 *  park is hoisted — one sentence about one daemon's day, however many spawns met it — and the others fall
 *  into the ranking with everything else rather than being dropped. So does a day park older than a day at `now`,
 *  said as that day's (`park.ts` `dayParkAsOf`): the spend it named has left the day, so it is a decision that was
 *  taken, not the reason for anything now. */
export const digestBody = (tail: readonly Stamped[], now = Date.now()): readonly string[] => {
  const into: Sorted = { folded: new Map<string, number>(), days: [], ranked: [] };
  for (const e of tail) sortInto(e, into, now);
  const today = into.days.at(-1);
  return [
    ...(today === undefined ? [] : [today.line]),
    ...byCost([...into.days.slice(0, -1), ...into.ranked]),
    ...[...into.folded].map(([rule, n]) => `${plural(n, 'routine decision')} under “${rule}”`),
  ];
};

/** One acceptance line the owner should not have to say twice, waiting on a `y` (part E item 2). The digest is
 *  where a proposal is visible to somebody who was away when its card went up — the card is the answer, this is
 *  the record that it was put. One withdrawn (`feedback.withdrawn`, S204) is waiting on nothing. */
const proposalLine = (e: Stamped, withdrawn: ReadonlySet<string>): string | null => {
  if (e.type !== 'feedback.proposed' || withdrawn.has(proposalKey(e))) return null;
  const where = e.paths.length === 0 ? `every ${e.mode} task` : e.paths.join(', ');
  return `#${e.taskId} would keep, on your y: ${e.shall} — for ${where}`;
};

/** How much of a held task's own log is read for the park that holds it. The hold is the last thing that happened to
 *  the task — the gate's park, then the runner failing the row — so the park is among its newest few events. */
const HELD_TRACE = 8;

/** **The day's parks that still hold tasks** (R20 pass 6, filed): the park at the end of each held task's own log. The
 *  window below is the newest decisions of every kind, and a busy hour after a hold pushed the reason nothing else
 *  starts out of it, where a held row stays held until a `/resume` runs it. A park whose task has run since is no
 *  reason, and is said only while the window still reaches it.
 *
 *  **Every held row, and no row chosen by when it was written** (R20 re-review of this hoist, must-fix 1): the newest
 *  row was read for its park, and a `/drop`'s reclaim writes to an old held row — so a lapsed park was read and the
 *  one that stands was not said. Nor is a park older than a day left out (must-fix 2): its task waits all the same.
 *  Which park leads, and how an older one is said, `digestBody` reads off the parks themselves. */
const stillHeld = (store: Pick<Store, 'tasks' | 'events'>, repo: string): readonly Stamped[] => {
  const rows = store.tasks();
  return (rows.ok ? rows.value : []).filter((r) => (repo === '' || r.repo === repo) && dayHeld(r)).flatMap((r) => {
    const trace = store.events(r.id, HELD_TRACE);
    const park = trace.ok ? trace.value.findLast(isDayPark) : undefined;
    return park === undefined ? [] : [park];
  });
};

/** The window, with each held task's day park it no longer reaches, in the order they happened — and how many held
 *  tasks from an earlier day were left unnamed.
 *
 *  **The newest few old holds, not every one** (R20 re-review of 641c05f, must-fix): a held row stays held until a
 *  `/resume`, and a dropped goal's twenty tasks were twenty lines in every digest after it. A park that stands is
 *  never folded — it is the reason nothing starts. Each held row still costs its own read of its log: the park is
 *  found by the task, and one read of the whole log for them all is the window this exists to see past. */
const withStillHeld = (store: Pick<Store, 'tasks' | 'events'>, repo: string, window: readonly Stamped[], now: number): { readonly tail: readonly Stamped[]; readonly more: number } => {
  const read = new Set(window.map((e) => e.seq));
  const unread = stillHeld(store, repo).filter((e) => !read.has(e.seq)).sort((a, b) => a.seq - b.seq);
  const old = unread.filter((e) => !dayParkStands(e, now));
  const unnamed = new Set(old.slice(0, Math.max(0, old.length - BUDGET.heldListed)));
  return { tail: [...unread.filter((e) => !unnamed.has(e)), ...window].sort((a, b) => a.seq - b.seq), more: unnamed.size };
};

/** The held tasks from an earlier day the digest did not name, as one clause. */
const heldMore = (more: number): readonly string[] => (more === 0 ? [] : [`${plural(more, 'more task')} still held by a day’s ceiling · /resume each`]);

/** The digest as `/decisions` prints it: this repo's, newest last, with the parks counted separately because
 *  they are the ones that are still waiting for a rule to be written — then what is waiting on a `y`, and the three numbers the loop is measured by.
 *
 *  **The three numbers are the point of the digest opening at all** (part E item 2): "it is getting better" is an
 *  adjective until the one-go rate is on the screen beside it. They are shown even when nothing was decided,
 *  because a week with no decisions still has a one-go rate. */
export const digestText = (store: Pick<Store, 'recent' | 'tasks' | 'events' | 'usage'>, repo: string, now = Date.now(), shadow = ''): string => {
  const rows = store.recent(['supervisor.decided', 'decision.made', 'decision.reversed', 'task.merged', 'feedback.proposed', 'feedback.withdrawn'], SHOWN, repo);
  if (!rows.ok) return rows.error.message;
  const { tail, more } = withStillHeld(store, repo, rows.value, now);
  const lines = digestLines(tail);
  const withdrawn = withdrawnIn(tail);
  const waiting = tail.flatMap((e) => {
    const line = proposalLine(e, withdrawn);
    return line === null ? [] : [line];
  });
  const parked = tail.filter((e) => e.type === 'supervisor.decided' && e.outcome === 'parked').length;
  const shown = [...digestBody(tail, now), ...heldMore(more)];
  const decided = shown.length === 0
    ? ['briefy has decided nothing for you yet: nothing was answered, allowed or parked without asking you']
    : [...shown, '', parked === 0 ? `${String(lines.length)} decided` : `${String(lines.length - parked)} decided · ${String(parked)} parked, each waiting on the rule beside it`];
  return [...(shadow === '' ? [] : [shadow, '']), ...decided, ...(waiting.length === 0 ? [] : ['', ...waiting]), '', ...numberLines(loopNumbers(store, repo, now))].join('\n');
};
