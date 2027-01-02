// The single event stream (R16): every state change is one of these; TUI, ledger and evals only ever read it.
// The zod schema is the source of the type, so the socket client parses events with the same definition (R7).
import { z } from 'zod';
import { exactEnum, isUnknown, rawOf, wireEnum, type Unknown } from './schema.js';
export { isUnknown, rawOf, type Unknown };
import { keptWhen, MEMORY_KINDS, memoryKind as knownKind, provenance } from '../memory/kinds.js';

/** A memory's kind as an event tells it: a newer build may know more kinds. */
const memoryKind = wireEnum(MEMORY_KINDS);
import { browserState } from '../browser/protocol.js';
import { updateShown } from './update-check.js';
import { attempt } from './result.js'; import { job } from './job.js';
import { faultSchema } from './fault.js'; import { answerEffects, cardWords } from './card-effects.js';
import { begin } from './drift.js'; import { cliTaskSchema } from './chat-work.js';
import { heardWindowSchema, meterSchema } from './meter.js';
import { boardRow, tabNote } from './board-row.js';
import { waitReason } from './wait.js';
import { acceptedPartRef, completionRef } from './completion.js'; import { mergeMade } from './merge-made.js';

const usage = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() });
/** `event`: a turn nobody typed — the daemon woke the front with something that landed (a task done, failed,
 *  paused, merged), so it reports first and unasked (tasks 2026-09-17 row 1). The client draws its input as a
 *  quiet note, never as a line of yours. */
const turnKind = exactEnum(['chat', 'task', 'memory', 'command', 'unknown', 'event']).catch('unknown');

/** A row a memory write took the place of: its id, words and day, and — since task row 76 — the rest of it. */
const replacedRow = z.object({
  id: z.number(), text: z.string(), at: z.number(),
  // The row as it was, which a take-back writes into the store again: one this build cannot read whole is none to put back.
  was: z.object({ kind: knownKind, source: z.string(), provenance, confidence: z.number(), expiresAt: z.number().nullable(), why: z.string(), tags: z.array(z.string()).readonly(), repo: z.string().nullable(), owner: z.literal(true).optional(), kept: keptWhen.optional() }).optional().catch(undefined),
});

/** **A test run, read off what a command printed** (design #286 slice 9, block 5): its counts, how long it took where
 *  the runner said, and the tests that failed, each with its first assertion line — read once from the whole output,
 *  before `resultLines` cuts it to twenty, so the pane draws counts and names rather than a head without its totals. */
const testRun = z.object({ passed: z.number(), failed: z.number(), ms: z.number().optional(), failures: z.array(z.object({ name: z.string(), why: z.string() })) });
export type TestRun = z.infer<typeof testRun>;

/** File evidence from the runner and selector, retained through receipts and replay. */
export const checkExecution = z.object({ ran: z.array(z.string()), setupFailed: z.array(z.string()), leftOut: z.array(z.string()) });
export type CheckExecution = z.infer<typeof checkExecution>;
/** What Briefy measured of a kept file itself (`harness/kept-facts.ts`), never what its maker said of it, by its kind.
 *  A video's length — null where the file does not say one, as a recording still open when it was cut does not — its
 *  picture's size and whether it carries sound. A workbook's sheets, formulas, cells that hold an error, and formulas
 *  stored with no worked-out value (`harness/kept-office.ts`). A deck's slides. A PDF's pages. Absent where the kind
 *  is not one Briefy measures. */
const keptFacts = z.union([
  z.object({ seconds: z.number().nullable(), width: z.number(), height: z.number(), sound: z.boolean() }),
  z.object({ sheets: z.number(), formulas: z.number(), errors: z.number(), unworked: z.number() }),
  z.object({ slides: z.number() }),
  z.object({ pages: z.number() }),
]);
export type KeptFacts = z.infer<typeof keptFacts>;
/** **A file a check made, kept** (`harness/kept.ts`): where the check wrote it in the checkout, the SHA-256 of the bytes
 *  stored and their count. The fingerprint is the file's name in Briefy's own store, so the verdict that names it names
 *  that exact file and no later one. */
export const keptFile = z.object({
  path: z.string(), sha256: z.string(), bytes: z.number(), facts: keptFacts.optional(),
  /** Where the copy is, as a path under Briefy's store (`paths.artifacts`) — never the machine's own path: an event
   *  reaches every client, and a home folder's path names its owner. */
  at: z.string().optional(),
  /** A sheet of the film's frames, or of the PDF's pages, Briefy made of the copy, beside it and said the same way
   *  (`kept-facts.ts sheetOf`): what a reviewer and the user look at where neither sits through the film or leafs
   *  through the document. Absent where none was made. */
  sheet: z.string().optional(),
});
export type KeptFile = z.infer<typeof keptFile>;

/** **One check as a verdict keeps it** (`harness/verified-check.ts`), a project's and a task's own alike. */
const verifiedRow = z.object({ name: z.string(), ok: z.boolean(), evidence: z.string(), rule: z.string().default(''), warning: z.boolean().optional(), ungated: z.boolean().optional(), notChecked: z.literal(true).optional(), /** The branch changes nothing, and the report says so (`verify.ts Check.empty`): red, and no fault. */ empty: z.literal(true).optional(), tests: z.literal(true).optional(), /** The project's own `.briefy.json` asked for it, never a guess (`verify.ts Check.declared`). */ declared: z.literal(true).optional(), /** Briefy's own, red, and only sent back for it once (`verify.ts onceOnly`). */ once: z.literal(true).optional(), /** Its own files the task changed, which it ran as the base has them (`workers/check-files.ts`). */ pinned: z.array(z.string()).optional(), execution: checkExecution.optional(), /** The files this check is declared to keep, as it made them (`kept.ts`). */ kept: z.array(keptFile).optional(), /** What the run itself was (`verify.ts verifiedCheck`): the test files picked, its time, cut at its cap, the one-minute load at its start and end. */ picked: z.array(z.string()).optional(), ranMs: z.number().optional(), timedOut: z.boolean().optional(), load: z.object({ start: z.number(), end: z.number() }).optional(), /** The hosts its run tried to reach and was refused (`workers/check-door.ts`). */ refused: z.array(z.string()).optional(), /** How its red run tried the network around the proxy (`workers/check-direct.ts`). */ direct: z.string().optional() });

/** On what a worker keeps right after it thought: the thought itself is live only (`worker.thinking`), so a pane read back
 *  from the store can say that it is gone. */
const afterThought = { thought: z.literal(true).optional() };
/** A worker's own words: said whole (`worker.text`) or being written (`worker.delta`). */
const workerWords = { taskId: z.string(), workerId: z.string(), text: z.string() };
/** Lines of text, each its own row. */
const textLines = z.array(z.string());
/** Whose live news it is: the task and its worker. */
const workerOf = { taskId: z.string(), workerId: z.string() };
/** The selected route held by an incident, kept on its alert for restart recovery. No credentials. */
const routeHold = z.object({ adapter: z.string().min(1), model: z.string().nullable(), billed: z.literal(true).optional(), outcome: z.string().min(1), quota: z.boolean() });
/** **A call being written** (task row 100): the call, its tool and input as far as it is whole in Briefy's words, the
 *  lines of a change so far — the chat's (`turn.calling`) and a worker's (`worker.calling`) alike. */
const callingOf = { callId: z.string(), name: z.string(), input: z.record(z.string(), z.string()), lines: z.number() };
/** A line waiting for the conversation's turn: its words, who sent it when not the person's own composer
 *  (`front-actions.ts lineFrom`), and since when. */
export const waitingLine = z.object({ input: z.string(), from: z.string().optional(), since: z.number() });
export type WaitingLine = z.infer<typeof waitingLine>;

/** The line you sent, by its key and its words (`delegated.ts Said.line`): what `^Z` on it takes back. */
const sentLine = z.object({ id: z.string(), text: z.string() });
/** A file copied into a project: its place there, its original and its size (`project-files.ts`). */
const copiedFile = z.object({ at: z.string(), source: z.string(), bytes: z.number() });
/** What a merge made (T72, task row 123): `sha`, the commit — what `^Z` reverts, non-empty only where Briefy made it in the
 *  checkout here, never for a PR GitHub merged — and `into`, the branch it landed on, what an undo puts its revert on.
 *  Either is absent where it is not known: from a daemon older than it, or an event an eval writes by hand. */

const requestCause = wireEnum(['termination', 'specification', 'handoff', 'clarification', 'verification', 'unknown']);
export type RequestCause = z.infer<typeof requestCause>;

/** Vendor output Briefy does not model (`workers/plainly.ts`): its kind and what it carried. */
const plain = { kind: z.string(), text: z.string() };

/** What one line of the daemon's news is about (`harness/front-wake.ts`): the task or the goal it names, and whether the
 *  work failed. The chips read this, never the line's words. */
const newsAbout = z.object({ taskId: z.string().optional(), goalId: z.string().optional(), failed: z.literal(true).optional() });
export type NewsAbout = z.infer<typeof newsAbout>;

/** A paid call about a pull request, made once: what it came to, or with `failed`, why it failed. */
const paidOnPr = { number: z.number(), said: z.string(), failed: z.literal(true).optional() }, launchKind = wireEnum(['sandbox', 'yours']), modelTotals = z.record(z.string(), z.object({ inputTokens: z.number(), outputTokens: z.number(), cacheReadInputTokens: z.number(), cacheCreationInputTokens: z.number() }));

