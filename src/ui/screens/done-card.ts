// A worker's closing report on its pane, as the card that says it is done (the design, 2026-10-22): `✔ Done in 6m12s
// · 3 files +45 −12`, what it did in its own words under that, and its decisions behind one fold. It was the report's
// summary as a note under `Report`, which said the task was over nowhere a reader looks first.
import { blocksOf } from './blocks.js';
import { bold, c, owned, p, row, type Cell, type Row } from '../paint/model.js';
import { GLYPHS, result } from './parts.js';
import { clipWords } from '../paint/lay.js';
import { replyRows } from './reply.js';
import type { Report } from '../../workers/report.js';
import { plural } from '../../core/words.js';
import type { RowChange } from '../../core/board-row.js';

/** What the card is drawn from: the report — or, for a task that ended without one, its last words — how long the task
 *  ran, how it ended (`taskWord`: done, merged, failed, stopped), and whether its decisions are open. */
export type Done = { readonly report: Pick<Report, 'summary' | 'changes' | 'decisions'>; readonly span: string; readonly word: string; readonly id: string; readonly open: boolean; /** Why it ended, where it failed: the task's own line, under the head. */ readonly why?: string; /** What the work changed as git counts it, the row's own (`core/board-row.ts RowChange`); absent until the daemon has said it. */ readonly change?: RowChange };

/** The head's word and glyph for how a task ended. */
const HEADS: Readonly<Record<string, { readonly word: string; readonly glyph: string; readonly ink: 'ok' | 'fail' | 't3' }>> = {
  failed: { word: 'Ended', glyph: GLYPHS.cross, ink: 'fail' },
  stopped: { word: 'Stopped', glyph: '‖', ink: 't3' },
  closed: { word: 'Closed', glyph: '‖', ink: 't3' },
};
const DONE_HEAD = { word: 'Done', glyph: '✔', ink: 'ok' } as const;

/** Under the glyph, as a note's words are. */
const UNDER = 2;
/** A `⎿` row's lead: two spaces, the glyph, two spaces. */
const RESULT_LEAD = 5;

/** `✔ Done in 6m12s · 3 files +45 −12` — **the change as git counts it**, the number the Changes pane beside the card
 *  heads its list with, or none until the daemon has said it. It was summed from the worker's own report: a conversion
 *  that renamed six files read `16 files +648 −193` on the card and `9 files +71 −28` in the pane (the first-run walk,
 *  2026-11-28) — a worker's wording, where the plan binds what is said of a change to the change itself. */
const headCells = (d: Done): readonly Cell[] => {
  const files = d.change === undefined || d.change.files === 0 ? [] : [c('t2', ` · ${plural(d.change.files, 'file')}`), c('ok', ` +${String(d.change.added)}`), c('fail', ` −${String(d.change.removed)}`)];
  const head = HEADS[d.word] ?? DONE_HEAD;
  return [c(head.ink, `${head.glyph} `), bold(c('t1', `${head.word}${d.span === '' ? '' : ` in ${d.span}`}`)), ...files];
};

/** **The done card**: its head, the summary as prose under the glyph, and `▸ decisions (2)` — a press lists them. */
export const doneRows = (d: Done, to: number): readonly Row[] => {
  const width = Math.max(UNDER + 1, to);
  const said = replyRows(blocksOf(d.report.summary.trim()), { prose: width, full: width }).map((r) => ({ ...r, cells: [p(' '.repeat(UNDER)), ...r.cells.slice(1)] }));
  const decisions = d.report.decisions;
  const fold = decisions.length === 0 ? [] : [owned(row('base', [p(' '.repeat(UNDER)), c('t3', `${d.open ? GLYPHS.open : GLYPHS.fold} decisions (${String(decisions.length)})`)]), { kind: 'call', id: `${d.id}:decisions`, open: d.open, next: !d.open })];
  const listed = d.open ? decisions.map((text) => row('base', [p(' '.repeat(UNDER + UNDER)), c('t3', '· '), c('t2', text)])) : [];
  // Its first line, cut from its end: a red cut keeps a line's end (`parts.ts resultFit`), which for a held check is the
  // test's last output, not why it was held.
  const reason = (d.why ?? '').trim().split('\n')[0] ?? '';
  const why = reason === '' ? [] : [result([c('fail', clipWords(reason, Math.max(1, to - RESULT_LEAD)))], [], to)];
  return [row('base', headCells(d)), ...why, ...said, ...fold, ...listed];
};
