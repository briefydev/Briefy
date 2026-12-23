// The grammar of every dialog — one component, and only the content inside it changes (the owner, 2026-09-16:
// "the toast and the cards need a full redesign and ONE reusable component is supposed to be used for everything
// like plan mode, asking anything, any / command — all should appear in the same reusable modal"). These are the
// **rows**; the box they stand in — a rounded border on all four sides, the title cut into its top edge — is
// `dialog-box.ts`, and where it lands is `cockpit-dialog.ts` (the owner, 2026-09-25: "the border should be from
// all 4 sides", "the modal should be always centered") — except a card, whose same rows stand in the tray that grows
// out of the composer, in glass (`glass-box.ts`, the owner, 2026-10-14). Every kind wears the same rows and the same
// indent; only the ink says which kind it is — the accent for a dialog you opened, the warn ink for one that asks.
//
// No row is plain. The thing asked about is content ink and its risk row bold in the warn ink; descriptions,
// numbers and the legend are quiet; the row the bar is on says so itself — `❯ N. label`, the bar and the label
// in the accent — and a picker's current item is green with its `✔`. The inks are roles, not the reference's
// hues: they resolve through `theme.ts` like every other cell of the cockpit, so both themes and all four depths
// hold. **Nothing is cut** (2026-09-25: "when a text is too long horizontally it should automatically come to
// the next line"): a label, a description and the legend all wrap to the dialog's width.
//
// The `/` menu takes rows above the composer. Toasts reuse this grammar over content in their corner.
import { cellsWide, clipClauses, clipWords, padEnd } from '../paint/lay.js';
import { bold, c, widthOf, type Cell, type Ink } from '../paint/model.js';
import { wrapHung, wrapPlain } from '../markdown.js';
import { groundOf, inkOf, type ChromeInk } from '../theme.js';
import { marked } from './dialog-mark.js';
import { OPTION_DIGITS } from '../keys.js';
import type { Fault } from '../../core/fault.js';

/** The semantic a toast's dot wears. Colour *and* the word in the message, never the dot alone. */
export type Note = 'ok' | 'fail' | 'warn' | 'info' | 'hint';
/** What just happened, for the row above the composer: the words, the news they are, and what they are about. */
export type Toast = { readonly text: string; /** The same news in fewer words (`live.ts Outcome`). */ readonly short?: string; /** The card it names. */ readonly card?: string; readonly note?: Note; readonly body?: string; /** The same words said this many times while it stood: one row with `×3`, never three rows (2026-10-05). */ readonly times?: number; /** A failure's fault, as its maker said it (`core/fault.ts`). */ readonly fault?: Fault };

/** Which of the reference CLI's dialogs a dialog is: it decides the box's ink and the inks of its rows. */
export type Kind = 'card' | 'question' | 'opened' | 'menu';

/** A blank row, the one the grammar spends between its blocks. */
export const BLANK: readonly Cell[] = [];

/** The ground a dialog floats on: the panel's, which every raised chrome here already wears — the tab strip,
 *  the context menu — so a dialog reads as one more raised panel. `surface0` was the other candidate and is a
 *  step *under* the terminal's own ground; on the dark theme it barely separates from the panes it floats over. */
export const DIALOG_GROUND = groundOf('panelBg');

/** One column in for every dialog's rows, whatever its kind — inside the box's own column of air, so the words
 *  stand two in from the border. The kinds used to indent one and three; one box has one indent. */
export const INDENT = 1;
/** The thing a card asks about — a shell line, a question longer than a sentence — sits two past the rows. */
const ABOUT = 3;
/** `❯ ` on the row the bar is on; two spaces where it is not, so the numbers line up. */
export const BAR = '❯ ';
export const REST = '  ';
const DOT = '. ';
const JOIN = ' · ';
/** The reference's plan wraps its body in `╌╌╌` rules one column inside the dialog's own indent, both sides. */
const PLAN_RULE_IN = 2;
const SIDES = 2;
const PLAN_RULE = '╌';