const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task.correction'), taskId: z.string(), taskAt: z.number(), revision: z.number().int().nonnegative(), retries: z.number().int().nonnegative(), startup: z.number().int().nonnegative(), cause: requestCause }),
  z.object({ type: z.literal('request.diagnostic'), request: z.object({ repo: z.string(), ref: z.string(), at: z.number(), origin: z.literal('front') }), taskId: z.string().optional(), work: z.object({ kind: wireEnum(['task', 'goal']), id: z.string(), at: z.number() }), source: z.object({ seq: z.number().int().positive(), type: wireEnum(['task.failed', 'task.correction', 'task.review-decision', 'goal.done', 'goal.dropped']) }), kind: wireEnum(['failure', 'correction', 'owner-needed']), cause: requestCause, classification: wireEnum(['rule', 'unknown']) }),
  // `from`: the door a line came by when it is not the person's own client — `briefy say`, an agent, the phone (front-door E2).
  // `news`: on a turn of the daemon's news, what each of its lines is about, in order.
  // `launch`: how the chat's CLI ran it, where it has two ways: its commands in the sandbox, or as the person (`providers/two-sessions.ts`).
  // `typed`: the person's own composer sent it, at a terminal checked to be `here` or at another `window`; a row without it or `from` does not say.
  z.object({ type: z.literal('turn.started'), turnId: z.string(), kind: turnKind, input: z.string(), from: z.string().optional(), news: z.array(newsAbout).optional(), launch: launchKind.optional(), typed: wireEnum(['here', 'window']).optional() }),
  z.object({ type: z.literal('turn.delta'), turnId: z.string(), text: z.string() }),
  /** `held`: what the front's thread holds after the turn — the bar's gauge (T67). `window` and `model`: the model's
   *  window and the model that served the turn, where the vendor said them (`providers/types.ts Reading`). */
  z.object({ type: z.literal('turn.done'), turnId: z.string(), usage, ttftMs: z.number().nullable(), totalMs: z.number(), /** Model requests, where its path says (`turn.ts`). */ requests: z.number().int().nonnegative().optional(), held: z.number().optional(), window: z.number().optional(), /** The model the vendor said served the turn; `asked`, where it named none, the one it was asked to run on. */ model: z.string().optional(), asked: z.string().optional(), contextPolicy: z.object({ kind: wireEnum(['checkpoint', 'window']), limit: z.number().positive() }).optional(), /** What Briefy itself checked of what the turn made or changed, one line (`harness/turn-checked.ts`); absent where it made nothing. */ receipt: z.string().optional() }),
  /** How a turn ends when it does not answer. `turn.started` is persisted before the turn runs and `turn.done`
   *  only after it, so the one way a turn ends with neither is the process going away mid-turn — and a client
   *  that finds a start with no end after it in the replay completes the history with this rather than reading
   *  it as a turn in flight (`engine/attach.ts`, bugs.md #4, 2026-09-05). */
  /** `moved`: the turn ended on purpose, its line gone on elsewhere (a folder that became a repo mid-turn) — said as a
   *  note, never as a failure: every first run drew it red (2026-09-26). `stopped`: the person stopped it (Esc). */
  z.object({ type: z.literal('turn.error'), turnId: z.string(), message: z.string(), moved: z.literal(true).optional(), stopped: z.literal(true).optional(), /** What failed, why and what to do now, as the code that failed said it (`core/fault.ts`); absent where it said only words. */ fault: faultSchema.optional() }),
  /** The front's vendor failed a request and is trying again by itself (`providers/retry.ts`): the chat draws it
   *  under the working row, the reference CLI's `⎿ … · retrying in 4s · attempt 3/10`, until the turn speaks or ends.
   *  `attempt`/`of` null: waiting for the network, no count; `inMs` null: the vendor did not say its wait. */
  z.object({ type: z.literal('turn.retry'), turnId: z.string(), attempt: z.number().nullable(), of: z.number().nullable(), inMs: z.number().nullable(), reason: z.string() }),
  /** What the front's model says it is doing, which is not its answer (task row 81): its vendor's preamble ("I'll check
   *  the board first"). The status row's words while the turn runs; gone with the turn, so never persisted, replayed
   *  or relayed (`LIVE_EVENTS`). */
  z.object({ type: z.literal('turn.doing'), turnId: z.string(), text: z.string(), /** What the line waits for before its turn starts: Briefy's words, not the model's; '' where nothing holds it. */ before: z.literal(true).optional(), /** The name its sender gave the line, as its turn comes (`turn.run`). */ ref: z.string().optional() }),
  /** The front's, a plain row of the conversation. */
  z.object({ type: z.literal('turn.unmodeled'), turnId: z.string(), ...plain }),
  /** A picture sent with a chat line, or given back by the call `callId`, as a PNG; without `png`, `undrawn` says why a terminal is not given it. Turn ids
   *  start again with the daemon, so `since` says which life of it (`daemon.up`) the turn is of. Live only. */
  z.object({ type: z.literal('turn.picture'), turnId: z.string(), callId: z.string().optional(), since: z.number(), id: z.string(), png: z.string().optional(), width: z.number().optional(), height: z.number().optional(), undrawn: z.string().optional() }),
  /** The front's model thinking, where its vendor says so (task row 98): a stretch opening, its running token estimate,
   *  its end. The status row's, live only, like `turn.doing`. */
  z.object({ type: z.literal('turn.thinking'), turnId: z.string(), tokens: z.number(), ended: z.boolean() }),
  /** **The front's model writing a call** (task row 100), where its vendor streams one: the call, the tool and its input
   *  as far as it is whole in Briefy's words, and the lines of a change written so far. The status row's, live only. */
  z.object({ type: z.literal('turn.calling'), turnId: z.string(), ...callingOf }),
  /** A line typed while the front answered, taken into the answer in flight (task row 81): your words, said where they
   *  went in, the answer going on under them. */
  z.object({ type: z.literal('turn.steered'), turnId: z.string(), input: z.string(), /** The id its sender gave it (`turn.steer`). */ ref: z.string().optional() }),
  /** **The lines waiting for the conversation's turn, now** (front-door E2): on 2026-10-27 13 lines sat behind one chat turn
   *  for 26 min and no screen said so. The whole list each time it changes, so a screen holds the newest; live only. */
  z.object({ type: z.literal('front.waiting'), lines: z.array(waitingLine) }),
  /** **What a goal of the turn has pressed so far, on a page or in a phone app**, in words, each row in place of the goal's last: kept before the
   *  run that presses, '' once the goal is done. The next line is told of it where the turn never finished (`memory/pressed.ts`).
   *  A task's goals keep theirs the same way, '' too once an answer named them or the worker was told. */
  z.object({ type: z.literal('turn.acted'), turnId: z.string(), goal: z.string(), said: z.string() }), z.object({ type: z.literal('task.acted'), taskId: z.string(), goal: z.string(), said: z.string() }),
  z.object({ type: z.literal('tool.called'), turnId: z.string(), callId: z.string(), name: z.string(), input: z.unknown(), /** A turn's own bookkeeping call (the old ledger and next-line guess, on rows stored before 2026-12-13): the chat draws no row for it (`ui/said-once.ts`). */ record: z.literal(true).optional() }),
  z.object({ type: z.literal('tool.result'), turnId: z.string(), callId: z.string(), name: z.string(), output: z.unknown(), ms: z.number(), /** As its call's. */ record: z.literal(true).optional() }),
  /** **A long call's own step, as it goes**: `text` stands under the call's row until its result takes that place, and
   *  `job` is the whole of a browser goal so far, for a reader that lists its steps. Live only, like the status row's words. */
  z.object({ type: z.literal('tool.progress'), turnId: z.string(), callId: z.string(), text: z.string(), job: job.optional() }),
  /** **The chat changed a file itself** (task row 99): its model's own edit tool, on the dial. `path` absolute; `kept`
   *  the copy of the file as it was before this turn first changed it, under Briefy's home, or null where there was no
   *  file — what `^Z` puts back (`core/undo.ts`). `id` names the copy, so putting it back once is said once. `run` is
   *  the chat's own run (`tools/types.ts ToolContext.run`): with `turnId`, which counts from one in every run, it names
   *  the one turn whose files `^Z` takes back together. */
  z.object({ type: z.literal('chat.edited'), turnId: z.string(), run: z.string().optional(), path: z.string(), id: z.string(), kept: z.string().nullable(), /** Made by a command the chat's CLI began on its own; `turnId` is then that command's id. */ cliOwn: z.literal(true).optional() }),
  /** …and put back by `^Z`: the copy `id` names is spent, so the next `^Z` reaches the change before it. */
  z.object({ type: z.literal('chat.unedited'), path: z.string(), id: z.string() }),
  /** **A line run with an undo snapshot instead of a card** (`harness/snapshot.ts`): the project at `root` was kept as it
   *  was before `command` ran, and `changed` entries of it differ now — what `^Z` puts back, by the snapshot's `id`. */
  z.object({ type: z.literal('chat.ran'), turnId: z.string(), id: z.string(), command: z.string(), root: z.string(), changed: z.number(), code: z.boolean().optional(), /** The person's own session ran it. */ own: z.literal(true).optional(), /** Run by a command the chat's CLI began on its own. */ cliOwn: z.literal(true).optional() }),
  /** …and put back by `^Z`: the snapshot `id` names is spent. */
  z.object({ type: z.literal('chat.unran'), id: z.string() }),
  /** **What `^Z` took back, whatever it answered** (`harness/undo-door.ts`): the step at seq `step`, used up where `ok`. */
  z.object({ type: z.literal('undo.answered'), step: z.number(), ok: z.boolean() }),
  /** **Git repositories a line of the chat's shell made below the project's root** (`tools/repos-aside.ts`): `moved`
   *  of them moved aside into `folder` ('' where none went), never deleted, and `left` still there, each with why —
   *  `said` says which, its lists cut as it says. On the person's own row, whatever the chat's answer passes on. */
  z.object({ type: z.literal('chat.repos'), turnId: z.string(), command: z.string(), folder: z.string(), moved: z.number(), left: z.number(), said: z.string() }),
  /** **A shell card judged first**, until 2026-12-15 (nothing writes one now; kept for the rows on disk): the exact `command`, the judge's `verdict`, `why` the card would
   *  have shown in Briefy's words, the typed `line`, the `door` that answered, whether it `ran` with no card, the `error`
   *  behind an unknown, and what the judge's call `spent` where its CLI said. */
  z.object({ type: z.literal('chat.judged'), turnId: z.string(), line: z.string(), command: z.string(), door: wireEnum(['sealed', 'cli']), verdict: wireEnum(['ordinary', 'sensitive', 'unknown']), why: z.string(), ran: z.boolean(), error: z.string().optional(), spent: usage.extend({ ms: z.number() }).optional() }),
  /** `^Z` took a line back (`core/undo.ts`): its tasks stopped. Spends the line and those stops, so no later `^Z` restarts them. */
  z.object({ type: z.literal('line.undone'), line: z.string(), tasks: z.array(z.string()), /** A folder whose safety net it took back: its next birth asks again (cards2-10). */ folder: z.string().optional(), /** Tasks whose stop was refused and that still run: the line is not spent, and nothing they work in was taken back. */ left: z.array(z.string()).optional() }),
  /** **The folder's conversation starts again here** (task row 104): `/clear`, or the folder leaving the sidebar. Its
   *  own seq is where the transcript, the front's recap and the guess at your next line read from; nothing before it
   *  is deleted. Stamped with the folder whose chat it is, wherever the line that caused it was typed. */
  z.object({ type: z.literal('chat.cleared') }),
  /** …and back to `from` (`^Z` after leaving): the conversation reads from that seq again — 0 is its first line. `apart`:
   *  the chat that began at `from` goes on, without what came between (`memory/chats.ts`). */
  z.object({ type: z.literal('chat.restored'), from: z.number(), apart: z.literal(true).optional() }),
  /** How the work the chat handed out stood when a closing turn of its own had answered on it, so the next Briefy tells
   *  none of it twice. */
  z.object({ type: z.literal('chat.followed'), work: z.array(z.object({ id: z.string(), state: z.string() })) }),
  /** The chat CLI's background work as it now stands, all of it each time, its words masked as stored words are; empty
   *  when its session ends or another opens. */
  z.object({ type: z.literal('chat.work'), tasks: z.array(cliTaskSchema) }),
  /** **The timers the chat's CLI said are set** (its Stop hook's `session_crons`), in the CLI session `session`, each
   *  prompt masked as stored words are; an empty list where none is. `left`: stored again as said, while the chat that set
   *  them is not the open one. */
  z.object({ type: z.literal('chat.timers'), session: z.string(), timers: z.array(z.object({ id: z.string(), schedule: z.string(), recurring: z.boolean(), prompt: z.string() })), left: z.literal(true).optional() }),
  /** **A reminder the chat had set, said where its CLI will not run it**: `left` where the chat went on without the
   *  conversation that set it, which can be opened again; `missed` where its minute passed while the chat was closed;
   *  `unset` where a resumed chat no longer lists it. `when` is its local minute or its cron. */
  z.object({ type: z.literal('chat.timer'), said: wireEnum(['left', 'missed', 'unset']), prompt: z.string(), when: z.string(), why: z.string().optional() }),
  /** **The chat's old ledger** (2026-10-17 to 2026-12-13): one item a turn kept — a decision, a promise or a fact — and
   *  below, its settling. Nothing writes or reads either now: the conversation is the CLI's own, and a standing rule is
   *  kept with `remember`. Both stay in the schema so the rows a store already holds still parse. */
  z.object({ type: z.literal('ledger.noted'), kind: wireEnum(['decision', 'commitment', 'fact']), words: z.string(), about: z.string().default(''), turn: z.number(), from: wireEnum(['card', 'approval', 'command', 'task', 'goal', 'chat', 'owner']), ref: z.string().default('') }),
  z.object({ type: z.literal('ledger.marked'), item: z.number(), status: wireEnum(['done', 'dropped', 'struck', 'superseded']), by: z.number().nullable().default(null) }),
  z.object({ type: z.literal('task.created'), acceptedPart: acceptedPartRef.optional(), taskId: z.string(), brief: z.string(), /** The door Briefy filed its own work through, what for, and its mode, as its row keeps them (`memory/work-origin.ts`): how it is titled before its row is read. */ origin: boardRow.shape.origin, mode: z.string().optional(), /** The line the person typed, whole, where this task was filed from one and its brief is another's words: the chat's (`tools/delegate.ts`). Absent where the brief is the typed line itself, or nobody typed one. What its worker and its reviewer read as the user's (`harness/answers.ts filedWord`). */ owner: z.string().optional(), /** What the line compiled to, before anything runs — the S1 block (§4a). Absent for a task another process filed. */ compiled: z.object({ task: z.string(), constraints: z.array(z.string()), doneWhen: z.array(z.string()), mode: z.string() }).nullable().default(null), /** The files the plan says it will touch (S205): its diff pane names them until the first change. Absent where no plan named any. */ files: z.array(z.string()).optional(), /** Reviewer sessions retain their branch and writer exclusion across restart, without a task-row migration. */ start: z.object({ from: z.string().optional(), against: z.string().optional() }).optional(), /** The task a review reviews, said at its filing as `board.list` says it, so a queued review row knows it is one. */ reviewOf: z.string().optional(), /** The line you sent that filed it (`delegated.ts Said.line`): what `^Z` takes back whole. */ line: sentLine.optional(), /** The line its pull request closes an issue with, on a filing made before the store kept the issue itself (`memory/store-issues.ts`): read for those rows, written by nothing. */ closes: z.string().optional(), /** `full` where the person asked for it to be reviewed in depth, as the chat filed it (`delegate` `review`): a reviewer's session reads it, whatever its size. */ review: z.literal('full').optional(), /** `separate` where the person asked for its commits to be kept apart (`delegate` `commits`): it lands by a merge commit, not a squash. */ commits: z.literal('separate').optional() }),
  /** A folder became a repo, on the developer's word at the card. Everything that read `repo === ''` at attach time —
   *  the pool, the project card, the rail's row — is stale from here, so this is the event that makes them true again
   *  rather than leaving the session to be restarted.
   *
   *  `how`: `card` is briefy's own `git init` and first commit; `hand` is a repo git made outside briefy —
   *  `git init` in a terminal, `! git init` in the composer, a clone into the folder — found by the next attach
   *  (`repos.ts`). A room that missed it would say "not a git repo" until it was restarted: the same staleness, so the
   *  same event, marked so the client's sentence tells the truth.
   *
   *  `made`: Briefy made this folder itself, a new project for a line asked for where no project lives
   *  (`offer-init.ts`). `place` is where, in Finder's words (`Briefy › Spring Sale`), and `line` the line
   *  that asked, as it goes again there — its dropped files named by their place in the project (`Files/a.mov`), never
   *  by where the originals live. `asked` is the line as it was typed, hashed (`prefix.ts hashOf`), while the words
   *  themselves, which name where the originals live, stay off the wire.
   *
   *  `kept`: the folder's own attachment grows into the repo in place, so the line that asked is filed in its own turn
   *  and no client sends it again. Absent from a daemon before that, and from a made project, whose line goes there. */
  /** **Dropped files copied into a project Briefy made, with no card** (`project-files.ts`): on the
   *  project's own stream, `folder`, the `commit` that keeps them, each copy's place in it, original and size (`files`) and the `line` (its key and words, as on `task.created`),
   *  by which `^Z` on the line takes back the copies still as they were copied (`made-back.ts copiedBack`). */
  z.object({ type: z.literal('files.copied'), folder: z.string(), commit: z.string(), files: z.array(copiedFile), line: sentLine.optional() }),
  z.object({ type: z.literal('repo.initialised'), folder: z.string(), files: z.number(), ignored: z.boolean(), how: wireEnum(['card', 'hand']).default('card'), kept: z.literal(true).optional(), /** **Briefy's own setup for a line, with no card**: the line's key and the ignore file Briefy wrote — what `^Z` takes back. Only where Briefy ran `git init` itself. */ setup: z.object({ line: z.string(), ignore: z.string() }).optional(), made: z.object({ place: z.string(), line: z.string(), asked: z.string().optional(), /** The key of the line it was made for (`delegated.ts Said.line`): a later call of that line files here, never makes another. */ key: z.string().optional(), /** What `^Z` here takes back (`undo-door.ts`): each copy, its original and size, and the ignore file Briefy wrote. */ copies: z.array(copiedFile).optional(), ignore: z.string().optional() }).optional() }),
  /** **A project Briefy made before, chosen for a line on the start card** (`add to Spring Sale`, `made-project.ts`):
   *  `folder` is that project and `place` it in Finder's words; `asked` is the line as typed, hashed, so the window
   *  that sent it knows the line as its own (`engine/file-task.ts sentHere`) and goes there — and `more` what was typed
   *  at the card since. The line itself stays off the wire: it names where its files live, and that project's copy card
   *  copies them in there. */
  z.object({ type: z.literal('repo.chosen'), folder: z.string(), place: z.string(), asked: z.string(), more: z.string().optional(), /** The line was filed there already (`delegated.ts filedThere`): the window that sent it moves there after its turn, sending nothing. */ filed: z.literal(true).optional() }),
  /** A project left briefy (E7) — the sidebar row is gone and the config says so. `removed` is the difference
   *  between the two words: `archive` keeps every last byte, `remove` also gave back what briefy was holding for
   *  it under its own home. **Nothing under the repo folder is touched by either**, which is the point of the
   *  item; `worktrees` and `bytes` are what was handed back, and they are zero for an archive.
   *
   *  The project this is about is `path`, never `repo`: `repo` is the **envelope's** stamp, written by the bus
   *  over whatever the payload put there (`memory.why` carries `scope` for the same reason). Named `repo` it
   *  came out of the bus holding the repo the line was typed in, so `^Z` put *that* one back — the one that had
   *  not gone anywhere — and said it had restored the one that had (found by driving it, R27). */
  z.object({ type: z.literal('repo.left'), path: z.string(), name: z.string(), removed: z.boolean(), worktrees: z.number().default(0), bytes: z.number().default(0), tasks: z.number().default(0), /** Set when what left is a set-aside (`renew.ts`) — what `/repo` called it. What went is a line of `/repo`, not a sidebar row, and every sentence about it says so (M7). */ label: z.string().optional(), /** Where the folder's chat began before leaving cleared it (task row 104): what `^Z` gives back. Absent on a set-aside, and from a build that cleared nothing. */ chat: z.number().optional() }),
  /** …and back. `^Z` after leaving is a config write and nothing else, so without an event of its own the row
   *  was in the config and not on the screen: the sidebar asks for its rows on a change, and a config write
   *  under it is not one (found by driving it, R27). An attach says the same thing by moving the attachment,
   *  which is why this is only ever the undo's — and the phone's, and the second terminal's. */
  z.object({ type: z.literal('repo.joined'), path: z.string(), name: z.string(), /** `work`: a task line typed in an archived repo put its row back — the one join that is said in the room, because nobody typed `/repo add` (2026-09-15). */ why: wireEnum(['work']).optional() }),
  /** A path turned out to hold something other than the repo briefy knew there (renew.ts): the old rows were
   *  set aside under `previous`, or came along from `from`, or came back. `path` not `repo`, for the reason
   *  `repo.left` gives. Replayed, and crossing repos: the sentence explains a blank card and an empty board, and
   *  a client attaching *while* it is said would otherwise never hear it (red-team B4, 2026-09-15). */
  z.object({ type: z.literal('repo.renewed'), path: z.string(), name: z.string(), previous: z.string(), label: z.string(), tasks: z.number(), facts: z.number(), how: wireEnum(['new', 'legacy', 'bare', 'moved', 'back']), from: z.string().optional() }),
  /** `secret` (T43): a card whose words are a password — a client echoes dots, and the answer travels the bus
   *  masked, so the transcript and every replay hold `••••` and never the value. */
  z.object({ type: z.literal('question.asked'), questionId: z.string(), text: z.string(), options: z.array(z.string()), /** More than one of the options may be the answer: it is sent as a list (`question.answer`'s `picked`). */ several: z.literal(true).optional(), input: z.unknown().optional(), taskId: z.string().optional(), /** The goal a plan card is of, so its row and dialog show that goal's kept words. */ goalId: z.string().optional(), kind: wireEnum(['permission', 'question', 'plan']).optional(), secret: z.literal(true).optional(), /** Only the terminal at this machine answers it: every other door says so, and offers no answer. */ here: z.literal(true).optional(), consequences: z.record(z.string(), z.string()).optional(), /** What each answer makes true, said in place of its label once taken (drive row 18). */ outcomes: z.record(z.string(), z.string()).optional(), effects: answerEffects.optional(), /** What the supervisor would have answered, while this repo is still deciding whether to let it (shadow mode). Absent everywhere else — a card outside shadow has no such line, because nothing was asked. */ shadow: z.string().optional(), /** The front's call the card asks leave for (task row 100): the call's row says it waits on you. */ callId: z.string().optional(), /** The front's turn it was raised in, within its repo; absent on a card no turn raised. */ turnId: z.string().optional(), /** Raised by a command the chat's CLI began on its own while a line of the user's waits: the card is not that line's. */ cliOwn: z.literal(true).optional(), cardWords: cardWords.optional() }),
  /** `by`: `owner` where a person answered through the daemon's door (`handlers.ts question.answer`); absent where
   *  Briefy closed the card itself — a sign-in ending, a repo leaving shadow. */
  z.object({ type: z.literal('question.answered'), questionId: z.string(), answer: z.string(), /** Each answer of a card that takes several. */ picked: z.array(z.string()).optional(), by: z.literal('owner').optional(), /** A phone gave it. */ phone: z.literal(true).optional(), /** The registered phone that signed it, by name. */ from: z.string().optional() }),
  /** **One card the user answered while full-auto was still in shadow**. It carries both answers — theirs, which is
   *  what happened, and the supervisor's, which is what would have — so the rate is computed from the record rather
   *  than from a counter nothing can audit. `verdict` is the comparison (`unclear` where two answers cannot honestly be
   *  compared at all, which is neither agreement nor a miss), and `rules` is this repo's standing rules as they stood,
   *  hashed: a rule filed mid-run changes what the supervisor would say, and a rate earned under two rule sets has to
   *  say so. */
  /** **Where this repo stands with full-auto, as every client draws it**. The line and the offer are computed once, in
   *  `harness/shadow.ts`, and sent — never computed again on the other side of the wire, or the digest and the dial
   *  dialog would come to print different numbers about one run. It rides with the dial moving, with the user
   *  confirming, and with each card answered in shadow, because all three change what the dialog should say. */
  z.object({ type: z.literal('shadow.changed'), state: wireEnum(['off', 'shadow', 'live']), line: z.string().default(''), mayConfirm: z.boolean().default(false), elsewhere: z.literal(true).optional() }),
  z.object({ type: z.literal('shadow.compared'), taskId: z.string(), question: z.string(), owner: z.string(), supervisor: z.string(), verdict: wireEnum(['agreed', 'differed', 'unclear']), rules: z.string().default('') }),
  /** `kept`: the open conversation goes on, on another of its chat's models. */
  z.object({ type: z.literal('front.selected'), candidate: z.string(), reason: z.string(), kept: z.literal(true).optional() }),
  /** The id the chat's CLI (`by`, `Candidate.saves`) saves this folder's conversation under: what the next daemon, or
   *  another model of that CLI, takes up. `totals`: the CLI's running count for each model, as far as it is
   *  booked, which that CLI counts on from; absent where nobody kept it. */
  z.object({ type: z.literal('front.saved'), by: z.string(), id: z.string(), totals: modelTotals.optional(), launch: launchKind.optional(), other: z.object({ id: z.string(), totals: modelTotals.optional() }).optional() }),
  /** The front's thread held `held` tokens and was restarted — a worker's checkpoint, never a compaction — with its newest
   *  `whole` turns as they were and the `carried` before them in words (`providers/thread-carry.ts`). `letGo`: it had let
   *  go of older tool outputs before it closed.
   *  `lost`: it was restarted because its CLI could not take up the conversation it had saved.
   *  `decisions`, `facts` and `asks` counted the old ledger's open items it carried: 0 on every row since 2026-12-13. */
  z.object({ type: z.literal('front.restarted'), candidate: z.string(), held: z.number(), carried: z.number(), whole: z.number().optional(), letGo: z.literal(true).optional(), lost: z.literal(true).optional(), decisions: z.number().default(0), facts: z.number().default(0), asks: z.number().default(0) }),
  /** **Your next line, guessed** (task row 96): the chat model's own guess, where its CLI makes one after a turn
   *  (`front-session.ts guessed`), drawn dim in the empty composer under the answer to `turnId`; Tab takes it, Enter
   *  sends it — gone once anything is typed or a newer turn starts. */
  z.object({ type: z.literal('front.suggested'), turnId: z.string(), line: z.string() }),
  /** Every sign-in was asked what it offers and answered (2026-09-16): the picker's list may have grown, so an
   *  open client reads `front.list` again rather than showing the list it connected with (R29). The daemon's,
   *  not a repo's — one machine has one set of logins — so it reaches every client. `models` is the count
   *  found across them, `asked` when they were asked (ISO; `at` is the stamp's). */
  // `moved`: the saved picks a vendor's retirement moved, said once (task row 63).
  z.object({ type: z.literal('models.discovered'), models: z.number(), asked: z.string(), moved: z.string().optional() }),
  /** The daemon's word on the paired browser changed (T3): paired, on its socket, off it, or a different number
   *  of tabs — the same shape `status` answers on attach (`browser/protocol.ts`). The daemon's, not a repo's:
   *  one machine has one Chrome, so every client's sidebar hears it. */
  z.object({ type: z.literal('browser.changed'), ...browserState.shape }),
  /** Where this copy's update stands changed (`core/update-check.ts`): the pill at the status line's right end, or
   *  none. The daemon's, not a repo's: one machine runs one Briefy, so every client hears it. */
  z.object({ type: z.literal('update.changed'), shown: updateShown.nullable() }),
  z.object({ type: z.literal('browser.actionTime'), taskId: z.string(), startedAt: z.number(), endedAt: z.number(), pageMs: z.number().nonnegative(), permissionMs: z.number().nonnegative() }),
  z.object({ type: z.literal('worker.modelTime'), taskId: z.string(), workerId: z.string(), sampleId: z.string(), source: wireEnum(['api', 'response-item']), ms: z.number().nonnegative(), startedAt: z.number().optional() }),
  /** A visit to the user's app was recorded and kept as a test (T7, D13): the session's id on the store, the
   *  app it is of, its steps, what its events weigh, and how many sessions the app has now. The repo's — the
   *  one recording was turned on in. */
  z.object({ type: z.literal('browser.recorded'), id: z.number(), origin: z.string(), steps: z.number(), bytes: z.number(), sessions: z.number() }),
  /** A site's login kept sealed, or forgotten (T43, R29): the origin alone — never a value. */
  z.object({ type: z.literal('login.kept'), origin: z.string() }),
  z.object({ type: z.literal('login.forgotten'), origin: z.string() }),
  /** The front's login stopped working and a fresh session did not help: the developer chooses — sign in here,
   *  answer on another login, or not now. `signIn` is the vendor's own login command, for the client to run. `key`:
   *  the model runs on your API key and the vendor refused it — its name and the `/key` word that pastes a new one. */
  z.object({ type: z.literal('login.lapsed'), candidate: z.string(), model: z.string(), signIn: z.object({ command: z.string(), args: z.array(z.string()) }).nullable(), alternative: z.object({ id: z.string(), model: z.string() }).nullable(), key: z.object({ name: z.string(), word: z.string() }).optional() }),
  /** The store lost a write nobody branches on — a full disk, a home gone read-only. Said once per outage by
   *  `store.ts`, which latches before it speaks: persisting this event fails the same way, harmlessly, because the
   *  latch is already set and cannot say it twice. The transcript and the cost ledger are incomplete from here
   *  (bugs.md open 10, R29, 2026-09-05). */
  z.object({ type: z.literal('store.degraded'), detail: z.string(), /** The store takes writes again. */ over: z.literal(true).optional() }),
  /** `replaced`: every row this one took the
   *  place of, with its words and its day, so the room and the phone say "replaced" over a fact that went — the store
   *  gives the new row the id of the one just deleted, and "kept #N" with that id read as nothing lost (row 52). Each
   *  carries the rest of its row, `was`, so a task's work taken back puts back what it replaced (task row 76,
   *  `forget-task.ts`); `back` is that row written again. */
  z.object({ type: z.literal('memory.written'), id: z.number(), kind: memoryKind, text: z.string(), source: z.string(), supersedes: z.number().nullable(), replaced: z.array(replacedRow).default([]), back: z.boolean().default(false) }),
  z.object({ type: z.literal('memory.duplicate'), id: z.number(), text: z.string(), /** Who proposed it again: the room says nothing of a quiet source's reconfirmation (T9). */ source: z.string().default('') }),
  z.object({ type: z.literal('memory.expired'), id: z.number(), text: z.string() }),
  /** A task that passed found a fact its brief showed to be wrong (row 52, `memory/use.ts`). A worker's own fact is
   *  shortened to `until`; anyone else's stands, `until` null, and this line is the whole of what happens to it —
   *  a worker's word never ends a fact it ranks below (`curator.ts` TRUST). */
  z.object({ type: z.literal('memory.disputed'), id: z.number(), text: z.string(), why: z.string(), source: z.string(), until: z.number().nullable() }),
  /** A rule did not fit the brief's cap, so it never reached the worker (A3). Without this a dropped rule is
   *  indistinguishable from an obeyed one — the count existed, the names did not, and nothing was emitted. */
  z.object({ type: z.literal('memory.dropped'), taskId: z.string(), rules: z.array(z.string()) }),
  z.object({ type: z.literal('memory.forgotten'), id: z.number(), kind: memoryKind, text: z.string(), /** Kept for its repo alone: ^Z puts it back there, never everywhere (row 53). */ here: z.boolean().default(false), /** It was the person's own (`store-memories.ts Memory.owner`), and is again once put back, kept when it was. */ owner: z.literal(true).optional(), kept: keptWhen.optional(), /** What recorded it, which one kept `before` has again. */ source: z.string().optional(), /** Forgotten by the settings dialog, which shows the value where it stands: no line in the chat (task row 97). */ quiet: z.boolean().optional(), /** Who forgot it: the user, or Briefy keeping its own notes. Absent before it was recorded. */ by: wireEnum(['user', 'briefy']).optional() }),
  z.object({ type: z.literal('task.answered'), taskId: z.string(), question: z.string(), answer: z.string(), from: wireEnum(['memory', 'user', 'chat', 'supervisor', 'parked']), /** The chat that filed the work was asked first, and did not know. */ chatAsked: z.literal(true).optional() }),
  /** **Briefy answered something itself, because nobody is asked at full-auto** (P12). One of these per row of the
   *  escalation contract that would otherwise have been a card — a worker's question, a grey-zone action, an
   *  outward reach — and one per floor that parked instead. It is the digest's whole source, said in its own `what`: the
   *  `rule` and `routine` an event stored before rules were text carries are not read, so it prints as plainly as any
   *  other; `lift` is what would have let a parked act through, and `until` is when the park stops waiting for one. A decision carries `lift` empty and
   *  `until` zero. */
  z.object({ type: z.literal('supervisor.decided'), taskId: z.string(), what: z.string(), outcome: wireEnum(['allowed', 'parked']), lift: z.string().default(''), until: z.number().default(0) }),
  /** **The supervisor answered a worker's question on its merits** (part E item 3). `supervisor.decided` says
   *  that briefy decided rather than asked; this says *what it decided and why*, which is the difference between
   *  a log line and something a person can take back. It carries the question, the answer the worker was given,
   *  the reason in the supervisor's own words, and `until` — the moment `^Z` stops being able to withdraw it,
   *  because a decision the worker has long since acted on is not one an undo can honestly reverse.
   *
   *  It is the event `core/undo.ts` walks for `^Z` and the one `/decisions` prints, so the record a person reads
   *  and the record a person can reverse are the same fact (R7, R29). */
  z.object({ type: z.literal('decision.made'), taskId: z.string(), question: z.string(), answer: z.string(), until: z.number().default(0), reason: z.string().default('') }),
  /** **Taken back** (part E item 3). The worker is told the answer it was given is withdrawn and what stands
   *  instead, in one `tell`, and this is the record that it happened — without it a reversal is a message to a
   *  worker and nothing the loop that learns from reversals could ever read (R29, the same gap `task.reverted`
   *  was filed for). */
  z.object({ type: z.literal('decision.reversed'), taskId: z.string(), question: z.string(), withdrawn: z.string(), instead: z.string().default('') }),
  z.object({ type: z.literal('task.started'), taskId: z.string(), workerId: z.string(), adapter: z.string(), cwd: z.string(), rulesHash: z.string(), cardHash: z.string(), reason: z.string().default(''), /** Briefy's own light worker took this one (P16), rather than the vendor's client: the row says so on its second line. A fact rides its own event (R29) — a `raw-` adapter chosen because the vendor was out of quota is not the same thing and must not read as it. */ light: z.boolean().default(false), /** A room (rooms P1b): your own CLI on its terminal, which stays open through its `/done` and its review. */ room: z.literal(true).optional(), /** The model it spawned on (`Leased.model`, the worker model's pick): the row names it from the start, not only once the vendor reports usage. Null or absent for the adapter's own tier. */ model: z.string().nullable().optional(), /** The commit its branch forked from (S205): the diff pane names it until the first change. Absent from an older build. */ base: z.string().optional(), /** The words told before this start that its run hands its first leg, not its brief (`tasks.ts opening`): owed until a `task.heard` names them (`tell-card.ts keptTells`). Absent where none were. */ owed: z.array(z.string()).optional() }),
  /** **The spec is written** (M17 E1): the compile that stands between a task being filed and its worker starting
   *  is the longest wait in the room, and it ended in a bare row write — so a client open through it saw nothing
   *  at all, and only the next attach ever read what the compiler had done (R29: a fact rides its own event).
   *  The three counts, never the sentence: every surface phrases them itself, as it does `task.done`'s `kept`.
   *  `asked` is what the developer **answered** and `assumed` what nobody did — the supervisor's own answer under
   *  full-auto, or a line of the card left blank. One card can produce both (T58 row 3), and the two numbers name
   *  exactly the brief's `Answered:` and `Assumed:` lines: what was answered re-derived the spec's lines, and what
   *  was assumed is what the report still has to restate. */
  z.object({ type: z.literal('task.compiled'), taskId: z.string(), acceptance: z.number(), assumed: z.number(), asked: z.number(), /** How big the judge read the line (fix 3, `harness/arbiter.ts`): the row's sentence says it, so the event does (R29). `large` for a task compiled before there was a judge. */ size: wireEnum(['trivial', 'small', 'large']).default('large'), /** The lessons the task was handed, by id (2026-10-06 to 2026-12-13): unread, kept so old rows parse. Empty since. */ lessons: z.array(z.number()).default([]), /** The brief as compiled, its spec in it (S205): the start card reads its acceptance lines the moment it is written. */ brief: z.string().optional() }),
  /** **The verifier is running** (fix 5, gates on screen): the checks it is about to run, by name, so a row reads
   *  `verify · test · lint` while they run rather than the worker's last call. The board's `verifying` reached only
   *  the next client to attach; a fact rides its own event (R29). `task.verified` ends it. Empty for a task whose
   *  mode runs no checks. */
  z.object({ type: z.literal('task.verifying'), taskId: z.string(), checks: z.array(z.string()) }),
  z.object({ type: z.literal('wip.changed'), taken: z.number(), waiting: z.number(), limit: z.number(), /** The review places, counted apart from the workers' (`core/semaphore.ts Lane`). Absent on records written before reviews had their own. */ reviews: z.object({ taken: z.number(), waiting: z.number(), limit: z.number() }).optional() }),
  /** The daemon is up, as it has been since `since`, the moment its process started: said at boot and every ten
   *  minutes after, and kept, so a later reader knows when it was down (`harness/up-marks.ts`, front-door E6). No
   *  screen draws it and no client replays it. */
  z.object({ type: z.literal('daemon.up'), since: z.number() }),
  /** **Where a refused round placed each red check against the task's starting commit** (`core/red-since.ts placed`),
   *  written once the starting commit is read, after that round's `task.verified`. Kept for `scripts/blocks.mts`, never drawn. */
  z.object({ type: z.literal('task.placed'), taskId: z.string(), red: z.array(z.object({ name: z.string(), since: wireEnum(['new', 'before', 'unread', 'late', 'none']), by: wireEnum(['names', 'run', 'words']).optional(), apart: z.literal(true).optional() })) }),
  z.object({ type: z.literal('task.done'), taskId: z.string(), summary: z.string(), /** `null`: the report left it out, unknown (S80). */ confidence: z.number().nullable(), workerId: z.string(), kept: z.object({ facts: z.number(), decisions: z.number() }).default({ facts: 0, decisions: 0 }), /** The branch the finished work waits on: the row and the done line both name it (R29 — a fact rides its event). */ branch: z.string().default(''), /** How many files its report says it changed, read from its commits: 0 has nothing to land. Absent on events stored before it. */ changed: z.number().optional(), /** The repo's first finished task: the one moment the done line teaches that work waits on a branch until /merge. */ firstDone: z.boolean().default(false), /** The task this one reviewed, when it is a review: its verdict is announced by `task.reviewed`, so it does not need announcing twice. */ reviewOf: z.string().nullable().default(null), /** **Needs you**: the report's open questions, the one thing the done line says beside its headline. Optional, not defaulted: every emitter of a done that asks nothing stays as it is. */ needs: z.array(z.string()).optional(), /** What it left open that needs no answer. Absent before the two were told apart, when `needs` held both. */ leftOpen: z.array(z.string()).optional(), /** Durable evidence for worker completions; absent on historical events. */ completion: completionRef.optional() }),
  z.object({ type: z.literal('task.failed'), taskId: z.string(), message: z.string(), /** A stop: who asked for it (`core/undo.ts StopBy`). Absent on a failure, and on a stop from before it was kept. */ stop: z.object({ by: wireEnum(['user', 'goal', 'undo', 'briefy']) }).optional(), /** As `turn.error`'s: the fault its maker said it in. */ fault: faultSchema.optional(), /** A filed review whose check found no change to review: the row ends so its goal can settle, and nothing failed. */ noChanges: z.literal(true).optional() }),
  /** One worker turn ended without a report, even if the task continues or git salvage succeeds. Trace only:
   *  bounded metadata from the adapter, never agent text, a task failure, or a change to the row's reading. */
  z.object({ type: z.literal('task.worker-outcome'), taskId: z.string(), workerId: z.string(), outcome: z.literal('no-report'), diagnostic: z.string() }),
  /** **The task is waiting, not over** (tasks 2026-09-17 row 8). A pause — yours, or one Briefy took — used to ride
   *  `task.failed` with a message that began "paused", and every surface that did not read the message drew a
   *  failed row: the board, the room's line, the notice. A pause is its own fact (R29): who asked for it, and the
   *  one command that ends it. The worker's checkpoint is on the row; `/resume` picks it up from there. */
  z.object({ type: z.literal('task.paused'), taskId: z.string(), /** Who asked: `by you`, or the pausing gate's own sentence. */ why: z.string(), /** The command that carries on: `/resume <id>`. */ lift: z.string(), /** The row is `blocked` behind other work, not `paused`: absent for a pause. */ blocked: z.literal(true).optional() }),
  /** **A resume is taken** (row 41): the task is work about to start again from this moment — `queued` on its row, said
   *  here in the same act, until a worker takes it a slot, a compile and a boot later (`task.started`). Until it was
   *  said, every surface and every wait read the task as paused, or stranded, in between; and the turn that took it
   *  names it, as one that files a task names that (`harness/front-lane.ts`). */
  z.object({ type: z.literal('task.resumed'), taskId: z.string() }),
  /** **The row left the crew**: a finished row stays until the user removes it. The removal is written on the row
   *  (`dismissed_at`) and said here in the same call, so the open client's crew drops it now and the next client reads
   *  the same crew off the board. Nothing else about the task changes. */
  z.object({ type: z.literal('task.dismissed'), taskId: z.string(), /** `/remove` or `/drop`, the user's own (`crew.ts leaveCrew`): it drops the accepted goal part on that task (`goal-parts-completion.ts`). */ by: wireEnum(['owner']).optional() }),
  /** A task's row as it now stands (scale step 6b: every row change emits), or null for one removed: what the board
   *  answers, sent only to a connection that said it reads rows (`harness/serve.ts forThisClient`). Live: a client that
   *  was away reads the board again, never a replay of these. */
  z.object({ type: z.literal('task.row'), taskId: z.string(), row: boardRow.nullable() }),
  /** **You named it** (task row 66): written on the row and said here in the same call, as the crew's removal is — so the
   *  open client's row, tab and board say it now and the next one reads it off the board. '' is its number again. */
  z.object({ type: z.literal('task.renamed'), taskId: z.string(), name: z.string() }),
  /** **Its branch and the branch it lands on** (task row 123), said when either is set or changes: as it opens, when your
   *  first request names it, and when you land it elsewhere (`/into`). `landsOn` '' where it opened with your checkout on no branch.
   *  `publishes`: what `/pr` does from here, read off origin's address — `pr` where origin is on GitHub, `push` where it is a
   *  folder or another host, so the offer says the branch is pushed, not that a pull request opens. Absent where no origin.
   *  Said again as the work finishes where origin is no GitHub (`lands-on.ts sayPublished`): `pushed`, the branch on origin
   *  that already holds its head, so nothing offers that push again; `published`, Briefy's own word on the pull request
   *  the work asked for — none can open there — which the done line says whatever the worker said. */
  z.object({ type: z.literal('task.landing'), taskId: z.string(), branch: z.string(), landsOn: z.string(), publishes: wireEnum(['pr', 'push']).optional(), pushed: z.string().optional(), published: z.string().optional() }),
  z.object({ type: z.literal('task.merged'), taskId: z.string(), branch: z.string(), /** The paths that just landed in the checkout: the merge is the moment the empty folder fills (R29). */ files: z.array(z.string()).default([]), /** Merged by disposition (M16 16.4) rather than a typed /merge: the line says so, and says why it could. */ auto: z.boolean().default(false), ...mergeMade }),
  /** **What Briefy saved into your project folder** (`harness/kept-saved.ts`): a draft of each file a passing completion's
   *  checks kept, said right after that completion (`as: 'draft'`, `Exports/Drafts/…`), and the version taken, said right
   *  after `task.merged` (`final`, `Exports/Final/…`). Each file is its kept record (`keptFile`) with `saved` — where it is,
   *  from the project folder and never the machine's own path — or null with `why` not; `already`: those bytes were there,
   *  so nothing was written; `gone`: Briefy's own copy is gone or changed too. `folder` is the project folder's own name,
   *  `head` the commit the completion checked, `passed` whether all its checks passed. Read only by `core/made.ts`. */
  z.object({ type: z.literal('task.saved'), taskId: z.string(), folder: z.string().default(''), head: z.string().default(''), passed: z.boolean().default(true), files: z.array(keptFile.extend({ bytes: z.number().default(0), as: wireEnum(['draft', 'final']).default('final'), saved: z.string().nullable(), why: z.string().default(''), already: z.literal(true).optional(), gone: z.literal(true).optional() })) }),
  /** **Briefy's store let its own copies of these of the task's files go** (`harness/kept-retention.ts`): its sweep removed
   *  their folders once no task needed them for thirty days, and says so on each task whose record names one, one event
   *  for each folder, written just before it goes — `fingerprints`, the SHA-256 of each, never a path. Every reading of the task's record then says Briefy's copy
   *  is gone and names no place in the store, until a verdict keeps the same bytes again (`core/made.ts`). */
  z.object({ type: z.literal('task.unkept'), taskId: z.string(), fingerprints: z.array(z.string()) }),
  // `warning`: the check held the report and said something — paperwork, never a failed round (`harness/verify.ts`).
  z.object({ type: z.literal('task.verified'), taskId: z.string(), passed: z.boolean(), /** No check ran for real (`verify.ts`): the finish says `ungated`, never `verified`. */ ungated: z.boolean().optional(), /** The repo's first finished work with no check declared to gate it (`memory/first-ungated.ts`): its done line says so, once. */ firstUngated: z.literal(true).optional(), checks: z.array(verifiedRow), /** What the checks the task's own `.briefy.json` added beside the project's said (`verify.ts Verification.own`), apart from `checks`: each ran as a project check does, and none ever vouches for the work. Absent where it added none. */ own: z.array(verifiedRow).optional() }),
  /** Written by the tests-first mode, which went on 2026-12-16: nothing emits it now, and an old log still reads. */
  z.object({ type: z.literal('task.tested'), taskId: z.string(), by: z.string(), files: z.array(z.string()), red: z.boolean(), evidence: z.string(), independent: z.boolean().default(true) }),
  /** A merge briefy made, undone (`^Z`, `/revert`). It had no event at all: the row's summary changed and nothing
   *  said so, so no client learnt of it and the loop that learns from a reversed decision had nothing to read
   *  (R29, part E item 2). */
  z.object({ type: z.literal('task.reverted'), taskId: z.string(), branch: z.string(), summary: z.string(), completion: completionRef.optional() }),
  /** The user's own commit on a landed task's files within a week of its merge. Older versions wrote it; nothing does
   *  now. */
  z.object({ type: z.literal('task.edited'), taskId: z.string(), sha: z.string(), files: z.array(z.string()), subject: z.string() }),
  /** One acceptance line the user should not have to say twice, put to them. It is emitted
   *  **before** the card, so the digest carries the proposal whether or not anybody was there to answer it —
   *  and it is the record "proposed once" is read back from. */
  z.object({ type: z.literal('feedback.proposed'), taskId: z.string(), shall: z.string(), source: wireEnum(['rejection', 'review', 'tell', 'reversal', 'edited']), mode: z.string(), paths: z.array(z.string()).default([]), /** false: noted while the dial asks nobody, so no card went up. */ asked: z.literal(false).optional() }),
  /** A proposal taken back before anybody answered it: made from a commit that was Briefy's own, not the user's
   *  correction. The digest no longer shows it waiting on a `y`. */
  z.object({ type: z.literal('feedback.withdrawn'), taskId: z.string(), shall: z.string(), why: z.string() }),
  z.object({ type: z.literal('memory.why'), id: z.number(), kind: z.string(), text: z.string(), bornAt: z.number(), source: z.string(), provenance: z.string(), why: z.string(), /** The repo the fact belongs to — `scope`, because `repo` is the envelope's stamp. */ scope: z.string().nullable() }),
  z.object({ type: z.literal('task.progress'), taskId: z.string(), check: z.string(), ok: z.boolean(), /** The run had no test in it (`harness/nothing-ran.ts`): no failure, and said as itself, never a pass. */ ungated: z.boolean().optional(), /** The run was killed at its time cap: neither a pass nor the work's failure. */ timedOut: z.boolean().optional(), ms: z.number(), runs: z.number(), /** What a red run said, bounded (`progress.ts` `excerpt`): the failing tests, else its first lines. Absent on a green one. */ excerpt: z.string().optional() }),
  /** A PR Briefy did not open, reviewed on GitHub at this head (`harness/pr-review.ts`): a head reviewed is never reviewed again. */
  z.object({ type: z.literal('pr.reviewed'), head: z.string(), ...paidOnPr }),
  /** A teammate's reply in a Briefy review thread, done with (`harness/pr-talk.ts`): answered, nothing to say, or given
   *  up after a retry: the first `failed` one is tried once more, the second is the last. */
  z.object({ type: z.literal('pr.replied'), reply: z.number(), ...paidOnPr }),
  z.object({ type: z.literal('review.priced'), inputReceipt: z.string().optional(), taskId: z.string(), reviewTaskId: z.string(), ms: z.number(), costUsd: z.number(), tokens: z.number() }),
  /** What a room did while you were away, said to the client that came back to it (rooms P2, task row 6): what you
   *  asked, what changed, what it waits on now — above the composer, gone at the first key. */
  z.object({ type: z.literal('room.away'), taskId: z.string(), lines: textLines }),
  /** A room's own record (rooms P2, task row 6; the reference's "earned autonomy, measured"): its reading when it
   *  changes, each minute you typed into it, and each round its ready card closed — clean when nothing blocked and its
   *  work was taken. `/study` reads them; a streak of clean rounds earns the offer to take small changes by themselves. */
  z.object({ type: z.literal('room.state'), taskId: z.string(), state: z.string() }),
  z.object({ type: z.literal('room.input'), taskId: z.string(), minute: z.number() }),
  z.object({ type: z.literal('room.round'), taskId: z.string(), clean: z.boolean(), lines: z.number(), auto: z.boolean() }),
  /** A race of rooms (rooms P4, `room-race.ts`): its rooms as it starts, and as it settles its winner ('' for none) and
   *  the line that says why. While it runs, its rooms' reviews are its to judge — no one is offered a merge of one. */
  z.object({ type: z.literal('room.race'), race: z.string(), taskIds: z.array(z.string()), winner: z.string().default(''), line: z.string().default('') }),
  /** A failed reading of board totals: kept on the task's trace, never a status or conversation update. */
  z.object({ type: z.literal('task.change-unavailable'), taskId: z.string(), detail: z.string() }),
  /** The shared checkout watch heard writes resume or reach quiet. Live only: row facts count the quiet moment,
   *  independently of tool results or declared checks; resuming writes discard a queued count. */
  z.object({ type: z.literal('task.worktree'), taskId: z.string(), quiet: z.boolean() }),
  z.object({ type: z.literal('task.alert'), taskId: z.string(), kind: wireEnum(['model-mismatch', /** No longer raised (the prose rotation went, 2026-12-13): kept so stored alerts still parse. */ 'trajectory', 'kill', 'rotate', 'no-start', 'no-take', 'declared', 'misfiled', 'granted', /** A worker reached a listed host without a card (`egress-policy.ts`): kept in the trace, never drawn — the list is reached by nearly every task. */ 'reached', 'pr', /** A room's reading (rooms P1b): its row's line, never drawn in the conversation. */ 'room', /** A task's checkout that could not be given back when it ended (`reclaim.ts givenBack`). */ 'reclaim', /** What git ignores that a task made, set aside as its checkout went, or why it was not (`workers/ignored-aside.ts`). */ 'kept', /** Its merge waits in the merge queue, or the queue sent it back (`merge-queue.ts`). */ 'queued', 'queue-out', /** Started by a phone that was cut off (`memory/phone-cut.ts`): Briefy lands or publishes it no more by itself. */ 'cut-off', /** **A hold said on its row alone** (the sixth walk, 2026-11-29): finished work shadow holds, whose done line already offered its `/merge` — the live row takes it, the conversation never draws it and the front is never told it. */ 'shadow-held', /** A new site's card nobody answered in `WORKER.siteCardMs` while shown (`egress-policy.ts`): the worker went on without it. */ 'skipped']), detail: z.string(), /** The longer form the transcript keeps and the room never draws — a vendor's own exit text under a no-start (UITodo A2: trimmed at the source). */ why: z.string().optional(), /** What holds it and what lifts it (E4, `core/wait.ts`), beside the words in `detail`: absent where the line is no wait. */ wait: waitReason.optional(), routeHold: routeHold.optional(), /** **Its only red was already red on the base** (`recourse.ts unrelated`): the failing tests the throw-probe found failing the same way on the branch the work lands on — said `still red, as before` (`words.ts redAsBefore`), never done. */ onBase: z.object({ tests: z.number().int().nonnegative(), branch: z.string() }).optional(), /** The adapter whose vendor closed this task's stream (`retry.ts vendorClosed`): a burst of them on one login slows its next starts (`core/pressure.ts`). */ dropped: z.string().optional(), /** What a session's tab waits for or lacks now, on each of its `room` lines; absent, nothing. */ tab: tabNote.optional() }),
  z.object({ type: z.literal('worker.text'), ...workerWords, ...afterThought }),
  /** The words a worker is writing that no `worker.text` has said yet (`worker-speech.ts`): all of them each time, so
   *  the latest replaces the one before and a lost one costs nothing. The pane draws them until they are said. */
  z.object({ type: z.literal('worker.delta'), ...workerWords }),
  /** A worker thinking, where its vendor says so: a stretch opening, saying what it is about ('' while nothing says
   *  it), its end. The pane folds it into one line (`worker-thinking.ts`); live only, like `turn.thinking`. */
  z.object({ type: z.literal('worker.thinking'), taskId: z.string(), workerId: z.string(), subject: z.string(), ended: z.boolean(), /** The vendor's running estimate of the tokens this stretch has thought, where it says one (0 where it says none): the pane counts it up as the chat's row does (`turn.thinking`). */ tokens: z.number().default(0) }),
  /** **A call the worker's model is writing** (the chat's `turn.calling`): the tool and its input as far as it is
   *  whole, and the lines of a change so far — from the call's first byte, before it runs. Live only: the call itself
   *  is the `worker.tool` that follows. */
  z.object({ type: z.literal('worker.calling'), ...workerOf, ...callingOf }),
  /** **A running call's latest output**: its last lines as they come, for the pane to draw under the call until its
   *  `worker.result` says the whole. Live only. */
  z.object({ type: z.literal('worker.progress'), ...workerOf, id: z.string(), lines: textLines }),
  z.object({ type: z.literal('worker.tool'), taskId: z.string(), workerId: z.string(), name: z.string(), input: z.unknown(), parent: z.string().nullable(), /** This call's own tool-use id, so its result finds it (P1); '' from a path that carries none. */ id: z.string().default(''), ...afterThought }),
  /** What a call gave back, one line of it (P1): the worker pane draws it under the call. */
  z.object({ type: z.literal('worker.result'), taskId: z.string(), workerId: z.string(), id: z.string(), tail: z.string(), ok: z.boolean(), /** Its lines (T18 row 2): a command's output under its row — the first where it worked, the last where it failed — three live and the rest on a press. Empty from a row written before it was carried. */ lines: z.array(z.string()).default([]), /** The test run its output was (slice 9), where it was one: absent for anything else. */ tests: testRun.optional(), /** Only its launch (S136): the call went on in the background, whatever its input said. */ background: z.literal(true).optional(), /** An edit's first changed line, in the file before and after, off the CLI's own patch: the pane numbers its hunk. */ start: z.object({ old: z.number(), new: z.number() }).optional(), /** A secret by where it came from that its whole output held, named, never its value (`workers/filter.ts answerOf`): it taints the task. */ secret: z.string().optional(), /** The call was refused before it ran, and its lines are why. */ refused: z.literal(true).optional() }),
  z.object({ type: z.literal('worker.usage'), taskId: z.string(), workerId: z.string(), usage, contextTokens: z.number(), costUsd: z.number(), model: z.string().nullable(), /** What the session was set to run on, where its vendor names no served model and Briefy chose none. */ asked: z.string().optional(), /** The model's real window, as the adapter reports it (R23) — the gauge divides by this, never by one constant for every model. Null when the event does not know it. */ window: z.number().nullable().optional(), /** The turn so far at list price, mid-turn, where the worker prices its requests (a key worker): the row says `≈` until the turn's billed usage replaces it (step 4, 2026-10-13). */ estimateUsd: z.number().optional() }),
  z.object({ type: z.literal('worker.rotated'), taskId: z.string(), from: z.string(), to: z.string(), contextTokens: z.number(), /** Where a switch moved the task (row 50): the next worker's adapter and model; absent is the one before's. */ model: z.string().optional(), adapter: z.string().optional() }),
  /** What an agent's CLI says it has left (task row 115, `core/meter.ts`): its context and its plan's windows, as the CLI
   *  said them. A picture of now, like the screen: never kept, never replayed — the board row carries the last one. */
  z.object({ type: z.literal('worker.meter'), taskId: z.string(), workerId: z.string(), meter: meterSchema }),
  /** A switch on the same session (row 50): the worker's next call is on `model`, at `effort` ('' is the dial's). */
  z.object({ type: z.literal('worker.retargeted'), taskId: z.string(), workerId: z.string(), model: z.string(), effort: z.string() }),
  /** A worker waiting on a person gave its process back (P15): its session is on disk, whole, and it is resumed on
   *  that session when every card it was waiting on is answered. */
  z.object({ type: z.literal('worker.parked'), taskId: z.string(), workerId: z.string() }),
  /** The answers are in: the parked session is being opened again, on the same worker id. */
  z.object({ type: z.literal('worker.resuming'), taskId: z.string(), workerId: z.string() }),
  /** A side worker — a chat browse's — gave its process back for good, however it ended, and leaves the
   *  crew. It never had a task start, so no task's end retires it. */
  z.object({ type: z.literal('worker.ended'), taskId: z.string(), workerId: z.string() }),
  /** Sub-agents this worker has running right now, each one a unit of the fleet's ceiling (P15). */
  z.object({ type: z.literal('worker.subagents'), taskId: z.string(), workerId: z.string(), running: z.number() }),
  /** The daemon's dial to its relay came up or went down (M14), or a phone came to watch through it or left. */
  z.object({ type: z.literal('relay.changed'), up: z.boolean(), phone: z.boolean().optional() }),
  /** A worker's real terminal moved (M17 17.2): a tick, never the bytes — the picture is asked for with
   *  `task.screen`; this says when to ask again. Not persisted, not replayed, not relayed. */
  z.object({ type: z.literal('worker.screen'), workerId: z.string(), seq: z.number() }),
  /** A picture a call gave back (T18 row 9): a screenshot the worker read, the browser's frame once there is one
   *  — the PNG itself, base64, with its size, on the call it belongs to. A picture, not a fact: not persisted,
   *  not replayed, not relayed (`PICTURE_EVENTS`); the pane draws it where the terminal can, and says its size
   *  where it cannot. */
  z.object({ type: z.literal('worker.image'), taskId: z.string(), workerId: z.string(), id: z.string(), png: z.string(), width: z.number(), height: z.number() }),
  /** A worker's, a plain row of the pane; `known`, the CLI's bookkeeping, no row. */
  z.object({ type: z.literal('worker.unmodeled'), taskId: z.string(), workerId: z.string(), ...plain, known: z.literal(true).optional() }),
  z.object({ type: z.literal('permission.request'), requestId: z.string(), taskId: z.string(), workerId: z.string(), tool: z.string(), what: z.string(), blastRadius: z.string(), reversible: z.boolean(), /** Why it is asked although the dial would settle it. */ why: z.string().optional(), input: z.unknown(), cardWords: cardWords.optional() }),
  z.object({ type: z.literal('permission.decision'), requestId: z.string(), decision: wireEnum(['allow', 'deny', 'always', 'session', 'project', 'edit', 'unanswered']) }),
  // `released`: the daemon took this repo's spares back (P15). `residentMb`: what one booted spare of this adapter
  // weighs on this machine, once it has been read — the number the fleet's ceiling uses.
  z.object({ type: z.literal('pool.state'), adapter: z.string(), state: wireEnum(['warming', 'ready', 'empty', 'released']), spares: z.number(), residentMb: z.number().optional() }),
  // `by: 'briefy'`: the words are Briefy's, not the person's — its own withdrawal of an answer, or the chat's wording of a
  // line that does not hold it (row 79). `atCard`: told while the task waited on a card (`tell-card.ts`), said in answer
  // to it (S9). `atResume`: the words of a `/resume` (`boot.ts resume`) — a go-ahead for this run, "I authorise it".
  z.object({ type: z.literal('task.told'), taskId: z.string(), text: z.string(), by: z.literal('briefy').optional(), /** The line the person typed, where `text` is the chat's wording of it. */ typed: z.string().optional(), atCard: z.literal(true).optional(), atResume: z.literal(true).optional(), /** Kept for a later leg: of a task not running (`tell-card.ts tellPaused`), or one its running turn did not take (`tellRunning`) — until a `task.heard` names it. */ queued: z.literal(true).optional() }),
  /** **The queued words a leg's worker took**, each once: at its first answer to the input that carried them (`tell-card.ts queuedTells`), or as a turn began a line steered into it. What a daemon after this one reads back as still owed (`tell-card.ts keptTells`) leaves these out. */
  z.object({ type: z.literal('task.heard'), taskId: z.string(), words: z.array(z.string()), /** Taken by a worker whose attempt then did nothing, so the session that takes over never read them: owed again (`tell-card.ts letGo`). */ again: z.literal(true).optional() }),
  /** The user's complete words after an append was kept on this goal, including earlier feedback and settlements. */
  z.object({ type: z.literal('goal.owner'), goalId: z.string(), owner: z.string() }),
  /** An input could not be staged; the goal continues with its words intact. Kept and shown once per source. */
  z.object({ type: z.literal('goal.input-warning'), goalId: z.string(), source: z.string(), reason: z.string() }),
  z.object({ type: z.literal('goal.planned'), goalId: z.string(), line: z.string(), tasks: z.array(z.object({ line: z.string(), mode: z.string(), dependsOn: z.array(z.number()), /** The goal's own words the task carries and its worker rules (S200, S145): what its brief is written from, so a draft is keyed as the task is filed. */ carries: z.array(z.string()).optional(), rules: z.array(z.string()).optional(), /** The file both this task and an earlier one change, and the waits it made (`goal.ts shares`): the dialog says why it waits. */ shares: z.string().optional(), sharesOn: z.array(z.number()).optional() })), /** What the plan will cost before it starts — the S6 estimate (§12 phase 3). */ estimate: z.object({ ms: z.number(), costUsd: z.number(), tokens: z.number(), from: z.number() }).nullable().default(null), /** Why the plan has the shape it has when the planner is not what shaped it — `the planner did not answer (…) — this runs as one task`, a restart, a replan's feedback — so the dialog, which hides the card, still says it (§25.87 row 6). */ note: z.string().default(''), /** The plan's file as the daemon wrote it, under whatever `BRIEFY_HOME` is; empty on an event from before it was carried. */ file: z.string().default('') }),
  /** **A goal being planned, said while it is** (g139, 2026-10-23): the chat sat blank ~50 s between the ack and
   *  `goal.planned`, and the board said nothing ran. Once as the planner starts and once a step: `step` is what it is on. */
  z.object({ type: z.literal('goal.planning'), goalId: z.string(), line: z.string(), step: z.string().default('') }),
  z.object({ type: z.literal('goal.approved'), goalId: z.string(), taskIds: z.array(z.string()), planReceipt: z.string().optional() }),
  z.object({ type: z.literal('goal.parts-recorded'), goalId: z.string(), planReceipt: z.string(), /** `recovery`: the user accepted a legacy goal's current tasks on its card (`goal-part-recovery.ts`). */ source: wireEnum(['continuation', 'addition', 'recovery']) }),
  /** An approved goal carrying on from a stopped task, without approving its plan again. */
  z.object({ type: z.literal('goal.resumed'), goalId: z.string() }),
  /** Historical interruption event: `state` is the persisted outcome; absence means an actual drop. */
  z.object({ type: z.literal('goal.dropped'), goalId: z.string(), reason: z.string(), /** Who dropped it: the user (`/kill gN`, the plan card's drop) or Briefy. Absent before it was kept. */ by: wireEnum(['user', 'briefy']).optional(), state: wireEnum(['awaiting', 'failed', 'dropped']).optional() }),
  /** **A goal waits on a task that stopped; it does not fail with it**. `words`: the user's own for the goal
   *  (`GoalRow.owner`, '' where nobody typed one), so the front can tell a side of a conflict they wrote from
   *  one Briefy's brief added. */
  z.object({ type: z.literal('goal.waiting'), goalId: z.string(), taskId: z.string(), reason: z.string(), words: z.string() }),
  /** The convergence card's durable allowance and the user's decision; feedback delivery remains the runner's
   *  responsibility. */
  z.object({ type: z.literal('task.review-decision'), taskId: z.string(), round: z.number(), tip: z.string(), allow: z.number(), deadline: z.number(), timedOut: z.boolean(), choice: wireEnum(['waiting', 'more', 'accept', 'split', 'converged']), applied: z.boolean(), result: z.string(), questionId: z.string() }),
  z.object({ type: z.literal('task.review-accepted'), taskId: z.string(), reviewTaskId: z.string(), adapter: z.string(), upTo: z.string(), followups: z.string(), /** Said where the review's one fix round ended and what it took was set down as a note, not accepted by the user (`review.ts noted`). */ noted: z.string().optional(), findings: z.array(z.object({ path: z.string(), line: z.number(), severity: z.string(), claim: z.string(), /** A change nobody asked for, as its reviewer marked it, and its effect (`workers/report.ts UNASKED_MARK`): absent on an older verdict. */ unasked: z.enum(['harmless', 'changes-behaviour']).optional().catch(undefined), effect: z.string().optional() })) }),
  z.object({ type: z.literal('task.reviewed'), checkReceipt: z.string().optional(), taskId: z.string(), reviewTaskId: z.string(), adapter: z.string(), /** Legacy acceptance amendment; new decisions of the user use task.review-accepted. */ amended: z.literal(true).optional(), /** A new verdict owes a convergence card; historical reviews never acquire one merely by booting. */ decisionRequired: z.literal(true).optional(), /** The findings one fix task takes: the reviewer's own blocking list (`severity.ts`). Briefy's own ledger findings are shown and never auto-fixed, so they are counted by `blocking` alone (T27). */ blockers: z.number(), /** **Everything that stands in the way** (T57 row 1) — the reviewer's and Briefy's together, in one vocabulary. What every screen counts and what the front's line says; 0 on an event stored before T57, where `blockers` was the only number there was. */ blocking: z.number().default(0), /** The fix task the blockers were handed to — empty when none will be filed (the one round is spent) and the branch is the developer's (R29). */ fixTaskId: z.string().default(''), /** **Where the must-fix go, decided once** (the sixth walk, 2026-11-29): `true` where they go back into the session that wrote the work (decision 22, `fix-line.ts fixInSession`), so no fix task is filed and none is the developer's; absent on a verdict stored before it, and wherever they do not. */ inSession: z.literal(true).optional(), /** What the reviewer could not read, after its one retry: the work is not reviewed, whatever the counts say. */ unread: z.string().optional(), /** How many findings the verdict has; `findings` carries at most `REVIEW.findingsShown` of them, what blocks first. Absent on an event stored before it, where a full list is only a floor. */ found: z.number().optional(), findings: z.array(z.object({ path: z.string(), line: z.number(), severity: z.string(), claim: z.string(), /** A change nobody asked for, as its reviewer marked it, and its effect (`workers/report.ts UNASKED_MARK`): absent on an older verdict. */ unasked: z.enum(['harmless', 'changes-behaviour']).optional().catch(undefined), effect: z.string().optional() })) }),
  /** **A finished task nothing will read** (2026-09-22 drive, row 5, second half). The loop closes at the two
   *  moments a *review* produced — a verdict with no fix coming, and a fix round landing — but two endings
   *  produce no review at all: a change whose review is waived (`depth: 'none'`, the drive's own #3)
   *  and `/review off`. Nothing was listening for either, so under full-auto they were neither taken nor
   *  mentioned. The review loop is the one place that knows which of them a task had, so it says so and the
   *  disposition closes on it as it does on a verdict. */
  z.object({ type: z.literal('task.unreviewed'), taskId: z.string(), /** `waived`: no review was made — the task was sized trivial, or the judge asked for none · `off`: the review dial is off · `unchanged`: the branch changes no file · `quiet`: it changes only files no review reads · `clean`: a repair whose merges met no conflict · `kind`: no review reads work of its kind — a plan, a fix another row's review covers, or a repair settled so before repairs were read · `unread`: on full-auto, its review gave no verdict twice. */ why: wireEnum(['waived', 'off', 'unchanged', 'quiet', 'clean', 'kind', 'unread']) }),
  z.object({ type: z.literal('goal.landed'), goalId: z.string(), taskId: z.string(), outcome: wireEnum(['landed', 'conflict']), detail: z.string(), fixTaskId: z.string().default('') }),
  z.object({ type: z.literal('goal.merged'), goalId: z.string(), branch: z.string(), ...mergeMade, /** Merged by a disposition rather than by the user, as `task.merged`'s. */ auto: z.boolean().optional(), /** Its tasks this landing moved to merged with it (`goal-tasks.ts`). */ carried: z.array(z.string()).optional() }),
  /** **The user undid a goal's merge** (`results.ts revertMerge`): the goal is done again, and `tasks`, the ones its landing
   *  had moved, with it. `completion` is its `goal.done` receipt, read again before the row moved. */
  z.object({ type: z.literal('goal.reverted'), goalId: z.string(), branch: z.string(), summary: z.string(), tasks: z.array(z.string()), completion: z.string().optional() }),
  /** A merge into your branch refused on a conflict (task row 102): the work, the branch it was going into, and every path
   *  that conflicts — what files the one fix (`land-fix.ts`). */
  z.object({ type: z.literal('merge.conflicted'), workId: z.string(), into: z.string(), files: z.array(z.string()), /** The tips of the branch it was going into and of the work: a fix is cut from the one and filed against the other. */ tip: z.string().default(''), from: z.string().default(''), /** The repo lands by rebase, so the conflict is yours: kept for its tips, and no fix is filed — one that merges your branch in cannot be rebased on it. */ yours: z.literal(true).optional() }),
  /** A task's merge held back by the project's own checks, run on the merged tree: the branch it was going into, and the
   *  checks that were red. */
  // A row stored with its task under `workId` is the same fact, so it is read as one.
  z.looseObject({ type: z.literal('merge.red') }).transform((e) => ({ taskId: e['workId'], ...e })).pipe(z.object({ type: z.literal('merge.red'), taskId: z.string(), into: z.string(), checks: z.array(z.string()), /** The tips of `into` and of the work it was red at; an event without them is at no tips that stand. */ tip: z.string().optional(), from: z.string().optional() })),
  /** The goal's work all landed and its own branch is being checked now (task row 102): what it waits on, said.
   *  Its stored line travels with it: the client may never have seen its planning. Empty on older events. */
  z.object({ type: z.literal('goal.checking'), goalId: z.string(), branch: z.string(), line: z.string().default('') }),
  z.object({ type: z.literal('goal.done'), goalId: z.string(), summary: z.string(), done: z.number(), failed: z.number(), notes: z.number().default(0), state: wireEnum(['done', 'failed']).optional(), completion: z.string().optional(), /** The review findings its own tasks left standing (`goal-report.ts openNotes`). */ open: z.array(z.string()).optional() }),
  z.object({ type: z.literal('worker.quota'), adapter: z.string(), status: wireEnum(['allowed', 'allowed_warning', 'rejected']), utilization: z.number().nullable(), resetsAt: z.number().nullable(), window: z.string(), /** Said by the chat's own CLI, not a worker's or a room's. */ chat: z.literal(true).optional(), /** The windows that CLI listed with their shares, for the usage card alone. */ windows: z.array(heardWindowSchema).optional() }),
  /** `/theme` wrote the config; every open client repaints in the same commit (R29 — a write alone reaches only the next client). */
  z.object({ type: z.literal('theme.changed'), theme: z.string(), /** Running agents whose CLI read its colours once and keeps them until it starts again (codex): their panes keep the old look, and the client says so (row 90). */ kept: z.number().optional() }),
  /** **A setting moved** — effort, review, marks, a door, anything the settings dialog shows — from a line typed in
   *  any client, the phone, or the dialog itself (R29). It carries no values: a setting is partly the folder's and
   *  partly the developer's, so each client asks `settings.get` for its own folder's reading, and an open dialog
   *  shows the change in the same breath. `what` is the command that moved it, for the log. */
  z.object({ type: z.literal('settings.changed'), what: z.string() }),
  /** **The dial moved, and every surface on its repo says so.** It is a repo's (`attachRepo` holds one each), so
   *  it reaches that repo's clients and no other, or a dial moved in one repo would read on another's bar. A bar that
   *  only showed the profile its client fetched at attach would keep the old word after `/mode` from another client,
   *  the dial dialog on the daemon's side, or a plan card answered "ask me at each step". */
  /** What the user asked the dial for. Whether it is in force is `shadow.changed`'s alone, sent beside it: two carriers
   *  of one fact are how they disagree. */
  z.object({ type: z.literal('profile.changed'), profile: z.string() }),
  /** The dry run's caption (task row 54): one line per stage of the first run's demo task, said as the stage
   *  happens — stage `n` of `of`, 0 the line that opens it; `fail` where what happened is not what should have.
   *  `of` 0 is a one-time tip instead (`first-tips.ts`): the same line, about a moment in a repo of yours. */
  z.object({ type: z.literal('tour.step'), n: z.number().int(), of: z.number().int(), text: z.string(), fail: z.boolean().default(false), /** The task a one-time tip is about, where it is about one (`first-tips.ts`): its line goes once that task merges. */ taskId: z.string().optional() }),
]);

