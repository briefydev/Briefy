// **The loop that ends re-explaining** (part E item 2). Two things mean the owner had to say something a task left
// out: a **review gap whose fix the owner merged**, and a **merge Briefy decided on that the owner then undid**. Each
// becomes one candidate acceptance line, proposed once, and on `y` it is kept as `feedback`, tagged with the mode and
// the paths it came from, so the next task of that mode carries it in its omission list (`harness/spec.ts`).
//
// A `/tell` is not a source: what the owner told reaches the task it was told to, as written, and nothing reads its
// words to make a standing requirement of them. A verifier's refusal is not one either (task row 114): every line it
// offered was a check's own name, and the check already holds that line.
//
// **Nothing here accepts a line on the owner's behalf.** The card is a plain question with `y` and `n`, deliberately
// not put through the gate (`permissions.ts`): `never ask me` silences acts, and this is not an act.
import type { EventBus, Stamped } from '../core/events.js';
import type { Asker } from './ask.js';
import type { Curator } from '../memory/curator.js';
import { parseWorkerOutput } from '../workers/report.js';
import { taskIn, taskRows, type Store } from '../memory/store.js';
import { paneOf } from './findings.js';
import { fixedIn } from './fix-line.js';
import { blockingIn, blockingOf } from './severity.js';

/** One acceptance line the owner should not have to say twice: what it requires, where it came from, and what it
 *  is scoped to. `shall` is the SHALL half of an EARS line — `omissionsFor` supplies the WHEN. */
export type Candidate = {
  readonly shall: string;
  /** Where it came from, said on the card: a review whose fix the owner merged, or a merge they undid. */
  readonly source: 'review' | 'reversal';
  readonly taskId: string;
  readonly mode: string;
  readonly paths: readonly string[];
};

/** How a candidate is scoped, as tags on the kept row. A prefix because tags are one flat list and `implement`
 *  could otherwise be a path and `src/ui` a mode; the retrieval reads them back through the same two functions
 *  (R7), so a tag written one way and read another cannot happen. */
const modeTag = (mode: string): string => `mode:${mode}`;
const pathTag = (path: string): string => `path:${path}`;

export const tagsFor = (c: Candidate): readonly string[] => [modeTag(c.mode), ...c.paths.map(pathTag)];

/** **Which kept corrections this task carries: the ones tagged with its mode and no path** (part E item 2). The store's
 *  index covers a fact's tags, so plain recall already finds a path-tagged correction for a line that names the path;
 *  `mode:implement` it finds only for a line that happens to contain the word, and this is the case nothing else
 *  reaches. Nothing here reads the task's line for paths. */
export const carriedFor = (rows: readonly { readonly text: string; readonly tags: readonly string[] }[], o: { readonly mode: string }): readonly string[] =>
  [...new Set(rows.filter((r) => r.tags.includes(modeTag(o.mode)) && !r.tags.some((t) => t.startsWith(pathTag('')))).map((r) => r.text))];

// ── the two sources ─────────────────────────────────────────────────────────────────────────────────────────

/** What the task was doing and what it touched, read off the row: a correction is about a shape of work and a
 *  set of files, and those are the two things that decide which later task carries it. */
type Work = { readonly mode: string; readonly paths: readonly string[] };

const NO_WORK: Work = { mode: '', paths: [] };

const workOf = (store: Pick<Store, 'task'>, taskId: string): Work => {
  const row = taskIn(store, taskId);
  if (row === undefined) return NO_WORK;
  const report = row.report === null ? null : parseWorkerOutput(row.report);
  return { mode: row.mode, paths: report?.kind === 'report' ? report.changes.map((c) => c.path) : [] };
};

/** A review gap **the owner took the fix for**: their own `/merge` of the fix task (never a merge Briefy decided).
 *  The filing is not the acceptance — every blocker files its fix task unasked, so a review that was simply wrong
 *  used to come back as "keep it as a standing line?" before anybody had read it (2026-09-24 drive: three false
 *  must-fix, each offered as a rule). A fix the owner killed, or a task merged over its findings, taught nothing. */