const pad = (n: number): string => ' '.repeat(Math.max(0, n));

/** The ink a title wears: the warn ink on a dialog that asks — it waits on you (T19 row 5) — and the accent on
 *  one you opened. The box's edge wears the same (`dialog-box.ts`). */
export const titleInk = (kind: Kind): Ink => (kind === 'opened' || kind === 'menu' ? inkOf('accent') : 'warn');

/** A title too long for the box's top edge, as bold rows under it instead — wrapped, never cut. */
export const titleRows = (title: string, o: { readonly kind: Kind; readonly room: number }): readonly (readonly Cell[])[] =>
  wrapPlain(title, Math.max(1, o.room - INDENT)).map((line): readonly Cell[] => [bold(c(titleInk(o.kind), `${pad(INDENT)}${line}`))]);

/** One chip: filled with the accent when it is the open one, quiet otherwise. The settings dialog wears the same
 *  fill on the choice the bar is on — one look for "this is the one you are on", tabs and values alike. */
export const chip = (text: string, o: { readonly open: boolean }): Cell => (o.open ? { ...bold(c(inkOf('panelBg'), ` ${text} `)), surface: groundOf('selectionBg') } : c(inkOf('overlay1'), ` ${text} `));

/** The chips of a dialog that has sections — the settings' two, the picker's roles — one cell between two: the
 *  open one filled with the accent, the rest quiet. */
export const chipsRow = (names: readonly string[], open: number): readonly Cell[] => [c('plain', pad(INDENT)), ...names.flatMap((name, i) => [...(i === 0 ? [] : [c('plain', ' ')]), chip(name, { open: i === open })])];

/** Which chip a column of the chips row is on, read off the same layout (R7). */
export const chipAt = (names: readonly string[], column: number): number | null => {
  let at = INDENT;
  for (const [i, name] of names.entries()) {
    const from = at + (i === 0 ? 0 : 1);
    at = from + widthOf(name) + REST.length;
    if (column >= from && column < at) return i;
  }
  return null;
};

/** A bold row under the title: the reference's `Tip: …`, ours the risk — `shell reaching OUTSIDE the worktree ·
 *  irreversible` in the warn ink, because that is the one line a card must not let anyone skip (§4a S5). */
/** Attention text wears `warn`, not the chrome's `yellow`: that token is herdr's working mark since T17. */
export const riskRow = (text: string, room: number): readonly (readonly Cell[])[] => wrapPlain(text, Math.max(1, room - INDENT)).map((line): readonly Cell[] => [bold(c('warn', `${pad(INDENT)}${line}`))]);

/** Quiet lines at the indent: what a dialog says about itself under its title, the supervisor's shadow. */
export const quiet = (text: string, o: { readonly room: number; readonly kind: Kind }): readonly (readonly Cell[])[] =>
  wrapPlain(text, Math.max(1, o.room - INDENT)).map((line): readonly Cell[] => [c(inkOf('overlay1'), `${pad(INDENT)}${line}`)]);

/** The thing asked about, three in, in the ink the caller names — the command in content ink, a shadow quiet —
 *  wrapped and never cut, with its paths and backticked spans in the accent; a `· ` item goes on under its own words. */
export const about = (text: string, o: { readonly room: number; readonly ink?: ChromeInk }): readonly (readonly Cell[])[] =>
  wrapHung(text, Math.max(1, o.room - ABOUT)).map((line): readonly Cell[] => [c('plain', pad(ABOUT)), ...marked(line, o.ink ?? 'subtext0')]);

/** How many columns `about` spends before the words: what a builder laying its own rows out — the plan's — moves
 *  them in by (`indented`), and narrows its room by first. */
export const ABOUT_INDENT = ABOUT - INDENT;
export const indented = (rows: readonly (readonly Cell[])[]): readonly (readonly Cell[])[] => rows.map((row) => (row.length === 0 ? row : [c('plain', pad(ABOUT_INDENT)), ...row]));

