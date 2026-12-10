// The keys sheet (`?`), drawn in the screens' own grammar: a raised header, one rule per place a key applies,
// and a row per binding — the chord in the accent, what it does beside it. The table it reads is the one E31
// presses (ui/keys.ts), and for a task row and the worker view the router's own tables (`keymap-screens.ts
// ROUTED_KEYS`), so the sheet can never promise a key the router does not have.
//
// The chord column is as wide as the widest chord that will fit, and what a key does wraps under it: a row that
// ran past the terminal put the action hard against the chord and cut the sentence (R27 pass).
import { build, padEnd, widest } from '../paint/lay.js';
import { c, widthOf, type Row, type RowHit, type Screen } from '../paint/model.js';
import { groupRule, rightAt } from './parts.js';
import { wrapRuns } from './wrap.js';
import type { Binding } from '../keys.js';

const INDENT = 2;
const GAP = 2;
/** Past this the chord column is stealing the sentence's room; a longer chord takes the whole first line. */
const KEY_MAX = 30;

const bindingRows = (b: Binding, keyWidth: number, width: number): readonly Row[] => {
  const room = Math.max(GAP + GAP, width - INDENT - keyWidth - GAP);
  const [first = [], ...rest] = wrapRuns([c('t2', b.action)], room);
  const under = (line: typeof first): Row => build('base').pad(INDENT + keyWidth + GAP).putAll(line).row();
  // Beside its words, a chord past the column pushed them off the row's end (developer drive, 2026-12-10).
  if (widthOf(b.keys) > keyWidth) return [build('base').pad(INDENT).put('accent', b.keys).row(), ...[first, ...rest].map(under)];
  const head = build('base').pad(INDENT).put('accent', padEnd(b.keys, keyWidth)).pad(GAP);
  for (const cell of first) head.put(cell.ink, cell.text);
  return [head.row(), ...rest.map(under)];
};

/** **What a first day needs** (task row 54; the owner's shorter help, 2026-11-28), in a few words each, above everything
 *  else: send, a new line, stop and quit, the commands, a mention, the way back from a CLI, the Deck, a new task, back,
 *  and this help. Picked out of the table by their keys and their place, so a key the router no longer has drops out of
 *  this group too rather than being promised here — and `Enter` on the board is never said as "send". */
const START_HERE: readonly { readonly keys: string; readonly when: string; readonly says: string }[] = [
  { keys: 'Enter', when: 'input', says: 'send one line — a question, or a task to run' },
  { keys: '\\ Enter · ⇧Enter · ⌥Enter · ^J', when: 'input', says: 'a new line in what you type' },
  { keys: '^C', when: 'always', says: 'stop what runs · twice: quit' },
  { keys: '/', when: 'input', says: 'every command, as a menu — /tour runs the dry run again' },
  { keys: '@path · @5', when: 'input', says: 'mention a file, or a task by its number' },
  { keys: 'click ▸ agents · /drive', when: 'always', says: 'start a CLI of your own to drive here' },
  { keys: '^Q', when: 'always', says: 'back to Briefy from a CLI you drive · again: back to the CLI' },
  { keys: '^Space', when: 'always', says: 'the Deck: commands, tasks and files in one list' },
  { keys: 'F2', when: 'always', says: 'a new task' },
  { keys: 'Esc', when: 'always', says: 'back one level' },
  { keys: '?', when: 'empty input', says: 'this help — a number below opens the rest' },
];

const startHere = (bindings: readonly Binding[]): readonly Binding[] =>
  START_HERE.filter((s) => bindings.some((b) => b.keys === s.keys && b.when === s.when)).map((s) => ({ keys: s.keys, action: s.says, when: 'start here' }));

/** **The surface `?` was pressed on** (UI slice 6a, design 286): the chat, a task row, a card, a worker or a board tab. The
 *  overlay lists that surface's keys and no other's — the footer says none of them any more. */
export type KeysOf = 'chat' | 'row' | 'card' | 'worker' | 'board' | 'changes' | 'review' | 'checks';

/** The places each surface answers to, by their `when` — in `keys.ts BINDINGS` and in the router's own tables
 *  (`keymap-screens.ts ROUTED_KEYS`: `task row`, `worker view`). A filter over those tables, never a second one (R11): a
 *  binding the router loses drops out of every overlay with it. The worker view's `a` is its router's, not `worker
 *  selected`'s, so it is said once. */
const WHEN: Readonly<Record<KeysOf, readonly string[]>> = {
  chat: ['input', 'empty input', 'always'],
  row: ['task row', 'board', 'worker selected', 'cockpit', 'always'],
  card: ['card', 'always'],
  worker: ['worker view', 'cockpit', 'always'],
  board: ['board list', 'board pane', 'always'],
  changes: ['changes pane', 'board pane', 'always'],
  review: ['review pane', 'board pane', 'always'],
  checks: ['checks pane', 'board pane', 'always'],
};

const isBoardHelp = (surface: KeysOf): boolean => WHEN[surface].includes('board pane');

/** The bindings a surface answers to, in the table's own order. */
export const keysFor = (bindings: readonly Binding[], surface: KeysOf): readonly Binding[] => bindings.filter((b) => WHEN[surface].includes(b.when));

/** What the overlay says where a surface has no key at all: a line, never a blank sheet. */
export const NO_KEYS = 'no keys here — esc back';

