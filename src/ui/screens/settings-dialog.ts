// The settings dialog, laid out (2026-10-01; the owner: "extremely nice and extremely helpful … no confusion at all").
// The rows are `settings-rows.ts`'s; this is where each one is drawn, in the one dialog component every other dialog
// wears (`dialog.ts`, `dialog-box.ts`): the tabs as the chips under the title, the groups under their scope, and under
// the list the two lines that explain the row the bar is on. What makes it calm is what never moves:
//
//  · **One grid on every tab.** The names stand in one column measured off the longest name on any tab, the values
//    start at one column, and a row's act sits at its right edge — switching tabs moves the words, never the grid.
//  · **One size on every tab.** The box is as tall as the tallest tab and as wide as its rule, so it does not jump.
//  · **One look for "you are here".** The tab you are on and the choice the bar is on wear the same filled chip; a
//    choice in force elsewhere is green; everything you could pick is the quiet step; a row that opens something
//    says `›`, and on the bar says what ↵ does there.
import { bold, c, widthOf, type Cell } from '../paint/model.js';
import { clipWords, padEnd, takeCells } from '../paint/lay.js';
import { inkOf, type ChromeInk } from '../theme.js';
import { wrapPlain } from '../markdown.js';
import { BAR, BLANK, chip, INDENT, REST, type Key } from './dialog.js';
import { marked } from './dialog-mark.js';
import { markOf, type State } from './cockpit-sidebar.js';
import type { Modal } from './cockpit.js';
import type { FrameInput } from './frame.js';
import type { SettingsView } from '../../core/rpc.js';
import type { Ui } from '../keymap.js';
import { TABS } from '../settings-rows.js';
import { motionHeldBy } from '../caps.js';
import { barRow, changed, folderName, found, rowsOf, shown, thirdLine, type ChoiceRow, type GoRow, type Group, type SettingRow, type SettingsInput, type Shown, type Tab, type Tone } from '../settings-model.js';

type At = NonNullable<Ui['settings']>;

/** The widest a settings row is laid out: past it a value is not easier to read, only further from its name. */
const SETTINGS_ROOM = 72;
const GAP = 2;
const SIDES = 2;
/** The name column: the longest name on any tab, so the values start at one column on all of them. */
/** After a name, the mark of a value changed from its default. */
const CHANGED = ' •';
const NAME = Math.max(...TABS.flatMap(rowsOf).map((r) => widthOf(r.name))) + widthOf(CHANGED);
/** Where every value starts: the indent, the bar, the name column and its gap. */
const VALUE_AT = INDENT + BAR.length + NAME + GAP;
/** Lines under the list, always this many, so moving the bar never moves the box. */
const HELP_ROWS = 3;
const NONE_OPEN = -1;
const RULE = '╌';
const OPENS = '›';
/** What ↵ does on a typed row that names nothing else. */
const CHANGE = 'change';
/** The search line's mark: never the bar's `❯`, which is on the row you are on just under it. */
const SEARCH_MARK = '⌕ ';

const TONE_INK: Readonly<Record<Tone, ChromeInk>> = { good: 'green', quiet: 'overlay1', bad: 'red', plain: 'subtext0' };
const indent = (): Cell => c('plain', ' '.repeat(INDENT));

// ── One row ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The bar, and the name in its column: the accent where the bar is, the content step elsewhere. */
/** A row's name, and after it the mark of a value you changed from Briefy's default. */
const lead = (row: SettingRow, s: SettingsInput, o: { readonly on: boolean }): readonly Cell[] => [
  indent(),
  c(inkOf('accent'), o.on ? BAR : REST),
  o.on ? bold(c(inkOf('accent'), row.name)) : c(inkOf('subtext0'), row.name),
  changed(row, s) ? c(inkOf('accent'), CHANGED) : c('plain', ' '.repeat(widthOf(CHANGED))),
  c('plain', ' '.repeat(NAME + GAP - widthOf(row.name) - widthOf(CHANGED))),
];

type Span = { readonly word: string; readonly from: number; readonly to: number };

