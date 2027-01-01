import type { WorkerUsageLookup } from '../core/worker-usage.js';
// One headless session of the vendor's CLI, as worker events (P1). The CLI runs with no terminal of its own:
// its messages arrive as a structured stream, every tool call reaches Briefy's permission channel before it
// runs, and a question the model raises is a card rather than a prompt drawn on a screen nobody is at.
//
// **This is what leaves one composer on the screen.** A worker on a real terminal draws the vendor's own `›`
// box and its own status line into the pane, and no amount of cropping makes those go away — they are the
// picture. Headless there is no picture at all, so the pane is Briefy's rendering by construction, and the
// vendor's terminal is opened only when the developer asks for it (`claude-attach.ts`).
import type { CanUseTool, HookCallback, PermissionResult, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import { WORKER } from '../core/budgets.js';
import type { ModelTotals, Usage } from '../providers/types.js';
import { billingOf, consumedIds, cutShort, paid, priced, replayUsage, usageEvent } from './claude-usage.js';
import { planLimitOf, planWindowsOf } from '../providers/plan-limits.js';
import { tryCatch } from '../core/result.js'; import { pushedWhenReady } from './mention-wall.js';
import { contextOf } from '../providers/claude-compacted.js';
import { textDelta, thoughtOf, type Thought } from '../providers/claude-session.js';
import { writingStep, type Writing } from '../providers/calling.js';
import { cliNaming } from '../providers/claude-calls.js';
import { lifecycleLine } from '../providers/claude-steered.js';
import { fetchRefusal } from './fetch-site.js';
import { ruledWhereMade } from './final-call.js';
import { denialOf, rateLimited, wordsOf, type AskSaid, type SpawnOptions, type SteeredLine, type WorkerEvent } from './adapter.js';
import { callAsked } from './jail-calls.js';
import { describePermission, heldBy, inBackground } from './describe.js';
import { fields } from '../core/json.js';
import { answerOf, filterOutput } from './filter.js';
import { isObject } from '../core/schema.js';
import { pngSizeOf } from '../ui/paint/png.js';
import { NO_REPORT_ERROR, parseWorkerOutput, type ReportContext } from './report.js';
import { plainly } from './plainly.js';
import { deniedCall, gaveBack, rejectedIn, unanswered, type Denied } from './claude-denied.js';
import { claudeSpeaker, unreadKind, type Kind } from '../providers/claude-plain.js';
import { SESSION_ENDED, withCause } from '../core/fault.js';
import { claudeCause, claudeHeard, type ClaudeHeard } from '../providers/cause.js';
import type { ClaudeQuery } from '../providers/claude-protocol.js';
import { guardRefusal } from './tool-calls.js';
/** The vendor's own question tool: it exists to hand the screen to a developer, and there is no screen. The
 *  questions and their options come out of its input and go on a card of Briefy's, which is answered from
 *  memory, by the developer, or parked — and the answer is what the model reads back (P1 accept 2). */
export const ASK_TOOL = 'AskUserQuestion';
const askInput = z.object({ questions: z.array(z.object({ question: z.string(), multiSelect: z.boolean().default(false), options: z.array(z.object({ label: z.string() })).default([]) })).min(1) });

/** What the session learns as its messages go past: the running cost the vendor reports cumulatively, the id of
 *  the session itself — the one thing `--resume` needs to open a real terminal on this conversation — and the
 *  context of the last request the worker itself made, which is what a turn's `usage` says its context is. */
export type Marks = Denied & {
  /** What the CLI has said that a failure is read with (`providers/cause.ts`). */
  heard?: ClaudeHeard;
  readonly usageSeen?: WorkerUsageLookup | undefined;
  costSoFar: number;
  sessionId: string;
  context: number | null;
  /** Model of the newest request belonging to this worker, excluding subagents. */
  model?: string;
  /** Whether the session runs on an API key, as each turn's init says (`apiKeySource`); unknown until the first. */
  key?: boolean;
  /** Whether the plan is drawing its extra usage, as the last rate-limit event said; those only come on a change. */
  credits?: boolean;
  /** `SpawnOptions.ended`, told of each sub-agent's end. */
  readonly ended?: ((id: string) => void) | undefined;
  /** The calls started in the background whose end has not come yet (design #286 slice 10): their result came at
   *  launch, and their `task_notification` is the result that says they are over. Made at the first one. */
  background?: Set<string>;
  /** Each task the CLI started, by its call's tool-use id (S136): a later move to the background names the task alone. */
  tasks?: Map<string, string>;
  /** The lines steered into the send that is running (`steerOn`) that no result has answered yet, each with what is
   *  told of its end; absent between sends. */
  steered?: Steered;
  /** **This turn so far at list price** (step 4, 2026-10-13): each request priced off its own usage as it comes, once
   *  per message id, a sub-agent's too — priced on a billed session only, its tokens counted on every one. The vendor's figure comes with the turn's result,
   *  so a key worker read `$0.00` for its whole turn, and a turn cut short never had one. */
  turn?: { usd: number; usage: Usage; readonly seen: Set<string>; models?: Record<string, Usage> };
  /** Both headless routes start at {}; absent supports readers without cumulative model totals. */
  modelTotals?: ModelTotals;
  /** Replay the original usage event without changing the active turn or cumulative baselines. */
  resultUsage?: Map<string, Extract<WorkerEvent, { type: 'usage' }>>;
  /** A cancelled turn's late result must not book its already reported requests again. */
  cutTurns?: Map<string, { readonly usage: Usage; readonly usd: number; readonly seen: ReadonlySet<string> }>;
  /** **A resumed session's running total is not its own** (S161): the first result carries the turns its transcript
   *  saved — `sdk.d.ts` `SDKResultSuccess.total_cost_usd`, "the first result already carries the earlier turns" — and
   *  the session that ran those billed them. A parked worker reopened on its key booked $1.7312 where $0.2312 was due.
   *  Until that result sets `costSoFar`, the turn's share of the total is unknown, so it bills its own requests. */
  resumed?: boolean;
  /** The worker's own thinking block open now, where one is (`thinking`). */
  thought?: Thought | null;
  /** The call the worker's own model is writing now, where one is (`calling`). */
  writing?: Writing | null;
  /** The CLI's version, as its init says it. */
  version?: string;
};

/** **The worker thinking**: its thinking block opening and closing, read as the chat reads its own (`claude-session.ts
 *  thoughtOf`), and the CLI's running estimate between — the pane counts it up as the chat's row does. Never what
 *  about: this path's thinking display is `omitted`. Null when this message says nothing of a thought. */
const thinking = (m: SDKMessage, s: Marks): readonly WorkerEvent[] | null => {
  const was = s.thought ?? null;
  const thinks = thoughtOf(m, was);
  if (thinks === null) return null;
  s.thought = thinks.thought;
  const ended = thinks.thought === null;
  const tokens = thinks.thought?.tokens ?? was?.tokens ?? 0;
  if (was === null || ended) return [{ type: 'thinking', subject: '', ended, tokens }];
  return tokens === was.tokens ? [] : [{ type: 'thinking', subject: '', ended: false, tokens }];
};

/** **The call the worker's model is writing**, or the pane would read `quiet` while a long file's input streams (754
 *  pieces over 25 s for 150 lines): the chat's own reading of a call being written (`calling.ts writingStep`), named as
 *  the pane names the call that follows (`cliNaming`). A sub-agent's calls are its own. */
const writtenNow = (m: SDKMessage, s: Marks): readonly WorkerEvent[] => {
  if (m.type !== 'stream_event' || m.parent_tool_use_id !== null) return [];
  const step = writingStep(m.event, s.writing ?? null, { naming: cliNaming, cwd: '', now: Date.now() });
  s.writing = step.writing;
  return step.out === null ? [] : [{ type: 'calling', id: step.out.id, name: step.out.name, input: step.out.input, lines: step.out.lines }];
};

/** The session, and the two ends of it: the query to read and the inbox to write. */
export type Session = Marks & { readonly q: Pick<Query, 'next'> & Pick<ClaudeQuery, 'steer'>; readonly inbox: { push: (m: SDKUserMessage) => void; close: () => void }; /** What a send's words wait for before they are pushed (`mention-wall.ts readyInOrder`). */ readonly ready?: ((words: string) => Promise<void> | null) | undefined };

/** The CLI's word on the plan's window, as a quota event (`providers/plan-limits.ts`, one reading for a worker and the chat). */
const quotaEvent = (m: Extract<SDKMessage, { type: 'rate_limit_event' }>): WorkerEvent => ({ type: 'quota', ...planLimitOf(m), ...planWindowsOf(m.rate_limit_info) });

const fromAssistant = (m: Extract<SDKMessage, { type: 'assistant' }>, s: Marks): WorkerEvent[] => {
  if (!priced(m, s)) return [];
  const own = m.parent_tool_use_id === null;
  if (own) s.model = m.message.model;
  if (own) s.context = contextOf(m.message.usage);
  const estimate = s.turn === undefined || !paid(s) ? {} : { estimateUsd: s.turn.usd };
  const context: WorkerEvent[] = own ? [{ type: 'context', contextTokens: contextOf(m.message.usage), model: m.message.model, ...estimate }] : [];
  const calls = m.message.content.flatMap((block) => (block.type === 'tool_use' ? [block] : []));
  for (const block of calls) if (inBackground(block.input)) (s.background ??= new Set()).add(block.id);
  const plain = m.message.content.flatMap((block) => (SAID_BLOCKS.has(block.type) ? [] : [plainly(claudeSpeaker(s), `assistant/${block.type}`, block)]));
  return [...context, ...calls.map((block) => ({ type: 'tool' as const, id: block.id, name: block.name, input: block.input, parent: m.parent_tool_use_id })), ...plain];
};

/** What each tool call gave back, one line each: the results the CLI feeds back to the model, read as they go
 *  past. Nothing is scraped from a screen — these are the same blocks the model itself reads. */
const fromUser = (m: Extract<SDKMessage, { type: 'user' }>, s: Marks): WorkerEvent[] => {
  const content = m.message.content;
  if (typeof content === 'string') return [];
  // The message's structured twin is one answer's (`tool_use_result`): only where the message carries one answer.
  const start = content.filter((block) => block.type === 'tool_result').length === 1 ? startOf(m.tool_use_result) : {};
  const rejected = rejectedIn(m);
  return content.flatMap((block): WorkerEvent[] => {
    if (block.type === 'tool_result') return [{ type: 'result' as const, id: block.tool_use_id, ...gaveBack(block, rejected, s), ...launchOf(block.tool_use_id, s), ...start }, ...picturesOf(block.tool_use_id, block.content, s)];
    return SAID_BLOCKS.has(block.type) ? [] : [plainly(claudeSpeaker(s), `user/${block.type}`, block)];
  });
};

/** **Where an edit's change starts in the file** (the design, 2026-10-22: a hunk's lines numbered, as the reference
 *  CLIs draw it): the CLI's own patch for the edit (`structuredPatch`, read in 2.1.308's stream), one hunk, its first
 *  line that is not context — before and after. Nothing for any other answer, or a change in several places. */
const startOf = (v: unknown): { readonly start?: { readonly old: number; readonly new: number } } => {
  const hunks: readonly unknown[] = isObject(v) && Array.isArray(v['structuredPatch']) ? v['structuredPatch'] : [];
  const [hunk] = hunks;
  if (hunks.length !== 1 || !isObject(hunk) || typeof hunk['oldStart'] !== 'number' || typeof hunk['newStart'] !== 'number' || !Array.isArray(hunk['lines'])) return {};
  const above = hunk['lines'].findIndex((line) => typeof line === 'string' && !line.startsWith(' '));
  return above < 0 ? {} : { start: { old: hunk['oldStart'] + above, new: hunk['newStart'] + above } };
};

/** A call in the background answers first at its launch, and says so: the row wears `⇣` whatever its input said (S136). */
const launchOf = (id: string, s: Marks): { readonly background?: true } => (s.background?.has(id) === true ? { background: true } : {});

/** **The call the CLI sent to the background by itself** (S136): a Bash past its timeout or on Ctrl+B has no flag in its
 *  input. The stream says it by the call's own id — `task_started` with `is_backgrounded: true` and its `tool_use_id`
 *  (Claude Code 2.1.300, 2026-10-16) — or, for a move after the start, `task_updated` `patch.is_backgrounded`, which
 *  names the task alone (`sdk.d.ts`), so each started task keeps its call's id until its notification. */
const movedOf = (m: SDKMessage, s: Marks): string | undefined => {
  if (m.type !== 'system') return undefined;
  if (m.subtype === 'task_started') return m.is_backgrounded === true ? m.tool_use_id : undefined;
  return m.subtype === 'task_updated' && m.patch.is_backgrounded === true ? s.tasks?.get(m.task_id) : undefined;
};

/** Each started task's call, kept from its start to its notification. */
const taskCalls = (m: SDKMessage, s: Marks): void => {
  if (m.type !== 'system') return;
  if (m.subtype === 'task_notification') s.tasks?.delete(m.task_id);
  if (m.subtype === 'task_started' && m.tool_use_id !== undefined) (s.tasks ??= new Map()).set(m.task_id, m.tool_use_id);
};

/** That call joins the ones whose notification is their end (`endOf`). */
const backgrounded = (m: SDKMessage, s: Marks): void => {
  taskCalls(m, s);
  const id = movedOf(m, s);
  if (id !== undefined) (s.background ??= new Set()).add(id);
};

/** The pictures a call gave back (T18 row 9): a PNG the worker read, as the model itself sees it — base64 in the
 *  result's content — with its size read off its header. Any other picture is said plainly. */
const picturesOf = (id: string, content: unknown, s: Marks): WorkerEvent[] => {
  if (!Array.isArray(content)) return [];
  return content.flatMap((b): WorkerEvent[] => {
    if (!isObject(b) || b['type'] !== 'image') return [];
    const source = isObject(b['source']) ? b['source'] : {};
    const data = typeof source['data'] === 'string' ? source['data'] : null;
    const size = data !== null && source['media_type'] === 'image/png' ? pngSizeOf(Buffer.from(data, 'base64')) : null;
    if (data === null || size === null) return [plainly(claudeSpeaker(s), `image/${mediaOf(source)}`, `a picture Briefy cannot draw yet (${mediaOf(source)})`)];
    return [{ type: 'image', id, png: data, width: size.width, height: size.height }];
  });
};
const mediaOf = (source: Readonly<Record<string, unknown>>): string => {
  const media = source['media_type'] ?? source['type'];
  return typeof media === 'string' ? media : 'unknown';
};

const apiTime = (m: Extract<SDKMessage, { type: 'result' }>): WorkerEvent[] =>
  Number.isFinite(m.duration_api_ms) && m.duration_api_ms > 0
    ? [{ type: 'modelTime', source: 'api', sampleId: m.uuid, ms: m.duration_api_ms }] : [];

const NOTHING_HEARD: ClaudeHeard = {};
const fromResult = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks, report?: ReportContext): WorkerEvent[] => {
  const accounting = [...unanswered(s).flatMap((denial) => unreadKind(denial, READ, s)), usageEvent(m, s), ...apiTime(m)];
  const failed = (said: string, status: number | null | undefined): WorkerEvent => ({ type: 'error', message: filterOutput(said, WORKER.relayedTextChars), ...withCause(claudeCause(s.heard ?? {}, status ?? null)) });
  if (m.subtype !== 'success') return [...accounting, failed(`${m.subtype}: ${m.errors.join('; ')}`, null)];
  if (m.is_error) return [...accounting, ...rateLimited(m.api_error_status), failed(m.result, m.api_error_status)];
  const raw = m.structured_output ?? m.result;
  const structured = parseWorkerOutput(raw);
  // Preserve a structured mismatch for reportingEvents to diagnose against the current turn.
  const output = parseWorkerOutput(raw, report) ?? structured;
  // Only a normalized final message needs its file evidence read from commits at the shared reporting boundary.
  const final = report !== undefined && (m.structured_output === undefined || m.structured_output === null) && structured === null;
  return [...accounting, output ? { type: 'output', output, ...(final ? { source: 'final-message' as const } : {}) } : NO_REPORT_ERROR];
};

