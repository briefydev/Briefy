// The cockpit's view models, for the screens registry and its goldens. One place, so E44 and E63 and the eval
// that diffs our frame against herdr's captures are all looking at the same four screens.
//
// The repos and workers are the fixtures the reference was captured against — `alpha` two commits ahead of its
// origin so `↑2` renders, `beta` level — because a golden that shows different content from the capture beside
// it is a golden nobody can compare by eye.
import { c, type Cell } from '../paint/model.js';
import type { Node, Pane } from './cockpit-panes.js';
import type { Sidebar } from './cockpit-sidebar.js';
import type { TabBar } from './cockpit-tabs.js';
import type { View } from './cockpit.js';
import { foldKey } from './diff.js';
import { talkCols } from './cockpit-dock.js';
import type { ReviewHunk } from '../review.js';
import type { Browse } from '../browse.js';
import { browseDialog } from './cockpit-modals.js';
import { SETTINGS_DEMO, settingsDialog } from './settings-dialog.js';
import { SETTINGS_OPEN } from '../settings-keys.js';
import { dialogColsOf, wideIn } from './cockpit-dialog.js';
import { eventModal } from './cockpit-event.js';
import { REPORT_DEMO } from './opened-demo.js';
import { actionBar } from './cockpit-bar.js';
import { DIAL_MARK } from '../../harness/modes.js';
import type { StatusLine } from '../status.js';
import { layout } from './layout.js';
import { COCKPIT_COLUMNS, COCKPIT_ROWS } from './cockpit.js';
import { transcriptRows } from '../conversation.js';
import { initial, reduce } from '../state.js';
import { GLYPHS } from './parts.js';

const line = (ink: Parameters<typeof c>[0], text: string): readonly Cell[] => [c(ink, text)];

/** What a worker's own terminal looks like in a pane: its colours are read back into our inks elsewhere, so the
 *  demo states them as inks directly rather than pretending to parse a vendor's escape codes here. */
const WORK: readonly (readonly Cell[])[] = [
  line('accent', '> building the index'),
  line('ok', '  + src/index.ts'),
  line('ok', '  + src/router.ts'),
  line('fail', '  - src/legacy.ts'),
  line('accent', '> 3 files changed'),
  line('warn', 'warn unused export in router.ts'),
  line('accent', '> done'),
];

const SHELL: readonly (readonly Cell[])[] = [line('t3', 'alpha % git status -sb'), line('t2', '## main...origin/main [ahead 2]')];

const SIDEBAR: Sidebar = {
  repos: [
    { name: 'alpha', branch: 'main', ahead: 2, state: 'working', selected: true, group: 'expanded' },
    { name: 'feature-x', branch: 'feature-x', state: 'idle', child: true },
    { name: 'beta', branch: 'main', state: 'done' },
  ],
  workers: [
    { host: '', repo: 'alpha', tab: '1', label: 'codex', state: 'working', focused: true },
    { host: '', repo: 'alpha', tab: '2', label: 'codex-2', state: 'blocked' },
    { host: '', repo: 'alpha', tab: '3', label: 'codex-3', state: 'idle' },
    { host: '', repo: 'beta', tab: '1', label: 'codex-beta', state: 'done' },
  ],
};

const TABS: TabBar = {
  tabs: [
    { label: 'front', id: 'front' },
    { label: '#16', id: '16', active: true },
    { label: '#12', id: '12' },
    { label: '#19', id: '19' },
  ],
  right: ['14:02'],
};

const HUNKS: readonly ReviewHunk[] = [
  { index: 0, file: 'src/http/limiter.ts', added: 94, removed: 0, at: 118, lines: ['+import { take } from "./limiter.js"', '+', '+const bucket = new Map()', ' export const limit = () => {'] },
  { index: 1, file: 'src/http/upload.ts', added: 6, removed: 41, at: 12, lines: ['-const bucket = new Map()', '+import { limit } from "./limiter.js"'] },
];

