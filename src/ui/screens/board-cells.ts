// The board's row cells, resolved only after the viewport cut. Logical state remains in board-model's KINDS.
import { bold, c, p, unbold, widthOf, type Cell } from '../paint/model.js';
import { clipWords, padEnd, takeCells } from '../paint/lay.js';
import { movingGlyph, type Moment } from '../paint/moving.js';
import { kOf } from '../paint/units.js';
import type { RowPlan } from '../../core/board-row.js';
import type { BoardKind, BoardRow } from './board-model.js';
import { markOf } from './cockpit-sidebar.js';
import { prRowCells } from './board-pr.js';

const HALF = 0.5;
const THREE_QUARTERS = 0.75;
/** How far a plan is, or null where none has a step done yet: a mark that says nothing began is not a running row's. */
const progress = (plan: RowPlan | undefined): string | null => {
  const fraction = plan === undefined || plan.total === 0 ? 0 : plan.done / plan.total;
  return fraction >= THREE_QUARTERS ? '◕' : fraction >= HALF ? '◑' : fraction > 0 ? '◔' : null;
};
/** Steady, as the bar's is: dimmed, the working ink turns grey, and a grey mark says nothing runs. */
const workingMark = (plan: RowPlan | undefined): Cell => {
  const mark = markOf('working');
  return bold(c(mark.ink, progress(plan) ?? mark.text));
};
const ASKS: ReadonlySet<BoardKind> = new Set(['answer', 'asks', 'card', 'turn']);
const WORKS: ReadonlySet<BoardKind> = new Set(['working', 'starting', 'planning']);
export const boardMark = (kind: BoardKind, plan: RowPlan | undefined, at: Moment, fallback: Cell): Cell => {
  if (ASKS.has(kind)) return bold(c('warn', '◆'));
  if (WORKS.has(kind)) return workingMark(plan);
  if (kind === 'merge' || kind === 'ready') return bold(c('ok', '✓'));
  if (kind === 'failed') return bold(c('fail', '✗'));
  if (kind === 'landing') return movingGlyph('meter', '↑', at);
  return fallback;
};

/** Clocks retain their descriptor and right alignment when the painter updates them in place. */
const fitted = (cell: Cell, width: number): Cell => {
  const text = takeCells(cell.text, width).padStart(width);
  return cell.live?.kind === 'clock' && text.trimStart() === cell.text
    ? { ...cell, text, live: { ...cell.live, pad: width } } : { ...cell, text };
};
const AGENT_WIDTH = 6;
const AGE_WIDTH = 5;
const AGE_GAP = 2;
const HOURS_PER_DAY = 24;
const daysOf = (hours: number): string => {
  const days = Math.floor(hours / HOURS_PER_DAY);
  return `${String(days).length < AGE_WIDTH ? String(days) : kOf(days)}d`;
};
/** Keep both units where they fit, then the largest unit; old rows use the shared compact number words. */
const rowAge = (text: string): string => {
  if (widthOf(text) <= AGE_WIDTH) return text;
  const joined = text.replaceAll(' ', '');
  if (widthOf(joined) <= AGE_WIDTH) return joined;
  const major = /^(\d+)([a-z])/u.exec(joined);
  const word = major?.[0] ?? joined;
  const compact = widthOf(word) > AGE_WIDTH && major?.[2] === 'h'
    ? daysOf(Number(major[1])) : word;
  return clipWords(compact, AGE_WIDTH);
};
/** The board's agent word, shared by row columns and inspector identity. */
export const boardAgentDisplay = (agent: string): string => takeCells(agent, AGENT_WIDTH);
const TITLE_FROM = 3;
const WIDE = 50;
const STATUS_GAP = 2;
const HALVES = 2;
/** The title keeps at least half: a long reason is cut there, and the row's details say it whole. */
const reasonIn = (r: BoardRow, room: number): Cell => (r.reasoned === true ? c(r.word.ink, clipWords(r.word.text, Math.max(0, Math.floor(room / HALVES)))) : r.word);
const agedTime = (r: BoardRow): Cell => {
  const raw = r.time ?? c('t4', '');
  const age = rowAge(raw.text);
  return age === raw.text ? raw : c(raw.ink, age);
};
/** With no column for the word, a waiting row's reason stands where its age does: why it waits is worth more. */
const tailOf = (r: BoardRow, w: number, o: { readonly wide: boolean }): Cell => (!o.wide && r.reasoned === true ? reasonIn(r, w - TITLE_FROM) : agedTime(r));
/** Full inside width: glyph at 1, title at 3; the agent starts 12 columns left of the right edge. */
export const boardRowCells = (r: BoardRow, w: number, o: { readonly selected: boolean }): readonly Cell[] => {
  const wide = w >= WIDE && r.pr === undefined;
  const time = tailOf(r, w, { wide });
  const timeWidth = Math.min(widthOf(time.text), Math.max(0, w - TITLE_FROM));
  const agentAt = w - AGENT_WIDTH - AGE_GAP - AGE_WIDTH;
  const status = wide ? reasonIn(r, agentAt - STATUS_GAP - TITLE_FROM).text : '';
  const tailAt = wide ? agentAt - STATUS_GAP - widthOf(status) : w - timeWidth;
  const titleWidth = Math.max(0, tailAt - TITLE_FROM - 1);
  const weigh = (cell: Cell): Cell => cell.ink === 't1' && o.selected ? bold(cell) : unbold(cell);
  const named = r.pr === undefined ? [c('t1', padEnd(clipWords(r.title, titleWidth), titleWidth))] : prRowCells(r, r.pr, timeWidth === 0 ? Math.max(0, w - TITLE_FROM) : titleWidth);
  const cells = [p(' '), r.mark, p(' '), ...named.map(weigh)];
  if (wide) cells.push(p(' '), { ...r.word, text: status }, p('  '), c('t4', padEnd(boardAgentDisplay(r.agent ?? ''), AGENT_WIDTH)));
  const used = cells.reduce((n, cell) => n + widthOf(cell.text), 0);
  return [...cells, p(' '.repeat(Math.max(0, w - used - timeWidth))), fitted(time, timeWidth)];
};