const fromReview = (store: Pick<Store, 'tasks' | 'task'>, e: Extract<Stamped, { type: 'task.merged' }>): { readonly reviewed: string; readonly shall: string; readonly paths: readonly string[] } | null => {
  if (e.auto) return null;
  const fix = taskIn(store, e.taskId);
  const reviewed = fix === undefined ? null : fixedIn(store, fix);
  if (reviewed === null) return null;
  const { findings } = paneOf(store, reviewed.id);
  const worst = blockingIn(findings)[0];
  if (worst === undefined) return null;
  return { reviewed: reviewed.id, shall: `not leave what the review found in ${worst.path}: ${worst.claim}`, paths: [worst.path] };
};

/** The candidate this event is worth, or null. Pure but for the row it reads the mode and paths off (R7: one
 *  place decides what each source is worth, and the test table is that place's table). */
export const candidateOf = (store: Pick<Store, 'tasks' | 'task'>, e: Stamped): Candidate | null => {
  if (e.type === 'task.merged') {
    const found = fromReview(store, e);
    return found === null ? null : { shall: found.shall, source: 'review', taskId: found.reviewed, mode: workOf(store, found.reviewed).mode, paths: found.paths };
  }
  if (e.type === 'task.reverted') {
    return { shall: `not land ${e.summary} the way #${e.taskId} did — its merge was undone`, source: 'reversal', taskId: e.taskId, ...workOf(store, e.taskId) };
  }
  return null;
};

// ── proposing it, once, and keeping it only on `y` ───────────────────────────────────────────────────────────

/** What the card says. The source is named because it is the difference between a refusal and an opinion, and
 *  the owner answers the two differently. */
const SAYS: Readonly<Record<Candidate['source'], string>> = {
  review: 'the review found this and you merged its fix',
  reversal: 'you undid a merge briefy decided on',
};

const cardText = (c: Candidate): string =>
  `#${c.taskId}: ${SAYS[c.source]}. Keep it as a standing line for every ${c.mode} task${c.paths.length === 0 ? '' : ` touching ${c.paths.join(', ')}`}?\n  ${c.shall}`;

const YES_NO: readonly string[] = ['y', 'n'];
const PROPOSED = 'feedback.proposed';
/** How far back "proposed once" looks. A digest the owner never opened is still a proposal that was made. */
const SEEN = 400;

/** Has this line already been put to them, or already kept? Either way it is not proposed again — a digest that
 *  repeats itself is the re-explaining this module exists to end, arriving from the other side.
 *
 *  `put` is this process's own record and is not an optimisation: the store's copy of an event exists because
 *  **another** subscriber writes it, so reading `recent` alone would make "proposed once" depend on which
 *  listener the bus happens to call first. The store answers for the days before this process started; the set
 *  answers for this one. */
const already = (store: Pick<Store, 'recent' | 'byKind'>, repo: string, put: ReadonlySet<string>, shall: string): boolean => {
  if (put.has(shall)) return true;
  const kept = store.byKind('feedback', repo);
  if (kept.ok && kept.value.some((m) => m.text === shall)) return true;
  const seen = store.recent([PROPOSED], SEEN, repo);
  return seen.ok && seen.value.some((e) => e.type === 'feedback.proposed' && e.shall === shall);
};

export type LoopDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly curator: Curator;
  readonly asker: Asker;
  readonly repo: string;
  /** Nobody is asked here — full-auto, or `never ask me` kept (2026-09-25, the owner: "why does it keep asking in
   *  fully auto mode"): the proposal is still announced, so the digest carries it, and no card goes up. */
  readonly quiet?: () => boolean;
};

/** A lesson as two tasks would say it: the task it was said on is the one word that differs (a reversal's "#4"). */
const gist = (c: Candidate): string => `${c.source}\n${c.mode}\n${c.shall.replaceAll(`#${c.taskId}`, '#')}`;
/** The events a lesson that needs a second task is read back from: the owner's merge of a fix. */
const SAID = ['task.merged'];

/** **A review's finding needs two tasks to say so** (S9): one task's merged fix is a note to that task, and only a
 *  second task of that mode producing the same finding makes it a line for every task of the kind. The owner's `y` on
 *  the card is what keeps it. `heard` is this process's record and the store the days before it, as in `already`. */
const twice = (store: Pick<Store, 'recent' | 'tasks' | 'task'>, repo: string, heard: Map<string, Set<string>>, c: Candidate): boolean => {
  const key = gist(c);
  const tasks = heard.get(key) ?? new Set<string>();
  heard.set(key, tasks.add(c.taskId));
  if (tasks.size > 1) return true;
  const before = store.recent(SAID, SEEN, repo);
  return before.ok && before.value.some((e) => {
    const was = candidateOf(store, e);
    return was !== null && was.taskId !== c.taskId && gist(was) === key;
  });
};

