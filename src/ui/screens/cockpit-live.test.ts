// The four defects the hand drive found (R27), each with the test that would have caught it.
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree, restoreTree, type Tree } from '../tree.js';
import type { Stamped } from '../../core/events.js';
import type { BoardRow } from '../../core/rpc.js';
import { cockpitFrom } from './cockpit-live.js';
import { emptyWatched, reduceWatched } from './live-worker.js';
import { sidebarRows } from './cockpit-sidebar.js';
import { planFrame } from './frame.js';
import { DEFAULT_WIDTH } from './layout.js';
import { DIFF_PANE, scrolledIn } from '../cockpit-tree.js';
import { UI } from '../../core/budgets.js';
import { boardRow, observedWorkers } from '../../evals/board-fixture.js';
import { openingCockpit } from '../cockpit-tree.js';


describe('the cockpit, built from what the client holds', () => {
  it.each([2_000, 20_000])('keeps the working count across board keys with %i workers', (count) => {
    const base = wideFrame();
    const tree = restoreTree(Array.from({ length: count }, (_, i) => boardRow(i, 'running')));
    const { workers, scans } = observedWorkers(tree);
    const f = { ...base, watched: emptyWatched, ui: { ...base.ui, selected: null, cockpit: openingCockpit }, live: { ...base.live, tree: { ...tree, workers } } };
    expect(cockpitFrom(f).header?.[1]?.left).toBe(`${String(count)} working`);
    const scanned = scans();
    expect(cockpitFrom({ ...f, ui: { ...f.ui, boardAt: '2' } }).header?.[1]?.left).toBe(`${String(count)} working`);
    expect(scans()).toBe(scanned);
    const worker = tree.workers['w0'];
    if (worker === undefined) throw new Error('missing worker');
    const changed = { ...tree, workers: { ...workers, w0: { ...worker, state: 'done' as const } } };
    expect(cockpitFrom({ ...f, live: { ...f.live, tree: changed } }).header?.[1]?.left).toBe(`${String(count - 1)} working`);
  });

  // §B7: a stack of cards, each on its own clock. One card used to replace the one before it, so two things a
  // second apart left only the second on screen — and the first was never read.
  it('stacks toasts and expires each on its own clock', () => {
    const f = wideFrame();
    const now = f.live.now;
    const outcomes = [
      { text: 'older', at: now - UI.toastMs - 1, undo: '' },
      { text: 'just now', at: now - 1, undo: '' },
      { text: 'also now', at: now, undo: '' },
    ];
    const v = cockpitFrom({ ...f, extra: { ...f.extra, outcomes } });
    // The one past its own `UI.toastMs` is gone; the two inside theirs are both up, oldest first.
    expect(v.toasts?.map((t) => t.text)).toEqual(['just now', 'also now']);
    // …and five seconds is what the budget says, not thirty.
    expect(UI.toastMs).toBe(5_000);
  });

  // Rooms task row 6: what a room did while you were away stands above the composer while its keys are yours, and
  // only then — gone once you leave it, and never another room's.
  it('puts the away lines above the composer while you hold that room’s keys', () => {
    const f = wideFrame();
    const away = { taskId: '4', lines: ['you asked: add a toggle', 'away 3 min: turn 2 ended — +4 −1 in 1 file', 'now: idle · your turn'] };
    const held = cockpitFrom({ ...f, ui: { ...f.ui, focus: 'pty', attached: '4', away } });
    expect(held.toasts?.map((t) => t.text)).toEqual(away.lines);
    expect(cockpitFrom({ ...f, ui: { ...f.ui, focus: 'input', attached: null, away } }).toasts).toEqual([]);
    expect(cockpitFrom({ ...f, ui: { ...f.ui, focus: 'pty', attached: '5', away } }).toasts).toEqual([]);
  });

  // R20 review: Tab moves the keys to the diff pane, which is not a leaf of the tab's tree and draws no composer
  // of its own — so no pane drew one at all, while every key still reached the editor. You typed blind and ⏎
  // sent it.
  it('draws one composer, under every pane, wherever the keys are', () => {
    const f = wideFrame();
    const on = { ...f, ui: { ...f.ui, selected: '4', cockpit: { ...f.ui.cockpit, tabs: f.ui.cockpit.tabs.map((t, i) => (i === f.ui.cockpit.at ? { ...t, focused: DIFF_PANE } : t)) } } };
    const v = cockpitFrom(on);
    // §2, P6: no pane carries one — a worker pane is a picture — and the dock is there whichever region has
    // the keys, including the diff pane, which is not a leaf of the tab's tree either.
    expect(v.dock?.strip.composer).toBeDefined();
    expect(cockpitFrom({ ...f, ui: { ...f.ui, selected: '4' } }).dock?.strip.composer).toBeDefined();
  });

  it('opens Changes on a worker selection, Board on the project front, and respects the fold', () => {
    const base = wideFrame();
    const f = { ...base, live: { ...base.live, tree: restoreTree([boardRow(3, 'running')]) } };
    expect(cockpitFrom({ ...f, ui: { ...f.ui, selected: null } }).board).toBeUndefined();
    const on = cockpitFrom({ ...f, ui: { ...f.ui, selected: '4' }, extra: { ...f.extra, diff: null } });
    expect(on.board?.subject?.opens).toBe('4');
    expect(on.board?.tab).toBe('changes');
    expect(on.board?.reading).toBeNull();
    expect(cockpitFrom({ ...f, ui: { ...f.ui, selected: '4', diffPin: 'off' } }).board).toBeUndefined();
    const front = cockpitFrom({ ...f, ui: { ...f.ui, cockpit: { ...f.ui.cockpit, front: true }, diffPin: 'on' } });
    expect(front.board?.tab).toBe('board');
    const unavailable = cockpitFrom({ ...f, ui: { ...f.ui, selected: 'missing', diffPin: 'on' } });
    expect(unavailable.board?.subject).toBeNull();
  });

  it('reads repos from the daemon’s own summaries, not from the room’s header lines', () => {
    const f = wideFrame();
    const named = { ...f, extra: { ...f.extra, repos: [{ repo: '/tmp/alpha', name: 'alpha', attached: true, tasks: 0, counts: {}, branch: 'main', parent: '', git: 'repo' as const }] }, repo: ['● delete · main ✱ ↑3', 'crew · 0 working'] };
    const v = cockpitFrom(named);
    expect(v.sidebar.repos.map((r) => r.name)).toEqual(['alpha']);
    expect(v.sidebar.repos[0]?.branch).toBe('main');
    // and never the header lines it used to take
    expect(v.sidebar.repos.map((r) => r.name).join()).not.toContain('crew');
  });

  // §P4: two rows read `f2` and both said `main` under them — two paths shown by basename alone, and one of them
  // a project you are not in. The parent is added to the rows that share a name, and to no other row.
  it('carries the parent on the second line only where two repos share a name', () => {
    const f = wideFrame();
    const row = (repo: string, name: string, parent: string) => ({ repo, name, attached: false, tasks: 0, counts: {}, branch: 'main', parent, git: 'repo' as const });
    const repos = [row('/Users/dev/Desktop/f2', 'f2', '~/Desktop'), row('/Users/dev/Documents/f2', 'f2', '~/Documents'), row('/Users/dev/code/solo', 'solo', '~/code')];
    const v = cockpitFrom({ ...f, extra: { ...f.extra, repos } });
    expect(v.sidebar.repos.map((r) => r.parent)).toEqual(['~/Desktop', '~/Documents', undefined]);
    // …and it is drawn, after the branch, on the entry's own second row.
    const drawn = sidebarRows(v.sidebar, { x: 0, y: 0, w: 40, h: 30 }).map((r) => r.cells.map((cell) => cell.text).join(''));
    expect(drawn.some((line) => line.includes('main · ~/Desktop'))).toBe(true);
    expect(drawn.some((line) => line.includes('main · ~/Documents'))).toBe(true);
    expect(drawn.some((line) => line.includes('main · ~/code'))).toBe(false);
  });

  // T3: the paired Chrome is the last entry of the repos half, and only once the daemon has said a word about it —
  // a fixture that never heard `status` draws the half exactly as before, and no golden moves.
  it('draws the paired Chrome as the last repos entry, in the daemon’s own words, and nothing where it never said', () => {
    const f = wideFrame();
    const repos = [{ repo: '/tmp/alpha', name: 'alpha', attached: true, tasks: 0, counts: {}, branch: 'main', parent: '', git: 'repo' as const }];
    expect(cockpitFrom({ ...f, extra: { ...f.extra, repos } }).sidebar.repos.map((r) => r.name)).toEqual(['alpha']);
    const said = (browser: { readonly state: 'not paired' | 'connected' | 'disconnected'; readonly tabs: number; readonly port: number; readonly recording?: string; readonly door?: string; readonly doorTabs?: number }) => cockpitFrom({ ...f, extra: { ...f.extra, repos }, conversation: { ...f.conversation, screen: { ...f.conversation.screen, browser: { recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0, ...browser } } } }).sidebar.repos.at(-1);
    expect(said({ state: 'connected', tabs: 12, port: 47001 })).toEqual({ name: 'browser', branch: 'connected · 12 tabs', state: 'idle' });
    expect(said({ state: 'connected', tabs: 1, port: 47001 })?.branch).toBe('connected · 1 tab');
    // Recording the user's app (T7): the recorder's word where the tabs were, the recordings' weight in it.
    expect(said({ state: 'connected', tabs: 1, port: 47001, recording: 'recording · 3 · 1.2 MB' })?.branch).toBe('recording · 3 · 1.2 MB');
    expect(said({ state: 'not paired', tabs: 0, port: 0 })).toEqual({ name: 'browser', branch: 'not paired · /browser', state: 'unknown' });
    expect(said({ state: 'disconnected', tabs: 0, port: 47001 })).toEqual({ name: 'browser', branch: 'disconnected', state: 'blocked' });
    // The person's browser through its debug door (T44): named, with Briefy's tabs in it, drawn as a Chrome on its socket.
    expect(said({ state: 'not paired', tabs: 0, port: 0, door: 'Brave Browser', doorTabs: 2 })).toEqual({ name: 'browser', branch: 'your Brave Browser (door) · 2 tabs', state: 'idle' });
    // Drawn where a repo is drawn: the name on one row, the word under it, at the default width and uncut.
    const v = cockpitFrom({ ...f, extra: { ...f.extra, repos }, conversation: { ...f.conversation, screen: { ...f.conversation.screen, browser: { state: 'not paired', tabs: 0, port: 0, recording: '', own: 0, door: '', doorTabs: 0, ours: 0, waiting: 0 } } } });
    const drawn = sidebarRows(v.sidebar, { x: 0, y: 0, w: DEFAULT_WIDTH, h: 30 }).map((r) => r.cells.map((cell) => cell.text).join(''));
    const at = drawn.findIndex((line) => line.includes(' browser'));
    expect(at).toBeGreaterThan(drawn.findIndex((line) => line.includes(' alpha')));
    expect(drawn[at + 1]).toContain('not paired · /browser');
  });

  it('the frame draws the cockpit when it is up, rather than falling through to the floor', () => {
    const plan = planFrame(wideFrame());
    const drawn = plan.map((r) => r.line.map((s) => s.text).join('')).join('\n');
    expect(drawn).toContain('repos');
    expect(drawn).toContain('workers');
  });

  it('every row is full-bleed, so nothing is shifted by the engine’s gutter', () => {
    for (const row of planFrame(wideFrame())) expect(row.bleed).toBe(true);
  });

  it('the sidebar’s width, and each region’s place, come from what the pointer moved', () => {
    const f = wideFrame();
    const moved = { ...f, ui: { ...f.ui, cockpitAt: { repos: 0, width: 30, workers: 2, dock: 0, diff: null }, cockpit: scrolledIn(f.ui.cockpit, 'p1', 4, { total: 100, shown: 10 }) } };
    const v = cockpitFrom(moved);
    expect(v.geometry?.sidebarWidth).toBe(30);
    expect(v.sidebar.workersFrom).toBe(2);
    // A pane keeps its own place, so the number the wheel moved is the pane's and not the cockpit's.
    expect(v.panes[0]?.back).toBe(4);
    expect(cockpitFrom(f).geometry?.sidebarWidth).toBe(DEFAULT_WIDTH);
  });
});

