// **How a turn ended, in facts**. A chat turn whose answer had no words says what it ran and what is left
// (`unfinished`); a turn cut under it says how, after how long, and what it had done (`cut`). Neither
// reads the answer's words: an answer that ends "let me file the fix now" with no call is the answer, as written — the
// person reads it and says "go on": Briefy adds facts beside the words, never rewrites them or sends the model back for
// what they seem to promise.

import type { EventBus } from '../core/events.js';
import { sayDiffering } from '../workers/checkout-differs.js';

const NAME = /^[\w.:-]{1,64}$/u;
/** What a turn the person stopped (Esc, or the next line taking over) ends as. */
export const STOPPED = 'stopped — you interrupted it';
/** What a turn ends as when Briefy itself stops or restarts under it (`front.ts close`): a stop, with what it had done,
 *  never the provider's own words for a closed session. */
export const SHUT_UNDER = 'stopped — Briefy stopped or restarted while it was answering; send the line again';

/** Each tool once, with how often: `recall ×3, board`. */
const counted = (names: readonly string[]): string => {
  const times = new Map<string, number>();
  for (const name of names) if (NAME.test(name)) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].map(([name, n]) => (n === 1 ? name : `${name} ×${String(n)}`)).join(', ');
};

/** **A turn never ends in silence** (S66). Its last answer without a word, it says what it ran — the calls, by name —
 *  and that the answer itself is left. Names only: a call's input may hold a key, and none goes into the words or the
 *  history. */
export const unfinished = (calls: readonly string[]): string => {
  const ran = counted(calls);
  return `The answer came back with no words. Ran: ${ran === '' ? 'no tool' : ran}. Left: the answer itself, from what ran. Say “go on” to carry it on.`;
};

const MS_PER_S = 1000;
/** Whether a call's output is this error: the dispatcher answers a stopped call with one of its own (`dispatch.ts`). */
export const answers = (output: unknown, error: string): boolean => typeof output === 'object' && output !== null && 'error' in output && output.error === error;
/** **A cut turn says it was cut, and what it had done** (S55): a new line cut the chat's running turn, 54 s of work
 *  lost, and the turn ended on a bare word. `why` is how it was cut; then how long it had run, the tools it ran — by
 *  name, as `unfinished` says them — and whether the words it had said stand. */
/** `open`: the calls the cut found still running, said apart: a call waiting on a card ran nothing, and "Ran: delegate"
 *  over one would tell the chat — and through it the user — that a task had been filed. */
export const cut = (o: { readonly why: string; readonly ran: readonly string[]; readonly open?: readonly string[]; /** Reads the stop left running (`dispatch.ts LEFT`). */ readonly left?: readonly string[]; readonly said: boolean; readonly ms: number; /** What its browser goals pressed (`memory/pressed.ts`), '' for nothing. */ readonly pressed?: string }): string => {
  const ran = counted(o.ran), open = counted(o.open ?? []), left = counted(o.left ?? []), pressed = o.pressed ?? '';
  const unfinishedCalls = `${open === '' ? '' : ` Not finished: ${open}${pressed === '' ? ' — nothing came of it' : ''}.`}${left === '' ? '' : ` Still running: ${left} — what it came to is not known.`}`;
  return `${o.why}, ${String(Math.round(o.ms / MS_PER_S))} s in. Ran: ${ran === '' ? 'no tool' : ran}.${unfinishedCalls}${pressed === '' ? '' : ` Browser: ${pressed}.`} ${o.said ? 'Its words so far stand.' : 'It had said nothing yet.'}`;
};

/** The vendor's own word for a turn its session cut (`codex-heard.ts`), and how the chat says it. */
const INTERRUPTED = 'interrupted';
const CUT_BY_SESSION = 'stopped — its session interrupted it';
/** **A cut turn says it was cut, and what it had done** (S55, `cut`): stopped by the person or a stop with a reason of
 *  its own, or cut by its vendor's session; then, once git has counted them, the files its checkout holds that its last
 *  commit does not (`workers/checkout-differs.ts`), never waited for, unless Briefy is closing. Any other error is said as it is. */
export const cutOr = (t: { readonly signal?: AbortSignal | undefined; readonly cwd?: string | undefined; readonly bus: EventBus; readonly turnId: string }, reason: unknown, error: string, so: Omit<Parameters<typeof cut>[0], 'why'>): string => {
  const stopped = t.signal?.aborted === true ? (typeof reason === 'string' ? reason : STOPPED) : null;
  const why = stopped ?? (error === INTERRUPTED ? CUT_BY_SESSION : null);
  if (why === null) return error;
  // Briefy closing under the turn starts no git: the store it would write to is shutting.
  if (why !== SHUT_UNDER) void sayDiffering(t.cwd, (text) => t.bus.emit({ type: 'turn.unmodeled', turnId: t.turnId, kind: 'checkout', text }));
  return cut({ why, ...so });
};