/** The envelope, not the union: every event carries when it happened and, once a daemon serves more than one repo,
 *  which repo it happened in (A8). Absent means "wherever the daemon was", which is what every older row says. */
/** What a secret card's answer reads as on the bus, in the transcript and in the corner (T43). */
export const MASKED = '••••';

export const stampedSchema = z.intersection(eventSchema, z.object({ seq: z.number(), at: z.number(), repo: z.string().optional() }));

/** An answer that opens with this is an ack for a delegated line (`→ implement #12 · done when: …`). The client
 *  drops it where the task's block already says it (`state.ts appendDelta`), and the store never joins it to the
 *  words around it (`store-events.ts`), or the drop would take them too. One owner for both (R7). */
export const ACK = '→ ';

/** Events that are a picture rather than a fact: the transcript never keeps them (M17 17.2). */
const PICTURE_EVENTS: ReadonlySet<string> = new Set(['worker.screen', 'worker.image', 'turn.picture']);
/** What only a client watching now wants: the pictures, the front's status words and thought (task rows 81, 98), the
 *  call it is writing and a long call's step (task row 100), what an agent has left (task row 115), the words a worker
 *  is writing before they are said and what it is thinking, the call it is writing and a running call's output, and a
 *  row as it changes (step 6b). Not persisted or replayed. The relay forwards only its explicit worker allowlist,
 *  while a phone watches, to a relay that understands temporary delivery. */
