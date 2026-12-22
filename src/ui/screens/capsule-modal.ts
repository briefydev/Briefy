// `+`'s capsule, laid out (`capsule.ts` says what it holds, `capsule-box.ts` draws the glass): the bar — the worker chip,
// the line you type, ↵ — and under the glass one status line; or, with the panel open, the search, the pinned four, and
// the workers. Each part a press means something on carries its act (`Zone`), read back by the pointer (M1).
//
// **It moves like glass** (the owner, 2026-10-13: "the smoothness level should be similar to swift liquid glass UI"):
// the panel grows down out of the bar and back into it on the motion clock (`motion.ts`, seven frames), eased out both
// ways — most of the way in the first frames, the last row landing softly; the status line rides the glass's foot.
// Motion off — the developer's word, a screen reader, ASCII — every frame is the settled one.
import { OWN_EFFORT } from '../../harness/effort.js';
import { iconCell } from '../paint/icons.js';
import { bold, c, widthOf, type Cell } from '../paint/model.js';
import { clipWords, takeCells } from '../paint/lay.js';
import { wrapPlain } from '../markdown.js';
import { groundOf, inkOf, type ChromeInk } from '../theme.js';
import { shortOf } from '../../providers/models.js';
import { askingKey, choicesOf, draftOf, nameOf, planOn, rowsOf, TASK, wayOn, wayWord, whoOf, type FormRow, type NewPick, type Panel, type Who } from '../new-form.js';
import { rangeOf } from '../editor.js';
import { fieldText } from './field-text.js';
import { wrapRuns } from './wrap.js';
import { barRows, briefyFront, briefyReady, entriesOf, MERGES, opened, pinsOf, type Entry } from '../capsule.js';
import { modelName } from './model-words.js';
import { branchOf, makeCells, MASK, NONE_HERE, openingLine, placeholderOf, READING, wayLines } from './new-form-words.js';
import type { Capsule, Zone } from './capsule-box.js';
import { extent } from './glass.js';
import type { FrameInput } from './frame.js';
import type { Modal } from './cockpit.js';

/** The columns the capsule's words are laid out to: a launcher's width, narrower on a narrow screen. */
const WIDE = 60;
/** The glass's own rows: the rim and the foot. */
const EDGES = 2;
const BETWEEN = ' · ';
/** Air between the worker chip and the line: a gap, not a rule — a drawn bar read as a second edge (the owner, 2026-12-11). */
const GAP = '  ';
/** A panel row's lead — `❯ ` on the row the bar is on — and the air between its names and what they say. */
const LEAD = 2;
const AIR = 2;
const MARK_COLS = 2;
const MIN_LABEL = 6;
const HALF = 2;
/** The search's `⌕ ` and its caret. */
const SEARCH_LEAD = 3;
/** The fold's `›` at the row's end, and the cell of air before it. */
const FOLD_END = 2;
const CARET: Cell = { ...c(inkOf('text'), ' '), paint: { inverse: true } };

/** One part of a row: its cells, and what a press on it does. */
type Part = { readonly cells: readonly Cell[]; readonly act?: string };
/** A row laid out: its cells, and the zone of each part that does something. */
type Laid = { readonly cells: readonly Cell[]; readonly zones: readonly Zone[] };

const part = (ink: ChromeInk | 'plain', text: string, act?: string): Part => ({ cells: [c(ink === 'plain' ? 'plain' : inkOf(ink), text)], ...(act === undefined ? {} : { act }) });
const cellsWide = (cells: readonly Cell[]): number => cells.reduce((n, x) => n + widthOf(x.text), 0);

/** Parts laid along a row, left to right. */
const laid = (parts: readonly Part[]): Laid => {
  let at = 0;
  const zones: Zone[] = [];
  for (const p of parts) {
    const w = cellsWide(p.cells);
    if (p.act !== undefined && w > 0) zones.push({ from: at, to: at + w, act: p.act });
    at += w;
  }
  return { cells: parts.flatMap((p) => p.cells), zones };
};
const plain = (cells: readonly Cell[]): Laid => ({ cells, zones: [] });
const BLANK: Laid = plain([]);