/** Where each choice of a row is drawn, in the row's own columns: one reading for the paint and the pointer (R7). */
const spansOf = (row: ChoiceRow): readonly Span[] => {
  const spans: Span[] = [];
  let at = VALUE_AT;
  for (const choice of row.choices) {
    const to = at + widthOf(choice.label) + SIDES;
    spans.push({ word: choice.word, from: at, to });
    at = to + 1;
  }
  return spans;
};

/** Whether a row's choices all fit beside its name; where they do not, only the one in force is drawn, between arrows. */
const fits = (row: ChoiceRow, room: number): boolean => (spansOf(row).at(-1)?.to ?? 0) <= room;

/** The choice a column of a row is on — what a click there takes — or null between two, or on a narrowed row. */
export const choiceAt = (row: ChoiceRow, column: number, room: number): string | null =>
  fits(row, Math.min(room, SETTINGS_ROOM)) ? (spansOf(row).find((sp) => column >= sp.from && column < sp.to)?.word ?? null) : null;

const segment = (label: string, o: { readonly current: boolean; readonly on: boolean; readonly idle: boolean }): Cell => {
  if (o.current && o.on) return chip(label, { open: true });
  return o.current ? bold(c(inkOf(o.idle ? 'subtext0' : 'green'), ` ${label} `)) : c(inkOf('overlay1'), ` ${label} `);
};

const choiceCells = (row: ChoiceRow, s: SettingsInput, o: { readonly on: boolean; readonly room: number }): readonly Cell[] => {
  const now = row.current(s), why = row.idle?.(s) ?? '', idle = why !== '';
  if (!fits(row, o.room)) {
    const label = row.choices.find((x) => x.word === now)?.label ?? '…';
    return [c(inkOf('overlay1'), '‹'), segment(label, { current: true, on: o.on, idle }), c(inkOf('overlay1'), '›')];
  }
  const beside = `${' '.repeat(GAP)}${why}`, end = spansOf(row).at(-1)?.to ?? 0;
  return [
    ...row.choices.flatMap((x, i) => [...(i === 0 ? [] : [c('plain', ' ')]), segment(x.label, { current: x.word === now, on: o.on, idle })]),
    // Left out where it does not fit whole: the line under the list says it too.
    ...(idle && end + widthOf(beside) <= o.room ? [c(inkOf('overlay1'), beside)] : []),
  ];
};

/** The one cell a choice's chip spends before its word: every other value spends it too, so the first letter of every
 *  value on every tab stands in one column. */
const PAD = ' ';

/** A value too long for its room, in lines (task row 97; the owner, 2026-10-08: "some texts are getting cut"): whole
 *  items where it is a list — `Codex ready`, `github.com` — each line ending on its `·` or `,`, and words where it is not. */
const AFTER_SEPARATOR = /(?<= · |, )/u;
const valueLines = (text: string, width: number): readonly string[] => {
  const lines: string[] = [];
  let line = '';
  for (const part of text.split(AFTER_SEPARATOR)) {
    if (line !== '' && widthOf(`${line}${part}`.trimEnd()) > width) {
      lines.push(line.trimEnd());
      line = '';
    }
    line += part;
  }
  return [...lines, line.trimEnd()].flatMap((l) => (widthOf(l) > width ? wrapPlain(l, width) : [l]));
};

type Lines = readonly (readonly Cell[])[];

/** A value in its tone, in as many lines as it takes, and its quiet detail after it — on a line of its own where the
 *  last has no room for it whole: a detail is never cut, `up` without its `0m` says something else. */
const shownLines = (v: Shown, room: number): Lines => {
  const width = Math.max(1, room - PAD.length);
  const lines = valueLines(v.text, width);
  const detail = v.detail ?? '';
  const beside = detail === '' || widthOf(lines.at(-1) ?? '') + GAP + widthOf(detail) <= width;
  const main = lines.map((text, i): readonly Cell[] => [c('plain', PAD), c(inkOf(TONE_INK[v.tone]), text), ...(beside && detail !== '' && i === lines.length - 1 ? [c(inkOf('overlay1'), `${' '.repeat(GAP)}${detail}`)] : [])]);
  return beside ? main : [...main, ...valueLines(detail, width).map((text): readonly Cell[] => [c('plain', PAD), c(inkOf('overlay1'), text)])];
};

