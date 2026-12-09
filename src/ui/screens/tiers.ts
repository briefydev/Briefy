// D1 — the same row, four ways (§4a). Every terminal is first-class: no tier loses a function, only pixels. The
// state, the progress and the spend survive to the last line; what degrades is density and delight.
import { GLYPH } from '../../core/glyphs.js';
import type { Depth } from '../caps.js';
import { build } from '../paint/lay.js';
import { burn, burnBlocks, gauge, gaugeBlocks, levels, percent } from '../paint/meters.js';
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';

const METER_CELLS = 8;
const GAP = 3;

export type Tiered = {
  readonly id: string;
  readonly brief: string;
  readonly state: string;
  readonly glyph: string;
  readonly ascii: string;
  readonly context: number;
  readonly burn: readonly number[];
  readonly spend: string;
};

const split = (drawn: string, off: string): readonly [string, string] => {
  const on = drawn.replaceAll(off, '');
  return [on, drawn.slice(on.length)];
};

/** Truecolor: surfaces, braille, a segmented gauge — everything the cell can carry. */
const richRow = (v: Tiered, surface: 'focus' | 'raise'): Row => {
  const [on, rest] = split(gauge(v.context, METER_CELLS), '▱');
  const braille = surface === 'focus';
  const b = build(surface).put('plain', ' ');
  // The mark and the word are the state's (working, so `busy` — T17); the gauge is the accent's.
  const lead = braille ? b.put('bar', '▌').put('busy', v.glyph) : b.put('busy', `>${v.glyph}`);
  const meters = braille ? [c('meter', burn(v.burn)), p('  '), c('accent', on), c('t4', rest)] : [c('meter', burnBlocks(v.burn)), p('  '), ...blocks(v.context)];
  return row(surface, [
    ...lead.put('plain', ' ').put('t1', `#${v.id}`).put('plain', ' ').put('t2', v.brief).pad(GAP).row().cells,
    ...meters,
    p(' '),
    c('t2', percent(v.context)),
    p('  '),
    c('t2', v.spend),
  ]);
};

const blocks = (context: number): readonly Cell[] => {
  const [on, rest] = split(gaugeBlocks(context, METER_CELLS), '─');
  return [c('accent', on), c('t4', rest)];
};

/** Sixteen colours: no surfaces at all. The glyph degrades to ASCII and the state says its own name. */
const plainRow = (v: Tiered): Row =>
  build('base')
    .put('plain', ' ')
    .put('busy', `>${v.ascii}`)
    .put('plain', ' ')
    .put('t1', `#${v.id}`)
    .put('plain', ' ')
    .put('t2', v.brief)
    .pad(GAP)
    .put('busy', v.state)
    .pad(GAP)
    .put('t2', `${percent(v.context)} ctx`)
    .pad(GAP + GAP + 1)
    .put('t2', v.spend)
    .row();

/** Monochrome: one ink, every fact still present. */
const monoRow = (v: Tiered): Row =>
  row('base', [p(' '), c('t2', `>${v.ascii} #${v.id} ${v.brief}${' '.repeat(GAP)}${v.state}${' '.repeat(GAP)}${percent(v.context)} ctx${' '.repeat(GAP + GAP + 1)}${v.spend}`)]);

const CAPTIONS: Readonly<Record<Depth, string>> = {
  truecolor: 'truecolor · braille · surfaces',
  '256': '256 colour · blocks instead of braille',
  '16': '16 colour · no surfaces, glyph and word carry the state',
  mono: 'monochrome · every fact still present',
};

const caption = (depth: Depth): Row => row('base', [c('t4', CAPTIONS[depth])]);

const rowAt = (v: Tiered, depth: Depth): Row => {
  switch (depth) {
    case 'truecolor':
      return richRow(v, 'focus');
    case '256':
      return richRow(v, 'raise');
    case '16':
      return plainRow(v);
    case 'mono':
      return monoRow(v);
  }
};

const DEPTHS: readonly Depth[] = ['truecolor', '256', '16', 'mono'];

export const tiersScreen = (v: Tiered): Screen => ({
  id: 'D1',
  name: 'the same task, four capability tiers',
  rows: DEPTHS.flatMap((depth, i) => [...(i === 0 ? [] : [row('base', [p(' ')])]), caption(depth), rowAt(v, depth)]),
});

const CONTEXT = 0.18;
/** Six samples, densest last: what the task has been burning while it ran. */
const BURN_SAMPLES = '013456';

export const TIERS_DEMO: Tiered = {
  id: '14',
  brief: 'table tests for the parser',
  state: 'working',
  glyph: GLYPH.working,
  ascii: 'o',
  context: CONTEXT,
  burn: levels(BURN_SAMPLES),
  spend: '$0.02',
};