/** Wrap the status without losing the model and effort's click targets. The wrapper only drops edge spaces. */
const statusRows = (parts: readonly Part[], width: number): readonly Laid[] => {
  const row = laid(parts);
  const source = row.cells.map((cell) => cell.text).join('');
  let offset = 0;
  return wrapRuns(row.cells, Math.max(1, width)).map((cells) => {
    const text = cells.map((cell) => cell.text).join('');
    const start = source.indexOf(text, offset);
    const from = widthOf(source.slice(0, start));
    const to = from + cellsWide(cells);
    offset = start + text.length;
    const zones = row.zones.filter((zone) => zone.from < to && zone.to > from).map((zone) => ({ ...zone, from: Math.max(from, zone.from) - from, to: Math.min(to, zone.to) - from }));
    return { cells, zones };
  });
};

/** Keep whole keyboard hints and their click targets when the panel narrows. */
const keyRows = (parts: readonly Part[], width: number): readonly Laid[] => {
  const rows: Laid[] = [];
  let line: Part[] = [];
  let used = 0;
  for (const p of parts) {
    const size = cellsWide(p.cells);
    if (used > 0 && used + BETWEEN.length + size > width) {
      rows.push(laid(line));
      line = [];
      used = 0;
    }
    if (used > 0) { line.push(part('overlay1', BETWEEN)); used += BETWEEN.length; }
    line.push(p);
    used += size;
  }
  return [...rows, laid(line)];
};

/** The draft stays a compact bar, with the insertion point always in view. */
const LINE_ROWS = 4;

/** The worker on the chip, as the list names it — Briefy, or a CLI the daemon has not named yet by its id. */
const chipWho = (pick: NewPick): Who => whoOf(pick).find((w) => w.id === pick.on) ?? { id: pick.on, name: nameOf(pick, pick.on), mark: '', warm: false, way: 'ready', unavailable: '' };

/** The bar: `◆ Briefy ⌄  the line▌   ↵` — the chip opens the panel, ↵ starts; a key-run CLI's line is its key, as dots.
 *  A long line wraps like the composer and follows the caret as it moves. The action stays on the last visible row. */
const barLines = (f: FrameInput, pick: NewPick, width: number): readonly Laid[] => {
  const who = chipWho(pick);
  const chip: Part = { cells: [...(who.mark === '' ? [] : [iconCell(inkOf('accent'), who.iconId ?? who.id, who.mark)]), bold(c(inkOf('text'), who.name)), c(inkOf('overlay1'), ' ⌄')], act: 'chip' };
  const draft = draftOf(f.ui);
  const secret = askingKey(pick);
  const typed = secret ? MASK.repeat((pick.key ?? '').length) : draft.text;
  const room = Math.max(1, width - cellsWide(chip.cells) - GAP.length - ' ↵'.length);
  const lines = fieldText({ text: typed, cols: Math.max(1, room - 1), rows: LINE_ROWS, cursor: secret ? typed.length : draft.cursor, selection: secret ? null : rangeOf(draft), placeholder: placeholderOf(pick) });
  const go = typed !== '' || pick.on !== TASK;
  const enter: Part = { cells: [c('plain', ' '), go ? bold(c(inkOf('accent'), '↵')) : c(inkOf('overlay0'), '↵')], act: 'enter' };
  const under = part('plain', ' '.repeat(cellsWide(chip.cells)));
  return lines.map((line, i) =>
    laid([i === 0 ? chip : under, part('plain', GAP), { cells: [...line, c('plain', ' '.repeat(Math.max(0, room - cellsWide(line))))] }, i === lines.length - 1 ? enter : part('plain', '')]),
  );
};

