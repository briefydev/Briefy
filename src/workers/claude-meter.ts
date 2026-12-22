// **What a Claude Code room has left, in its own words** (task row 115): the CLI runs a status line command with the
// session's JSON on stdin — its documented way to hand a script the context window, the plan's 5-hour and 7-day
// windows and the prompt cache (code.claude.com/docs/en/statusline, read 2026-10-10) — at the session's start, after
// each assistant message, on a compaction, a model or mode change, a window's reset and the cache's expiry. No login
// and no token is in it: Briefy saves the JSON into the room's facts folder and reads it back (`room-meter.ts`).
//
// Your own status line keeps its place: the command hands the same JSON on to yours, and its words are the ones drawn.
// With none of yours it prints nothing, and the CLI's footer is what it was — measured on 2.1.295, no prompt sent:
// `⏵⏵ auto mode on (shift+tab to cycle) · ← for agents` with the empty command and without it.
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { z } from 'zod';
import { FIVE_HOURS, ONE_WEEK, type Limit, type Meter } from '../core/meter.js';
import { recordOf } from '../core/schema.js';
import { attempt } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { writtenText } from './jail-written.js';
import type { Chosen } from './room-cli.js';
import type { MeterReading, MeterSource } from './room-meter.js';

/** The file in the facts folder the status line saves the JSON to, whole: written beside it and renamed over it. */
const METER_FILE = 'meter.json';

const usageSchema = z.object({ input_tokens: z.number().default(0), cache_creation_input_tokens: z.number().default(0), cache_read_input_tokens: z.number().default(0), output_tokens: z.number().nonnegative().optional() });
const windowSchema = z.object({ used_percentage: z.number(), resets_at: z.number() });

/** The fields read, each optional — a field a later CLI stops sending is a row the card leaves out, never a crash. */
const statusSchema = z.object({
  model: z.object({ id: z.string().default(''), display_name: z.string().default('') }).optional(),
  effort: z.object({ level: z.string() }).optional(),
  context_window: z.object({ context_window_size: z.number().nullish(), current_usage: usageSchema.nullish(), total_input_tokens: z.number().nonnegative().optional(), total_output_tokens: z.number().nonnegative().optional() }).optional(),
  cost: z.object({ total_api_duration_ms: z.number().default(0), total_cost_usd: z.number().nonnegative().optional() }).optional(),
  rate_limits: z.object({ five_hour: windowSchema.nullish(), seven_day: windowSchema.nullish() }).nullish(),
  prompt_cache: z.object({ warm: z.boolean(), expires_at: z.number().nullable() }).nullish(),
});
type Status = z.infer<typeof statusSchema>;

/** A status line setting as your own settings have it: a command, with whatever else you set beside it. */
const theirsSchema = z.looseObject({ type: z.literal('command'), command: z.string().min(1) });
type Theirs = z.infer<typeof theirsSchema>;

/** Your own status line, from the settings the room copied in (`own-config.ts`), or null where you have none. */
export const theirStatusLine = (setting: unknown): Theirs | null => {
  const parsed = theirsSchema.safeParse(setting);
  return parsed.success ? parsed.data : null;
};

/** The room's status line setting: the JSON saved whole into `facts`, then handed on to yours, whose `padding` and
 *  `refreshInterval` it keeps. `$(cat)` drops the JSON's trailing newline; yours is given it back. */
export const meterStatusLine = (facts: string, theirs: Theirs | null): Readonly<Record<string, unknown>> => {
  const file = join(facts, METER_FILE);
  const part = `${file}.part`;
  const save = `in=$(cat); printf '%s' "$in" > ${quoted(part)} && mv -f ${quoted(part)} ${quoted(file)}`;
  return { ...theirs, type: 'command', command: theirs === null ? save : `${save}; printf '%s\\n' "$in" | sh -c ${quoted(theirs.command)}` };
};

/** The CLI says its times in epoch seconds. */
const MS_PER_S = 1000;

/** One of the plan's windows: its share used, when it resets, and how long it is. */
const limitOf = (w: z.infer<typeof windowSchema> | null | undefined, minutes: number): readonly Limit[] => (w === null || w === undefined ? [] : [{ used: w.used_percentage, resets: w.resets_at * MS_PER_S, minutes }]);

