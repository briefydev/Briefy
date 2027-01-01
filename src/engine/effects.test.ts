// UITodo WP-B5 (R20 review): every effect asks once per thing it depends on, and again only when that moved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffects } from './effects.js';
import { createSession, type ClientProps } from './session.js';
import { notify } from '../ui/notify.js';
import { fakeClient, workerStarted } from '../evals/frame-fixture.js';
import { asStamped } from '../core/events.js';
import { hunksParams, TASK_EVENT_LIMIT, type BoardRow } from '../core/rpc.js';
import { UI } from '../core/budgets.js';
import { BOARD_PANE, boardLocalTo, boardTabOf, focusPane, newTab, selectBoardTab, split, tabOf, type BoardTab } from '../ui/cockpit-tree.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { besidePane } from '../ui/screens/cockpit.js';
import { layout } from '../ui/screens/layout.js';
import { err, ok, type Result } from '../core/result.js';
import { landed } from './switch.js';
import { checksEffect } from './checks-fetch.js';
import { checksPane } from '../ui/screens/checks.js';
import { canvasOf } from '../ui/screens/canvas.js';
import { emptyWatched, reduceWatched } from '../ui/screens/live-worker.js';
import { emptyCockpit } from '../ui/cockpit-tree.js';
import { paintRow } from '../ui/paint/paint.js';
import { compose, renderGrid } from './grid.js';
import { verificationRead, redMergeSaid } from '../ui/verification.js';
import { boardRow, observedTaskFields } from '../evals/board-fixture.js';
import { restoreTree } from '../ui/tree.js';
import { until } from './loop-fixture.js';