/** A choice ←→ change: `‹ opus-5 ›`, filled and its ends lit where the arrows are; `‹` steps back, the rest on. */
const choice = (row: FormRow, name: string, o: { readonly lit: boolean }): readonly Part[] => {
  const end = (text: string, act: string): Part => ({ cells: [o.lit ? bold(c(inkOf('accent'), text)) : c(inkOf('overlay0'), text)], act });
  const word: Cell = o.lit ? { ...bold(c(inkOf('panelBg'), ` ${name} `)), surface: groundOf('selectionBg') } : c(inkOf('subtext0'), ` ${name} `);
  return [end('‹', `step:${row}:-1`), { cells: [word], act: `step:${row}:1` }, end('›', `step:${row}:1`)];
};
const lit = (pick: NewPick, row: FormRow): { readonly lit: boolean } => ({ lit: pick.inRows === true && pick.row === row });
const joinedBy = (groups: readonly (readonly Part[])[]): readonly Part[] => groups.flatMap((g, i) => [...(i === 0 ? [] : [part('overlay0', BETWEEN)]), ...g]);

/** Briefy's worker model as the status line says it: the one chosen, else the role's own — '' before the daemon said. */
const briefyModel = (f: FrameInput, pick: NewPick): string => {
  const front = briefyFront(pick, f.fronts);
  if (front !== undefined) return modelName(front);
  const row = f.fronts?.roles.find((r) => r.role === 'worker');
  return row === undefined || row.model === '' ? '' : shortOf(row.model.split(':').slice(1).join(':'));
};

/** Briefy's status: `‹ opus-5-5 › · medium · ▸ you merge` — or, with no key to run on, the key it needs. */
const briefyStatus = (f: FrameInput, pick: NewPick): readonly Part[] => {
  if (!briefyReady(f.fronts)) return [part('overlay1', 'does it for you · '), part('accent', 'needs a key ›', 'enter')];
  const name = briefyModel(f, pick);
  const model = barRows(pick, f.fronts).includes('model') ? [choice('model', name, lit(pick, 'model'))] : name === '' ? [] : [[part('subtext0', name)]];
  // No effort chosen here is nothing to say: the CLI keeps its own.
  const effort = f.extra.settings?.effort ?? '';
  return joinedBy([...model, ...(effort === '' || effort === OWN_EFFORT ? [] : [[part('overlay1', effort)]]), [part('overlay1', MERGES[f.ui.profile])]]);
};

/** An agent's status: its model and effort to change, then where it works and how its work comes back — agents never
 *  merge on their own. */
const agentStatus = (f: FrameInput, pick: NewPick): readonly Part[] => {
  const { models, efforts } = choicesOf(pick);
  // '' is the CLI's own, which passes no flag.
  const named = (x: string): string => (x === '' ? 'default' : x);
  const chips = rowsOf(pick).map((row) => choice(row, row === 'model' ? named(shortOf(models[pick.model] ?? '')) : named(efforts[pick.effort] ?? ''), lit(pick, row)));
  const way = wayOn(pick);
  const branch = branchOf(f);
  const tail = way === 'ready' ? `own copy${branch === '' ? '' : ` of ${branch}`} · you merge after /done` : way === 'key' ? 'needs a key · paste it in the bar' : wayWord(way, planOn(pick));
  return joinedBy([...chips, [part('overlay1', tail)]]);
};

/** Quiet lines under the status line, wrapped to the glass. */
const quietRows = (text: string, width: number, ink: ChromeInk | 'warn' = 'overlay1'): readonly Laid[] =>
  wrapPlain(text, Math.max(1, width)).map((line) => plain([ink === 'warn' ? bold(c('warn', line)) : c(inkOf(ink), line)]));

/** Under the glass: the status line, then what is worth a line — why it did not open, that it is opening, why it signs in
 *  or wants a key, and the page that makes one. */