/** A sub-agent's own end, by its call's id: for one sent to the background the call's result came at launch and
 *  this came at its end, so it is the only word that the sub-agent is over. A call started in the background — a
 *  sub-agent or a `Bash` with `run_in_background`, or one the CLI moved there (`movedOf`) — gets it as its second
 *  result, its summary the line under it, and only `completed` as a pass: `failed` and `stopped` end it red. For a
 *  `Bash` that is the host's own stream (Claude Code 2.1.300, recorded): `task_started` with the call's `tool_use_id`
 *  and `is_backgrounded: true`, the launch result "Command running in background with ID:
 *  …", the turn's result, then `task_notification` with the same `tool_use_id`. The SDK types that id optional:
 *  a notification without one ends nothing, and the call runs on. A foreground call's notification
 *  (`claude-session.ts WORK`) is no result: its own came already. */
const endOf = (m: SDKMessage, s: Marks): readonly WorkerEvent[] => {
  if (m.type !== 'system' || m.subtype !== 'task_notification' || m.tool_use_id === undefined) return [];
  s.ended?.(m.tool_use_id);
  return s.background?.delete(m.tool_use_id) === true ? [{ type: 'result', id: m.tool_use_id, ...answerOf(m.summary, { ok: m.status === 'completed' }) }] : [];
};

