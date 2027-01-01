// The digest: what Briefy decided while nobody was asked.
//
// At full-auto no card is raised, so the one place the user would have seen a question is gone — and a supervisor
// that decides in silence is indistinguishable from one that does nothing. So: **one line per decision**, and one
// per park naming what lets it through. Nothing here is a summary or an opinion; every line comes off a `supervisor.decided` event that a
// gate emitted at the moment it decided, so the digest cannot say something the daemon did not do.
//
// It is deliberately not a screen. The room's away line (`ui/away.ts`) is another lane's, and what it needs
// is `digestBody` and a count — one more `· n decided, m parked` clause on the line it already draws.
import type { Stamped } from '../core/events.js';
import { taskRows, type Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import { dayHeld, dayParkAsOf, dayParkStands, isDayPark } from './park.js';
import { byCost, costOf, markUndo, type Cost } from './reversal.js';
import { loopNumbers, numberLines } from './learned.js';
import { BUDGET } from '../core/budgets.js';
import { autoLine, decisionLine, digestSummary, parkOverLine, SHOWN } from '../core/digest-lines.js';
import { digestRead, type DigestRead } from '../memory/digest-read.js';

type Ranked = { readonly cost: Cost; readonly line: string };

type Sorted = { readonly days: Ranked[]; readonly ranked: Ranked[] };

/** Which parks still wait on their lift, where the caller read it: a park not among them is said as past. Which lines
 *  `^Z` would still take back (`core/undo.ts stillUndoable`): one not among them is not marked. */
type Standing = { readonly standing?: ReadonlySet<number>; readonly undoable?: ReadonlySet<number> };

/** What one decision becomes at `now`: the hoisted day's park, or a line to be ranked. */
const sortInto = (e: Stamped, into: Sorted, { now, standing, undoable }: Standing & { readonly now: number }): void => {
  const asOf = dayParkAsOf(e, now), said = (standing === undefined || standing.has(e.seq) ? decisionLine(asOf) : parkOverLine(asOf)) ?? autoLine(e);
  if (said === null) return;
  const cost = costOf(e);
  // A line taken back already, or older than `^Z` reads, keeps its rank by what it was and loses only the mark.
  const one: Ranked = { cost, line: undoable === undefined || undoable.has(e.seq) ? markUndo(said, cost) : said };
  if (dayParkStands(e, now)) into.days.push(one);
  else into.ranked.push(one);
};

/** Every decision in this tail as the digest shows it: the day's park, which changes what you have to do next,
 *  hoisted above everything, and the rest ranked by what
 *  taking them back would cost rather than by when they happened (`reversal.ts`).
 *
 *  **The day's spend is the first line** when the day's ceiling was reached: it is the reason nothing else on
 *  the list will start, and it is the daemon's whole day rather than one goal's. Only the **newest** day
 *  park is hoisted — one sentence about one daemon's day, however many spawns met it — and the others fall
 *  into the ranking with everything else rather than being dropped. So does a day park older than a day at `now`,
 *  said as that day's (`park.ts` `dayParkAsOf`): the spend it named has left the day, so it is a decision that was
 *  taken, not the reason for anything now. */
export const digestBody = (tail: readonly Stamped[], now = Date.now(), o: Standing = {}): readonly string[] => {
  const into: Sorted = { days: [], ranked: [] };
  for (const e of tail) sortInto(e, into, { ...o, now });
  const today = into.days.at(-1);
  return [
    ...(today === undefined ? [] : [today.line]),
    ...byCost([...into.days.slice(0, -1), ...into.ranked]),
  ];
};

/** How many of a held task's own decisions are read for the park that holds it: its decisions alone, so the alerts and
 *  pauses a restart writes on the held row after the park never push it out. */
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
  return taskRows(store).filter((r) => (repo === '' || r.repo === repo) && dayHeld(r)).flatMap((r) => {
    const trace = store.events(r.id, HELD_TRACE, ['supervisor.decided']);
    const park = trace.ok ? trace.value.findLast(isDayPark) : undefined;
    return park === undefined ? [] : [park];
  });
};

