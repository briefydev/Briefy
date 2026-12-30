// A session made of a path that answers one request at a time: it keeps the conversation, runs the model's calls and asks
// again, so a goal is held on an API key as it is on a CLI.
import { tryCatch } from '../core/result.js';
import { toolText } from '../core/tool-text.js';
import { EMPTY_USAGE, type ChatMessage, type ChatRequest, type Dispatch, type Effort, type Provider, type StreamEvent, type ToolCall, type ToolSpec } from './types.js';

type KeySession = {
  readonly path: Provider;
  readonly tools: readonly ToolSpec[];
  readonly dispatch: Dispatch;
  /** Absent for the model's own default. */
  readonly effort?: Effort;
  /** Asked before each request: '' where it may be sent, else why the conversation ends here. */
  readonly held: () => Promise<string>;
  /** How each request ended, with what it used as far as that is known. */
  readonly book: (end: StreamEvent) => void;
};

type Failed = Extract<StreamEvent, { type: 'error' }>;
type Round = { text: string; readonly calls: ToolCall[]; end: StreamEvent | null; seen: StreamEvent['usageObservation'] };

/** The turn's end. Its requests are booked one by one, so it says no usage of its own. */
const OVER: StreamEvent = { type: 'done', usage: EMPTY_USAGE, usageKnown: false, finish: 'stop', providerTtftMs: null };
const CUT = 'the connection to the model ended before its answer did';
const PICTURES = 'The pictures of the message above.';

const read = (round: Round, ev: StreamEvent): void => {
  if ((ev.usageObservation?.usage ?? null) !== null) round.seen = ev.usageObservation;
  if (ev.type === 'delta') round.text += ev.text;
  else if (ev.type === 'tool_call') round.calls.push(ev.call);
  else if (ev.type === 'done' || ev.type === 'error') round.end = ev;
};
/** Null for a request the API refused: it ran no model. One that was cut off says what was seen of its use. */
const usedOf = ({ seen }: Round, end: StreamEvent): StreamEvent | null => {
  if (end.type !== 'error') return end;
  if (seen !== undefined) return { ...end, usageObservation: seen };
  return end.status === undefined ? end : null;
};

export const keySession = ({ path, tools, dispatch, effort, held, book }: KeySession): Provider => {
  const history: ChatMessage[] = [], stop = new AbortController();
  /** One request, booked as it ends. Its failure, or the calls it made. */
  const asked = async (request: ChatRequest, signal: AbortSignal): Promise<Failed | readonly ToolCall[]> => {
    const round: Round = { text: '', calls: [], end: null, seen: undefined };
    const ran = await tryCatch(async () => { for await (const ev of path.stream(request, signal)) read(round, ev); });
    const end = round.end ?? { type: 'error', ...(ran.ok ? { message: CUT, dropped: true } : { message: ran.error.message }) }, used = usedOf(round, end);
    if (used !== null) book(used);
    if (end.type === 'error') return end;
    const replay = end.type === 'done' ? end.replay : undefined;
    history.push({ role: 'assistant', content: round.text, toolCalls: round.calls, ...(replay === undefined ? {} : { replay }) });
    return round.calls;
  };
  /** A lost connection is asked over once: a call runs only after its whole answer came, so nothing of it was done. */
  const sent = async (request: ChatRequest, signal: AbortSignal): Promise<Failed | readonly ToolCall[]> => {
    const first = await asked(request, signal);
    if (!('type' in first) || first.dropped !== true) return first;
    const why = await held();
    if (signal.aborted) return first;
    return why === '' ? asked(request, signal) : { type: 'error', message: why };
  };
  const answered = async (calls: readonly ToolCall[], signal: AbortSignal): Promise<void> => {
    const answers = await Promise.all(calls.map(async (call) => ({ call, r: await dispatch(call.name, call.input, signal) })));
    history.push(...answers.map(({ call, r }): ChatMessage => ({ role: 'tool', callId: call.id, name: call.name, output: r.ok ? toolText(r.value) : r.error, isError: !r.ok })));
    // A tool's answer holds words alone here, so its pictures come right after it.
    const images = answers.flatMap(({ r }) => r.pictures ?? []);
    if (images.length > 0) history.push({ role: 'user', content: PICTURES, images });
  };
  async function* turn(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    history.push(...req.messages);
    for (let why = await held(); !signal.aborted; why = await held()) {
      if (why !== '') { yield { type: 'error', message: why }; return; }
      const calls = await sent({ ...req, messages: [...history], tools, ...(effort === undefined ? {} : { effort }) }, signal);
      if ('type' in calls) { yield calls; return; }
      if (calls.length === 0) break;
      await answered(calls, signal);
    }
    yield OVER;
  }
  return {
    id: path.id, toolMode: 'managed', keepsHistory: true,
    stream: (req, signal) => turn(req, signal === undefined ? stop.signal : AbortSignal.any([stop.signal, signal])),
    // A call that waits for its answer is let go with no further request.
    finish: () => { stop.abort(); return Promise.resolve(); },
    close: async () => { stop.abort(); await path.close(); },
  };
};
