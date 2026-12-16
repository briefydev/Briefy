// The screens spec, compared to what the client actually draws (§4a, E44). The spec's own file is the fixture;
// a screen passes only if every row matches — same surface, same inks, same characters, in order.
//
// Two normalisations before comparing, and neither of them forgives a difference on screen:
//  · adjacent cells in the same ink are one run. Where a span ends inside a colour is not a visible fact.
//  · the vendor's own name is a placeholder in the fixture (R18) and is filled in from the adapter list.
import { z } from 'zod';
import { parseJsonl } from '../../runner.js';
import { isCockpit } from '../../../ui/screens/cockpit.js';
import type { Ink, Row, Surface } from '../../../ui/paint/model.js';

const INK: Readonly<Record<string, Ink>> = {
  plain: 'plain', t1: 't1', t2: 't2', t3: 't3', t4: 't4',
  b: 'accent', acc: 'bar', g: 'ok', r: 'fail', y: 'warn', bz: 'busy', tl: 'teal', p: 'plan', c: 'meter', u: 'you', st: 'stop',
  kw: 'kw', str: 'str', num: 'num', cmt: 'cmt', fn: 'fn', typ: 'typ',
  edge: 'edge', gnd: 'ground', lift: 'lift', rsd: 'raised', shn: 'sheen', trk: 'track', bsd: 'blushed', gli: 'glint', prm: 'planRim', arm: 'askRim', oa: 'onaccent', va: 'vaccent', vd: 'vdim', vw: 'vtext', pr: 'prose',
  h0: 'hue0', h1: 'hue1', h2: 'hue2', h3: 'hue3', h4: 'hue4', h5: 'hue5', sh: 'shell',
};

const SURFACE: Readonly<Record<string, Surface>> = {
  none: 'none', base: 'base', raise: 'raise', sink: 'sink', focus: 'focus', dimbg: 'dim', bad: 'bad', warn: 'warn', good: 'good', spot: 'spot', blush: 'blush',
  pick: 'pick', inspect: 'inspect', menu: 'menu', chip: 'chip', 'menu-pick': 'menu-pick', 'diff-add': 'diff-add', 'diff-del': 'diff-del',
} satisfies Readonly<Record<Exclude<Surface, 'dim'> | 'dimbg', Surface>>;

const specSchema = z.object({
  id: z.string(),
  title: z.string(),
  name: z.string(),
  /** A span's own `bg` is a surface override (17.5): the floor's regions keep their ground on one row. */
  lines: z.array(z.object({ surface: z.string(), spans: z.array(z.object({ t: z.string(), s: z.string(), bg: z.string().optional() })) })),
});

export type Spec = { readonly id: string; readonly title: string; readonly name: string; readonly rows: readonly Row[] };

/** Same ink on the same ground, side by side, is one run: the fixture's span boundaries are HTML, not screen. */
const runs = (r: Row): Row => ({
  surface: r.surface,
  cells: r.cells.reduce<{ ink: Ink; text: string; surface?: Surface }[]>((acc, cell) => {
    const last = acc.at(-1);
    if (last?.ink === cell.ink && last.surface === cell.surface) return [...acc.slice(0, -1), { ...last, text: last.text + cell.text }];
    return [...acc, { ink: cell.ink, text: cell.text, ...(cell.surface === undefined ? {} : { surface: cell.surface }) }];
  }, []),
});

export const loadSpec = async (path: string, adapter: string): Promise<readonly Spec[]> => {
  const parsed = await parseJsonl(path, specSchema);
  return parsed
    .map((s) => ({
      id: s.id,
      title: s.title,
      name: s.name.replaceAll('{a0}', adapter),
      rows: s.lines.map((l) => runs({ surface: SURFACE[l.surface] ?? 'base', cells: l.spans.map((sp) => ({ ink: INK[sp.t] ?? 'plain', text: sp.s.replaceAll('{a0}', adapter), ...(sp.bg === undefined ? {} : { surface: SURFACE[sp.bg] ?? 'base' }) })) })),
    }));
};

