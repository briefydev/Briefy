// What each adapter's window has left (R16 §10), from the vendors' own rate-limit signals when they send them and
// from our ledger's spend otherwise. Who takes the next task is decided in assign.ts, which reads this.
import { apiLimits } from '../providers/keys.js';
import { API_USAGE_LIMIT } from '../providers/key-limits.js';
import { QUOTA } from '../core/budgets.js';
import { endsAt } from '../core/pressure.js';
import type { EventBus } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { kOf } from '../ui/paint/units.js';
import { listOf, type AdapterId, type AdapterList, type WorkerAdapter } from '../workers/adapter.js';
import { planWindow } from '../workers/room-refusal.js';
import { modelCapacity } from '../providers/retry.js';
import { localMinute } from '../core/time.js';

type QuotaView = Readonly<Record<string, { readonly status: 'allowed' | 'allowed_warning' | 'rejected'; readonly utilization: number | null; readonly resetsAt: number | null }>>;

export type Quota = {
  /** How full this adapter's window is: 0 is untouched, 1 is spent, Infinity is the vendor saying no (A6 reads it). */
  readonly load: (id: AdapterId) => number;
  /** Why this adapter would take the next task: a vendor signal, or our own spend in the window. */
  readonly reason: (id: AdapterId) => string;
  /** How long to wait before trying **any** of these adapters, and the one line that says so (P14). `0` when at
   *  least one of them can take work now, which is every ordinary moment. */
  readonly backoff: (ids: readonly AdapterId[], now?: number) => { readonly ms: number; readonly line: string; readonly reset?: number | null };
  /** A vendor said no to this adapter in words rather than in a signal — a 429, a quota message on a spawn that
   *  produced nothing. Recorded the same way a signal is, so one backoff holds both (P14). */
  readonly refused: (id: AdapterId, error: string, now?: number) => boolean;
  readonly view: () => QuotaView;
  /** Stops hearing the vendors' signals: a body whose boot failed after it was made lets go of the bus (`attach-body.ts`). */
  readonly stop?: () => void;
};

/** A 429, or a vendor saying in prose that the window is shut. Matched on the wire's own words, never on a
 *  vendor's name (R18): every provider this daemon can reach says one of these. */
const REFUSAL = /\b(429|rate.?limit(?:ed|ing)?|too many requests|quota (?:exceeded|exhausted)|usage limits?)\b/iu;
/** `included usage is unavailable` is the native login's admission saying its backend's `ordinaryUsageAllowed:
 *  false` (`native-login.ts stopped`): unread, #2391 and #2397 failed on it instead of waiting for the reset. */
