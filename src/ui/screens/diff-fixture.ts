// Shared by the Changes golden frames and their truecolor recorder; every cell goes through the real engine.
import { compose, type Grid } from '../../engine/grid.js';
import type { Look } from '../caps.js';
import type { Row } from '../paint/model.js';
import { paintRow } from '../paint/paint.js';
import type { ReviewHunk } from '../review.js';
import { canvasOf } from './canvas.js';
import { drawChanges } from './diff.js';
import type { ChangesView } from './diff-chrome.js';

/** Lines as the existing reader sends them, including a removed line, an addition and context. */
export const DIFF_HUNKS: readonly ReviewHunk[] = [
  { index: 0, file: 'src/http/limiter.ts', added: 94, removed: 0, at: 1, lines: ['+const bucket = new Map()'] },
  { index: 1, file: 'src/http/upload.ts', added: 6, removed: 41, at: 118, lines: ['-const bucket = new Map()', "+import { take } from './limiter.js'", ' export const upload = () => take()'] },
  { index: 2, file: 'docs/deps.md', added: 4, removed: 0, at: 12, lines: ['+ioredis'] },
];

export const CHANGES: ChangesView = {
  task: { id: '31', title: 'Extract the limiter', glyph: '✓', model: 'agent opus', summary: 'Extracted the rate limiter. Uploads now share one budget.', change: { added: 84, removed: 12, files: 4 } },
  scope: 'branch', upTo: 'abcdef0123456789',
  hunks: DIFF_HUNKS, selected: 'src/http/upload.ts', viewed: ['src/http/limiter.ts'],
  files: [
    { file: 'src/http/limiter.ts', added: 42, removed: 0 },
    { file: 'src/http/upload.ts', added: 6, removed: 12 },
    { file: 'src/http/upload.test.ts', added: 26, removed: 0 },
    { file: 'docs/deps.md', added: 10, removed: 0 },
  ],
};

export const CHANGES_SIZES = [
  { cols: 120, rows: 40, rect: { x: 53, y: 1, w: 65, h: 38 } },
  { cols: 80, rows: 24, rect: { x: 44, y: 1, w: 34, h: 22 } },
];

export const CHANGES_CASES = [
  { name: 'branch, selected file and viewed mark', view: CHANGES },
  { name: 'last turn', view: { ...CHANGES, scope: 'turn' as const } },
  { name: 'uncommitted', view: { ...CHANGES, scope: 'uncommitted' as const } },
  { name: 'last folder selected', view: { ...CHANGES, selected: 'docs/deps.md' } },
  { name: 'loading a file', view: { ...CHANGES, hunks: [], loaded: [] } },
  { name: 'binary or mode only', view: { ...CHANGES, hunks: [], loaded: ['src/http/upload.ts'] } },
  { name: 'zero changes', view: { ...CHANGES, files: [], hunks: [], selected: null, task: { ...CHANGES.task, change: { added: 0, removed: 0, files: 0 } } } },
  { name: 'unknown counts', view: { ...CHANGES, task: { id: '31', title: 'Extract the limiter', glyph: '●' as const, model: 'agent opus', summary: '' } } },
  { name: 'long title, summary and paths', view: { ...CHANGES, task: { ...CHANGES.task, title: '一个很长的任务 · extract the limiter safely', summary: 'A longer report summary that wraps across more than two lines when the Changes pane is narrow. No third line may crowd the totals or files.' }, files: [{ file: 'src/http/a-very-long-component-name.test.ts', added: 12345, removed: 6789 }], selected: 'src/http/a-very-long-component-name.test.ts' } },
];

/** The surrounding sentinel stands for chat, rail and chrome, all owned by the second wave. */
export const changesFrame = (view: ChangesView, size: typeof CHANGES_SIZES[number], look: Look): { readonly grid: Grid; readonly rows: readonly Row[] } => {
  const canvas = canvasOf(size.cols, size.rows, 'none');
  for (let y = 0; y < size.rows; y += 1) canvas.put(0, y, [{ ink: 't4', text: '·'.repeat(size.cols) }]);
  drawChanges(canvas, size.rect, view, look);
  const rows = canvas.rowsOut();
  return {
    rows,
    grid: compose(rows.map((r) => ({ line: paintRow(r, look), hit: r.hit ?? null, bleed: true })), { cols: size.cols, rows: size.rows, ground: '' }),
  };
};
