// What a Codex room has left, from its own session file (task row 115). `COUNT` is a `token_count` line Codex 0.160.0
// wrote on this machine (2026-10-09), whole; the others are the same line with a part gone, as Codex writes them too.
import { describe, expect, it } from 'vitest';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { codexMeter, newestRollout, rolloutMeter } from './codex-meter.js';
import { tempDir } from './fixture.js';

const COUNT = '{"timestamp":"2026-10-09T07:18:40.728Z","ordinal":13,"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":14468,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0,"total_tokens":14473},"last_token_usage":{"input_tokens":14468,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":5,"reasoning_output_tokens":0,"total_tokens":14473},"model_context_window":258400},"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":7.0,"window_minutes":300,"resets_at":1791531292},"secondary":{"used_percent":20.0,"window_minutes":10080,"resets_at":1791951079},"credits":{"has_credits":false,"unlimited":false,"balance":"0E-10"},"individual_limit":null,"spend_control_reached":null,"plan_type":"plus","rate_limit_reached_type":null}}}';
const parsed = z.looseObject({ payload: z.record(z.string(), z.unknown()) }).parse(JSON.parse(COUNT));
const without = (key: string): string => JSON.stringify({ ...parsed, payload: { ...parsed.payload, [key]: null } });
const OTHER = '{"timestamp":"2026-10-09T07:18:41.000Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[]}}';

const rollout = async (lines: readonly string[]): Promise<string> => {
  const file = join(await tempDir(), 'rollout.jsonl');
  writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
};

describe('the newest token_count near the end of the session file', () => {
  it('what the last request carried, the model’s window, and both plan windows', async () => {
    expect(rolloutMeter(await rollout([COUNT, OTHER]))).toMatchObject({
      context: { used: 14_468, window: 258_400 },
      limits: [
        { used: 7, resets: 1_791_531_292_000, minutes: 300 },
        { used: 20, resets: 1_791_951_079_000, minutes: 10_080 },
      ],
    });
  });

  it('a line with its context and no plan takes the plan from an older one, and the other way round', async () => {
    const newer = without('rate_limits').replace('"last_token_usage":{"input_tokens":14468', '"last_token_usage":{"input_tokens":30000');
    expect(rolloutMeter(await rollout([COUNT, newer]))?.context).toEqual({ used: 30_000, window: 258_400 });
    expect(rolloutMeter(await rollout([COUNT, newer]))?.limits).toHaveLength(2);
    expect(rolloutMeter(await rollout([COUNT, without('info')]))?.context).toEqual({ used: 14_468, window: 258_400 });
  });

  it('a window with no length or no reset is left out, never guessed', async () => {
    const odd = COUNT.replace('"window_minutes":300,', '');
    expect(rolloutMeter(await rollout([odd]))?.limits).toMatchObject([{ used: 20, resets: 1_791_951_079_000, minutes: 10_080 }]);
  });

  it('a file with no token_count says nothing', async () => {
    expect(rolloutMeter(await rollout([OTHER]))).toBeNull();
  });
});

describe('the room’s source', () => {
  it('reads the newest rollout in the room’s home, whatever its day folder', async () => {
    const home = await tempDir();
    const day = join(home, 'sessions', '2026', '10', '09');
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-old.jsonl'), `${without('info')}\n`);
    writeFileSync(join(day, 'rollout-new.jsonl'), `${COUNT}\n`);
    const past = new Date(Date.now() - 60_000);
    utimesSync(join(day, 'rollout-old.jsonl'), past, past);
    expect(newestRollout(home)).toBe(join(day, 'rollout-new.jsonl'));
    const read = codexMeter(home).read();
    expect([read.meter?.context, read.chosen]).toEqual([{ used: 14_468, window: 258_400 }, {}]);
  });

  it('a room whose Codex has written nothing yet has nothing to say', async () => {
    expect(codexMeter(await tempDir()).read()).toEqual({ meter: null, chosen: {} });
  });
});

it('keeps the last-request breakdown, session totals and measurement time', async () => {
  expect(rolloutMeter(await rollout([COUNT]))).toMatchObject({ request: { input: 14468, cached: 0, output: 5, reasoning: 0 }, totals: { input: 14468, output: 5 }, contextAt: Date.parse('2026-10-09T07:18:40.728Z') });
});

it('timestamps allowance independently of a newer request without allowance telemetry', async () => {
  const later = without('rate_limits').replace('2026-10-09T07:18:40.728Z', '2026-10-09T08:00:00.000Z');
  const meter = rolloutMeter(await rollout([COUNT, later]));
  expect(meter?.limitsAt).toBe(Date.parse('2026-10-09T07:18:40.728Z'));
  expect(meter?.contextAt).toBe(Date.parse('2026-10-09T08:00:00.000Z'));
});

it('keeps per-room API billing, and a provider of the user’s, separate from the default connection', async () => {
  const home = await populatedHome();
  expect(codexMeter(home).read().meter?.allowanceScope).toBe('default');
  const own = codexMeter(home, { billing: 'api' }).read().meter;
  expect(own?.billing).toBe('api');
  expect(own?.allowanceScope).toBeUndefined();
  const apart = codexMeter(home, { apart: true }).read().meter;
  expect([apart?.source, apart?.billing, apart?.allowanceScope]).toEqual(['rollout', undefined, undefined]);
});

it('retains weekly allowance when a newer record updates only the short window', async () => {
  const partial = COUNT.replace('2026-10-09T07:18:40.728Z', '2026-10-09T08:00:00.000Z').replace('"used_percent":7.0', '"used_percent":12.0').replace(/"secondary":\{[^}]+\}/u, '"secondary":null');
  expect(rolloutMeter(await rollout([COUNT, partial]))?.limits).toMatchObject([
    { used: 12, minutes: 300, at: Date.parse('2026-10-09T08:00:00.000Z') },
    { used: 20, minutes: 10080, at: Date.parse('2026-10-09T07:18:40.728Z') },
  ]);
});

it('rechecks default billing when the held connection changes while the room stays open', async () => {
  const home = await populatedHome();
  let billing: 'api' | 'plan' = 'api';
  const source = codexMeter(home, { billing: () => billing });
  expect(source.read().meter).toMatchObject({ billing: 'api' });
  expect(source.read().meter?.allowanceScope).toBeUndefined();
  billing = 'plan';
  expect(source.read().meter).toMatchObject({ billing: 'plan', allowanceScope: 'default' });
});

it('prefers the newest log record when observation timestamps are omitted', async () => {
  const undated = COUNT.replace(/"timestamp":"[^"]+",/u, '');
  const newer = undated.replace('"used_percent":7.0', '"used_percent":12.0').replace(/"secondary":\{[^}]+\}/u, '"secondary":null');
  expect(rolloutMeter(await rollout([undated, newer]))?.limits).toMatchObject([{ used: 12, minutes: 300 }, { used: 20, minutes: 10080 }]);
});

const populatedHome = async (): Promise<string> => {
  const home = await tempDir();
  mkdirSync(join(home, 'sessions'));
  writeFileSync(join(home, 'sessions', 'rollout.jsonl'), `${COUNT}\n`);
  return home;
};