// P5 — **the two `working` rows for one task.** After `/kill 7` the sidebar showed two rows for task #7 — one
// per adapter — and both read `working`. The owner's own store settled which of the two candidate causes it was:
// task #7 started on the first adapter, that adapter answered a `no-start` ("produced nothing — not logged in"),
// and the second took the task **434 ms later**, the first having spent `input 0, output 0`. It was never two
// live workers; it was a handover whose first row never left. The reducer was right all along (`tree.ts` marks
// the replaced worker `rotated`); the sidebar mapped `rotated` to `working` and drew every worker the tree had
// ever held. Eleven tasks in that store have the same shape, each with a `no-start` before its second start.
// The adapter ids here are the harness's own neutral ones (R18); the events are the logged ones otherwise.
describe('a task has one live worker row (P5)', () => {
  const REPO = '/tmp/freshdir';
  const at = 1_788_080_273_000;
  /** The two `task.started` and the `no-start` between them, in the shape the owner's log holds them. */
  const HANDOVER: readonly Stamped[] = [
    { type: 'task.created', taskId: '7', brief: 'add a title line to notes.txt', compiled: null, seq: 483, at, repo: REPO },
    { type: 'task.started', taskId: '7', workerId: 'raw-openai-2', adapter: 'raw-openai', cwd: '', rulesHash: '', cardHash: '', reason: 'unused in the window', light: false, seq: 489, at: at + 72, repo: REPO },
    { type: 'task.alert', taskId: '7', kind: 'no-start', detail: 'the first adapter produced nothing (not logged in); the other takes it', seq: 491, at: at + 456, repo: REPO },
    { type: 'task.started', taskId: '7', workerId: 'raw-ollama-3', adapter: 'raw-ollama', cwd: '', rulesHash: '', cardHash: '', reason: 'unused in the window', light: false, seq: 492, at: at + 506, repo: REPO },
  ];
  /** What `board.list` answers for task #7 on a reconnect: one worker, the one that took it. */
  const BOARD: readonly BoardRow[] = [{ id: '7', at, updatedAt: at + 506, brief: 'add a title line to notes.txt', mode: 'implement', state: 'running', workerId: 'raw-ollama-3', adapter: 'raw-ollama', model: null, contextTokens: 0, costUsd: 0, lastAction: '', rulesHash: '', cardHash: '', summary: '', branch: null, goalId: null, reviewOf: null, checks: '', checkpoint: null, worktree: null, report: null, dependsOn: null, base: null, dismissedAt: 0, room: '', name: '' }];

  const rowsOf = (tree: Tree, stopping: readonly string[] = []): readonly string[] => {
    const f = wideFrame();
    // The settled rows' fold open, so a stopped or merged row is read off the crew as a live one is.
    const v = cockpitFrom({ ...f, ui: { ...f.ui, settledOpen: true }, live: { ...f.live, repo: 'freshdir', tree, stopping: new Set(stopping) } });
    return v.sidebar.workers.map((w) => `${w.repo} · ${w.tab} ${w.state} ${w.label}`);
  };

  it('shows one row after a no-start hands the task to the other adapter, naming the one that took it', () => {
    const tree = HANDOVER.reduce(reduceTree, emptyTree());
    // The tree still holds both — retiring the replaced worker is its job and it does it (out of scope here).
    expect(tree.workers['raw-openai-2']?.state).toBe('rotated');
    expect(tree.workers['raw-ollama-3']?.state).toBe('working');
    // The sidebar shows the live one, and only it. Before this, both were drawn and both read `working`.
    expect(rowsOf(tree)).toEqual(['freshdir · 7 working raw-ollama']);
  });

  it('still shows one row when a client reconnects — the board restores it, the tail replays the handover', () => {
    // The owner's screenshot had the adapter that *took* the task **first**: `restoreTree` seeds it from the board before the replayed
    // `task.started` re-creates the retired one behind it. That ordering is what identified the frame.
    const tree = HANDOVER.slice(1).reduce(reduceTree, restoreTree(BOARD));
    expect(Object.keys(tree.workers)).toEqual(['raw-ollama-3', 'raw-openai-2']);
    expect(rowsOf(tree)).toEqual(['freshdir · 7 working raw-ollama']);
  });

  it('reads `stopping` while a worker it was told to stop has not stopped', () => {
    const tree = HANDOVER.reduce(reduceTree, emptyTree());
    // `/kill` only asks — `stopNow` interrupts and the worker stops at its next checkpoint — and across that
    // whole interval the row used to go on saying `working`.
    expect(rowsOf(tree, ['7'])).toEqual(['freshdir · 7 stopping raw-ollama']);
  });

  // Row 20 (the owner, 2026-09-16): "it should be there until a user removes it, that's the whole point, since each
  // worker has a diff". A row that stopped because you asked it to used to leave the crew on the outcome (P5); now
  // no finished row leaves on its own. It wears its own word — `failed`, not `blocked`: nothing is waiting on you.
  it('keeps the row once the worker it was told to stop has stopped, wearing stopped — a kill is not a failure (T66 row 2)', () => {
    const ended = (message: string) => reduceTree(HANDOVER.reduce(reduceTree, emptyTree()), { type: 'task.failed', taskId: '7', message, seq: 494, at: at + 9_000, repo: REPO });
    expect(rowsOf(ended('killed by you: stopped with /kill'), ['7'])).toEqual(['freshdir · 7 stopped raw-ollama']);
    expect(rowsOf(ended('killed by you while running'))).toEqual(['freshdir · 7 stopped raw-ollama']);
    // A task that failed on its own stays too, and says so: a thing you must be able to see, until you remove it.
    expect(rowsOf(ended('the worker exited with 1'))).toEqual(['freshdir · 7 failed raw-ollama']);
  });

  it('lets the row go when the user removes it — the event path, and the board a client attaches with', () => {
    const ended = reduceTree(HANDOVER.reduce(reduceTree, emptyTree()), { type: 'task.failed', taskId: '7', message: 'killed by you while running', seq: 494, at: at + 9_000, repo: REPO });
    const gone = reduceTree(ended, { type: 'task.dismissed', taskId: '7', seq: 495, at: at + 9_500, repo: REPO });
    expect(rowsOf(gone, ['7'])).toEqual([]);
    // The task is still the tree's — `/report 7`, `/diff 7`, the tab all know it — only the crew does not draw it.
    expect(gone.tasks['7']?.state).toBe('failed');
    const [seed] = BOARD;
    if (seed === undefined) throw new Error('no board row');
    expect(rowsOf(restoreTree([{ ...seed, state: 'failed', dismissedAt: at + 9_500 }]))).toEqual([]);
    expect(rowsOf(restoreTree([{ ...seed, state: 'failed' }]))).toEqual(['freshdir · 7 failed raw-ollama']);
  });

  it('wears merged once the work has landed, and stays', () => {
    const done = reduceTree(HANDOVER.reduce(reduceTree, emptyTree()), { type: 'task.done', taskId: '7', summary: 'added it', confidence: 1, workerId: 'raw-ollama-3', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 494, at: at + 9_000, repo: REPO });
    expect(rowsOf(done)).toEqual(['freshdir · 7 done raw-ollama']);
    const merged = reduceTree(done, { type: 'task.merged', taskId: '7', branch: 'b', files: [], auto: false, seq: 495, at: at + 9_500, repo: REPO });
    expect(rowsOf(merged)).toEqual(['freshdir · 7 merged raw-ollama']);
  });

  // The crew sorted by need (2026-10-16): a settled row folds until this client opens it, and a count this client
  // picked keeps its rows alone — both read off this client's `Ui`, never another's.
  it('folds a merged row until the client opens it, and filters by the count the client picked', () => {
    const done = reduceTree(HANDOVER.reduce(reduceTree, emptyTree()), { type: 'task.done', taskId: '7', summary: 'added it', confidence: 1, workerId: 'raw-ollama-3', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq: 494, at: at + 9_000, repo: REPO });
    const merged = reduceTree(done, { type: 'task.merged', taskId: '7', branch: 'b', files: [], auto: false, seq: 495, at: at + 9_500, repo: REPO });
    const f = wideFrame();
    const sidebar = (ui: Partial<typeof f.ui>, tree: Tree) => cockpitFrom({ ...f, ui: { ...f.ui, ...ui }, live: { ...f.live, repo: 'freshdir', tree, stopping: new Set() } }).sidebar;
    expect(sidebar({}, merged)).toMatchObject({ workers: [], fold: { open: false, states: ['merged'] }, counts: { done: 0 } });
    expect(sidebar({ crewFilter: 'done' }, done).workers.map((w) => w.state)).toEqual(['done']);
    expect(sidebar({ crewFilter: 'failed' }, done)).toMatchObject({ workers: [], filter: 'failed', counts: { done: 1 } });
  });

  // The R20 review of pass 3. The ask outlives the outcome by design, and nothing ever ended it: `/kill 7`
  // and then `/resume 7` drew the *new* worker as `stopping` for its whole life and dropped its row the moment
  // it finished. Driven through the reducer rather than a literal set, because the defect was that the set
  // never emptied — a test that hands `stopping` in cannot see it.
  const KILLED: Stamped = { type: 'task.alert', taskId: '7', kind: 'kill', detail: 'asked to stop', seq: 493, at: at + 8_000, repo: REPO };
  const KILL_THEN_RESUME: readonly Stamped[] = [
    KILLED,
    { type: 'task.failed', taskId: '7', message: 'killed by you while running', seq: 494, at: at + 9_000, repo: REPO },
    { type: 'task.started', taskId: '7', workerId: 'raw-ollama-9', adapter: 'raw-ollama', cwd: '', rulesHash: '', cardHash: '', reason: 'unused in the window', light: false, seq: 495, at: at + 20_000, repo: REPO },
  ];

  it('forgets the ask when a new worker takes the task, so a resumed row is not born stopping', () => {
    const asked = [...HANDOVER, KILLED].reduce(reduceWatched, emptyWatched);
    expect([...asked.stopping]).toEqual(['7']);
    const resumed = KILL_THEN_RESUME.slice(1).reduce(reduceWatched, asked);
    expect([...resumed.stopping]).toEqual([]);
    // The resumed worker is working, not stopping — it reads the word of the state it is actually in.
    const tree = [...HANDOVER, ...KILL_THEN_RESUME].reduce(reduceTree, emptyTree());
    expect(rowsOf(tree, [...resumed.stopping])).toEqual(['freshdir · 7 working raw-ollama']);
  });

  // The strays soak (§25.97 row 6): `/kill 5` on the tester leg, then `/resume 5`, drew two rows for #5 — the
  // killed worker `blocked` beside the resumed one `done`. The tree left the killed worker `failed`, which only
  // the ask kept out of the crew, and the resume ends the ask. The soak store's own events, in order.
  it('drops the killed worker when the task is resumed: one row, the worker that took it again', () => {
    const started = (workerId: string, seq: number): Stamped => ({ type: 'task.started', taskId: '5', workerId, adapter: 'raw-ollama', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, seq, at: at + seq, repo: REPO });
    const SOAK: readonly Stamped[] = [
      started('raw-ollama-12', 515),
      { type: 'worker.rotated', taskId: '5', from: 'raw-ollama-12', to: 'raw-ollama-14', contextTokens: 0, seq: 517, at: at + 517, repo: REPO },
      { type: 'task.alert', taskId: '5', kind: 'kill', detail: 'stopped from the board', seq: 541, at: at + 541, repo: REPO },
      { type: 'task.failed', taskId: '5', message: 'killed by you: stopped from the board', seq: 544, at: at + 544, repo: REPO },
      started('raw-ollama-16', 551),
    ];
    const DONE: Stamped = { type: 'task.done', taskId: '5', summary: 'added pow', confidence: 1, workerId: 'raw-ollama-16', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 636, at: at + 636, repo: REPO };
    const stopping = [...SOAK.reduce(reduceWatched, emptyWatched).stopping];
    expect(rowsOf(SOAK.reduce(reduceTree, emptyTree()), stopping)).toEqual(['freshdir · 5 working raw-ollama']);
    expect(rowsOf([...SOAK, DONE].reduce(reduceTree, emptyTree()), stopping)).toEqual(['freshdir · 5 done raw-ollama']);
    // A worker that failed on its own and was resumed is replaced the same way: no ask is involved at all.
    expect(rowsOf([...SOAK.filter((e) => e.type !== 'task.alert'), DONE].reduce(reduceTree, emptyTree()))).toEqual(['freshdir · 5 done raw-ollama']);
  });

  it('keeps the resumed row when it finishes, where the remembered ask used to delete it', () => {
    const watched = [...HANDOVER, ...KILL_THEN_RESUME].reduce(reduceWatched, emptyWatched);
    const done = reduceTree([...HANDOVER, ...KILL_THEN_RESUME].reduce(reduceTree, emptyTree()), { type: 'task.done', taskId: '7', summary: 'added the title line', confidence: 1, workerId: 'raw-ollama-9', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 496, at: at + 30_000, repo: REPO });
    // With the ask still remembered this was `[]`: a task you had killed once could never be seen to finish.
    expect(rowsOf(done, [...watched.stopping])).toContain('freshdir · 7 done raw-ollama');
  });
});

