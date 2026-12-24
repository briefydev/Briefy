// `/memory` as a surface (pass 4 §2): everything briefy has been told, what each thing is, where it came from,
// and the two keys that act on one — `d` retires it, `w` opens `/why` on it. The grants ride the same screen,
// because an "always" you gave a worker is a thing briefy knows about you in exactly the way a rule is, and the
// audit folds `/grants` and `/revoke` into this modal (step 3 deletes the two commands; this step gives them
// the surface first, so nothing is ever lost between the two).
//
// The rows are the daemon's own `memory.list` and the grants beside it — no second reading of a memory in the
// client (R25). What this file owns is the layout and which row the bar is on.
import { keysFooter, RIGHT, type Hint } from './parts.js';
import { c, p, row, type Row, type Screen } from '../paint/model.js';
import { build, padEnd } from '../paint/lay.js';
import { wrapRuns } from './wrap.js';
import { memoryRef } from '../../memory/rules.js';

const KIND_AT = 9;
const ID_AT = 6;
const BAR = '▸ ';
const NO_BAR = '  ';

/** One thing briefy was told. `kind` is the memory's own word — rule, project, user, feedback, decision. */
type Kept = { readonly id: number; readonly kind: string; readonly text: string; readonly source: string; readonly note: string };
/** One "always" a card was answered with: the tool, exactly what it covers, and until when. */
type Grant = { readonly id: number; readonly tool: string; readonly target: string; readonly state: string; readonly used: number };

export type MemoryView = {
  /** The kind the list is filtered to, or '' for all of them — `/memory rule` is the chord `⌥C` already types. */
  readonly kind: string;
  readonly kept: readonly Kept[];
  /** Which of them the chat does not read while it runs as the person, and why (`memory/view.ts notReadLines`). */
  readonly notRead?: readonly string[];
  readonly grants: readonly Grant[];
  /** The row the keys act on, counted across the memories and then the grants as one list. */
  readonly at: number;
  readonly keys: readonly Hint[];
};

/** Everything the bar can stand on, in the order it is drawn: the memories, then the grants. The two act
 *  differently under `d` — one is retired, one is revoked — so the row has to say which it is (R7: one index,
 *  and this function is what reads it). */
export type Row0 = { readonly kind: 'memory'; readonly id: number } | { readonly kind: 'grant'; readonly id: number };
const walkable = (v: MemoryView): readonly Row0[] => [
  ...v.kept.map((m): Row0 => ({ kind: 'memory', id: m.id })),
  ...v.grants.map((g): Row0 => ({ kind: 'grant', id: g.id })),
];

/** The row `d` and `w` act on, clamped: a list that shrinks under the bar (a memory you just forgot) must not
 *  leave the bar pointing past the end, which is how a key comes to act on nothing at all. */
export const rowAt = (v: MemoryView): Row0 | null => {
  const rows = walkable(v);
  return rows.length === 0 ? null : (rows[Math.max(0, Math.min(rows.length - 1, v.at))] ?? null);
};

/** Where a row's text begins: past the bar, the id and the kind. A wrapped line starts here too. */
const TEXT_AT = BAR.length + ID_AT + KIND_AT;

/** One entry of the walk, whichever list it is in: the bar, the id, the word that says what kind of thing it is,
 *  and what it says. The two lists differ only in that word and in what rides the right margin — writing the
 *  builder twice is how the two came to disagree about their own columns (R7). **The text wraps under itself**:
 *  cut at the margin, "WHEN the app is built and served from dist/, T" was all a rule said (owner, 2026-10-07). */
const walkRows = (o: { readonly on: boolean; readonly id: string; readonly kind: string; readonly text: string; readonly right: string; readonly width: number }): readonly Row[] => {
  const ground = o.on ? 'raise' : 'base';
  const ink = o.on ? 't1' : 't2';
  // Only the first line shares its row with the right margin's words; the lines under it take the whole width, or a
  // grant's URL broke mid-word in the 31 columns the first line has left.
  const first = wrapRuns([c(ink, o.text)], Math.max(MIN_TEXT, o.width - TEXT_AT))[0] ?? [];
  const after = o.text.slice(first.reduce((n, cell) => n + cell.text.length, 0)).trimStart();
  const rest = after === '' ? [] : wrapRuns([c(ink, after)], Math.max(MIN_TEXT, o.width - TEXT_AT));
  const b = build(ground)
    .put(o.on ? 'accent' : 'plain', o.on ? BAR : NO_BAR)
    .put('t4', padEnd(o.id, ID_AT))
    .put('plan', padEnd(o.kind, KIND_AT))
    .putAll(first);
  return [b.row(), ...rest.map((cells) => build(ground).pad(TEXT_AT).putAll(cells).row()), ...(o.right === '' ? [] : [row('base', [p('  '), c('t3', o.right)])])];
};