const PANES: readonly Pane[] = [
  { id: 'live', title: 'codex · alpha', focused: true, lines: WORK },
  { id: 'shell', title: 'shell · alpha', lines: SHELL },
];

/** The live pane's share of the work area in the demos. */
const WORK_SPLIT = 0.6;
const TREE: Node = { dir: 'beside', at: WORK_SPLIT, a: { pane: 'live' }, b: { pane: 'shell' } };
const FOUR: Node = {
  dir: 'beside',
  at: 0.5,
  a: { dir: 'under', at: 0.5, a: { pane: 'live' }, b: { pane: 'shell' } },
  b: { dir: 'under', at: 0.5, a: { pane: 'third' }, b: { pane: 'fourth' } },
};

const base = { sidebar: SIDEBAR, tabs: TABS, panes: PANES, tree: TREE } as const;

/** K1 — the cockpit as it ships: the sidebar, the strip, the work area and the diff beside it. */
export const COCKPIT_DEMO: View = {
  ...base,
  id: 'K1',
  name: 'briefy — the cockpit',
  // One file open and one folded: both states of the accordion, on the one screen that ships.
  diff: { task: '4', hunks: HUNKS, folds: { [foldKey('4', 'src/http/limiter.ts')]: true } },
};

/** K2 — four panes, two splits each way, and no diff: what the border rules look like with nothing else on. */
export const COCKPIT_PANES_DEMO: View = {
  ...base,
  id: 'K2',
  name: 'briefy — four panes',
  tree: FOUR,
  panes: [...PANES, { id: 'third', title: 'tests', lines: line('t3', 'vitest run').map((cell) => [cell]) }, { id: 'fourth', title: 'logs', lines: WORK, back: 3 }],
};

/** K4 — under sixty-five columns: two header rows and the work area, no sidebar and no strip. */
export const COCKPIT_MOBILE_DEMO: View = {
  ...base,
  id: 'K4',
  name: 'briefy — narrow',
  cols: 50,
  rows: 20,
  tree: { pane: 'live' },
  header: [{ left: 'alpha · #16', mid: 'tab 1' }, { left: 'one working · one blocked', right: 'switch' }],
};

/** K5 — the same cockpit at eighty columns by twenty-four, so the depth goldens hold it at both of the sizes
 *  the brief names and not only at the wide one. */
export const COCKPIT_NARROW_DEMO: View = { ...COCKPIT_DEMO, id: 'K5', name: 'briefy — the cockpit at 80x24', cols: 80, rows: 24 };

/** K6 — the **docked supervisor** at the foot of the work area (P6): Briefy's conversation in the reference
 *  CLI's grammar — your line on its faint ground, the reply `⏺ text`, the turn's `✳ … · done` line — then the
 *  composer between its two dim rules and the status line under it, all inside one box on every tab. The bar
 *  is one dim ink and no ground of its own, because the reference has no global bar at all and a strip of
 *  colour would be a box inside a box.
 *
 *  The composer was drawn *inside the focused pane*, which meant a worker pane carried the vendor's own prompt
 *  and status line **and** Briefy's composer and bar under them: two composers, and Enter in the wrong one.
 *  Fifteen rows: the box, its air, the seven rows the demo's turn takes, the composer's five — so the golden
 *  shows the whole grammar and not the tail of it behind a scrollbar. */
const DOCK_ROWS = 15;
const DOCK_CHROME = 4;
const STRIP_FIELD = Math.max(1, layout(COCKPIT_COLUMNS, COCKPIT_ROWS, { diff: true, dock: DOCK_ROWS }).dock.w - DOCK_CHROME);
/** The line the demo bar says (P2): the dial, the worker the focused pane is on with what it is burning, and the
 *  context gauge with the model and the spend — facts only, no key (slice 6a). Written out here, as every other
 *  spec screen writes its own numbers out — the live one is derived, and this is a picture of it. */
export const DEMO_STATUS: StatusLine = {
  dial: { mark: DIAL_MARK.manual, word: 'manual' },
  subject: { head: '#4 working', branch: '', duration: '1m12s', next: '5.4k tokens' },
  ctx: { share: 0.34, used: '68k', window: '200k' },
  model: 'haiku-4-5',
  spend: '$0.12',
  hint: { item: null, text: '' },
};

