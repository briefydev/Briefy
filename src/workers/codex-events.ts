// **What a Codex worker's turn says, as worker events**: the SDK's own items and the app-server's (`native-heard.ts`), read
// by one relay, so a call is drawn, a report read and a run's end judged the same way for both.
import type { ThreadEvent, ThreadItem } from '@openai/codex-sdk';
import { WORKER } from '../core/budgets.js';
import { withCause, withFault, type Known } from '../core/fault.js';
import { codexUsage } from '../providers/codex-thread.js';
import { codexRetry } from '../providers/retry.js';
import type { WorkerEvent } from './adapter.js';
import { exitFault } from './codex-exit.js';
import { answerOf, filterOutput, type Answer } from './filter.js';
import { CODEX_SPEAKER, plainly, typeIn } from './plainly.js';
import { NO_REPORT_ERROR, parseWorkerOutput, type ReportContext } from './report.js';

/** This adapter's final message *is* the structured report, and relaying it as prose puts a wall of JSON in the
 *  conversation. What parses as a report is a report; `send` turns it into an output event. */
const isReport = (text: string): boolean => parseWorkerOutput(text) !== null;

/** What a call gave back, in the one line the pane draws under it, and whether it was refused before it ran. */
type Gave = Answer & { readonly refused?: true };

/** A call off its item: its id, the tool's name, what it was given, and what it gave back. */
export type Call = { readonly id: string; readonly name: string; readonly input: unknown; readonly gave: Gave | null };

/** A call and its answer, off the one completed item, so the pane says what happened under what was tried.
 *  The item carries both, because it is only completed once the call is, so the two go out together and in that order:
 *  a result whose call the pane has not drawn yet is dropped (`live-worker.ts`). */
export const calling = (o: Call): readonly WorkerEvent[] => [
  { type: 'tool', id: o.id, name: o.name, input: o.input, parent: null },
  ...(o.gave === null ? [] : [{ type: 'result' as const, id: o.id, ...o.gave }]),
];

/** The vendor's own exit is the verdict, never the status word alone: a command that exited 1 failed, whatever
 *  else the item says about it. */
const ranOf = (item: Extract<ThreadItem, { type: 'command_execution' }>): Gave => {
  const ok = item.status !== 'failed' && (item.exit_code ?? 0) === 0;
  return answerOf(item.aggregated_output, { ok });
};

/** A patch is said as a count, never as a sample: the call itself already carries the paths. */
const patchOf = (item: Extract<ThreadItem, { type: 'file_change' }>): Gave => ({ tail: `${String(item.changes.length)} file${item.changes.length === 1 ? '' : 's'}`, ok: item.status === 'completed', lines: [] });

/** A server's own words when it refused, and the first line of what it answered when it did not. */
const calledOf = (item: Extract<ThreadItem, { type: 'mcp_tool_call' }>): Gave => {
  const ok = item.error === undefined && item.status !== 'failed';
  return answerOf(item.error?.message ?? item.result?.content, { ok });
};

/** The vendor's final message is the structured report, and the relay keeps it out of the conversation. */
const spoke = (text: string): readonly WorkerEvent[] => (isReport(text) ? [] : [{ type: 'text', text: filterOutput(text, WORKER.relayedTextChars), raw: text }]);

/** The call an item is, where it is one: the app-server's reader (`native-heard.ts`) draws it from its start. */
export const callOf = (item: ThreadItem): Call | null => {
  if (item.type === 'command_execution') return { id: item.id, name: 'command', input: item.command, gave: ranOf(item) };
  if (item.type === 'file_change') return { id: item.id, name: 'file_change', input: item.changes, gave: patchOf(item) };
  if (item.type === 'mcp_tool_call') return { id: item.id, name: `mcp:${item.server}/${item.tool}`, input: item.arguments, gave: calledOf(item) };
  // The one call with no answer of its own: a result with nothing in it would be an empty row under it.
  if (item.type === 'web_search') return { id: item.id, name: 'web_search', input: item.query, gave: null };
  // Any other item, of any SDK, is no call drawn here.
  return null;
};

