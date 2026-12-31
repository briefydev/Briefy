// Allowance readings retain their source and age. A provider summary is a latest observation,
// never a sum of workers. Only rooms explicitly marked as the same connection share a reading.
import { FIVE_HOURS, newestLimits, openLimits, ONE_WEEK, WHOLE, type HeardLimit, type Limit, type Meter, type NativeUsage } from '../core/meter.js';
import { onKey } from '../core/on-key.js';
import type { FrontListResult } from '../core/rpc.js';
import type { Tree, WorkerNode } from './tree.js';
import { ageDue } from './paint/living.js';
import { isUnknown } from '../core/schema.js';
import { lengthSince, limitName, windowWords } from './usage.js';

export type Payment = 'api' | 'local' | 'unknown' | 'plan';
/** Billing is explicit when known. Unknown CLI billing is never assumed to be a subscription. */
export const workerPayment = (w: WorkerNode): Payment => {
  if (w.meter?.billing !== undefined) return isUnknown(w.meter.billing) ? 'unknown' : w.meter.billing;
  if (onKey(w.adapter)) return 'api';
  return w.adapter === 'raw-ollama' ? 'local' : 'unknown';
};
/** A key and a local model have no plan. */
export const hasPlan = (payment: Payment): boolean => payment !== 'api' && payment !== 'local';

export type Reading = { readonly worker: WorkerNode; readonly meter: Meter };
const MINUTE = 60_000;

/** Prefer dated allowance, independently of context or a task's last activity. */
export const latestReadings = (tree: Tree): readonly Reading[] => {
  const seen = new Map<string, Reading>();
  for (const worker of Object.values(tree.workers)) {
    const meter = worker.meter;
    if (meter === undefined || apiWorker(worker)) continue;
    const scope = meter.allowanceScope === undefined ? worker.workerId : `${worker.adapter}:${meter.allowanceScope}`;
    const previous = seen.get(scope);
    seen.set(scope, combinedReading(previous, { worker, meter }));
  }
  return [...seen.values()];
};

const combinedReading = (previous: Reading | undefined, next: Reading): Reading => {
  if (previous === undefined) return { ...next, meter: { ...next.meter, limits: [...newestLimits([next.meter])] } };
  const latest = newerAllowance(next.meter, previous.meter) ? next : previous;
  return { ...latest, meter: { ...latest.meter, limits: [...newestLimits([previous.meter, next.meter])] } };
};

/** A new conversation without an account reading cannot replace an existing observation. */
const newerAllowance = (next: Meter, previous: Meter): boolean => {
  if (next.limits.length === 0 && previous.limits.length > 0) return false;
  if (next.limits.length > 0 && previous.limits.length === 0) return true;
  return (next.limitsAt ?? -1) > (previous.limitsAt ?? -1);
};

const sharedAllowance = (tree: Tree, adapter: string, scope: string): Meter | undefined =>
  latestReadings(tree).find((r) => r.worker.adapter === adapter && r.meter.allowanceScope === scope)?.meter;

/** Native records are tied to their login, never to another selected agent. */
export const nativeConnection = (worker: WorkerNode | null, frontId: string | undefined): boolean =>
  worker === null ? frontId?.startsWith('codex-native-thread:') === true : worker.adapter === 'codex-native';

const nativeReading = (use: NativeUsage | null | undefined): Meter | undefined => {
  const used = use?.accountUsed;
  const resets = use?.weekReset;
  if (typeof used !== 'number' || typeof resets !== 'number' || use?.enabled !== true) return undefined;
  return { limits: [{ used, resets, minutes: ONE_WEEK }], ...(use.observed === null ? {} : { limitsAt: use.observed }) };
};

export const allowanceFor = (tree: Tree, worker: WorkerNode | null, adapter: string | undefined, native?: NativeUsage | null): Meter | undefined => {
  if (worker !== null && apiWorker(worker)) return undefined;
  const meter = worker === null ? (adapter === undefined ? undefined : sharedAllowance(tree, adapter, 'default')) : workerAllowance(tree, worker);
  const account = nativeReading(native);
  if (account === undefined) return meter;
  if (meter === undefined) return account;
  const limitsAt = [meter.limitsAt, account.limitsAt].filter((at) => at !== undefined).sort((a, b) => b - a)[0];
  return { ...meter, limits: [...newestLimits([meter, account])], ...(limitsAt === undefined ? {} : { limitsAt }) };
};

/** The windows a CLI names in its limit signal. One it names that is not here is shown by the name it sent. */
const WINDOWS: Readonly<Record<string, { readonly minutes?: number; readonly name?: string; /** The one model it limits, as its ids name it. */ readonly model?: string }>> = {
  five_hour: { minutes: FIVE_HOURS }, seven_day: { minutes: ONE_WEEK },
  seven_day_opus: { minutes: ONE_WEEK, name: 'Weekly · Opus', model: 'opus' }, seven_day_sonnet: { minutes: ONE_WEEK, name: 'Weekly · Sonnet', model: 'sonnet' },
  seven_day_overage_included: { minutes: ONE_WEEK, name: 'Weekly · with extra usage' }, overage: { name: 'Extra usage' }, unknown: { name: 'Plan limit' },
};