const DEMO_BAR = actionBar(DEMO_STATUS, STRIP_FIELD);

/** What the dock shows on a demo screen: a turn and the reply it drew — **drawn by the conversation itself**
 *  from the events the daemon would have sent, wrapped to the dock's own field, so the golden carries the grammar
 *  the client draws (the reference CLI's, 2026-09-16) and not a hand-set copy of it that drifts (R7). One owner
 *  for every dock in this file, because two goldens built two ways are two grammars. */
const talkOf = (events: readonly Parameters<typeof reduce>[1][]): readonly (readonly Cell[])[] =>
  transcriptRows(events.reduce(reduce, initial('front')), talkCols(STRIP_FIELD), [], { look: { depth: 'truecolor', theme: 'clay' } }).map((r) => r.cells);

const DEMO_AT = new Date('2026-09-16T14:02:00').getTime();
const DEMO_TALK: readonly (readonly Cell[])[] = talkOf([
  { type: 'turn.started', turnId: 'd1', kind: 'chat', input: 'what is left on the readme?', seq: 1, at: DEMO_AT, repo: '' },
  { type: 'turn.delta', turnId: 'd1', text: 'Two things: the licence line and the install step.\n\nI can file both as one task — say the word.', seq: 2, at: DEMO_AT, repo: '' },
  { type: 'turn.done', turnId: 'd1', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, ttftMs: 400, totalMs: 6000, seq: 3, at: DEMO_AT, repo: '' },
]);


/** K3 — the sidebar folded to four columns, the settings dialog in its box centred on the screen (`dialog.ts`,
 *  `dialog-box.ts`: the title in the top edge, the section chips, `❯ 1.` on the row the bar is on, the current
 *  theme green with its `✔`, one legend) and a toast over content, clear of the dialog and composer. */
const SETTINGS_WIDE = wideIn(COCKPIT_COLUMNS);
export const COCKPIT_MODAL_DEMO: View = {
  ...base,
  id: 'K3',
  name: 'briefy — a modal and a toast',
  geometry: { collapsed: true, dock: DOCK_ROWS },
  dock: { title: 'alpha', lines: DEMO_TALK, strip: { composer: { text: '' }, bar: DEMO_BAR } },
  modals: [settingsDialog(SETTINGS_DEMO, SETTINGS_OPEN, SETTINGS_WIDE)],
  toasts: [{ text: 'review ready', note: 'ok', body: 'beta · 3 files changed' }],
};

/** K9 — **the conversation read back through** (T62). A developer who paged up gets three things at once: the
 *  rows they scrolled to, `▼ 3 new` on the row above the line they type on while Briefy answers under them, and
 *  — under the answer itself — how many lines it is, because it is longer than the dock shows at the size it
 *  opens at. Before T62 no key moved this region at all and none of the three existed. */
const SCROLLED_BACK = 2;
const UNSEEN = 3;
const LONG_AT = new Date('2026-09-16T14:06:00').getTime();
/** `/models` answers a table of every role — which is what the drive asked and could not read: twelve lines
 *  into six, with no key that moved them. */
