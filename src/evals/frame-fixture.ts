// A frame of the client as the evals plan it (R7): the whole `FrameInput` with nothing in it, so a gate that
// needs the frame the client would draw (E35 the mouse, E52 live parity) describes only what its case is about.
import { asStamped, type Stamped } from '../core/events.js';
import { PLAN_ANSWERS } from '../core/goal.js';
import type { Question } from '../ui/state.js';
import type { Caps } from '../ui/caps.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import type { FrontListResult } from '../core/rpc.js';
import type { FrameInput } from '../ui/screens/frame.js';
import { emptyWatched, reduceWatched } from '../ui/screens/live-worker.js';
import { emptyEditor } from '../ui/editor.js';
import { initial } from '../ui/state.js';
import { emptyTree, reduceTree, type Tree } from '../ui/tree.js';
import { statusOf, type StatusLine } from '../ui/status.js';
import { cardAsks } from '../ui/card-home.js';
import { panesIn, showIn } from '../ui/cockpit-tree.js';
import { barSubject } from '../ui/breakpoint.js';
import type { LiveInput } from '../ui/screens/live.js';
import type { StatusInput } from '../ui/screens/status-row.js';
import { keyContext } from './kit.js';
import { SETTLED } from '../engine/motion.js';

/** One turn of a conversation: a question, a tool call, its result, and the reply — long enough that the reply
 *  wraps twice at eighty columns. Two gates draw the same turn (E60 the never-show frames, E76 the transcript's
 *  rhythm), and one fixture is what keeps them talking about the same picture (R7). */
