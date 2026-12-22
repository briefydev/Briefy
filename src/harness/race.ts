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
//
// **Best of two, unasked, where it pays** (the owner's plan, 2026-10-14, step 5 S3; `BRIEFY_AUTO_EFFORT=1`, a bench arm
// until the ladder measures it). A task the size judge reads as large, on full-auto, gets a second attempt the moment
// its spec is compiled: the same brief, both marked as one race, so the evidence above picks which goes out and the
// disposition takes neither alone (`disposition.ts ours`). Two tries on the same model, not two vendors.
import { WORK_OVER, taskIn, taskRows, type Store, type TaskRow } from '../memory/store.js';
import { fixesOf } from './review.js';
import { REVIEW_FEEDBACK } from './kept-session.js';
import type { EventBus, Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { briefLine, compileIntent, RACE_LINE as MARK } from '../core/intent.js';
import type { StartTask, TaskControls } from '../tools/types.js';
import type { Profile } from './modes.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { fileChild, fileUnder } from './accounting-parent.js';
import { looksOf, pickCard } from './kept-shown.js';

const MIN_ATTEMPTS = 2;
const USD_DECIMALS = 2;
const MS_PER_S = 1000;

/** Which race a task is an attempt in, or null. */
export const raceOf = (brief: string): string | null => MARK.exec(brief)?.[1] ?? null;

/** The next race's name: one more than the races this store has seen. */
const nextRace = (rows: readonly TaskRow[]): string => `r${String(rows.filter((r) => raceOf(r.brief) !== null).length + 1)}`;

/** A large task of its own, compiled on full-auto: never a race's attempt, a goal's part, a review, a fix or a room. */
const worthTwo = (row: TaskRow | undefined, profile: Profile): row is TaskRow =>
  row !== undefined && profile === 'full-auto' && row.mode === 'implement' && raceOf(row.brief) === null && row.goalId === null && row.reviewOf === null && row.room === '';

/** The second attempt, filed and started; the first marked as attempt 1 of the same race. */
const secondAttempt = (d: { readonly store: Store; readonly bus: EventBus; readonly start: StartTask }, row: TaskRow): void => {
  const race = nextRace(taskRows(d.store));
  const marked = (n: number): string => `${row.brief}\nRace ${race} · attempt ${String(n)} of ${String(MIN_ATTEMPTS)} · ${row.adapter ?? 'same'}`;
  d.store.updateTask(row.id, { brief: marked(1) });
  // Two tries at one task spend one request (`accounting-parent.ts fileChild`).
  const second = fileChild(d.store, row, () => d.store.addTask(marked(MIN_ATTEMPTS), 'implement'));
  if (!second.ok) return;
  d.bus.emit({ type: 'task.created', taskId: second.value, brief: marked(MIN_ATTEMPTS), compiled: null });
  d.start(second.value, marked(MIN_ATTEMPTS), 'implement');
  d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: `large — a second attempt runs beside it as #${second.value}; the better by evidence goes out (race ${race})` });
};

/** The listener: a large task's compile files its second attempt, on the arm. */
const autoRaced = (d: { readonly store: Store; readonly bus: EventBus; readonly start: StartTask; readonly profile: () => Profile }) => (e: Stamped): void => {
  if (process.env['BRIEFY_AUTO_EFFORT'] !== '1' || e.type !== 'task.compiled' || e.size !== 'large') return;
  const row = taskIn(d.store, e.taskId);
  if (worthTwo(row, d.profile())) secondAttempt(d, row);
};

type Racing = { readonly store: Store; readonly bus: EventBus; readonly tasks: TaskControls; readonly parentRequest?: RequestIdentity | undefined; /** The card a race is agreed to on: it spends once per attempt. */ readonly ask: Pick };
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
  const rows = taskRows(d.store);
  const id = nextRace(rows);
  const intent = compileIntent(line.trim());
  const filed: string[] = [];
  let first: string | undefined;
  adapters.forEach((adapter, i) => {
    const brief = `${briefLine(intent)}\nRace ${id} · attempt ${String(i + 1)} of ${String(adapters.length)} · ${adapter}`;
    const task = attemptFiled(d, () => d.store.addTask(brief, intent.mode), first);
    if (!task.ok) return;
    first ??= task.value;
    d.tasks.pin(task.value, adapter);
    d.bus.emit({ type: 'task.created', taskId: task.value, brief, compiled: null });
    d.tasks.start(task.value, brief, intent.mode);
    filed.push(`#${task.value} on ${adapter}`);
  });
  return ok(`race ${id}: ${filed.join(' · ')} — the best by evidence goes out, the rest are told why they lost; where each makes a result to look at, you pick`);
};