const props = (client: ClientProps['client']): ClientProps => ({ client, candidate: 'fake:model', repo: '/demo', pending: [], fronts: null, board: [], profile: 'auto-edits', adapters: [], tail: [], caps: { depth: '16', mouse: false, links: false, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' } });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const tick = () => vi.advanceTimersByTimeAsync(0);

const setup = (answer: (method: string, params?: unknown) => unknown = () => null, refuse?: Parameters<typeof fakeClient>[1]) => {
  const fake = fakeClient(answer, refuse);
  let pending = 0;
  const call = fake.client.call;
  const client = { ...fake.client, call: (...args: Parameters<typeof call>) => {
    pending += 1;
    return call(...args).finally(() => { pending -= 1; });
  } };
  // Under the floor's own minimum (31.10): these are the room's effects, and the floor's rail asks for repos too.
  const s = createSession(props(client), { cols: 62, rows: 24 });
  const titles: string[] = [];
  const mice: boolean[] = [];
  let changes = 0;
  const bell = { ...notify(() => undefined), title: (t: string) => titles.push(t) };
  const said: string[] = [];
  const copied: string[] = [];
  let lists = 0;
  const fx = createEffects(s, { bell, changed: () => (changes += 1), setMouse: (on) => mice.push(on), copy: (text) => copied.push(text), say: (text) => said.push(text), fronts: () => { lists += 1; } });
  return { fake, s, fx, titles, mice, said, copied, pending: () => pending, changes: () => changes, lists: () => lists };
};

const count = (calls: readonly string[], method: string): number => calls.filter((c) => c === method).length;

const mergedTask = (s: ReturnType<typeof createSession>, taskId: string, files: readonly string[] = []): void => {
  s.event(asStamped({ type: 'task.created', taskId, brief: 'a retained change', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
  s.event(asStamped({ type: 'task.merged', taskId, branch: `feat/${taskId}`, files }, { seq: 2, repo: '/demo' }));
};

const showChange = ({ s, fx }: Pick<ReturnType<typeof setup>, 's' | 'fx'>, taskId: string): void => {
  if (s.state().ui.cockpit.front) s.patch({ cockpit: newTab(s.state().ui.cockpit) });
  s.patch({ selected: taskId });
  fx.run();
};

/** Land answers and settle the attachment's checkout before measuring held-tab work. */
const settle = async ({ s, fx, pending }: ReturnType<typeof setup>, ready: () => boolean): Promise<void> => {
  let previous = '';
  let settled = false;
  const waiting = until(() => {
    fx.run();
    const st = s.state();
    const key = `${String(st.attached_seq)}:${String(st.checkoutNews)}`;
    settled = key === previous && pending() === 0 && ready();
    previous = key;
    return settled;
  });
  await vi.runAllTimersAsync();
  await waiting;
  expect(settled, 'all replies landed, the checkout key settled and the required state is ready').toBe(true);
};

const switchHeld = ({ s, fx, fake }: ReturnType<typeof setup>, tabs: readonly BoardTab[]): void => {
  const before = fake.calls.length;
  for (const tab of tabs) {
    s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, tab) });
    fx.run();
  }
  expect(fake.calls.slice(before)).toEqual([]);
};
const paneWords = (pane: ReturnType<typeof besidePane>): string =>
  pane === null ? '' : pane.lines.slice(0, pane.lines.length).flat().map((cell) => cell.text).join('');

const retainedAnswer = (method: string): unknown => {
  if (method === 'task.hunks') return { hunks: [{ index: 0, file: 'src/App.jsx', added: 1, removed: 0, at: 1, lines: ['+retained change'] }] };
  if (method === 'repo.state') return { branch: 'main', dirty: [], moreDirty: 0, commits: [], ahead: 0 };
  return method === 'repos.list' || method === 'repo.files' || method === 'prs.list' ? [] : null;
};
const delayedPrs = () => {
  const prs = Promise.withResolvers<unknown>();
  return { ...setup((method) => method === 'prs.list' ? prs.promise : retainedAnswer(method)), prs };
};
const transcriptPage = (input: string) => [asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input }, { seq: 1 })];
const delayedTranscript = () => {
  const answers: ((value: unknown) => void)[] = [];
  const stand = setup((method) => method === 'transcript.tail' ? new Promise<unknown>((resolve) => { answers.push(resolve); }) : retainedAnswer(method));
  return { ...stand, answers, focus: (focus: 'transcript' | 'input') => {
    stand.s.patch({ focus });
    stand.fx.run();
    stand.fx.run();
  } };
};
const VERDICT = asStamped({ type: 'task.verified', taskId: '44', passed: false, checks: [
  { name: 'lint', ok: true, evidence: 'clean', rule: '' },
  { name: 'e2e', ok: false, evidence: '✗ opens the board', rule: '' },
] }, { seq: 7, at: 123 });

/** The fallback read, held while a live verdict or a project switch races its answer. */
const checksStand = () => {
  type State = ReturnType<Parameters<typeof checksEffect>[0]['state']>;
  let state: State = { attached_seq: 1, ui: { selected: '44', cockpit: emptyCockpit }, watched: emptyWatched };
  const calls: { readonly method: string; readonly params: unknown }[] = [];
  let answer: ((r: Result<unknown, string>) => void) | undefined;
  const run = checksEffect({
    client: { call: (method, params) => { calls.push({ method, params }); return new Promise((resolve) => { answer = resolve; }); } },
    state: () => state,
    setWatched: (watched) => { state = { ...state, watched }; },
    changed: () => undefined,
  });
  return { run, calls, state: () => state, move: (patch: Partial<State>) => { state = { ...state, ...patch }; }, answer: (r: Result<unknown, string>) => answer?.(r) };
};

describe('Checks evidence loading', () => {
  it('loads absent evidence once beside existing reads and performs no RPC or fetch during frames and selection changes', async () => {
    const { s, fx, fake } = setup((method) => method === 'task.events' ? [VERDICT] : null);
    s.patch({ selected: '44' });
    fx.run();
    await tick();
    expect(count(fake.calls, 'task.events')).toBe(1);
    expect(s.state().watched.verification?.['44']?.verdict?.checks[1]?.evidence).toBe('✗ opens the board');
    const before = fake.calls.length;
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('a frame fetched'));
    try {
      for (const selected of [0, 1, 0, 1]) for (const width of [65, 34]) {
        const canvas = canvasOf(width + 2, 24, 'none');
        const verification = s.state().watched.verification?.['44'];
        checksPane(canvas, { x: 1, y: 1, w: width, h: 22 }, { taskId: '44', ...(verification === undefined ? {} : { verification }), selected }, { depth: 'truecolor', theme: 'clay' });
        const plan = canvas.rowsOut().map((row) => ({ line: paintRow(row, { depth: 'truecolor', theme: 'clay' }), row, hit: null, bleed: true as const }));
        const frame = renderGrid(compose(plan, { cols: canvas.cols, rows: canvas.rows, ground: '' })).join('\n');
        expect(frame).toContain(selected === 0 ? 'clean' : '✗ opens the board');
      }
      expect(fake.calls.length - before, 'all daemon reads, including git and store calls').toBe(0);
      expect(fetch).toHaveBeenCalledTimes(0);
    } finally {
      fetch.mockRestore();
    }
  });

  it('uses attach/live evidence without another read and preserves a newer live verdict over an older answer', async () => {
    const s = checksStand();
    const loaded = verificationRead(undefined, '44', [VERDICT]);
    if (!loaded.ok) throw new Error(loaded.error);
    s.move({ watched: { ...emptyWatched, verification: { '44': loaded.value } } });
    s.run();
    expect(s.calls).toEqual([]);
    s.move({ watched: emptyWatched });
    s.run();
    expect(s.calls).toEqual([{ method: 'task.events', params: { taskId: '44', types: ['task.verified', 'merge.red', 'task.merged'] } }]);
    const newer = asStamped({ type: 'task.verified', taskId: '44', passed: true, checks: [{ name: 'e2e', ok: true, evidence: '24 passed', rule: '' }] }, { seq: 8, at: 124 });
    s.move({ watched: reduceWatched(s.state().watched, newer) });
    s.answer(ok([VERDICT, VERDICT]));
    await tick();
    expect(s.state().watched.verification?.['44']?.seqs).toEqual([8, 7]);
    expect(s.state().watched.verification?.['44']?.verdict?.checks[0]?.evidence).toBe('24 passed');
    s.run();
    expect(s.calls).toHaveLength(1);
  });

  it('recovers every run from filtered pages even when attach already carried the latest verdict', async () => {
    const s = checksStand();
    s.move({ watched: reduceWatched(emptyWatched, VERDICT) });
    const page = Array.from({ length: TASK_EVENT_LIMIT }, (_, i) => asStamped({
      type: 'task.verified', taskId: '44', passed: true, checks: [{ name: 'lint', ok: true, evidence: 'clean', rule: '' }],
    }, { seq: i + 2, at: 0 }));
    s.run();
    s.answer(ok(page));
    await tick();
    expect(s.calls).toEqual([
      { method: 'task.events', params: { taskId: '44', types: ['task.verified', 'merge.red', 'task.merged'] } },
      { method: 'task.events', params: { taskId: '44', types: ['task.verified', 'merge.red', 'task.merged'], before: 2 } },
    ]);
    s.answer(ok([asStamped({ type: 'task.verified', taskId: '44', passed: false, checks: [] }, { seq: 1, at: 0 })]));
    await tick();
    expect(s.state().watched.verification?.['44']?.seqs).toHaveLength(TASK_EVENT_LIMIT + 1);
    expect(s.state().watched.verification?.['44']?.verdict?.seq).toBe(TASK_EVENT_LIMIT + 1);
    s.run();
    expect(s.calls).toHaveLength(2);
  });

  it('learns from the history that a merge was red, and that a landing heard meanwhile is newer', async () => {
    const red = asStamped({ type: 'merge.red', taskId: '44', into: 'main', checks: ['e2e'] }, { seq: 9, at: 125 });
    const s = checksStand();
    s.run();
    s.answer(ok([VERDICT, red]));
    await tick();
    expect(redMergeSaid(s.state().watched.verification?.['44'])).toBe('✗ e2e red on the merge into main');
    expect(s.state().watched.verification?.['44']?.seqs).toEqual([7]);
    const landing = checksStand();
    landing.run();
    landing.move({ watched: reduceWatched(emptyWatched, asStamped({ type: 'task.merged', taskId: '44', branch: 'fix/x', files: [], auto: false }, { seq: 10, at: 126 })) });
    landing.answer(ok([VERDICT, red]));
    await tick();
    expect(redMergeSaid(landing.state().watched.verification?.['44'])).toBe('');
  });

  it.each([err('store unavailable'), ok({ checks: [] })].flatMap((answer) => ['none', 'attach', 'live'].map((source) => ({ answer, source }))))('keeps a failed or malformed background read beside $source evidence ($answer)', async ({ answer, source }) => {
    const s = checksStand();
    if (source === 'attach') s.move({ watched: reduceWatched(emptyWatched, VERDICT) });
    s.run();
    if (source === 'live') s.move({ watched: reduceWatched(emptyWatched, VERDICT) });
    s.answer(answer);
    await tick();
    const error = answer.ok ? 'invalid verification history' : 'store unavailable';
    const verification = s.state().watched.verification?.['44'];
    expect(verification?.error).toBe(error);
    for (const width of [65, 34]) {
      const canvas = canvasOf(width + 2, 24, 'none');
      checksPane(canvas, { x: 1, y: 1, w: width, h: 22 }, { taskId: '44', ...(verification === undefined ? {} : { verification }) }, { depth: 'truecolor', theme: 'clay' });
      const frame = canvas.rowsOut().map((row) => row.cells.map((cell) => cell.text).join('')).join('\n').replace(/\s+/gu, ' ');
      expect(frame).toContain(`checks unavailable · ${error}`);
      if (source !== 'none') {
        expect(frame).toContain('failed at e2e');
        expect(frame).toContain('✗ opens the board');
      }
    }
    s.run();
    expect(s.calls).toHaveLength(1);
  });

  it('drops an answer from a project left behind and retains an empty successful read', async () => {
    const s = checksStand();
    s.run();
    s.move({ attached_seq: 2 });
    s.answer(ok([VERDICT]));
    await tick();
    expect(s.state().watched.verification).toBeUndefined();
    s.run();
    s.answer(ok([]));
    await tick();
    expect(s.state().watched.verification?.['44']).toEqual({ verdict: null, seqs: [], loaded: true });
    s.run();
    expect(s.calls).toHaveLength(2);
  });

  it.each(['before', 'after'] as const)('retains checks whose read finishes %s a same-attachment refresh without fetching again', async (when) => {
    let answer: ((value: unknown) => void) | undefined;
    const fake = fakeClient((method) => method === 'task.events' ? new Promise((resolve) => { answer = resolve; }) : null);
    const s = createSession(props(fake.client), { cols: 100, rows: 30 });
    s.patch({ selected: '44' });
    const run = checksEffect({ client: fake.client, state: s.state, setWatched: (watched) => { s.set({ watched }); }, changed: () => undefined });
    run();
    const before = s.state();
    if (when === 'before') { answer?.([VERDICT]); await tick(); }
    const newer = asStamped({ ...VERDICT, checks: [{ name: 'e2e', ok: false, evidence: '✗ still fails', rule: '' }] }, { seq: 8, repo: '/demo' });
    landed(s, { ...attachment('/demo', [crewRow('44')]), tail: [newer] }, [], { asked: true });
    expect(s.state().attached_seq).toBe(before.attached_seq);
    expect(s.state().attached).not.toBe(before.attached);
    if (when === 'after') { answer?.([VERDICT]); await tick(); }
    const expectEvidence = (): void => {
      const held = s.state().watched.verification?.['44'];
      expect(held?.seqs.slice().sort()).toEqual([7, 8]);
      expect(held?.verdict).toEqual(newer);
      expect(held?.loaded).toBe(true);
    };
    expectEvidence();
    // A tail with no verdict and no timeline must retain the complete read too.
    landed(s, attachment('/demo', [crewRow('44')]), [], { asked: true });
    run();
    run();
    expectEvidence();
    expect(count(fake.calls, 'task.events')).toBe(1);
  });
});