/** An ink, with the cell's own ground when it has one: `t2/sink`. */
const inkOf = (c: { readonly ink: Ink; readonly surface?: Surface }): string => (c.surface === undefined ? c.ink : `${c.ink}/${c.surface}`);

const show = (r: Row | undefined): string => (r === undefined ? '(no row)' : `${r.surface}|${r.cells.map((c) => `${inkOf(c)}:${c.text}`).join('')}`);

/** What is on the screen, with the gaps between it collapsed: every glyph, word, number and ink, in order, on
 *  its surface. This is the gate — a screen that differs here differs to a reader. */
/** A hairline is spacing with a colour: how far it runs is layout, and the row says the same thing either way.
 *  Everything that counts — held marks, gauge segments, a sparkline — is left exactly as it is. */
const RULE = /─{2,}/gu;

const words = (r: Row): readonly { readonly ink: Ink; readonly text: string; readonly surface?: Surface }[] =>
  runs(r)
    .cells.map((cell) => ({ ...cell, text: cell.text.replaceAll(RULE, '─').replaceAll(/\s+/gu, ' ').trim() }))
    .filter((cell) => cell.text !== '')
    .reduce<{ ink: Ink; text: string; surface?: Surface }[]>((acc, cell) => {
      const last = acc.at(-1);
      if (last?.ink === cell.ink && last.surface === cell.surface) return [...acc.slice(0, -1), { ...last, text: `${last.text} ${cell.text}` }];
      return [...acc, cell];
    }, []);

const tokens = (r: Row | undefined): string => (r === undefined ? '(no row)' : `${r.surface}|${words(r).map((cell) => `${inkOf(cell)}:${cell.text}`).join(' ')}`);

type Rowwise = (r: Row | undefined) => string;

const rowwise = (spec: Spec, drawn: readonly Row[], form: Rowwise): readonly string[] => {
  const rows = Math.max(spec.rows.length, drawn.length);
  const out: string[] = [];
  for (let i = 0; i < rows; i += 1) {
    const want = spec.rows[i];
    const at = drawn[i];
    const got = at === undefined ? undefined : runs(at);
    if (form(want) !== form(got)) out.push(`${spec.id}:${String(i)}\n    spec ${form(want)}\n    drew ${form(got)}`);
  }
  return out;
};

/** Content and ink: what the screen says, and how each part of it is coloured. Nothing here may differ. */
export const diff = (spec: Spec, drawn: readonly Row[]): readonly string[] => rowwise(spec, drawn, tokens);

/** The same rows compared character for character. The spec is hand-set and its own columns disagree with each
 *  other in a handful of rows; a real layout puts a column where the block's widest cell puts it, so these are
 *  reported rather than gated — and every one of them is listed, never summarised away. */
export const spacing = (spec: Spec, drawn: readonly Row[]): readonly string[] => rowwise(spec, drawn, show);

export const SPEC = 'src/evals/shared/screens/spec.jsonl';
/** How many moved rows the last line names: a check keeps the last 600 characters of what this printed (S105). */
const NAMED = 6;

/** `K3:11` as `K3 row 11`, or a screen's own complaint as it is: the id leads either way. */
export const where = (line: string): string => (line.split('\n')[0] ?? line).replace(/^(\w+):(\d+)$/u, '$1 row $2');
const idOf = (place: string): string => place.split(/[\s:]/u)[0] ?? place;
/** The last line when a screen moved (S105): which screen and row, and what to do when the change is meant — the
 *  cockpit's rows are the renderer's own and re-recorded by script; the rest are hand-set off the Screens page. */
export const movedLine = (moved: readonly string[]): string => {
  const more = moved.length > NAMED ? ` and ${String(moved.length - NAMED)} more` : '';
  const ways = [
    ...(moved.some((m) => isCockpit(idOf(m))) ? ['if the change is meant, re-record: bun scripts/e44-record.mts'] : []),
    ...(moved.some((m) => !isCockpit(idOf(m))) ? [`a hand-set row: change ${SPEC} from the Screens page`] : []),
  ];
  return `moved: ${moved.slice(0, NAMED).join(', ')}${more} — ${ways.join('; ')}`;
};
