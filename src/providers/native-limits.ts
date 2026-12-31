// Native quota metadata only, never auth storage. Sparse notices merge by duration and preserve observation times.
import { z } from 'zod';
import { newestLimits, ONE_WEEK, WHOLE, type Limit } from '../core/meter.js';
import { err, ok, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import type { PlanLimit } from './plan-limits.js';

const MS = 1000;
const MS_PER_MINUTE = 60_000;
const HALVES = 2;
const window = z.object({ usedPercent: z.number().nonnegative(), windowDurationMins: z.number().positive().nullish(), resetsAt: z.number().nonnegative().nullish() });
const snapshot = z.object({ limitId: z.string().nullish(), primary: window.nullish(), secondary: window.nullish(), spendControlReached: z.boolean().nullish() });
const response = z.object({ rateLimits: snapshot, rateLimitsByLimitId: z.record(z.string(), snapshot).nullish(), ordinaryUsageAllowed: z.boolean().nullish() });
/** Match the native login's 85% heads-up; the wire reports percentages, not a status enum. */
export const HEADS_UP = 85;
export const nativeWeeklyQuota = (used: number, resetsAt: number | null): PlanLimit => ({
  status: used >= WHOLE ? 'rejected' : used >= HEADS_UP ? 'allowed_warning' : 'allowed',
  utilization: used / WHOLE, resetsAt, window: 'seven_day',
});

/** A reported bucket, possibly without a weekly window. Null means no usable default-account limits were reported. */
export const nativeQuotaNotice = (raw: unknown): { readonly weekly: PlanLimit | null } | null => {
  const parsed = snapshot.safeParse(raw);
  if (!parsed.success || (parsed.data.limitId !== undefined && parsed.data.limitId !== null && parsed.data.limitId !== 'codex')) return null;
  const windows = [parsed.data.primary, parsed.data.secondary].filter((w) => w !== undefined && w !== null);
  if (windows.length === 0) return null;
  const week = windows.find((w) => w.windowDurationMins === ONE_WEEK);
  const reset = week?.resetsAt ?? null;
  return { weekly: week === undefined ? null : nativeWeeklyQuota(week.usedPercent, reset === null ? null : reset * MS) };
};
/** `unread`: why the last usage read failed (the vendor's own words), null after a reading. `at` stays the last reading's time. */
export type NativeLimits = { readonly limits: readonly Limit[]; readonly ordinary: boolean | null; readonly spendStopped: boolean; readonly at: number; readonly unread: string | null; /** Stable weekly identity; `Limit.resets` remains the latest provider deadline. */ readonly weekReset?: number };

// Match to the fixed cycle anchor, never the previous raw reset: successive corrections must not move identity.
// The provider supplies a duration and an epoch reset, not a cycle id. Adjacent weekly cycles are a duration
// apart; a reading belongs to the nearer cycle. A saved noticeReset is also an anchor for older config files.
const weeklyReset = (limits: readonly Limit[], anchor: number): number | undefined => {
  const week = limits.find((w) => w.minutes === ONE_WEEK);
  if (week === undefined) return undefined;
  return anchor > 0 && Math.abs(week.resets - anchor) < ONE_WEEK * MS_PER_MINUTE / HALVES ? anchor : week.resets;
};

export const nativeLimitNotice = (raw: unknown, previous: NativeLimits, at: number, noticeReset = 0): NativeLimits => {
  const read = snapshot.safeParse(raw);
  if (!read.success || (read.data.limitId !== undefined && read.data.limitId !== null && read.data.limitId !== 'codex')) return previous;
  const limits = [read.data.primary, read.data.secondary].flatMap((w): Limit[] => w?.windowDurationMins === undefined || w.windowDurationMins === null || w.resetsAt === undefined || w.resetsAt === null ? [] : [{ used: w.usedPercent, minutes: w.windowDurationMins, resets: w.resetsAt * MS, at: at }]);
  const weekReset = weeklyReset(limits, previous.weekReset ?? noticeReset);
  return { ...previous, limits: newestLimits([{ limits: [...previous.limits] }, { limits }]), ...(weekReset === undefined ? {} : { weekReset }), spendStopped: read.data.spendControlReached ?? previous.spendStopped, at, unread: null };
};

/** Only the login refuses here. A usage read that fails (chatgpt.com unreachable, its endpoint down) is advisory metadata
 *  missing, never a refused turn: the last reading stands with the reason kept, and the caller's stop policy decides. */
export const nativeLimits = async (server: AppServer, previous: NativeLimits, noticeReset = 0): Promise<Result<NativeLimits, string>> => {
  const account = await server.call('account/read', { refreshToken: false });
  if (!account.ok) return account;
  const login = z.object({ account: z.object({ type: z.literal('chatgpt') }) }).safeParse(account.value);
  if (!login.success) return err('Briefy’s private Codex profile is not signed in to ChatGPT. Run the native sign-in command shown in Settings → Models → Own Codex login, then retry. Your own Codex login is unchanged.');
  const read = await server.call('account/rateLimits/read', {});
  if (!read.ok) return ok({ ...previous, unread: read.error });
  const parsed = response.safeParse(read.value);
  if (!parsed.success) return ok({ ...previous, unread: 'Codex did not provide a readable usage snapshot.' });
  const next = nativeLimitNotice(parsed.data.rateLimitsByLimitId?.['codex'] ?? parsed.data.rateLimits, previous, Date.now(), noticeReset);
  return ok({ ...next, ordinary: parsed.data.ordinaryUsageAllowed ?? previous.ordinary, unread: null });
};