export const LIVE_EVENTS: ReadonlySet<string> = new Set([...PICTURE_EVENTS, 'turn.doing', 'turn.thinking', 'turn.calling', 'tool.progress', 'worker.meter', 'worker.delta', 'worker.thinking', 'worker.calling', 'worker.progress', 'task.row', 'task.worktree', 'front.waiting']);

export type TurnKind = z.infer<typeof turnKind>;
export type Event = z.infer<typeof eventSchema>;
export type Stamped = z.infer<typeof stampedSchema>;
/** Whose words a tell carries, where they are not the person's as typed: Briefy's own, or the chat's wording of a line they typed. */
export type TellBy = 'briefy' | { readonly typed: string };
/** A tell as the user's word: as typed, with the chat's wording of it after, which says what a short yes was to. */
export const toldWords = (e: { readonly text: string; readonly typed?: string | undefined }): string => (e.typed === undefined ? e.text : `${e.typed} (passed on as: ${e.text})`);
/** Pauses and failures carried by the interruption event are resumable, never an actual drop. */
/** The task an event is about; '' for one about none. */
export const taskOfEvent = (e: Event): string => ('taskId' in e && typeof e.taskId === 'string' ? e.taskId : '');
export const goalDropState = (e: Extract<Event, { type: 'goal.dropped' }>): 'awaiting' | 'failed' | 'dropped' | Unknown => e.state ?? 'dropped';
export const goalWasDropped = (e: Event): e is Extract<Event, { type: 'goal.dropped' }> => e.type === 'goal.dropped' && goalDropState(e) === 'dropped';
/** An event with its time and repo, ready for the store to allocate a seq and persist it together. */
export type PendingEvent = Event & { readonly at: number; readonly repo?: string };