/** **Where `?`'s sheet stands**: each place's fold where you moved it — absent, its default (`placeOpen`) — and the first
 *  row of its body drawn. Reset each time the sheet opens (`keymap-cockpit.ts keysOpened`). */
export type KeysAt = { readonly folds: Readonly<Record<string, boolean>>; readonly top: number };

/** The places a surface's sheet lists, in the order it numbers them: the pane's own first on a board tab. */
export const placesOf = (bindings: readonly Binding[], surface: KeysOf): readonly string[] => {
  const all = keysFor(bindings, surface);
  return isBoardHelp(surface) ? WHEN[surface].filter((when) => all.some((b) => b.when === when)) : [...new Set(all.map((b) => b.when))];
};

/** **Common keys first, the rest folded** (the owner, 2026-11-28: `?` was a wall of every key, cut at the window's foot).
 *  On the chat, start here is open and every place is folded; on any other surface its own places are open and only the
 *  shared `always` is folded. A digit opens or shuts each place, as the sidebar's `▸ settled` fold does with a click. */
export const placeOpen = (folds: KeysAt['folds'], surface: KeysOf, when: string): boolean => folds[when] ?? (surface !== 'chat' && when !== 'always');

const sheetHead = (said: string, o: { readonly more: boolean; readonly width: number }): Row =>
  rightAt(build('raise').put('plain', ' ').put('t1', 'keys').put('plain', '  ').put('t3', said), [c('t4', o.more ? 'PgDn more · esc back' : 'esc back')], 'raise', o.width);

/** The column a group's rule writes its name at (`parts.ts groupRule`): a folded place's mark stands where an open one's does. */
const RULE_AT = 1;
/** A folded place, as one row: its mark and number in the accent, its name, how many keys it holds. */
const foldedRow = (n: number, when: string, count: number): Row => build('base').pad(RULE_AT).put('accent', `▸ ${String(n)}`).put('plain', '  ').put('t3', when).put('t4', ` · ${String(count)} key${count === 1 ? '' : 's'}`).row();

/** `?`'s sheet for one surface: start here on the chat, then every place numbered — open, under a rule, or folded to a row
 *  — scrolled to `at.top` and held to `height` rows, so nothing the table has is out of reach at any size. */
const surfaceSheet = (bindings: readonly Binding[], width: number, surface: KeysOf, o: { readonly at?: KeysAt | undefined; readonly height?: number | undefined }): Screen => {
  const all = keysFor(bindings, surface);
  const at = o.at ?? { folds: {}, top: 0 };
  const places = placesOf(bindings, surface);
  const first = surface === 'chat' ? startHere(all) : [];
  const open = places.filter((when) => placeOpen(at.folds, surface, when));
  const keyWidth = Math.min(KEY_MAX, widest([...first, ...all.filter((b) => open.includes(b.when))].map((b) => b.keys)));
  const rowsOf = (list: readonly Binding[]): readonly Row[] => list.flatMap((b) => bindingRows(b, keyWidth, width));
  const body = [
    ...(all.length === 0 ? [build('base').pad(INDENT).put('t3', NO_KEYS).row()] : []),
    ...(first.length === 0 ? [] : [groupRule('start here', 't3', width), ...rowsOf(first)]),
    ...places.flatMap((when, i) => (open.includes(when) ? [groupRule(`▾ ${String(i + 1)}  ${when}`, 't3', width), ...rowsOf(all.filter((b) => b.when === when))] : [foldedRow(i + 1, when, all.filter((b) => b.when === when).length)])),
  ];
  const room = o.height === undefined ? body.length : Math.max(1, o.height - 1);
  const top = Math.max(0, Math.min(at.top, body.length - room));
  const said = `${surface} · where each key applies${places.length === 0 ? '' : ` · ${places.length === 1 ? '1' : `1-${String(places.length)}`} opens a group`}`;
  return { id: 'K1', name: 'briefy — keys', rows: [sheetHead(said, { more: top + room < body.length, width }), ...body.slice(top, top + room)] };
};

/** The sheet: with a surface, that surface's keys (the `?` overlay, `surfaceSheet`); without one, start here and then every
 *  key and where it applies, nothing folded (`briefy keys`, which a terminal scrolls). */
export const keysScreen = (bindings: readonly Binding[], width: number, surface?: KeysOf, o: { readonly at?: KeysAt | undefined; readonly height?: number | undefined } = {}): Screen => {
  if (surface !== undefined) return surfaceSheet(bindings, width, surface, o);
  const all = [...startHere(bindings), ...bindings];
  const keyWidth = Math.min(KEY_MAX, widest(all.map((b) => b.keys)));
  return {
    id: 'K1',
    name: 'briefy — keys',
    rows: [sheetHead('start here, then every key and where it applies', { more: false, width }), ...[...new Set(all.map((b) => b.when))].flatMap((when) => [groupRule(when, 't3', width), ...all.filter((b) => b.when === when).flatMap((b) => bindingRows(b, keyWidth, width))])],
  };
};

/** **A hovered row's key, as one glyph in its right margin** (slice 6a): Enter presses the call the pointer rests on
 *  (`BINDINGS`' `Enter on a hovered call`, `keymap-cockpit.ts emptyEnter`). Every other row has no key of its own, and
 *  shows nothing there. */
export const hoverKey = (hit: RowHit | null | undefined): string | null => (hit?.kind === 'call' ? '↵' : null);