/** The window, with each park that still stands and that it no longer reaches, in the order they happened — how many held
 *  tasks from an earlier day were left unnamed, and which parks stand: each held task's day park, and each park still
 *  waiting on its lift (`until`). A park whose wait is over is a decision of the past. Nothing records a lift against
 *  the park it answers, so one let through before its `until` reads as waiting until then.
 *
 *  **The newest few old holds, not every one** (R20 re-review of 641c05f, must-fix): a held row stays held until a
 *  `/resume`, and a dropped goal's twenty tasks were twenty lines in every digest after it. A park that stands is
 *  never folded — it is the reason nothing starts. Each held row still costs its own read of its log: the park is
 *  found by the task, and one read of the whole log for them all is the window this exists to see past. */
const withStanding = (store: Pick<Store, 'tasks' | 'events'>, repo: string, read: DigestRead, now: number): { readonly tail: readonly Stamped[]; readonly more: number; readonly standing: ReadonlySet<number> } => {
  const shown = new Set(read.window.map((e) => e.seq)), standing = new Map([...stillHeld(store, repo), ...read.waiting].map((e) => [e.seq, e]));
  const unread = [...standing.values()].filter((e) => !shown.has(e.seq)).sort((a, b) => a.seq - b.seq);
  const old = unread.filter((e) => isDayPark(e) && !dayParkStands(e, now));
  const unnamed = new Set(old.slice(0, Math.max(0, old.length - BUDGET.heldListed)));
  return { tail: [...unread.filter((e) => !unnamed.has(e)), ...read.window].sort((a, b) => a.seq - b.seq), more: unnamed.size, standing: new Set(standing.keys()) };
};

/** The held tasks from an earlier day the digest did not name, as one clause. */
const heldMore = (more: number): readonly string[] => (more === 0 ? [] : [`${plural(more, 'more task')} still held by a day’s ceiling · /resume each`]);

const DECISION_LINES: ReadonlySet<string> = new Set(['supervisor.decided', 'decision.made', 'decision.reversed']);

/** The digest as `/decisions` prints it: this repo's newest `shown` lines (`memory/digest-read.ts` says which), then how
 *  many were decided, are still parked and were withdrawn, what else is listed, and what is left out — then the three
 *  numbers the loop is measured by.
 *
 *  **The three numbers are the point of the digest opening at all** (part E item 2): "it is getting better" is an
 *  adjective until the one-go rate is on the screen beside it. They are shown even when nothing was decided,
 *  because a week with no decisions still has a one-go rate. */
export const digestText = (store: Pick<Store, 'recent' | 'decidedCount' | 'parksWaiting' | 'tasks' | 'events' | 'usage'>, repo: string, now = Date.now(), o: { readonly shadow?: string; readonly shown?: number } = {}): string => {
  const shown = o.shown ?? SHOWN, read = digestRead(store, repo, { shown, now });
  if (!read.ok) return `briefy's decisions could not be read (${read.error.message})`;
  const { tail, more, standing } = withStanding(store, repo, read.value, now);
  const lines = [...digestBody(tail, now, { standing, undoable: read.value.undoable }), ...heldMore(more)];
  const earlier = tail.filter((e) => e.type === 'supervisor.decided' && e.outcome === 'parked' && !standing.has(e.seq)).length;
  const older = Math.max(0, read.value.decisions - tail.filter((e) => DECISION_LINES.has(e.type)).length - more);
  const decided = lines.length === 0
    ? ['briefy has decided nothing for you yet: nothing was answered, allowed or parked without asking you']
    : [...lines, '', digestSummary({ ...read.value, parked: standing.size, earlier, older, shown }, tail)];
  return [...(o.shadow === undefined || o.shadow === '' ? [] : [o.shadow, '']), ...decided, '', ...numberLines(loopNumbers(store, repo, now))].join('\n');
};