/** The session's own id, off whatever says it first: `--resume` needs it to open a terminal on this session. */
const named = (m: SDKMessage, s: Marks): void => {
  if (s.sessionId === '' && 'session_id' in m && m.session_id !== '') s.sessionId = m.session_id;
};

const hears = (m: SDKMessage, s: Marks): void => {
  const heard = claudeHeard(m, s.heard ?? NOTHING_HEARD);
  if (heard !== NOTHING_HEARD) s.heard = heard;
};

export const fromMessage = (m: SDKMessage, s: Marks, report?: ReportContext): readonly WorkerEvent[] => {
  named(m, s);
  hears(m, s);
  const text = textDelta(m);
  // Deltas are fragments of one message: filtering them one by one would trim the newline that joins them.
  // What arrives whole — an error dump — goes through the same filter a raw tool result does (pain 16).
  if (text !== null) return [{ type: 'text', text }];
  billingOf(m, s);
  if (m.type === 'rate_limit_event') return [quotaEvent(m)];
  backgrounded(m, s);
  const writes = writtenNow(m, s);
  if (writes.length > 0) return writes;
  // A thought and a background call's end are said by different messages: at most one of them says anything.
  const said = thinking(m, s) ?? endOf(m, s);
  if (said.length > 0) return said;
  if (m.type === 'assistant') return fromAssistant(m, s);
  if (m.type === 'user') return fromUser(m, s);
  if (m.type === 'result') return fromResult(m, s, report);
  return leftOver(m, s);
};

