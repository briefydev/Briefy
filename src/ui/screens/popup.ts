// The popup engine (§4a P1–P4): one matcher, one set of keys, one frame, five sigils. Drawn inline above the
// composer — never a floating window — so scrollback and a screen reader keep working.
//
// A popup does not know what is behind it: the client hands it the room, and the room is repainted one value
// darker while it is open.
import { c, p, row, type Cell, type Row, type Screen } from '../paint/model.js';
import { build } from '../paint/lay.js';
import { callRows } from './chat.js';
import { DIAL_MARK } from '../../harness/modes.js';
import { gateScreen, GATE_DEMO } from './gate.js';
import { taskRow, WORKING_TASK } from './tasks.js';
import { composer, dimmed, RIGHT, widthOr } from './parts.js';

/** Where an item's own text starts, clear of the focus bar. */
const ITEM_AT = 4;
const BAR_AT = 3;
/** `|` alternates: outside a pair is unlit, inside it is lit. */
const PAIR = 2;

export type Item = {
  /** The name, already lit: the matcher returns the positions and the picker inks them. */
  readonly name: readonly Cell[];
  readonly detail: string;
  /** A fact in the right-hand column — a size, a date, a count. */
  readonly right: string;
};

export type Popup = {
  readonly id: string;
  readonly name: string;
  /** The room behind the popup, which will be dimmed. */
  readonly behind: readonly Row[];
  readonly head: readonly Cell[];
  readonly hint: string;
  readonly items: readonly Item[];
  readonly focus: number;
  /** Where each item's detail column starts — one number per popup, from its widest name. */
  readonly detailAt: number;
  /** What the focused row's detail brightens to. A command's description explains the choice you are about to
   *  make, so it lifts; a constraint's own words are the same weight wherever the cursor is. */
  readonly focusDetail?: 't1' | 't2' | 't3';
  /** The composer, where the popup has one: the mode dial is answered by a chord, not by typing. */
  readonly composer?: readonly Cell[];
  /** What sits under the popup — the status line, on the screens that keep it. */
  readonly footer?: readonly Row[];
  /** The width it is drawn at. The spec's margin when nothing says otherwise. */
  readonly width?: number;
};

const headRow = (head: readonly Cell[], hint: string, to: number): Row => {
  const b = build('raise').put('plain', ' ');
  for (const cell of head) b.put(cell.ink, cell.text);
  return b.endAt(to, 't4', hint).row();
};


/** The focused row carries an accent bar and the brightest description; everything else is one step quieter.
 *
 *  The weight is *inverted* from the spec's first drawing (2.1c iv, decided 2026-09-02 — the owner delegated the
 *  call with one rule: build the AO that makes a developer's life easy). A developer opening `/` is reading
 *  *descriptions* to find a command; the name is short and recognisable at any weight. Drawing the one thing
 *  being read in the dimmest ink on the row was backwards. The spec digest (plan.md 12) and the recorded screen
 *  moved first, then this line — the order plan.md section 0 demands, because the screen is binding. */
export const itemRow = (o: { readonly item: Item; readonly focused: boolean; readonly detailAt: number; readonly focusDetail: 't1' | 't2' | 't3'; readonly to?: number }): Row => {
  const { item, focused } = o;
  const b = build(focused ? 'focus' : 'raise');
  const lead = focused ? b.pad(BAR_AT).put('bar', '▌') : b.pad(ITEM_AT);
  for (const cell of item.name) lead.put(cell.ink, cell.text);
  const withDetail = item.detail === '' ? lead : lead.at(o.detailAt).put(focused ? o.focusDetail : 't2', item.detail);
  return item.right === '' ? withDetail.row() : withDetail.endAt(widthOr(o.to), 't4', item.right).row();
};

export const popupScreen = (v: Popup): Screen => ({
  id: v.id,
  name: v.name,
  rows: [
    ...dimmed(v.behind),
    headRow(v.head, v.hint, widthOr(v.width)),
    ...v.items.map((item, i) => itemRow({ item, focused: i === v.focus, detailAt: v.detailAt, focusDetail: v.focusDetail ?? 't1', to: widthOr(v.width) })),
    row('raise', [p(' ')]),
    ...(v.composer === undefined ? [] : [composer(v.composer)]),
    ...(v.footer ?? []),
  ],
});

/** A name with the matched characters lit — what the matcher's positions come back as. */
const lit = (parts: readonly (readonly [boolean, string])[], base: 't2' | 't3'): readonly Cell[] => parts.map(([hit, text]) => c(hit ? 't1' : base, text));

/** `'/w|h|y'` → the run list a matcher's positions produce: `|` opens and closes a lit run. */
const marks = (pattern: string, base: 't2' | 't3'): readonly Cell[] =>
  lit(pattern.split('|').map((part, i): readonly [boolean, string] => [i % PAIR === 1, part]).filter(([, text]) => text !== ''), base);

/** The status line under the dial: which mode you are in, said in the dial's own ink, and what is on the model. */
const modeBar = (mode: string, status: string): Row =>
  build('base')
    .put('plain', ' ')
    .put('t4', '⇧⇥')
    .put('plain', ' ')
    .put('accent', mode)
    .pad(BAR_GAP)
    .put('t4', '^T')
    .put('plain', ' ')
    .put('t3', 'tasks')
    .pad(BAR_GAP)
    .put('t4', '^K')
    .put('plain', ' ')
    .put('t3', 'deck')
    .endAt(RIGHT, 't3', status)
    .row();

