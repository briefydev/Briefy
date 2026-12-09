// E52 — live parity (M13.5, plan §0f): the *running* client, driven to each screen's state by events and keys —
// never constructed — captured frame by frame and compared row by row with the screens layer's own plan of the
// same state. E44 proves a renderer exists for every screen; this proves the surface moved onto it: what the
// developer sees is those rows, not a picture of them. One case per screen; 0 mismatched rows passes.
//
// **Two screens left the set** rather than being excused: S4 (the tasks screen) and S7 (a worker's own screen)
// were reached with `^T`, and the cockpit is the only screen now (§3, §4.7 — `^T`, `^B` and `^O` are gone). A
// case for a screen no key opens would be driving nothing and comparing it to a picture. What replaced them is
// `S4a`: the crew, in the sidebar's second half, which is on screen at all times and needs no chord at all.
import type { Stamped } from '../../core/events.js';
import { DEFAULT_THEME } from '../../core/theme.js';
import { runClient } from '../../engine/loop.js';
import { fakeTerm } from '../../engine/fake.js';
import { compose, GUTTERS, renderGrid } from '../../engine/grid.js';
import type { Depth } from '../../ui/caps.js';
import type { BoardRow } from '../../core/rpc.js';
import { boardRow as fixtureRow } from '../board-fixture.js';
import { WELCOME } from '../../ui/screens/welcome.js';
import { transcriptLines, transcriptRows } from '../../ui/conversation.js';
import { focusOf, initialUi, placeholderOf, popupOf, waitingTasks } from '../../ui/derive.js';
import { completeOf } from '../../ui/complete.js';
import { latestOffer } from '../../ui/offer.js';
import { attentionLine } from '../../engine/say.js';
import { emptyEditor, reduceEditor, type Editor } from '../../ui/editor.js';
import type { Ui } from '../../ui/keymap.js';
import { nextProfile } from '../../harness/modes.js';
import { startReview, type Review } from '../../ui/review.js';
import { planFrame, type FrameInput } from '../../ui/screens/frame.js';
import { openedFolds } from '../../engine/diff-open.js';
import { filesOf } from '../../ui/screens/diff.js';
import { cardHere } from '../../ui/card-home.js';
import { dockFieldOf } from '../../ui/screens/cockpit-live.js';
import { talkCols } from '../../ui/screens/cockpit-dock.js';
import { emptyWatched, reduceWatched } from '../../ui/screens/live-worker.js';
import { initial, reduce } from '../../ui/state.js';
import { reduceTree, restoreTree } from '../../ui/tree.js';
import { showIn } from '../../ui/cockpit-tree.js';
import { fakeClient, frameInput, settle } from '../frame-fixture.js';
import { allPass, OK_COLUMN, ratio, runEval, sampleOf, sequential, write, type EvalCase, type Sample } from '../kit.js';

type Metrics = { readonly rows: number; readonly mismatches: number };

const COLUMNS = 100;
const ROWS = 40;
const MARGIN = 2;
const WINDOW = 200_000;
const PROFILE = 'auto-edits';
/** `^A`, the cockpit's prefix. */
const PREFIX = '\u0001';
const CTRL_G = '\u0007';
const CTRL_K = '\u000b';
const ENTER = '\r';
const SHIFT_TAB = '\u001b[Z';
const TAB = '\t';
/** The spinner and its clock move with time; the row is compared with both held still. */
const SPINNER = /[✻✽✶✳] (thinking|running)(.*?)\d+(?:h\d\dm|m\d\ds|s)\b/gu;
const FILES = ['src/index.ts', 'src/limit.ts', 'src/routes/upload.ts'];
const HUNKS = { checkout: '/w', hunks: [{ index: 0, file: 'src/routes/upload.ts', added: 1, removed: 1, at: 31, lines: ['-const r = await handle(req)', '+const r = await rateLimit(ip, () => handle(req))'] }], findings: [{ path: 'src/routes/upload.ts', line: 31, severity: 'must-fix', claim: 'ip is attacker-controlled' }] };
const SEQ = 1;
/** The one clock both sides read: the events are stamped on it, the running client is booted on it (`now`), and the
 *  plan draws at it — so a running call's clock reads the same `0s` on both rather than the wall's age of the epoch. */
