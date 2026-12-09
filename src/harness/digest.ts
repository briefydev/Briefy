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
import { plural, TESTS_KEPT } from '../core/words.js';
import { dayHeld, dayParkAsOf, dayParkStands, isDayPark, isGoalPause } from './park.js';
import { byCost, costOf, markUndo, type Cost } from './reversal.js';
import { loopNumbers, numberLines, proposalKey, withdrawnIn } from './learned.js';
import { BUDGET, KILL } from '../core/budgets.js';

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

type Sorted = { readonly folded: Map<string, number>; readonly days: Ranked[]; readonly paused: Ranked[]; readonly ranked: Ranked[] };

/** What one decision becomes at `now`: a fold under a rule, one of the two hoisted parks, or a line to be ranked. */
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
  if (isGoalPause(e)) into.paused.push(one);
  else if (dayParkStands(e, now)) into.days.push(one);
  else into.ranked.push(one);
};

/** Every decision in this tail as the digest shows it: the two parks that change what you have to do next
 *  hoisted above everything, the routine ones folded into a clause per rule, and the rest ranked by what
 *  taking them back would cost rather than by when they happened (`reversal.ts`).
 *
 *  **The day's spend is the first line** when the day's ceiling was reached: it is the reason nothing else on
 *  the list will start, and it is the daemon's whole day rather than one goal's. A goal that stopped at its
 *  parked tasks comes next, because it is the reason part of the list stopped growing. Only the **newest** day
 *  park is hoisted — one sentence about one daemon's day, however many spawns met it — and the others fall
 *  into the ranking with everything else rather than being dropped. So does a day park older than a day at `now`,
 *  said as that day's (`park.ts` `dayParkAsOf`): the spend it named has left the day, so it is a decision that was
 *  taken, not the reason for anything now. */
export const digestBody = (tail: readonly Stamped[], now = Date.now()): readonly string[] => {
  const into: Sorted = { folded: new Map<string, number>(), days: [], paused: [], ranked: [] };
  for (const e of tail) sortInto(e, into, now);
  const today = into.days.at(-1);
  return [
    ...(today === undefined ? [] : [today.line]),
    ...into.paused.map((p) => p.line),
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

/** How many tested tasks the digest names, newest last: the evidence for what is about to be merged, not a history. */
const TESTED_SHOWN = 8;
/** Enough verdicts to hold a task's newest: every verification a task can take (its first and its retries), for the
 *  task and for its review. Read per task (2026-09-25): the repo's newest verdicts were read for all eight, and a busy
 *  crew's other verdicts pushed theirs out, so a tested task read as not judged yet. */
const JUDGED = ['the task', 'its review'] as const;
const VERIFIED_PER_TASK = JUDGED.length * (KILL.verifyRetries + 1);

/** **What the tester's tests proved, where the owner reads** (P10, §25.79 row 1). Two facts, each read from the one
 *  place that established it and neither restated: `task.tested` — the model that wrote them, and whether they
 *  failed at its tip with no build — and the verifier's own `the tester's tests` sentence on the newest verdict,
 *  which names the files and says what the builder did to them. A task whose build is not judged yet says so,
 *  rather than borrowing a verdict it has not had. A pass at the tip is said as what it is: tests that bound
 *  nothing new are not evidence, whatever the build did after. */
const testedLines = (tested: readonly Stamped[], verdicts: readonly Stamped[]): readonly string[] => {
  const kept = keptBy(verdicts);
  return tested.flatMap((e) => (e.type === 'task.tested' ? [`#${e.taskId} ${testedLine(e, kept.get(e.taskId))}`] : []));
};

/** The verifier's newest sentence on the tester's files, by task. */
const keptBy = (verdicts: readonly Stamped[]): ReadonlyMap<string, string> => {
  const kept = new Map<string, string>();
  for (const e of verdicts) {
    if (e.type !== 'task.verified') continue;
    const check = e.checks.find((c) => c.name === TESTS_KEPT);
    if (check !== undefined) kept.set(e.taskId, check.evidence);
  }
  return kept;
};

/** One task's tests, as every surface that names them says it: `kept` is the verifier's sentence, when a verdict has
 *  read them. */
const testedLine = (e: Extract<Stamped, { type: 'task.tested' }>, kept: string | undefined): string => {
  const tip = e.red ? 'failing before the build' : 'already passing before the build — they bound nothing new';
  const by = e.independent ? `${e.by},` : `${e.by}, the model that builds it — not independent —`;
  return `tested first by ${by} ${tip} · ${kept ?? `${e.files.join(', ')} — the build is not verified yet`}`;
};

const testedText = (store: Pick<Store, 'recent' | 'events'>, repo: string): readonly string[] => {
  const tested = store.recent(['task.tested'], TESTED_SHOWN, repo);
  if (!tested.ok) return [];
  const verdicts = tested.value.flatMap((e) => {
    const own = e.type === 'task.tested' ? store.events(e.taskId, VERIFIED_PER_TASK, ['task.verified']) : null;
    return own?.ok === true ? own.value : [];
  });
  return testedLines(tested.value, verdicts);
};

/** A task's own tests and verdicts, for `/report`: its one `task.tested` and every verification it can take. Read by
 *  the task — the repo's newest 2000 were read before, and a busy crew's pushed an older task's out (2026-09-25). */
const TESTS_READ = 1 + VERIFIED_PER_TASK;

/** **One task's tests, for `/report`** (P10, filed by p10-follow): the line the digest says of it — who wrote them,
 *  what they did at the tester's tip, and the verifier's sentence — or '' for a task no tester wrote any for. The
 *  done line and `/decisions` said it, and the report, which is where a reader goes for the whole of a task, did not. */
export const testsOf = (store: Pick<Store, 'events'>, taskId: string): string => {
  const rows = store.events(taskId, TESTS_READ, ['task.tested', 'task.verified']);
  const mine = rows.ok ? rows.value : [];
  const tested = mine.findLast((e) => e.type === 'task.tested');
  return tested?.type === 'task.tested' ? testedLine(tested, keptBy(mine).get(taskId)) : '';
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
 *  they are the ones that are still waiting for a rule to be written — then what is waiting on a `y`, what the
 *  testers' tests proved, and the three numbers the loop is measured by.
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
  const tests = testedText(store, repo);
  return [...(shadow === '' ? [] : [shadow, '']), ...decided, ...(waiting.length === 0 ? [] : ['', ...waiting]), ...(tests.length === 0 ? [] : ['', ...tests]), '', ...numberLines(loopNumbers(store, repo, now))].join('\n');
};