/** The `╌╌╌` rule the plan's body sits between, very quiet, two columns in. */
export const planRule = (room: number): readonly Cell[] => [c(inkOf('overlay0'), `${pad(PLAN_RULE_IN)}${PLAN_RULE.repeat(Math.max(0, room - PLAN_RULE_IN * SIDES))}`)];

/** The sentence over the options: `Do you want to proceed?` — content ink on a card, quiet on an opened dialog,
 *  and a question's own text **bold** — at the indent, wrapped. */
export const sentence = (text: string, o: { readonly room: number; readonly kind: Kind }): readonly (readonly Cell[])[] => {
  const ink = o.kind === 'opened' ? inkOf('overlay1') : o.kind === 'question' ? inkOf('text') : inkOf('subtext0');
  return wrapPlain(text, Math.max(1, o.room - INDENT)).map((line): readonly Cell[] => [o.kind === 'question' ? bold(c(ink, `${pad(INDENT)}${line}`)) : c(ink, `${pad(INDENT)}${line}`)]);
};

/** One option: its label; what taking it costs, drawn under it while the bar is on it; a description in a quiet
 *  column after the label (the picker); whether it is the current item (green, with `✔`); whether it is the
 *  words row (all quiet, like the reference's `Type something.`). */
export type Option = { readonly label: string; readonly cost?: string; readonly description?: string; readonly current?: boolean; readonly words?: boolean; /** The key that takes it, quiet at the row's right end. */ readonly key?: string; /** Rows drawn in the label's place: the words typed in it. */ readonly typed?: readonly (readonly Cell[])[] };

/** The column an option's words start at. */
export const OPTION_INDENT = INDENT + BAR.length + 1 + DOT.length;

/** The label's ink: accent on the bar row, green for the current item, quiet for the words row, content else. */
const labelInk = (item: Option, o: { readonly on: boolean }): ChromeInk => (item.current === true ? 'green' : o.on ? 'accent' : item.words === true ? 'overlay1' : 'subtext0');

/** The fewest columns a description keeps its own column for. Narrower than this, it wraps under its label
 *  instead: a column of three letters a row is a description nobody can read. */
const DESCRIPTION_LEAST = 12;

/** The options, each as the rows it takes: `❯ N. label` on the bar row, `  N. label` on the rest, the number
 *  quiet, the cost under the bar row at the label's own column; a description in a column two past the widest
 *  label. **A row past the ninth has no number**: one key takes a row, so `10` would take row 1 (live drive,
 *  2026-12-15: it moved a chat from a key to the plan). Rows per option rather than one flat list: the caller says which rows are whose
 *  (`Modal.picks`), and a cost's rows are its option's. **Every part wraps** — the label, the description in
 *  its column, the cost — so a row longer than the dialog goes on under itself and is never cut (2026-09-25:
 *  the picker's `price unknown` was cut at the dialog's edge). */
export const options = (items: readonly Option[], o: { readonly bar: number; readonly room: number; readonly kind: Kind }): readonly (readonly (readonly Cell[])[])[] => {
  const label = OPTION_INDENT;
  const lay: Lay = { label, room: Math.max(1, o.room - label), column: Math.max(0, ...items.map((item) => widthOf(named(item)))) + REST.length };
  return items.map((item, i) => {
    const on = i === o.bar;
    const head = [c(inkOf('accent'), `${pad(INDENT)}${on ? BAR : REST}`), c(inkOf('overlay1'), OPTION_DIGITS[i] === undefined ? pad(1 + DOT.length) : `${OPTION_DIGITS[i]}${DOT}`)];
    const cost = on && item.cost !== undefined && item.cost !== '' ? wrapPlain(item.cost, lay.room).map((line) => under(label, line, 'overlay1')) : [];
    if (item.typed !== undefined) return item.typed.map((row, line) => [...(line === 0 ? head : [c('plain', pad(label))]), ...row]);
    return [...keyed(item, head, { ...lay, ink: labelInk(item, { on }) }), ...cost];
  });
};

