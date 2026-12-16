// E44's floor rows (plan.md section 12, 31.13): regenerate the L* records of src/evals/shared/screens/spec.jsonl from the
// current renderers. Run by hand after a deliberate change to the floor — never by the eval itself, since a
// script that could rewrite its own gate is not a gate.
//   bun scripts/e44-record.mts
//
// It rewrites ONLY the floor's ids. C1-C3, P1-P4, S1-S10 and D1 stay hand-set from the Briefy Screens page and
// E44 stays a real gate for them. The floor's rows are different in kind: section 12 states that the spec rows
// and the page's rows are generated from one renderer output, so the fixture, the page and the client cannot
// disagree — and the four L records are ~1,300 spans that no hand can keep true across a re-shape.
//
// The vendor's own name is masked back to `{a0}` before writing (R18), the same convention `loadSpec` reads.
import { readFile, writeFile } from 'node:fs/promises';
import { ADAPTER } from '../src/ui/screens/adapter.js';
import { isCockpit } from '../src/ui/screens/cockpit.js';

/** The ids this script owns: the cockpit's, drawn by a renderer rather than set by hand off the screens page. */
const generated = (id: string): boolean => isCockpit(id);
import { screenIds, screenOf } from '../src/ui/screens/index.js';
import type { Cell, Ink, Row, Surface } from '../src/ui/paint/model.js';

const PATH = 'src/evals/shared/screens/spec.jsonl';

/** The spec's own ink tokens, the inverse of `compare.ts`'s INK. */
const TOKEN: Readonly<Record<Ink, string>> = {
  plain: 'plain', t1: 't1', t2: 't2', prose: 'pr', t3: 't3', t4: 't4',
  accent: 'b', bar: 'acc', ok: 'g', fail: 'r', warn: 'y', busy: 'bz', teal: 'tl', plan: 'p', meter: 'c', you: 'u', stop: 'st',
  kw: 'kw', str: 'str', num: 'num', cmt: 'cmt', fn: 'fn', typ: 'typ',
  edge: 'edge', ground: 'gnd', lift: 'lift', raised: 'rsd', sheen: 'shn', track: 'trk', blushed: 'bsd', glint: 'gli', planRim: 'prm', askRim: 'arm', onaccent: 'oa', vaccent: 'va', vdim: 'vd', vtext: 'vw',
  hue0: 'h0', hue1: 'h1', hue2: 'h2', hue3: 'h3', hue4: 'h4', hue5: 'h5', shell: 'sh',
};

/** The spec's own surface tokens, the inverse of `compare.ts`'s SURFACE. */
const GROUND: Readonly<Record<Surface, string>> = {
  none: 'none', base: 'base', raise: 'raise', sink: 'sink', focus: 'focus', dim: 'dimbg', bad: 'bad', warn: 'warn', good: 'good', spot: 'spot', blush: 'blush',
  pick: 'pick', inspect: 'inspect', menu: 'menu', chip: 'chip', 'menu-pick': 'menu-pick', 'diff-add': 'diff-add', 'diff-del': 'diff-del',
};

const mask = (text: string): string => (ADAPTER === '' ? text : text.replaceAll(ADAPTER, '{a0}'));

const spanOf = (cell: Cell): Record<string, string> => ({
  t: TOKEN[cell.ink],
  s: mask(cell.text),
  ...(cell.surface === undefined ? {} : { bg: GROUND[cell.surface] }),
});

const lineOf = (row: Row): Record<string, unknown> => ({ surface: GROUND[row.surface], spans: row.cells.map(spanOf) });

const text = await readFile(PATH, 'utf8');
const lines = text.split('\n').filter((line) => line.trim() !== '');

let moved = 0;
// A record this script does not own is passed through byte for byte: only the floor's rows are ours to rewrite.
const out = lines.map((line) => {
  const record = JSON.parse(line) as Record<string, unknown>;
  const id = String(record['id']);
  if (!generated(id)) return line;
  const screen = screenOf(id);
  if (screen === null) throw new Error(`${id} is a floor id with no renderer`);
  moved += 1;
  // `title` stays the page's own words; the name and every row come from the renderer.
  return JSON.stringify({ ...record, name: mask(screen.name), lines: screen.rows.map(lineOf) });
});

// A floor screen the registry draws and the fixture has never seen is appended, so a new id is one edit here
// rather than a hand-written record — and E44's own "drawn, but not in the spec" line stops being a silent pass.
const seen = new Set(lines.map((line) => String((JSON.parse(line) as Record<string, unknown>)['id'])));
const added = screenIds().filter((id) => generated(id) && !seen.has(id));
for (const id of added) {
  const screen = screenOf(id);
  if (screen === null) continue;
  out.push(JSON.stringify({ id, title: mask(screen.name), name: mask(screen.name), lines: screen.rows.map(lineOf) }));
}

await writeFile(PATH, `${out.join('\n')}\n`, 'utf8');
console.log(`rewrote ${moved} floor records of ${lines.length}${added.length === 0 ? '' : `, added ${added.join(', ')}`} in ${PATH}`);
