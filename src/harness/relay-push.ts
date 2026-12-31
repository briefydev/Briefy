// A card, pushed to a phone that is put away (hosted relay, 2026-10-01). The phone registers a ticket with Briefy's
// push gateway — which holds the app's Apple key and nothing else — and gives it to this daemon (`push.register`).
// When a card is asked, the daemon sends the gateway one alert per ticket: the card sealed (`core/seal.ts`), so Apple
// and the gateway carry its words without reading them, and only the kind of buttons it may show in the clear. The
// phone opens the box and shows the card with its answers.
import { writeConfig, type Config } from '../core/config.js';
import type { EventBus, Stamped } from '../core/events.js';
import { attempt, err, mapOk, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { fromBase64Url, seal, sealContext } from '../core/seal.js';
import type { Route } from './serve.js';

/** Briefy's push gateway: the one place the app's Apple key lives. */
export const PUSH_GATEWAY = 'https://push.briefy.sh';

/** What the gateway answers a ticket that is over: 410, the phone left the app or its token changed; 401, it is no
 *  ticket of this gateway's. It is dropped until the phone registers again. */
const UNSIGNED = 401;
const LEFT = 410;
const SPENT: ReadonlySet<number> = new Set([UNSIGNED, LEFT]);
/** Briefy Pro is not on for it (relay cost, 2026-10-04). It may be renewed with the app never opened, so the ticket is
 *  kept and rests (2026-11-24): a card sent between the renewal and the app's next opening ended its pushes. */
const PRO_ENDED = 402;
const PRO_REST_MS = 21_600_000;

/** How many phones one Mac pushes to: a ticket a phone gave twice is kept once, the oldest goes first. */
const MAX_TICKETS = 8;
/** The card's first line, as a Lock Screen shows it. */
const HEADLINE_CHARS = 160;
/** APNs takes a collapse id of at most 64 bytes. */
export const COLLAPSE_CHARS = 64;

type Asked = Extract<Stamped, { type: 'question.asked' }>;

/** Which buttons a notification may carry, as the app registered them (`CardAlerts.Family`): a permission's light
 *  answers, a yes or no, or none — every other card opens. */
export const familyOf = (card: Pick<Asked, 'kind' | 'options' | 'here' | 'several'>): 'permission' | 'confirmation' | 'open' => {
  if (card.here !== true && card.kind === 'permission' && card.options.includes('allow') && card.options.includes('deny')) return 'permission';
  return card.here !== true && card.several !== true && card.options.join(' ') === 'y n' ? 'confirmation' : 'open';
};

/** What the phone opens: enough to show the card on the Lock Screen and answer it from there. */
const alertOf = (card: Asked): Record<string, unknown> => ({
  repo: card.repo ?? '',
  question: card.questionId,
  headline: (card.text.split('\n')[0] ?? '').slice(0, HEADLINE_CHARS),
  ...(card.here === true ? { here: true, options: [] } : { options: card.options }),
  ...(card.taskId === undefined ? {} : { taskId: card.taskId }),
});

type Sender = { readonly tickets: () => Promise<readonly string[]>; readonly spend: (ticket: string) => Promise<unknown>; readonly gateway: string; readonly log: (line: string) => void; readonly now?: () => number };

/** Until when each ticket is left alone: for good once spent, a while once its Pro ended. Kept for this daemon's life. */
export type Rests = Map<string, number>;

/** The tickets a push goes to now. */
export const awakeTickets = async (o: Sender, rests: Rests): Promise<readonly string[]> => {
  const now = o.now?.() ?? Date.now();
  return (await o.tickets()).filter((t) => (rests.get(t) ?? 0) <= now);
};

/** A refusal that rests the ticket, said once: each card of a burst may reach it before the first is answered. */
const rested = async (o: Sender, rests: Rests, ticket: string, r: Response): Promise<void> => {
  const now = o.now?.() ?? Date.now();
  if ((rests.get(ticket) ?? 0) > now) return;
  const ended = r.status === PRO_ENDED;
  rests.set(ticket, ended ? now + PRO_REST_MS : Infinity);
  o.log(`push: a phone's ticket is ${ended ? 'resting' : 'spent'} (${String(r.status)} ${await r.text()}): nothing goes to it ${ended ? 'for six hours, or ' : ''}until the phone registers again`);
  if (!ended) await o.spend(ticket);
};

/** One sealed box — or, at the `activity` door, the counts of `relay-activity.ts` — to every phone that registered. A
 *  spent ticket is given to `spend`, which drops it. Answers whether the gateway accepted any. */
export const pushTo = async (o: Sender, rests: Rests, body: Record<string, unknown>, door: 'send' | 'activity' = 'send'): Promise<boolean> => {
  let accepted = false;
  for (const ticket of await awakeTickets(o, rests)) {
    const r = await fetch(`${o.gateway}/${door}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket, ...body }) }).catch((cause: unknown) => (cause instanceof Error ? cause : new Error('unreachable')));
    if (!(r instanceof Error) && (r.status === PRO_ENDED || SPENT.has(r.status))) await rested(o, rests, ticket, r);
    else if (r instanceof Error || !r.ok) o.log(`push: not sent — ${r instanceof Error ? r.message : `${String(r.status)} ${await r.text()}`}`);
    else accepted = true;
  }
  return accepted;
};

/** Every card asked, pushed to each phone that registered — a secret card's words never, it opens instead. */
export const startPushing = (o: Sender & { readonly bus: EventBus; readonly id: string; readonly sealKey: string }): (() => void) => {
  const rests: Rests = new Map();
  return o.bus.subscribe((e) => {
    if (e.type !== 'question.asked' || e.secret === true) return;
    void (async () => {
      if ((await awakeTickets(o, rests)).length === 0) return;
      const box = await seal(o.sealKey, sealContext.event(o.id), alertOf(e));
      await pushTo(o, rests, { box, category: familyOf(e), collapse: `${e.questionId}@${o.id}`.slice(0, COLLAPSE_CHARS) });
    })();
  });
};

/** What a phone gave: a card's ticket, or its Live Activity's (`relay-activity.ts`). */
export type Tickets = 'pushTickets' | 'activityTickets';

/** The phone a ticket is for, off its own words (`<base64url JSON>.<sig>`, the gateway's to check): the device, its
 *  environment and the kind of push. The same phone's ticket is minted anew at each launch, and reads the same here;
 *  one that cannot be read is only itself. */
const phoneOf = (ticket: string): string => {
  const read = attempt((): unknown => JSON.parse(new TextDecoder().decode(fromBase64Url(ticket.split('.')[0] ?? ''))));
  const body = read.ok && isObject(read.value) ? read.value : {};
  return typeof body['d'] === 'string' && body['d'] !== '' ? JSON.stringify([body['d'], body['s'], body['k']]) : ticket;
};

/** A change of the relay settings, made from what the file holds when this write's turn comes (`writeConfig`): read
 *  first and written whole after, two at once lost one — two tickets spent by one burst, and the first came back. */
export const changeRelay = (path: string, change: (relay: Config['relay']) => Partial<Config['relay']> | null): Promise<Result<void, string>> =>
  writeConfig(path, ({ relay }) => {
    const changed = change(relay);
    return changed === null ? null : { relay: { ...relay, ...changed } };
  });

/** The kept tickets without this one's phone: itself, and any other minting of it. */
export const withoutPhone = (kept: readonly string[], ticket: string): string[] => kept.filter((t) => phoneOf(t) !== phoneOf(ticket));

/** The kept tickets with this one, one a phone and the newest last. */
export const withTicket = (kept: readonly string[], ticket: string): string[] => [...withoutPhone(kept, ticket), ticket].slice(-MAX_TICKETS);

/** `push.register` from a phone. */
const register = async (path: string, params: unknown): Promise<Result<unknown, string>> => {
  const ticket = isObject(params) && typeof params['ticket'] === 'string' ? params['ticket'] : '';
  if (ticket === '') return err('push.register needs {ticket}');
  return mapOk(await changeRelay(path, (relay) => ({ pushTickets: withTicket(relay.pushTickets, ticket) })), () => true);
};

/** A spent ticket, out of the config: the phone registers again for a new one. */
export const spendTicket = async (path: string, ticket: string, kind: Tickets = 'pushTickets'): Promise<Result<unknown, string>> =>
  changeRelay(path, (relay) => (relay[kind].includes(ticket) ? { [kind]: relay[kind].filter((t) => t !== ticket) } : null));

/** The daemon's router, for a phone: `push.register` is the daemon's own, every other call goes on. */
export const pushRoute =
  (route: Route, path: string): Route =>
  (method, params) =>
    method === 'push.register' ? (p) => register(path, p) : route(method, params);