/** A window's length and name. One of no known length sorts last, and always has a name to be drawn by. */
const windowOf = (window: string): { readonly minutes: number; readonly name?: string } => {
  const { minutes = Number.POSITIVE_INFINITY, name } = WINDOWS[window] ?? { name: window };
  return { minutes, ...(name === undefined ? {} : { name }) };
};

/** A signal as a window with its share, where the CLI gave enough to draw one; a window it shut is all used. */
const limitHeard = (h: HeardLimit): Limit | null => {
  const share = h.status === 'rejected' ? 1 : h.utilization;
  return share === null || h.resetsAt === null ? null : { ...windowOf(h.window), used: share * WHOLE, resets: h.resetsAt, at: h.at };
};

/** The plan's reading with what the chat's CLI said of it: each window as it was last reported by either. */
export const withHeard = (meter: Meter | undefined, heard: readonly HeardLimit[]): Meter | undefined => {
  if (heard.length === 0) return meter;
  const limits = heard.map(limitHeard).filter((l) => l !== null);
  const said = { limits, limitsAt: Math.max(...(limits.length === 0 ? heard : limits).map((l) => l.at ?? 0)) };
  if (meter === undefined) return said;
  return limits.length === 0 ? meter : { ...meter, limits: [...newestLimits([meter, said])], limitsAt: Math.max(meter.limitsAt ?? 0, said.limitsAt) };
};

/** What the CLI said of a window without a share or a reset to draw it by. */
export type Unmeasured = { readonly name: string; readonly status: HeardLimit['status']; readonly resets: number | null; readonly at: number };

const nameOf = (window: string): string => {
  const { minutes, name } = windowOf(window);
  return name ?? limitName(minutes).replace(' limit', '');
};

/** The window's own share, as last drawn. */
const drawnFor = (meter: Meter | undefined, window: string, now: number): Limit | undefined => {
  const at = windowOf(window);
  return meter === undefined ? undefined : openLimits(meter, now).find((l) => l.minutes === at.minutes && l.name === at.name);
};

/** The signals no share can be drawn for, until their reset. One is left out where the window's own share says as much. */
export const unmeasured = (meter: Meter | undefined, heard: readonly HeardLimit[], now: number): readonly Unmeasured[] =>
  heard.filter((h) => limitHeard(h) === null && (h.resetsAt === null || h.resetsAt > now)).flatMap((h) => {
    const drawn = drawnFor(meter, h.window, now);
    if (drawn !== undefined && (h.status === 'allowed' || (drawn.at ?? 0) >= h.at)) return [];
    if (h.resetsAt !== null) ageDue(h.resetsAt);
    return [{ name: nameOf(h.window), status: h.status, resets: h.resetsAt, at: h.at }];
  });

/** The CLI's own choice of model: which one it is, it does not say. */
const CLI_CHOICE = 'default';
const limitsModel = (window: string, model: string): boolean => {
  const only = WINDOWS[window]?.model;
  return only === undefined || model === CLI_CHOICE || model.split('-').includes(only);
};

/** The plan's windows the selected chat's CLI last said, one row each in the usage card's words; none where no window gave
 *  both a share and a reset, as on an API key. */
export const planWindowLines = <F extends { readonly model: string; readonly selected: boolean }>(fronts: readonly F[], allowance: (f: F) => { readonly heard?: readonly HeardLimit[] }, now: number): readonly string[] => {
  const on = fronts.find((f) => f.selected);
  const meter = withHeard(undefined, on === undefined ? [] : (allowance(on).heard ?? []).filter((h) => limitsModel(h.window, on.model)));
  return meter === undefined ? [] : openLimits(meter, now).map((l) => `plan · ${windowWords(l, now).join(' · ')}`);
};

/** What was said of the plan the chat selected here runs on, without the windows that limit another model than its own. */
export const chatHeard = (list: FrontListResult | null | undefined, candidate: string | undefined): readonly HeardLimit[] => {
  const front = list?.fronts.find((f) => f.id === candidate);
  return front?.heard?.filter((h) => limitsModel(h.window, front.model)) ?? [];
};

const workerAllowance = (tree: Tree, worker: WorkerNode): Meter | undefined => {
  const scope = worker.meter?.allowanceScope;
  return scope === undefined ? worker.meter : sharedAllowance(tree, worker.adapter, scope) ?? worker.meter;
};

const apiWorker = (worker: WorkerNode): boolean => worker.meter?.billing === 'api' || onKey(worker.adapter);

/** **When a window's reading next changes by the clock** (task 496): each open window closes at its reset, and every
 *  reading of what is open asks for that frame. */
export const limitsDue = (m: Pick<Meter, 'limits'>, now: number): void => {
  for (const l of m.limits) if (l.resets > now) ageDue(l.resets);
};

export const sourceWords = (m: Meter | undefined, now: number): string => {
  const source = m?.source === 'statusline' ? 'CLI status line' : m?.source === 'rollout' ? 'CLI session log' : 'CLI reading';
  return `${source} · ${m?.limitsAt === undefined ? 'time unknown' : observedWords(m.limitsAt, now)}`;
};

/** How long ago a reading was taken: just now under the minute, and its minute's frame asked for either way (task 496). */
const observedWords = (at: number, now: number): string => {
  const since = lengthSince(at, now);
  return now - at < MINUTE ? 'observed just now' : `observed ${since} ago`;
};
