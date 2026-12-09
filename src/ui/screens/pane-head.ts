// The head of a worker's pane and the line under its live line (the design, 2026-10-22): what it was asked, as the
// first message on a tinted band — the way the reference CLIs set your own line — and its plan as one row of steps,
// `✔ read the fetcher   ◼ add the before cursor   ◻ test it` (the reference CLI's task list); under the live line,
// `⎿  Next: <the step after this one>`, as that CLI says it under its spinner.
import { wrapPlain } from '../markdown.js';
import { build, cellsWide, clipWords } from '../paint/lay.js';
import { bold, c, owned, p, row, widthOf, type Cell, type Row } from '../paint/model.js';
import { GLYPHS, result } from './parts.js';
import { nextOf, type Plan, type PlanItem } from '../../core/worker-plan.js';

/** The brief's lines the band shows shut: its first line, wrapped to two rows at most. */
const BRIEF_ROWS = 2;
/** The band's own air: a column each side of its words. */
const BAND_AIR = 1;
const OPEN_WORD = 'brief';

/** **What the worker was asked, first** (the design's brief band): the brief's first line on the raised ground, `❯`
 *  before it and `▸ brief` at its right edge — a press opens the whole brief, `▾ brief`. Keyed `task:brief` in the one
 *  fold map. Nothing for a task with no brief. */
export const briefRows = (brief: string, o: { readonly taskId: string; readonly open: boolean; readonly to: number }): readonly Row[] => {
  const text = o.open ? brief.trim() : (brief.trim().split('\n')[0] ?? '');
  if (text === '') return [];
  const hint = `${o.open ? GLYPHS.open : GLYPHS.fold} ${OPEN_WORD}`;
  const lead = `${GLYPHS.prompt} `;
  const room = Math.max(1, o.to - widthOf(lead) - BAND_AIR - BAND_AIR - widthOf(hint) - 1);
  const wrapped = text.split('\n').flatMap((line) => wrapPlain(line, room));
  const shown = o.open || wrapped.length <= BRIEF_ROWS ? wrapped : [...wrapped.slice(0, BRIEF_ROWS - 1), clipWords(wrapped.slice(BRIEF_ROWS - 1).join(' '), room)];
  const hit = { kind: 'call' as const, id: 'brief', open: o.open, next: !o.open };
  return shown.map((line, i) => {
    const b = build('raise').pad(BAND_AIR).put(i === 0 ? 't3' : 'plain', i === 0 ? lead : ' '.repeat(widthOf(lead))).put('prose', line);
    // The band's ground spans the pane: `stream-pane.ts grounded` carries the row's onto its cells.
    return i === 0 ? owned(b.endAt(o.to - BAND_AIR, 't3', hint).row(), hit) : b.row();
  });
};

/** Three columns between the steps, the way the reference CLI's row of tasks is spaced. */
const STEP_GAP = '   ';
/** A step's words at most, before the row says how many more it holds — the one being done gets the most. */
const STEP_WORDS = 30;
const DOING_WORDS = 56;

const stepCells = (item: PlanItem, room: number): readonly Cell[] => {
  const words = clipWords(item.text, Math.max(1, room));
  if (item.state === 'done') return [c('ok', '✔ '), c('t4', words)];
  return item.state === 'doing' ? [c('accent', '◼ '), bold(c('t1', words))] : [c('t2', `◻ ${words}`)];
};

/** The steps as cells, `STEP_GAP` apart. */
const joinedSteps = (steps: readonly (readonly Cell[])[]): readonly Cell[] => steps.flatMap((s, i) => (i === 0 ? s : [p(STEP_GAP), ...s]));

/** **The plan as one row**: every step where they fit; else the done ones counted (`✔ 3 done`), the one being done, and
 *  the steps to do while they fit, the rest counted (`◻ +2`). The one being done is cut last. */
export const planRow = (plan: Plan | undefined, to: number): Row | null => {
  const items = plan?.items ?? [];
  if (items.length === 0) return null;
  const all = joinedSteps(items.map((item) => stepCells(item, item.state === 'doing' ? DOING_WORDS : STEP_WORDS)));
  if (cellsWide(all) <= to) return row('base', all);
  const done = items.filter((item) => item.state === 'done').length;
  const doing = items.filter((item) => item.state === 'doing');
  const todo = items.filter((item) => item.state === 'todo');
  const doneCells = done === 0 ? [] : [[c('ok', '✔ '), c('t4', `${String(done)} done`)]];
  const fit = (shown: number, doingRoom: number = DOING_WORDS): readonly Cell[] => joinedSteps([
    ...doneCells,
    ...doing.map((item) => stepCells(item, doingRoom)),
    ...todo.slice(0, shown).map((item) => stepCells(item, STEP_WORDS)),
    ...(todo.length === shown ? [] : [[c('t3', `◻ +${String(todo.length - shown)}`)]]),
  ]);
  for (let shown = todo.length; shown >= 0; shown -= 1) {
    const cells = fit(shown);
    if (cellsWide(cells) <= to) return row('base', cells);
  }
  // Nothing more to fold: the step being done gives up its words to what is left of the row.
  return row('base', fit(0, Math.max(1, to - cellsWide(fit(0, 1)) + 1)));
};

/** `⎿  Next: add the before cursor` — the step after this one, under the live line; nothing where none is left. */
export const nextRow = (plan: Plan | undefined, to: number): readonly Cell[] | null => {
  const next = nextOf(plan);
  return next === null ? null : result([c('t3', `Next: ${clipWords(next, Math.max(1, to - widthOf('  ⎿  Next: ')))}`)], [], to).cells;
};