/** A message none of the above read: nothing where its kind is one Briefy reads for its marks, else said plainly. */
const leftOver = (m: SDKMessage, s: Marks): WorkerEvent[] => deniedCall(m, s) ? [] : unreadKind(m, READ, s).map((said) => (bookkeeping(m, said.kind) ? { ...said, known: true } : said));

/** The CLI's own bookkeeping, by its kinds and a status's fields: a line's progress, a sub-agent's, the list of them, its
 *  list of slash commands, a tool's heartbeat, its note that the checkout's git state moved, a model request going out,
 *  the mode it is in. Yielded all the same: the silence clocks hear it. */
const BOOKKEEPING: ReadonlySet<string> = new Set(['command_lifecycle', 'tool_progress', 'system/task_progress', 'system/background_tasks_changed', 'system/commands_changed', 'system/vcs_state_changed']);
const bookkeeping = (m: SDKMessage, kind: string): boolean =>
  BOOKKEEPING.has(kind) || (m.type === 'system' && m.subtype === 'status' && (m.status === 'requesting' || (m.status === null && m.permissionMode !== undefined && m.compact_result === undefined)));

/** The messages a worker reads by their kind, all but these said plainly; and the content blocks it shows. */
const READ: ReadonlySet<string> = new Set<Kind>(['stream_event', 'rate_limit_event', 'system/init', 'system/task_started', 'system/task_updated', 'system/task_notification', 'system/thinking_tokens']);
const SAID_BLOCKS: ReadonlySet<string> = new Set(['text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result', 'image']);

