// **A card holds the call that raised it, and nothing else** (2026-12-16: one unanswered card held a whole answer, with
// five other things it could have done). A call whose card stands unanswered for `FRONT.cardHoldMs` is answered "still
// waiting", the turn goes on, and what the call came to is said to the model once the person answers. A question the chat
// asks (`ask_user`) is not left: its answer is what the chat needs next.
import { FRONT } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { beside, toolText } from '../core/tool-text.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { ToolCall } from '../providers/types.js';
import type { Dispatcher } from './dispatch.js';
import { EVENT_PREFIX } from './front-state.js';

type Came = Result<unknown, string>;
const STILL_WAITS: Came = ok('The user has a card for this call and has not answered it yet. Go on with what does not need it: what it came to is said to you here once they answer. Do not make the call again.');

export type HeldByCards = {
  readonly call: (call: ToolCall) => Promise<Came>;
  /** What each call left behind came to, and the news beside the answers of the others, once each. */
  readonly since: () => readonly string[];
  /** Resolves once one of them has come to something: at once where none is out. */
  readonly next: () => Promise<void>;
};

/** Settles once a permission card of this call has stood unanswered for the hold. */
const cardStands = (bus: EventBus, callId: string): { readonly stands: Promise<null>; readonly off: () => void } => {
  let timer: ReturnType<typeof setTimeout> | undefined, off = (): void => undefined;
  const stands = new Promise<null>((left) => {
    let card = '';
    off = bus.subscribe((e) => {
      if (e.type === 'question.asked' && e.callId === callId && e.kind !== 'question') {
        card = e.questionId;
        clearTimeout(timer);
        timer = setTimeout(() => { left(null); }, FRONT.cardHoldMs);
      } else if (e.type === 'question.answered' && e.questionId === card) clearTimeout(timer);
    });
  });
  return { stands, off: () => { clearTimeout(timer); off(); } };
};

export const heldByCards = (t: { readonly bus: EventBus; readonly dispatcher: Dispatcher; readonly parentRequest?: RequestIdentity }): HeldByCards => {
  const out = new Map<string, Promise<void>>();
  let came: string[] = [];
  return {
    call: async (call) => {
      const card = cardStands(t.bus, call.id);
      const result = t.dispatcher.call(call.id, call.name, call.input, t.parentRequest);
      const first = await Promise.race([result, card.stands]).finally(card.off);
      if (first !== null) {
        came.push(...beside(first));
        return first;
      }
      const ended = (r: Came): void => {
        out.delete(call.id);
        came.push(`${EVENT_PREFIX}the user answered the card your ${call.name} call waited on. It came to: ${r.ok ? toolText(r.value) : r.error}`);
      };
      out.set(call.id, result.then(ended, (e: unknown) => { ended(err(e instanceof Error ? e.message : String(e))); }));
      return STILL_WAITS;
    },
    since: () => { const said = came; came = []; return said; },
    next: async () => { if (came.length === 0 && out.size > 0) await Promise.race(out.values()); },
  };
};