// P16 — the row's second line. A worker entry's two rows are where it is running and *what it is*, and until
// this the second one was the adapter alone: a task on `raw-openai` because the vendor was out of quota and a
// task on `raw-openai` because Briefy chose its own light worker read identically. The word rides
// `task.started`, so only the one the placement chose wears it.
describe('a light worker says so on its second line (P16)', () => {
  const at = 1_788_080_273_000;
  const started = (adapter: string, o: { readonly light: boolean }): Stamped => ({ type: 'task.started', taskId: '9', workerId: `${adapter}-1`, adapter, cwd: '', rulesHash: '', cardHash: '', reason: '', light: o.light, seq: 1, at, repo: '/tmp/freshdir' });

  const labelOf = (e: Stamped): string => {
    const f = wideFrame();
    const v = cockpitFrom({ ...f, live: { ...f.live, repo: 'freshdir', tree: reduceTree(emptyTree(), e), stopping: new Set() } });
    return v.sidebar.workers[0]?.label ?? '';
  };

  it('reads `raw-openai · light` for Briefy\'s own worker, and the adapter alone for the vendor\'s', () => {
    expect(labelOf(started('raw-openai', { light: true }))).toBe('raw-openai · light');
    expect(labelOf(started('raw-openai', { light: false }))).toBe('raw-openai');
    expect(labelOf(started('codex', { light: false }))).toBe('codex');
  });
});

