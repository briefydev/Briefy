// Native notices normalized into the existing Codex worker relay: one report parser and one tool-result renderer.
// A call is drawn from its start, with the CLI's own reading of what it does (`command-actions.ts`).
import { z } from 'zod';
import type { ThreadEvent, ThreadItem } from '@openai/codex-sdk';
import type { Notice } from '../providers/codex-app.js';
import { HEARD_NOTHING, codexTurnUsage, heardOf, type Heard, type TurnOf } from '../providers/codex-heard.js';
import { actionsOf, fileChangesOf } from '../providers/command-actions.js';
import { withCause, withFault } from '../core/fault.js';
import { isObject } from '../core/schema.js';
import { headingOf } from '../core/sentences.js';
import { nativeQuotaNotice } from '../providers/native-limits.js';
import type { StreamEvent } from '../providers/types.js';
import type { WorkerEvent } from './adapter.js';
import { callOf, calling, workerEvents, type Call, type Relayed } from './codex-events.js';
import { CODEX_SPEAKER, plainly, typeIn } from './plainly.js';
import type { ReportContext } from './report.js';
import { nativeDiagnostics } from './native-diagnostics.js';

const status = z.enum(['inProgress', 'completed', 'failed', 'declined']);
const toolFields = { id: z.string(), tool: z.string(), arguments: z.unknown(), status };
const itemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agentMessage'), id: z.string(), text: z.string() }),
  z.object({ type: z.literal('commandExecution'), id: z.string(), command: z.string(), aggregatedOutput: z.string().nullish(), exitCode: z.number().nullish(), status }),
  z.object({ type: z.literal('fileChange'), id: z.string(), changes: z.array(z.object({ path: z.string(), kind: z.object({ type: z.enum(['add', 'delete', 'update']) }) })), status }),
  z.object({ ...toolFields, type: z.literal('mcpToolCall'), server: z.string(), result: z.object({ content: z.array(z.unknown()), structuredContent: z.unknown().optional() }).nullish(), error: z.object({ message: z.string() }).nullish() }),
  z.object({ ...toolFields, type: z.literal('dynamicToolCall'), namespace: z.literal('briefy'), success: z.boolean().nullish(), contentItems: z.array(z.object({ type: z.enum(['inputText', 'inputImage']), text: z.string().optional() })).nullish() }),
  z.object({ type: z.literal('webSearch'), id: z.string(), query: z.string() }),
]);
const finished = (s: string): 'completed' | 'failed' => s === 'completed' ? 'completed' : 'failed';

type NativeItem = z.infer<typeof itemSchema>;
const commandItem = (item: Extract<NativeItem, { type: 'commandExecution' }>): ThreadItem => ({ id: item.id, type: 'command_execution', command: item.command, aggregated_output: item.aggregatedOutput ?? '', ...(typeof item.exitCode === 'number' ? { exit_code: item.exitCode } : {}), status: finished(item.status) });
const mcpItem = (item: Extract<NativeItem, { type: 'mcpToolCall' }>): ThreadItem => ({ id: item.id, type: 'mcp_tool_call', server: item.server, tool: item.tool, arguments: item.arguments, status: finished(item.status), ...(item.error === null || item.error === undefined ? {} : { error: item.error }), ...(item.result === null || item.result === undefined ? {} : { result: { content: [{ type: 'text', text: JSON.stringify(item.result.content) }], structured_content: item.result.structuredContent } }) });
/** Keep an image in the model's reply. The activity log needs only its receipt. */
const browserItem = (item: Extract<NativeItem, { type: 'dynamicToolCall' }>): ThreadItem => ({
  id: item.id, type: 'mcp_tool_call', server: item.namespace, tool: item.tool, arguments: item.arguments,
  status: item.success === false ? 'failed' : finished(item.status),
  result: { content: (item.contentItems ?? []).map((part) => ({ type: 'text', text: part.type === 'inputImage' ? '[screenshot]' : part.text ?? '' })), structured_content: undefined },
});

const itemOf = (raw: unknown): ThreadItem | null => {
  const parsed = itemSchema.safeParse(raw);
  if (!parsed.success) return null;
  const item = parsed.data;
  switch (item.type) {
    case 'agentMessage': return { id: item.id, type: 'agent_message', text: item.text };
    case 'commandExecution': return commandItem(item);
    case 'fileChange': return { id: item.id, type: 'file_change', changes: item.changes.map((c) => ({ path: c.path, kind: c.kind.type })), status: finished(item.status) };
    case 'mcpToolCall': return mcpItem(item);
    case 'dynamicToolCall': return browserItem(item);
    case 'webSearch': return { id: item.id, type: 'web_search', query: item.query };
  }
};