/** A finished goal's count, said once for the desk and the front (phone live run, 2026-10-01): its tasks done and
 *  failed, and apart from them what its branch failed — a goal of one killed task read `0 done, 2 failed`, and the
 *  front went looking for "the other task". `failed` still counts both: it is what did not land. */
export const goalTally = (e: { readonly done: number; readonly failed: number; readonly notes: number }): string => {
  // A goal judged before its count was corrected also counted completion's own notes, which `failed` never held: past
  // `failed`, a note was never its branch's.
  const onBranch = Math.min(e.notes, e.failed);
  const branch = onBranch === 0 ? '' : ` · ${String(onBranch)} ${onBranch === 1 ? 'problem' : 'problems'} on its branch`;
  return `${String(e.done)} done · ${String(e.failed - onBranch)} failed${branch}`;
};

/** **How a goal's run ended**: its report's own `state`, never guessed from its count — a goal can be not met with
 *  nothing failed (completion's parts check, every part let go). An event written before it carried one, by its count. */
// A state this build does not know is never read as met.
export const goalOutcome = (e: { readonly state?: string | undefined; readonly failed: number }): 'done' | 'failed' =>
  (e.state ?? (e.failed === 0 ? 'done' : 'failed')) === 'done' ? 'done' : 'failed';

type Listener = (event: Stamped) => void;
/** How finely a live event's seq divides the step after its handle's last one: a power of two, so every one is exact
 *  in a double while seqs stay under 2^37. One more live event than fits takes a seq from the counter. */