/** What a send uses of a session: the stream it reads, the inbox it writes, and the marks. */
type Sending = Marks & { readonly q: Pick<Session['q'], 'next' | 'steer'>; readonly inbox: Pick<Session['inbox'], 'push'>; readonly ready?: Session['ready']; reading?: ReturnType<Query['next']> };
/** The session's next message, or why it has none, read once `before` has settled where the send still waits for it: at
 *  once otherwise, as before any wall. A stop ends the read, and an aborted read stays the session's. */
const readAfter = (s: Sending, signal: AbortSignal | undefined, before: Promise<void> | null): ReturnType<typeof tryCatch<IteratorResult<SDKMessage, void>>> => { const read = (): ReturnType<typeof tryCatch<IteratorResult<SDKMessage, void>>> => tryCatch(() => (s.modelTotals === undefined ? withAbort(s.q.next(), signal) : readOn(s, signal))); return before === null ? read() : before.then(read); };

/** An aborted read remains owned by the session until its next send consumes the late frame. */
const readOn = async (s: Sending, signal?: AbortSignal): ReturnType<Query['next']> => {
  const reading = s.reading ?? s.q.next();
  s.reading = reading;
  const next = await withAbort(reading, signal);
  delete s.reading;
  return next;
};

/** **Whether a result answers this send.** The client starts a turn by itself when a background sub-agent ends after
 *  its own turn's result, and nothing pulls the stream between sends — so that turn waited in the buffer and the
 *  next send returned at its result: the leg read a line of prose as its report, and the leg after read the report
 *  meant for the one before (p15-park, find a). Measured live on SDK 0.3.246 (2026-09-14): a send's own result
 *  names the uuid it was sent with (`user_message_uuid`), and the client's own turn names none and says where it
 *  came from (`origin: task-notification`). A result that names neither is an older client's, and is this send's —
 *  a send that waited for a uuid such a client never echoes would wait for ever. */