/** Where an option's words go: the column its label starts at, the room after it, and its description column. */
type Lay = { readonly label: number; readonly room: number; readonly column: number };

/** The label's rows, the key that takes it at the right end of the first with the room; with none, the words wrap short of it. */
const keyed = (item: Option, head: readonly Cell[], o: Lay & { readonly ink: ChromeInk }): readonly (readonly Cell[])[] => {
  const key = item.key ?? '';
  if (key === '') return labelRows(item, head, o);
  const end = o.label + o.room - 1 - widthOf(key);
  const whole = labelRows(item, head, o);
  const fits = whole.findIndex((row) => cellsWide(row) + KEY_AIR <= end);
  const rows = fits >= 0 ? whole : labelRows(item, head, { ...o, room: Math.max(1, o.room - widthOf(key) - KEY_AIR - 1) });
  const on = Math.max(0, fits);
  return rows.map((row, i) => (i === on ? [...row, c('plain', pad(end - cellsWide(row))), c(inkOf('overlay0'), key)] : row));
};
const KEY_AIR = 2;

/** The label as it reads: with the current item's `✔`. */
const named = (item: Option): string => item.label + (item.current === true ? TICK : '');

/** A line under an option's first row, `at` columns in. */
const under = (at: number, line: string, ink: ChromeInk): readonly Cell[] => [c('plain', pad(at)), c(inkOf(ink), line)];

/** An option's label rows and its description: the description beside the label, in its own column, where the
 *  label is one line and the column has room to read in — under the label where it has not. Wrapped either way. */
const labelRows = (item: Option, head: readonly Cell[], o: Lay & { readonly ink: ChromeInk }): readonly (readonly Cell[])[] => {
  const said = wrapPlain(named(item), o.room);
  const beside = item.description !== undefined && said.length === 1 && o.room - o.column >= DESCRIPTION_LEAST;
  const described = item.description === undefined ? [] : wrapPlain(item.description, beside ? o.room - o.column : o.room);
  const [first = '', ...rest] = said;
  if (beside) return [[...head, c(inkOf(o.ink), padEnd(first, o.column)), c(inkOf('overlay1'), described[0] ?? '')], ...described.slice(1).map((line) => under(o.label + o.column, line, 'overlay1'))];
  return [[...head, c(inkOf(o.ink), first)], ...rest.map((line) => under(o.label, line, o.ink)), ...described.map((line) => under(o.label, line, 'overlay1'))];
};
/** The current item's mark, after its label: the reference's own `✔`, in the green. */
const TICK = ' ✔';

/** One key of the legend: the chord as it is spelled on every other surface, and the word it does. */
export type Key = { readonly key: string; readonly word: string; /** The key itself does nothing now, a click on it still does: its word alone, a step quieter, after the others. */ readonly off?: boolean; /** Several keys said as one, so a press on it cannot say which: it does nothing. */ readonly many?: boolean };
/** A key as the legend says it: the key, then what it does — the key once where its word is the key itself or none,
 *  never `S S` (walk 2, 2026-11-28) — and the word alone where the key is off: a key named is a key that works. */
const keySaid = (k: Key): string => {
  if (k.word === '' || k.word === k.key) return k.key;
  return k.off === true ? k.word : `${k.key} ${k.word}`;
};

/** Where each key of the legend is drawn: its line, and its columns from the indent. A key is whole or not at
 *  all on a line, and a key that does not fit goes on to the next one — none is dropped (2026-09-25; a narrow
 *  dialog used to lose `e edit` off its right edge). One reading for the paint and for the pointer (R7): a press
 *  on `hide` is a press on `esc` because both ask this. */
type Span = { readonly key: Key; readonly line: number; readonly from: number; readonly to: number };
const legendSpans = (keys: readonly Key[], room: number): readonly Span[] => {
  const spans: Span[] = [];
  let line = 0;
  let at = INDENT;
  for (const key of keys) {
    const w = widthOf(keySaid(key));
    let from = at === INDENT ? at : at + JOIN.length;
    if (from + w > room && at !== INDENT) [line, from] = [line + 1, INDENT];
    spans.push({ key, line, from, to: from + w });
    at = from + w;
  }
  return spans;
};