// A room's row is `running` and its worker `working` whatever its CLI does: the sidebar read `working · quiet 28m` over
// a CLI that had closed (the owner's screenshot, 2026-10-01). It says the room's own head word now.
describe('a room says its own state in the sidebar, never a worker clock (2026-10-01)', () => {
  const at = 1_788_080_273_000;
  const events = (detail: string): readonly Stamped[] => [
    { type: 'task.created', taskId: '110', brief: 'room · cli', compiled: null, seq: 1, at, repo: '/tmp/ni1' },
    { type: 'task.started', taskId: '110', workerId: 'w110', adapter: 'raw-openai', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, room: true, seq: 2, at, repo: '/tmp/ni1' },
    { type: 'task.alert', taskId: '110', kind: 'room', detail, seq: 3, at: at + 1, repo: '/tmp/ni1' },
  ];
  const row = (detail: string) => {
    const f = wideFrame();
    const tree = events(detail).reduce(reduceTree, emptyTree());
    const v = cockpitFrom({ ...f, ui: { ...f.ui, settledOpen: true }, live: { ...f.live, repo: 'ni1', tree, now: at + 30 * 60_000, stopping: new Set() } });
    return v.sidebar.workers[0];
  };

  it('reads closed, idle and blocked off the room, and puts no quiet clock under it', () => {
    expect(row('closed · its CLI was closed — ^A a opens it again on its session')?.state).toBe('closed');
    expect(row('idle · your turn')?.state).toBe('idle');
    expect(row('needs you · allow Bash rm -rf dist?')?.state).toBe('blocked');
    expect(row('working · Bash npm test')?.label ?? '').not.toMatch(/quiet/u);
  });
});