const answers = (m: SDKMessage, uuid: string): boolean => m.type !== 'result' || consumedIds(m).includes(uuid) || (consumedIds(m).length === 0 && m.origin === undefined);

/** A turn nobody here sent still spent the task's money: its usage is kept, and nothing else of its result is. */
const notOurs = (m: SDKMessage, s: Marks): readonly WorkerEvent[] => m.type === 'result' ? [usageEvent(m, s)] : [];

type Held = { readonly line: SteeredLine; begun: boolean };
type Steered = Map<string, Held>;
/** **A line steered into the send that is running** (`claude-protocol.ts steer`): the send then ends only once a result
 *  has answered it too — a line that came as the turn was ending is the turn after, and its answer is the send's.
 *  Decided at once, never across an await, so the result it races cannot be read in between. Its end is told once: taken
 *  where a turn began it (`begin`), back where none did — a stop cancelled it (`settles`), or the send ended first (`sendOn`). */
export const steerOn = (s: Pick<Sending, 'q' | 'steered'>, text: string, line: SteeredLine): boolean => {
  const uuid = randomUUID();
  if (s.steered === undefined || s.q.steer?.(text, uuid) !== true) return false;
  s.steered.set(uuid, { line, begun: false });
  return true;
};

/** A lifecycle frame about a line steered into this send, or null for any other frame. */
const lifeOf = (m: SDKMessage, steered: Steered): { readonly id: string; readonly state: string } | null => {
  const life = lifecycleLine.safeParse(m);
  return life.success && steered.has(life.data.command_uuid) ? { id: life.data.command_uuid, state: life.data.state } : null;
};

/** A line a turn began is in the session's transcript from then on, whatever comes of that turn: taken, never back. */
const begin = (held: Held | undefined): void => {
  if (held === undefined || held.begun) return;
  held.begun = true;
  held.line.taken();
};
/** A line a stop cancelled is waited on no more, and is the runner's again where no turn began it. */
const cancel = (steered: Steered, id: string): void => {
  const held = steered.get(id);
  steered.delete(id);
  if (held !== undefined && !held.begun) held.line.back();
};

/** A result that answers the send's own line, or one steered into it. */
const answersAny = (m: SDKMessage, uuid: string, steered: Steered): m is Extract<SDKMessage, { type: 'result' }> =>
  m.type === 'result' && (answers(m, uuid) || consumedIds(m).some((id) => steered.has(id)));

/** What `m` settles of this send: `last` where it leaves nothing more to wait for — its own line answered, and every
 *  line steered answered or cancelled — `short` where it settles one short of that. */
const settles = (m: SDKMessage, uuid: string, steered: Steered, asked: { answered: boolean }): 'last' | 'short' | null => {
  const life = lifeOf(m, steered);
  if (life?.state === 'started') { begin(steered.get(life.id)); return null; }
  if (life?.state === 'cancelled') cancel(steered, life.id);
  else if (!answersAny(m, uuid, steered)) return null;
  else { asked.answered ||= answers(m, uuid); for (const id of consumedIds(m)) { begin(steered.get(id)); steered.delete(id); } }
  return asked.answered && steered.size === 0 ? 'last' : 'short';
};