export const CHAT_TURN: readonly Stamped[] = [
  { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why does the upload route bypass the limiter on retries?', seq: 1, at: 0 },
  { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'read_file', input: { path: 'src/routes/upload.ts' }, seq: 2, at: 0 },
  { type: 'tool.result', turnId: 't1', callId: 'c1', name: 'read_file', output: 'x', ms: 3, seq: 3, at: 0 },
  { type: 'turn.delta', turnId: 't1', text: 'Because the retry path calls `handle()` directly — a sentence long enough to be wrapped at eighty columns and then some more so it wraps twice.', seq: 4, at: 0 },
];

/** Events stamped in order, as a stream delivers them: each call the next `seq`, at one moment — what a case that
 *  builds a tree from events needs, from one place (R7). */
export const stamper = (at: number): ((e: Record<string, unknown>) => Stamped) => {
  let seq = 0;
  return (e) => {
    seq += 1;
    return asStamped(e, { seq, at, repo: '' });
  };
};

/** A task created and started on a headless worker: the two events every worker-pane case opens with, from one
 *  place so the cases describe only what they are about (R7). */
export const workerStarted = (o: { readonly taskId: string; readonly workerId: string; readonly at: number }): readonly Stamped[] => [
  asStamped({ type: 'task.created', taskId: o.taskId, brief: 'put the limiter on the retry path', compiled: null }, { seq: 1, at: o.at, repo: '' }),
  asStamped({ type: 'task.started', taskId: o.taskId, workerId: o.workerId, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, { seq: 2, at: o.at, repo: '' }),
];

/** A goal planned as two steps, and the card the daemon raises for it a breath later: the plan dialog's two
 *  halves. Two test files draw this plan — the dialog's own cases and the asking shape's golden frames — and one
 *  fixture keeps them talking about the same picture (R7). */
export const PLANNED_GOAL: Extract<Stamped, { readonly type: 'goal.planned' }> = {
  type: 'goal.planned',
  goalId: 'g1',
  line: 'move rate limiting behind one shared middleware',
  note: '',
  file: '~/.briefy/plans/g1.md',
  tasks: [
    { line: 'extract the limiter into src/limit.ts so both routes can reach it', mode: 'implement', dependsOn: [] },
    { line: 'add the middleware', mode: 'implement', dependsOn: [0] },
  ],
  estimate: { ms: 600_000, costUsd: 0.51, tokens: 64_000, from: 12 },
  seq: 1,
  at: 1,
};
/** The card a task raises before it starts (`harness/spec-expand.ts`): no options, only words — what #62 asked. */
export const WORDS_CARD: Question = { questionId: 'q62', taskId: '62', text: 'Before task #62 starts, 1 thing the repo and memory do not settle:\n1. which store?', options: [], kind: 'question' };
export const PLAN_CARD: Question = { questionId: 'q-plan', text: 'approve the plan', options: PLAN_ANSWERS.map((a) => a.answer), kind: 'plan', input: { tasks: [] } };

export const FRAME_ROWS = 40;
/** The room's own width. The floor is the shape from sixty-four columns up (31.10), so a fixture that means to
 *  draw the *room* — the banner, the conversation, the live block, the hint bar — must be narrower than that.
 *  The floor's own fixtures name their width themselves. */
const FRAME_COLUMNS = 62;
const WINDOW = 200_000;
/** The gutter the screens keep on both sides (app.tsx). */
const MARGIN = 2;

/** What a test terminal admits to: sixteen colours, no mouse, no images, the default theme. */
export const TEST_CAPS: Caps = { depth: '16', mouse: false, links: false, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' };

/** A drawn screen as one string per row. Six test files and two evals were each writing this out; one helper
 *  is what R7 asks for, and it lives beside the frame fixture because that is what they all draw from. */
export const rowTexts = (screen: { readonly rows: readonly { readonly cells: readonly { readonly text: string }[] }[] }): readonly string[] =>
  screen.rows.map((row) => row.cells.map((cell) => cell.text).join(''));

export const frameInput = (over: Partial<FrameInput> = {}): FrameInput => {
  const screen = initial('front');
  const live: LiveInput = { tree: emptyTree(), waiting: new Set(), stopping: new Set(), now: 0, windowTokens: WINDOW, selected: null, repo: 'p-map', adapters: ['raw-openai'] };
  const f: FrameInput = {
    size: { rows: FRAME_ROWS, columns: FRAME_COLUMNS },
    look: { depth: '16', theme: 'clay' },
    repo: ['main · clean'],
    cwd: 'p-map',
    repoPath: '/home/dev/p-map',
    live,
    conversation: { screen, width: FRAME_COLUMNS - MARGIN, now: 0, turnStartedAt: null, queue: [], welcome: [], look: { depth: '16', theme: 'clay' } },
    wrapped: [],
    talk: [],
    ui: keyContext().ui,
    editor: emptyEditor(),
    placeholder: '',
    status: EMPTY_STATUS,
    popup: null,
    question: null,
    review: null,
    watched: emptyWatched,
    transcript: null,
    fronts: null,
    terminals: [],
    glyphs: { ascii: false, reader: false },
    images: 'none',
    extra: { files: [], preview: null, previewFailed: null, repos: [], prs: [], replay: null, screens: {}, diff: null, outcomes: [] },
    motion: SETTLED,
    ...over,
  };
  return { ...f, status: over.status ?? statusFor(f) };
};

/** Stood in for while the frame is being built, and replaced by the line the finished frame implies. */
const EMPTY_STATUS: StatusLine = { dial: { mark: '', word: '' }, subject: { head: '', branch: '', duration: '', next: '' }, ctx: { share: null, used: '', window: '' }, model: '', spend: '', hint: { item: null, text: '' } };

/** Who asks, as a drawn frame's bar names it: `#N`, or Briefy for a card no task raised. */
const askerOf = (q: Pick<Question, 'taskId'>): string => (q.taskId === undefined ? 'briefy' : `#${q.taskId}`);

/** **The bar's line follows the frame it is drawn on** (P2). A fixture that moves the dial, the tree or the
 *  focused pane and left `status` where it was would draw a bar disagreeing with its own frame — which is the
 *  one thing §4 is about — so the line is derived here from the merged frame, by the same rule `session.ts`
 *  derives it by: the worker in front of you, and the branch of the repo this frame is attached to.
 *
 *  **`workerInFront`, not the focused pane alone** (R7): the keys open in the dock, which never holds a worker
 *  (T62 row 1), so reading the pane here and the one owner there made the plan side say the repo where the
 *  live client says the selected row — a bar disagreeing with its own frame, by the door meant to prevent it. */
const statusFor = (f: FrameInput): StatusLine => {
  const { subject, held } = barSubject(f.ui);
  // A card waiting elsewhere is named on the bar, by the rule the client's own bar reads (`card-home.ts`).
  const asks = cardAsks(f.conversation.screen.questions, f.ui, { breakpoint: false });
  return statusOf({
    ...(asks === null ? {} : { asks: askerOf(asks) }),
    profile: f.ui.profile,
    shadowed: f.ui.shadow.state === 'shadow',
    live: f.live,
    screen: f.conversation.screen,
    fronts: f.fronts,
    branch: f.extra.repos.find((r) => r.repo === f.repoPath)?.branch ?? '',
    subject,
    attached: f.ui.attached !== null && f.ui.attached === subject,
    held,
    leave: f.ui.leave,
    // A fixture's daemon never goes: the frame is drawn from a state the wire already delivered.
    gone: false,
  });
};

/** The cockpit with its focused pane on one worker, built from the events the bus carried: the tree and the
 *  timeline reduced from them, the task selected, and the pane's subject set. Two test files were each building
 *  this by hand and jscpd was right about it (R7). `back` scrolls the pane; `diffOff` pins the diff pane closed
 *  so the work pane has the whole width. */
/** A headless pane's input from a task's events (`stream-pane.ts`, `status-row.ts`): the tree and the timeline
 *  reduced from them, five seconds in, laid out to `to` columns. Both files' tests build this one shape. */
export const paneInputOf = (o: { readonly events: readonly Stamped[]; readonly taskId: string; readonly at: number; readonly windowTokens: number; readonly to: number }): StatusInput => ({
  tree: o.events.reduce(reduceTree, emptyTree()),
  taskId: o.taskId,
  watched: o.events.reduce(reduceWatched, emptyWatched),
  now: o.at + PANE_SETTLED_MS,
  windowTokens: o.windowTokens,
  waiting: null,
  still: false,
  to: o.to,
});
const PANE_SETTLED_MS = 5_000;

/** The two things a worker's turn is made of (T18 rows 3 and 6): an edit of a file with the answer that came
 *  back, and a sentence it said. Stamped in order, a second apart, from `at`. */
export const turnEvents = (o: { readonly taskId: string; readonly workerId: string; readonly at: number }): { readonly edit: (id: string, file: string) => readonly Stamped[]; readonly said: (text: string) => Stamped; /** Any call, answered with `lines` — or still out, with none. */ readonly tool: (id: string, name: string, input: unknown, lines?: readonly string[]) => readonly Stamped[] } => {
  let seq = TURN_SEQ_FROM;
  const tool = (id: string, name: string, input: unknown, lines?: readonly string[]): readonly Stamped[] => {
    seq += TURN_STEP;
    return [
      asStamped({ type: 'worker.tool', id, taskId: o.taskId, workerId: o.workerId, name, input, parent: null }, { seq, at: o.at + seq * MS_PER_S, repo: '' }),
      ...(lines === undefined ? [] : [asStamped({ type: 'worker.result', taskId: o.taskId, workerId: o.workerId, id, tail: lines[0] ?? '', ok: true, lines: [...lines] }, { seq: seq + 1, at: o.at + seq * MS_PER_S + HALF_S, repo: '' })]),
    ];
  };
  return {
    tool,
    edit: (id, file) => tool(id, 'Edit', { file_path: file, old_string: 'a', new_string: 'b' }, ['ok']),
    said: (text) => {
      seq += 1;
      return asStamped({ type: 'worker.text', taskId: o.taskId, workerId: o.workerId, text }, { seq, at: o.at + seq * MS_PER_S, repo: '' });
    },
  };
};
const TURN_SEQ_FROM = 10;
const TURN_STEP = 2;
const MS_PER_S = 1_000;
const HALF_S = 500;

/** A cockpit with one **work pane** on that worker. The pane is the first leaf of the tab's tree, which is where
 *  `showIn` puts a worker: the keys open in the dock (T62 row 1), and the dock is never given a worker to show
 *  (P6). Writing it into `tab.focused` put the worker on the dock the moment the keys opened there. */
/** `tree` is for the gate that has to draw a **restored** board rather than a replayed one (E137): a brand-new
 *  client seeds from `board.list` and only then replays the tail, and a frame built from the tail alone would
 *  never touch that seam. Everything else about the frame is the same, `watched` included. */
export const paneOnWorker = (o: { readonly events: readonly Stamped[]; readonly taskId: string; readonly now: number; readonly back?: number; readonly diffOff?: true; readonly tree?: Tree }): FrameInput => {
  const f = wideFrame();
  const tab = { ...(f.ui.cockpit.tabs[0] ?? { id: '1', tree: { pane: 'a' }, panes: {}, focused: 'a', zoomed: null }) };
  const id = panesIn(tab.tree)[0] ?? tab.focused;
  const pane = tab.panes[id] ?? { subject: null, back: 0 };
  // Handed **through** `wideFrame`, not spread over what it returned: the bar's line is derived from the frame
  // it is drawn on (see `statusFor`), and a pane put on the frame afterwards left the bar answering for a frame
  // with nothing selected — which is the one thing this fixture's own rule forbids (E137 read it as `paused`
  // reaching no surface when the surface had never been given the worker).
  return wideFrame({
    live: { ...f.live, tree: o.tree ?? o.events.reduce(reduceTree, emptyTree()), now: o.now, selected: o.taskId },
    watched: o.events.reduce(reduceWatched, emptyWatched),
    ui: { ...f.ui, selected: o.taskId, ...(o.diffOff === true ? { diffPin: 'off' as const } : {}), cockpit: { ...f.ui.cockpit, tabs: [{ ...tab, panes: { ...tab.panes, [id]: { ...pane, subject: o.taskId, back: o.back ?? 0 } } }] } },
  });
};

/** A `front.list` answer with two candidates and the four role rows: what the picker draws from. Two tests were
 *  each writing it out (R7), and what they differ in is which row a role points at and why. `said`: the reason the
 *  daemon sends for the worker's row (`harness/roles.ts reasonOf`). */
export const frontList = (o: { readonly worker: string; readonly by: string; readonly chosen?: boolean; readonly said?: string } = { worker: 'v:small', by: 'follows the model you chose' }): FrontListResult => ({
  chosen: o.chosen ?? true,
  fronts: [
    { id: 'v:small', model: 'small', mark: '', short: 'small', quota: 'plan', priced: true, selected: true },
    { id: 'v:big', model: 'big', mark: '', short: 'big', quota: 'plan', priced: true, selected: false },
  ],
  roles: [
    { role: 'front', model: 'v:small', by: 'chosen for this role', why: '', front: 'v:small' },
    { role: 'supervisor', model: 'v:small', by: 'follows the model you chose', why: '', front: 'v:small' },
    { role: 'worker', model: 'w', by: o.by, why: '', front: o.worker, ...(o.said === undefined ? {} : { said: o.said }) },
    { role: 'reviewer', model: 'w:big', by: 'fell back', why: '', front: 'v:big', said: 'w:big is not installed any more' },
  ],
});

export type FakeClient = { readonly client: Client; readonly emit: (e: Stamped) => void; readonly calls: string[]; /** Every call **with what it carried**: a check on what a key sends, not only that it sent something. */ readonly asked: { readonly method: string; readonly params: unknown; readonly cid?: string }[];
  /** The socket killed under the client (T36): every closer told, and every call after it answered `disconnected`. */
  readonly die: () => void };

/** A socket that answers what the screens ask for, records every call, can deliver a live event, and can die. */
/** `refuse` is the daemon saying no: the reason for a call it will not run, null for one it will. A client that
 *  never hears a refusal cannot be driven through what it does with one — the card it closed on sending an
 *  answer has to come back (row 10). */
export const fakeClient = (answer: (method: string, params?: unknown) => unknown, refuse?: (method: string, params?: unknown) => string | null): FakeClient => {
  const listeners = new Set<(e: Stamped) => void>();
  const calls: string[] = [];
  const asked: { readonly method: string; readonly params: unknown; readonly cid?: string }[] = [];
  const closers = new Set<(reason: string) => void>();
  let dead = false;
  return {
    calls,
    asked,
    emit: (e) => {
      for (const l of listeners) l(e);
    },
    die: () => {
      dead = true;
      for (const c of closers) c(DISCONNECTED);
    },
    client: {
      call: (method, params, o) => {
        calls.push(method);
        asked.push({ method, params, ...(o?.cid === undefined ? {} : { cid: o.cid }) });
        const no = dead ? DISCONNECTED : (refuse?.(method, params) ?? null);
        if (no !== null) return Promise.resolve({ ok: false, error: no });
        // An answer may be a promise: the daemon still working on it, so a case can time what is drawn before it lands.
        const value = answer(method, params);
        return value instanceof Promise ? value.then((v: unknown) => ({ ok: true, value: v })) : Promise.resolve({ ok: true, value });
      },
      attach: () => undefined,
      onEvent: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      onClose: (l) => {
        closers.add(l);
        return () => closers.delete(l);
      },
      close: () => undefined,
    },
  };
};

/** The same fixture at the cockpit's full width: above the mobile threshold, so the frame is the sidebar, the
 *  strip and the panes rather than the two header rows. Two test files were each writing this (R7). */
const WIDE_COLUMNS = 120;
/** A worker put in the first pane: an empty tab gives the dock the whole work area (`cockpit-tree.ts dockFills`),
 *  so a frame about the panes, or about a dock of a pinned size, has one in front of it. */
export const withWorker = (f: FrameInput, id = '60'): FrameInput => ({ ...f, ui: { ...f.ui, cockpit: showIn(f.ui.cockpit, id) } });

export const wideFrame = (over: Parameters<typeof frameInput>[0] = {}): FrameInput => {
  const f = frameInput(over);
  return { ...f, size: { ...f.size, columns: WIDE_COLUMNS } };
};
