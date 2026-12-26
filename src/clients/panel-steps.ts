// A turn's calls as the side panel's step lines, in the words the terminal's rows say them in (`ui/doing-words.ts`): what
// a call is doing while it runs, and what it did once it is back. An answer names no input, so the call's words are kept
// until then.
import type { Stamped } from '../core/events.js';
import type { ToPanel } from '../browser/protocol.js';
import { callDoing, capital, failedDoing, notDoneOf, pastOf } from '../ui/doing-words.js';
import { didOf, failureOf, refusedIn } from '../ui/fact.js';

type Event<K extends Stamped['type']> = Extract<Stamped, { type: K }>;
type Call = { readonly doing: string; /** What it says of itself where it failed, if not that it was not done. */ readonly undone: string | undefined };

const endedWords = (e: Event<'tool.result'>, call: Call): { readonly state: 'done' | 'failed'; readonly text: string } => {
  const failed = failureOf(e.output, e.name) !== null;
  const undone = refusedIn(e.output).refused === true ? undefined : call.undone;
  return { state: failed ? 'failed' : 'done', text: capital(didOf(e).did ?? (failed ? undone ?? notDoneOf(call.doing) : pastOf(call.doing))) };
};

/** One panel's steps: what each event of the bus adds to them, or null. */
export const turnSteps = (): ((e: Stamped) => ToPanel | null) => {
  const turns = new Map<string, Map<string, Call>>();
  const called = (e: Event<'tool.called'>): ToPanel | null => {
    // A question is its card, and a turn's own bookkeeping is no step.
    if (e.name === 'ask_user' || e.record === true) return null;
    const said = callDoing(e.name, e.input).trim();
    const call = { doing: said === '' ? e.name : said, undone: failedDoing(e.name, e.input) };
    turns.set(e.turnId, (turns.get(e.turnId) ?? new Map<string, Call>()).set(e.callId, call));
    return { type: 'step', turnId: e.turnId, callId: e.callId, state: 'running', text: capital(call.doing) };
  };
  const moved = (e: Event<'tool.progress' | 'tool.result'>): ToPanel | null => {
    const calls = turns.get(e.turnId), call = calls?.get(e.callId);
    if (call === undefined) return null;
    const step = { type: 'step', turnId: e.turnId, callId: e.callId } as const;
    if (e.type === 'tool.progress') return { ...step, state: 'running', text: capital(call.doing), now: e.text };
    calls?.delete(e.callId);
    return { ...step, ...endedWords(e, call) };
  };
  return (e) => {
    if (e.type === 'tool.called') return called(e);
    if (e.type === 'tool.progress' || e.type === 'tool.result') return moved(e);
    if (e.type === 'turn.doing') return e.before === true || e.text.trim() === '' ? null : { type: 'doing', turnId: e.turnId, text: e.text.trim() };
    // An answer that comes after its turn ended adds nothing to it.
    if (e.type === 'turn.done' || e.type === 'turn.error') turns.delete(e.turnId);
    return null;
  };
};