/** A value, and at its first line's right edge what ↵ does there (on the bar) or that it opens something (elsewhere). */
const withHint = (v: Shown, hint: string, o: { readonly on: boolean; readonly room: number }): Lines => {
  const room = o.room - VALUE_AT;
  const [first = [], ...rest] = shownLines(v, room - widthOf(hint) - GAP);
  const pad = Math.max(GAP, room - widthOf(first.map((x) => x.text).join('')) - widthOf(hint));
  return [[...first, c('plain', ' '.repeat(pad)), c(inkOf(o.on ? 'accent' : 'overlay0'), hint)], ...rest];
};

/** A row being typed: what you typed — its end, where it is longer than the row — the block where the next character
 *  goes, and what ↵ does with it. */
const typing = (unit: string, input: string, room: number): readonly Cell[] => {
  const caret: Cell = { ...c(inkOf('text'), ' '), paint: { inverse: true } };
  const hint = '↵ keep it';
  const fit = Math.max(1, room - VALUE_AT - widthOf(`${PAD}${unit}`) - 1 - GAP - widthOf(hint));
  const typed = `${PAD}${unit}${input.length > fit ? `…${input.slice(-(fit - 1))}` : input}`;
  return [c(inkOf('text'), typed), caret, c('plain', ' '.repeat(Math.max(GAP, room - VALUE_AT - widthOf(typed) - 1 - widthOf(hint)))), c(inkOf('accent'), hint)];
};

/** A row that opens something, and what ↵ does there — nothing, on a row that can do nothing now (Reviewer model
 *  while Review finished tasks is off). */
const goCells = (row: GoRow, s: SettingsInput, o: { readonly on: boolean; readonly room: number }): Lines =>
  row.verb(s) === '' ? shownLines(row.shown(s), o.room - VALUE_AT) : withHint(row.shown(s), o.on ? `↵ ${row.verb(s)}` : OPENS, o);

const valueCells = (row: SettingRow, s: SettingsInput, o: { readonly on: boolean; readonly room: number; readonly input: string | null }): Lines => {
  switch (row.kind) {
    case 'choice':
      return [choiceCells(row, s, o)];
    case 'fact':
      return shownLines(row.shown(s), o.room - VALUE_AT);
    case 'typed':
      return o.on && o.input !== null ? [typing(row.unit, o.input, o.room)] : withHint(row.shown(s), o.on ? `↵ ${row.verb ?? CHANGE}` : OPENS, o);
    case 'go':
      return goCells(row, s, o);
  }
};

// ── The list ──────────────────────────────────────────────────────────────────────────────────────────────────
type Line = { readonly cells: readonly Cell[]; readonly pick: number | null };
type Laid = { readonly bar: number; readonly room: number; readonly input: string | null };

/** The marks as the sidebar draws them, under the choice of them: the words tell you, the preview shows you — as many
 *  whole as the row holds, never one cut to `● blo`. */
const PREVIEW: readonly State[] = ['working', 'blocked', 'done', 'idle'];
const previewWide = (states: readonly State[], s: SettingsInput): number => states.reduce((n, state, i) => n + (i === 0 ? 0 : GAP) + widthOf(markOf(state, s.ui.marks).text) + widthOf(` ${state}`), 0);
const marksPreview = (s: SettingsInput, room: number): readonly Cell[] => [
  c('plain', ' '.repeat(INDENT + BAR.length)),
  c(inkOf('overlay1'), padEnd('Preview', NAME + GAP)),
  c('plain', PAD),
  ...PREVIEW.filter((_, i) => previewWide(PREVIEW.slice(0, i + 1), s) <= room - VALUE_AT - PAD.length).flatMap((state, i) => [...(i === 0 ? [] : [c('plain', ' '.repeat(GAP))]), markOf(state, s.ui.marks), c(inkOf('overlay1'), ` ${state}`)]),
];

/** A row: its name and the first line of its value, then the rest of the value under it, in the value column — each line
 *  the row's own, so a press on any of them walks the bar there. */