const ROLES = [['front', 'small', 'plan'], ['supervisor', 'small', 'plan'], ['tester', 'big', 'plan'], ['worker', 'big', 'plan'], ['reviewer', 'big', 'plan'], ['browser', 'fast', 'priced'], ['curator', 'fast', 'plan'], ['judge', 'big', 'priced']];
const MODELS = ['| role | model | quota |', '| --- | --- | --- |', ...ROLES.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const LONG_TALK: readonly (readonly Cell[])[] = talkOf([
  { type: 'turn.started', turnId: 'd2', kind: 'chat', input: '/models', seq: 1, at: LONG_AT, repo: '' },
  { type: 'turn.delta', turnId: 'd2', text: MODELS, seq: 2, at: LONG_AT, repo: '' },
  { type: 'turn.done', turnId: 'd2', usage: { input: 700, output: 200, cacheRead: 0, cacheWrite: 0 }, ttftMs: 300, totalMs: 4000, seq: 3, at: LONG_AT, repo: '' },
]);

export const COCKPIT_SCROLLED_DEMO: View = {
  ...COCKPIT_DEMO,
  id: 'K9',
  name: 'briefy — the conversation, read back through',
  geometry: { ...COCKPIT_DEMO.geometry, dock: DOCK_ROWS },
  dock: { title: 'alpha', lines: LONG_TALK, strip: { composer: { text: '' }, bar: DEMO_BAR }, back: SCROLLED_BACK, unseen: UNSEEN, focused: true },
};

export const COCKPIT_COMPOSER_DEMO: View = {
  ...COCKPIT_DEMO,
  id: 'K6',
  name: 'briefy — the docked supervisor',
  geometry: { ...COCKPIT_DEMO.geometry, dock: DOCK_ROWS },
  dock: { title: 'alpha', lines: DEMO_TALK, strip: { composer: { text: 'add a LICENSE and mention it in the README' }, bar: DEMO_BAR } },
};


/** K8 — the in-TUI folder browser (§C11), which opens only where the machine has no folder dialog of its own or
 *  `--tui` asked for it: where you are, the folders first, the files dimmed under them, and the branch of a
 *  folder that is already a repo on the right. */
const BROWSE: Browse = {
  path: '/home/dev/work',
  entries: [
    { name: 'p-map', dir: true, branch: 'main' },
    { name: 'limiter', dir: true, branch: 'take-2' },
    { name: 'scratch', dir: true, branch: '' },
    { name: 'notes.md', dir: false, branch: '' },
    { name: 'todo.txt', dir: false, branch: '' },
  ],
  index: 1,
  query: '',
  filtering: false,
  hidden: false,
};

/** K8 stands beside K1's open diff, so its rows are laid out to the chat's columns, as the frame lays them (`dialogCols`). */
const BESIDE_WIDE = wideIn(dialogColsOf(layout(COCKPIT_COLUMNS, COCKPIT_ROWS, { diff: true }), COCKPIT_COLUMNS));
export const COCKPIT_BROWSE_DEMO: View = { ...COCKPIT_DEMO, id: 'K8', name: 'briefy — the folder browser', modals: [browseDialog(BROWSE, BESIDE_WIDE)] };

/** K7 — a picker in the composer's place: it replaces those rows, it does not draw over the pane. */
export const COCKPIT_PICKER_DEMO: View = {
  ...COCKPIT_DEMO,
  id: 'K7',
  name: 'briefy — a picker where the line was',
  geometry: { ...COCKPIT_DEMO.geometry, dock: DOCK_ROWS },
  // **Two rows**, which is what §1 allows on the composer's own line; anything larger is the dialog.
  dock: { title: 'alpha', lines: DEMO_TALK, strip: { composer: { text: '', rows: [[c('accent', `${GLYPHS.prompt} `), c('t1', '/status')], [c('t3', '  '), c('t2', '/diff')]] }, bar: DEMO_BAR } },
};

/** K10 — **`/report` over the cockpit on a wide terminal** (T64 row 1), the drive's 200x50. The dialog is held to
 *  a hundred columns and centred; its rows are cleared across the whole surface, so the panes' own text — the
 *  worker's lines, the diff's `+94` — never stands beside it on a row of the report. */
const WIDE_COLUMNS = 200;
const WIDE_ROWS = 50;
const REPORT_MODAL = eventModal({ kind: 'report', report: REPORT_DEMO }, { wide: wideIn(WIDE_COLUMNS), scroll: 0 });
export const COCKPIT_REPORT_DEMO: View = {
  ...COCKPIT_DEMO,
  id: 'K10',
  name: 'briefy — a report over the cockpit',
  cols: WIDE_COLUMNS,
  rows: WIDE_ROWS,
  modals: REPORT_MODAL === null ? [] : [REPORT_MODAL],
};