/** One turn: the brief in, the stream out, ending at the result that answers it — the one the task is judged on — and
 *  at the one that answers the last line steered into it, where one was (`steerOn`). */
export async function* sendOn(s: Sending, input: string, signal?: AbortSignal, report?: ReportContext): AsyncGenerator<WorkerEvent> {
  const steered: Steered = new Map();
  s.steered = steered;
  try { yield* sendOnce(s, input, steered, { signal, report }); } finally {
    if (s.steered === steered) delete s.steered;
    // A line no turn began before the send ended — its session closed, or its read was stopped — is the runner's again.
    for (const held of steered.values()) if (!held.begun) held.line.back();
  }
}

/** The send's spend, said as it comes: its report and errors are the last answering result's (`sendOnce`). */
const spendOf = (ev: WorkerEvent): boolean => ev.type === 'usage' || ev.type === 'modelTime';

async function* sendOnce(s: Sending, input: string, steered: Steered, o: { readonly signal?: AbortSignal | undefined; readonly report?: ReportContext | undefined }): AsyncGenerator<WorkerEvent> {
  const uuid = randomUUID(), asked = { answered: false };
  // Pushed once its words' places have answered, never after a stop in that wait (`mention-wall.ts pushedWhenReady`).
  let said: readonly WorkerEvent[] = [], waiting = pushedWhenReady(s.ready, input, () => { s.inbox.push({ type: 'user', message: { role: 'user', content: input }, parent_tool_use_id: null, session_id: s.sessionId, uuid }); }, o.signal);
  for (;;) {
    const next = await readAfter(s, o.signal, waiting); waiting = null;
    if (!next.ok || next.value.done) {
      yield* cutShort(s, uuid);
      // Its own line answered, the send ends at that report; a steered line no turn finished goes back (`sendOn`).
      if (asked.answered) { yield* said; return; }
      yield next.ok ? { type: 'error', message: 'worker session ended', fault: SESSION_ENDED } : { type: 'error', message: next.error.message };
      return;
    }
    const m = next.value.value;
    const replay = replayUsage(m, s);
    if (replay !== undefined) { yield replay; continue; }
    const settled = settles(m, uuid, steered, asked);
    if (m.type !== 'result') yield* fromMessage(m, s, o.report);
    else if (settled === null) yield* notOurs(m, s);
    else {
      // A result short of the last is the send's spend at once; its report is said only where no later result answers.
      const evs = fromMessage(m, s, o.report);
      yield* evs.filter(spendOf);
      said = evs.filter((ev) => !spendOf(ev));
    }
    if (settled === 'last') { yield* said; return; }
  }
}

/** The questions on one `AskUserQuestion` call, each with the labels it offered; empty when the input is not
 *  shaped like one — a tool the vendor renamed under us must not become a silent allow (R23). */
export const questionsIn = (input: unknown): readonly { readonly question: string; readonly options: readonly string[]; readonly several?: true }[] => {
  const parsed = askInput.safeParse(input);
  return parsed.success ? parsed.data.questions.map((q) => ({ question: q.question, options: q.options.map((o) => o.label), ...(q.multiSelect ? { several: true } : {}) })) : [];
};

/** Each question's answer; none where the call cannot be read. `signal`: the call's cancel, where the vendor hands one over
 *  (`onAsk`). */
const answered = (o: Pick<SpawnOptions, 'onAsk'>, input: unknown, signal?: AbortSignal): Promise<readonly { readonly question: string; readonly said: AskSaid }[]> =>
  Promise.all(questionsIn(input).map(async (q) => ({ question: q.question, said: await o.onAsk(q.question, q.options, signal, q.several === true ? { several: true } : undefined) })));

const NOBODY = 'nobody is at this terminal to answer: put the question in your report’s needs_answer, take the safer option and carry on';

const asReason = (answers: Awaited<ReturnType<typeof answered>>): string =>
  answers.length === 0 ? NOBODY : `do not ask again — carry on with what came back:\n${answers.map((a) => `- Q: ${a.question}\n  A: ${wordsOf(a.said)}`).join('\n')}`;

/** **What a question is answered with in a worker's own terminal**: the tool would draw its dialog there, so the answer
 *  arrives as the reason its `PreToolUse` hook refused the call. */
export const answersFor = async (o: Pick<SpawnOptions, 'onAsk'>, input: unknown): Promise<string> => asReason(await answered(o, input));