const underRows = (f: FrameInput, pick: NewPick, width: number): readonly Laid[] => {
  const name = nameOf(pick, pick.on);
  const status = statusRows(pick.on === TASK ? briefyStatus(f, pick) : agentStatus(f, pick), width);
  const make = makeCells(pick);
  return [
    ...status,
    ...(pick.refused === undefined ? [] : quietRows(pick.refused, width, 'warn')),
    ...(pick.opening === true ? quietRows(openingLine(pick, name), width) : wayLines(pick, name).flatMap((line) => quietRows(line, width))),
    ...(make === null ? [] : [plain(make)]),
  ];
};

const PAYS = { plan: 'your plan', api: 'API key', local: 'local' } as const;
/** What a panel row says of its worker: Briefy's model and what pays, or the key it needs; a CLI's way, or why it is
 *  greyed. */
const aboutOf = (f: FrameInput, pick: NewPick, e: Extract<Entry, { kind: 'who' }>): string => {
  if (e.who.id !== TASK) return e.who.unavailable !== '' ? e.who.unavailable : wayWord(e.who.way, e.who.plan);
  if (!e.ready) return 'does it for you · needs a key ›';
  const model = briefyModel(f, pick);
  return model === '' ? 'plans, codes, checks it for you' : `does it for you · ${model} · ${PAYS[briefyFront(pick, f.fronts)?.quota ?? 'api']}`;
};

/** The fold's row: `⋯ 3 more need a key`, and its `›` at the glass's edge. */
const foldParts = (entry: Extract<Entry, { kind: 'fold' }>, o: { readonly lit: boolean; readonly width: number }): readonly Part[] => {
  const said = clipWords(`⋯ ${String(entry.count)} more ${entry.word}`, o.width - LEAD - FOLD_END);
  return [part('overlay0', said), part('plain', ' '.repeat(Math.max(1, o.width - LEAD - 1 - widthOf(said)))), part(o.lit ? 'accent' : 'overlay0', '›')];
};

/** A worker's row: its mark, its name — bold in the accent under the bar, dim where it cannot run yet — and what it is. */
const whoParts = (entry: Extract<Entry, { kind: 'who' }>, o: { readonly lit: boolean; readonly column: number; readonly shortcut: string }): readonly Part[] => {
  const { who } = entry;
  const available = who.unavailable === '';
  const label = clipWords(who.name, Math.max(1, o.column - AIR - MARK_COLS));
  const name = o.lit ? bold(c(inkOf('accent'), label)) : c(inkOf(available ? 'text' : 'overlay0'), label);
  return [
    part('overlay1', o.shortcut),
    { cells: [iconCell(inkOf(available ? 'accent' : 'overlay0'), who.iconId ?? who.id, who.mark)] },
    { cells: [name] },
    part('plain', ' '.repeat(Math.max(1, o.column - widthOf(`${who.mark} ${label}`)))),
  ];
};

/** One row of the panel, the bar's row lit across the glass as a band of the focused ground. A greyed worker is said,
 *  never taken: a press on it moves nothing. */
const entryRows = (f: FrameInput, pick: NewPick, o: { readonly entry: Entry; readonly at: number; readonly lit: boolean; readonly column: number; readonly width: number }): readonly Laid[] => {
  const { entry, width } = o;
  const lead = part(o.lit ? 'accent' : 'plain', o.lit ? '❯ ' : '  ');
  const number = entry.kind === 'who' ? pinsOf(pick, f.fronts).findIndex((w) => w.id === entry.who.id) : -1;
  const shortcut = number < 0 ? '  ' : `${String(number + 1)} `;
  const prefix = laid([lead, ...(entry.kind === 'fold' ? foldParts(entry, o) : whoParts(entry, { ...o, shortcut }))]);
  const at = cellsWide(prefix.cells);
  const about = entry.kind === 'fold' ? [''] : wrapPlain(aboutOf(f, pick, entry), Math.max(1, width - at));
  const takes = entry.kind === 'fold' || entry.who.unavailable === '';
  return about.map((text, i) => {
    const ink: ChromeInk = !takes ? 'overlay0' : entry.kind === 'who' && !entry.ready ? 'yellow' : 'overlay1';
    const cells = [...(i === 0 ? prefix.cells : [c('plain', ' '.repeat(at))]), c(inkOf(ink), text), c('plain', ' '.repeat(Math.max(0, width - at - widthOf(text))))];
    return { cells: o.lit ? cells.map((x) => ({ ...x, surface: groundOf('activeRowBg') })) : cells, zones: takes ? [{ from: 0, to: width, act: `entry:${String(o.at)}` }] : [] };
  });
};

