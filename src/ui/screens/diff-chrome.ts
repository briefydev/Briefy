// Changes owns only the supplied inside rectangle. The tab strip and the board's keys are its caller's.
// Like the existing file accordion, the list keeps names under folders and counts against one quiet edge.
import type { RowChange } from '../../core/board-row.js';
import { leftSaid, lockSaid, type Changed } from '../../core/changes.js';
import { eachCell } from '../../core/width.js';
import type { Look } from '../caps.js';
import { between, cellsWide, clipMiddle, clipWords, takeCells } from '../paint/lay.js';
import { bold, c, p, row, unbold, widthOf, type Cell, type Ink, type Row } from '../paint/model.js';
import { surfaceBackground } from '../paint/paint.js';
import type { ReviewHunk } from '../review.js';
import { wrapRuns } from './wrap.js';
import { evidenceCells, evidenceSplit } from '../verification.js';

export type ChangesView = {
  readonly task: { readonly id: string; readonly title: string; readonly glyph: '●' | '✓' | '✕'; readonly model: string; readonly summary: string; readonly change?: RowChange };
  readonly scope: 'branch' | 'turn' | 'uncommitted';
  readonly upTo: string;
  readonly hunks: readonly ReviewHunk[];
  readonly files?: readonly Changed[];
  /** The lock files the change holds, said under its counts and never listed (`changes.ts lockSaid`). */
  readonly quiet?: readonly Changed[];
  /** What its checkout holds and no commit has, said there too (`changes.ts leftSaid`). */
  readonly uncommitted?: readonly string[];
  /** Same partial-file contract as diffDoc: absent means the supplied hunks are complete. */
  readonly loaded?: readonly string[];
  readonly fileErrors?: Readonly<Record<string, string>>;
  /** The retained empty-state rows replace files and hunks beneath this renderer's task head. */
  readonly empty?: readonly Row[];
  readonly selected: string | null;
  readonly viewed: readonly string[];
  /** A window into the selected file's existing hunks; scrolling never reads another diff. */
  readonly hunkTop?: number;
  readonly left?: number | undefined;
};

const LEAD = 1;
const TITLE = 3;
const SUMMARY_LINES = 2;
const SHORT_SHA = 7;
/** **What the Changes pane shows, said as a plain label**, never as tabs: only the branch is served (`board-task-pane.ts
 *  changesOf`) and nothing switches the scope, and a screen shows only what can be chosen (the owner, 2026-11-28). Drawn
 *  as tabs, `branch  last turn  uncommitted` offered two choices nobody could pick, and read as one phrase (walk 2). When
 *  the other two are served they come back as real tabs, through the one drawing of a row of tabs (`board-tabs.ts`). */
const SCOPE_SAID: Readonly<Record<ChangesView['scope'], string>> = { branch: 'whole branch', turn: 'last turn', uncommitted: 'uncommitted' };
const FOOT = [{ key: '↑↓', word: 'file' }, { key: '⏎', word: 'whole diff' }, { key: '[ ]', word: 'tabs' }, { key: 'esc', word: 'back' }];

/** A title cut at a word — unless that leaves most of its room empty, where it is cut inside the word: in sixteen
 *  columns `Add scripts/soak.sh that prints…` read `Add…`, and `Add scripts/soa…` fits (seen live 2026-11-27). */
const titleCut = (title: string, room: number): string => {
  const atWord = clipWords(title, room);
  return widthOf(title) <= room || widthOf(atWord) * HALF >= room ? atWord : `${takeCells(title, Math.max(0, room - 1)).trimEnd()}…`;
};
const HALF = 2;

/** Facts have their own room: shortening the title never eats a model or turns a SHA into a different SHA. */
const head = (v: ChangesView, width: number): Row => {
  const fact = clipMiddle(`#${v.task.id} · ${v.task.model}`, Math.max(1, width - TITLE - 1));
  const title = titleCut(v.task.title, Math.max(0, width - TITLE - widthOf(fact) - 1));
  const left = [p(' '), c('t3', v.task.glyph), p(' '), bold(c('t1', title))];
  return row('none', [...left, p(' '.repeat(Math.max(1, width - cellsWide(left) - widthOf(fact)))), c('t3', fact)]);
};

/** The scope's row: its label, and the commit it is read up to at the right where there is one — on a row of its own
 *  where the two do not fit side by side. */
const scopes = (v: ChangesView, width: number): readonly Row[] => {
  const said = c('t3', SCOPE_SAID[v.scope]);
  const sha = v.upTo === '' ? '' : `up to ${v.upTo.slice(0, SHORT_SHA)}`;
  const room = width - LEAD;
  const gap = room - widthOf(said.text) - widthOf(sha);
  if (gap > 0) return [row('none', [p(' '), said, p(' '.repeat(gap)), c('t4', sha)])];
  return [...wrapRuns([said], room).map((line) => row('none', [p(' '), ...line])), ...(sha === '' ? [] : [row('none', [p(' '.repeat(Math.max(LEAD, width - widthOf(sha)))), c('t4', sha)])])];
};

/** **The summary, at most `SUMMARY_LINES` lines.** Each line of its text is laid by itself: as one run a line break
 *  measured nothing and two lines read as one word (`with two teststests run: none recorded`, 2026-11-27). What is
 *  left out is marked: the second line stopped mid-phrase and looked whole. */