/** A worker with no terminal has its answers in the tool's own `answers`. The CLI heads those "The user answered", so a call
 *  with a question still open is answered as a terminal's is. */
const answerQuestions = async (o: Pick<SpawnOptions, 'onAsk'>, input: Record<string, unknown>, signal: AbortSignal): Promise<PermissionResult> => {
  const answers = await answered(o, input, signal);
  const given = answers.flatMap(({ question, said }) => (typeof said === 'string' ? [] : [[question, said.answer] as const]));
  return given.length === 0 || given.length < answers.length ? { behavior: 'deny', message: asReason(answers) } : { behavior: 'allow', updatedInput: { ...input, answers: Object.fromEntries(given) } };
};

/** What the gate knows about this vendor beside the call itself: the tools that only report, and the worker's own
 *  private home — which is not "outside the worktree" (2026-09-04, #49). */
export type Walls = { readonly reporting: ReadonlySet<string>; readonly own: string };

/** Every tool call, in the one order every worker gets: never-rules first (the hook), then reporting tools, then
 *  the question channel, then the card. Nothing here draws on a screen, so nothing can wait on one.
 *
 *  The card is handed the call's own signal: the client aborts it when the CLI cancels the call — read in SDK 0.3.282,
 *  `control_cancel_request` reaches `handleControlCancelRequest` — so a card the worker no longer waits on comes down
 *  rather than being answered into nothing (2026-10-01). A question's card the same: the question tool reaches this
 *  callback with a signal of its own (row 41). */
export const permissionGate = (o: SpawnOptions, walls: Walls): CanUseTool => async (toolName, input, { signal }) => {
  if (toolName === ASK_TOOL) return answerQuestions(o, input, signal);
  // Reporting is the contract, not an effect: it changes nothing a card could protect — but a rule binds first.
  if (walls.reporting.has(toolName)) return { behavior: 'allow', updatedInput: input };
  const decision = await o.onPermission(describePermission(toolName, fields(input), o.cwd, { ...o.jail, own: walls.own, ...heldBy(o) }), signal);
  const refusal = denialOf(decision);
  if (refusal !== null) return { behavior: 'deny', message: refusal };
  if (typeof decision === 'object' && 'edit' in decision && typeof decision.edit === 'object' && decision.edit !== null) return { behavior: 'allow', updatedInput: fields(decision.edit) };
  return { behavior: 'allow', updatedInput: input };
};

type Refusing = { readonly forbid: (tool: string, input: unknown, id?: string) => string | null | Promise<string | null> } & Partial<Pick<SpawnOptions, 'jail' | 'cwd' | 'allowHost' | 'workerId'>>;
/** Why a call may not run, or null: the jail's own lines, then never rules and the fan-out budget. Asked twice of one call
 *  (`final-call.ts`), it answers as it did: a sub-agent is counted by its call's id, a site's answer holds for the worker. */
export const refusalOf = (o: Refusing) => async (tool: string, input: unknown, id?: string): Promise<string | null> => {
  // A worker's; the chat runs in no jail, as you do (`claude-own.ts`).
  const walled = o.jail === undefined || o.cwd === undefined ? null : await callAsked({ rules: o.jail.rules, cwd: o.cwd }, tool, input);
  if (walled !== null) return walled;
  const reason = await o.forbid(tool, input, id);
  // The CLI's own fetch leaves outside the proxy: its host is asked here as the proxy would (`fetch-site.ts`).
  return reason === null ? fetchRefusal(o, tool, input) : guardRefusal(reason);
};

/** Said of a call whose rules could not be read. It runs nothing, and the same call may be made again. */
const UNREAD_RULES = guardRefusal('the rules could not be read for this call, so it did not run. Try it again.');
/** What `refusalOf` refuses binds before any permission: the hook denies with the reason. The hook reaches every call
 *  (`canUseTool` does not), so it is where a CLI whose file tools run outside the jail is held to the jail's lines (task
 *  row 106, `jail-calls.ts`). A call it could not read is refused. */
export const forbidHook = (o: Refusing): HookCallback => async (input) => {
  if (input.hook_event_name !== 'PreToolUse') return {};
  const read = await tryCatch(async () => ruledWhereMade(refusalOf, o, input));
  const reason = read.ok ? read.value : UNREAD_RULES;
  return reason === null ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
};