const rowLines = (row: SettingRow, s: SettingsInput, o: Laid & { readonly at: number }): readonly Line[] => {
  const on = o.at === o.bar;
  const [first = [], ...rest] = valueCells(row, s, { on, room: o.room, input: o.input });
  return [{ cells: [...lead(row, s, { on }), ...first], pick: o.at }, ...rest.map((cells): Line => ({ cells: [c('plain', ' '.repeat(VALUE_AT)), ...cells], pick: o.at }))];
};

const groupLines = (g: Group, s: SettingsInput, o: Laid & { readonly first: number }): readonly Line[] => [
  { cells: [indent(), bold(c(inkOf('overlay1'), g.head(s)))], pick: null },
  ...g.rows.filter(shown(s)).flatMap((row, i): readonly Line[] => rowLines(row, s, { ...o, at: o.first + i })),
  ...(g.preview === 'marks' ? [{ cells: marksPreview(s, o.room), pick: null }] : []),
];

const tabLines = (tab: Tab, s: SettingsInput, o: Laid): readonly Line[] => {
  let first = 0;
  return tab.groups.filter((g) => g.rows.some(shown(s))).flatMap((g, i) => {
    const lines = [...(i === 0 ? [] : [{ cells: BLANK, pick: null }]), ...groupLines(g, s, { ...o, first })];
    first += g.rows.filter(shown(s)).length;
    return lines;
  });
};

/** What a search found, under the name of the tab each lives on — the same rows, drawn the same way. */
const NOTHING = 'Nothing matches. Esc clears the search.';
const searchLines = (query: string, s: SettingsInput, o: Laid): readonly Line[] => {
  const hits = found(TABS, query).filter((h) => shown(s)(h.row));
  if (hits.length === 0) return [{ cells: BLANK, pick: null }, { cells: [indent(), c(inkOf('overlay1'), NOTHING)], pick: null }];
  const groups = TABS.map((t): Group => ({ head: () => t.name, rows: hits.filter((h) => h.tab === t).map((h) => h.row) })).filter((g) => g.rows.length > 0);
  // A blank under the line you type into: the search and what it found are two things (§12 C3).
  return [{ cells: BLANK, pick: null }, ...tabLines({ name: 'search', groups }, s, o)];
};

/** The tallest tab, in lines, by the rows it has on screen: every tab is drawn this tall, so the box keeps its size as you move between them. */
const linesIn = (tab: Tab, s: SettingsInput): number => tab.groups.reduce((n, g, i) => n + (i === 0 ? 0 : 1) + 1 + g.rows.filter(shown(s)).length + (g.preview === undefined ? 0 : 1), 0);
const padded = (lines: readonly Line[], s: SettingsInput): readonly Line[] => [...lines, ...Array.from({ length: Math.max(0, Math.max(...TABS.map((tab) => linesIn(tab, s))) - lines.length) }, (): Line => ({ cells: BLANK, pick: null }))];

// ── Under the list ────────────────────────────────────────────────────────────────────────────────────────────
/** The second line: what the value in force means, what a typed row will be kept as — or what it still wants — or
 *  where a fact is changed. */
const secondLine = (row: SettingRow, s: SettingsInput, at: At): string => {
  if (row.kind === 'choice') {
    const now = row.current(s);
    return now === '' ? 'Reading what is set…' : row.means(now, s);
  }
  if (row.kind !== 'typed' || at.input === null) return row.more(s);
  const keep = row.rule(at.input, s);
  return keep === null ? row.wants(s) : `↵ keeps “${'line' in keep ? keep.line : at.input}”`;
};

type HelpLine = { readonly text: string; readonly second: boolean; /** The daemon's answer to a typed row: its ink. */ readonly said?: ChromeInk };

/** The three lines under the list, each one line on the widest box: what the row is for, what the value in force
 *  means, and its default and when a change applies — the key back to the default there, not in the legend, whose
 *  width sets the box's. */
const rowHelp = (row: SettingRow, s: SettingsInput, o: { readonly at: At; readonly width: number }): readonly HelpLine[] => [
  ...wrapPlain(row.help, o.width).map((text): HelpLine => ({ text, second: false })),
  ...wrapPlain(secondLine(row, s, o.at), o.width).map((text): HelpLine => ({ text, second: true })),
  ...wrapPlain(thirdLine(row, s), o.width).filter((t) => t !== '').map((text): HelpLine => ({ text, second: true })),
];
const SEARCH_HELP = 'Type any word a setting uses: its name, what it does, or one of its choices.';

