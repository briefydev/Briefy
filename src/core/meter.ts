// What an agent has left, in its own CLI's numbers (task row 115). An agent's tab showed no context at all: only the
// task runner said a worker's tokens, and a room never did. Each CLI that says it is read where it says it — the first
// CLI's status line hands its command a JSON of the session, Codex writes `token_count` into its own session file
// (the `workers/` meters, `room-meter.ts`) — and both come to this one shape, which the daemon keeps, the
// bus carries and the bar and its card draw (R7).
//
// Nothing here is estimated: a field the CLI did not say is absent, and the card leaves its row out.
import { z } from 'zod';
import { wireEnum } from './schema.js';

/** One window of a plan: how much of it is used (0–100, as its CLI says it), when it starts over (epoch ms), and how
 *  long it is, in minutes — 300 for the 5-hour one, 10080 for the week. */
const limitSchema = z.object({ used: z.number().nonnegative(), resets: z.number().nonnegative(), minutes: z.number().positive(), name: z.string().optional(), at: z.number().nonnegative().optional() });

export const meterSchema = z.object({
  /** What the last request carried — input and everything cached, the window's fill — and the model's window, in
   *  tokens. `used` absent: not known since a compaction emptied it, until the next request says. */
  context: z.object({ used: z.number().optional(), window: z.number() }).optional(),
  /** The plan's windows, shortest first. Empty where the CLI says none: a key billed by the token has no plan. */
  limits: z.array(limitSchema).default([]),
  /** When allowance was observed at its source, independently of the context request. */
  limitsAt: z.number().nonnegative().optional(),
  /** Missing allowance is not an empty account or unlimited access. */
  allowanceState: wireEnum(['awaiting', 'unavailable', 'reported']).optional(),
  /** Telemetry only: no account credentials are read to obtain these readings. */
  source: wireEnum(['statusline', 'rollout']).optional(),
  /** Billing explicitly known by the room, or by a reported subscription window. */
  billing: wireEnum(['api', 'plan', 'local']).optional(),
  /** A connection identity supplied by the room, never inferred from a model or provider name. */
  allowanceScope: z.string().optional(),
  /** The prompt cache: warm until `until` (epoch ms), or cold (`null`). Absent where the CLI does not say. */
  cache: z.object({ until: z.number().nullable() }).optional(),
  /** Last request's token breakdown. Input includes cached tokens; reasoning is part of output. */
  request: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative().optional(), cached: z.number().nonnegative().optional(), reasoning: z.number().nonnegative().optional() }).optional(),
  /** Session totals, distinct from the context window's fill. */
  totals: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }).optional(),
  /** Vendor's cost estimate, never a subscription bill. */
  costUsd: z.number().nonnegative().optional(),
  /** Time of the context reading, not the time the popover was opened. */
  contextAt: z.number().nonnegative().optional(),
  /** The model in the CLI's own words, where it has some — `Opus 5.5 (1M context)` — for the card's title. */
  label: z.string().optional(),
});

export type Meter = z.infer<typeof meterSchema>;
export type Limit = z.infer<typeof limitSchema>;

/** A plan's window as its CLI said it while it worked (`worker.quota`): its state, and a share (0..1) and a reset only
 *  where the CLI gave them. `at` is when it was heard. */
export const heardLimitSchema = z.object({ status: wireEnum(['allowed', 'allowed_warning', 'rejected']), utilization: z.number().nullable(), resetsAt: z.number().nullable(), window: z.string(), at: z.number() });
export type HeardLimit = z.infer<typeof heardLimitSchema>;

/** One window of the several a signal may list, each with a share and a reset. */
export const heardWindowSchema = heardLimitSchema.omit({ at: true }).extend({ utilization: z.number(), resetsAt: z.number() });
export type HeardWindow = z.infer<typeof heardWindowSchema>;
type Heard = Omit<HeardLimit, 'at'> & { readonly windows?: readonly HeardWindow[] | undefined };

