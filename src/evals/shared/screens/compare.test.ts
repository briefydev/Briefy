import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diff, loadSpec, movedLine, SPEC, where, type Spec } from './compare.js';
import type { Row, Surface } from '../../../ui/paint/model.js';

const row = (text: string): Row => ({ surface: 'base', cells: [{ ink: 'plain', text }] });
const spec = (id: string): Spec => ({ id, title: id, name: id, rows: [row('one'), row('two'), row('three')] });

describe('a moved screen row, as the last line of a red E44 run (S105)', () => {
  it('keeps recorded board grounds on rows and span overrides when comparing', async () => {
    const dir = await mkdtemp(join(process.cwd(), 'e44-surfaces-'));
    try {
      const path = join(dir, 'spec.jsonl');
      const surfaces = ['pick', 'inspect', 'menu', 'chip', 'menu-pick', 'diff-add', 'diff-del'] as const satisfies readonly Surface[];
      await writeFile(path, JSON.stringify({
        id: 'K3', title: 'board grounds', name: 'board',
        lines: surfaces.map((surface) => ({ surface, spans: [{ t: 't1', s: surface, bg: surface }] })),
      }));
      const loaded = await loadSpec(path, '');
      const recorded = loaded[0];
      expect(recorded?.rows.map((r) => r.surface)).toEqual(surfaces);
      expect(recorded?.rows.map((r) => r.cells[0]?.surface)).toEqual(surfaces);
      if (recorded === undefined) return;
      for (let i = 0; i < surfaces.length; i += 1) {
        const changed = recorded.rows.map((r, at) => at === i ? { ...r, surface: 'base' as const } : r);
        expect(diff(recorded, changed).map(where)).toEqual([`K3 row ${String(i)}`]);
        const changedSpan = recorded.rows.map((r, at) => at === i ? { ...r, cells: r.cells.map((cell) => ({ ...cell, surface: 'base' as const })) } : r);
        expect(diff(recorded, changedSpan).map(where)).toEqual([`K3 row ${String(i)}`]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('names the screen and the row that moved, and only that row', () => {
    const bad = diff(spec('K3'), [row('one'), row('2'), row('three')]);
    expect(bad.map(where)).toEqual(['K3 row 1']);
    expect(diff(spec('K3'), [row('one'), row('two')]).map(where)).toEqual(['K3 row 2']);
    expect(where('K9: not drawn by any renderer')).toBe('K9: not drawn by any renderer');
  });

  it('says to re-record by script for a cockpit row, and to edit the spec for a hand-set one', () => {
    expect(movedLine(['K3 row 1'])).toBe('moved: K3 row 1 — if the change is meant, re-record: bun scripts/e44-record.mts');
    expect(movedLine(['S2 row 4'])).toBe(`moved: S2 row 4 — a hand-set row: change ${SPEC} from the Screens page`);
    expect(movedLine(['K3 row 1', 'S2 row 4'])).toContain('bun scripts/e44-record.mts; a hand-set row');
  });

  it('names six rows and counts the rest, so the screen and the script stay inside a check’s last 600 characters', () => {
    const line = movedLine(Array.from({ length: 9 }, (_, i) => `K3 row ${String(i)}`));
    expect(line).toBe('moved: K3 row 0, K3 row 1, K3 row 2, K3 row 3, K3 row 4, K3 row 5 and 3 more — if the change is meant, re-record: bun scripts/e44-record.mts');
  });
});
