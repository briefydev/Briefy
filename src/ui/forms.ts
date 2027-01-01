// Every event, its one drawn form (UITodo C — the flow map). The conversation contains only: your turns on a
// spine, the compiled block, C2's tool grammar, streamed replies, and the things that need you. Everything
// else lives on the room's task rows, the S1 live block, or the transcript — so a task's lifecycle reaches the
// conversation as a C2 pair (`⏺ verb subject … fact` / `⎿ result … right`) or not at all, never as a sentence
// of dim prose. The prose channel this replaces turned one typed line into thirty-eight lines (R27) and, once
// trimmed, still read as a wall of grey; a form is a row the Screens page can be pointed to.
//
// `null` means the board already says it: `task.done` is the room's `⇡ ready` row, a verifier that passed is
// the ordinary case, a card you answered closes without an `answered always` orphan.
import { workLabel } from '../core/goal.js';
import { flat } from './markdown.js';
import { goalOutcome, goalTally, type Stamped } from '../core/events.js';
import type { Line, Question } from './state.js';
import { kOf, minutes, shortClock } from './paint/units.js';
import { KILL } from '../core/budgets.js';
import { backForWork, renewedLine } from '../core/repo.js';
import { submodulesSaid } from '../core/submodules.js';
import { STOPPED_BY_BRIEFY, notesSaid, plural, stoppedBy, unaskedSaid, WAITS_FOR_START } from '../core/words.js';
import { blockingOf, mustFixLine } from '../harness/severity.js';
import { couldNotRead } from '../harness/reviewed.js';
import { IMPORTED } from '../memory/kinds.js';
import { memoryRef, writtenLine } from '../memory/rules.js';
import { faultOf, taskFailed } from '../harness/fault.js';
import { provedOnCard, provedSaid, type Proved } from './proved.js';
import { withFault } from '../core/fault.js';
import { headlineOf } from '../workers/report.js';
import { planBackSaid } from '../providers/keys.js';
import { isSaved, madeNews, type Saved } from '../core/made.js';

type Pair = Extract<Line, { readonly kind: 'pair' }>;
type Memo = Extract<Line, { readonly kind: 'memo' }>;

/** Files a merge names before it folds the rest into a count. */
const MERGED_FILES = 4;
/** The head of what a finished task left you to decide: a row of its own, a question a row under it. */
const OPEN_QUESTIONS = 'open questions';

/** A pair's drawn words are each one line (`markdown.ts flat`): they wrap to the pane, never cut at a count, so a
 *  worker's multi-line summary, a goal's reason or a heredoc's command reaches the row as words, never as a raw `\n`
 *  inside a cell. `why` is the trace's and the card's, and keeps its lines. */
const pair = (o: { readonly key?: string; readonly ink?: Pair['ink']; readonly verb: string; readonly subject: string; readonly fact?: string; readonly result?: string; readonly right?: string; readonly why?: string; readonly fault?: Pair['fault']; readonly task?: string; readonly live?: Pair['live'] }): Pair => ({
  kind: 'pair',
  key: o.key ?? `${o.verb} ${o.subject}`,
  ink: o.ink ?? 'accent',
  verb: o.verb,
  subject: flat(o.subject),
  fact: flat(o.fact ?? ''),
  result: flat(o.result ?? ''),
  right: flat(o.right ?? ''),
  ...(o.why === undefined ? {} : { why: o.why }),
  ...withFault(o.fault),
  ...(o.task === undefined || o.task === '' ? {} : { task: o.task }),
  ...(o.live === undefined ? {} : { live: o.live }),
});

/** The one row a running task has in the conversation (C4): its number and its line, and under it — drawn live
 *  off the tree, never stored — what it is on, how long, what it has cost. Keyed as the digest is, so the finish
 *  **upgrades this row in place**: no new row, no jump. Until then a task appeared in chat only when it was done. */
export const runningForm = (taskId: string, brief: string): Pair => pair({ key: `done:${taskId}`, verb: `#${taskId}`, subject: brief, task: taskId, live: { taskId, says: 'doing' } });

const memo = (text: string): Memo => ({ kind: 'memo', text });

/** Memory written because *you* said something is a receipt and stays. Memory written by a worker or the repo
 *  scan is already counted on the line that finished the task, and listed by `/memory`; a workflow the curator
 *  learned (T9) is said on the goal's own line, and reconfirmed by every goal done after — never news. `/import`'s
 *  own answer lists every line it kept and knew (task row 52), so a memo each would say all of it twice. */
/** …and `settings`: a rule the settings dialog keeps shows where it stands there, as a theme picked there does (task row 97). */
const QUIET_SOURCES = ['task:', 'scan', 'permission:', 'workflows', IMPORTED, 'settings'];
const fromUser = (source: string): boolean => !QUIET_SOURCES.some((q) => source.startsWith(q));

/** What the curator took, as a count — it rides the finished task's trace rather than a memo of its own. */
const keptOf = (e: Extract<Stamped, { type: 'task.done' }>): string => {
  const parts = [e.kept.facts === 0 ? '' : plural(e.kept.facts, 'fact'), e.kept.decisions === 0 ? '' : plural(e.kept.decisions, 'decision')].filter((p) => p !== '');
  return parts.length === 0 ? '' : `kept ${parts.join(', ')}`;
};