// ── what a withdrawal names (the digest reads it) ───────────────────────────────────────────────────────────────

/** One proposal, as a withdrawal names it. */
export const proposalKey = (p: { readonly taskId: string; readonly shall: string }): string => `${p.taskId}\n${p.shall}`;

/** The proposals these events withdraw, by `proposalKey`. */
export const withdrawnIn = (events: readonly Stamped[]): ReadonlySet<string> => new Set(events.flatMap((e) => (e.type === 'feedback.withdrawn' ? [proposalKey(e)] : [])));

export type Loop = { readonly stop: () => void };

/** The loop itself: one subscriber over the bus, so nothing that emits a merge or a reversal has to know this
 *  exists (R16). A candidate is announced as `feedback.proposed` **before** the card
 *  goes up, so the digest carries it whether or not anybody was there to answer (R29 — the event is the fact).
 *
 *  **The card is a question, not a permission.** It never reaches the gate, so `never ask me` does not
 *  answer it: the owner says `y` or the line is not kept, which is the item's one out-of-scope turned into the
 *  only path there is. */
export const createLoop = (d: LoopDeps): Loop => {
  const put = new Set<string>();
  const heard = new Map<string, Set<string>>();
  /** A lesson: a review's finding with a scope, said on two tasks, or an undone merge. */
  const lesson = (c: Candidate | null): c is Candidate => c !== null && c.shall !== '' && c.mode !== '' && (c.source === 'reversal' || twice(d.store, d.repo, heard, c));
  const offer = async (c: Candidate): Promise<void> => {
    put.add(c.shall);
    d.bus.emit({ type: 'feedback.proposed', taskId: c.taskId, shall: c.shall, source: c.source, mode: c.mode, paths: [...c.paths] });
    if (d.quiet?.() === true) return;
    const answer = await d.asker.ask(cardText(c), YES_NO, { taskId: c.taskId, kind: 'question' });
    if (answer.trim().toLowerCase() !== 'y') return;
    d.curator.propose({ text: c.shall, kind: 'feedback', tags: [...tagsFor(c)], source: `loop:${c.source}:${c.taskId}`, provenance: 'user', confidence: 1 });
  };
  const off = d.bus.subscribe((e) => {
    const c = candidateOf(d.store, e);
    // **No mode, no candidate.** A correction is scoped by the shape of work it was made about, and a row this
    // store has never seen cannot say what that was — so there is nothing to learn and nothing to tag it with.
    if (!lesson(c) || already(d.store, d.repo, put, c.shall)) return;
    // **Off this dispatch.** Announcing a proposal from inside another event's dispatch puts a second event on
    // the bus before the first one has finished being delivered, and every listener then sees two where one was
    // emitted (E42's bus probe counts exactly that). The card is a conversation with the owner; nothing about it
    // belongs on the emitting path.
    setImmediate(() => void offer(c));
  });
  return { stop: off };
};

// ── the three numbers ───────────────────────────────────────────────────────────────────────────────────────
//
// The digest's own measurements, per repo, all off rows Briefy already wrote — the three, and since 2026-10-06 the two
// outcomes a change to what Briefy learns is judged by: reviews that blocked, merges undone. Nothing here is an estimate:
// a number the owner is shown beside a claim about getting faster has to be countable, or it is an adjective
// with a decimal point in it.

/** "This week" — the window the one-go rate is read over, written the way `core/budgets.ts` writes a duration. */
const WEEK_MS = 604_800_000;
/** A cap on the week's milestones, not a window: at a verdict and a done per task it is thousands of tasks. */
const WEEK_READ = 20_000;
const PERCENT = 100;
const DECIMALS = 1;

export type LoopNumbers = {
  /** Reports accepted on the first try, this week. */
  readonly oneGo: string;
  /** How many times the owner had to say something again, per task that finished. */
  readonly reExplains: string;
  /** Tokens spent per task that was accepted. */
  readonly tokensPerTask: string;
  /** Reviewed tasks whose **first** review found something blocking, this week (the learning plan's yardstick, 2026-10-06). */
  readonly reviewBlocked: string;
  /** This week's merges the owner undid since (`task.reverted`): the real outcome a passing verdict can hide. */
  readonly reverted: string;
};

