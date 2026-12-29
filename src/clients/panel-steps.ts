// A turn's calls as the side panel's step lines, in the words the terminal's rows say them in (`ui/doing-words.ts`): what
// a call is doing while it runs, and what it did once it is back. An answer names no input, so the call's words are kept
// until then.
import type { Stamped } from '../core/events.js';
import type { ToPanel } from '../browser/protocol.js';
import { callDoing, capital, failedDoing, notDoneOf, pastOf } from '../ui/doing-words.js';
import { didOf, failureOf, refusedIn } from '../ui/fact.js';

type Event<K extends Stamped['type']> = Extract<Stamped, { type: K }>;
type Step = Extract<ToPanel, { type: 'step' }>;
/** `joined`: the call began before this panel listened. `job`: how its goal stood when it was last told. */
type Call = { readonly doing: string; /** What it says of itself where it failed, if not that it was not done. */ readonly undone: string | undefined; readonly joined?: true; job?: Step['job'] };
/** `over`: the turn ended, and only the end of a goal it left is still to come. */
type Turn = { readonly calls: Map<string, Call>; over: boolean };

const endedWords = (e: Event<'tool.result'>, call: Call): { readonly state: 'done' | 'failed'; readonly text: string } => {
  const failed = failureOf(e.output, e.name) !== null;
  const undone = refusedIn(e.output).refused === true ? undefined : call.undone;
  return { state: failed ? 'failed' : 'done', text: capital(didOf(e).did ?? (failed ? undone ?? notDoneOf(call.doing) : pastOf(call.doing))) };
};

/** One panel's steps: what each event of the bus adds to them, or null. */
export const turnSteps = (): ((e: Stamped) => ToPanel | null) => {
  const turns = new Map<string, Turn>();
  const keep = (turnId: string, callId: string, call: Call): Call => {
    const turn = turns.get(turnId) ?? { calls: new Map<string, Call>(), over: false };
    turn.calls.set(callId, call);
    turns.set(turnId, turn);
    return call;
  };
  const wordsOf = (name: string, input: unknown): Pick<Call, 'doing' | 'undone'> => {
    const said = callDoing(name, input).trim();
    return { doing: said === '' ? name : said, undone: failedDoing(name, input) };
  };
  const called = (e: Event<'tool.called'>): ToPanel | null => {
    // A question is its card, and a turn's own bookkeeping is no step.
    if (e.name === 'ask_user' || e.record === true) return null;
    return { type: 'step', turnId: e.turnId, callId: e.callId, state: 'running', text: capital(keep(e.turnId, e.callId, wordsOf(e.name, e.input)).doing) };
  };
  const stepOf = (e: Event<'tool.progress' | 'tool.result'>, call: Call): Pick<Step, 'type' | 'turnId' | 'callId' | 'job' | 'joined'> => ({ type: 'step', turnId: e.turnId, callId: e.callId, ...(call.job === undefined ? {} : { job: call.job }), ...(call.joined === undefined ? {} : { joined: call.joined }) });
  /** The call a step belongs to, or none: after its turn's end only the end of its goal is still told. */
  const callOf = (e: Event<'tool.progress'>): Call | undefined => {
    const turn = turns.get(e.turnId), known = turn?.calls.get(e.callId);
    if (turn?.over === true) return e.job?.end === undefined ? undefined : known;
    // A goal says all of itself each time, so one already under way is taken up where it is.
    return known ?? (e.job === undefined ? undefined : keep(e.turnId, e.callId, { ...wordsOf('browser', {}), joined: true }));
  };
  const progressed = (e: Event<'tool.progress'>): ToPanel | null => {
    const call = callOf(e);
    if (call === undefined) return null;
    call.job = e.job ?? call.job;
    // Its end is the last that is told of a turn that is over.
    if (turns.get(e.turnId)?.over === true) turns.delete(e.turnId);
    return { ...stepOf(e, call), state: 'running', text: capital(call.doing), now: e.text };
  };
  const back = (e: Event<'tool.result'>): ToPanel | null => {
    const turn = turns.get(e.turnId), call = turn?.calls.get(e.callId);
    if (turn === undefined || call === undefined) return null;
    turn.calls.delete(e.callId);
    if (turn.over && turn.calls.size === 0) turns.delete(e.turnId);
    return turn.over ? null : { ...stepOf(e, call), ...endedWords(e, call) };
  };
  const over = (turnId: string): void => {
    const turn = turns.get(turnId);
    if (turn === undefined) return;
    for (const [id, call] of turn.calls) if (call.job === undefined || call.job.end !== undefined) turn.calls.delete(id);
    turn.over = true;
    if (turn.calls.size === 0) turns.delete(turnId);
  };
  /** Said as it begins and as it ends, not at each count between. */
  let thinking: string | null = null;
  const thinks = (e: Event<'turn.thinking'>): ToPanel | null => {
    const next = e.ended ? null : e.turnId;
    if (next === thinking) return null;
    thinking = next;
    return { type: 'doing', turnId: e.turnId, text: e.ended ? '' : 'Thinking' };
  };
  const at = (e: Event<'turn.thinking' | 'turn.doing'>): ToPanel | null => {
    if (e.type === 'turn.thinking') return thinks(e);
    return e.before === true || e.text.trim() === '' ? null : { type: 'doing', turnId: e.turnId, text: e.text.trim() };
  };
  return (e) => {
    if (e.type === 'turn.started') turns.delete(e.turnId);
    if (e.type === 'tool.called') return called(e);
    if (e.type === 'tool.progress') return progressed(e);
    if (e.type === 'tool.result') return back(e);
    if (e.type === 'turn.thinking' || e.type === 'turn.doing') return at(e);
    if (e.type === 'turn.done' || e.type === 'turn.error') over(e.turnId);
    return null;
  };
};
