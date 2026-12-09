// Inspect Checks alone or the mounted retained tabs through the real cockpit renderer.
// bun scripts/checks-record.mts <recorded-task-verifications.json> [--tabs]
// Input: {taskId, events: Stamped[], sha?: string}. Output stays local in .checks-frames/.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { stampedSchema } from '../src/core/events.js';
import { THEMES } from '../src/core/theme.js';
import { taskParams } from '../src/core/rpc.js';
import { compose, renderGrid, type Grid } from '../src/engine/grid.js';
import { emit } from '../src/engine/emit.js';
import { canvasOf } from '../src/ui/screens/canvas.js';
import { checksPane, type ChecksPane } from '../src/ui/screens/checks.js';
import { cockpitScreen, type View } from '../src/ui/screens/cockpit.js';
import { layout, type Cockpit } from '../src/ui/screens/layout.js';
import { crewShape, CREW_FILTERS } from '../src/ui/screens/sidebar-crew.js';
import type { Sidebar, Worker } from '../src/ui/screens/cockpit-sidebar.js';
import { paintRow } from '../src/ui/paint/paint.js';
import { c } from '../src/ui/paint/model.js';
import { verificationRead } from '../src/ui/verification.js';
import { inspectorFrame } from '../src/evals/board-frame-fixture.js';
import { BOARD_TABS, boardLocalTo, selectBoardTab } from '../src/ui/cockpit-tree.js';
import { cockpitFrom } from '../src/ui/screens/cockpit-live.js';
import { CHANGES, DIFF_HUNKS } from '../src/ui/screens/diff-fixture.js';
import type { FrameInput } from '../src/ui/screens/frame.js';
import type { BoardTab } from '../src/ui/board-tab-state.js';
import type { Look } from '../src/ui/caps.js';
import type { DiffView } from '../src/ui/live.js';
import { patchedUi } from '../src/ui/ui-patch.js';

const path = process.argv[2];
if (path === undefined) throw new Error('usage: bun scripts/checks-record.mts <recorded-task-verifications.json> [--tabs]');
const mounted = process.argv.includes('--tabs');
const input = taskParams.extend({
  events: z.array(stampedSchema),
  sha: z.string().regex(/^[a-f0-9]{7,40}$/iu).optional(),
}).parse(JSON.parse(await readFile(path, 'utf8')));
const events = input.events.filter((e) => e.type === 'task.verified' && e.taskId === input.taskId);
const read = verificationRead(undefined, input.taskId, events);
if (!read.ok) throw new Error(read.error);
const pane: ChecksPane = { taskId: input.taskId, verification: read.value, ...(input.sha === undefined ? {} : { sha: input.sha }) };
const states: readonly (readonly [string, ChecksPane])[] = [
  ['latest', pane],
  ...(read.value.verdict?.checks ?? []).map((check, selected) => [`check-${String(selected)}-${check.name.replace(/[^a-z0-9]/giu, '-')}`, { ...pane, selected }] as const),
  ...events.slice(0, -1).map((_, i) => {
    const held = verificationRead(undefined, input.taskId, events.slice(0, i + 1));
    if (!held.ok) throw new Error(held.error);
    return [`run-${String(i + 1)}`, { taskId: input.taskId, verification: held.value }] as const;
  }),
  ['empty', { taskId: input.taskId, verification: { verdict: null, seqs: [], loaded: true } }],
  ['loading', { taskId: input.taskId }],
  ['unavailable', { taskId: input.taskId, verification: { verdict: null, seqs: [], error: 'history unavailable' } }],
  ['history-error', { ...pane, verification: { verdict: read.value.verdict, seqs: read.value.seqs, error: 'history unavailable' } }],
];