type Raw = Readonly<Record<string, unknown>>;
/** The items drawn from their start: what the CLI announces before it runs them. */
const STARTED = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall']);

/** What a call was given, as the app-server's item says it — more than the SDK's carries: each part of a command as
 *  the CLI read it, under the CLI's own key so the pane reads it back with the same reader (`actionsOf`), and each file
 *  of a change with its lines. The command stays the first field, so every reader that names a call by its first
 *  string still reads the command (`describe.ts namedIn`). */
const inputOf = (raw: Raw, call: Call): unknown => {
  if (raw['type'] === 'commandExecution') return { command: call.input, commandActions: actionsOf(raw) };
  return raw['type'] === 'fileChange' ? { changes: fileChangesOf(raw) } : call.input;
};

/** What a call gave back. `declined` is the CLI's own status for a command or a change refused before it ran. */
const gaveOf = (raw: Raw, call: Call): Call['gave'] => (call.gave !== null && raw['status'] === 'declined' ? { ...call.gave, refused: true } : call.gave);

/** A call from its start (the owner, 2026-10-21: a call showed only once it had ended): the call as it begins, its
 *  answer under it as it ends — both at once for one whose start was never heard. `calling` puts the call first. */
const callStep = (notice: Notice, started: Set<string>): Relayed | null => {
  const raw = notice.params['item'];
  if (!isObject(raw) || typeof raw['type'] !== 'string' || !STARTED.has(raw['type'])) return null;
  const item = itemOf(raw);
  const call = item === null ? null : callOf(item);
  if (call === null) return null;
  const events = calling({ ...call, input: inputOf(raw, call), gave: notice.method === 'item/started' ? null : gaveOf(raw, call) });
  if (notice.method === 'item/started') started.add(call.id);
  else if (started.delete(call.id)) return { type: 'relayed', events: events.slice(1) };
  return { type: 'relayed', events };
};

/** What one item notice says: a call begun or ended, or a message or search completed. */
const itemEvent = (notice: Notice, started: Set<string>): ThreadEvent | Relayed | null => {
  if (notice.method !== 'item/started' && notice.method !== 'item/completed') return null;
  const relayed = callStep(notice, started);
  if (relayed !== null || notice.method === 'item/started') return relayed;
  const raw = notice.params['item'];
  const item = itemOf(raw);
  if (item !== null) return { type: 'item.completed', item };
  const type = typeIn(raw);
  return OWN_ITEMS.has(type) ? null : { type: 'relayed', events: [plainly(CODEX_SPEAKER, `item/${type}`, raw)] };
};
/** Items read by another step, or Briefy's own words sent back: any other item it cannot read is said plainly. */
const OWN_ITEMS: ReadonlySet<string> = new Set(['reasoning', 'userMessage']);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A preamble's words as they are written (the owner, 2026-10-21: they showed only once the message ended): each piece
 *  is the worker's text, which the runner says in sentences and shows live until it does (`legs.ts`). On its end only
 *  what no piece carried is said, and the whole is still what the run's end is read from (`finalTextOf`). The answer —
 *  the report — still arrives whole, on its item. `heard` is the turn before this notice. */
const wordsStep = (notice: Notice, heard: Heard): Relayed | null => {
  if (notice.method === 'item/agentMessage/delta') {
    const piece = textOf(notice.params['delta']);
    return heard.phases[textOf(notice.params['itemId'])] === 'commentary' && piece !== '' ? { type: 'relayed', events: [{ type: 'text', text: piece }] } : null;
  }
  const raw = notice.params['item'];
  return notice.method === 'item/completed' && isObject(raw) && raw['type'] === 'agentMessage' ? wordsEnd(raw, heard) : null;
};

/** A stretch of thought being heard: the summary part being written, what it says so far, what the stretch has been said
 *  to be about, and how much of its reasoning's own text has come (`reasoning/textDelta`, where a model sends it). */
type Thought = { readonly part: number; readonly text: string; readonly subject: string; readonly reasoned?: number };
const thinking = (e: { readonly subject: string; readonly ended: boolean; readonly tokens?: number }): Relayed => ({ type: 'relayed', events: [{ type: 'thinking', ...e }] });