const NOW = 0;

const stamp = <T extends { readonly type: string }>(e: T, at = NOW): T & { readonly seq: number; readonly at: number } => ({ ...e, seq: SEQ, at });

/** The evals' one board row (`board-fixture.ts`, R7), as this case's id, line and state. */
const boardRow = (id: string, brief: string, state: string): BoardRow => ({ ...fixtureRow(0, 'running'), id, brief, state, workerId: state === 'queued' ? null : `w${id}`, adapter: state === 'queued' ? null : 'raw-openai', lastAction: '', summary: '', branch: `briefy/task-${id}` });

const BOARD: readonly BoardRow[] = [boardRow('11', 'extract the rate limiter', 'running'), boardRow('12', 'rate limit the upload endpoint', 'running'), boardRow('15', 'update deps.md', 'queued')];

const CHAT: readonly Stamped[] = [
  stamp({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why does the upload route bypass the limiter on retries?' }),
  stamp({ type: 'tool.called', turnId: 't1', callId: 'c1', name: 'read_file', input: { path: 'src/routes/upload.ts' } }),
  stamp({ type: 'tool.result', turnId: 't1', callId: 'c1', name: 'read_file', output: 'x', ms: 3 }),
  stamp({ type: 'turn.delta', turnId: 't1', text: 'Because the retry path calls `handle()` directly.\n\n## What happens\n- upload() wraps the first attempt\n' }),
  stamp({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 5, totalMs: 9 }),
];
const TOOLS: readonly Stamped[] = [
  stamp({ type: 'turn.started', turnId: 't2', kind: 'chat', input: 'what changed?' }),
  stamp({ type: 'tool.called', turnId: 't2', callId: 'c2', name: 'search', input: { query: 'rateLimit' } }),
  stamp({ type: 'tool.result', turnId: 't2', callId: 'c2', name: 'search', output: '4 hits', ms: 2 }),
  stamp({ type: 'tool.called', turnId: 't2', callId: 'c3', name: 'list_files', input: { path: 'src' } }),
  stamp({ type: 'tool.result', turnId: 't2', callId: 'c3', name: 'list_files', output: 'a\nb', ms: 1 }),
  stamp({ type: 'turn.done', turnId: 't2', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 5, totalMs: 9 }),
];
const WORKING: readonly Stamped[] = [stamp({ type: 'turn.started', turnId: 't3', kind: 'task', input: 'add a table test for the retry path' })];
const TURN: readonly Stamped[] = [stamp({ type: 'turn.started', turnId: 't4', kind: 'task', input: 'rate limit the upload endpoint' }), stamp({ type: 'task.created', taskId: '12', brief: 'rate limit the upload endpoint', compiled: { task: 'rate limit the upload endpoint', constraints: ['never touch the legacy folder'], doneWhen: ['npm test green'], mode: 'implement' } })];
const GATE: readonly Stamped[] = [stamp({ type: 'task.verified', taskId: '12', passed: false, checks: [{ name: 'npm test', ok: true, evidence: '18 passing', rule: '' }, { name: 'test -f', ok: false, evidence: 'missing deps.md', rule: 'always run test -f deps.md before every commit' }] })];
const WHY: readonly Stamped[] = [stamp({ type: 'memory.why', id: 7, kind: 'rule', text: 'never run git push', bornAt: 0, source: 'turn:t1', provenance: 'user', why: '', corrections: [], target: 'hook', targetDetail: 'the pre-tool hook refuses the command', fired: 3, lastFiredAt: 0, overrides: 0, scope: null })];
const CARD: readonly Stamped[] = [stamp({ type: 'permission.request', requestId: 'q1', taskId: '12', workerId: 'w12', tool: 'Bash', what: 'run: npm install --save-dev vitest-mock-extended', blastRadius: 'writes package.json', reversible: true, input: { command: 'npm install' } })];
const PLAN: readonly Stamped[] = [stamp({ type: 'goal.planned', goalId: 'g1', line: 'move every route onto the limiter', tasks: [{ line: 'extract the limiter', mode: 'implement', dependsOn: [] }, { line: 'wrap upload', mode: 'implement', dependsOn: [0] }], estimate: null, note: '', file: '~/.briefy/plans/g1.md' })];
const STREAM: readonly Stamped[] = [stamp({ type: 'worker.tool', id: '', taskId: '11', workerId: 'w11', name: 'Read', input: { file_path: 'src/parse.ts' }, parent: null }), stamp({ type: 'worker.text', taskId: '11', workerId: 'w11', text: 'three separate it() blocks; the rule wants a table.' })];

/** `tail` is replayed on connect; `live` arrives over the socket after the mount — a screen an event opens is
 *  opened only by a live event, never by a replay (a reconnect must not pop up last week's `/why`). */
type Case = { readonly tail: readonly Stamped[]; readonly live?: readonly Stamped[]; readonly board: readonly BoardRow[]; /** #11 opened by hand (`OPEN`) before the live events and the keys. */ readonly opened?: boolean; readonly keys: readonly string[]; readonly ui: Partial<Ui>; readonly typed?: string; readonly queued?: readonly string[]; readonly depth?: Depth; readonly review?: boolean; /** The terminal's width when not the default: the floor needs 160 (M17 17.3). */ readonly columns?: number; /** The adapters whose workers run on a terminal: `a` takes keys only on those. */ readonly terminals?: readonly string[] };
const FLOOR = 160;
/** The floor's minimum: the live pane at its narrowest, the head giving way, the vendor's rows cut with the mark. */
const FLOOR_MIN = 140;

/** #11 opened from the Briefy tab by keys alone, as a terminal without a mouse does it: `/diff 11` puts it on a
 *  worker tab with its diff in front (a client act, no turn), and Tab twice — past the worker's pane — gives the
 *  keys back to the chat, where a tab opens with them. */
const OPEN: readonly string[] = ['/diff 11', ENTER, TAB, TAB];

/** What drives each screen: the events replayed on connect, the board, the keys pressed, and the state those keys must leave. */
const CASES: Readonly<Record<string, Case>> = {
  C1: { tail: CHAT, board: [], keys: [], ui: {} },
  C2: { tail: TOOLS, board: [], keys: [], ui: {} },
  C3: { tail: WORKING, board: [], keys: ['x', ENTER], ui: { scroll: 0 }, queued: ['x'] },
  P1: { tail: [], board: [], keys: ['/bo'], ui: { menuIndex: 0 }, typed: '/bo' },
  P2: { tail: [], board: [], keys: ['@src'], ui: { menuIndex: 0 }, typed: '@src' },
  // A board with work on it no longer opens a worker by itself — the client opens on the Briefy tab and stays
  // there (the owner, 2026-09-25) — so every case about a worker opens #11 first, as you would (`opened`). The
  // Deck and the dial are drawn *over* that, not instead of it.
  P3: { tail: [], board: BOARD, opened: true, keys: [CTRL_K, 'switch 12'], ui: { deck: true, menuIndex: 0, selected: '11' }, typed: 'switch 12' },
  P4: { tail: [], board: [], keys: [SHIFT_TAB], ui: { dial: true, profile: nextProfile(PROFILE) } },
  S1: { tail: TURN, board: [], keys: [], ui: {} },
  S2: { tail: [], live: GATE, board: [], keys: [], ui: {} },
  S3: { tail: [], live: WHY, board: [], keys: [], ui: {} },
  // S4, S7 and D1 have **no drive left**: `^T` opened the tasks screen and the worker screen behind it, and the
  // cockpit is the only screen now (§3, §4.7 — `^T`, `^B` and `^O` are gone from the keymap). Their renderers
  // still exist and E44 still draws them from state, but nothing in the client reaches them, so there is no
  // live frame to compare and a case that pretended otherwise would be asserting a screen nobody can open.
  // What replaced them: the crew is the sidebar's second half, which **is** the board since pass 4 cut `/board`.
  S4a: { tail: [], board: BOARD, opened: true, keys: [], ui: { selected: '11' } },
  // The floor opened on #11 before the card for #12 arrived, and a card does not move the selection (17.3): it waits
  // on its own home, and the bar here names it (cards follow their work, `card-home.ts`).
  S5: { tail: [], live: CARD, board: BOARD, opened: true, keys: [], ui: { selected: '11' } },
  S6: { tail: [], live: PLAN, board: [], keys: [], ui: {} },
  // `^A a` attaches to the worker the cockpit opened on: every key after it is that worker's (§3).
  S8: { tail: STREAM, board: BOARD, opened: true, keys: [PREFIX, 'a'], ui: { focus: 'pty', selected: '11', attached: '11' }, terminals: ['raw-openai'] },
  S9: { tail: [], board: BOARD, opened: true, keys: [CTRL_G], ui: { focus: 'review', selected: '11' }, review: true },
  S10: { tail: [], board: BOARD, opened: true, keys: [CTRL_K], ui: { deck: true, menuIndex: 0, selected: '11' } },
  D1: { tail: [], board: BOARD, opened: true, keys: [], ui: { selected: '11' }, depth: 'mono' },
  // The floor on a wide terminal, a worker running and opened (17.3).
  L1: { tail: STREAM, board: BOARD, opened: true, keys: [], ui: { selected: '11' }, columns: FLOOR },
  // `a` on the floor takes the keys: the pane's edge is amber and the strip says whose they are.
  L1a: { tail: STREAM, board: BOARD, opened: true, keys: ['a'], ui: { selected: '11', attached: '11', focus: 'pty' }, columns: FLOOR, terminals: ['raw-openai'] },
  L1m: { tail: STREAM, board: BOARD, opened: true, keys: [], ui: { selected: '11' }, columns: FLOOR_MIN },
};

/** The star (C5, task row 98) breathes with the clock; the comparison holds it at the still glyph the plan draws.
 *  Its smallest frame is the `·` every row separates with, so both sides lose their dots alike — the compare stays
 *  fair. The worker's own turn is retired with the half-circles (plan.md 31.3): nothing else to hold still. */
const LIVING = /[·✢✶✻]/gu;
const strip = (rows: readonly string[]): readonly string[] => rows.map((l) => l.replaceAll(LIVING, '✳').replaceAll(SPINNER, '· $1$2Ns').trimEnd());

const typedEditor = (text: string | undefined): Editor => (text === undefined ? emptyEditor() : reduceEditor(emptyEditor(), { type: 'set', text }));

/** The frame the screens layer plans for the state the keys must have produced — the same derivations app.tsx makes. */
/** The pane you own draws the selected task's diff from git (31.8), which the fake client answers for; the plan
 *  must hold the same answer, or it compares a floor that fetched against one that did not. */
/** The folder briefy was started in is a sidebar row from the **first frame** (§4.4): `repo.attach` has already
 *  registered it, so the client seeds the row and the daemon's list replaces it a moment later. The plan side
 *  seeds the same one, or every case would differ by the repos half alone. */
/** The row the client seeds for the folder it was started in, before `repos.list` answers: no branch, and
 *  `git: 'unknown'` — the client saying it has not been told yet, which draws an empty second line rather than
 *  `no git` (§4b step 7). The plan side says the same or the two frames differ on that one row. */
const HERE = [{ repo: 'demo', name: 'demo', attached: true, tasks: 0, counts: {}, branch: '', parent: '', git: 'unknown' as const }];

const extraFor = (selected: string | null): FrameInput['extra'] => ({ ...frameInput().extra, files: FILES, repos: HERE, ...(selected === null ? {} : { diff: { taskId: selected, hunks: HUNKS.hunks } }) });

/** The columns the client plans in: the terminal's own on the floor — its rows bleed to both edges since
 *  2026-09-06 — and the room's between the gutters. The same question `session.ts` asks, asked here, or this
 *  compares a floor drawn at one width against a floor planned at another. */
// The cockpit bleeds to both edges, so the rows it plans are the terminal's own columns.
const planColumnsOf = (columns: number): number => columns;

/** The client opens a change that fits a screen as its diff lands (`engine/diff-open.ts`, task row 107): the plan opens
 *  it the same way, or it draws the folded list the client no longer shows. */
const openedAs = (ui: Ui): Ui => {
  const folds = ui.selected === null ? null : openedFolds(ui.diffFolds, ui.selected, filesOf(HUNKS.hunks));
  return folds === null ? ui : { ...ui, diffFolds: folds };
};

const expected = (c: Case, depth: Depth, rows: number): FrameInput => {
  const columns = c.columns ?? COLUMNS;
  const all = [...c.tail, ...(c.live ?? [])];
  const screen = all.reduce(reduce, initial('fake:model'));
  const tree = all.reduce(reduceTree, restoreTree(c.board));
  const editor = typedEditor(c.typed);
  const waiting = waitingTasks(screen.questions);
  const opened: Ui = openedAs({ ...initialUi({ profile: PROFILE, fronts: null, mouse: false }), ...c.ui });
  // The selection and the focused pane are one fact: a patch that moves `selected` moves what the focused pane is
  // showing with it (`session.patch`) — and, since the Briefy tab (2026-09-24), off that tab onto a worker tab. The
  // plan reads the moved state for the frame **and** for the dock's wrap, or it wraps to one tab and draws another.
  const ui: Ui = { ...opened, cockpit: showIn(opened.cockpit, opened.selected) };
  // The card drawn where you are, by the client's own rule: a card follows its work (`card-home.ts`).
  const question = cardHere(screen.questions, ui);
  const focus = focusOf(ui, { question, login: screen.login }, editor);
  // The live client plans in the width between the gutters (grid.ts GUTTER); the conversation wraps there too.
  const width = columns - GUTTERS - MARGIN;
  const planColumns = planColumnsOf(columns);
  const deckRows = tree.order.map((taskId) => ({ taskId, state: tree.tasks[taskId]?.state ?? 'queued', brief: tree.tasks[taskId]?.brief ?? '', waiting: waiting.has(taskId), goalId: null }));
  const look = { depth, theme: DEFAULT_THEME } as const;
  const wrapped = transcriptLines(screen, width, WELCOME, { look });
  const review: Review | null = c.review === true ? startReview('11', HUNKS) : null;
  const started = all.find((e) => e.type === 'turn.started');
  const watched = all.reduce(reduceWatched, emptyWatched);
  const live = { tree, waiting, stopping: watched.stopping, now: NOW, windowTokens: WINDOW, selected: ui.selected, repo: 'demo', adapters: ['raw-openai'] };
  return frameInput({
    size: { rows, columns: planColumns },
    look,
    repo: [],
    cwd: 'demo',
    // The repo this client is in: what the sidebar's one focused row is, and what its state mark reads from.
    repoPath: 'demo',
    live,
    conversation: { screen, width, now: NOW, turnStartedAt: started === undefined ? null : started.at, queue: c.queued ?? [], welcome: WELCOME, look },
    wrapped,
    // The **dock** draws the conversation, on every tab (P6), wrapped to its own field — which the client
    // memoises and hands over, so the plan reads it from the same function (R7).
    // …with the chips the latest reply offers (T19 row 2), from the one function the client reads them by (R7).
    talk: transcriptRows(screen, talkCols(dockFieldOf({ columns: planColumns, rows, ui })), WELCOME, { look, offer: latestOffer({ lines: screen.lines, tree, selected: ui.selected }) }),
    ui: { ...ui, screen: (c.live ?? []).map((e) => screenFromEventOf(e)).find((v) => v !== null) ?? null },
    editor,
    // The placeholder is one short invitation a state (P3), and the state that decides it is who has the keys —
    // the same `focusOf` the client reads, so a card pending on the plan side says the card's line too.
    placeholder: placeholderOf(ui, { busy: screen.busy, focus, card: question }),
    // What `/` and `@` rank and preview by (T19 row 3), from the pieces the client's own reading uses (R7): no
    // use yet, no worker's files, and the dial the case was booted with.
    popup: popupOf({ focus, editor, menuIndex: ui.menuIndex, files: FILES, deck: { open: ui.deck, rows: deckRows }, folders: [], search: null, complete: completionOf(ui, tree) }),
    question,
    review,
    watched,
    transcript: null,
    fronts: null,
    terminals: c.terminals ?? [],
    extra: { ...extraFor(ui.selected), outcomes: outcomesOf(all) },
  });
};

/** The corner names a card landing and a worker failing (T18 row 5): the same line the client says, on the
 *  plan's own clock — the toast stands above the composer, and the dock gives up its rows (R7). */
const outcomesOf = (all: readonly Stamped[]): FrameInput['extra']['outcomes'] =>
  all.flatMap((e) => {
    const named = attentionLine(e);
    return named === null ? [] : [{ text: named.text, at: NOW, undo: '', note: named.note }];
  });

/** What `/` and `@` rank and preview by (T19 row 3), from the pieces the client's own reading uses (R7): no use
 *  yet, no worker's files, the dial the case was booted with, and the crew as the tree holds it. */
const completionOf = (ui: Ui, tree: Tree): ReturnType<typeof completeOf> =>
  completeOf({
    recent: {},
    now: NOW,
    selected: ui.selected === null ? null : { taskId: ui.selected, state: tree.tasks[ui.selected]?.state ?? 'queued' },
    calls: [],
    hunks: [],
    preview: { model: '', profile: PROFILE, branch: '', running: Object.values(tree.workers).filter((w) => w.state === 'working').length, theme: DEFAULT_THEME, motion: ui.motion, details: ui.details },
  });

// A full screen an event opens is the client's own map (screens/from-events.ts); the tail is replayed through it too.
import { screenFromEvent as screenFromEventOf } from '../../ui/screens/from-events.js';
import type { Tree } from '../../ui/tree.js';

const drive = async (c: Case, depth: Depth): Promise<readonly string[]> => {
  const { client, emit } = fakeClient((method) => (method === 'repo.files' ? FILES : method === 'task.hunks' ? HUNKS : null));
  const term = fakeTerm({ cols: c.columns ?? COLUMNS, rows: ROWS });
  const pressed = async (keys: readonly string[]): Promise<void> => {
    for (const key of keys) {
      term.feed(key);
      await settle();
      app.flush();
    }
  };
  const app = runClient({ client, candidate: 'fake:model', repo: 'demo', pending: [], fronts: null, board: c.board, profile: PROFILE, adapters: ['raw-openai'], terminals: c.terminals ?? [], tail: c.tail, windowTokens: WINDOW, now: () => NOW, caps: { depth, mouse: false, links: false, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: DEFAULT_THEME } }, term);
  await settle();
  await pressed(c.opened === true ? OPEN : []);
  for (const e of c.live ?? []) emit(e);
  app.flush();
  await pressed(c.keys);
  const frame = strip(app.frame());
  app.quit();
  return frame;
};

/** The same rows through the same grid, so the comparison is plan against plan and never against a renderer. */
const planned = (c: Case, depth: Depth, rows: number): readonly string[] => strip(renderGrid(compose(planFrame(expected(c, depth, rows)), { cols: c.columns ?? COLUMNS, rows, ground: '' })));

const judge = async ({ id, input }: EvalCase): Promise<Sample<Metrics>> => {
  const c = CASES[input];
  if (c === undefined) return sampleOf({ evalId: 'e52', candidate: 'live', caseId: id, ok: false, metrics: { rows: 0, mismatches: 1 } });
  const depth = c.depth ?? '16';
  const live = await drive(c, depth);
  const want = planned(c, depth, ROWS);
  const rows = Math.max(live.length, want.length);
  const bad = Array.from({ length: rows }, (_, i) => i).filter((i) => live[i] !== want[i]);
  for (const i of bad) write(`  ✗ ${input}:${String(i)}\n    live ${live[i] ?? '(no row)'}\n    plan ${want[i] ?? '(no row)'}`);
  write(`  ${bad.length === 0 ? 'ok ' : 'BAD'} ${input} ${String(rows)} rows · ${String(bad.length)} mismatches`);
  return sampleOf({ evalId: 'e52', candidate: 'live', caseId: id, ok: bad.length === 0, metrics: { rows, mismatches: bad.length } });
};

await runEval<Metrics>({
  id: 'e52',
  casesPath: 'src/evals/sets/e52.jsonl',
  defaultLimit: 40,
  columns: [OK_COLUMN, { key: 'screens', label: 'screens the running client draws row for row', align: 'right' }],
  footer: 'gate: the running client, driven by events and keys to each of the eighteen screens, draws the screens layer’s rows — 0 mismatches',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('live', samples, { screens: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