const workers: readonly Worker[] = [
  { taskId: '44', host: '', repo: 'demo', name: 'Checks pane', tab: '1', label: 'needs a decision', state: 'blocked' },
  { taskId: '45', host: '', repo: 'demo', name: 'Run the checks', tab: '1', label: 'verification failed', state: 'failed' },
  { taskId: '46', host: '', repo: 'demo', name: 'Review the change', tab: '1', label: 'ready to review', state: 'done' },
  { taskId: '47', host: '', repo: 'demo', name: 'Build the change', tab: '1', label: 'working', state: 'working' },
  { taskId: '48', host: '', repo: 'demo', name: 'Waiting for input', tab: '1', label: 'paused', state: 'paused' },
  { taskId: '49', host: '', repo: 'demo', name: 'Finished work', tab: '1', label: 'merged', state: 'merged' },
];
const repos: Sidebar['repos'] = [{ name: 'demo', branch: 'main', state: 'idle', focused: true }];
const side = (filter: Sidebar['filter'] = null, open = false): Sidebar => ({
  repos, ...crewShape(workers, { filter: filter ?? null, open, at: () => 0 }),
});
type Surround = { readonly name: string; readonly sidebar: Sidebar; readonly geometry?: Cockpit };
const surrounds: readonly Surround[] = [
  { name: 'fold-closed', sidebar: side() },
  { name: 'fold-open', sidebar: side(null, true) },
  { name: 'crew-bottom-closed', sidebar: { ...side(), foot: 'shut', workersFrom: Number.MAX_SAFE_INTEGER } },
  { name: 'crew-bottom', sidebar: { ...side(null, true), foot: 'shut', workersFrom: Number.MAX_SAFE_INTEGER } },
  ...CREW_FILTERS.map((filter) => ({ name: `filter-${filter}`, sidebar: side(filter) })),
  { name: 'narrow-sidebar', sidebar: side(), geometry: { sidebarWidth: 18 } },
  { name: 'collapsed-sidebar', sidebar: { ...side(), collapsed: true }, geometry: { collapsed: true } },
  { name: 'zero-counts', sidebar: { repos, workers: [], counts: { idle: 0, asking: 0, working: 0, done: 0, failed: 0 } } },
  { name: 'count-changed', sidebar: { repos, ...crewShape([...workers, { ...workers[0]!, taskId: '50', name: 'Another decision' }], { filter: 'asking', open: false, at: () => 0 }) } },
];

type Size = { readonly cols: number; readonly rows: number };
type Capture = { readonly name: string; readonly view: View; readonly checks?: ChecksPane };
const checksView = (size: Size, surround: Surround): View => ({
  id: 'checks-capture', name: 'Checks', ...size, sidebar: surround.sidebar,
  tabs: { tabs: [{ id: '1', label: 'Briefy', active: true }] },
  tree: { pane: 'chat' },
  panes: [{ id: 'chat', title: 'Briefy', lines: [[c('t2', 'The recorded checks are beside this conversation.')]] }],
  diff: { task: input.taskId, hunks: [] },
  geometry: { ...surround.geometry, diff: true, diffWidth: size.cols === 120 ? 67 : 36 },
});