/** `passed`: how many finished attempts' tests this attempt passes, its own included (`race-cross.ts`), of `of`. */
type Standing = { readonly row: TaskRow; readonly blocking: number; readonly passed: number; readonly of: number };

/** Evidence, best first: done beats failed; then the most attempts' tests passed; then fewest must-fix; then faster; then
 *  cheaper. Running before reading: a review is one model's opinion of a diff, a test is the code answering. Time
 *  before money: across vendors a price is not always known — a plan's own usage reads $0.00 — and the first live
 *  race went to the attempt whose cost was unknown, not the better one (2026-09-26). */
const better = (a: Standing, b: Standing): number =>
  Number(b.row.state === 'done') - Number(a.row.state === 'done') || b.passed - a.passed || a.blocking - b.blocking || a.row.updatedAt - a.row.at - (b.row.updatedAt - b.row.at) || a.row.costUsd - b.row.costUsd;

const crossSaid = (s: Standing): string => (s.of === 0 ? '' : `passed ${String(s.passed)} of ${String(s.of)} attempts' tests · `);
const why = (s: Standing): string => (s.row.state !== 'done' ? `it ${s.row.state}` : `${crossSaid(s)}${String(s.blocking)} must-fix left · $${s.row.costUsd.toFixed(USD_DECIMALS)} · ${String(Math.round((s.row.updatedAt - s.row.at) / MS_PER_S))} s`);

/** The must-fix an attempt's ending leaves, null where it ended on none: one with no change to read is never evidence to win on. */
const mustFixLeft = (e: Stamped): number | null => {
  if (e.type === 'task.reviewed') return e.blocking;
  return e.type === 'task.unreviewed' && (e.why === 'waived' || e.why === 'off') ? 0 : null;
};

export type Races = { readonly stop: () => void };

/** The coordinator: every attempt's verdict heard; the race decided once all have settled. */
/** `cross`: per finished attempt, how many of the others' tests it passes (`race-cross.ts crossPassed`); absent, none
 *  are run and the reviews decide as before. */
type Cross = (done: readonly TaskRow[]) => Promise<ReadonlyMap<string, number>>;

/** A card of yours with these answers, and the one you gave. */
export type Pick = (text: string, options: readonly string[]) => Promise<string>;

/** `start` and `profile`: where a large task's second attempt is filed from (S3); absent — a test — none is.
 *  `pick`: the card a race of results to look at asks you on; absent, every race is the evidence's to decide. */