export const LIVE_STEPS = 65_536;
/** An unkept delivery sits half a live step off the whole ones past the newest seq told: never a live event's seq,
 *  and below the next counted one. */
const HALF_STEP = 0.5;

export type EventBus = {
  /** Publish an event already committed by the store, retaining its sequence and repository. */
  readonly inject: (stamped: Stamped) => void;
  /** Null when the backing store is closed: nothing was stamped or delivered.
   *  `onPersistError: 'deliver'` delivers a live diagnostic even when allocation/persistence throws. Its fractional
   *  seq sorts after every seq this bus has told, so a client's tail cut (`attach.ts fetchAttachment`) keeps it; it is
   *  local to this bus: never written to the transcript, passed to `said`, or a reconnect mark. */
  emit(event: Event, o?: { readonly onPersistError?: 'deliver' }): Stamped | null;
  /** On a repo's bus: that repo's events only. On the daemon's own bus: everything, whoever emitted it. */
  subscribe(listener: Listener): () => void;
  /** The same bus, stamping everything it emits with this repo: one daemon, several repos, one stream (A8). */
  forRepo(repo: string): EventBus;
};

/** The daemon's own bus: an event stamped elsewhere is `inject`ed — told to this bus's readers as it was stamped, seq
 *  and repo kept, and not said again. */