/** A finished worker, in the rows a finish is worth: **what changed** and where it waits, and **what needs
 *  you**; the next key is the `?` overlay's. Everything else — the checks by name, the decisions, the lessons, the
 *  findings — is `/report`, which is long because it was asked for.
 *
 *  The room's `⇡ ready` row is the state; it is not the *answer* — a developer who has been reading the conversation
 *  would have to go and look at a rail to find out that the thing they asked for is done.
 *
 *  **The headline, and what needs you**: the first row is the report's headline, never the worker's story (`headlineOf`
 *  — a summary stored before the contract held is its first sentence), and where the worker left questions the rows
 *  under it are `open questions` and one line each, whole — never joined and cut, which would hide every question after
 *  the first. A note, never `needs you`: nothing waits on them and the work merges; a question that holds work is a
 *  card. Where it left none, the line is the headline alone. `verified`, or what stands in its place (`proved.ts`), and
 *  what the curator kept are the trace's, off the face, never lost. */
const finished = (e: Extract<Stamped, { type: 'task.done' }>, proved: Proved): Pair => {
  const needs = [...(e.needs ?? []), ...(e.leftOpen ?? [])];
  const gate = [provedSaid(proved, e.taskId), keptOf(e)].filter((part) => part !== '').join(' · ');
  const done = pair({
    key: `done:${e.taskId}`,
    verb: `#${e.taskId}`,
    subject: headlineOf(e.summary),
    task: e.taskId,
    // The branch, once. `firstDone` has ridden this event since the day the branch did and nothing had ever
    // read it: the repo's first finish is the one moment the room has to teach that the work waits on a branch
    // until it is merged, and every finish after it is a line that says the same thing to someone who knows.
    fact: e.firstDone ? e.branch : '',
    why: gate,
  });
  // Each question is one flat line of its own (`pair` flattens a field whole, which would join them back up).
  return needs.length === 0 ? done : { ...done, result: [OPEN_QUESTIONS, ...needs.map((q) => `• ${flat(q)}`)].join('\n') };
};

/** The one moment the product rewrites the working tree without being asked reads differently from the one the
 *  developer typed (R29): a merge by disposition says it was taken for you. **A typed merge is on the record too**
 *  (task row 62, the R20 review): `/merge` and `m` answer in the corner, which expires, and the task's card went on
 *  offering `m merge` and its peek over work already merged — nothing in the conversation said it had landed. */
const merged = (e: Extract<Stamped, { type: 'task.merged' }>, proved: Proved): Pair => {
  const shown = e.files.slice(0, MERGED_FILES);
  const rest = e.files.length > shown.length ? ` … +${String(e.files.length - shown.length)} more` : '';
  const files = shown.length === 0 ? '' : `${shown.join(', ')}${rest}`;
  const taken = [provedOnCard(proved, e.taskId), e.note === undefined ? 'reviewed clean' : `note: ${e.note}`, files, submodulesSaid(e.submodules)].filter((part) => part !== '').join(' · ');
  return e.auto
    ? pair({ key: `merged:${e.taskId}`, verb: `#${e.taskId}`, task: e.taskId, subject: `taken for you · ${e.branch}`, result: taken })
    : pair({ key: `merged:${e.taskId}`, verb: `#${e.taskId}`, task: e.taskId, subject: `merged · ${e.branch}`, result: [files, submodulesSaid(e.submodules)].filter((part) => part !== '').join(' · ') });
};

/** **Where Briefy saved what the work made, or why not** (`core/made.ts madeNews`): a row every client draws, so a take
 *  on full-auto and a race's win say it too — their merge line goes nowhere you read (the review of PR #513). */
const savedRow = (e: Saved): Pair => {
  const said = madeNews(e);
  return pair({ key: said.key, ...(said.ok ? {} : { ink: 'fail' as const }), verb: `#${said.taskId}`, task: said.taskId, subject: said.subject, result: said.result });
};

/** One review, one row, whichever shape it took (fix 4): a session's is keyed by its task and reads `#23 → #26`;
 *  a one-call review has no task of its own (`reviewTaskId` ''), so it is keyed by the task it read and reads
 *  `#23 · one call`. The price row and the verdict share the key, so the verdict lands on the row that promised it. */
const reviewRow = (e: { readonly taskId: string; readonly reviewTaskId: string }): { readonly key: string; readonly subject: string } =>
  e.reviewTaskId === '' ? { key: `review-of:${e.taskId}`, subject: `#${e.taskId} · one call` } : { key: `review:${e.reviewTaskId}`, subject: `#${e.taskId} → #${e.reviewTaskId}` };

/** What a one-call review's row says until its verdict lands: a clock word, never a fact to keep after it. */
export const READING = 'reading the diff';
const NO_BLOCKERS = 'no blockers';

/** The review pair's second row: the verdict, under the `⏺ review #23 → #26` that `review.priced` drew. */
const reviewed = (e: Extract<Stamped, { type: 'task.reviewed' }>): Pair =>
  ({ ...pair({ ...reviewRow(e), verb: 'review', task: e.taskId, result: verdictSaid(e), right: e.adapter }), ...(verdictClear(e) ? { clear: true as const } : {}), ...unaskedOf(e) });
/** The change nobody asked for as a part of its own, and the verdict without it, for a card that folds them apart. */
const unaskedOf = (e: Extract<Stamped, { type: 'task.reviewed' }>): { readonly unasked?: { readonly said: string; readonly rest: string } } => {
  const said = unaskedSaid(e.findings, e.taskId);
  return said === '' ? {} : { unasked: { said, rest: verdictSaid(e, { unasked: false }) } };
};

