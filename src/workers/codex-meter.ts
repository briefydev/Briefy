// **What a Codex room has left, in its own words** (task row 115): after each answer Codex writes a `token_count` line
// into its session file in the room's home — what the request carried, the model's window, and its plan's windows,
// the numbers its own `/status` prints ("If you want to see your remaining limits during an active Codex CLI session,
// you can use /status", learn.chatgpt.com/docs/pricing, read 2026-10-10). No token is in the line (checked on 0.160.0).
// It is read each time one of the room's hooks speaks; a turn's end is always one of them.
//
// A real line, 2026-10-09: `{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":
// {"input_tokens":14468,…},"model_context_window":258400},"rate_limits":{"primary":{"used_percent":7.0,
// "window_minutes":300,"resets_at":1791531292},"secondary":{"used_percent":20.0,"window_minutes":10080,…},…}}}`.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { limitKey, newestLimits, type Limit, type Meter } from '../core/meter.js';
import { attempt } from '../core/result.js';
import { recordOf } from '../core/schema.js';
import { writtenUnderSync } from './jail-written.js';
import { lastOf } from './session-log.js';
import type { MeterReading, MeterSource } from './room-meter.js';

/** The newest rollout in the room's home: the session the room runs now, whatever id Codex gave it — the home is the
 *  room's alone, so nothing else writes there. */
export const newestRollout = (home: string): string | undefined => {
  const files = writtenUnderSync(join(home, 'sessions')).filter((file) => file.endsWith('.jsonl'));
  const dated = files.map((file) => ({ file, at: attempt(() => statSync(file).mtimeMs) })).flatMap((f) => (f.at.ok ? [{ file: f.file, at: f.at.value }] : []));
  return dated.sort((a, b) => b.at - a.at)[0]?.file;
};

const windowSchema = z.object({ used_percent: z.number(), window_minutes: z.number().nullish(), resets_at: z.number().nullish() });
const tokensSchema = z.object({ input_tokens: z.number().nonnegative(), cached_input_tokens: z.number().nonnegative().optional(), output_tokens: z.number().nonnegative().optional(), reasoning_output_tokens: z.number().nonnegative().optional() });
export const countSchema = z.object({
  timestamp: z.string().optional(),
  type: z.literal('event_msg'),
  payload: z.object({
    type: z.literal('token_count'),
    info: z.object({ last_token_usage: tokensSchema, total_token_usage: tokensSchema.optional(), model_context_window: z.number().nullish() }).nullish(),
    rate_limits: z.object({ primary: windowSchema.nullish(), secondary: windowSchema.nullish() }).nullish(),
  }),
});

/** Codex says its times in epoch seconds. */
const MS_PER_S = 1000;
const NATIVE_WINDOWS = 2;
type Count = z.infer<typeof countSchema>['payload'];

/** A plan window as the meter keeps it; one that names no length or no reset is left out rather than guessed. */
const limitOf = (w: z.infer<typeof windowSchema> | null | undefined): readonly Limit[] => {
  const minutes = w?.window_minutes ?? null;
  const resets = w?.resets_at ?? null;
  return w === null || w === undefined || minutes === null || resets === null ? [] : [{ used: w.used_percent, resets: resets * MS_PER_S, minutes }];
};

/** What the last request carried and the model's window, where the line says both. */
const contextIn = (info: Count['info']): Meter['context'] => {
  const window = info?.model_context_window ?? 0;
  return info === null || info === undefined || window <= 0 ? undefined : { used: info.last_token_usage.input_tokens, window };
};

/** The plan's windows, shortest first, where the line says any. */
export const limitsIn = (rates: Count['rate_limits']): readonly Limit[] | undefined => (rates === null || rates === undefined ? undefined : [...limitOf(rates.primary), ...limitOf(rates.secondary)].sort((a, b) => a.minutes - b.minutes));

/** Extra numbers belong to the same request as the context, never a newer limits-only event. */
const detailOf = (info: Count['info'], timestamp: string | undefined): Partial<Meter> => {
  if (info === null || info === undefined) return {};
  const u = info.last_token_usage;
  const total = info.total_token_usage;
  const at = Date.parse(timestamp ?? '');
  return { request: { input: u.input_tokens, output: u.output_tokens, cached: u.cached_input_tokens, reasoning: u.reasoning_output_tokens }, ...(total?.output_tokens === undefined ? {} : { totals: { input: total.input_tokens, output: total.output_tokens } }), ...(Number.isFinite(at) && at >= 0 ? { contextAt: at } : {}) };
};

const timestampOf = (timestamp: string | undefined): number | undefined => {
  const at = Date.parse(timestamp ?? '');
  return Number.isFinite(at) && at >= 0 ? at : undefined;
};

const assembled = (context: Meter['context'], limits: readonly Limit[] | undefined, detail: Partial<Meter>, limitsAt: number | undefined): Meter | null =>
  context === undefined && limits === undefined ? null : { ...detail, source: 'rollout', allowanceState: limits === undefined ? 'unavailable' : 'reported', ...(limitsAt === undefined ? {} : { limitsAt }), ...(context === undefined ? {} : { context }), limits: [...(limits ?? [])] };

/** The newest context and the newest plan windows near the end of the file — a line may carry one without the other. */
export const rolloutMeter = (file: string): Meter | null => {
  let context: Meter['context'];
  const samples: Pick<Meter, 'limits' | 'limitsAt'>[] = [];
  const seen = new Set<string>();
  let limitsAt: number | undefined;
  let detail: Partial<Meter> = {};
  lastOf(file, (line) => {
    const parsed = countSchema.safeParse(recordOf(line));
    if (!parsed.success) return undefined;
    if (context === undefined) {
      const info = parsed.data.payload.info;
      context = contextIn(info);
      if (context !== undefined) {
        detail = detailOf(info, parsed.data.timestamp);
      }
    }
    const limits = limitsIn(parsed.data.payload.rate_limits);
    if (limits !== undefined) {
      const at = timestampOf(parsed.data.timestamp);
      limitsAt ??= at;
      samples.push({ limits: [...limits], ...(at === undefined ? {} : { limitsAt: at }) });
      for (const limit of limits) seen.add(limitKey(limit));
    }
    return context !== undefined && seen.size >= NATIVE_WINDOWS ? true : undefined;
  });
  return assembled(context, samples.length === 0 ? undefined : newestLimits([...samples].reverse()), detail, limitsAt);
};

/** The room's source: the newest rollout, read when a hook speaks. Its model is the choice watch's, off `turn_context`. */
export const codexMeter = (home: string, o: { /** It runs on a provider of the user's, whose use is not the plan's. */ readonly apart?: true; readonly billing?: Meter['billing'] | (() => Meter['billing']) } = {}): MeterSource => ({
  read: (): MeterReading => {
    const file = newestRollout(home);
    const meter = file === undefined ? null : rolloutMeter(file);
    if (meter === null) return { meter: null, chosen: {} };
    const billing = typeof o.billing === 'function' ? o.billing() : o.billing;
    return { meter: { ...meter, ...(billing === undefined ? {} : { billing }), ...(billing === 'api' || o.apart === true ? {} : { allowanceScope: 'default' }) }, chosen: {} };
  },
});