const fromItem = (item: ThreadItem): readonly WorkerEvent[] => {
  if (item.type === 'agent_message') return spoke(item.text);
  if (item.type === 'error') return [{ type: 'error', message: item.message }];
  const call = callOf(item);
  return call === null ? [plainly(CODEX_SPEAKER, `item/${typeIn(item)}`, item)] : calling(call);
};

/** Worker events another reader already made — the app-server's own items (`native-heard.ts`), which say more than
 *  the SDK's — passed through this one relay, so the report and the run's end are read the same way for both. */
export type Relayed = { readonly type: 'relayed'; readonly events: readonly WorkerEvent[]; /** A message's whole text, where its words came as they were written. */ readonly final?: string };

/** The raw text of a final message, whatever it turned out to be.
 *
 *  Read off the event itself, never off what the relay forwards: the relay keeps a structured report out of the
 *  conversation, so read there, a run that ended with its report would count as one that produced nothing. The item also
 *  holds the text whole: what the relay forwards is cut to `relayedTextChars`, and a longer checkpoint would not parse. */
export const finalTextOf = (ev: ThreadEvent | Relayed): string | null => {
  if (ev.type === 'relayed') return ev.final ?? null;
  return ev.type === 'item.completed' && ev.item.type === 'agent_message' ? ev.item.text : null;
};

/** What rides on an error beside its words, where its reader put it there (`codex-usage.ts`, `native-heard.ts`). */
const failure = (message: string, ev: Known): WorkerEvent => ({ type: 'error', message, ...withFault(ev.fault), ...withCause(ev.cause) });
const fromError = (ev: Extract<ThreadEvent, { type: 'error' }> & Known): WorkerEvent => codexRetry(ev.message) ?? failure(ev.message, ev);

/** The stream does not say which model served the turn, so its usage names none — never the one the worker was
 *  spawned on, which is what was asked for; the metered path says the one its session log was set to as asked (`codex-usage.ts`). */
const fromEvent = (ev: (ThreadEvent & Known) | Relayed): readonly WorkerEvent[] => {
  switch (ev.type) {
    case 'relayed':
      return ev.events;
    case 'item.completed':
      return fromItem(ev.item);
    case 'turn.completed':
      // Codex reports totals for the whole turn, not the last request's context: unknown.
      return [{ type: 'usage', usage: codexUsage(ev.usage), contextTokens: null, costUsd: 0, window: null, model: null }];
    case 'turn.failed':
      return [failure(ev.error.message, ev)];
    case 'error':
      return [fromError(ev)];
    case 'thread.started':
    case 'turn.started':
    case 'item.started':
    case 'item.updated':
      return [];
    default: return [plainly(CODEX_SPEAKER, `event/${typeIn(ev)}`, ev)];
  }
};

/** How a run ends when the stream ran to its end. A vendor that already said why it failed has said it: the
 *  generic complaint is for a run that finished with nothing to show and no reason given, and putting it on top
 *  of a real one is the same clobber as the exit-code wrapper below (the runner keeps the last error it sees). */
const endOf = (o: { readonly lastText: string; readonly failed: boolean; /** The vendor already put a reason on the stream. */ readonly said: boolean }, report?: ReportContext): WorkerEvent | null => {
  const structured = parseWorkerOutput(o.lastText);
  // Commentary from a failed turn cannot become a report merely because a report context accepts prose.
  if (o.failed && structured === null) return null;
  // A structured mismatch still reaches reportingEvents, which names the identity or checkpoint-kind error.
  const output = parseWorkerOutput(o.lastText, report) ?? structured;
  // Preserve structured evidence; a final message is marked as one.
  if (output) return { type: 'output', output, ...(report !== undefined && structured === null ? { source: 'final-message' as const } : {}) };
  return o.said ? null : NO_REPORT_ERROR;
};

/** The calls the SDK announces before they run: drawn from their start, as the app-server's are (`native-heard.ts`). */
const STARTS: ReadonlySet<ThreadItem['type']> = new Set(['command_execution', 'file_change', 'mcp_tool_call']);
/** A running command's tail: the reference CLI's five lines, said at most this often. */
const TAIL_LINES = 5;
const TAIL_EVERY_MS = 250;