/** Nothing in the review's way, and all of it read: what its sign says. */
export const verdictClear = (e: Pick<Extract<Stamped, { type: 'task.reviewed' }>, 'blocking' | 'blockers' | 'findings' | 'unread'>): boolean => blockingOf(e) === 0 && e.unread === undefined;

/** **A review's verdict in the words every surface says it in** — the review row, the decision to merge
 *  (`offer-card.ts`) and `/report`'s **Review** (walk 2, 2026-11-28): read off the reviewer's own `task.reviewed`. */
export const verdictSaid = (e: Pick<Extract<Stamped, { type: 'task.reviewed' }>, 'taskId' | 'blocking' | 'blockers' | 'findings' | 'found' | 'fixTaskId' | 'inSession' | 'unread'>, o: { readonly unasked: boolean } = { unasked: true }): string => {
  // The blocking set, not the fix-task count: a `must-fix` the reviewer raised stands in the way whether or not
  // a fix task took it, and this row said `no blockers` over four of them (T57 row 1).
  const blocking = blockingOf(e);
  const notes = notesSaid(e, blocking), unasked = o.unasked ? unaskedSaid(e.findings, e.taskId) : '';
  // Only claim a fix is coming when one was actually filed: the round is spent after the first (R29). Where they go back
  // into the writer's own session (`inSession`, the sixth walk, 2026-11-29) no fix task is filed and none is yours, and
  // the session's own line says where they went (`fix-line.ts fixInSession`): said here too, it was said twice.
  const takes = e.inSession === true ? '' : e.fixTaskId === '' ? ' → yours to fix · the round is spent' : ` → #${e.fixTaskId} takes them`;
  const unread = e.unread === undefined ? [] : [couldNotRead(e.unread)];
  // What changed that nobody asked for leads, so the good news after it is never where reading stops.
  const verdict = [...unread, ...(unasked === '' ? [] : [unasked]), ...(blocking > 0 ? [`${mustFixLine(blocking)}${takes}`] : unread.length > 0 ? [] : [NO_BLOCKERS])].join(' · ');
  return `${verdict}${notes}`;
};

/** A review announces its cost before it spends it (M11.5): the `⏺` half of the pair. A one-call review has no
 *  session to price and no clock of its own — the row it read is settled — so its head says what it is; and so does a
 *  session with no earlier review to price it from (`ms` 0): "no review on record yet" stood on the card over the
 *  verdict (the repeat walk, 2026-11-28), where the clock word goes once a verdict lands (`task-card.ts factText`). */
const priced = (e: Extract<Stamped, { type: 'review.priced' }>): Pair =>
  e.reviewTaskId === ''
    ? pair({ ...reviewRow(e), verb: 'review', task: e.taskId, fact: READING })
    : pair({ ...reviewRow(e), verb: 'review', task: e.taskId, fact: e.ms === 0 ? READING : `${minutes(e.ms)} · ~${kOf(e.tokens)}`, live: { taskId: e.reviewTaskId, says: 'reading' } });

/** **The line a pair takes the place of** (`state.ts place`): the one with its key, else — for a review's verdict — the
 *  newest of its task's review heads still waiting on one; -1, none. A one-call review run on a reviewer's row is priced
 *  by that row's id and answered as one call (`harness/review.ts`), so the two halves never shared a key, and the head
 *  stood on above the verdict — `review · #4 · no review on record yet` over `review · one call · no blockers` (the
 *  repeat walk, 2026-11-28). */
/** **A verdict answers every review head of its task still open** (2026-12-04): a review asked while the checks ran
 *  is priced as its reviewer job, and the end that takes or replaces it says its own head (`harness/review.ts
 *  sayReviewing`); one verdict lands on one of them, and a head left on `reading the diff` over it would read as a
 *  review still going. */
export const answeredHead = (l: Line, form: Pair): boolean =>
  form.verb === 'review' && form.result !== '' && l.kind === 'pair' && l.verb === 'review' && l.task === form.task && l.result === '';

export const placedAt = (lines: readonly Line[], form: Pair): number => {
  const keyed = lines.findIndex((l) => l.kind === 'pair' && l.key === form.key);
  if (keyed >= 0 || form.verb !== 'review' || form.result === '') return keyed;
  return lines.findLastIndex((l) => l.kind === 'pair' && l.verb === 'review' && l.task === form.task && l.result === '');
};

/** A worker that never started: `⏺ #26 codex → raw-ollama` / `⎿ couldn't start`. The detail is ours, written
 *  as `subject · result` at the source (harness/tasks.ts), and only the rotation writes it — it is the one
 *  no-start that carries `why` (the vendor's own exit text, for the transcript alone). A task parked on
 *  purpose also says `no-start`, with its reason already on its row (R20 review: the room drew a red pair for
 *  a task that had not failed); it draws nothing here. The daemon's own warning (no task) is still said. */
/** A task acting outside the mode it was filed under is one line, kept: the chip says it for thirty seconds to
 *  whoever is at the terminal, and a row shows a reason only once it has failed — so without this the fact is
 *  gone on the next attach, which is the shape of the defect it exists to report (R20 review, 25.23 #44). */