/** The characters a token is reckoned at where only text is heard: the reference CLI's own count of streamed output. */
const CHARS_PER_TOKEN = 4;
/** A reasoning count is said again each time it grows by this many tokens: a handful of events for a long thought. */
const TOKENS_STEP = 100;

/** **A thought's own text as it comes** (the owner, 2026-10-23: "everything should look alive"), where the model sends its
 *  reasoning and not only a summary: counted, as the reference CLI counts streamed output (characters / 4), and said
 *  each time the count passes its next step — the pane counts it up as it does a Claude worker's estimate. */
const reasoned = (params: Raw, thoughts: Map<string, Thought>): Relayed | null => {
  const id = textOf(params['itemId']);
  const was = thoughts.get(id) ?? { part: 0, text: '', subject: '' };
  const chars = (was.reasoned ?? 0) + textOf(params['delta']).length;
  thoughts.set(id, { ...was, reasoned: chars });
  const tokens = Math.floor(chars / CHARS_PER_TOKEN);
  return Math.floor(tokens / TOKENS_STEP) === Math.floor(Math.floor((was.reasoned ?? 0) / CHARS_PER_TOKEN) / TOKENS_STEP) ? null : thinking({ subject: was.subject, ended: false, tokens });
};

/** **A worker thinking, said as it goes** (the owner, 2026-10-21: the pane showed nothing of it): a reasoning item's
 *  start opens a stretch, its summary as it is written names what it is about — said again only where that changes —
 *  and its end closes it on the last part's heading. Each summary part opens on its own heading (`headingOf`). An end
 *  whose stretch was never opened says nothing: it has no length to say. */
const thinkingStep = (notice: Notice, thoughts: Map<string, Thought>): Relayed | null => {
  if (notice.method === 'item/reasoning/summaryTextDelta') return thoughtGrown(notice.params, thoughts);
  if (notice.method === 'item/reasoning/textDelta') return reasoned(notice.params, thoughts);
  const raw = notice.params['item'];
  if (!isObject(raw) || raw['type'] !== 'reasoning') return null;
  const id = textOf(raw['id']);
  if (notice.method === 'item/started') {
    thoughts.set(id, { part: 0, text: '', subject: '' });
    return thinking({ subject: '', ended: false });
  }
  const held = thoughts.get(id);
  if (notice.method !== 'item/completed' || held === undefined) return null;
  thoughts.delete(id);
  const last = lastHeading(raw['summary']);
  return thinking({ subject: last === '' ? held.subject : last, ended: true });
};

/** What a finished summary's last part says it was about: '' where it says nothing. */
const lastHeading = (summary: unknown): string => {
  const parts = Array.isArray(summary) ? summary.map(textOf).filter((part) => part.trim() !== '') : [];
  return headingOf(parts.at(-1) ?? '', { ended: true });
};

/** A piece of a stretch's summary: said where it names a new subject — or opens a stretch whose start was not heard. */
const thoughtGrown = (params: Raw, thoughts: Map<string, Thought>): Relayed | null => {
  const id = textOf(params['itemId']);
  const had = thoughts.get(id);
  const was = had ?? { part: 0, text: '', subject: '' };
  const part = typeof params['summaryIndex'] === 'number' ? params['summaryIndex'] : was.part;
  const text = (was.part === part ? was.text : '') + textOf(params['delta']);
  const heading = headingOf(text, { ended: false });
  const subject = heading === '' ? was.subject : heading;
  thoughts.set(id, { part, text, subject });
  return had?.subject === subject ? null : thinking({ subject, ended: false });
};

/** The CLI's own step words for where a step stands (`TurnPlanStepStatus`, read off `codex app-server generate-ts`,
 *  0.163.0), as the to-do status the shared plan reader reads (`core/worker-plan.ts`). */
const PLAN_STATUS: Readonly<Record<string, string>> = { pending: 'pending', inProgress: 'in_progress', completed: 'completed' };

/** **Codex's plan, as the pane's plan row** (the design, 2026-10-22): its `turn/plan/updated` notice — the whole list, each
 *  step and where it stands — said as a call of the plan tool, `update_plan`, the CLI's own name for it, answered at once:
 *  the pane keeps it as the task's plan and draws no row for it. Null for any other notice. */