const summaryLines = (text: string, room: number): readonly (readonly Cell[])[] => {
  const lines = text.split('\n').filter((line) => line.trim() !== '').flatMap((line) => wrapRuns([c('prose', line)], room));
  // No summary keeps its one empty row: the files below it stand where they stood.
  if (lines.length === 0) return [[]];
  if (lines.length <= SUMMARY_LINES) return lines;
  const last = (lines[SUMMARY_LINES - 1] ?? []).map((cell) => cell.text).join('').trimEnd();
  return [...lines.slice(0, SUMMARY_LINES - 1), [c('prose', clipWords(`${last}…`, room))]];
};

/** The lines under a change's summary, each only where it has something to say: its lock files (`changes.ts lockSaid`),
 *  and what its checkout holds that no commit has (`leftSaid`) — wrapped as the changed lines are, never cut. */
export const asideRows = (v: { readonly quiet?: readonly { readonly file: string }[] | undefined; readonly uncommitted?: readonly string[] | undefined }, width: number, ink: Ink = 't3'): readonly (readonly Cell[])[] =>
  [lockSaid(v.quiet ?? []), leftSaid(v.uncommitted ?? [])].filter((said) => said !== '').flatMap((said) => wrapRuns([c(ink, said)], Math.max(1, width)));

export const changesHead = (v: ChangesView, width: number): readonly Row[] => {
  if (v.empty !== undefined) return [head(v, width), row('none', [])];
  // The row's words, and under them what its checks said (`verification.ts checksLine`) on rows of its own, wrapped
  // and never cut: laid in the summary's two lines, a summary that wrapped pushed the checks behind the cut.
  const { said, evidence } = evidenceSplit(v.task.summary);
  const summary = summaryLines(said, width - LEAD);
  const totals = v.task.change;
  return [
    head(v, width), ...scopes(v, width), row('none', []),
    ...summary.map((line) => row('none', [p(' '), ...line])),
    ...evidence.flatMap((line) => wrapRuns(evidenceCells(line), width - LEAD)).map((cells) => row('none', [p(' '), ...cells])),
    row('none', [p(' '), c('t3', totals === undefined ? 'changes not counted yet' : `+${String(totals.added)} −${String(totals.removed)} in ${String(totals.files)} file${totals.files === 1 ? '' : 's'}`)]),
    ...asideRows(v, width - LEAD).map((cells) => row('none', [p(' '), ...cells])),
    row('none', []),
  ];
};

/** Wrap whole key/word pairs, so a narrow pane never advertises a key whose action has been cut away. */
const keyRows = (pairs: readonly { readonly key: string; readonly word: string }[], width: number): readonly Row[] => {
  const rows: Row[] = [];
  let cells: Cell[] = [p(' ')];
  for (const pair of pairs) {
    const next = [c('t2', pair.key), p(' '), c('t4', pair.word)];
    if (cellsWide(cells) > LEAD && cellsWide(cells) + KEY_GAP + cellsWide(next) > width) {
      rows.push(row('none', cells));
      cells = [p(' ')];
    }
    cells.push(...(cells.length === 1 ? [] : [p(' '.repeat(KEY_GAP))]), ...next);
  }
  return [...rows, row('none', cells)];
};
const KEY_GAP = 4;

export const changesFoot = (width: number): readonly Row[] => [row('none', []), ...keyRows(FOOT, width)];

const WHITE = 255;
const SHEEN = 0.03;
const RADIX = 16;
const CHANNEL_DIGITS = 2;
const CHANNEL_COUNT = 3;
const CHANNELS = Array.from({ length: CHANNEL_COUNT }, (_, i) => 1 + i * CHANNEL_DIGITS);

/** The shared pick ground with 3% white at its left fading to none at its right, at truecolor alone. */
export const changesPick = (cells: readonly Cell[], width: number, look: Look): Row => {
  const padded = between([...cells, p(' '.repeat(width))], 0, width);
  const bg = surfaceBackground('pick', look);
  if (look.depth !== 'truecolor' || bg === null) return row('pick', padded);
  const rgb = CHANNELS.map((at) => Number.parseInt(bg.slice(at, at + CHANNEL_DIGITS), RADIX));
  const out: Cell[] = [];
  let x = 0;
  for (const cell of padded) {
    eachCell(cell.text, (text, cols) => {
      const last = out.at(-1);
      if (cols === 0 && last !== undefined) {
        out[out.length - 1] = { ...last, text: last.text + text };
        return;
      }
      const alpha = SHEEN * (1 - x / Math.max(1, width - 1));
      const ground = `#${rgb.map((n) => Math.round(n + (WHITE - n) * alpha).toString(RADIX).padStart(CHANNEL_DIGITS, '0')).join('')}`;
      out.push({ ...cell, text, paint: { ...cell.paint, bg: ground } });
      x += cols;
    });
  }
  return row('pick', out);
};

/** A regular file title: t1's inherited bold belongs only to the selected row and heads. */
export const changesFile = (f: Changed, o: { readonly width: number; readonly selected: boolean; readonly viewed: boolean }): readonly Cell[] => {
  const name = f.file.slice(f.file.lastIndexOf('/') + 1);
  const counts = [c('ok', `+${String(f.added)}`), p(' '), c('fail', `−${String(f.removed)}`), c('t3', o.viewed ? '  ✓' : '   ')];
  const title = c('t1', clipMiddle(name, Math.max(1, o.width - TITLE - cellsWide(counts) - 1)));
  const left = [p(' '.repeat(TITLE)), o.selected ? bold(title) : unbold(title)];
  return [...left, p(' '.repeat(Math.max(1, o.width - cellsWide(left) - cellsWide(counts)))), ...counts];
};