const rate = (k: number, n: number): string => (n === 0 ? 'nothing yet' : `${String(Math.round((k / n) * PERCENT))}% (${String(k)}/${String(n)})`);
const per = (total: number, n: number): string => (n === 0 ? 'nothing yet' : (total / n).toFixed(DECIMALS));

/** The **first** verdict on each task: a task the verifier refused once and passed on the retry did not go in one
 *  go, and counting its last verdict would report the retry as the success. */
const firstVerdicts = (tail: readonly Stamped[]): readonly boolean[] => {
  const first = new Map<string, boolean>();
  for (const e of tail) if (e.type === 'task.verified' && !first.has(e.taskId)) first.set(e.taskId, e.passed);
  return [...first.values()];
};

/** The first review of each task, and whether it found something blocking: a fix round that cleared it later does not
 *  make the first draft one a review let through. */
const firstReviews = (tail: readonly Stamped[]): readonly boolean[] => {
  const first = new Map<string, boolean>();
  for (const e of tail) if (e.type === 'task.reviewed' && !first.has(e.taskId)) first.set(e.taskId, blockingOf(e) > 0);
  return [...first.values()];
};

/** The week's merges, and those of them undone since: a merge older than the week is out of the count either way. */
const undoneMerges = (tail: readonly Stamped[]): { readonly merged: number; readonly undone: number } => {
  const merged = new Set(tail.flatMap((e) => (e.type === 'task.merged' ? [e.taskId] : [])));
  const undone = new Set(tail.flatMap((e) => (e.type === 'task.reverted' && merged.has(e.taskId) ? [e.taskId] : [])));
  return { merged: merged.size, undone: undone.size };
};

/** The week's worker tokens, off the ledger: every billed `worker.usage` is a ledger row (`legs-usage.ts relayUsage`), and
 *  the gauge's ticks between them carry none. The events move into a finished task's tape; the ledger stays. */
const weekTokens = (store: Pick<Store, 'usage' | 'tasks'>, repo: string, since: number): number => {
  const mine = new Set(taskRows(store).filter((t) => (t.repo ?? '') === repo).map((t) => t.id));
  const rows = store.usage({ path: 'worker', since });
  return (rows.ok ? rows.value : []).reduce((n, r) => (r.taskId !== null && mine.has(r.taskId) ? n + r.input + r.output : n), 0);
};

/** **A week read as a week** (2026-09-25): the newest 2000 of these kinds, usage rows among them, was about twenty
 *  minutes of twenty workers — "this week" was the last twenty minutes. */
export const loopNumbers = (store: Pick<Store, 'recent' | 'usage' | 'tasks'>, repo: string, now: number): LoopNumbers => {
  const rows = store.recent(['task.verified', 'task.done', 'feedback.proposed', 'task.reviewed', 'task.merged', 'task.reverted'], WEEK_READ, repo, { at: now - WEEK_MS });
  const tail = rows.ok ? rows.value : [];
  const verdicts = firstVerdicts(tail);
  const accepted = tail.filter((e) => e.type === 'task.done').length;
  const said = tail.filter((e) => e.type === 'feedback.proposed').length;
  const tokens = weekTokens(store, repo, now - WEEK_MS);
  const reviews = firstReviews(tail);
  const { merged, undone } = undoneMerges(tail);
  return {
    oneGo: rate(verdicts.filter(Boolean).length, verdicts.length),
    reExplains: per(said, accepted),
    tokensPerTask: per(tokens, accepted),
    reviewBlocked: rate(reviews.filter(Boolean).length, reviews.length),
    reverted: rate(undone, merged),
  };
};

/** The three numbers as the digest prints them, and as the room's away line will once that lane takes it: one
 *  row, because three numbers on three rows is a report and this is a glance. */
export const numberLines = (n: LoopNumbers): readonly string[] => [
  `one go: ${n.oneGo} · re-explains per task: ${n.reExplains} · tokens per accepted task: ${n.tokensPerTask}`,
  // The outcomes the learning plan is judged by (2026-10-06): a change to what Briefy learns stays only if these move.
  `review blocked first time: ${n.reviewBlocked} · merges undone: ${n.reverted}`,
];
