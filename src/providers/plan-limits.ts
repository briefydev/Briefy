// **The plan's windows as the chat hears them** (task row 125): the CLI tells every session it runs — a worker's and the
// chat's — when the plan's window nears or passes its limit (`rate_limit_event`). A worker's reaches the quota through its
// own stream (`workers/claude-stream.ts`); the chat's is said here, for the daemon to put on the same bus
// (`harness/spill.ts`).
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { QUOTA } from '../core/budgets.js';
import { z } from 'zod';
import { latestHeard, saysPlan, type HeardLimit, type HeardWindow } from '../core/meter.js';
import { attempt } from '../core/result.js';

export type PlanLimit = { readonly status: 'allowed' | 'allowed_warning' | 'rejected'; readonly utilization: number | null; readonly resetsAt: number | null; readonly window: string };

/** The window a plan's usage limit is said in where its vendor names neither the window nor its reset (task row 126:
 *  OpenAI's `subscription_sharing_usage_limit_exceeded`, `workers/openai-plan.ts`) — the vendor's own word, never a room's
 *  guess at its screen (`harness/room-quota.ts` says `unknown`). */
export const USAGE_LIMIT = 'usage limit';

/** **When a shut window reopens, in milliseconds** — what every reader of `resetsAt` compares with `Date.now()`
 *  (`harness/quota.ts`). The SDK's type names no unit, and the owner's daemon kept 1791277200 (2026-10-02): seconds,
 *  2026-10-06. Read as milliseconds, a window the vendor shut was over before it began, and no backoff held (row 53).
 *  A time in seconds is below 10^12 until the year 33658, and one in milliseconds above it since 2001. */
const SECONDS_BELOW = 1e12;
const MS = 1000;
const inMs = (at: number): number => (at < SECONDS_BELOW ? at * MS : at);

/** The CLI's `rate_limit_event`, read once for every session that hears one. */
export const planLimitOf = (m: Extract<SDKMessage, { type: 'rate_limit_event' }>): PlanLimit => ({
  status: m.rate_limit_info.status,
  utilization: m.rate_limit_info.utilization ?? null,
  resetsAt: m.rate_limit_info.resetsAt === undefined ? null : inMs(m.rate_limit_info.resetsAt),
  window: m.rate_limit_info.rateLimitType ?? 'unknown',
});

/** **The windows the CLI lists beside the one its signal is about**, each with its share. The SDK's types do not name the
 *  field, so an entry of any other shape is not read. Only the usage card takes these: placing goes by the signal's own. */
const listedSchema = z.object({ unifiedWindows: z.record(z.string(), z.unknown()) });
const windowSchema = z.object({ status: z.enum(['allowed', 'allowed_warning', 'rejected']), utilization: z.number().min(0).max(1), resetsAt: z.number().positive() });
export const planWindowsOf = (info: unknown): { readonly windows?: HeardWindow[] } => {
  const listed = listedSchema.safeParse(info);
  const windows = !listed.success ? [] : Object.entries(listed.data.unifiedWindows).flatMap(([window, value]) => {
    const read = windowSchema.safeParse(value);
    return read.success ? [{ ...read.data, resetsAt: inMs(read.data.resetsAt), window }] : [];
  });
  return windows.length === 0 ? {} : { windows };
};

/** A limit as one session heard it, with the CLI whose plan it is: the same plan, whichever repo's chat heard it. */
type PlanHeard = PlanLimit & { readonly adapter: string; /** The chat's own CLI said it. */ readonly chat?: true; readonly windows?: HeardWindow[] };

const listeners = new Set<(l: PlanHeard) => void>();

export const onPlanLimit = (heard: (l: PlanHeard) => void): (() => void) => {
  listeners.add(heard);
  return () => {
    listeners.delete(heard);
  };
};

/** **The plans whose usage is spent, daemon-wide** (S206): by CLI, when it was heard and the reset its vendor named.
 *  Kept until a call on it is answered again — the chat and the supervisor wait on it (`keys.ts spentHold`). */
const spent = new Map<string, { readonly heardAt: number; readonly resetsAt: number | null; readonly tried?: number }>();

/** That plan's limit as last heard, or null; `until` is its reset, or `QUOTA.unnamedMs` after it was heard where none was
 *  named — then the next call asks again, as a reading with no reset ages out (`core/pressure.ts endsAt`) — or when you
 *  said to try it (`planTry`). */
export const planSpent = (adapter: string): { readonly resetsAt: number | null; readonly until: number } | null => {
  const s = spent.get(adapter);
  return s === undefined ? null : { resetsAt: s.resetsAt, until: s.tried ?? s.resetsAt ?? s.heardAt + QUOTA.unnamedMs };
};

/** **Your word that the plan is open again** (the owner, 2026-10-17 22:01: "its reset now", typed on its card just after
 *  ChatGPT's own reset): its hold lifted, so the next call tries it once — answered, the plan is back (`keys.ts planBack`);
 *  refused, it is held again (`workers/openai-usage.ts`). Kept as heard until then, so that answer is heard as the plan back. */
export const planTry = (adapter: string, now = Date.now()): void => {
  const s = spent.get(adapter);
  if (s !== undefined) spent.set(adapter, { ...s, tried: now });
};

/** Each plan's windows as last heard, for a client that connects after they were said (`index.ts frontAllowance`). */
const said = new Map<string, readonly HeardLimit[]>();
export const planSaid = (adapter: string): readonly HeardLimit[] => said.get(adapter) ?? [];

/** A signal on a plan's window, whoever on that login heard it: the reading starts are paced by is the one clients get. */
export const planTold = (l: Parameters<typeof latestHeard>[1] & Parameters<typeof saysPlan>[0] & { readonly adapter: string }, at: number): void => {
  if (saysPlan(l)) said.set(l.adapter, latestHeard(planSaid(l.adapter), l, at));
};

export const planHeard = (l: PlanHeard): void => {
  planTold(l, Date.now());
  if (l.window === USAGE_LIMIT && l.status === 'rejected') spent.set(l.adapter, { heardAt: Date.now(), resetsAt: l.resetsAt });
  if (l.window === USAGE_LIMIT && l.status === 'allowed') spent.delete(l.adapter);
  for (const heard of [...listeners]) attempt(() => {
    heard(l);
  });
};
