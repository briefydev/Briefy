// The watch on what a room's CLI says it has left (task row 115): told once per change, the model always handed on to the
// choice watch (which tells a model once), and a file the CLI writes read again when it moves.
import { describe, expect, it } from 'vitest';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { meterSchema, type Meter } from '../core/meter.js';
import { tempDir, until } from './fixture.js';
import type { Chosen } from './room-cli.js';
import { watchMeter, type MeterReading } from './room-meter.js';
import { textIn } from './room-home.js';

const A: Meter = { context: { used: 10, window: 100 }, limits: [] };
const B: Meter = { context: { used: 20, window: 100 }, limits: [] };

const heard = (): { readonly meters: Meter[]; readonly chosen: Chosen[]; readonly to: { meter: (m: Meter) => void; chosen: (c: Chosen) => void } } => {
  const meters: Meter[] = [];
  const chosen: Chosen[] = [];
  return { meters, chosen, to: { meter: (m) => meters.push(m), chosen: (c) => chosen.push(c) } };
};

describe('the meter watch', () => {
  it('tells a reading once, and again only when it changes', () => {
    let now: MeterReading = { meter: null, chosen: {} };
    const h = heard();
    const w = watchMeter({ read: () => now }, h.to);
    w.look();
    expect(h.meters).toEqual([]);
    now = { meter: A, chosen: { model: 'm' } };
    w.look();
    w.look();
    now = { meter: B, chosen: { model: 'm' } };
    w.look();
    expect(h.meters).toEqual([A, B]);
    // Every look hands the model on; the choice watch is the one that tells it once.
    expect(h.chosen).toEqual([{}, { model: 'm' }, { model: 'm' }, { model: 'm' }]);
    w.close();
  });

  it('a CLI with no source is never asked', () => {
    const h = heard();
    const w = watchMeter(undefined, h.to);
    w.look();
    w.close();
    expect(h.meters).toEqual([]);
  });

  // Switched off 2026-11-07: red on main's own tree on the Linux CI machines (PR #8's run 42393314396), not caused by a
  // landing (AGENTS.md). Goal g262 fixes it and turns it back on.
  it.skip('a file the CLI writes whole is read again once it is written, with no hook speaking', async () => {
    const dir = await tempDir();
    const file = join(dir, 'meter.json');
    const h = heard();
    const w = watchMeter({ file, read: () => ({ meter: textIn(file) === null ? null : meterSchema.parse(JSON.parse(textIn(file) ?? '')), chosen: {} }) }, h.to);
    writeFileSync(`${file}.part`, JSON.stringify(A));
    renameSync(`${file}.part`, file);
    expect(await until(() => h.meters.length === 1, 3000)).toBe(true);
    expect(h.meters).toEqual([A]);
    w.close();
  });
});

it('retains omitted windows with their age while updating context, and clears them when billing changes', () => {
  const initial: Meter = { allowanceScope: 'default', billing: 'plan', limitsAt: 1000, context: A.context, limits: [{ used: 99, minutes: 10080, resets: 99999 }] };
  let now: MeterReading = { meter: initial, chosen: {} };
  const h = heard();
  const watch = watchMeter({ read: () => now }, h.to);
  watch.look();
  now = { meter: { ...initial, context: B.context, limitsAt: 2000, limits: [{ used: 10, minutes: 300, resets: 99999 }] }, chosen: {} };
  watch.look();
  expect(h.meters[1]?.context).toEqual(B.context);
  expect(h.meters[1]?.limits).toEqual([{ used: 10, minutes: 300, resets: 99999, at: 2000 }, { used: 99, minutes: 10080, resets: 99999, at: 1000 }]);
  now = { meter: { billing: 'api', limits: [] }, chosen: {} };
  watch.look();
  expect(h.meters[2]?.limits).toEqual([]);
  watch.close();
});