/** The window an API key's own spend limit is said in: it is on the same signal as a plan's, and is no plan's window. */
export const API_USAGE_LIMIT = 'api usage limit';
/** **Whether a signal says where the plan stands**: the chat's CLI said it, or a worker on that plan did, with the window's
 *  reset. A room's refusal and an answer of 429 name no window, so they slow a start and draw nothing. */
export const saysPlan = (l: Pick<HeardLimit, 'resetsAt' | 'window'> & { readonly chat?: true | undefined }): boolean =>
  l.chat === true || (l.resetsAt !== null && l.window !== API_USAGE_LIMIT);

/** Every window one signal speaks of. The one it is about keeps its own state, and takes the listed share. */
const windowsIn = ({ status, utilization, resetsAt, window, windows = [] }: Heard): readonly Omit<HeardLimit, 'at'>[] => {
  const listed = windows.find((w) => w.window === window);
  return [{ status, utilization: utilization ?? listed?.utilization ?? null, resetsAt: resetsAt ?? listed?.resetsAt ?? null, window }, ...windows.filter((w) => w !== listed)];
};

/** The latest word on each window, in the order they were first heard. */
export const latestHeard = (kept: readonly HeardLimit[], said: Heard, at: number): HeardLimit[] =>
  windowsIn(said).reduce<HeardLimit[]>((all, w) => {
    const next = { ...w, at };
    return all.some((k) => k.window === w.window) ? all.map((k) => (k.window === w.window ? next : k)) : [...all, next];
  }, [...kept]);

/** Briefy's recorded weekly Codex activity, separate from the vendor's account-wide allowance. */
export const nativeUsageSchema = z.object({ input: z.number().nonnegative(), output: z.number().nonnegative(), since: z.number().nonnegative(), weekReset: z.number().nullable(), accountUsed: z.number().nullable(), observed: z.number().nullable(), stopAt: z.number().nullable(), stopped: z.boolean(), enabled: z.boolean() });
export type NativeUsage = z.infer<typeof nativeUsageSchema>;

/** A window's identity excludes its reset: a newer cycle supersedes the same quota window. */
export const limitKey = (limit: Limit): string => `${String(limit.minutes)}:${limit.name ?? ''}`;

/** Partial readings update only the windows they supply, preserving each window's observation time. */
export const newestLimits = (readings: readonly Pick<Meter, 'limits' | 'limitsAt'>[]): readonly Limit[] => {
  const windows = new Map<string, Limit>();
  for (const reading of readings) for (const limit of reading.limits) {
    const key = limitKey(limit);
    const at = limit.at ?? reading.limitsAt;
    const previous = windows.get(key);
    if (previous === undefined || (at ?? -1) >= (previous.at ?? -1)) windows.set(key, at === undefined ? limit : { ...limit, at });
  }
  return [...windows.values()].sort((a, b) => a.minutes - b.minutes);
};

/** The two windows the plans name, in minutes. */
export const FIVE_HOURS = 300;
export const ONE_WEEK = 10_080;

/** The windows still open at `now`: one past its reset says nothing true until the CLI speaks again (its own status
 *  line drops such a window too). */
export const openLimits = (m: Pick<Meter, 'limits'>, now: number): readonly Limit[] => m.limits.filter((l) => l.resets > now);

/** The window that stops you first: the most used of those still open, or none. */
export const tightest = (m: Pick<Meter, 'limits'>, now: number): Limit | null => openLimits(m, now).reduce<Limit | null>((most, l) => (most === null || l.used > most.used ? l : most), null);

/** Two readings that say the same thing: what a watch compares before it tells anyone. */
export const sameMeter = (a: Meter | null, b: Meter | null): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A whole window, in the percent the CLIs say a share in. */
export const WHOLE = 100;

/** A share of a window as a whole percent, clamped: what the bar and the card both print. */
export const usedPercent = (used: number): number => Math.max(0, Math.min(WHOLE, Math.round(used)));