/** Where the help runs past its rows — a narrow screen — the last row takes what it can of the rest and ends in `…`,
 *  never stopping mid-sentence as if that were all. Plain there: a cut must not leave a code span open. */
const cutLast = (all: readonly HelpLine[], width: number): HelpLine => {
  const last = all[HELP_ROWS - 1] ?? { text: '', second: false };
  return { ...last, text: clipWords(`${last.text} ${all[HELP_ROWS]?.text ?? ''}`.replaceAll('`', ''), width) };
};

/** The daemon's answer to what was typed in this row (task row 127), wrapped: red where it refused. */
const answeredOf = (row: SettingRow | null, at: At, width: number): readonly HelpLine[] => {
  const answer = row !== null && at.said?.row === row.id ? at.said : undefined;
  return answer === undefined ? [] : wrapPlain(answer.text, width).map((text): HelpLine => ({ text, second: true, said: answer.bad ? 'red' : 'text' }));
};

const helpLines = (row: SettingRow | null, s: SettingsInput, o: { readonly at: At; readonly room: number }): readonly (readonly Cell[])[] => {
  const width = Math.max(1, o.room - INDENT);
  const help: readonly HelpLine[] = row === null ? [{ text: SEARCH_HELP, second: false }] : rowHelp(row, s, { at: o.at, width });
  // The answer comes first: it is what you are waiting to read. The help follows only where it fits whole — a cut would
  // run the answer's last words into the help's first.
  const answered = answeredOf(row, o.at, width);
  const all = answered.length === 0 ? help : answered.length + help.length <= HELP_ROWS ? [...answered, ...help] : answered;
  const said = all.length <= HELP_ROWS ? all : [...all.slice(0, HELP_ROWS - 1), cutLast(all, width)];
  const cells = said.map((l): readonly Cell[] => (l.second ? [indent(), ...marked(l.text, l.said ?? 'overlay1')] : [indent(), c(inkOf('subtext0'), l.text)]));
  return [BLANK, [indent(), c(inkOf('overlay0'), RULE.repeat(Math.max(0, o.room - INDENT)))], ...cells, ...Array.from({ length: HELP_ROWS - said.length }, () => BLANK)];
};

// ── The legend ────────────────────────────────────────────────────────────────────────────────────────────────
const TAIL: readonly Key[] = [
  { key: '?', word: 'details' },
  { key: '↑↓', word: 'move' },
  { key: 'tab', word: 'next tab' },
  { key: '/', word: 'search' },
  { key: 'esc', word: 'close' },
];
const SEARCHING: readonly Key[] = [
  { key: '↑↓', word: 'move' },
  { key: 'esc', word: 'clear the search' },
];

/** What the row the bar is on answers, first: the legend and the row say the same verb (R7). */
const rowKeys = (row: SettingRow | null, s: SettingsInput): readonly Key[] => {
  if (row === null || row.kind === 'fact') return [];
  if (row.kind === 'go') return row.verb(s) === '' ? [] : [{ key: '↵', word: row.verb(s) }];
  if (row.kind === 'typed') return [{ key: '↵', word: row.verb ?? CHANGE }];
  const enter = row.enter?.(s) ?? null;
  return [{ key: '←→', word: 'change' }, ...(enter === null ? [] : [{ key: '↵', word: enter.verb }])];
};

const keysOf = (row: SettingRow | null, s: SettingsInput, at: At): readonly Key[] => {
  if (at.input !== null) return [{ key: '↵', word: 'keep it' }, { key: 'esc', word: 'cancel' }];
  return [...rowKeys(row, s), ...(at.search === null ? TAIL : SEARCHING)];
};

/** What each chip costs beside its name: a cell of air either side, and the cell between it and the next. */
const CHIP_CHROME = 3;
const MORE = '…';

/** The tab names as the chips can hold them: whole where they fit, and on a narrow screen the longest one cut to fit
 *  with `…`, one cell at a time — as the tab strip cuts a label (`cockpit-tabs.ts`) — so all six stay on screen and
 *  a click still finds each (the chips' own columns are read off these names, `dialog.ts chipAt`). */