describe('the effects', () => {
  it.each([2_000, 20_000])('does not scan unchanged tasks on board keys, row speech or acknowledgements with %i rows', (n) => {
    const { s, fx } = setup();
    const tree = restoreTree(Array.from({ length: n }, (_, i) => boardRow(i, 'running')));
    const reads: string[] = [];
    const tasks = observedTaskFields(tree, (id) => { if (id !== '1' && id !== '2') reads.push(id); });
    s.set({ tree: { ...tree, tasks } });
    fx.run();
    reads.length = 0;
    s.patch({ boardAt: '2' });
    fx.run();
    // Idle detection reads the first task; read-ahead checks the selected one. No other task is needed.
    expect(reads).toEqual([]);
    for (const event of [
      asStamped({ type: 'task.alert', taskId: '1', kind: 'room', detail: 'reading src/changed.ts' }, { seq: 1, at: 1, repo: s.props.repo }),
      // The persisted row updates metadata without replacing the finer words carried by the event.
      asStamped({ type: 'task.row', taskId: '1', row: { ...boardRow(0, 'running'), name: 'updated task' } }, { seq: 2, at: 2, repo: s.props.repo }),
    ]) {
      s.event(event);
      fx.run();
      expect(s.state().tree.tasks['1']?.lastAction).toBe('reading src/changed.ts');
      expect(reads).toEqual([]);
    }
    expect(s.state().tree.tasks['1']?.name).toBe('updated task');
  });

  it('reads the model list again each time the picker opens, never while it stays open (task row 58)', () => {
    // The read is what has the daemon ask the sign-ins again on an old catalog: a vendor's new model lands here.
    const { s, fx, lists } = setup();
    fx.run();
    expect(lists()).toBe(0);
    s.patch({ picking: true });
    fx.run();
    fx.run();
    expect(lists()).toBe(1);
    s.patch({ picking: false });
    fx.run();
    s.patch({ picking: true });
    fx.run();
    expect(lists()).toBe(2);
  });

  it('refreshes checkout for attachments, never task count or conversation growth', async () => {
    const { fake, s, fx } = setup(retainedAnswer);
    fx.run();
    await tick();
    fx.run();
    expect(count(fake.calls, 'repo.state')).toBe(1);
    s.dispatch({ type: 'local.note', text: 'hi' });
    fx.run();
    expect(count(fake.calls, 'repo.state')).toBe(1);
    s.event(asStamped({ type: 'task.created', taskId: '1', brief: 'new task', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    fx.run();
    expect(count(fake.calls, 'repo.state')).toBe(1);
    s.reattach(attachment('/other', [crewRow('1')]));
    fx.run();
    expect(count(fake.calls, 'repo.state')).toBe(2);
    await tick();
    expect(s.state().repo).toEqual(['main · clean']);
  });

  it.each(['shell', 'chat', 'error', 'task', 'goal'] as const)('refreshes checkout when a %s change lands without a keypress', async (change) => {
    let branch = 'main';
    const { fake, s, fx } = setup((method) => method === 'repo.state'
      ? { branch, dirty: branch === 'main' ? ['draft.ts'] : [], moreDirty: 0, commits: [branch === 'main' ? 'old commit' : 'new commit'], ahead: 0 }
      : retainedAnswer(method));
    s.reattach(attachment('/demo', [crewRow('1')]));
    fx.run();
    await tick();
    expect(s.state().repo).toEqual(['main', '  ~ draft.ts', '  old commit']);
    const before = s.state();
    if (change === 'shell' || change === 'chat' || change === 'error') {
      s.event(asStamped({ type: 'turn.started', turnId: 'checkout', kind: change === 'chat' ? 'chat' : 'command', input: change === 'chat' ? 'commit my changes' : '! git switch topic' }, { seq: 1, repo: '/demo' }));
      s.event(asStamped({ type: 'turn.delta', turnId: 'checkout', text: 'Changing checkout' }, { seq: 2, repo: '/demo' }));
      fx.run();
      expect({ reads: count(fake.calls, 'repo.state'), repo: s.state().repo }).toEqual({ reads: 1, repo: before.repo });
    }
    branch = 'topic';
    const event = asStamped(change === 'task' ? { type: 'task.merged', taskId: '1', branch: 'feat/1', files: ['draft.ts'] }
      : change === 'goal' ? { type: 'goal.merged', goalId: 'g154', branch: 'goal/g154' }
      : change === 'error' ? { type: 'turn.error', turnId: 'checkout', message: 'stopped after switching' }
      : { type: 'turn.done', turnId: 'checkout', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 }, { seq: 3, repo: '/demo' });
    s.event(event);
    fx.run();
    await tick();
    expect(count(fake.calls, 'repo.state')).toBe(2);
    expect(s.state().repo).toEqual(['topic · clean', '  new commit']);
    expect(s.state().attached_seq).toBe(before.attached_seq);
    expect(s.state().tree.order).toEqual(before.tree.order);
    s.dispatch({ type: 'local.note', text: 'ordinary conversation' });
    s.event({ ...event, repo: '/elsewhere' });
    s.event(event, { replayed: true });
    fx.run();
    s.patch({ focus: 'agents', selected: '1' });
    fx.run();
    expect(count(fake.calls, 'repo.state')).toBe(2);
  });

  it('fetches the file under the cursor once per file, every repo once per opening, a replay once per task', () => {
    const { fake, s, fx } = setup((m) => (m === 'repo.files' ? ['a.ts', 'b.ts'] : null));
    s.setExtra((x) => ({ ...x, files: ['a.ts', 'b.ts'] }));
    s.patch({ focus: 'files', files: { query: '', index: 0, top: 0, from: 'input' } });
    fx.run();
    fx.run();
    expect(count(fake.calls, 'repo.read')).toBe(1);
    s.patch({ files: { query: '', index: 1, top: 0, from: 'input' } });
    fx.run();
    expect(count(fake.calls, 'repo.read')).toBe(2);
    s.patch({ focus: 'repos', files: null });
    fx.run();
    fx.run();
    // The cockpit shows the repos all the time, so the list is fetched once for a given attach and crew —
    // moving between screens asks for nothing more.
    // The cockpit shows the repos all the time, so the list is fetched once for a given attach and crew —
    // moving between screens asks for nothing more.
    const asked = (): number => count(fake.calls, 'repos.list');
    expect(asked()).toBe(1);
    for (const focus of ['input', 'repos'] as const) {
      s.patch({ focus });
      fx.run();
    }
    expect(asked()).toBe(1);
    // A chat turn may switch the branch the footer and the rail show: its end asks for the list again.
    s.event(asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'commit this' }, { seq: 90, repo: '/demo' }));
    fx.run();
    s.event(asStamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, { seq: 91, repo: '/demo' }));
    fx.run();
    fx.run();
    expect([asked(), s.state().screen.busy]).toEqual([3, false]);
    s.patch({ focus: 'worker', replay: { taskId: '7', at: -1 } });
    fx.run();
    s.patch({ replay: { taskId: '7', at: 2 } });
    fx.run();
    expect(count(fake.calls, 'task.events')).toBe(1);
  });

  // A merged task's change is still on its branch, and the pane still stands: never asked about, it would say `no
  // changes yet · watching`. Asked once, since it cannot move.
  it("retains a merged task's change through every inner tab with no further fetch", async () => {
    const stand = delayedPrs();
    const { fake, s, fx, prs } = stand;
    s.set({ size: { cols: 120, rows: 40 } });
    s.event(asStamped({ type: 'task.created', taskId: '83', brief: 'todo app', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    s.event(asStamped({ type: 'task.merged', taskId: '83', branch: 'feat/todo', files: ['src/App.jsx'] }, { seq: 2, repo: '/demo' }));
    // The diff pane stands on a worker tab: on the Briefy tab the board is where it would be.
    showChange({ s, fx }, '83');
    fx.run();
    expect(s.state().tree.tasks['83']?.state).toBe('merged');
    expect(count(fake.calls, 'task.hunks')).toBe(1);
    await tick();
    expect(stand.pending(), 'the unrelated PR reply is still delayed').toBe(1);
    prs.resolve([]);
    await settle(stand, () => s.state().extra.diff?.hunks[0]?.lines[0] === '+retained change');
    expect(boardTabOf(s.state().ui.cockpit)).toBe('changes');
    const view = cockpitFrom(s.frame());
    const rect = layout(120, 40, view.geometry).diff;
    const first = besidePane(view, rect);
    expect(paneWords(first)).toContain('retained change');
    const derived = vi.spyOn(s, 'derived');
    switchHeld(stand, ['review', 'checks', 'board', 'changes']);
    expect(derived, 'inactive preview, replay, transcript and terminal sizing do no derived-state work').not.toHaveBeenCalled();
    const back = besidePane(cockpitFrom(s.frame()), rect);
    expect(back?.lines).toBe(first?.lines);
    expect(s.state().extra.boardReads?.[tabOf(s.state().ui.cockpit).id]?.hunks[0]?.lines).toEqual(['+retained change']);

    // Older merged work remains available on its worker tab; today's landing is also a project-board row.
    s.event(asStamped({ type: 'task.merged', taskId: '83', branch: 'feat/todo', files: ['src/App.jsx'] }, { seq: 3, at: s.frame().live.now, repo: '/demo' }));
    s.patch({ cockpit: focusPane({ ...s.state().ui.cockpit, front: true }, BOARD_PANE), boardAt: '83', diffPin: 'on' });
    expect(boardTabOf(s.state().ui.cockpit)).toBe('board');
    s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'changes') });
    fx.run();
    await settle(stand, () => s.state().extra.diff?.taskId === '83');
    switchHeld(stand, ['review', 'board', 'changes']);
    expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('83');
  });

  it('reads both tab previews and checks on row selection before a slow daemon answers', async () => {
    const stand = setup((method, params) => {
      const request = hunksParams.safeParse(params);
      const answer = method === 'task.hunks'
        ? request.success && request.data.file !== undefined
          ? { hunks: [{ index: 0, file: request.data.file, added: 1, removed: 0, at: 1, lines: [`+${request.data.file}`] }] }
          : { hunks: [], files: [{ file: 'change.ts', added: 1, removed: 0 }, { file: 'review.ts', added: 1, removed: 0 }], checkout: '', reviewer: 'reviewer', findings: [{ path: 'review.ts', line: 1, severity: 'must-fix', claim: 'Hold this finding' }] }
        : method === 'task.events' ? [] : retainedAnswer(method);
      return new Promise((resolve) => { setTimeout(() => { resolve(answer); }, 1_500); });
    });
    const { s, fx, fake } = stand;
    s.set({ size: { cols: 200, rows: 50 }, tree: restoreTree([boardRow(0, 'done')]) });
    s.patch({ boardAt: '1', cockpit: focusPane(s.state().ui.cockpit, BOARD_PANE) });
    fx.run();
    await vi.advanceTimersByTimeAsync(150);
    fx.run();
    expect(fake.asked.filter((a) => a.method === 'task.hunks').map((a) => a.params)).toEqual([{ taskId: '1' }]);
    expect(fake.asked.filter((a) => a.method === 'task.events').map((a) => a.params)).toContainEqual({ taskId: '1', types: ['task.verified', 'merge.red', 'task.merged'] });
    await vi.advanceTimersByTimeAsync(1_500);
    fx.run();
    await vi.advanceTimersByTimeAsync(1_500);
    await settle(stand, () => s.state().extra.diff?.loaded?.includes('review.ts') === true);
    expect(s.state().extra.diff?.loaded).toEqual(['change.ts', 'review.ts']);
    const calls = fake.calls.length;
    switchHeld(stand, ['changes', 'review', 'checks', 'board', 'review', 'changes']);
    await tick();
    expect(fake.calls.slice(calls)).toEqual([]);
    expect(s.state().extra.diff?.hunks.map((h) => h.file)).toEqual(['change.ts', 'review.ts']);
  });

  it('restores completed subjects and their open files immediately without fetching again', async () => {
    const stand = setup((method) => method === 'task.hunks' ? { hunks: [], files: [{ file: 'app.ts', added: 1, removed: 0 }] } : retainedAnswer(method));
    const { fake, s, fx } = stand;
    for (const taskId of ['83', '84']) mergedTask(s, taskId, ['app.ts']);
    showChange({ s, fx }, '83');
    await settle(stand, () => s.state().extra.diff?.taskId === '83' && s.state().extra.diff?.loaded?.includes('app.ts') === true);
    const first = s.state().extra.diff;
    expect(first).toMatchObject({ taskId: '83', files: [{ file: 'app.ts' }], loaded: ['app.ts'] });
    showChange({ s, fx }, '84');
    await settle(stand, () => s.state().extra.diff?.taskId === '84' && s.state().extra.diff?.loaded?.includes('app.ts') === true);
    showChange({ s, fx }, '83');
    expect(s.state().extra.diff).toBe(first);
    await settle(stand, () => s.state().extra.diff === first);
    expect(s.state().extra.diff).toBe(first);
    expect(count(fake.calls, 'task.hunks')).toBe(4);
  });

  it('keeps an open file’s hunks across a fresh revision until its own fetch replaces them', async () => {
    const hunk = (file: string, line: string) => ({ index: 0, file, added: 1, removed: 0, at: 1, lines: [`+${line}`] });
    const files = ['a.ts', 'b.ts'].map((file) => ({ file, added: 1, removed: 0 }));
    let revision = 1;
    let finish: ((value: unknown) => void) | undefined;
    const { fake, s, fx } = setup((method, params) => {
      if (method !== 'task.hunks') return null;
      if (hunksParams.parse(params).file === undefined) return { hunks: [hunk('a.ts', `a${String(revision)}`)], files };
      return revision === 1 ? { hunks: [hunk('b.ts', 'b1')] } : new Promise((resolve) => { finish = resolve; });
    });
    for (const event of workerStarted({ taskId: '8', workerId: 'w8', at: 1 })) s.event({ ...event, repo: '/demo' });
    showChange({ s, fx }, '8');
    await tick();
    expect(s.state().extra.diff?.loaded).toEqual(['a.ts']);
    s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { selected: 'b.ts' }) });
    fx.run();
    await tick();
    expect(s.state().extra.diff).toMatchObject({ hunks: [hunk('a.ts', 'a1'), hunk('b.ts', 'b1')], loaded: ['a.ts', 'b.ts'], seq: 1 });

    revision = 2;
    s.event(asStamped({ type: 'worker.tool', taskId: '8', workerId: 'w8', name: 'Edit', input: { file_path: 'a.ts' }, parent: null, id: 'c1' }, { seq: 3, at: UI.diffPollMs, repo: '/demo' }));
    fx.run();
    await tick();
    fx.run();
    expect(s.state().extra.diff).toMatchObject({ hunks: [hunk('a.ts', 'a2'), hunk('b.ts', 'b1')], loaded: ['a.ts'], seq: 2 });
    fx.run();
    expect(fake.asked.filter((ask) => ask.method === 'task.hunks').map((ask) => ask.params)).toEqual([
      { taskId: '8' }, { taskId: '8', file: 'b.ts' }, { taskId: '8' }, { taskId: '8', file: 'b.ts' },
    ]);
    finish?.({ hunks: [hunk('b.ts', 'b2')] });
    await tick();
    expect(s.state().extra.diff).toMatchObject({ hunks: [hunk('a.ts', 'a2'), hunk('b.ts', 'b2')], loaded: ['a.ts', 'b.ts'], seq: 2 });
  });

  it('reports a malformed board read as a persistent failure without a timed toast', async () => {
    const stand = delayedPrs();
    const { fake, s, fx, said, prs } = stand;
    fx.run();
    await tick();
    const before = s.state();
    expect(count(fake.calls, 'repo.state')).toBe(1);
    switchHeld(stand, ['review', 'checks', 'board']);
    prs.resolve(null);
    await tick();
    // A failed read changes the conversation, never the checkout or its invalidation key.
    expect(count(fake.calls, 'repo.state')).toBe(1);
    await settle(stand, () => s.state().screen.lines.length === before.screen.lines.length + 1);
    expect(s.state().attached_seq).toBe(before.attached_seq);
    expect(s.state().tree.order).toBe(before.tree.order);
    expect(s.state().screen.lines).toHaveLength(before.screen.lines.length + 1);
    expect(s.state().screen.lines).toContainEqual(expect.objectContaining({ kind: 'failed', text: 'prs.list: unexpected shape' }));
    expect(said).toEqual([]);
    expect(count(fake.calls, 'repo.state')).toBe(1);
    switchHeld(stand, ['changes', 'review', 'checks', 'board']);
  });

  it.each(['revision', 'cols', 'rows', 'theme', 'attachment'] as const)('invalidates a hidden completed subject after its %s changes', async (changed) => {
    const stand = setup((method) => method === 'task.hunks' ? { hunks: [], files: [{ file: 'invalidate.ts', added: 1, removed: 0 }] } : retainedAnswer(method));
    const { fake, s, fx } = stand;
    mergedTask(s, '83');
    const cockpit = newTab(s.state().ui.cockpit);
    s.patch({ cockpit, selected: '83' });
    fx.run();
    await settle(stand, () => s.state().extra.diff?.loaded?.includes('invalidate.ts') === true);
    expect(s.state().extra.diff).toMatchObject({ taskId: '83', loaded: ['invalidate.ts'] });
    s.patch({ cockpit: { ...cockpit, front: true } });
    if (changed === 'revision') s.event(asStamped({ type: 'task.done', taskId: '83', workerId: 'w', summary: 'done again', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null }, { seq: 3, repo: '/demo' }));
    else if (changed === 'attachment') s.set({ attached_seq: s.state().attached_seq + 1 });
    else if (changed === 'theme') s.set({ theme: 'paper' });
    else s.set({ size: { ...s.state().size, [changed]: 80 } });
    fx.run();
    const before = count(fake.calls, 'task.hunks');
    s.patch({ cockpit });
    fx.run();
    expect(count(fake.calls, 'task.hunks')).toBe(before + 1);
    await settle(stand, () => count(fake.calls, 'task.hunks') === before + 2 && s.state().extra.diff?.loaded?.includes('invalidate.ts') === true);
    expect(count(fake.calls, 'task.hunks')).toBe(before + 2);
    expect(s.state().extra.diff).toMatchObject({ taskId: '83', loaded: ['invalidate.ts'] });
  });

  it.each([false, true])('retains a hidden completion without overwriting the visible subject (board=%s)', async (board) => {
    const fake = fakeClient(() => null);
    const answers: ((value: Result<unknown, string>) => void)[] = [];
    const s = createSession(props({ ...fake.client, call: (method, params) => method === 'task.hunks' ? new Promise((resolve) => { answers.push(resolve); }) : fake.client.call(method, params) }), { cols: 62, rows: 24 });
    const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined, setMouse: () => undefined, copy: () => undefined, say: () => undefined });
    for (const taskId of ['83', '84']) mergedTask(s, taskId);
    showChange({ s, fx }, '83');
    const cockpit = s.state().ui.cockpit;
    if (board) {
      s.patch({ cockpit: { ...cockpit, front: true } });
      fx.run();
      expect(s.state().extra.diff).toBeNull();
    } else {
      showChange({ s, fx }, '84');
      answers[1]?.(ok({ hunks: [{ index: 0, file: 'b.ts', added: 1, removed: 0, at: 1, lines: ['+b'] }] }));
      await tick();
      expect(s.state().extra.diff).toMatchObject({ taskId: '84', hunks: [{ file: 'b.ts' }] });
    }
    const visible = s.state().extra.diff;
    answers[0]?.(ok({ hunks: [{ index: 0, file: 'a.ts', added: 1, removed: 0, at: 1, lines: ['+a'] }] }));
    await tick();
    expect(s.state().extra.diff).toBe(visible);
    s.patch({ cockpit });
    showChange({ s, fx }, '83');
    expect(s.state().extra.diff).toMatchObject({ taskId: '83', hunks: [{ file: 'a.ts' }] });
    expect(answers).toHaveLength(board ? 1 : 2);
    await tick();
    fx.run();
    expect(answers).toHaveLength(board ? 1 : 2);
  });

  // Play-test, 2026-09-30: a room committed, and its pane still said `no changes yet · watching` — a room writes no
  // worker events, so nothing in the key moved. Task row 112: the pane reads the room's checkout as it stands, so each
  // call of a working turn is asked again too — a file the agent wrote shows with the call that wrote it.
  it("asks for a room's change again at each line it says, a working turn's calls and each turn's end", () => {
    const { fake, s, fx } = setup();
    s.set({ size: { cols: 120, rows: 40 } });
    s.event(asStamped({ type: 'task.created', taskId: '8', brief: 'a room', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    s.event(asStamped({ type: 'task.started', taskId: '8', workerId: 'room-8', adapter: 'vendor-cli', cwd: '/demo', rulesHash: '', cardHash: '', reason: '', light: false, room: true }, { seq: 2, repo: '/demo' }));
    s.patch({ cockpit: newTab(s.state().ui.cockpit), selected: '8' });
    fx.run();
    const alert = (seq: number, detail: string): void => {
      s.event(asStamped({ type: 'task.alert', taskId: '8', kind: 'room', detail }, { seq, repo: '/demo' }));
      fx.run();
    };
    alert(3, 'working · Bash npm test');
    alert(4, 'working · Edit src/cart.test.js');
    expect(count(fake.calls, 'task.hunks')).toBe(3);
    alert(5, 'idle · your turn');
    alert(6, 'idle · your turn · checks ✓');
    expect(count(fake.calls, 'task.hunks')).toBe(5);
  });

  // Task row 112: two asks a moment apart came back in either order, and the older drew over the newer until something
  // else moved the key — the pane showed what the agent had since written over.
  it('never draws an older answer over a newer one', async () => {
    const fake = fakeClient(() => null);
    const answers: ((file: string) => void)[] = [];
    const call = (method: string, params?: unknown): Promise<Result<unknown, string>> => {
      if (method !== 'task.hunks') return fake.client.call(method, params);
      return new Promise((resolve) => {
        answers.push((file) => {
          resolve(ok({ hunks: [], files: [{ file, added: 1, removed: 0 }] }));
        });
      });
    };
    const s = createSession(props({ ...fake.client, call }), { cols: 120, rows: 40 });
    const fx = createEffects(s, { bell: notify(() => undefined), changed: () => undefined, setMouse: () => undefined, copy: () => undefined, say: () => undefined, fronts: () => undefined });
    s.event(asStamped({ type: 'task.created', taskId: '9', brief: 'a room', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    s.event(asStamped({ type: 'task.started', taskId: '9', workerId: 'room-9', adapter: 'vendor-cli', cwd: '/demo', rulesHash: '', cardHash: '', reason: '', light: false, room: true }, { seq: 2, repo: '/demo' }));
    s.patch({ cockpit: newTab(s.state().ui.cockpit), selected: '9' });
    fx.run();
    s.event(asStamped({ type: 'task.alert', taskId: '9', kind: 'room', detail: 'working · Write app.js' }, { seq: 3, repo: '/demo' }));
    fx.run();
    answers[1]?.('app.js');
    await tick();
    answers[0]?.('nothing yet');
    await tick();
    expect(s.state().extra.diff?.files?.map((f) => f.file)).toEqual(['app.js']);
  });

  it("reads a selected task's pane and canonical report back from the store, once", async () => {
    const stored = [asStamped({ type: 'worker.tool', taskId: '83', workerId: 'w', name: 'Read', input: { file_path: 'src/App.jsx' }, parent: null, id: 'c1' }, { seq: 5, repo: '/demo' })];
    let report = JSON.stringify({ kind: 'report', summary: 'App updated' });
    const { fake, s, fx } = setup((m) => m === 'task.timeline' ? stored : m === 'board.report' ? report : null);
    s.event(asStamped({ type: 'task.created', taskId: '83', brief: 'update the app', compiled: null }, { seq: 4, repo: '/demo' }));
    s.event(asStamped({ type: 'task.done', taskId: '83', workerId: 'w', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null }, { seq: 6, repo: '/demo' }));
    s.patch({ selected: '83' });
    fx.run();
    fx.run();
    expect(count(fake.calls, 'task.timeline')).toBe(1);
    expect(count(fake.calls, 'board.report')).toBe(1);
    await tick();
    expect(s.state().watched.calls['83']?.map((c) => c.subject)).toEqual(['src/App.jsx']);
    expect(s.state().tree.tasks['83']?.report).toBe(report);
    // The fresh metadata for a restored folder lands on the same attachment, with no report body.
    const task = s.state().tree.tasks['83'];
    if (task === undefined) throw new Error('the finished task disappeared');
    const seq = s.state().attached_seq;
    const row = { ...crewRow('83'), state: 'done', at: task.startedAt, updatedAt: task.endedAt ?? 0, workerId: task.workers.at(-1) ?? null, summary: task.summary };
    report = JSON.stringify({ kind: 'report', summary: 'App updated after metadata refresh' });
    landed(s, attachment('/demo', [row]), [], { asked: true });
    fx.run();
    fx.run();
    await tick();
    expect(s.state().attached_seq).toBe(seq);
    expect(count(fake.calls, 'task.timeline')).toBe(1);
    expect(count(fake.calls, 'board.report')).toBe(2);
    expect(s.state().tree.tasks['83']?.report).toBe(report);
    expect(s.state().watched.calls['83']?.map((c) => c.subject)).toEqual(['src/App.jsx']);
  });

  it('pages the transcript only for the current open and forgets closed or superseded answers', async () => {
    const { fake, s, answers, focus, changes } = delayedTranscript();
    focus('transcript');
    expect(count(fake.calls, 'transcript.tail')).toBe(1);
    expect(fake.asked.find((ask) => ask.method === 'transcript.tail')?.params).toEqual({ limit: 2000 });
    answers[0]?.([...transcriptPage('hello there'), { invalid: true }]);
    await tick();
    expect(s.state().paged?.some((l) => l.map((sp) => sp.text).join('').includes('hello there'))).toBe(true);
    focus('input');
    expect(s.state().paged).toBeNull();

    focus('transcript');
    focus('input');
    await tick();
    const closed = changes();
    answers[1]?.(transcriptPage('closed before this answer'));
    await tick();
    expect(s.state().paged).toBeNull();
    expect(changes()).toBe(closed);

    focus('transcript');
    focus('input');
    focus('transcript');
    expect(count(fake.calls, 'transcript.tail')).toBe(4);
    answers[3]?.(transcriptPage('the newest open'));
    await tick();
    expect(s.state().paged?.flat().map((span) => span.text).join('')).toContain('the newest open');
    const current = s.state().paged;
    const drawn = changes();
    answers[2]?.(transcriptPage('an older open'));
    await tick();
    expect(s.state().paged).toBe(current);
    expect(changes()).toBe(drawn);
    focus('input');
    expect(s.state().paged).toBeNull();
  });

  it('says older events are missing where the page is full, and not where it holds them all', async () => {
    const { s, answers, focus } = delayedTranscript();
    const words = (): string => s.state().paged?.flat().map((span) => span.text).join('') ?? '';
    // Two lines said, then events that draw none: the screen keeps fewer lines than a page holds events.
    const page = (n: number): unknown => Array.from({ length: n }, (_, i) => asStamped(i < 2 ? { type: 'turn.started', turnId: `t${String(i)}`, kind: 'chat', input: `line ${String(i)}` } : { type: 'wip.changed', taken: 0, waiting: 0, limit: 1 }, { seq: i + 1 }));
    focus('transcript');
    answers[0]?.(page(2000));
    await tick();
    expect(words()).toContain('earlier conversation not shown');
    expect(words()).toContain('line 1');
    expect(words()).not.toContain('line 0');
    focus('input');
    focus('transcript');
    answers[1]?.(page(1999));
    await tick();
    expect(words()).toContain('line 0');
    expect(words()).not.toContain('earlier conversation not shown');
  });

  it.each([
    { move: 'close and reopen before effects', folders: [] },
    { move: 'project switch', folders: ['/other'] },
    { move: 'reconnect', folders: ['/demo'] },
    { move: 'leave and return', folders: ['/other', '/demo'] },
  ])('rejects an old transcript after $move and displays the fresh answer', async ({ folders }) => {
    const { fake, s, fx, answers, focus, changes } = delayedTranscript();
    focus('transcript');
    for (const folder of folders) landed(s, attachment(folder, []), []);
    s.patch({ focus: 'input' });
    s.patch({ focus: 'transcript' });
    // The response can arrive before effects see the close/reopen or attachment change.
    await tick();
    const reopened = changes();
    answers[0]?.(transcriptPage('obsolete attachment'));
    await tick();
    expect({ page: s.state().paged, redraws: changes() }).toEqual({ page: null, redraws: reopened });
    fx.run();
    fx.run();
    expect(count(fake.calls, 'transcript.tail')).toBe(2);
    answers[1]?.(transcriptPage('fresh attachment'));
    await tick();
    expect(s.state().paged?.flat().map((span) => span.text).join('')).toContain('fresh attachment');
  });

  it.each([{ answer: [] }, { answer: null }, { answer: [{ invalid: true }] }])('keeps the live transcript fallback for an empty or unusable page ($answer)', async ({ answer }) => {
    const { s, answers, focus } = delayedTranscript();
    for (const event of transcriptPage('live conversation')) s.event(event);
    focus('transcript');
    answers[0]?.(answer);
    await tick();
    expect(s.state().paged).toBeNull();
    expect(s.frame().transcript?.lines.flat().map((span) => span.text).join('')).toContain('live conversation');
  });

  it('shows a current transcript failure and ignores a failure after closing', async () => {
    const { s, fx, fake } = setup(retainedAnswer, (method) => method === 'transcript.tail' ? 'history unavailable' : null);
    s.patch({ focus: 'transcript' });
    fx.run();
    s.patch({ focus: 'input' });
    await tick();
    expect(s.state().screen.lines.filter((line) => line.kind === 'failed')).toEqual([]);
    fx.run();
    s.patch({ focus: 'transcript' });
    fx.run();
    await tick();
    expect(count(fake.calls, 'transcript.tail')).toBe(2);
    expect(s.state().paged).toBeNull();
    expect(s.frame().transcript?.lines.flat().map((span) => span.text).join('')).toContain('History unavailable.');
  });

  it('sets the title when the count of open cards changes, and the mouse when the switch flips', () => {
    const { s, fx, titles, mice } = setup();
    fx.run();
    fx.run();
    expect(titles).toEqual(['briefy']);
    expect(mice).toEqual([false]);
    s.dispatch(asStamped({ type: 'question.asked', questionId: 'q1', text: 'ok?', options: [] }, { seq: 1, repo: '/t' }));
    fx.run();
    expect(titles).toEqual(['briefy', '1 awaiting you · briefy']);
    s.patch({ mouse: true });
    fx.run();
    fx.run();
    expect(mice).toEqual([false, true]);
  });

  it('keeps the dragged edges through the daemon once a drag settles — never mid-drag, never the reading that came back (T20)', () => {
    const { s, fx, fake } = setup();
    const sent = (): readonly unknown[] => fake.asked.filter((c) => c.method === 'cockpit.sizes').map((c) => c.params);
    fx.run();
    fx.run();
    expect(sent()).toEqual([]);
    // Mid-drag nothing is sent; the release sends the three sizes once.
    s.patch({ dragging: { edge: { kind: 'rail' }, offset: 0 }, cockpitAt: { ...s.state().ui.cockpitAt, width: 30 } });
    fx.run();
    expect(sent()).toEqual([]);
    s.patch({ dragging: null });
    fx.run();
    fx.run();
    expect(sent()).toEqual([{ sidebar: 30, dock: s.state().ui.cockpitAt.dock }]);
    // The diff joins once it has been dragged; the keys go through the same door as the pointer.
    s.patch({ cockpitAt: { ...s.state().ui.cockpitAt, diff: 40 } });
    fx.run();
    expect(sent().at(-1)).toEqual({ sidebar: 30, dock: s.state().ui.cockpitAt.dock, diff: 40 });
    // A split on the first tab rides along as its tree (T20): the layout comes back after a restart.
    // The first worker tab's splits: the client opens on the Briefy tab (2026-09-24), which holds no panes to split,
    // and with no worker tab (2026-10-04) — `^A c` opens one.
    s.patch({ cockpit: split(newTab(s.state().ui.cockpit), 'beside') });
    fx.run();
    expect(sent().at(-1)).toMatchObject({ sidebar: 30, tree: { dir: 'beside', at: 0.5, a: { pane: 'p1' }, b: { pane: 'p2' } } });
    // A switch brings the folder's own sizes with it: the first reading after it is what came back, not a write.
    const tree = { dir: 'under' as const, at: 0.3, a: { pane: 'p1' }, b: { pane: 'p2' } };
    s.reattach({ repo: '/other', candidate: 'fake:model', adapters: [], pending: [], fronts: null, board: [], profile: 'auto-edits', tail: [], sizes: { sidebar: 22, tree } });
    expect(s.state().ui.cockpitAt).toMatchObject({ width: 22, diff: 40 });
    expect(s.state().ui.cockpit.tabs[0]?.tree).toEqual(tree);
    fx.run();
    expect(sent()).toHaveLength(3);
  });

  it('asks for the repo\'s files once at the start and says so when they arrive', async () => {
    const { fake, s, fx, changes } = setup((m) => (m === 'repo.files' ? ['x.ts'] : null));
    fx.start();
    expect(count(fake.calls, 'repo.files')).toBe(1);
    await tick();
    expect(s.state().extra.files).toEqual(['x.ts']);
    expect(changes()).toBeGreaterThan(0);
  });

  /** What the loop does with a worker's own `worker.screen` (`live.ts`): its terminal's tick, counted. */
  const screenTick = async ({ s, fx }: Pick<ReturnType<typeof setup>, 's' | 'fx'>, workerId: string): Promise<void> => {
    s.setExtra((x) => ({ ...x, screenTicks: { ...x.screenTicks, [workerId]: (x.screenTicks[workerId] ?? 0) + 1 } }));
    fx.run();
    await tick();
  };

  /** A started task whose terminal answers with the copy `clip` holds now, and one tick of that terminal. */
  type Clip = { seq: number; text: string; dropped?: number } | null;
  const clipping = (taskId: string, o: { readonly room?: true } = {}) => {
    const room = o.room === true;
    let clip: Clip = null;
    const { s, fx, copied, said } = setup((m) => (m === 'task.screen' ? { rows: [], size: { cols: 1, rows: 1 }, cursor: { row: 0, col: 0, visible: false }, last: '', clip } : null));
    const workerId = `${room ? 'room' : 'w'}-${taskId}`;
    s.event(asStamped({ type: 'task.created', taskId, brief: 'fix the parser', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
    s.event(asStamped({ type: 'task.started', taskId, workerId, adapter: room ? 'vendor-cli' : 'raw-openai', cwd: '/demo', rulesHash: '', cardHash: '', reason: '', light: false, ...(room ? { room: true } : {}) }, { seq: 2, repo: '/demo' }));
    return { s, copied, said, clip: (next: Clip) => { clip = next; }, moved: () => screenTick({ s, fx }, workerId) };
  };

  // Task row 7: a program on the terminal you are typing into asks for a copy (OSC 52) and gets it — once, and
  // never the one it had made before you attached.
  const attachedCopy = async () => {
    const { s, copied, said, clip, moved } = clipping('7');
    clip({ seq: 3, text: 'from before' });
    s.patch({ attached: '7', focus: 'pty' });
    await moved();
    expect(s.state().extra.screens['7']?.clip).toEqual({ seq: 3, text: 'from before' });
    expect(copied).toEqual([]);
    clip({ seq: 4, text: 'npm test' });
    await moved();
    await moved();
    expect(copied).toEqual(['npm test']);
    return { s, copied, said, clip, moved };
  };
  it('copies what the attached terminal asked to copy, each copy once, never the one from before the attach', async () => {
    await attachedCopy();
  });

  it('says each copy a pane asked for in one line: the one passed on, and the one too long to pass on', async () => {
    const { copied, said, clip, moved } = await attachedCopy();
    const notes = (): readonly string[] => said.filter((line) => line.includes('asked to copy'));
    expect(notes()).toEqual(['#7 asked to copy 8 characters: sent to your terminal, which sets the clipboard where it allows a program to (OSC 52)']);
    clip({ seq: 5, text: '', dropped: 70_000 });
    await moved();
    expect(copied).toEqual(['npm test']);
    expect(notes()[1]).toBe('#7 asked to copy 70000 characters: not copied, a pane\'s copy is at most 65536');
  });

  it('copies nothing from a room on screen whose keys are not yours, and the first copy from the one you type in', async () => {
    const { s, copied, said, clip, moved } = clipping('8', { room: true });
    await moved();
    clip({ seq: 1, text: 'behind your back' });
    await moved();
    expect(s.state().extra.screens['8']?.clip).toEqual({ seq: 1, text: 'behind your back' });
    expect(copied).toEqual([]);
    expect(said).toContain('#8 asked to copy 16 characters: not copied, you are not typing in its pane');
    s.patch({ attached: '8', focus: 'pty' });
    clip({ seq: 2, text: 'npm test' });
    await moved();
    expect(copied).toEqual(['npm test']);
  });

  // Task row 15, ticks per room: another room's tick fetched this pane too, and could read its program's frame half
  // drawn (the reference's F13).
  it('refetches the attached pane on its own terminal’s ticks, never on another room’s', async () => {
    const { fake, s, fx } = setup();
    for (const [taskId, seq] of [['7', 1], ['8', 3]] as const) {
      s.event(asStamped({ type: 'task.created', taskId, brief: 'fix the parser', compiled: null, mode: 'implement' }, { seq, repo: '/demo' }));
      s.event(asStamped({ type: 'task.started', taskId, workerId: `w-${taskId}`, adapter: 'raw-openai', cwd: '/demo', rulesHash: '', cardHash: '', reason: '', light: false }, { seq: seq + 1, repo: '/demo' }));
    }
    s.patch({ attached: '7', focus: 'pty' });
    const fetched = (): number => count(fake.calls, 'task.frame') + count(fake.calls, 'task.screen');
    const ticked = async (workerId: string): Promise<number> => {
      await screenTick({ s, fx }, workerId);
      return fetched();
    };
    fx.run();
    await tick();
    const opened = fetched();
    expect(opened).toBeGreaterThan(0);
    expect(await ticked('w-8')).toBe(opened);
    expect(await ticked('w-7')).toBe(opened + 1);
  });
});

/** One running crew row: what the floor would open on if arriving in a repo counted as opening it. */
const crewRow = (id: string): BoardRow => ({ id, at: 1, updatedAt: 1, brief: `task ${id}`, mode: 'implement', state: 'running', workerId: `w-${id}`, adapter: 'codex', model: 'luna', contextTokens: 0, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: null, branch: null, report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' });

const attachment = (repo: string, board: readonly BoardRow[]): Parameters<ReturnType<typeof createSession>['reattach']>[0] =>
  ({ repo, candidate: 'fake:model', adapters: [], pending: [], fronts: null, board, profile: 'auto-edits', tail: [] });

/** A session that opened the floor on `/a`'s crew and has since been moved to `/t` — the click, in other words. */
const arrived = () => {
  const fake = fakeClient(() => null);
  // Wide enough for the floor: under its own minimum the rail is not drawn and there is nothing to select into.
  const s = createSession(props(fake.client), { cols: 160, rows: 44 });
  const fx = createEffects(s, { bell: { ...notify(() => undefined), title: () => undefined }, changed: () => undefined, setMouse: () => undefined, copy: () => undefined, say: () => undefined });
  // The first attach opens the floor on the crew's first row, as it always has (17.3).
  s.reattach(attachment('/a', [crewRow('33')]));
  fx.run();
  const opened = s.state().ui.selected;
  s.reattach(attachment('/t', [crewRow('41')]));
  fx.run();
  return { s, fx, opened };
};

describe('arriving in a repo', () => {
  it('lands on the front, and stays there while its crew keeps running', () => {
    const { s, fx, opened } = arrived();
    // The boot opens on the Briefy tab and stays there, a running crew or not.
    expect({ opened, front: s.state().ui.cockpit.front }).toEqual({ opened: null, front: true });
    // A repo click is a second attach. Its crew was already running when we got there, so none of it is news:
    // the selection the switch cleared must survive, or the click reads as no click at all and takes a second one to
    // land.
    expect(s.state().ui.selected).toBeNull();
    // And one pass later, too — `opened` must not be left false for the boot branch to catch on the next tick.
    fx.run();
    expect(s.state().ui.selected).toBeNull();
  });

  /** A worker that starts after you arrived in `/t`. */
  const starts = (s: ReturnType<typeof arrived>['s']): void => {
    s.event(asStamped({ type: 'task.created', taskId: '52', brief: 'fresh', compiled: null, mode: 'implement' }, { seq: 1, repo: '/t' }));
    s.event(asStamped({ type: 'task.started', taskId: '52', workerId: 'w-52', adapter: 'codex', cwd: '/t', rulesHash: '', cardHash: '', reason: '', light: false }, { seq: 2, repo: '/t' }));
  };

  it('keeps you on the Briefy tab when a worker starts — the board shows it', () => {
    const { s, fx } = arrived();
    starts(s);
    fx.run();
    expect({ selected: s.state().ui.selected, front: s.state().ui.cockpit.front }).toEqual({ selected: null, front: true });
  });

  /** Arrived, and on a worker tab looking at `selected`: `^A c`, since the client opens with none (2026-10-04). */
  const onWorkerTab = (selected: string | null): ReturnType<typeof arrived> => {
    const stand = arrived();
    stand.s.patch({ cockpit: newTab(stand.s.state().ui.cockpit), selected });
    stand.fx.run();
    return stand;
  };

  // A worker that starts takes a pane that shows nobody, and leaves one you are looking at: a finished task's pane does
  // not go to its review the moment the review starts.
  it.each([[null, '52'], ['7', '7']] as const)('gives a worker tab’s pane to a worker that starts only where it shows nobody (looking at %s)', (looking, shown) => {
    const { s, fx } = onWorkerTab(looking);
    starts(s);
    fx.run();
    expect(s.state().ui.selected).toBe(shown);
  });
});

it.each([['input', '#7 is not running — your next line goes to Briefy'], ['pty', '#7 finished — the keys are yours again']] as const)('says it when the worker you addressed has stopped, with the keys on %s (two wordings, once)', async (focus, words) => {
  const { s, fx, said } = setup();
  s.event(asStamped({ type: 'task.created', taskId: '7', brief: 'a change', compiled: null, mode: 'implement' }, { seq: 1, repo: '/demo' }));
  s.event(asStamped({ type: 'task.failed', taskId: '7', message: 'the checks stayed red' }, { seq: 2, repo: '/demo' }));
  s.patch({ attached: '7', focus });
  fx.run();
  fx.run();
  await tick();
  expect(s.state().ui.attached).toBeNull();
  expect(said).toEqual([words]);
});