const planStep = (notice: Notice, plans: { n: number }): Relayed | null => {
  if (notice.method !== 'turn/plan/updated' || !Array.isArray(notice.params['plan'])) return null;
  const todos = notice.params['plan'].flatMap((s) => (isObject(s) && textOf(s['step']) !== '' ? [{ content: textOf(s['step']), status: PLAN_STATUS[textOf(s['status'])] ?? 'pending' }] : []));
  plans.n += 1;
  const id = `plan:${textOf(notice.params['turnId'])}:${String(plans.n)}`;
  return { type: 'relayed', events: [{ type: 'tool', id, name: 'update_plan', input: { todos }, parent: null }, { type: 'result', id, tail: '', ok: true, lines: [] }] };
};

/** A streamed preamble's end: the rest of it, if any; null for a message no piece of was streamed. */
const wordsEnd = (raw: Raw, heard: Heard): Relayed | null => {
  const id = textOf(raw['id']);
  const prior = heard.said[id];
  if (prior === undefined || heard.phases[id] !== 'commentary') return null;
  const full = textOf(raw['text']);
  const rest = full.startsWith(prior) ? full.slice(prior.length) : '';
  return { type: 'relayed', events: rest === '' ? [] : [{ type: 'text', text: rest }], final: full };
};

/** A running command's output so far, kept to its last few kilobytes, and when the pane was last told of it. */
type Output = { readonly text: string; readonly said: number };
/** The most of a command's output kept to read its last lines from. */
const OUTPUT_KEPT = 8192;
/** The lines a running command's tail carries: the reference CLI's five. */
const TAIL_LINES = 5;
/** A running command's tail is said at most this often: a fast build's thousand lines are a few events a second. */
const OUTPUT_EVERY_MS = 250;

/** **A command's output as it runs** (the owner, 2026-10-23; `item/commandExecution/outputDelta`, read off `codex app-server
 *  generate-json-schema`, 0.163.0): its last lines, under the call until its result says the whole — at most every
 *  `OUTPUT_EVERY_MS`, and the first piece at once. Its end lets the kept text go. */
const outputStep = (notice: Notice, outputs: Map<string, Output>, now: () => number): Relayed | null => {
  const raw = notice.params['item'];
  if (notice.method === 'item/completed' && isObject(raw)) outputs.delete(textOf(raw['id']));
  return notice.method === 'item/commandExecution/outputDelta' ? outputGrown(notice.params, outputs, now()) : null;
};

/** One more piece of a command's output: its last lines, where they are due. */
const outputGrown = (params: Raw, outputs: Map<string, Output>, at: number): Relayed | null => {
  const id = textOf(params['itemId']);
  const was = outputs.get(id);
  const text = ((was?.text ?? '') + textOf(params['delta'])).slice(-OUTPUT_KEPT);
  if (was !== undefined && at - was.said < OUTPUT_EVERY_MS) {
    outputs.set(id, { text, said: was.said });
    return null;
  }
  outputs.set(id, { text, said: at });
  const lines = text.split('\n').filter((l) => l.trim() !== '').slice(-TAIL_LINES);
  return lines.length === 0 ? null : { type: 'relayed', events: [{ type: 'progress', id, lines }] };
};

type Hearing = { readonly thoughts: Map<string, Thought>; readonly heard: Heard; readonly started: Set<string>; readonly outputs: Map<string, Output>; readonly now: () => number };

/** What one notice says of a call: its output as it runs, or the call begun or ended. */
const callNotice = (notice: Notice, o: Hearing): ThreadEvent | Relayed | null => outputStep(notice, o.outputs, o.now) ?? itemEvent(notice, o.started);

/** What one notice says, where it says anything: a thought, words, a call, or a running call's output. */
const heardStep = (notice: Notice, o: Hearing): ThreadEvent | Relayed | null => thinkingStep(notice, o.thoughts) ?? wordsStep(notice, o.heard) ?? callNotice(notice, o);

/** Only measured reasoning and answer items count. Startup and the silence before an item are separate. */
const timedItem = z.object({ type: z.enum(['agentMessage', 'reasoning']), id: z.string(), startedAtMs: z.number().nullish(), completedAtMs: z.number().nullish() });
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const itemTime = (id: string, from: unknown, to: unknown): Relayed[] => {
  if (!finite(from) || !finite(to) || to < from) return [];
  return [{ type: 'relayed', events: [{ type: 'modelTime', source: 'response-item', sampleId: id, startedAt: from, ms: to - from }] }];
};

