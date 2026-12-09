// **A line the network lost is sent again by itself** (the owner, 2026-09-25: "it should work automatically when
// internet is back"). The chat's vendor retries for about three minutes and then gives up in one line; past that
// the owner's line was gone, and they had to notice and type it again. Now the line waits for the network — off the
// lane, so nothing else is held up — and goes again when the API answers, unless the owner has typed since: a newer
// line is the owner moving on, and an old one sent after it would answer the wrong question.
//
// **A line the plan's limit stopped waits on the limit card** (S128: on a plan limit the chat retried every ~20 s, ~20
// times, turn.error + login.lapsed each time, while the owner had answered "Wait"). Codex says a spent plan as "stream
// disconnected before completion", which reads as the network, and the API still answers — so the line went again at
// once, and again. While the chat's plan is shut it is never sent: it goes once, when the card's answer moves the chat
// off the plan (your key lent, `spill.ts`), or the plan opens again (its reset, or its word that it answers). The card
// has no "retry" answer — Manage, Use my key, Wait — so "Use my key" is the retry, and Wait waits for the plan's own
// word, however long: a window with no reset holds the line until it answers or the owner types something newer, and
// then the wait ends. A turn the owner cancelled, or that failed on anything but the limit or the network, never goes again.
import type { EventBus } from '../core/events.js';
import { sleep } from '../core/time.js';
import { KEYS, spentPlanIn } from '../providers/keys.js';
import { offline } from '../workers/reach.js';
import { causeOf } from './cause.js';
import { NET, type Net } from './offline.js';

/** What the model reads in front of the line it lost: carry on, never redo — a task it filed before the drop is on
 *  the board it is shown, and filing it twice is the one harm a second send can do. */
export const LOST_LEAD = 'The internet dropped while you were answering the line below, and it is back now. Carry on from where you stopped — do not redo anything already done (the state above says what is filed).\n\n';
/** …and in front of the line the plan's limit stopped: the same carry-on, in what is true. */
export const LIMIT_LEAD = 'Your plan’s limit stopped you while you were answering the line below, and you can answer again now. Carry on from where you stopped — do not redo anything already done (the state above says what is filed).\n\n';

/** `again` sends the line with the lead that says why it went again. */
export type Resend = { readonly error: string; readonly front: string; readonly stale: () => boolean; readonly again: (lead: string) => void; readonly net?: Net; /** The chat's plan at its limit now (`planShut`): the line waits on the limit card, whatever the error said. */ readonly held?: () => boolean };

/** Sent again once the network is back and the plan open: only for an error that was one of the two, and only while
 *  nothing newer came. Nothing is asked of the network while the plan is shut. */
export const whenOnline = (r: Resend): void => {
  const held = r.held ?? ((): boolean => false);
  // A spent plan's words are the limit even before its card holds the chat — never the network (S206).
  const lead = held() || spentPlanIn(r.error) !== undefined ? LIMIT_LEAD : LOST_LEAD;
  if (!offline(r.error) && (lead === LOST_LEAD || causeOf(r.error) !== 'quota')) return;
  const net = r.net ?? NET;
  void (async () => {
    while (held() || !(await net.probe(r.front))) {
      if (r.stale()) return;
      await sleep(net.everyMs);
    }
    if (!r.stale()) r.again(lead);
  })();
};

/** The chat's plan at its limit, by the plan's own word on the bus (`worker.quota`, the chat's and every worker's): a
 *  window shut from `rejected` until its reset passes or that same window says it answers again — another window open
 *  is not this one open. `held` reads the chat's model now. */
export const planShut = (bus: Pick<EventBus, 'subscribe'>, candidate: () => string): { readonly held: () => boolean; readonly stop: () => void } => {
  const until = new Map<string, Map<string, number>>();
  const stop = bus.subscribe((e) => {
    if (e.type !== 'worker.quota') return;
    const spec = KEYS.find((k) => k.plan.adapter === e.adapter);
    if (spec === undefined) return;
    const windows = until.get(spec.plan.family) ?? new Map<string, number>();
    until.set(spec.plan.family, windows);
    if (e.status === 'rejected') windows.set(e.window, e.resetsAt ?? Number.POSITIVE_INFINITY);
    else windows.delete(e.window);
  });
  return { held: () => [...(until.get(candidate().split(':')[0] ?? '')?.values() ?? [])].some((at) => at > Date.now()), stop };
};