const keptRows = (m: Kept, o: { readonly on: boolean; readonly width: number }): readonly Row[] => walkRows({ ...o, id: memoryRef(m.id), kind: m.kind, text: m.text, right: '' });

/** The last line of the entry the bar is on: where the fact came from and how long it holds. Only the entry you
 *  are standing on spends a line on it — a list where every row is two rows is half a list. */
const keptNote = (m: Kept): Row => row('base', [p(' '.repeat(BAR.length + ID_AT)), c('t3', `${m.source} · ${m.note}`)]);

const grantRows = (g: Grant, o: { readonly on: boolean; readonly width: number }): readonly Row[] => walkRows({ ...o, id: `#${String(g.id)}`, kind: g.tool, text: g.target, right: `${g.state} · used ${String(g.used)}` });

/** How much of the row the state and the use count keep for themselves at the right margin. */
const MIN_TEXT = 10;

const heading = (text: string): readonly Row[] => [row('base', [p(' ')]), row('base', [p(' '), c('t3', text)])];

/** One drawn row, and which entry of the walk it stands for — `null` for a heading, a note or the footer. **The
 *  screen answers for its own rows** (M1): a pointer that counted headings itself would be a second layout, and
 *  the first one to add a heading would send every click to the row above (R7). */
type Drawn = { readonly row: Row; readonly walk: number | null };
const drawn = (row: Row, walk: number | null = null): Drawn => ({ row, walk });

/** The memory list, and the map from a drawn row to the entry it is. `walk[i]` is the index into `walkable`. */
export type MemoryScreen = Screen & { readonly walk: readonly (number | null)[] };

export const memoryScreen = (v: MemoryView, width = RIGHT): MemoryScreen => {
  const rows = walkable(v);
  const at = rows.length === 0 ? -1 : Math.max(0, Math.min(rows.length - 1, v.at));
  const body: readonly Drawn[] = [
    drawn(build('raise').put('plain', ' ').put('accent', '/memory').put('plain', ' ').put('plan', v.kind === '' ? 'everything' : v.kind).endAt(width, 't3', `${String(v.kept.length)} kept · ${String(v.grants.length)} granted`).row()),
    ...(v.kept.length === 0 && v.grants.length === 0 ? [drawn(row('base', [p(' ')])), drawn(row('base', [p('  '), c('t2', 'nothing kept yet — say "remember …" and it is here')]))] : []),
    ...(v.kept.length === 0 ? [] : heading('what you have told briefy').map((r) => drawn(r))),
    // Every line of an entry answers for it, so a press on a wrapped line walks the bar there too (M1).
    ...v.kept.flatMap((m, i) => [...keptRows(m, { on: i === at, width }).map((r) => drawn(r, i)), ...(i === at ? [drawn(keptNote(m))] : [])]),
    ...(v.notRead ?? []).flatMap((line) => heading(line).map((r) => drawn(r))),
    ...(v.grants.length === 0 ? [] : heading('what a card was answered "always" with').map((r) => drawn(r))),
    ...v.grants.flatMap((g, i) => grantRows(g, { on: v.kept.length + i === at, width }).map((r) => drawn(r, v.kept.length + i))),
    ...keysFooter(v.keys).map((r) => drawn(r)),
  ];
  const wrapped = body.flatMap((d) => wrapRuns(d.row.cells, Math.max(1, width)).map((cells) => ({ row: { ...d.row, cells }, walk: d.walk })));
  return { id: 'S9', name: 'briefy — memory', rows: wrapped.map((d) => d.row), walk: wrapped.map((d) => d.walk) };
};