const misfiled = (e: Extract<Stamped, { type: 'task.alert' }>): Pair => {
  const [why = '', ...outcome] = e.detail.split(' — ');
  return pair({ key: `misfiled:${e.taskId}`, ink: 'fail', verb: `#${e.taskId}`, task: e.taskId, subject: why, result: outcome.join(' — ') });
};

/** An alert the supervisor *acted* on: it rotated the worker and the task carried on. It was invisible —
 *  a rotation writes no `task.failed`, so the only trace was the row's `lastAction`, which the worker's next
 *  tool call overwrites (`legs.ts` writes the tool name there) and `task.failed` blanks. So the room never said
 *  that the model under a task had changed.
 *  A thing the supervisor does to your work is said where you are looking; a thing that merely *is* stays on
 *  the row. That is the line — not "every alert is noise" (R20 review) and not "draw them all". */
/** `rotate` joined them (§27 P8): a worker changed under your task for a reason you would act on — the verifier
 *  would not take a lighter worker's report (`relight.ts`), or a worker rotated off its task may still be running
 *  (`pool.ts`). The detail — which session replaced which — stays on `worker.rotated`, which the room does not draw. */
const ACTED: ReadonlySet<string> = new Set(['model-mismatch', 'rotate', 'granted']);

/** What briefy **decided**, rather than what stopped: the three above, what it read the checks contract as
 *  (`declared`), the hold it chose (`no-take`) and the files git ignores it set aside as a checkout went (`kept`). All
 *  of them draw, and all of them draw in accent — red is for work that stopped.
 *
 *  **`no-take` joined them** (2026-09-22 drive, row 5). It is the word for "your work stopped short of landing,
 *  and here is where it stands", written to the row and to the bus, and drawn by neither the conversation nor the
 *  front. Under full-auto that is the one line the mode exists to end on. */
const DECIDED: ReadonlySet<string> = new Set(['declared', 'no-take', 'pr', 'kept', ...ACTED]);

/** Which of the rest the room says at all: everything briefy decided, and the one no-start that carries the
 *  vendor's own exit text — or the daemon's own warning, which has no task. A task parked on purpose says
 *  `no-start` too, with its reason already on its row, and draws nothing here. */
const drawn = (e: Extract<Stamped, { type: 'task.alert' }>): boolean => DECIDED.has(e.kind) || (e.kind === 'no-start' && (e.why !== undefined || e.taskId === ''));

const alerted = (e: Extract<Stamped, { type: 'task.alert' }>): Pair | null => {
  if (e.kind === 'misfiled') return misfiled(e);
  if (!drawn(e)) return null;
  // `declared` is what briefy read the checks contract as, said where the task is: a task no check gates (row 41,
  // 2026-10-01 — said, where it used to be a commit nobody typed), or a declaration of none it refreshed (T70).
  // Accent, not red, for anything briefy *did* or decided — and a rotation it chose. The task is still running and
  // better off; red is for work that stopped.
  // A task waiting on your start (`WAITS_FOR_START`) was parked on purpose: the accent, never the red of a failure.
  const routine = DECIDED.has(e.kind) || e.detail.startsWith(WAITS_FOR_START);
  const [subject = '', ...rest] = e.detail.split(' · ');
  return pair({ key: `alert:${String(e.seq)}`, ink: routine ? 'accent' : 'fail', verb: e.taskId === '' ? 'briefy' : workLabel(e.taskId), task: e.taskId, subject: subject, result: rest.join(' · '), ...(e.why === undefined || e.why === '' ? {} : { why: e.why }) });
};

/** Briefy answering a worker's open question **for** you, out of what it already knows (§27 P8). It is a
 *  decision it made on your behalf, so it is one line with its reason — the question, and the answer it gave —
 *  and the words in full are the trace's (`why`, which the room never draws).
 *
 *  Only `from: 'memory'` is a decision. `user` is you answering a card, which the card itself already showed;
 *  `parked` is the task waiting, which its row already says. */
const answered = (e: Extract<Stamped, { type: 'task.answered' }>): Pair | null =>
  e.from === 'memory'
    ? pair({ key: `answered:${e.taskId}:${String(e.seq)}`, verb: `#${e.taskId}`, task: e.taskId, subject: `answered from memory · ${e.question}`, fact: e.answer, why: e.answer })
    : null;

/** A failure upgrades the task's one row in place (C4). A stop you made is not a failure (T66 row 2):
 *  `#6 stopped · by you with /kill`, not `failed`. **The chat draws a failure as its glass card** (design 286,
 *  slice 3, `conversation.ts pairRows`): what failed, why and the step that carries on, all read out of `why` by the
 *  card (`harness/fault.ts`) — the task's failure in the one set of words the corner and the composer's fix read too
 *  (`taskFailed`), whole, never cut to a row. Its result is what failed, whole too, for the readers of the row itself. */
const failedPair = (e: Extract<Stamped, { type: 'task.failed' }>): Pair | null => {
  // Briefy tidying away a review it no longer needs is no news: the review that counts says its verdict.
  if (e.message.startsWith(STOPPED_BY_BRIEFY)) return null;
  const by = stoppedBy(e.message);
  if (by !== null) return pair({ key: `done:${e.taskId}`, verb: `#${e.taskId}`, task: e.taskId, subject: 'stopped', result: by });
  return pair({ key: `done:${e.taskId}`, ink: 'fail', verb: `#${e.taskId}`, task: e.taskId, subject: 'failed', result: faultOf(e.message, e.fault).what, why: taskFailed(e.taskId, e.message), fault: e.fault });
};