export type RootBus = EventBus & { readonly inject: (stamped: Stamped) => void };

/** `seq` continues from the last persisted event, so the ledger never collides after a restart — or, where several
 *  handles stamp events for one store, comes from the store's one counter. `said` hears each event
 *  this bus stamped itself, never one it was injected. */
export const createBus = (lastSeq: number | ((event: PendingEvent) => number | null) = 0, said?: (stamped: Stamped) => void, o?: { readonly told?: number }): RootBus => {
  // Subscribing is scoped exactly as emitting is. It was not: one shared listener set meant every repo's review
  // loop, goal runner and quota watcher saw every other repo's events, and only a store filter that fails open
  // stopped them acting on it — which is how one finished task filed two review tasks (§13, complaint 11).
  // `everything` is the daemon's own readers (the transcript, the socket stream), which must span
  // repos on purpose; `perRepo` is one set per attachment.
  const everything = new Set<Listener>();
  const perRepo = new Map<string, Set<Listener>>();
  let counted = typeof lastSeq === 'number' ? lastSeq : 0;
  // Emergency diagnostics cannot depend on a writable counter. They are numbered as the store numbers a live event: a
  // fraction past the newest whole seq told, so each sorts after what a client's tail holds and before the next. A
  // negative seq sorted before the tail and was cut from a client attaching while it arrived (R20 review). A bus that
  // numbers through a store starts from that store's newest kept seq (`o.told`): one that cannot write from boot never
  // tells a whole seq, and its first alert sorted below the tail it should follow.
  let told = Math.max(counted, o?.told ?? 0);
  let unkept = 0;
  const nextSeq = typeof lastSeq === 'number' ? (): number => (counted += 1) : lastSeq;
  const scopeOf = (repo: string): Set<Listener> => {
    const existing = perRepo.get(repo);
    if (existing !== undefined) return existing;
    const made = new Set<Listener>();
    perRepo.set(repo, made);
    return made;
  };
  // A listener that throws must not take the others, or the harness, down with it.
  const deliver = (to: ReadonlySet<Listener>, stamped: Stamped): void => {
    for (const l of to) {
      attempt(() => {
        l(stamped);
      });
    }
  };
  /** The repo is stamped before anyone is told, or the ledger and every client would see an event with no repo
   *  and no way to tell whose it was (R27: two clients saw each other's stream). */
  const tell = (stamped: Stamped): void => {
    // Marked while its listeners run, so a loop they hold names the event (`core/drift.ts begin`, S157).
    const end = begin(`event ${stamped.type}`);
    if (Number.isInteger(stamped.seq) && stamped.seq > told) {
      told = stamped.seq;
      unkept = 0;
    }
    deliver(everything, stamped);
    deliver(scopeOf(stamped.repo ?? ''), stamped);
    end();
  };
  const emitWith = (event: Event, repo: string, o?: Parameters<EventBus['emit']>[1]): Stamped | null => {
    const pending: PendingEvent = repo === '' ? { ...event, at: Date.now() } : { ...event, at: Date.now(), repo };
    const allocated = attempt(() => nextSeq(pending));
    if (!allocated.ok && o?.onPersistError !== 'deliver') throw allocated.error;
    const seq = allocated.ok ? allocated.value : told + ((unkept += 1) - HALF_STEP) / LIVE_STEPS;
    if (seq === null) return null;
    const stamped: Stamped = { ...pending, seq };
    tell(stamped);
    if (allocated.ok) said?.(stamped);
    return stamped;
  };
  const subscribeTo =
    (set: Set<Listener>) =>
    (listener: Listener): (() => void) => {
      set.add(listener);
      return () => set.delete(listener);
    };
  const busFor = (repo: string): EventBus => ({
    inject: tell,
    emit: (event, o) => emitWith(event, repo, o),
    subscribe: subscribeTo(scopeOf(repo)),
    forRepo: (other) => busFor(other),
  });
  return { emit: (event, o) => emitWith(event, '', o), subscribe: subscribeTo(everything), forRepo: busFor, inject: tell };
};

/** A bare event, stamped and parsed by this schema — the shape the bus really carries. Used by the fixtures that
 *  drive the client and the reducers: parsing rather than casting is what stops a fixture drifting into a shape
 *  the daemon never emits, and it caught five wrong ones the first time E66 was written (R7: one helper, not
 *  one per test file). */
export const asStamped = (event: Record<string, unknown>, o: { readonly seq: number; readonly at?: number; readonly repo?: string }): Stamped =>
  stampedSchema.parse({ ...event, seq: o.seq, at: o.at ?? o.seq, repo: o.repo ?? 'demo' });
