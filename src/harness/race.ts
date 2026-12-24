// **Best of N, chosen by evidence** (the owner, 2026-09-26: "think out of the box … no limits"). Tools that run many
// agents at once leave the choosing to a person: ten attempts, ten diffs, you pick. Briefy picks. `/race <line>` files
// the same work once per worker adapter this machine has — one vendor's model beside another's — each pinned, each gated, reviewed and
// fixed as any task is. When every attempt has settled, the evidence decides: one that failed is out; then the most of
// the attempts' tests passed, its own included (`race-cross.ts`: running beats reading); then the fewest must-fix left
// standing; then the faster; then the cheaper. The winner goes out as a lone task would (`disposition.ts wonRace`: the
// same verdict on its review, the dial asked again, then the disposition's own merge: its PR, the merge gate); each
// loser is told why it lost.
//
// **Two results to look at, and you pick** (`kept-shown.ts pickCard`). Where every finished attempt's checks kept a
// file Briefy drew a sheet of — a film, a deck — the evidence cannot say which is the better one, so the race asks you:
// one card, each result with where its sheet is, and your answer is the winner. Nobody answering leaves it to the
// evidence, said as such. And a machine with one worker model signed in races two tries on it: two cuts to pick from.
import { WORK_OVER, taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { fixesOf } from './review.js';
import { REVIEW_FEEDBACK } from './kept-session.js';
import type { EventBus, Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { briefLine, compileIntent } from '../core/intent.js';
import type { TaskControls } from '../tools/types.js';
import type { Profile } from './modes.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { fileChild, fileUnder } from './accounting-parent.js';
import { filedAs, type AsPerson, type Origin } from '../memory/work-origin.js';
import { looksOf, pickCard } from './kept-shown.js';

const MIN_ATTEMPTS = 2;
const USD_DECIMALS = 2;
const MS_PER_S = 1000;

/** Which race a task is an attempt in, or null. */
export const raceOf = (row: { readonly origin?: TaskRow['origin'] }): string | null => (row.origin?.kind === 'race' ? row.origin.ref : null);

/** The next race's name: one more than the races this store has seen. */
const nextRace = (rows: readonly TaskRow[]): string => `r${String(rows.filter((r) => raceOf(r) !== null).length + 1)}`;

type Racing = { readonly store: Store; readonly bus: EventBus; readonly tasks: TaskControls; readonly parentRequest?: RequestIdentity | undefined; /** On a turn of the person's own: its attempts are theirs. */ readonly asPerson?: AsPerson | undefined; /** The card a race is agreed to on: it spends once per attempt. */ readonly ask: Pick };
/** Every attempt of one race spends one request: the line's, or else the first attempt's (`accounting-parent.ts`). */
const attemptFiled = (d: Racing, file: () => Result<string, Error>, first: string | undefined): Result<string, Error> => {
  const asked = d.parentRequest;
  if (asked !== undefined) return fileUnder(d.store, () => ok(asked), file);
  return first === undefined ? file() : fileChild(d.store, { id: first }, file);
};

/** Who runs a race here: every worker adapter signed in, or the only one twice — two tries on one model. */
const runnersOf = (adapters: readonly string[]): readonly string[] => (adapters.length === 1 ? [...adapters, ...adapters] : adapters);

const RACE = 'race', CANCEL = 'cancel';
/** `/race <line>`: one attempt per worker adapter, each pinned to its own, once you agree on a card that names the work
 *  and each model an attempt spends on. */
export const startRace = async (d: Racing, line: string): Promise<Result<string, string>> => {
  const adapters = runnersOf(d.tasks.adapters());
  if (line.trim() === '') return err('usage: /race <what to build> — the same work on every worker model here, the best by evidence goes out');
  if (adapters.length < MIN_ATTEMPTS) return err('a race needs a worker model signed in — this machine has none');
  const card = `Run “${line.trim()}” as ${String(adapters.length)} attempts at once, on ${[...new Set(adapters)].join(' and ')}? Each attempt spends its model’s usage, and the best by evidence goes out.`;
  if ((await d.ask(card, [RACE, CANCEL])) !== RACE) return err('no race was started');
  const id = nextRace(taskRows(d.store));
  const intent = compileIntent(line.trim());
  const filed: string[] = [];
  let first: string | undefined;
  const brief = briefLine(intent);
  for (const adapter of adapters) {
    const origin: Origin = { kind: 'race', ref: id, facts: { attempts: adapters.length, by: adapter } };
    const task = attemptFiled(d, () => d.store.addTaskFrom(d.asPerson?.(origin) ?? origin, brief, intent.mode), first);
    if (!task.ok) continue;
    first ??= task.value;
    d.tasks.pin(task.value, adapter);
    d.bus.emit({ type: 'task.created', taskId: task.value, brief, compiled: null, ...filedAs(taskIn(d.store, task.value)) });
    d.tasks.start(task.value, brief, intent.mode);
    filed.push(`#${task.value} on ${adapter}`);
  }
  return ok(`race ${id}: ${filed.join(' · ')} — the best by evidence goes out, the rest are told why they lost; where each makes a result to look at, you pick`);
};

/** `passed`: how many finished attempts' tests this attempt passes, its own included (`race-cross.ts`), of `of`. */
type Standing = { readonly row: TaskRow; readonly blocking: number; readonly passed: number; readonly of: number };

/** Evidence, best first: done beats failed; then the most attempts' tests passed, since a test is the code answering; then a
 *  review that read it; then fewest must-fix; then faster; then cheaper, last because a price is not always known. */
const better = (a: Standing, b: Standing): number =>
  Number(b.row.state === 'done') - Number(a.row.state === 'done') || b.passed - a.passed || Number(notReviewed(a)) - Number(notReviewed(b)) || a.blocking - b.blocking || a.row.updatedAt - a.row.at - (b.row.updatedAt - b.row.at) || a.row.costUsd - b.row.costUsd;

/** An attempt whose review could not read it: its count of must-fix is no evidence. */
const notReviewed = (s: Standing): boolean => s.row.review?.state === 'failed';
const leftSaid = (s: Standing): string => (notReviewed(s) ? 'not reviewed' : `${String(s.blocking)} must-fix left`);
const crossSaid = (s: Standing): string => (s.of === 0 ? '' : `passed ${String(s.passed)} of ${String(s.of)} attempts' tests · `);
const why = (s: Standing): string => (s.row.state !== 'done' ? `it ${s.row.state}` : `${crossSaid(s)}${leftSaid(s)} · $${s.row.costUsd.toFixed(USD_DECIMALS)} · ${String(Math.round((s.row.updatedAt - s.row.at) / MS_PER_S))} s`);

/** The must-fix an attempt's ending leaves, null where it ended on none: one with no change to read is never evidence to win on. */
const mustFixLeft = (e: Stamped): number | null =>
  e.type === 'task.reviewed' ? e.blocking : e.type === 'task.unreviewed' && (e.why === 'waived' || e.why === 'off') ? 0 : null;

export type Races = { readonly stop: () => void };

/** `cross`: per finished attempt, how many of the others' tests it passes (`race-cross.ts crossPassed`); absent, none
 *  are run and the reviews decide as before. */
type Cross = (done: readonly TaskRow[]) => Promise<ReadonlyMap<string, number>>;

/** A card of yours with these answers, and the one you gave. */
export type Pick = (text: string, options: readonly string[]) => Promise<string>;

/** The coordinator: a race is decided once all its attempts have settled. `pick`: the card a race of results to look at asks you on; absent, every race is the evidence's to decide.
 *  `profile`: the dial in force, since full-auto asks nobody. */
export const createRaces = (d: { readonly store: Store; readonly bus: EventBus; readonly merge: (id: string) => Promise<Result<string, string>>; readonly cross?: Cross; readonly profile?: () => Profile; readonly pick?: Pick }): Races => {
  const decided = new Set<string>();
  const say = (taskId: string, detail: string): void => {
    d.store.updateTask(taskId, { lastAction: detail });
    d.bus.emit({ type: 'task.alert', taskId, kind: 'no-take', detail });
  };
  /** The must-fix the reviews left on an attempt, read off its own events so a restart keeps it; null where none read it as it stands. */
  const leftOn = (row: TaskRow): number | null => {
    const read = d.store.events(row.id, Number.MAX_SAFE_INTEGER, ['task.reviewed', 'task.unreviewed', 'task.done']);
    return (read.ok ? read.value : []).reduce<number | null>((left, e) => (unread(row, e) ? null : mustFixLeft(e) ?? left), null);
  };
  /** Whether an earlier Briefy said this race's word (`say`) on the attempt; a history that cannot be read is no licence to decide again. */
  const toldOf = (race: string) => (row: TaskRow): boolean => {
    const read = d.store.events(row.id, Number.MAX_SAFE_INTEGER, ['task.alert']);
    return !read.ok || read.value.some((e) => e.type === 'task.alert' && e.detail.startsWith(`race ${race}: `));
  };
  const attemptsOf = (race: string): readonly TaskRow[] => taskRows(d.store).filter((r) => raceOf(r) === race);
  /** An attempt its review sent back into its own session (`fix-line.ts fixInSession`): still `done` on its row for a
   *  moment, and about to run again. No fix task says so, as one used to; its row's last word does. */
  const sentBack = (r: TaskRow): boolean => r.lastAction.startsWith(`${REVIEW_FEEDBACK} pending`);
  /** Every attempt ended, each done one read, none sent back to its session, and no fix of one still running. */
  const settledIn = (attempts: readonly TaskRow[]): boolean => {
    const expected = attempts[0]?.origin?.facts?.attempts ?? 0;
    const one = (r: TaskRow): boolean => WORK_OVER.has(r.state) && !sentBack(r) && (r.state !== 'done' || leftOn(r) !== null) && fixesOf(d.store, r.id).every((f) => WORK_OVER.has(f.state));
    return attempts.length === expected && attempts.every(one);
  };
  /** Every attempt with its evidence: its review's must-fix, and the attempts' tests it passes where `cross` runs them. */
  const standings = async (attempts: readonly TaskRow[]): Promise<Standing[]> => {
    const done = attempts.filter((r) => r.state === 'done');
    const passed = (await d.cross?.(done)) ?? new Map<string, number>();
    const of = passed.size === 0 ? 0 : done.length;
    return attempts.map((row) => ({ row, blocking: leftOn(row) ?? 0, passed: passed.get(row.id) ?? 0, of }));
  };
  /** **Your pick of the finished attempts**, where there are two or more and each made a result to look at: `asked`
   *  says the card went up, `picked` is the attempt you named — '' where you named none, and the evidence stands.
   *  Never on full-auto, which asks nobody: there the evidence decides, as it always has. */
  const yours = async (race: string, done: readonly Standing[]): Promise<{ readonly asked: boolean; readonly picked: string }> => {
    // Who made each is the worker its attempt was filed for.
    const each = done.map((s) => ({ taskId: s.row.id, by: s.row.origin?.facts?.by ?? 'a worker', looks: looksOf(d.store, s.row.id), note: leftSaid(s) }));
    if (d.pick === undefined || d.profile?.() === 'full-auto' || each.length < MIN_ATTEMPTS || each.some((one) => one.looks.length === 0)) return { asked: false, picked: '' };
    const card = pickCard(race, each);
    return { asked: true, picked: card.picked(await d.pick(card.text, card.options).catch(() => '')) ?? '' };
  };
  /** The race's word, said and acted on: each other attempt told why it lost, the winner taken as a lone task is. */
  const announce = async (race: string, ranked: readonly Standing[], winner: Standing, said: { readonly lost: (s: Standing) => string; readonly won: string }): Promise<void> => {
    for (const s of ranked.filter((one) => one !== winner)) say(s.row.id, `race ${race}: lost to #${winner.row.id} — ${said.lost(s)}`);
    const merged = await d.merge(winner.row.id);
    say(winner.row.id, `race ${race}: won — ${said.won}${merged.ok ? '' : ` · not taken: ${merged.error}`}`);
  };
  /** The settled race, decided: by you where its results are ones to look at, else by the evidence. */
  const decide = async (race: string, ranked: readonly Standing[]): Promise<void> => {
    const asked = await yours(race, ranked.filter((s) => s.row.state === 'done'));
    // The card can stand for hours. An attempt dropped, killed or taken by hand meanwhile is no longer one to take:
    // each is read again, and neither your pick nor the evidence's goes to one that is not done now.
    const left = ranked.filter((s) => taskIn(d.store, s.row.id)?.state === 'done');
    const [first] = left;
    if (first === undefined) {
      for (const s of ranked) say(s.row.id, `race ${race}: no attempt finished — ${why(s)}`);
      return;
    }
    const picked = left.find((s) => s.row.id === asked.picked);
    if (picked !== undefined) { await announce(race, ranked, picked, { lost: () => `you picked #${picked.row.id}`, won: 'you picked it' }); return; }
    const lead = !asked.asked ? '' : asked.picked === '' ? 'nobody picked, so the evidence did: ' : `#${asked.picked} is no longer done, so the evidence did: `;
    await announce(race, ranked, first, { lost: (s) => `${lead}${why(s)} against ${why(first)}`, won: `${lead}${why(first)}` });
  };
  const settle = async (race: string): Promise<void> => {
    const attempts = attemptsOf(race);
    if (decided.has(race) || !settledIn(attempts) || attempts.some(toldOf(race))) return;
    decided.add(race);
    const ranked = (await standings(attempts)).sort(better);
    // While the rivals' tests ran, a review may have sent an attempt back into its own session: the race waits for it.
    if (!settledIn(attemptsOf(race))) { decided.delete(race); return; }
    await decide(race, ranked);
  };
  /** **What can settle a race**: an attempt read, failed or let go unread; one done again, since where it changed nothing no
   *  review follows; and the word that its session could not be continued, or was stopped. */
  const ended = (e: Stamped): string => {
    if (e.type === 'task.reviewed' || e.type === 'task.failed' || e.type === 'task.unreviewed' || e.type === 'task.done') return e.taskId;
    return e.type === 'task.alert' && e.detail.startsWith(REVIEW_FEEDBACK) ? e.taskId : '';
  };
  /** **Whether an attempt done again is one its review has not read**: it ended on another commit than that review read, so
   *  its count is of work that is gone and a fresh review is due (`reclaim.ts reviewDue`). On the same commit it stands. */
  const unread = (row: TaskRow, e: Stamped): boolean => e.type === 'task.done' && e.completion !== undefined && e.completion.head !== (row.review?.upTo ?? '');
  // What settled a race may have been heard by the Briefy before this one. One with an attempt already merged was settled by hand.
  for (const race of new Set(taskRows(d.store).map(raceOf))) if (race !== null && attemptsOf(race).every((r) => r.state !== 'merged')) void settle(race);
  return { stop: d.bus.subscribe((e) => {
    const row = taskIn(d.store, ended(e)), race = row === undefined ? null : raceOf(row);
    if (race !== null) void settle(race);
  }) };
};
