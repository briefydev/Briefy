// §4 — one dial, and every surface says the same word.
//
// Three words for one dial and none of them authoritative. The action bar drew a client's copy of the profile,
// fetched once at attach (`engine/attach.ts profile.get`) with no event behind it — so `/mode` from another
// client, the dial dialog, and a plan card answered "ask me at each step" all moved the daemon and left the bar
// reading the old word. And a card raised by the hook does not move the worker's own state, so the sidebar row
// said `working` while a card was up for it.
import { describe, expect, it } from 'vitest';
import { wideFrame } from '../../evals/frame-fixture.js';
import { cockpitFrom } from './cockpit-live.js';
import { waitingTasks } from '../derive.js';
import { reduceTree, restoreTree, type Tree } from '../tree.js';
import { PARKED_ROW } from '../../core/words.js';
import { boardRow } from '../../evals/board-fixture.js';
import type { FrameInput } from './frame.js';
import type { Question } from '../state.js';

/** One running worker on task 58, as the board the client boots with actually restores it. */
const TREE = restoreTree([{ ...boardRow(57, 'running'), id: '58', workerId: 'w1' }]);

const ASKING: Question = { questionId: 'q1', taskId: '58', text: 'run: rm -rf /tmp/x', options: ['allow', 'deny'], kind: 'permission' };

const withWorker = (asked: readonly Question[] = [], tree: Tree = TREE): FrameInput => {
  const f = wideFrame();
  // The repo this client is attached to, so the row above the crew is on screen and wears their loudest word.
  const repos = [{ repo: f.repoPath, name: 'p-map', attached: true, tasks: 1, counts: {}, branch: 'main', parent: '', git: 'repo' as const }];
  return { ...f, question: asked[0] ?? null, live: { ...f.live, tree, waiting: waitingTasks(asked) }, extra: { ...f.extra, repos } };
};

const wordOf = (f: FrameInput): string | undefined => cockpitFrom(f).sidebar.workers[0]?.state;

describe('the sidebar word follows the card, not only the worker’s own state', () => {
  it('says `working` while nothing is waiting on you', () => {
    expect(wordOf(withWorker())).toBe('working');
  });

  it('says `blocked` while a card is pending for that task, and `working` again once it is answered', () => {
    const asked = withWorker([ASKING]);
    expect(wordOf(asked)).toBe('blocked');
    // …and the repo above it wears the loudest of its crew, so the repo row is blocked too.
    expect(cockpitFrom(asked).sidebar.repos.find((r) => r.focused === true)?.state).toBe('blocked');
    // Answered — the question is gone from `waiting` — and the worker's own state is what it was all along.
    expect(wordOf(withWorker())).toBe('working');
  });

  it('marks only the task the card names', () => {
    expect(wordOf(withWorker([{ ...ASKING, questionId: 'q2', taskId: '99' }]))).toBe('working');
  });
});

describe('the action bar draws the dial the client is holding', () => {
  // The word travels `ui.profile` → `statusOf` → the bar, which is the path the client's own frame takes, so
  // the dial is moved on the frame rather than on the row: a bar reading a word its frame does not hold is the
  // defect this test was written for.
  it('says whatever `ui.profile` says, which is what `profile.changed` moves', () => {
    const bar = (profile: FrameInput['ui']['profile']): string => {
      const f = wideFrame();
      return (cockpitFrom(wideFrame({ ui: { ...f.ui, profile } })).dock?.strip.bar?.cells ?? []).map((cell) => cell.text).join('');
    };
    expect(bar('full-auto')).toContain('full-auto');
    expect(bar('manual')).toContain('manual');
    expect(bar('manual')).not.toContain('full-auto');
  });
});

// P15 — a worker that gave its process back while it waits on you is still the same row, on the same card, and every
// surface says so in the same words: the pane's note, the sidebar's second row. So is one on its way back with the
// answer, and one whose sub-agents are each holding a unit of the fleet's ceiling.
describe('a parked worker, and one with sub-agents, say so where the row is read', () => {
  const at = 1_788_080_273_000;
  const stamp = { taskId: '58', workerId: 'w1', seq: 1, at, repo: '' };
  const parked = (tree: Tree): Tree => reduceTree(tree, { type: 'worker.parked', ...stamp });
  const resuming = (tree: Tree): Tree => reduceTree(tree, { type: 'worker.resuming', ...stamp });
  const subagents = (tree: Tree, running: number): Tree => reduceTree(tree, { type: 'worker.subagents', running, ...stamp });
  const labelOf = (f: FrameInput): string | undefined => cockpitFrom(f).sidebar.workers[0]?.label;
  const noteOf = (f: FrameInput): string | null | undefined => {
    const panes = { ...f.ui.cockpit, tabs: f.ui.cockpit.tabs.map((t) => ({ ...t, panes: Object.fromEntries(Object.entries(t.panes).map(([id, p]) => [id, { ...p, subject: '58' }])) })) };
    return cockpitFrom({ ...f, ui: { ...f.ui, cockpit: panes } }).panes[0]?.note;
  };

  it('reads `waiting on you · parked` on the pane and `parked` on the row, from the event and from a restored board', () => {
    const live = withWorker([ASKING], parked(TREE));
    const restored = withWorker([ASKING], restoreTree([{ ...boardRow(57, 'running'), id: '58', workerId: 'w1', lastAction: PARKED_ROW }]));
    // Changed on purpose (the design, 2026-10-22, owner yes 15:4x): a row a card holds says the card's question, as
    // the sidebar's second line says a working row's live step.
    for (const f of [live, restored]) {
      expect(noteOf(f)).toBe(PARKED_ROW);
      expect(labelOf(f)).toBe(`${f.question?.text ?? ''} · parked`);
    }
    // Still the card's row: blocked on you, whether or not a process is behind it.
    expect(cockpitFrom(live).sidebar.workers[0]?.state).toBe('blocked');
  });

  it('reads `resuming` once the answer is in, and drops the word at the first thing the worker does', () => {
    const back = resuming(parked(TREE));
    expect(labelOf(withWorker([], back))).toBe('raw-openai · resuming');
    const working = reduceTree(back, { type: 'worker.tool', name: 'Bash', input: {}, parent: null, id: 't1', ...stamp });
    expect(labelOf(withWorker([], working))).toBe('raw-openai');
    // …and the word goes with the task too, however it ended (R20 review).
    const failed = reduceTree(back, { type: 'task.failed', taskId: '58', message: 'the resumed leg fell over', seq: 3, at, repo: '' });
    expect(labelOf(withWorker([], failed))).toBe('raw-openai');
  });

  it('reads `+2 sub-agents` while two run, and nothing once they have ended', () => {
    const two = subagents(TREE, 2);
    expect(labelOf(withWorker([], two))).toBe('raw-openai · +2 sub-agents');
    expect(labelOf(withWorker([], subagents(two, 1)))).toBe('raw-openai · +1 sub-agent');
    expect(labelOf(withWorker([], subagents(two, 0)))).toBe('raw-openai');
  });
});