/** The legend as quiet rows: ` ↵ take it · ↑↓ select · esc hide`, going on to a second row where one is short. */
export const legend = (keys: readonly Key[], room: number): readonly (readonly Cell[])[] => {
  const spans = legendSpans(keys, room);
  const lines = spans.length === 0 ? 0 : (spans.at(-1)?.line ?? 0) + 1;
  return Array.from({ length: lines }, (_, n) => {
    const said = (off: Key['off']): string => spans.filter((s) => s.line === n && (s.key.off ?? false) === off).map(({ key }) => keySaid(key)).join(JOIN);
    const [on, off] = [said(false), said(true)];
    return [c(inkOf('overlay1'), `${pad(INDENT)}${on}${on === '' || off === '' ? '' : JOIN}`), ...(off === '' ? [] : [c(inkOf('overlay0'), off)])];
  });
};

/** Which key of the legend a column of its `line` is on, or null between two or past the last. */
export const legendAt = (keys: readonly Key[], room: number, at: { readonly line: number; readonly column: number }): Key | null =>
  legendSpans(keys, room).find((s) => s.line === at.line && at.column >= s.from && at.column < s.to && s.key.many !== true)?.key ?? null;

// ── The `/` menu ─────────────────────────────────────────────────────────────────────────────────────────────
/** One row of the menu: what you would type, and what it does. */
export type MenuRow = { readonly typed: string; readonly help: string };
/** Two columns in, the reference's own; and two cells between the name column and the description. */
const MENU_INDENT = 2;
const MENU_GAP = 2;
/** The name column never takes more than half the row, so a description always has the other half. */
const HALF = 2;
/** The most commands the menu lists at once, one row each (task row 62, 2026-10-04): the cap its window had
 *  before, when an item took two rows. A dock with fewer rows than the menu needs lends it the pane's rows above
 *  it (`cockpit-live.ts widthsOf`) — the drive's dock had four to give, and listed two commands. Here and not in
 *  `core/budgets.ts`, which is at its 300-line cap, beside the other numbers the menu is laid out by. */
export const MENU_ROWS = 12;

/** The menu's rows: `/name` in a name column measured off the widest of the whole list — never off the rows
 *  shown, or the column would jump as typing narrows the list — then the description, **cut to the row, at a
 *  clause where `cut` says the helps are written in them, never wrapped**: one row a command, as the reference CLI lists them. A wrapped description made every item two
 *  rows, and a dock with four rows to give showed two commands (task row 62, 2026-10-04). The row the bar is on is
 *  all accent, the rest all quiet, as the reference draws them. **Windowed** to `shown` — the rows the dock can
 *  hold or lend it above (`cockpit-live.ts widthsOf`), the bar's row kept in view the way every list here keeps
 *  it: a list of twenty-five commands drew its rows off the top of the screen. `picks` says which item each row is. */
export const menuRows = (items: readonly MenuRow[], o: { readonly bar: number; readonly room: number; readonly widest: number; readonly shown: number; readonly cut?: 'clauses' }): { readonly rows: readonly (readonly Cell[])[]; readonly picks: readonly number[] } => {
  const column = Math.min(o.widest + MENU_GAP, Math.floor(o.room / HALF));
  const left = Math.max(1, o.room - MENU_INDENT - column);
  const [first, last] = wholeItems(items.map(() => 1), o.bar, o.shown);
  const shown = items.slice(first, last + 1);
  const rowOf = (item: MenuRow, at: number): readonly Cell[] => {
    const name = widthOf(item.typed) > column - MENU_GAP ? clipWords(item.typed, column - MENU_GAP) : item.typed;
    return [c(inkOf(at === o.bar ? 'accent' : 'overlay1'), `${pad(MENU_INDENT)}${padEnd(name, column)}${o.cut === 'clauses' ? clipClauses(item.help, left) : clipWords(item.help, left)}`)];
  };
  return { rows: shown.map((item, i) => rowOf(item, first + i)), picks: shown.map((_, i) => first + i) };
};

