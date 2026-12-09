// A phone's Live Activity, kept current while its app is closed (the owner, 2026-11-24: counts and nothing else). iOS
// draws this push itself, so it cannot be sealed as a card is (`relay-push.ts`): no title, name, project, path or id
// is ever in it. Nothing goes while a phone watches — the open app draws names itself, and a push would blank them.
import type { EventBus } from '../core/events.js';
import type { FleetCounts } from './fleet-counts.js';
import { awakeTickets, changeRelay, pushTo, withoutPhone, withTicket, type Rests } from './relay-push.js';
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { Route } from './serve.js';

/** A burst of events is one look at the counts. */
const SETTLE_MS = 2000;
/** The least time between two pushes; a rise in what needs you does not wait for it. */
const SPACING_MS = 15_000;
const MOST = 999;
/** The events that can move a count: a task's, a room's, a card's, a project's joining or leaving. A worker's every
 *  word is none of them. */
const MOVES = /^(?:task|room|question|repo)\./u;

const textAt = (params: unknown, key: string): string | null => {
  const value = isObject(params) ? params[key] : undefined;
  return typeof value === 'string' ? value : null;
};

/** `push.activity` from a phone: `ticket`, its activity's, kept as `push.register`'s is; `gone`, the one it has no more;
 *  `ask`, which changes nothing. A ticket of '' is an older phone that has none any more: it does not say which was its
 *  own, so every one goes, and another phone gives its own again. Each answers when the Mac last ended an activity. */
const register = async (path: string, params: unknown): Promise<Result<unknown, string>> => {
  const ask = isObject(params) && params['ask'] === true;
  const ticket = textAt(params, 'ticket'), gone = textAt(params, 'gone') ?? '';
  if (!ask && ticket === null && gone === '') return err('push.activity needs {ticket}, "" for none, {gone} or {ask: true}');
  let endedAt = 0;
  // Read in its turn too, so the answer is after any end still being written.
  const done = await changeRelay(path, (relay) => {
    endedAt = relay.activityEndedAt;
    if (ask) return null;
    const left = gone === '' ? relay.activityTickets : withoutPhone(relay.activityTickets, gone);
    return { activityTickets: ticket === null ? left : ticket === '' ? [] : withTicket(left, ticket) };
  });
  return done.ok ? ok({ endedAt }) : done;
};

export const activityRoute =
  (route: Route, path: string): Route =>
  (method, params) =>
    method === 'push.activity' ? (p) => register(path, p) : route(method, params);

/** The time of an accepted push that ended the activities, kept for `push.activity`'s answer across restarts. */
export const keepEnded = (path: string, at: number): Promise<Result<void, string>> => changeRelay(path, () => ({ activityEndedAt: at }));

const atMost = (n: number): number => Math.min(MOST, Math.max(0, Math.trunc(n)));

/** The whole of what is sent beside the ticket. */
export const activityBody = (c: FleetCounts, at: number): Record<string, unknown> => ({ needsYou: atMost(c.needsYou), working: atMost(c.working), ready: atMost(c.ready), rooms: atMost(c.rooms), at, ...(c.end ? { end: true } : {}) });

type ActivityInput = Parameters<typeof pushTo>[0] & { readonly bus: EventBus; readonly counts: () => Promise<FleetCounts | null>; /** An end was accepted, made at `at`. */ readonly ended: (at: number) => Promise<Result<void, string>> };

type Activity = { /** Until when a phone watches, as the relay last said: 0 when none does. */ readonly watch: (until: number) => void; readonly stop: () => void };

export const startActivity = (o: ActivityInput): Activity => {
  const now = o.now ?? Date.now;
  const rests: Rests = new Map();
  let live = true;
  let watchedUntil = 0;
  let sentAt = 0;
  /** What the activity shows, as a push or the app that just closed left it; null where nothing says. */
  let last: FleetCounts | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let due = 0;
  /** Read as a call: the compiler takes these for unchanged after an await. */
  const quiet = (): boolean => !live || now() < watchedUntil;
  const shownNow = (): FleetCounts | null => last;
  const disarm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const current = async (): Promise<FleetCounts | null> => (!quiet() && (await awakeTickets(o, rests)).length > 0 ? o.counts() : null);

  const send = async (counts: FleetCounts, at: number): Promise<void> => {
    const accepted = await pushTo(o, rests, activityBody(counts, at), 'activity');
    if (!accepted || !counts.end) return;
    const kept = await o.ended(at);
    if (!kept.ok) o.log(`activity: its end was sent, not kept — ${kept.error}`);
  };

  const look = async (): Promise<void> => {
    const counts = await current();
    if (counts === null || quiet()) return;
    const at = now();
    const body = activityBody(counts, at);
    if (last !== null && JSON.stringify(activityBody(last, at)) === JSON.stringify(body)) return;
    const next = sentAt + SPACING_MS;
    if (now() < next && counts.needsYou <= (last?.needsYou ?? 0)) {
      arm(next);
      return;
    }
    // Marked before it is sent: a send that fails is said once in the log, and never tried again for these counts.
    last = counts;
    sentAt = now();
    await send(counts, at);
  };
  const said = (cause: unknown): void => { o.log(`activity: not sent — ${cause instanceof Error ? cause.message : 'failed'}`); };
  const arm = (at: number): void => {
    if (timer !== null && due <= at) return;
    disarm();
    due = at;
    timer = setTimeout(() => {
      timer = null;
      look().catch(said);
    }, Math.max(0, at - now()));
    timer.unref();
  };
  const off = o.bus.subscribe((e) => {
    if (!quiet() && MOVES.test(e.type)) arm(now() + SETTLE_MS);
  });

  return {
    watch: (until) => {
      const was = now() < watchedUntil;
      watchedUntil = until;
      if (until > 0) {
        // The app draws from here: what was pushed before it is no longer what shows.
        last = null;
        disarm();
        return;
      }
      // The app closed, and cut its stream as it did: what it last drew is the counts as they stand now.
      if (was) void current().then((c) => { if (!quiet() && shownNow() === null) last = c; }).catch(said);
    },
    stop: () => {
      live = false;
      off();
      disarm();
    },
  };
};
