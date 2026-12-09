// What a Claude Code room has left, from its own status line (task row 115). `AT_START` is the JSON 2.1.295 handed a
// status line command on this machine at a session's start, before any prompt (2026-10-10), its paths left out;
// `MID_SESSION` adds the fields its docs and its bundle name for after the first answer (code.claude.com/docs/en/statusline).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeMeter, claudeReading, meterStatusLine, theirStatusLine } from './claude-meter.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';

const AT_START = {
  model: { id: 'claude-opus-5-5[1m]', display_name: 'Opus 5.5 (1M context)' },
  version: '2.1.295',
  output_style: { name: 'default' },
  cost: { total_cost_usd: 0, total_duration_ms: 870, total_api_duration_ms: 0, total_lines_added: 0, total_lines_removed: 0 },
  context_window: { total_input_tokens: 0, total_output_tokens: 0, context_window_size: 1_000_000, current_usage: null, used_percentage: null, remaining_percentage: null },
  exceeds_200k_tokens: false,
  fast_mode: false,
  effort: { level: 'xhigh' },
  thinking: { enabled: true },
};

const RESETS_S = 1_791_531_292;
const MID_SESSION = {
  ...AT_START,
  cost: { ...AT_START.cost, total_api_duration_ms: 33_000 },
  context_window: { ...AT_START.context_window, current_usage: { input_tokens: 1200, output_tokens: 300, cache_creation_input_tokens: 4800, cache_read_input_tokens: 70_000 } },
  rate_limits: { five_hour: { used_percentage: 23.5, resets_at: RESETS_S }, seven_day: { used_percentage: 41.2, resets_at: RESETS_S + 400_000 } },
  prompt_cache: { warm: true, caching_observed: true, ttl: '5m', expires_at: RESETS_S - 100, requests: 3, misses: 0, hit_ratio: 0.9 },
};

describe('the JSON the CLI hands its status line, as a meter', () => {
  it('at the session’s start: the window, an empty context, no plan yet, the model and its effort', () => {
    expect(claudeReading(JSON.stringify(AT_START))).toMatchObject({
      meter: { context: { used: 0, window: 1_000_000 }, limits: [], label: 'Opus 5.5 (1M context)' },
      // The window tag is the session log's way too: the row never flips between `…[1m]` and the bare id.
      chosen: { model: 'claude-opus-5-5', effort: 'xhigh' },
    });
  });

  it('after an answer: what the last request carried, both plan windows, the cache', () => {
    const m = claudeReading(JSON.stringify(MID_SESSION)).meter;
    // The CLI's own `used_percentage` sum: input plus everything cached, output left out.
    expect(m?.context).toEqual({ used: 76_000, window: 1_000_000 });
    expect(m?.limits).toEqual([
      { used: 23.5, resets: RESETS_S * 1000, minutes: 300 },
      { used: 41.2, resets: (RESETS_S + 400_000) * 1000, minutes: 10_080 },
    ]);
    expect(m?.cache).toEqual({ until: (RESETS_S - 100) * 1000 });
  });

  it('after a compaction the fill is not known, never zero; a cold cache is cold', () => {
    const compacted = { ...MID_SESSION, context_window: { ...MID_SESSION.context_window, current_usage: null }, prompt_cache: { warm: false, expires_at: null } };
    const m = claudeReading(JSON.stringify(compacted)).meter;
    expect(m?.context).toEqual({ window: 1_000_000 });
    expect(m?.cache).toEqual({ until: null });
  });

  it('on a key billed by the token the CLI names no plan, and no window is made up', () => {
    expect(claudeReading(JSON.stringify({ ...MID_SESSION, rate_limits: { five_hour: null } })).meter?.limits).toEqual([]);
  });

  it('nothing saved, or not its shape, is no reading', () => {
    expect(claudeReading(null)).toEqual({ meter: null, chosen: {} });
    expect(claudeReading('half a {')).toEqual({ meter: null, chosen: {} });
  });
});

describe('the status line a room runs', () => {
  it('yours, from your settings: a command; anything else is none', () => {
    expect(theirStatusLine({ type: 'command', command: '~/bin/line', padding: 1 })).toEqual({ type: 'command', command: '~/bin/line', padding: 1 });
    expect(theirStatusLine({ type: 'command', command: '' })).toBeNull();
    expect(theirStatusLine(undefined)).toBeNull();
  });

  onHost('with none of yours: saves the JSON whole and prints nothing — the footer stays the CLI’s own', async () => {
    const facts = await tempDir();
    const line = meterStatusLine(facts, null);
    expect(line['type']).toBe('command');
    const printed = execFileSync('sh', ['-c', String(line['command'])], { input: `${JSON.stringify(MID_SESSION)}\n`, cwd: facts }).toString();
    expect(printed).toBe('');
    expect(JSON.parse(readFileSync(join(facts, 'meter.json'), 'utf8'))).toEqual(MID_SESSION);
    expect(claudeMeter(facts).read().meter?.context).toEqual({ used: 76_000, window: 1_000_000 });
    expect(claudeMeter(facts).read().meter?.limitsAt).toBeGreaterThan(0);
    expect(claudeMeter(facts).read().meter?.allowanceScope).toBe('default');
  });

  onHost('with yours: the same JSON handed on, your words printed, your other settings kept', async () => {
    const facts = await tempDir();
    const theirs = theirStatusLine({ type: 'command', command: 'cat > "$PWD/theirs.json"; printf "mine"', refreshInterval: 5 });
    const line = meterStatusLine(facts, theirs);
    expect(line['refreshInterval']).toBe(5);
    const printed = execFileSync('sh', ['-c', String(line['command'])], { input: JSON.stringify(AT_START), cwd: facts }).toString();
    expect(printed).toBe('mine');
    expect(JSON.parse(readFileSync(join(facts, 'theirs.json'), 'utf8'))).toEqual(AT_START);
    expect(JSON.parse(readFileSync(join(facts, 'meter.json'), 'utf8'))).toEqual(AT_START);
  });

  onHost('a path with a quote in it is still one path', async () => {
    const facts = join(await tempDir(), "it's here");
    mkdirSync(facts);
    execFileSync('sh', ['-c', String(meterStatusLine(facts, null)['command'])], { input: '{"a":1}' });
    expect(readFileSync(join(facts, 'meter.json'), 'utf8')).toBe('{"a":1}');
  });
});

it('does not mislabel current-context total fields as cumulative session usage', () => {
  const data = { ...MID_SESSION, cost: { ...MID_SESSION.cost, total_cost_usd: 1.25 }, context_window: { ...MID_SESSION.context_window, total_input_tokens: 900000, total_output_tokens: 10000 } };
  expect(claudeReading(JSON.stringify(data)).meter?.totals).toBeUndefined();
  expect(claudeReading(JSON.stringify(data)).meter).toMatchObject({ request: { input: 76000, cached: 70000, output: 300 }, costUsd: 1.25 });
});