/** The window of **whole** items around the bar's that fit in `shown` rows, grown a neighbour at a time and a
 *  side at a time — after first, so a bar on the first item shows what follows it, then before, and so on —
 *  until neither side fits. An item cut at the window's edge showed its name without its description, or its
 *  description without its name. */
const wholeItems = (heights: readonly number[], bar: number, shown: number): readonly [number, number] => {
  let first = bar;
  let last = bar;
  let used = heights[bar] ?? 0;
  /** The next item on a side, when it fits in what is left; `NONE` when it does not or there is none. */
  const next = (at: number): number => {
    const h = heights[at];
    return h !== undefined && used + h <= shown ? h : NONE;
  };
  for (let turn = 0; ; turn += 1) {
    const after = next(last + 1);
    const before = next(first - 1);
    if (after !== NONE && (turn % SIDES === 0 || before === NONE)) [last, used] = [last + 1, used + after];
    else if (before !== NONE) [first, used] = [first - 1, used + before];
    else return [first, last];
  }
};
const NONE = -1;

// ── Toasts ───────────────────────────────────────────────────────────────────────────────────────────────────
/** What a toast is about: a dim unmarked hint, or `● text`, the mark in the news's own ink and the text in content ink —
 *  or in the warn or fail ink when that is the news. A refusal's mark says it in a shape as well as an ink — `✕` — so it
 *  needs no `rejected:` in front of its words; and a long one wraps to a second row rather than being cut (the owner,
 *  2026-10-05: "so ugly and truncated and appears thrice"). */
const NOTE_INK: Readonly<Record<Note, ChromeInk>> = { ok: 'green', fail: 'red', warn: 'yellow', info: 'accent', hint: 'overlay1' };
const NOTE_MARK: Readonly<Record<Note, string>> = { ok: '● ', fail: '✕ ', warn: '● ', info: '● ', hint: '' };
/** The rows one toast may take: the second is cut at a word, and the whole stays in the conversation. */
const TOAST_ROWS = 2;
/** The fewest cells a toast's body is worth drawing in. */
const NOTE_MIN = 10;

export const toastRows = (t: Toast, room: number): readonly (readonly Cell[])[] => {
  const note = t.note ?? 'info';
  const ink = note === 'warn' || note === 'fail' || note === 'hint' ? NOTE_INK[note] : 'subtext0';
  const mark = NOTE_MARK[note];
  const text = t.text;
  const times = (t.times ?? 1) > 1 ? ` ×${String(t.times)}` : '';
  const width = Math.max(1, room - INDENT - widthOf(mark) - widthOf(times));
  const lines = wrapPlain(text, width).map((l) => l.trimEnd());
  // Cut at a word and marked so, never mid-token (§12), past the rows a toast may take.
  const shown = lines.length > TOAST_ROWS ? [...lines.slice(0, TOAST_ROWS - 1), clipWords(lines.slice(TOAST_ROWS - 1).join(' '), width)] : lines;
  const body = t.body ?? '';
  return shown.map((line, i) => {
    const last = i === shown.length - 1;
    const left = room - INDENT - widthOf(mark) - widthOf(line) - widthOf(times) - MENU_GAP;
    return [
      c('plain', pad(INDENT)),
      i === 0 ? c(inkOf(NOTE_INK[note]), mark) : c('plain', pad(widthOf(mark))),
      c(inkOf(ink), line),
      ...(last && times !== '' ? [c(inkOf('overlay1'), times)] : []),
      ...(!last || body === '' || left < NOTE_MIN ? [] : [c(inkOf('overlay1'), `${pad(MENU_GAP)}${clipWords(body, left)}`)]),
    ];
  });
};