/** The panel's search, workers and keys, with the selected worker's row for short screens. */
const panelRows = (f: FrameInput, pick: NewPick, panel: Panel, width: number): { readonly rows: readonly Laid[]; readonly list: NonNullable<Capsule['list']> } => {
  const entries = entriesOf(pick, f.fronts);
  const column = Math.min(Math.max(0, ...entries.map((e) => (e.kind === 'who' ? widthOf(`${e.who.mark} ${e.who.name}`) : 0))) + AIR, Math.max(MIN_LABEL, Math.floor(width / HALF) - LEAD));
  const search = plain([c(inkOf('accent'), '⌕ '), c(inkOf('text'), panel.filter), CARET, ...(panel.filter === '' ? [c(inkOf('overlay0'), takeCells('search workers', width - SEARCH_LEAD))] : [])]);
  const pins = pinsOf(pick, f.fronts).length;
  const reading = pick.offers.length > 0 || panel.filter !== '' ? [] : quietRows(pick.read === true ? NONE_HERE : READING, width, 'overlay0');
  const none = entries.length === 0 ? quietRows(`no worker matches “${panel.filter}”`, width, 'overlay0') : [];
  const shortcuts = pins === 1 ? '1 shortcut' : `1–${String(pins)} shortcuts`;
  const keys = keyRows([part('overlay1', '↵ choose', 'enter'), part('overlay1', '↑↓ move'), ...(pins === 0 ? [] : [part('overlay1', shortcuts)]), part('overlay1', 'esc back', 'esc')], width);
  const head = [
    plain([bold(c(inkOf('text'), 'Choose a worker'))]),
    search,
    plain([c(inkOf('surface0'), '─'.repeat(Math.max(0, width)))]),
  ];
  const body = entries.flatMap((entry, at) => entryRows(f, pick, { entry, at, lit: at === panel.at, column, width }));
  const foot = [...none, ...reading, BLANK, ...keys];
  const at = Math.max(0, body.findIndex((r) => r.zones.some((z) => z.act === `entry:${String(panel.at)}`)));
  return { rows: [...head, ...body, ...foot], list: { head: head.length, foot: foot.length, at } };
};

/** The capsule as a dialog: the glass's rows cut to how far it has grown, the rows under it, and every row's zones. */
export const capsuleModal = (f: FrameInput, pick: NewPick, wide: number): Modal => {
  const width = Math.min(WIDE, wide);
  const panel = panelRows(f, pick.panel === undefined ? opened(pick, f.fronts) : pick, pick.panel ?? { filter: '', at: 0 }, width);
  const full = panel.rows;
  const bar = barLines(f, pick, width);
  // The panel grows out of the bar's own height and shrinks back to it: shut, the glass still shrinking keeps rows of air
  // under the bar; open, the panel shows as far as it has grown.
  const from = Math.min(bar.length, full.length);
  const way = Math.round(extent(f.motion.capsule, { open: pick.panel !== undefined }) * (full.length - from));
  const glass = pick.panel === undefined ? [...bar, ...Array.from({ length: way }, () => BLANK)] : full.slice(0, from + way);
  const under = pick.panel === undefined ? underRows(f, pick, width) : [];
  const list = pick.panel !== undefined && glass.length === full.length ? { list: panel.list } : {};
  const capsule: Capsule = { width, tallest: Math.max(full.length, bar.length + underRows(f, pick, width).length) + EDGES, under: under.map((r) => r.cells), zones: [...glass, ...under].map((r) => r.zones), ...list };
  return { id: 'newTask', kind: 'opened', title: '', cells: glass.map((r) => r.cells), capsule };
};