/** What the last request carried — input plus everything cached, the CLI's own `used_percentage` sum; no request yet is
 *  none; since a compaction, not known. */
const usedOf = (s: Status): number | undefined => {
  const u = s.context_window?.current_usage ?? null;
  if (u !== null) return u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
  return (s.cost?.total_api_duration_ms ?? 0) === 0 ? 0 : undefined;
};

/** The window and its fill, where the CLI named a window. */
const contextOf = (s: Status): Meter['context'] => {
  const size = s.context_window?.context_window_size ?? 0;
  if (size <= 0) return undefined;
  const used = usedOf(s);
  return used === undefined ? { window: size } : { used, window: size };
};

/** The cache: warm until its expiry, or cold — absent until the session's first answer, when the CLI says nothing. */
const cacheOf = (s: Status): Meter['cache'] => {
  const cache = s.prompt_cache ?? null;
  if (cache === null) return undefined;
  return { until: cache.warm && cache.expires_at !== null ? cache.expires_at * MS_PER_S : null };
};

/** The model as the rest of the room names it: its id without the window tag (`claude-opus-5-5[1m]` → `claude-opus-5-5`),
 *  as its session log does (`session-log.ts lastChosen`), so the two never take turns on the row. */
const chosenOf = (s: Status): Chosen => {
  const id = s.model?.id ?? '';
  const tag = id.endsWith(']') ? id.lastIndexOf('[') : -1;
  const model = tag > 0 ? id.slice(0, tag) : id;
  return { ...(model === '' ? {} : { model }), ...(s.effort === undefined ? {} : { effort: s.effort.level }) };
};

/** Last-request counts are independent of cumulative session totals. */
const requestOf = (u: z.infer<typeof usageSchema> | null | undefined): Partial<Meter> => u === null || u === undefined ? {} : { request: { input: u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens, cached: u.cache_read_input_tokens, ...(u.output_tokens === undefined ? {} : { output: u.output_tokens }) } };
const detailsOf = (s: Status): Partial<Meter> => {
  // Installed 2.1.296 Q1e builds total_* from the last response; these are not session totals.
  return { ...requestOf(s.context_window?.current_usage), ...(s.cost?.total_cost_usd === undefined ? {} : { costUsd: s.cost.total_cost_usd }) };
};

/** The session's JSON as a meter. */
const allowanceStateOf = (s: Status, limits: readonly Limit[]): Meter['allowanceState'] =>
  limits.length > 0 ? 'reported' : (s.cost?.total_api_duration_ms ?? 0) === 0 ? 'awaiting' : 'unavailable';

const meterOf = (s: Status): Meter => {
  const context = contextOf(s);
  const cache = cacheOf(s);
  const label = s.model?.display_name ?? '';
  const limits = [...limitOf(s.rate_limits?.five_hour, FIVE_HOURS), ...limitOf(s.rate_limits?.seven_day, ONE_WEEK)];
  const allowanceState = allowanceStateOf(s, limits);
  return { ...detailsOf(s), source: 'statusline', allowanceState, ...(context === undefined ? {} : { context }), limits, ...(cache === undefined ? {} : { cache }), ...(label === '' ? {} : { label }) };
};

/** One saved JSON as a reading, or none where it is missing or not the CLI's shape. */
export const claudeReading = (text: string | null): MeterReading => {
  const parsed = statusSchema.safeParse(text === null ? null : recordOf(text));
  return parsed.success ? { meter: meterOf(parsed.data), chosen: chosenOf(parsed.data) } : { meter: null, chosen: {} };
};

/** The room's source: the saved JSON, watched. */
export const claudeMeter = (facts: string): MeterSource => {
  const file = join(facts, METER_FILE);
  return { file, read: () => {
    const read = attempt(() => {
      const at = statSync(file).mtimeMs;
      const reading = claudeReading(writtenText(file));
      return reading.meter === null ? reading : { ...reading, meter: { ...reading.meter, limits: reading.meter.limits.map((limit) => ({ ...limit, at })), limitsAt: at, allowanceScope: 'default' } };
    });
    return read.ok ? read.value : { meter: null, chosen: {} };
  } };
};