export const createRaces = (d: { readonly store: Store; readonly bus: EventBus; readonly merge: (id: string) => Promise<Result<string, string>>; readonly cross?: Cross; readonly start?: StartTask; readonly profile?: () => Profile; readonly pick?: Pick }): Races => {
  const blocking = new Map<string, number>();
  const decided = new Set<string>();
  const say = (taskId: string, detail: string): void => {
    d.store.updateTask(taskId, { lastAction: detail });
    d.bus.emit({ type: 'task.alert', taskId, kind: 'no-take', detail });
  };
  const attemptsOf = (race: string): readonly TaskRow[] => taskRows(d.store).filter((r) => raceOf(r.brief) === race);
  /** An attempt its review sent back into its own session (`fix-line.ts fixInSession`): still `done` on its row for a
   *  moment, and about to run again. No fix task says so, as one used to; its row's last word does. */
  const sentBack = (r: TaskRow): boolean => r.lastAction.startsWith(`${REVIEW_FEEDBACK} pending`);
  /** Every attempt ended, each done one read, none sent back to its session, and no fix of one still running. */
  const settledIn = (attempts: readonly TaskRow[]): boolean => {
    const expected = Number(MARK.exec(attempts[0]?.brief ?? '')?.[3] ?? '0');
    const one = (r: TaskRow): boolean => WORK_OVER.has(r.state) && !sentBack(r) && (r.state !== 'done' || blocking.has(r.id)) && fixesOf(d.store, r.id).every((f) => WORK_OVER.has(f.state));
    return attempts.length === expected && attempts.every(one);
  };
  /** Every attempt with its evidence: its review's must-fix, and the attempts' tests it passes where `cross` runs them. */
  const standings = async (attempts: readonly TaskRow[]): Promise<Standing[]> => {
    const done = attempts.filter((r) => r.state === 'done');
    const passed = (await d.cross?.(done)) ?? new Map<string, number>();
    const of = passed.size === 0 ? 0 : done.length;
    return attempts.map((row) => ({ row, blocking: blocking.get(row.id) ?? 0, passed: passed.get(row.id) ?? 0, of }));
  };
  /** **Your pick of the finished attempts**, where there are two or more and each made a result to look at: `asked`
   *  says the card went up, `picked` is the attempt you named — '' where you named none, and the evidence stands.
   *  Never on full-auto, which asks nobody: there the evidence decides, as it always has. */
  const yours = async (race: string, done: readonly Standing[]): Promise<{ readonly asked: boolean; readonly picked: string }> => {
    // Who made each is the worker model its attempt is pinned to, as the race's own mark on its brief says it.
    const each = done.map((s) => ({ taskId: s.row.id, by: MARK.exec(s.row.brief)?.[4] ?? 'a worker', looks: looksOf(d.store, s.row.id), note: `${String(s.blocking)} must-fix left` }));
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
    if (decided.has(race) || !settledIn(attempts)) return;
    decided.add(race);
    const ranked = (await standings(attempts)).sort(better);
    // While the rivals' tests ran, a review may have sent an attempt back into its own session: it is running again,
    // and the race waits for it (seen live, 2026-11-29: the race named a winner 40 ms after an attempt was told its
    // review's must-fix, and that attempt then ran on for nothing).
    if (!settledIn(attemptsOf(race))) { decided.delete(race); return; }
    await decide(race, ranked);
  };
  /** **What can settle a race**: an attempt read, failed, let go unread; and two things a review's must-fix brings now
   *  that it goes back into the attempt's own session with no fix task (`fix-line.ts fixInSession`). The attempt done
   *  again: where it changed nothing no review follows, and a race that heard only reviews never decided (seen live,
   *  2026-11-29: both attempts done, no word). And the word that its session could not be continued, or was stopped:
   *  nothing else follows that either. */
  const ended = (e: Stamped): string => {
    if (e.type === 'task.reviewed' || e.type === 'task.failed' || e.type === 'task.unreviewed' || e.type === 'task.done') return e.taskId;
    return e.type === 'task.alert' && e.detail.startsWith(REVIEW_FEEDBACK) ? e.taskId : '';
  };
  /** **Whether an attempt done again is one its review has not read**: it ended on another commit than the one that
   *  review read (`review.upTo`). Its must-fix count is then of work that is gone, and a fresh review is due
   *  (`reclaim.ts reviewDue`): the race forgets the count and waits for that review. On the same commit the session
   *  changed nothing, no review comes, and the count stands (seen live: "No deck change needed", and no review after). */
  const unread = (row: TaskRow, e: Stamped): boolean => e.type === 'task.done' && e.completion !== undefined && e.completion.head !== (row.review?.upTo ?? '');
  const heard = (e: Stamped): void => {
    const id = ended(e);
    if (id === '') return;
    const left = mustFixLeft(e);
    if (left !== null) blocking.set(id, left);
    const row = taskIn(d.store, id);
    if (row === undefined) return;
    if (unread(row, e)) blocking.delete(id);
    const race = raceOf(row.brief);
    if (race !== null) void settle(race);
  };
  const stopHeard = d.bus.subscribe(heard);
  const start = d.start;
  const profile = d.profile;
  const stopAuto = start === undefined || profile === undefined ? (): void => undefined : d.bus.subscribe(autoRaced({ store: d.store, bus: d.bus, start, profile }));
  return {
    stop: () => {
      stopHeard();
      stopAuto();
    },
  };
};