/** **A call from its start, its output as it runs**: the
 *  call as `item.started` says it, its last lines as `item.updated` grows them, and only its answer at `item.completed`
 *  once its start was drawn. Null for any other event, which `fromEvent` reads as before. */
type Live = { readonly started: Set<string>; readonly told: Map<string, number>; readonly now: () => number };
type ItemEvent = Extract<ThreadEvent, { type: 'item.started' | 'item.updated' | 'item.completed' }>;

/** A running command's last lines, at most every `TAIL_EVERY_MS`. */
const tailOf = (item: ThreadItem, id: string, o: Live): readonly WorkerEvent[] => {
  const lines = (item.type === 'command_execution' ? item.aggregated_output : '').split('\n').filter((l) => l.trim() !== '').slice(-TAIL_LINES);
  const last = o.told.get(id);
  if (lines.length === 0 || (last !== undefined && o.now() - last < TAIL_EVERY_MS)) return [];
  o.told.set(id, o.now());
  return [{ type: 'progress', id, lines }];
};

/** A call's own item event: drawn at its start, its tail while it runs, its answer alone at its end where its start was. */
const callStep = (ev: ItemEvent, call: Call, o: Live): readonly WorkerEvent[] | null => {
  if (ev.type === 'item.started') {
    o.started.add(call.id);
    return calling({ ...call, gave: null });
  }
  if (ev.type === 'item.updated') return tailOf(ev.item, call.id, o);
  o.told.delete(call.id);
  return o.started.delete(call.id) ? calling(call).slice(1) : null;
};

const liveStep = (ev: ThreadEvent | Relayed, o: Live): readonly WorkerEvent[] | null => {
  if (ev.type !== 'item.started' && ev.type !== 'item.updated' && ev.type !== 'item.completed') return null;
  const call = STARTS.has(ev.item.type) ? callOf(ev.item) : null;
  if (call !== null) return callStep(ev, call, o);
  return ev.type === 'item.completed' ? null : [];
};

/** What one event says on the pane: a call as it runs (`liveStep`), else as `fromEvent` reads it. */
const eventsOf = (ev: ThreadEvent | Relayed, live: Live): readonly WorkerEvent[] => liveStep(ev, live) ?? fromEvent(ev);

/** Error items are non-fatal; only the turn or stream itself can reject final prose. */
const failedOn = (o: { readonly failed: boolean; readonly event: ThreadEvent | Relayed }): boolean => o.failed || o.event.type === 'turn.failed' || (o.event.type === 'error' && codexRetry(o.event.message) === null);

/** One codex run as worker events: relay what belongs on screen, and end with what the task is judged on. Takes
 *  the stream rather than the thread so a test can drive it without a vendor. */
export async function* workerEvents(events: AsyncIterable<ThreadEvent | Relayed>, report?: ReportContext): AsyncGenerator<WorkerEvent> {
  let lastText = '';
  let said = false;
  let failed = false;
  const live: Live = { started: new Set<string>(), told: new Map<string, number>(), now: Date.now };
  // `codex exec` can die mid-stream (exit code, malformed line); the iterator then throws — that is an error event, not a crash.
  try {
    for await (const ev of events) {
      failed = failedOn({ failed, event: ev });
      const text = finalTextOf(ev);
      if (text !== null) lastText = text;
      for (const out of eventsOf(ev, live)) {
        said ||= out.type === 'error';
        yield out;
      }
    }
  } catch (cause: unknown) {
    // Codex puts its reason on the stream (`turn.failed`) and *then* exits non-zero, so the SDK's throw is a
    // wrapper around a reason we already have: it carries the exit code and codex's own startup banner and
    // nothing else. The runner keeps the last error it sees, so yielding it too would hide the real answer, a used-up
    // limit for one.
    const message = cause instanceof Error ? cause.message : String(cause);
    if (!said) yield { type: 'error', message, ...exitFault(message) };
    return;
  }
  const end = endOf({ lastText, said, failed }, report);
  if (end !== null) yield end;
}