const active = (f: FrameInput, tab: BoardTab, local = {}): FrameInput => ({
  ...f, ui: { ...f.ui, cockpit: boardLocalTo(selectBoardTab(f.ui.cockpit, tab), local) },
});
const tabReading = (taskId: string) => {
  const findings = [
    { path: 'src/http/upload.ts', line: 118, severity: 'must-fix' as const, claim: 'Keep the retry budget shared. Each attempt must consume the same limiter.' },
    { path: 'src/http/limiter.ts', line: 1, severity: 'nit' as const, claim: 'Name the bucket by route. This makes the scope clear.' },
    { path: 'docs/deps.md', line: 12, severity: 'nit' as const, claim: 'Explain the dependency. Keep the reason beside the package.' },
  ];
  const hunks = DIFF_HUNKS.map((h) => h.index === 0 ? { ...h, lines: Array.from({ length: 60 }, (_, i) => `+const retry${String(i)} = take()`), added: 60 } : h);
  return { taskId, hunks, files: CHANGES.files ?? [], loaded: (CHANGES.files ?? []).map((file) => file.file), review: { checkout: '/w', reviewer: 'reviewer', findings } } satisfies DiffView;
};
const mountedFrames = (look: Look, size: Size): Capture[] => {
  const f = inspectorFrame('ready', look, { columns: size.cols, rows: size.rows });
  const taskId = '1';
  const reading = tabReading(taskId);
  const base: FrameInput = {
    ...f, ui: { ...f.ui, cockpitAt: { ...f.ui.cockpitAt, width: 18, diff: size.cols === 120 ? 67 : 36 }, cockpit: { ...f.ui.cockpit, collapsed: size.cols === 80 } },
    extra: { ...f.extra, diff: reading, boardReads: { briefy: reading } },
    watched: { ...f.watched, verification: { [taskId]: read.value } },
  };
  const captures: Capture[] = [];
  const add = (name: string, frame: FrameInput): void => { captures.push({ name, view: cockpitFrom(frame) }); };
  add('project-default', base);
  const worker = { ...base, ui: patchedUi(base.ui, { selected: taskId }) };
  add('worker-default', worker);
  for (const tab of BOARD_TABS) {
    add(`project-${tab}`, active(base, tab));
    add(`worker-${tab}`, active(worker, tab));
  }
  for (const file of reading.files) add(`file-${file.file.replaceAll('/', '-')}`, active(base, 'changes', { selected: file.file }));
  add('changes-scrolled', active(base, 'changes', { selected: 'src/http/limiter.ts', top: 12 }));
  add('changes-file-loading', active({ ...base, extra: { ...base.extra, boardReads: { briefy: { ...reading, hunks: [], loaded: [] } } } }, 'changes'));
  add('changes-loading', active({ ...base, extra: { ...base.extra, boardReads: {} } }, 'changes'));
  add('changes-empty', active({ ...base, extra: { ...base.extra, boardReads: { briefy: { taskId, hunks: [], files: [] } } } }, 'changes'));
  add('changes-unavailable', active({ ...base, extra: { ...base.extra, boardReads: { briefy: { taskId, hunks: [], unread: 'task.hunks: checkout unavailable' } } } }, 'changes'));
  reading.review.findings.forEach((_, selected) => { add(`finding-${String(selected)}`, active(base, 'review', { selected: String(selected) })); });
  add('review-loading', active({ ...base, extra: { ...base.extra, boardReads: {} } }, 'review'));
  add('review-empty', active({ ...base, extra: { ...base.extra, boardReads: { briefy: { ...reading, review: { ...reading.review, findings: [] } } } } }, 'review'));
  add('review-unavailable', active({ ...base, extra: { ...base.extra, boardReads: { briefy: { taskId, hunks: [], unread: 'task.hunks: review unavailable' } } } }, 'review'));
  states.forEach(([name, checks]) => {
    const verification = checks.verification === undefined ? {} : { [taskId]: checks.verification };
    add(`checks-${name}`, active({ ...base, watched: { ...base.watched, verification } }, 'checks', { selected: String(checks.selected ?? 0) }));
  });
  for (const state of ['answer', 'working', 'failed', 'landing', 'plan', 'planning', 'pr', 'landed', 'calm', 'empty'] as const) {
    const subject = inspectorFrame(state, look, { columns: size.cols, rows: size.rows });
    const frame = { ...subject, ui: { ...subject.ui, cockpitAt: base.ui.cockpitAt, cockpit: { ...subject.ui.cockpit, collapsed: base.ui.cockpit.collapsed } } };
    for (const tab of BOARD_TABS) add(`row-${state}-${tab}`, active(frame, tab));
  }
  const board = cockpitFrom(base);
  for (const surround of surrounds) captures.push({
    name: surround.name,
    view: { ...board, sidebar: surround.sidebar, geometry: { ...board.geometry, collapsed: false, sidebarWidth: 32, ...surround.geometry } },
  });
  return captures;
};