const accepted = (e: Extract<Stamped, { type: 'task.review-accepted' }>): Pair =>
  pair({ key: `accepted:${e.taskId}:${e.upTo}`, verb: e.noted === undefined ? 'owner accepted' : 'review noted', subject: `#${e.taskId}`, task: e.taskId, result: e.noted ?? `${mustFixLine(e.findings.length)} remain open in follow-up tasks ${e.followups}` });
type TaskEvent = Extract<Stamped, { type: 'task.done' | 'task.failed' | 'task.paused' | 'task.merged' | 'task.reviewed' | 'task.alert' | 'task.answered' | 'review.priced' }>;
const TASK_TYPES: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.paused', 'task.merged', 'task.reviewed', 'task.alert', 'task.answered', 'review.priced']);
const isTaskEvent = (e: Stamped): e is TaskEvent => TASK_TYPES.has(e.type);

const taskForm = (e: TaskEvent, proved: Proved): Line | null => {
  switch (e.type) {
    case 'task.done':
      // A review still speaks through its verdict and never through its own done line: two lines for one review
      // is the noise this file exists to keep out.
      return e.reviewOf === null ? finished(e, proved) : null;
    case 'task.failed':
      return failedPair(e);
    case 'task.paused':
      // Waiting, not failed (row 8): the line says who asked and names the one command that carries on.
      return pair({ key: `done:${e.taskId}`, verb: `#${e.taskId}`, task: e.taskId, subject: `paused ${e.why}`, result: e.lift });
    case 'task.merged':
      return merged(e, proved);
    case 'task.reviewed':
      return reviewed(e);
    case 'task.alert':
      return alerted(e);
    case 'task.answered':
      return answered(e);
    case 'review.priced':
      return priced(e);
  }
};

type MemoryEvent = Extract<Stamped, { type: 'memory.written' | 'memory.duplicate' | 'memory.expired' | 'memory.forgotten' | 'memory.dropped' | 'memory.disputed' }>;
const MEMORY_TYPES: ReadonlySet<string> = new Set(['memory.written', 'memory.duplicate', 'memory.expired', 'memory.forgotten', 'memory.dropped', 'memory.disputed']);
const isMemoryEvent = (e: Stamped): e is MemoryEvent => MEMORY_TYPES.has(e.type);

/** A task found a fact wrong (row 52). A worker's own fact lapses by itself; anyone else's stands until a person says
 *  otherwise, so the line names the one way to. */
const disputedLine = (e: Extract<MemoryEvent, { type: 'memory.disputed' }>): Memo =>
  memo(`disputed: ${e.text} — ${e.why}${e.until === null ? ` · /forget ${memoryRef(e.id)} if so` : ' · it lapses unless a task relies on it'}`);

const memoryForm = (e: MemoryEvent): Line | null => {
  switch (e.type) {
    // A correction that replaces an older fact used to say only "kept", so the room reported both rules as held
    // while `/memory rule` listed one — the developer was told the opposite of what memory did (bugs.md open 6,
    // R29, 2026-09-05). Since row 52 the line is the phone's and the ack's own: "replaced", with what it was.
    case 'memory.written':
      return fromUser(e.source) ? memo(writtenLine(e)) : null;
    case 'memory.duplicate':
      return fromUser(e.source) ? memo(`already known: ${e.text}`) : null;
    // A worker's note that aged out (14 d) leaves as it came: no one's word put it there, so no receipt takes it
    // away — the same rule as QUIET_SOURCES. Reads skip it the moment its date passes; the sweep on attach is
    // garbage collection days later, in whichever repo opens next, so the line named a non-event, seven times
    // into another repo's chat (T34, 2026-09-20). `/memory` is the place to look; `/forget` still says `forgot:`.
    case 'memory.expired':
      return null;
    case 'memory.forgotten':
      return e.quiet === true ? null : memo(`forgot: ${e.text}`);
    case 'memory.disputed':
      return disputedLine(e);
    // A rule that did not fit is the one memory event the developer must see: it is the difference between a
    // rule that was obeyed and one the worker was never told (A3). It keeps its alert row (UITodo C).
    case 'memory.dropped':
      return pair({ key: `dropped:${e.taskId}:${String(e.seq)}`, ink: 'fail', verb: `#${e.taskId}`, task: e.taskId, subject: `${plural(e.rules.length, 'rule')} never reached the worker`, result: e.rules.join(' · ') });
  }
};

type GoalEvent = Extract<Stamped, { type: 'goal.planning' | 'goal.planned' | 'goal.approved' | 'goal.resumed' | 'goal.dropped' | 'goal.done' | 'goal.landed' | 'goal.merged' | 'goal.checking' | 'goal.waiting' | 'goal.input-warning' }>;
const GOAL_TYPES: ReadonlySet<string> = new Set(['goal.planning', 'goal.planned', 'goal.approved', 'goal.resumed', 'goal.dropped', 'goal.done', 'goal.landed', 'goal.merged', 'goal.checking', 'goal.waiting', 'goal.input-warning']);
const isGoalEvent = (e: Stamped): e is GoalEvent => GOAL_TYPES.has(e.type);