const fittedTabs = (room: number): readonly string[] => {
  const names = TABS.map((t) => t.name);
  const over = (): number => INDENT + names.reduce((n, name) => n + widthOf(name) + CHIP_CHROME, 0) - room;
  while (over() > 0) {
    const longest = names.reduce((at, name, i) => (widthOf(name) > widthOf(names[at] ?? '') ? i : at), 0);
    const name = names[longest] ?? '';
    if (widthOf(name) <= widthOf(MORE) + 1) break;
    names[longest] = `${takeCells(name.replace(MORE, ''), widthOf(name) - widthOf(MORE) - 1)}${MORE}`;
  }
  return names;
};

/** The dialog, laid out to at most `SETTINGS_ROOM` columns of the width every dialog is given. */
export const settingsDialog = (s: SettingsInput, at: At, wide: number): Modal => {
  const room = Math.min(wide, SETTINGS_ROOM);
  const laid: Laid = { bar: at.row, room, input: at.input };
  const lines = padded(at.search === null ? tabLines(TABS[at.tab] ?? { name: '', groups: [] }, s, laid) : searchLines(at.search, s, laid), s);
  const row = barRow(TABS, at, s);
  const barLine = lines.findIndex((l) => l.pick === at.row);
  return {
    id: 'settings',
    kind: 'opened',
    title: `Settings · ${folderName(s.folder)} · changes save automatically`,
    sections: fittedTabs(room),
    section: at.search === null ? at.tab : NONE_OPEN,
    ...(at.search === null ? {} : { input: at.search, placeholder: 'type to find any setting', inputMark: SEARCH_MARK }),
    cells: lines.map((l) => l.cells),
    picks: lines.map((l) => l.pick),
    ...(barLine < 0 ? {} : { at: barLine }),
    pinned: helpLines(row, s, { at, room }),
    keys: keysOf(row, s, at),
  };
};

/** What the rows read, off the frame: the daemon's answer, and what this client holds and can show. */
export const settingsIn = (f: FrameInput): SettingsInput => ({
  view: f.extra.settings ?? null,
  theme: f.look.theme,
  ui: f.ui,
  fronts: f.fronts,
  browser: f.conversation.screen.browser,
  relay: f.conversation.screen.relay, phone: f.conversation.screen.phone,
  folder: f.repoPath === '' ? f.cwd : f.repoPath,
  now: f.conversation.now,
  still: motionHeldBy(process.env, f.glyphs),
});

/** The dialog as the K3 demo draws it — a folder on its defaults, nothing connected — typed once
 *  here beside the builder, so a golden and the frame it gates cannot come from two constructions (R7). */
const DEMO_VIEW: SettingsView = {
  ownWork: { held: null, sets: true, chat: '' },
  contextSize: { tokens: null, wins: '' },
  drives: [],
  effort: 'medium',
  review: 'on',
  suggest: 'on',
  prReviews: false,
  publishing: 'ask',
  planChat: false,
  fast: '',
  marks: 'dots',
  limits: { goalUsd: 20, dayUsd: 50, workers: 6, here: 6, holds: 8 },
  browser: '',
  learn: { idle: false, decisions: false },
  linear: { connected: false, team: '' },
  slack: { connected: false, paired: false },
  relay: false,
  context: [],
  endpoints: [],
  logins: [],
  maskedLogins: 0,
  chatgpt: false,
  off: [],
  rules: { fresh: 'here', held: [], here: true },
  about: { version: '0.1.0', build: '', bootAt: 0, home: '~/.briefy', jail: 'seatbelt', latest: '', checkedAt: 0, checks: true, auto: true, skipped: [] },
};
export const SETTINGS_DEMO: SettingsInput = {
  view: DEMO_VIEW,
  theme: 'clay',
  ui: { marks: 'dots', profile: 'auto-edits', shadow: { state: 'off', line: '', mayConfirm: false }, motion: true, details: false, mouse: true },
  fronts: null,
  browser: null,
  relay: false, phone: false,
  folder: '/work/alpha',
  now: 0,
};