const BAR_GAP = 3;

/** The spec's own four popups (§4a P1–P4): the same engine, four corpora. */
const COMMAND_DETAIL = 15;
const FILE_DETAIL = 15;
const ARG_DETAIL = 18;
const MODE_DETAIL = 23;
const ADDED = 8;
const REMOVED = 3;

export const COMMANDS_DEMO: Popup = {
  id: 'P1',
  name: 'briefy — /',
  behind: [...callRows({ verb: 'read', subject: [c('t2', 'src/limit.ts')], fact: { kind: 'note', text: '96 lines' } }), ...callRows({ verb: 'edit', subject: [c('t2', 'src/routes/upload.ts')], fact: { kind: 'delta', added: ADDED, removed: REMOVED } }), row('base', [p(' ')])],
  head: [c('t4', '12 commands')],
  hint: '↑↓ · tab · esc',
  items: [
    { name: marks('|/wh|y', 't2'), detail: 'why a constraint exists, and the correction that made it', right: '' },
    { name: marks('/|w|at|ch', 't2'), detail: 'follow a task until it needs you', right: '' },
    { name: marks('/s|w|itc|h', 't2'), detail: 'move a task to another model', right: '' },
  ],
  focus: 0,
  detailAt: COMMAND_DETAIL,
  composer: [c('t2', '/'), c('t1', 'wh▌')],
};

export const FILES_DEMO: Popup = {
  id: 'P2',
  name: 'briefy — @',
  behind: [...callRows({ verb: 'grep', subject: [c('t2', 'rateLimit')], fact: { kind: 'note', text: '4 hits · 3 files' } }), row('base', [p(' ')])],
  head: [c('t4', 'files'), p(' '), c('t3', '·'), p(' '), c('t4', '4 of 812')],
  hint: '1 live session',
  items: [
    { name: marks('src/routes/|up|l|o|a|d|.ts', 't3'), detail: '', right: '184 lines · 2m ago' },
    { name: marks('src/routes/|up|l|o|a|d|.test.ts', 't3'), detail: '', right: '41 lines' },
    { name: marks('src/lib/|upload|-url.ts', 't3'), detail: '', right: '62 lines' },
    { name: marks('docs/|upload|ing.md', 't3'), detail: '', right: '210 lines' },
  ],
  focus: 0,
  detailAt: FILE_DETAIL,
  composer: [c('t2', 'compare @src/routes/'), c('t1', 'upload▌'), c('t2', ' with the export route')],
};

export const ARGUMENT_DEMO: Popup = {
  id: 'P3',
  name: 'briefy — argument',
  behind: [...gateScreen(GATE_DEMO).rows.slice(0, 1), row('base', [p(' ')])],
  head: [c('accent', '/why'), p(' '), c('t4', '‹constraint›'), p('  '), c('t3', 'required')],
  hint: '4 in this repo',
  items: [
    { name: [c('plan', 'deps')], detail: 'no new deps without a note in deps.md', right: '12 Aug' },
    { name: [c('plan', 'test-shape')], detail: 'every handler needs a table-driven test', right: '14 Aug' },
    { name: [c('plan', 'auth-types')], detail: 'never widen an existing public type', right: '02 Aug' },
    { name: [c('plan', 'naming')], detail: 'route files are kebab-case', right: '28 Jul' },
  ],
  focus: 0,
  detailAt: ARG_DETAIL,
  focusDetail: 't3',
  composer: [c('t2', '/why '), c('t1', '▌')],
};

const mode = (mark: readonly Cell[], label: string, ink: 't1' | 't2'): readonly Cell[] => [...mark, c(ink, label)];

/** The dial's chrome, shared by the spec's demo and the live dial (R7). */
const MODE_CHROME = { name: 'briefy — ⇧⇥', head: [c('t4', '⇧⇥'), p(' '), c('t1', 'mode')], hint: '↑↓ · tab · esc' } as const;

export const MODE_DEMO: Popup = {
  id: 'P4',
  name: MODE_CHROME.name,
  behind: [taskRow({ ...WORKING_TASK, focused: false }), row('base', [p(' ')])],
  head: MODE_CHROME.head,
  hint: MODE_CHROME.hint,
  items: [
    // The one glyph the cockpit's own dial table and this demo agree on, taken from the table rather than
    // repeated (§1). The other three are the Screens page's own vocabulary, which the recorded screens gate.
    { name: mode([c('t3', DIAL_MARK.manual), p('  ')], 'manual', 't2'), detail: 'every side effect asks', right: '' },
    { name: mode([c('accent', '⏵⏵'), p(' ')], 'accept edits', 't1'), detail: 'edits and safe shell in the worktree run', right: '' },
    { name: mode([c('plan', '▪'), p('  ')], 'plan', 't2'), detail: 'read only · produces a plan you approve', right: '' },
    { name: mode([c('accent', '⏵⏵'), p(' ')], 'auto', 't2'), detail: 'runs · outward reach still asks, always', right: '' },
  ],
  focus: 1,
  detailAt: MODE_DETAIL,
  footer: [modeBar('⏵⏵ accept edits', 'sonnet-5 · 18% ctx')],
};