/** A conflict only promises a fix task when one was actually filed (R20 review). */
const landed = (e: Extract<GoalEvent, { type: 'goal.landed' }>): Pair => {
  if (e.outcome === 'landed') return pair({ key: `landed:${e.goalId}:${e.taskId}`, verb: e.goalId, task: e.taskId, subject: `#${e.taskId} landed`, fact: e.detail });
  const next = e.fixTaskId === '' ? `it is yours: /diff ${e.taskId}` : `task #${e.fixTaskId} resolves it`;
  return pair({ key: `landed:${e.goalId}:${e.taskId}`, ink: 'fail', verb: e.goalId, task: e.taskId, subject: `#${e.taskId} conflicts`, fact: e.detail, result: next });
};

const goalDone = (e: Extract<GoalEvent, { type: 'goal.done' }>): Pair => {
  const met = goalOutcome(e) === 'done';
  return pair({
    key: `goal-done:${e.goalId}`,
    ink: met ? 'accent' : 'fail',
    verb: e.goalId,
    // Not met with nothing failed (completion's parts check, every part let go) is no failure of its work.
    subject: met ? 'done' : e.failed === 0 ? 'not met' : 'finished with failures',
    fact: goalTally(e),
    // Done, its two commands: the summary is each task's own words, said as each landed.
    result: met ? `/diff ${e.goalId} · /merge ${e.goalId}` : `${e.summary} → /report ${e.goalId}`,
  });
};

/** The plan itself is the S6 screen and its card; the goal's other moments are C2 pairs. */
const droppedSubject = (state: Extract<GoalEvent, { type: 'goal.dropped' }>['state']): string => state === 'awaiting' ? 'waits' : state ?? 'dropped';
const droppedMoment = (e: Extract<GoalEvent, { type: 'goal.dropped' }>): Pair =>
  pair({ key: `dropped:${e.goalId}`, ink: e.state === 'awaiting' ? 'accent' : 'fail', verb: e.goalId, subject: droppedSubject(e.state), result: e.reason });
/** **The planner at work**, so the chat does not sit blank ~50 s under the ack: one line, ticking with the
 *  planner's step and its clock (`live-fact.ts planningFact`) until the plan settles it in place — its card comes next,
 *  or, on a dial that takes plans by itself, its tasks start: either way the plan is made. */
const planningForm = (e: Planning): Line =>
  e.type === 'goal.planning'
    ? pair({ key: `planning:${e.goalId}`, verb: e.goalId, subject: 'planning', live: { taskId: e.goalId, says: 'planning' } })
    : pair({ key: `planning:${e.goalId}`, verb: e.goalId, subject: 'planned', fact: plural(e.tasks.length, 'task') });

type Planning = Extract<GoalEvent, { type: 'goal.planning' | 'goal.planned' }>;
const isPlanning = (e: GoalEvent): e is Planning => e.type === 'goal.planning' || e.type === 'goal.planned';

const goalForm = (e: GoalEvent): Line => {
  if (e.type === 'goal.input-warning') return pair({ key: `input-warning:${e.goalId}:${e.source}`, verb: e.goalId, subject: 'could not stage input', fact: e.source, result: `${e.reason}; left as written` });
  return isPlanning(e) ? planningForm(e) : goalMoment(e);
};

/** A goal's other moments, each its own pair. */
const goalMoment = (e: Exclude<GoalEvent, Planning | { readonly type: 'goal.input-warning' }>): Line => {
  switch (e.type) {
    // Each step on a row of its own (the fifth walk, 2026-11-29): on one row, drawn as their titles, two steps read as one
    // sentence — "…finds links whose title Add an export command…".
    case 'goal.approved':
      return { ...pair({ key: `approved:${e.goalId}`, verb: e.goalId, subject: 'approved' }), result: e.taskIds.map((id) => `#${id}`).join('\n') };
    case 'goal.resumed':
      return pair({ key: `resumed:${e.goalId}:${String(e.seq)}`, verb: e.goalId, subject: 'resumed' });
    case 'goal.dropped':
      return droppedMoment(e);
    // Waiting, not failed (plan step 3): keyed by its moment, as a goal can wait again on the next stop.
    case 'goal.waiting':
      return pair({ key: `waiting:${e.goalId}:${String(e.seq)}`, verb: e.goalId, subject: e.taskId === '' ? 'waits' : `waits on #${e.taskId}`, result: e.reason });
    case 'goal.landed':
      return landed(e);
    case 'goal.merged':
      return pair({ key: `merged:${e.goalId}`, verb: e.goalId, subject: 'merged', fact: e.branch, result: submodulesSaid(e.submodules) });
    // Keyed by its moment: a goal that a fix reopened checks its branch again, and says so again.
    case 'goal.checking':
      // Live while it checks (the alive design, 2026-10-23): its `⎿` line ticks off the goal's own step until it reports.
      return pair({ key: `checking:${e.goalId}:${String(e.seq)}`, verb: e.goalId, subject: 'checking its own branch', fact: e.branch, result: `each check may take the minutes it declares, ${shortClock(KILL.verifyTimeoutMs)} where it gives none · it reports next`, live: { taskId: e.goalId, says: 'doing' } });
    case 'goal.done':
      return goalDone(e);
  }
};

/** A permission decided without you — a rule, a policy, a card that timed out — and refused. What was allowed
 *  by the dial you set is what the dial promised, and is not news; a refusal is, and `/why` names the rule. */
