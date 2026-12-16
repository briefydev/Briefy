import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { allResolved, LOOKS, forDisk, fromDisk, movedLine, NEUTRAL_INKS, rampCollisions, resolvedOf, rowsApart, rowWords, STATE_INKS, stateCollisions, stateSpacing, swapAll } from './snapshot.js';
import { ADAPTER_IDS } from '../../../workers/adapter.js';
import { screenIds } from '../../../ui/screens/index.js';
import { paintRow } from '../../../ui/paint/paint.js';

// F-e63 ledger (2026-08-31 audit / plan 25.12): run.ts's e63-{screen}-{theme}-{depth}
// and sets/e63.jsonl's e63-{screen} move to "resolves every screen in every look — both themes, every depth".
// Preserve all 26 selected screens and eight looks, comparing complete recorded paint, not a new capture.
// K9/K10 remain in the retained data as before, outside the old set. Only the duplicate runner/set retire.
const RECORDED_SCREENS = [
  'C1', 'C2', 'C3', 'P1', 'P2', 'P3', 'P4', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7',
  'S8', 'S9', 'S10', 'D1', 'K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8',
];
const snapshot = z.object({
  id: z.string(), theme: z.enum(['clay', 'paper']).default('clay'), depth: z.enum(['truecolor', '256', '16', 'mono']),
  rows: z.array(z.array(z.unknown())),
});
const recorded = readFileSync(new URL('./snapshots.jsonl', import.meta.url), 'utf8').trim().split('\n').map((line) => snapshot.parse(JSON.parse(fromDisk(line))));