const responseTimer = (turnId: string): ((notice: Notice) => Relayed[]) => {
  const starts = new Map<string, number>();
  return (notice) => {
    if (notice.params['turnId'] !== turnId || !['item/started', 'item/completed'].includes(notice.method)) return [];
    const item = timedItem.safeParse(notice.params['item']);
    if (!item.success) return [];
    const { id, startedAtMs, completedAtMs } = item.data;
    if (notice.method === 'item/started') {
      const start = notice.params['startedAtMs'] ?? startedAtMs;
      if (finite(start)) starts.set(id, start);
      return [];
    }
    const start = starts.get(id) ?? startedAtMs;
    starts.delete(id);
    return itemTime(id, start, notice.params['completedAtMs'] ?? completedAtMs);
  };
};

/** Errors reach the shared relay as failures, keeping failed commentary out of reports. */
const outcomeEvents = (event: StreamEvent): readonly (ThreadEvent | Relayed)[] => {
  if (event.type === 'error') return [{ type: 'error', message: event.message, ...withFault(event.fault), ...withCause(event.cause) }];
  if (event.type === 'retry') return [{ type: 'relayed', events: [event] }];
  return [];
};

const requestTokens = z.object({ inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative() });
const tokenUsage = z.object({ total: requestTokens, last: requestTokens, modelContextWindow: z.number().positive().nullish() });

/** Requests move the gauge; only the terminal notice books the turn's usage. */
const usageRelay = (turn: TurnOf): ((heard: Heard, ended: boolean) => Relayed | null) => {
  let counted: string | null = null;
  return (heard, ended) => {
    if (ended) {
      const done = codexTurnUsage(heard, turn);
      return { type: 'relayed', events: [{ type: 'usage', usage: done.usage, contextTokens: done.reading?.context ?? null, window: done.reading?.window ?? null, costUsd: 0, model: heard.served }] };
    }
    if (heard.usage === null) return null;
    const signature = JSON.stringify(heard.usage);
    if (signature === counted) return null;
    counted = signature;
    return { type: 'relayed', events: [{ type: 'context', contextTokens: heard.usage.last.inputTokens + heard.usage.last.outputTokens, model: heard.served }] };
  };
};

const quotaRelay = (onRateLimits: () => void): ((notice: Notice) => Relayed | null) => {
  let quota: string | null = null;
  return (notice) => {
    if (notice.method !== 'account/rateLimits/updated') return null;
    const limits = nativeQuotaNotice(notice.params['rateLimits']);
    if (limits === null) return null;
    onRateLimits();
    if (limits.weekly === null || JSON.stringify(limits.weekly) === quota) return null;
    quota = JSON.stringify(limits.weekly);
    return { type: 'relayed', events: [{ type: 'quota', ...limits.weekly }] };
  };
};

/** Relay request context and weekly limits, retaining one billed usage event per turn. */
export async function* nativeWorkerEvents(inbox: AsyncIterable<Notice>, turn: TurnOf & { readonly onRateLimits?: () => void; readonly report?: ReportContext | undefined; readonly resumed?: boolean | undefined }, saved: (before: TurnOf['before']) => void, now: () => number = Date.now): AsyncGenerator<WorkerEvent> {
  let heard = HEARD_NOTHING;
  const diagnostic = nativeDiagnostics(turn);
  const usage = usageRelay(turn);
  const quota = quotaRelay(turn.onRateLimits ?? (() => undefined));
  const started = new Set<string>();
  const thoughts = new Map<string, Thought>();
  const outputs = new Map<string, Output>();
  const timed = responseTimer(turn.turnId);
  const plans = { n: 0 };
  async function* normalized(): AsyncGenerator<ThreadEvent | Relayed> {
    try {
      for await (const notice of inbox) {
        diagnostic.observe(notice, heard);
        yield* timed(notice);
        if (notice.method === 'thread/tokenUsage/updated' && !tokenUsage.safeParse(notice.params['tokenUsage']).success) continue;
        const event = quota(notice) ?? planStep(notice, plans) ?? heardStep(notice, { thoughts, heard, started, outputs, now });
        if (event !== null) yield event;
        const step = heardOf(notice, heard, turn);
        heard = step.heard;
        const counted = usage(heard, step.ended);
        if (counted !== null) yield counted;
        yield* step.out.flatMap(outcomeEvents);
        if (step.ended) break;
      }
    } finally { if (heard.usage !== null) saved(heard.usage.total); }
  }
  for await (const event of workerEvents(normalized(), turn.report)) yield diagnostic.attach(event);
}