/** **What a card's run can change, in words** (walk 7, 2026-11-29: a grep and a test run were carded "irreversible"): a
 *  call that takes nothing back says so; a shell held in the worktree changes only the worktree, which the task's branch
 *  keeps; only a reach past it — outside, the network, unknown — is irreversible. */
export const RISK = 'irreversible';
export const riskOf = (reach: string, o: { readonly reversible: boolean }): string => {
  // A read is never undone, and never needs to be: a look that still asks does so for what it reads (the read of 2026-11-30).
  if (o.reversible && reach.startsWith('shell reading')) return 'only reads: changes nothing, but what it reads is seen';
  if (o.reversible) return 'can be undone';
  return /^(?:shell|files and shell) in (?:the worktree|this worker|the jail)/u.test(reach) && !reach.includes('OUTSIDE') ? 'can change files in the worktree' : RISK;
};

/** **One timeout, one line** (walk 7, 2026-11-29: `denied · npm test` and then `paused — nobody answered its card` for the
 *  one card that timed out): the pause that follows its task's unanswered refusal takes that row's place and names the run. */
export const pausedOverDenied = <L extends Line>(lines: readonly L[], form: Pair, taskId: string): { readonly lines: readonly L[]; readonly form: Pair } | null => {
  if (!form.subject.includes(UNANSWERED_CARD)) return null;
  const at = lines.findLastIndex((l) => l.kind === 'pair' && l.key.startsWith('denied:') && l.task === taskId && (l.result === NOBODY_ANSWERED || l.result.startsWith(DECIDED_ALONE)));
  const denied: Line | undefined = lines[at];
  if (denied?.kind !== 'pair') return null;
  const run = denied.subject.replace(denied.result === NOBODY_ANSWERED ? NOT_RUN : DENIED, '');
  return { lines: lines.filter((_, i) => i !== at), form: { ...form, subject: form.subject.replace(UNANSWERED_CARD, `${UNANSWERED_CARD} (${run})`) } };
};
const UNANSWERED_CARD = 'nobody answered its card';
const DECIDED_ALONE = 'decided without asking you';
const NOBODY_ANSWERED = 'nobody answered';
const NOT_RUN = 'not run · ';

/** What a refused command's row opens with, before the command. */
export const DENIED = 'denied · ';
const refusal = (card: Question, result: string, opens = DENIED): Line => {
  const run = card.detail?.run.replace(/^run: /u, '') ?? card.text;
  return { ...pair({ key: `denied:${card.questionId}`, ink: 'fail', verb: card.taskId === undefined ? 'briefy' : `#${card.taskId}`, ...(card.taskId === undefined ? {} : { task: card.taskId }), subject: `${opens}${run}`, result }), run };
};

const deniedForm = (card: Question): Line => refusal(card, `${DECIDED_ALONE} · /why`);
/** A card still open when its decision came: refused without you, or closed with nobody having answered, which is
 *  nobody's refusal. Null for one that ran. */
export const decidedForm = (card: Question, decision: string): Line | null => (decision === 'unanswered' ? refusal(card, NOBODY_ANSWERED, NOT_RUN) : decision === 'deny' ? deniedForm(card) : null);

/** A permission **you** refused (T19 row 5): the card leaves the conversation in the fail ink, one row saying
 *  what was not run — so a `no` is on the record where the card stood, and a worker that stops after it has a
 *  visible why. What you allowed is not news, as `deniedForm` says of the dial. */
export const refusedForm = (card: Question): Line => refusal(card, 'refused by you');

/** The store said, once, that it lost a write nobody branches on — a full disk, a home gone read-only. Nothing
 *  else in the room will look wrong: the transcript simply stops growing and the ledger simply undercounts, which
 *  is why this belongs in front of a person rather than in a log they have no reason to open. The store latches
 *  before it speaks, so this is one row per outage, and one when it is over, not a storm (bugs.md open 10, R29, 2026-09-05). */
const degradedForm = (e: Extract<Stamped, { type: 'store.degraded' }>): Pair =>
  pair({ key: `degraded:${String(e.seq)}`, ...(e.over === true ? {} : { ink: 'fail' }), verb: 'briefy', subject: e.over === true ? 'the store takes writes again' : 'the store stopped taking writes', result: e.detail });

/** A path turned out to hold something other than the repo briefy knew there, and the old rows were set aside — or
 *  came along, or came back (`renew.ts`). A row in the conversation rather than a toast: a toast said mid-attach is
 *  wiped by the reattach a moment later, and this is the one sentence that explains a blank card and an empty
 *  board (red-team B4, 2026-09-15). The whole sentence is the subject; nothing about it is a result. */
const renewedForm = (e: Extract<Stamped, { type: 'repo.renewed' }>): Pair => pair({ key: `renewed:${String(e.seq)}`, verb: 'briefy', subject: renewedLine(e) });

/** A task line typed in a repo you archived put its row back: said in the room, because nobody typed `/repo add`. */
const joinedForm = (e: Extract<Stamped, { type: 'repo.joined' }>): Pair | null => (e.why === 'work' ? pair({ key: `joined:${String(e.seq)}`, verb: 'briefy', subject: backForWork(e.name) }) : null);
/** A plan held for its usage limit answering again (S206): the room says it is back, as it said the limit. */
const backForm = (e: Extract<Stamped, { type: 'worker.quota' }>): Pair | null => {
  const back = planBackSaid(e);
  return back === null ? null : pair({ key: `back:${String(e.seq)}`, verb: 'briefy', subject: back });
};

