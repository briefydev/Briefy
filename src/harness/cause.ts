// **Why a task ended badly, as one word** (the harness research, 2026-10-01, lever 2). The owner's store held 43
// failed or blocked tasks, and only 3 of them were a worker writing the wrong code: 15 were the folder (gone, or not a
// repo yet), 6 the vendor's process, 4 a worker that never sent its report, 5 a budget, 6 a task blocked behind
// another, 4 stopped by the owner. A failure rate with the causes mixed says nothing about what to fix; MAST
// ("Why do multi-agent LLM systems fail?") makes the same point for agent systems at large. So every ending is read
// into one cause here, from the words the harness itself wrote — never a model's reading of them.
//
// Order matters: the first rule that matches is the cause. `blocked` and `stopped` are read before the rest because
// their messages quote the failure they stand behind.
import { requestReliabilityText } from './request-reliability.js';
import type { Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import { CONFLICT_WORD, FOR_AN_UPDATE } from '../core/words.js';
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { DEPENDABILITY_EVENTS, dependabilityLine, dependabilityOf, dependabilityTarget, type Dependability } from './dependability.js';
import { isHealLine } from './main-watch.js';
import { blockingOf } from './severity.js';
import { PLAN_LIMIT } from '../workers/room-refusal.js';
import { overItsCap } from './watch.js';

export type Cause = 'conflict' | 'stopped' | 'blocked' | 'setup' | 'quota' | 'vendor' | 'protocol' | 'budget' | 'flake' | 'checks' | 'other';

/** A `report ` that a reason follows on its line. The line's first is the one read on from (row 41): as `report
 *  .*(?:unreadable|did not parse)`, a message of `no report …` was read on from each and cost the square of it. */
const LINE_BREAK = /[\n\r\u2028\u2029]/u;
const REASON = /unreadable|did not parse/u;
const REPORT = 'report ';
const unreadReport = (message: string): boolean =>
  message.split(LINE_BREAK).some((line) => line.includes(REPORT) && REASON.test(line.slice(line.indexOf(REPORT) + REPORT.length)));

const RULES: readonly (readonly [Cause, Pick<RegExp, 'test'>])[] = [
  // From the words' own module: `conflict.ts` is in a load cycle with this one, and a test that loaded it first built
  // this rule while its constant was still unset, so every conflict read as `other`.
  ['conflict', new RegExp(`^${CONFLICT_WORD}: `, 'u')],
  ['stopped', /^killed by you\b|stopped by (?:you|Briefy)\b/u],
  ['blocked', /^blocked\b/u],
  ['setup', /repo folder is gone|is not a git repo|before the folder was a git project|not a repo of yours|failed at boot/u],
  ['quota', { test: (message) => PLAN_LIMIT.test(message) || /usage limit|session limit|rate limit|quota/iu.test(message) }],
  ['flake', /was green and has been red/u],
  ['budget', { test: (message) => overItsCap(message) || /tokens spent: over the task budget|max_turns|maximum number of turns|legs? cap|over its budget|daily ceiling/iu.test(message) }],
  ['protocol', { test: (message) => /returned no report|no report or checkpoint/u.test(message) || unreadReport(message) }],
  ['vendor', /exited with code|worker threw|ECONN|ENOTFOUND|network|timed? ?out/iu],
  ['checks', /^verifier\b|checks? failed|hollow|tester's files/u],
];

/** The one cause of a failed task's message (its row's summary, or the `task.failed` event's words). */
export const causeOf = (message: string): Cause => RULES.find(([, re]) => re.test(message))?.[0] ?? 'other';

/** Failed rows counted by cause, most first: what `/failures` says and what a bench run reads. */
export const tally = (messages: readonly string[]): readonly (readonly [Cause, number])[] => {
  const counts = new Map<Cause, number>();
  for (const m of messages) counts.set(causeOf(m), (counts.get(causeOf(m)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
};

const ENDED_BADLY: ReadonlySet<string> = new Set(['failed', 'blocked']);
const NEWEST = 3;
const SAID_CHARS = 90;

/** `/failures`: this repo's failed and blocked tasks by cause, and the newest few as they ended — so "what keeps
 *  going wrong" is answered by the board, before anyone asks a model. */
export const failuresText = (rows: readonly TaskRow[], repo: string): string => {
  const mine = rows.filter((r) => r.repo === repo);
  const bad = mine.filter((r) => ENDED_BADLY.has(r.state));
  if (bad.length === 0) return `no failed task in this repo (${String(mine.length)} filed)`;
  const by = tally(bad.map((r) => r.summary)).map(([c, n]) => `${c} ${String(n)}`).join(' · ');
  const newest = [...bad].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, NEWEST);
  return [`${String(bad.length)} of ${String(mine.length)} tasks ended badly — ${by}`, ...newest.map((r) => `  #${r.id} ${causeOf(r.summary)} — ${r.summary.slice(0, SAID_CHARS)}`)].join('\n');
};

// **Each day's yield** (the root-fix plan, step 0, 2026-10-22): work that went from filed to finished with nothing
// stopping it, per day, and what stopped the rest. Every later change to how work runs is judged by this one number,
// so it is read from what the harness wrote and never from a model's reading of it. A day is the day the work was filed.
const DAYS = 7;
const PERCENT = 100;
/** Enough rows for a busy week of these kinds (about 1,850 a day on 2026-10-20..22, 1,600 of them alerts). */
const DAY_READ = 20_000;
const DAY_EVENTS: readonly string[] = [...new Set([
  'task.reviewed', 'task.failed', 'task.paused', 'task.told', 'task.alert', 'task.merged', 'goal.merged',
  'turn.started', 'turn.steered', ...DEPENDABILITY_EVENTS,
])];
const FINISHED: ReadonlySet<string> = new Set(['done', 'merged']);

type Stop = 'review' | 'failed' | 'paused' | 'told' | 'queue';
const STOPS: readonly Stop[] = ['review', 'failed', 'paused', 'told', 'queue'];
const perStop = (count: (s: Stop) => number): Readonly<Record<Stop, number>> => ({ review: count('review'), failed: count('failed'), paused: count('paused'), told: count('told'), queue: count('queue') });
const TWO_DIGITS = 2;

/** What stopped a task, if this event did: a review that found something blocking, a failure, a pause — not the one an
 *  update makes, which the next daemon resumes by itself — a person's words, apart from those a `/resume` carries, or
 *  the merge queue sending its merge back (`merge-queue.ts`). */
type Stopped = { readonly taskId: string; readonly stop: Stop } | null;
const stopped = (s: Stop | null, taskId: string): Stopped => (s === null ? null : { taskId, stop: s });
/** What the harness stopped: a blocking review, a failure, a pause of its own. */
const workStop = (e: Stamped): Stopped => {
  if (e.type === 'task.reviewed') return stopped(blockingOf(e) > 0 ? 'review' : null, e.taskId);
  if (e.type === 'task.failed') return stopped('failed', e.taskId);
  return e.type === 'task.paused' ? stopped(e.why === FOR_AN_UPDATE ? null : 'paused', e.taskId) : null;
};
const stopOf = (e: Stamped): Stopped => {
  if (e.type === 'task.told') return stopped(e.by === undefined && e.atResume !== true ? 'told' : null, e.taskId);
  if (e.type === 'task.alert') return stopped(e.kind === 'queue-out' ? 'queue' : null, e.taskId);
  return workStop(e);
};

export type Day = {
  readonly day: string;
  readonly dependability: Dependability;
  /** Work filed that day: a task you or a goal asked for, not a review or the fix of one. */
  readonly work: number;
  readonly clean: number;
  readonly unfinished: number;
  readonly stops: Readonly<Record<Stop, number>>;
  /** Fix tasks a review filed that day — after a review task, or a one-call review with no row — and how they ended. */
  readonly fixes: { readonly filed: number; readonly merged: number; readonly failed: number };
  /** "Fix main: it is red at …" tasks filed that day (`main-watch.ts`). */
  readonly heals: number;
  /** Tasks and goals merged that day. */
  readonly landed: number;
};

const dayOf = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getMonth() + 1).padStart(TWO_DIGITS, '0')}-${String(d.getDate()).padStart(TWO_DIGITS, '0')}`;
};

/** The days from `days - 1` days before `now`'s up to it, oldest first, by the machine's own clock. */
const dayStarts = (now: number, days: number): readonly number[] => {
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() - (days - 1));
  return Array.from({ length: days }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i).getTime());
};

/** The next midnight: a day that changes its clocks is 23 or 25 hours long. */
const dayAfter = (start: number): number => {
  const d = new Date(start);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};

/** This repo's days, from its rows and the events of these kinds since the first day began. */
export const yieldByDay = (rows: readonly TaskRow[], events: readonly Stamped[], o: { readonly repo: string; readonly now: number; readonly days?: number; readonly goals?: readonly GoalRow[] }): readonly Day[] => {
  const mine = rows.filter((r) => r.repo === o.repo);
  const goals = (o.goals ?? []).filter((g) => g.repo === o.repo);
  const starts = dayStarts(o.now, o.days ?? DAYS);
  const stopped = new Map<string, Set<Stop>>();
  const landed = new Map<string, number>();
  for (const e of events.filter((e) => e.at >= (starts[0] ?? o.now) && e.at <= o.now)) {
    if (e.type === 'task.merged' || e.type === 'goal.merged') landed.set(dayOf(e.at), (landed.get(dayOf(e.at)) ?? 0) + 1);
    const s = stopOf(e);
    if (s !== null) stopped.set(s.taskId, (stopped.get(s.taskId) ?? new Set()).add(s.stop));
  }
  return starts.map((start) => {
    const filed = mine.filter((r) => r.at >= start && r.at < dayAfter(start));
    const work = filed.filter((r) => r.mode === 'implement' && r.reviewOf === null);
    const fixes = filed.filter((r) => r.mode === 'implement' && r.reviewOf !== null);
    const stopsOf = (r: TaskRow): ReadonlySet<Stop> => stopped.get(r.id) ?? new Set();
    return {
      day: dayOf(start),
      dependability: dependabilityOf(mine, goals, events, { start, end: dayAfter(start), now: o.now }),
      work: work.length,
      clean: work.filter((r) => FINISHED.has(r.state) && stopsOf(r).size === 0).length,
      unfinished: work.filter((r) => !FINISHED.has(r.state)).length,
      stops: perStop((s) => work.filter((r) => stopsOf(r).has(s)).length),
      fixes: { filed: fixes.length, merged: fixes.filter((r) => r.state === 'merged').length, failed: fixes.filter((r) => r.state === 'failed').length },
      heals: work.filter((r) => isHealLine(r.brief)).length,
      landed: landed.get(dayOf(start)) ?? 0,
    };
  });
};

const share = (k: number, n: number): string => (n === 0 ? 'nothing filed' : `${String(Math.round((k / n) * PERCENT))}% clean (${String(k)}/${String(n)})`);

const dayLine = (label: string, d: Omit<Day, 'day'>): string => {
  const stops = STOPS.filter((s) => d.stops[s] > 0).map((s) => `${s} ${String(d.stops[s])}`);
  return [
    `  ${label}  ${share(d.clean, d.work)}`,
    ...(stops.length === 0 ? [] : [`stopped: ${stops.join(' · ')}`]),
    ...(d.unfinished === 0 ? [] : [`${String(d.unfinished)} not finished`]),
    ...(d.fixes.filed === 0 ? [] : [`review fixes ${String(d.fixes.merged)} merged, ${String(d.fixes.failed)} failed of ${String(d.fixes.filed)}`]),
    ...(d.heals === 0 ? [] : [`fix-main ${String(d.heals)}`]),
    `landed ${String(d.landed)}`,
    dependabilityLine(d.dependability),
  ].join(' · ');
};

const summed = (days: readonly Day[]): Omit<Day, 'day'> => {
  const sum = (f: (d: Day) => number): number => days.reduce((n, d) => n + f(d), 0);
  return {
    work: sum((d) => d.work),
    clean: sum((d) => d.clean),
    unfinished: sum((d) => d.unfinished),
    stops: perStop((s) => sum((d) => d.stops[s])),
    fixes: { filed: sum((d) => d.fixes.filed), merged: sum((d) => d.fixes.merged), failed: sum((d) => d.fixes.failed) },
    heals: sum((d) => d.heals),
    landed: sum((d) => d.landed),
    dependability: {
      person: sum((d) => d.dependability.person), lost: sum((d) => d.dependability.lost),
      stuck: sum((d) => d.dependability.stuck), held: sum((d) => d.dependability.held),
      restarts: sum((d) => d.dependability.restarts), redFull: sum((d) => d.dependability.redFull), observed: days.some((d) => d.dependability.observed),
    },
  };
};

/** `/failures days`: the week's yield, a line a day and one for the week. */
export const daysText = (days: readonly Day[]): string =>
  [
    dependabilityTarget(days),
    'work filed each day that finished with nothing stopping it — no blocking review, no failure, no pause but an update’s, no words of yours, not sent back by the merge queue',
    'person steps include steering sessions; stuck and held are at day end (today: now); main red full counts stored observations only — unrecorded full runs are unknown',
    ...days.map((d) => dayLine(d.day, d)),
    dayLine(`${String(days.length)} days`, summed(days)),
  ].join('\n');

/** Read every page: a busy store must not turn missing events into a zero. */
const eventsIn = (store: Pick<Store, 'recent'>, types: readonly string[], repo: string | undefined, window: { readonly at?: number; readonly until: number }): Result<readonly Stamped[], Error> => {
  const events: Stamped[] = [];
  let seq = 0;
  for (;;) {
    const read = store.recent(types, DAY_READ, repo, { ...window, seq, order: 'oldest' });
    if (!read.ok) return read;
    events.push(...read.value);
    const last = read.value.at(-1);
    if (read.value.length < DAY_READ || last === undefined) return ok(events);
    seq = last.seq + 1;
  }
};

export const failuresByDay = (store: Store, repo: string, now: number): string => {
  const since = dayStarts(now, DAYS)[0] ?? now;
  const events = eventsIn(store, DAY_EVENTS, repo, { at: since, until: now + 1 });
  if (!events.ok) return events.error.message;
  const history = eventsIn(store, DEPENDABILITY_EVENTS, repo, { until: since });
  if (!history.ok) return history.error.message;
  const boots = eventsIn(store, ['daemon.up'], undefined, { at: since, until: now + 1 });
  if (!boots.ok) return boots.error.message;
  const previous = store.recent(['daemon.up'], 1, undefined, { until: since });
  if (!previous.ok) return previous.error.message;
  const goals = store.goals();
  if (!goals.ok) return goals.error.message;
  const tasks = store.tasks();
  if (!tasks.ok) return tasks.error.message;
  const all = [...previous.value, ...boots.value, ...history.value, ...events.value].sort((a, b) => a.at - b.at || a.seq - b.seq);
  return [requestReliabilityText(store, repo), daysText(yieldByDay(tasks.value, all, { repo, now, goals: goals.value }))].join('\n\n');
};