describe('snapshot', () => {
  it('resolves every screen in every look — both themes, every depth', () => {
    expect(allResolved()).toHaveLength(screenIds().length * LOOKS.length);
    expect(resolvedOf('not-a-screen', { depth: 'truecolor', theme: 'clay' })).toBeNull();
    for (const id of RECORDED_SCREENS) {
      const wants = recorded.filter((want) => want.id === id);
      expect(wants.map((want) => `${want.theme}/${want.depth}`).sort(), `e63-${id.toLowerCase()}`).toEqual(LOOKS.map((look) => `${look.theme}/${look.depth}`).sort());
      for (const want of wants) {
        const drawn = resolvedOf(id, want);
        expect(drawn?.rows, `e63-${id.toLowerCase()}-${want.theme}-${want.depth}`).toEqual(want.rows);
      }
    }
  });

  // e63-ramp → this case; e63-states → the two existing state-hue/ΔE cases below (T17 row 67).
  // plain≠t2, neutral/state collisions, mono, placeholders and S105 diagnostics all stay independently tested.
  it('finds no ramp collisions in the shipped palette', () => {
    expect(rampCollisions()).toEqual([]);
  });

  it('the regression this eval exists for: plain no longer paints exactly as t2 does', () => {
    for (const look of LOOKS) {
      const plain = paintRow({ surface: 'base', cells: [{ ink: 'plain', text: 'x' }] }, look)[0];
      const t2 = paintRow({ surface: 'base', cells: [{ ink: 't2', text: 'x' }] }, look)[0];
      // Mono paints no colour anywhere by design; every other depth must tell them apart by colour, weight or
      // dimness — 16 colours tells them apart by `dim` alone, which is a real distinction, not a collision.
      if (look.depth !== 'mono') expect([plain?.color, plain?.bold, plain?.dim]).not.toEqual([t2?.color, t2?.bold, t2?.dim]);
    }
  });

  it('does not flag two steps that share a colour but differ by weight (t3/t4 at 16 colours)', () => {
    const t3 = paintRow({ surface: 'base', cells: [{ ink: 't3', text: 'x' }] }, { depth: '16', theme: 'clay' })[0];
    const t4 = paintRow({ surface: 'base', cells: [{ ink: 't4', text: 'x' }] }, { depth: '16', theme: 'clay' })[0];
    expect(t3?.color).toBe(t4?.color);
    expect(t3?.dim).not.toBe(t4?.dim);
    expect(rampCollisions().some((c) => c.look.depth === '16' && new Set([c.a, c.b]).has('t3') && new Set([c.a, c.b]).has('t4'))).toBe(false);
  });

  it('checks every neutral ink against every other, not a fixed pair', () => {
    expect(NEUTRAL_INKS).toEqual(['plain', 't1', 't2', 't3', 't4']);
  });

  it('the five state hues never meet — at sixteen names as much as at truecolor (T17, row 67)', () => {
    expect(STATE_INKS).toEqual(['ok', 'fail', 'busy', 'teal', 'stop']);
    expect(stateCollisions()).toEqual([]);
    const names = (['ok', 'fail', 'busy', 'teal', 'stop'] as const).map((ink) => paintRow({ surface: 'base', cells: [{ ink, text: 'x' }] }, { depth: '16', theme: 'clay' })[0]?.color);
    expect(names).toEqual(['green', 'red', 'yellow', 'cyan', 'magenta']);
  });

  it('measures the closest pair of state inks in ΔE, once per look that names a hue', () => {
    const gaps = stateSpacing();
    expect(gaps.map((g) => `${g.look.theme}/${g.look.depth}`)).toEqual(['clay/truecolor', 'clay/256', 'paper/truecolor', 'paper/256']);
    // Lime idle beside butter working is the tightest pair the dark room holds, and it still reads apart.
    for (const g of gaps) expect(g.deltaE).toBeGreaterThan(30);
    expect(gaps[0]).toMatchObject({ a: 'ok', b: 'busy' });
  });

  it('past nine placeholders, the shorter token no longer corrupts the longer one (R20 review)', () => {
    // {a1} is a substring of {a10}: reversing them in ascending order would replace {a1} first and mangle
    // {a10} into <id-for-a1>0. Eleven synthetic pairs reproduce the shape without needing eleven real adapters.
    const pairs = Array.from({ length: 11 }, (_, i): readonly [string, string] => [`{a${String(i)}}`, `worker-${String(i)}`]);
    const text = 'first: {a1} · tenth: {a10}';
    expect(swapAll(pairs, text)).toBe('first: worker-1 · tenth: worker-10');
  });

  it('mono collapsing plain/t2/t3 to one flat look is the tier\'s own design, not a bug the check misses', () => {
    const flat = (['plain', 't2', 't3'] as const).map((ink) => paintRow({ surface: 'base', cells: [{ ink, text: 'x' }] }, { depth: 'mono', theme: 'clay' })[0]);
    expect(flat.every((s) => s?.color === undefined && s?.bold === undefined && s?.dim === undefined)).toBe(true);
    // rampCollisions still excludes mono deliberately: this triple is not reported, on purpose.
    expect(rampCollisions().some((c) => c.look.depth === 'mono')).toBe(false);
  });

  it('never writes a declared adapter name to disk, and reads it back exactly (R18)', () => {
    // Built from the declared adapter list, not hand-typed: this must never itself carry a vendor word (R18).
    const named = new RegExp(ADAPTER_IDS.join('|'), 'u');
    for (const line of allResolved().map((r) => JSON.stringify(r))) {
      const disk = forDisk(line);
      expect(disk).not.toMatch(named);
      expect(fromDisk(disk)).toBe(line);
    }
  });

  it('a red run names the screen, the row that drifted and the script that re-records it (S105)', () => {
    const recorded = resolvedOf('K3', { depth: 'truecolor', theme: 'clay' })?.rows ?? [];
    expect(recorded.length).toBeGreaterThan(3);
    const drawn = recorded.map((spans, i) => (i === 2 ? [...spans, { text: 'x' }] : spans));
    expect(rowsApart(recorded, recorded)).toEqual([]);
    expect(rowsApart(drawn, recorded)).toEqual([2]);
    expect(rowsApart([...recorded, []], recorded)).toEqual([recorded.length]);
    expect(rowWords([2])).toBe('row 2');
    expect(rowWords([0, 1, 2, 3, 4, 5, 6])).toBe('rows 0, 1, 2, 3, 4, 5 …');
    expect(movedLine(new Map([['K3 row 2', 8]]))).toBe('moved: K3 row 2 (8 looks) — if the change is meant, re-record: bun scripts/e63-record.mts');
    const many = new Map(Array.from({ length: 8 }, (_, i): [string, number] => [`K3 row ${String(i)}`, 1]));
    expect(movedLine(many)).toMatch(/^moved: K3 row 0 \(1 look\), .* K3 row 5 \(1 look\) and 2 more — if the change is meant, re-record: bun scripts\/e63-record\.mts$/u);
  });
});