const drawn = (capture: Capture, size: Size, look: Look) => {
  const screen = cockpitScreen(capture.view);
  const canvas = canvasOf(size.cols, size.rows, 'none');
  screen.rows.forEach((row, y) => { canvas.put(0, y, row.cells, size.cols); });
  const box = layout(size.cols, size.rows, capture.view.geometry).diff;
  const rect = { x: box.x + 1, y: box.y + 1, w: Math.max(0, box.w - 2), h: Math.max(0, box.h - 2) };
  if (capture.checks !== undefined) checksPane(canvas, rect, capture.checks, look);
  const plan = canvas.rowsOut().map((row) => ({ line: paintRow(row, look), hit: null, row, bleed: true as const }));
  return { grid: compose(plan, { ...size, ground: '' }), rect };
};

const escape = (text: string): string => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
const htmlOf = (grid: Grid): string => Array.from({ length: grid.rows }, (_, y) =>
  grid.cells.slice(y * grid.cols, (y + 1) * grid.cols).map((cell) => {
    const style = `color:${cell.fg || 'inherit'};background:${cell.bg || 'transparent'};font-weight:${cell.bold ? 'bold' : 'normal'};opacity:${cell.dim ? '0.65' : '1'}`;
    return `<span style="${style}">${escape(cell.ch)}</span>`;
  }).join('')).join('\n');

const directory = '.checks-frames';
await mkdir(directory, { recursive: true });
const gallery: string[] = [];
const frames: string[] = [];
for (const theme of mounted ? ['clay'] as const : THEMES) for (const size of [{ cols: 120, rows: 40 }, { cols: 80, rows: 24 }]) {
  const look = { theme, depth: 'truecolor' } as const;
  const primary: Surround = size.cols === 120
    ? { name: 'checks', sidebar: side(), geometry: { sidebarWidth: 18 } }
    : { name: 'checks', sidebar: { ...side(), collapsed: true }, geometry: { collapsed: true } };
  const captures: readonly Capture[] = mounted ? mountedFrames(look, size) : [
    ...states.map(([name, checks]) => ({ name, checks, view: checksView(size, primary) })),
    ...surrounds.map((surround) => ({ name: surround.name, checks: pane, view: checksView(size, surround) })),
  ];
  for (const capture of captures) {
    const { grid, rect } = drawn(capture, size, look);
    const name = `${String(size.cols)}x${String(size.rows)}-${theme}-${capture.name}`;
    const ansi = emit({ prev: null, next: grid, cursor: null, was: null, sync: false, depth: 'truecolor' });
    await writeFile(`${directory}/${name}.ans`, ansi, 'utf8');
    await writeFile(`${directory}/${name}.html`, `<!doctype html><meta charset="utf-8"><pre style="font:14px/1.4 monospace;background:#14141c;width:max-content">${htmlOf(grid)}</pre>`, 'utf8');
    gallery.push(`<article id="${name}"><h2>${name} · inside ${String(rect.w)}</h2><pre class="${theme}">${htmlOf(grid)}</pre><a href="${name}.ans">terminal bytes</a></article>`);
    frames.push(`${name} · inside ${String(rect.w)}\n${renderGrid(grid).join('\n')}`);
  }
}
await writeFile(`${directory}/index.html`, `<!doctype html><meta charset="utf-8"><title>Checks frames</title><style>body{background:#34333c;color:#eee;font:14px system-ui}pre{font:14px/1.4 ui-monospace,monospace;width:max-content;padding:12px}.clay{background:#14141c;color:#eee}.paper{background:#f3efe6;color:#222}article{margin-bottom:40px}a{color:#ddd}</style>${gallery.join('\n')}`, 'utf8');
await writeFile(`${directory}/frames.txt`, frames.join('\n\n'), 'utf8');
console.log(`wrote ${String(frames.length)} real truecolor frames at 120x40 and 80x24 to ${directory}/index.html`);