const WINDOW_REFUSAL = /\b(?:included usage is unavailable|you['’]ve hit your usage limits?)\b/iu;
/** A plan's window shut, in its login's own words or its CLI's (2026-11-24: one whose CLI says "You've hit your session
 *  limit" failed the task, and each later start on that login). */
const shutWords = (error: string): boolean => WINDOW_REFUSAL.test(error) || planWindow(error);

/** The CLI gives this date in its local zone, with an ordinal that Date.parse does not accept; Briefy's own admission
 *  says it in the same words (`core/words.ts usageUntil`). */
const resetIn = (error: string, now: number): number | null => {
  const said = /\btry again at ([a-z]{3,9} \d{1,2}(?:st|nd|rd|th)?, \d{4} \d{1,2}:\d{2} [ap]m)\b/iu.exec(error)?.[1];
  if (said === undefined) return null;
  const at = Date.parse(said.replace(/(\d)(?:st|nd|rd|th)\b/giu, '$1'));
  return Number.isFinite(at) && at > now ? at : null;
};

/** A vendor's words that its window is shut, with the reset they name (`null` when they name none); `null` for any
 *  other error. The one reading `refused` holds an adapter on, also read where no adapter is held: the goal planner,
 *  whose turn runs on the same login (`goal-planning.ts settle`). */
export const windowShut = (error: string, now = Date.now()): { readonly resetsAt: number | null } | null =>
  modelCapacity(error) || (!REFUSAL.test(error) && !shutWords(error)) ? null : { resetsAt: resetIn(error, now) };

/** Keep the same call and route across a temporary usage refusal, before it can become a task outcome. */
export const retryQuota = async <T>(quota: Quota, adapter: AdapterId, call: {
  readonly run: () => Promise<T>;
  readonly error: (result: T) => string | null;
  readonly wait: () => Promise<void>;
  readonly stopped: () => boolean;
}): Promise<T> => {
  for (;;) {
    const result = await call.run();
    const error = call.error(result);
    if (error === null || !shutWords(error) || call.stopped()) return result;
    quota.refused(adapter, error);
    while (!call.stopped() && quota.backoff([adapter]).ms > 0) await call.wait();
    if (call.stopped()) return result;
  }
};

/** Where a vendor named no reset time. Doubling per consecutive refusal, capped: the first retry is quick
 *  because most 429s are a burst, and the cap is there because a five-hour plan window is not a burst and a
 *  task must still be killable inside one wait (`QUOTA.windowMs` is the window itself). */
const FIRST_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = QUOTA.unnamedMs;
const MS_PER_MINUTE = 60_000;
/** Each refusal in a row doubles the wait. */
const BACKOFF_FACTOR = 2;

/** `quota: waiting 4 min` — under a minute is said in seconds, because "waiting 0 min" says nothing. */
const WAITING = 'quota: waiting ';
const SPEND_LIMIT = 'API spend limit reached — waiting for your provider’s billing settings to allow requests';
const waitSaid = (ms: number, reset: number | null): string => {
  const duration = ms >= MS_PER_MINUTE ? `${String(Math.round(ms / MS_PER_MINUTE))} min` : `${String(Math.max(1, Math.round(ms / MS_PER_SECOND)))} s`;
  return `${WAITING}${duration}${reset === null ? '' : ` — resumes ${localMinute(reset)}`}`;
};
/** A row's line that `backoff` wrote: a vendor's window or its spend limit holds the task (`harness/row-wait.ts`). */
export const quotaWaiting = (line: string): boolean => line.startsWith(WAITING) || line === SPEND_LIMIT;

/** How far back a window's kept time is looked for: its wait is said once, on its first step (`gate.ts waitOutQuota`). */
const QUOTA_READ = 50;

/** **When the vendor's window a task last waited on reopens** (front-door E4, due timers): the time its last quota
 *  `task.alert` kept — 0 where none was kept: a spend limit, an older daemon's. Read by a restart (`restart.ts goOn`)
 *  and by a goal whose task stopped in a shut window (`goal-block.ts waitedOn`), so both wait on the same clock. */
export const windowUntil = (store: Pick<Store, 'events'>, taskId: string): number => {
  const read = store.events(taskId, QUOTA_READ, ['task.alert']);
  const kept = (read.ok ? read.value : []).findLast((e) => e.type === 'task.alert' && e.wait?.kind === 'quota');
  return kept?.type === 'task.alert' ? kept.wait?.until ?? 0 : 0;
};

const MS_PER_SECOND = 1000;

/** Read from the window's start, never the whole ledger: placing each queued task asks this of every adapter, and
 *  the owner's 3,407 worker rows were read whole for the 179 in the window on each ask (scale step 1). */
const spentSince = (store: Store, adapter: AdapterId, since: number): number => {
  const rows = store.usage({ path: 'worker', since });
  if (!rows.ok) return 0;
  return rows.value.filter((r) => r.at >= since && r.workerId.startsWith(`${adapter}-`)).reduce((n, r) => n + r.input + r.output, 0);
};

const PERCENT = 100;

/** A vendor's signal, and when it was heard: a no that named no reset ends by that clock. */
type Heard = QuotaView[string] & { readonly heardAt: number };

/** The reset an undated refusal may borrow from the last reading: one still ahead — past, it would end the hold as it begins
 *  and the call would be made again at once, over and over — and, for a plan's own words, only a window that said no: an
 *  open one's reset, a week off, held every task on the login for a limit it was not. */
const borrowed = (reading: Heard | undefined, error: string, now: number): number | null => {
  const resetsAt = planWindow(error) && reading?.status !== 'rejected' ? null : reading?.resetsAt ?? null;
  return resetsAt !== null && resetsAt > now ? resetsAt : null;
};

/** The later of a kept reset still ahead and a new one: an undated no never cuts a named week to a 5-minute retry
 *  (2026-10-30: 127 retries per task over 10.5 h). */
const laterReset = (kept: number | null, said: number | null, now: number): number | null =>
  kept === null || kept <= now ? said : Math.max(kept, said ?? kept);

export const createQuota = (adapters: AdapterList, store: Store, bus: EventBus): Quota => {
  const signals = new Map<string, Heard>();
  /** When this adapter may be asked again, and how many times running it has said no (P14). */
  const shut = new Map<string, { until: number; step: number; resetsAt: number | null }>();
  const hold = (id: string, resetsAt: number | null, now: number): void => {
    const prior = shut.get(id), was = prior?.step ?? 0;
    const step = Math.min(was === 0 ? FIRST_BACKOFF_MS : was * BACKOFF_FACTOR, MAX_BACKOFF_MS);
    const reset = laterReset(prior?.resetsAt ?? null, resetsAt, now);
    shut.set(id, { until: reset ?? now + step, step, resetsAt: reset });
  };
  // A room's CLI that says it is out of quota, and answers again later, is heard here too (`room-quota.ts`, task row 52).
  const unheard = bus.subscribe((e) => {
    if (e.type !== 'worker.quota' || e.window === API_USAGE_LIMIT) return;
    signals.set(e.adapter, { status: e.status, utilization: e.utilization, resetsAt: e.resetsAt, heardAt: Date.now() });
    // A shut window is a "not yet", not a "no": the task queues behind it rather than failing into it (P14).
    if (e.status === 'rejected') hold(e.adapter, e.resetsAt, Date.now());
    else shut.delete(e.adapter);
  });
  /** An adapter's signal while it holds: a no is over once its window reopened (`pressure.ts endsAt`). One never taken
   *  back held every later start on that login, `/resume` and "Check again" included, until the daemon restarted. */
  const signalOf = (id: string): Heard | undefined => {
    const signal = signals.get(id);
    return signal?.status === 'rejected' && endsAt(signal) <= Date.now() ? undefined : signal;
  };
  /** Vendor signal when there is one; otherwise our own spend in the metering window, as a share of the context window. */
  const fromSignal = (signal: Heard | undefined): number | null => {
    if (signal === undefined) return null;
    if (signal.status === 'rejected') return Number.POSITIVE_INFINITY;
    return signal.utilization;
  };
  const score = (a: WorkerAdapter): number =>
    fromSignal(signalOf(a.capability.id)) ?? spentSince(store, a.capability.id, Date.now() - QUOTA.windowMs) / Math.max(1, a.capability.window);
  const load = (id: AdapterId): number => {
    if (apiLimits.get(id) !== null) return Number.POSITIVE_INFINITY;
    const a = listOf(adapters).find((x) => x.capability.id === id);
    return a === undefined ? Number.POSITIVE_INFINITY : score(a);
  };
  const reason = (id: AdapterId): string => {
    const cap = apiLimits.get(id);
    if (cap !== null) return apiLimits.said(cap);
    const signal = signalOf(id);
    if (signal?.status === 'rejected') return 'quota rejected';
    if (signal?.utilization !== null && signal?.utilization !== undefined) return `headroom ${String(Math.round((1 - signal.utilization) * PERCENT))}%`;
    // Our own spend, said in tokens: the score above divides it by the context window, which places a task but is no
    // plan's quota — `422% of a window spent` read as a plan four times over (S152).
    const a = listOf(adapters).find((x) => x.capability.id === id);
    const spent = a ? spentSince(store, id, Date.now() - QUOTA.windowMs) : 0;
    return spent === 0 ? 'unused in the window' : `${kOf(spent)} tokens this window`;
  };
  const waitOf = (id: AdapterId, now: number): number => {
    const cap = apiLimits.get(id, now);
    return cap === null ? Math.max(0, (shut.get(id)?.until ?? 0) - now) : cap.resetsAt === null ? Number.POSITIVE_INFINITY : Math.max(0, cap.resetsAt - now);
  };
  return {
    stop: unheard,
    load,
    reason,
    backoff: (ids, now = Date.now()) => {
      const waits = ids.map((id) => waitOf(id, now));
      const ms = waits.length === 0 || waits.some((w) => w === 0) ? 0 : Math.min(...waits);
      const reset = ids.some((id) => shut.get(id)?.resetsAt === now + ms) ? now + ms : null;
      return { ms, line: ms === 0 ? '' : Number.isFinite(ms) ? waitSaid(ms, reset) : SPEND_LIMIT, reset: ms === 0 ? null : reset };
    },
    refused: (id, error, now = Date.now()) => {
      if (modelCapacity(error)) return false;
      if (apiLimits.record(id, error, now) !== null) return true;
      const shutBy = windowShut(error, now);
      if (shutBy === null) return false;
      hold(id, shutBy.resetsAt ?? borrowed(signals.get(id), error, now), now);
      return true;
    },
    view: () => Object.fromEntries([...signals].map(([id, { status, utilization, resetsAt }]) => [id, { status, utilization, resetsAt }])),
  };
};