/** Each goal's ask, which its later events leave out: they say its id alone, and the chat draws each id as its work's title
 *  (`work-title.ts`). Its planning says it (`goal.planning`, `goal.planned`, replayed on connect), and the chat keeps
 *  it (`rememberName`). */
type Names = Readonly<Record<string, string>>;
/** The chat's part of it: each goal's ask, as its planning said it. */
export type Named = { readonly names?: Names };
/** `s` with each goal's ask `status` said (`goalAsks`), under the asks its own planning said — which win, being heard. */
export const askedNames = <S extends Named>(s: S, asks: readonly { readonly goalId: string; readonly line: string }[] = []): S =>
  asks.length === 0 ? s : { ...s, names: { ...Object.fromEntries(asks.filter((a) => a.line !== '').map((a) => [a.goalId, a.line])), ...s.names } };
/** `s` with the ask `e` says a goal by, where it is new. */
export const rememberName = <S extends Named>(s: S, e: Stamped): S =>
  (e.type === 'goal.planning' || e.type === 'goal.planned') && e.line !== '' && s.names?.[e.goalId] !== e.line ? { ...s, names: { ...s.names, [e.goalId]: e.line } } : s;

/** **Your words to a task, kept** (the fifth walk, 2026-11-29: a `/tell` to a paused task said where its words went in the
 *  corner alone, and the chat kept no line of it, as it keeps one of a pause or a `/forget`): the words as you said them,
 *  at the foot of the chat, where you typed them. It names its task but is not the task's (no `task`): a pair that is
 *  folds into the task's card (`task-card.ts cardPlan`), drawn where the task first appeared, which has often scrolled
 *  away. Briefy's own words to a task (`by`) and the words a resume carries are not yours to read back. */
const toldForm = (e: Extract<Stamped, { type: 'task.told' }>): Pair | null =>
  e.by === 'briefy' || e.atResume === true ? null : pair({ key: `told:${e.taskId}:${String(e.seq)}`, verb: `#${e.taskId}`, subject: 'keeps your message', result: e.text });

/** **Repositories a line of the chat's shell made below the project's root** (`tools/repos-aside.ts`): said to you here,
 *  whatever the chat's answer passes on — in the fail ink where one is still there. */
const reposForm = (e: Extract<Stamped, { type: 'chat.repos' }>): Pair =>
  pair({ key: `repos:${String(e.seq)}`, ...(e.left === 0 ? {} : { ink: 'fail' }), verb: 'briefy', subject: e.left === 0 ? 'moved aside the repositories a line made below the project' : 'a repository below the project was not moved aside', result: e.said });

/** **A reminder the chat had set, where its CLI will not run it** (`providers/timers-said.ts`): said once, in its own row. */
const timerForm = (e: Extract<Stamped, { type: 'chat.timer' }>): Pair => {
  const named = `the reminder “${e.prompt}”`;
  const subject = e.said === 'missed' ? `${named} was due at ${e.when} while the chat was closed`
    : e.said === 'unset' ? `${named} (${e.when}) is no longer set in this chat`
      : `${named} (${e.when}) will not run while the chat that set it is closed${e.why === undefined ? '' : `: ${e.why}`}`;
  return pair({ key: `timer:${String(e.seq)}`, verb: 'briefy', subject });
};

const chatNote = (e: Stamped): Line | null => (e.type === 'chat.repos' ? reposForm(e) : e.type === 'chat.timer' ? timerForm(e) : null);
const noticeForm = (e: Stamped): Line | null =>
  e.type === 'tour.step' ? { kind: 'step', n: e.n, of: e.of, text: e.text, fail: e.fail, ...(e.taskId === undefined ? {} : { task: e.taskId }) } : e.type === 'store.degraded' ? degradedForm(e) : e.type === 'repo.renewed' ? renewedForm(e) : e.type === 'repo.joined' ? joinedForm(e) : e.type === 'worker.quota' ? backForm(e) : e.type === 'task.review-accepted' ? accepted(e) : e.type === 'task.told' ? toldForm(e) : chatNote(e);
/** The one form this event is worth in the conversation, or `null` when the board already says it. `proved`: what stood
 *  behind each task, which its finish and its merge cannot read off their own events. */
export const formOf = (e: Stamped, proved: Proved = {}): Line | null =>
  isSaved(e) ? savedRow(e) : isTaskEvent(e) ? taskForm(e, proved) : isMemoryEvent(e) ? memoryForm(e) : isGoalEvent(e) ? goalForm(e) : noticeForm(e);

/** Output the front's CLI sent that Briefy does not model (`workers/plainly.ts`), as a worker's pane says it: its kind and
 *  what it carried, one row per kind in a turn, counted. Briefy's own `setup` notes each say another thing, so each text
 *  has its row. */
export const plainForm = (lines: readonly Line[], e: Extract<Stamped, { type: 'turn.unmodeled' }>): Line => {
  const key = `plain:${e.turnId}:${e.kind}${e.kind === 'setup' ? `:${e.text}` : ''}`;
  const had = lines.find((l) => l.kind === 'pair' && l.key === key);
  const times = (had?.kind === 'pair' ? (had.times ?? 1) : 0) + 1;
  return { kind: 'pair', key, ink: 'accent', verb: e.kind, subject: e.text.replace(/\s+/gu, ' ').trim(), fact: times === 1 ? '' : `×${String(times)}`, result: '', right: '', times };
};
