// The chat keeps moving while work runs (the ratified spec C1–C4; the owner 2026-09-14: "the chat is sitting
// quietly as if nothing happened"). Driven through the real loop: what is asserted is the dock as drawn — one
// quiet ticking line per running task, never the worker's own rows, and the same line as the digest at the end.
import { describe, expect, it } from 'vitest';
import { asStamped, type Stamped } from '../core/events.js';
import { emitted, everyFrame, mount, type Mounted, typeLine } from './drive-fixture.js';
import { compose } from './grid.js';
import { movedCell } from '../ui/paint/moving.js';
import { activitiesOf, type Phase } from '../ui/screens/live-fact.js';
import { emptyWatched, reduceWatched } from '../ui/screens/live-worker.js';
import { emptyTree, reduceTree } from '../ui/tree.js';
import { initial, reduce } from '../ui/state.js';

const REPO = '/r/triage';
const TASK = '58';
const WORKER = 'w-58';
const GOAL = 'g7';
/** The client's clock is the real one: an event stamped a year ago reads as a year of elapsed time. */
const at = Date.now();

const stamped = (e: Record<string, unknown>, seq: number): Stamped => asStamped(e, { seq, at: at + seq, repo: REPO });
const CHECKING = stamped({ type: 'goal.checking', goalId: GOAL, branch: 'goal/url-shortener', line: 'build a url shortener' }, 2);

/** A line filed as a task, the worker on it, and one call with its answer — as the bus carries them. */
const RUNNING: readonly Stamped[] = [
  stamped({ type: 'turn.started', turnId: 't1', kind: 'task', input: 'put the limiter on the retry path' }, 1),
  stamped({ type: 'task.created', taskId: TASK, brief: 'put the limiter on the retry path', compiled: { task: 'put the limiter on the retry path', constraints: [], doneWhen: ['tests pass'], mode: 'implement' } }, 2),
  stamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, 3),
  stamped({ type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false }, 4),
];
const CALLED: readonly Stamped[] = [
  stamped({ type: 'worker.tool', id: 'toolu_01', taskId: TASK, workerId: WORKER, name: 'Bash', input: { command: 'npm run check' }, parent: null }, 5),
  stamped({ type: 'worker.result', taskId: TASK, workerId: WORKER, id: 'toolu_01', tail: '874 tests / 160 files passed', ok: true }, 6),
];
const DONE: Stamped = stamped({ type: 'task.done', taskId: TASK, summary: 'the limiter wraps the retry', confidence: 0.9, workerId: WORKER, kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-58', firstDone: false, reviewOf: null }, 7);

const on = (size = { cols: 160, rows: 44 }): Mounted => mount({ size, repos: [{ repo: REPO, name: 'triage', attached: true, tasks: 1, counts: {}, branch: 'main' }] });

/** The dock's rows: everything under the last pane's bottom border — read on the Briefy tab, where the chat is
 *  whole: a worker tab folds the chat to its strip (2026-09-24). */
const dockOf = (m: Mounted): string => {
  m.term.feed('\u0001');
  m.term.feed('0');
  const rows = m.frame();
  const top = rows.findLastIndex((r) => r.includes('┌ triage'));
  const left = rows[top]?.indexOf('┌ triage') ?? 0;
  const right = rows[top]?.indexOf('┐', left) ?? 0;
  return rows.slice(top).map((r) => r.slice(left + 1, right)).join('\n');
};

describe('the chat while a task runs', () => {
  it('keeps one ticking line for the task: its verb, both counters, the spend — never the worker\'s rows', () => {
    const m = on();
    emitted(m, ...RUNNING, ...CALLED);
    const dock = dockOf(m);
    // Its own words once, as its title (`ui/work-title.ts`): never `#58` before them (the owner, 2026-10-29).
    expect(dock).toMatch(/⏺ put the limiter on the retry path/u);
    expect(dock).not.toMatch(/#58/u);
    // The live line breathes (the alive design, 2026-10-23): its star is at whichever step the clock has it.
    expect(dock).toMatch(/⎿ {2}[·✢✳✶✻] worker · bash npm run check · \d+m\d+s/u);
    // The steps ride the card's bottom edge now (the glass chat, 2026-10-14), never a rail on the live row as well.
    expect(dock).toMatch(/╰━+─+╯/u);
    // Nothing spent yet is nothing said, and never a dot with nothing after it (task row 107).
    expect(dock).not.toMatch(/· +·|\d+m\d+s · *$/mu);
    // The call's answer is the pane's, not the dock's (C4: worker detail stays in the pane).
    expect(dock).not.toContain('874 tests');
  });

  it('says `worker` until the worker has said what it is on', () => {
    const m = on();
    emitted(m, ...RUNNING);
    expect(dockOf(m)).toMatch(/⎿ {2}[·✢✳✶✻] worker · \d+m\d+s/u);
  });

  // The gates on screen (fix 5): the row names the stage, not the worker's last call through a verify that takes a
  // minute — `worker · bash …` → `verify · test · lint` → back to the worker when the gate refuses it.
  it('names the gate while it runs, and the worker again once it refuses', () => {
    const m = on();
    emitted(m, ...RUNNING, ...CALLED, stamped({ type: 'task.verifying', taskId: TASK, checks: ['test', 'lint'] }, 7));
    expect(dockOf(m)).toMatch(/⎿ {2}[·✢✳✶✻] verify · test · lint · \d+m\d+s/u);
    emitted(m, stamped({ type: 'task.verified', taskId: TASK, passed: false, checks: [{ name: 'test', ok: false, evidence: '1 failing', rule: '' }] }, 8));
    expect(dockOf(m)).toMatch(/⎿ {2}[·✢✳✶✻] worker · bash npm run check · \d+m\d+s/u);
  });

  it('lets the digest take the same line\'s place', () => {
    const m = on();
    emitted(m, ...RUNNING, ...CALLED, DONE);
    const dock = dockOf(m);
    expect(dock).toContain('the limiter wraps the retry');
    expect(dock).not.toContain('d diff');
    expect(dock).not.toContain('✳');
    expect(dock).toContain('put the limiter on the retry path');
  });

  it('says that briefy is thinking while a turn has not answered yet', () => {
    const m = on();
    emitted(m, stamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what does the limiter do' }, 1));
    // The live line of chat round 3 (7b9821d2): `✶ Thinking… (4s · 1.2k)`.
    expect(dockOf(m)).toMatch(/Thinking… \(\d+s/u);
  });

  // The resize design wraps the complete reason and count at the dock's width, under the spinner.
  it.each([{ cols: 80, rows: 24 }, { cols: 120, rows: 40 }, { cols: 160, rows: 44 }])('keeps the complete retry reason and count inside the dock at $cols×$rows', (size) => {
    const m = on(size);
    const reason = 'unexpected status 503 Service Unavailable: upstream connect error or disconnect/reset before headers, reset reason: overflow';
    emitted(m, stamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what does the limiter do' }, 1), stamped({ type: 'turn.retry', turnId: 't1', attempt: 3, of: 10, inMs: 60_000, reason }, 2));
    const lines = dockOf(m).split('\n');
    const working = lines.findIndex((line) => /Thinking… \(\d+s/u.test(line));
    expect(working).toBeGreaterThanOrEqual(0);
    expect(lines[working + 1]).toMatch(/⎿ {2}unexpected status 503/u);
    const after = lines.slice(working + 1);
    const retry = after.slice(0, after.findIndex((line) => line.includes('╭'))).map((line) => line.trim()).join(' ');
    expect(retry).toContain(reason);
    expect(retry).toMatch(/^⎿ {2}.* · retrying in \d+s · attempt 3\/10$/u);
  });

  it('echoes the line the moment it is sent, before the daemon has said anything', () => {
    const m = on();
    emitted(m, CHECKING);
    typeLine(m, 'why is the build slow');
    expect(dockOf(m)).toContain('❯ why is the build slow');
  });
});

// **The root guard** (the alive design, 2026-10-23; the owner: "Dont fix each senario fix root cause"). Every event the
// bus can carry is classed here by the work in progress it begins, if any — a new event fails the typecheck until it is
// — and every phase so begun has a scene, drawn through the real client: the phase must be on the one list the loop's
// clock reads (`live-fact.ts activitiesOf`), and the screen must carry a part that moves by the clock alone
// (`paint/moving.ts`) and does move within a second. Three private lists of "running" once left a planning goal off all of
// them and its screen stood still for 50 s; the worker pane's star alone left it still half a second at a time.
const BEGINS: Record<Stamped['type'], readonly Phase[]> = {
  'turn.started': ['turn'], 'turn.delta': [], 'turn.done': [], 'turn.error': [], 'turn.retry': [], 'turn.doing': [], 'turn.unmodeled': [], 'turn.thinking': [], 'turn.calling': [], 'turn.acted': [], 'task.acted': [], 'turn.picture': [], 'turn.steered': [], 'front.waiting': [],
  'tool.called': [], 'tool.result': [], 'tool.progress': [], 'chat.edited': [], 'chat.unedited': [], 'chat.ran': [], 'chat.unran': [], 'chat.repos': [], 'chat.judged': [], 'line.undone': [], 'chat.cleared': [], 'chat.followed': [], 'chat.restored': [], 'ledger.noted': [], 'ledger.marked': [],
  'task.created': ['queued'], 'repo.initialised': [], 'files.copied': [], 'repo.chosen': [], 'repo.left': [], 'repo.joined': [], 'repo.renewed': [], 'question.asked': [], 'question.answered': [], 'shadow.changed': [], 'shadow.compared': [],
  'front.selected': [], 'front.saved': [], 'front.restarted': [], 'front.suggested': [], 'models.discovered': [], 'browser.changed': [], 'update.changed': [], 'browser.recorded': [], 'browser.actionTime': [], 'login.kept': [], 'login.forgotten': [], 'login.lapsed': [],
  'store.degraded': [], 'memory.written': [], 'memory.duplicate': [], 'memory.expired': [], 'memory.disputed': [], 'memory.dropped': [], 'memory.forgotten': [], 'task.answered': [],
  'supervisor.decided': [], 'decision.made': [], 'decision.reversed': [], 'task.started': ['working', 'room'], 'task.compiled': [], 'task.verifying': ['checks'], 'wip.changed': [],
  'task.done': [], 'task.failed': [], 'task.worker-outcome': [], 'task.paused': [], 'task.resumed': ['queued'], 'task.dismissed': [], 'task.row': ['working'], 'task.renamed': [], 'task.landing': [], 'task.merged': [], 'task.saved': [], 'task.unkept': [],
  'task.verified': ['working'], 'task.tested': [], 'task.reverted': [], 'task.edited': [], 'feedback.proposed': [], 'feedback.withdrawn': [], 'memory.why': [], 'task.progress': [],
  'pr.reviewed': [], 'pr.replied': [], 'review.priced': ['review'], 'room.away': [], 'room.state': [], 'room.input': [], 'room.round': [], 'room.race': [], 'task.alert': ['merging'], 'task.change-unavailable': [], 'task.worktree': [],
  'worker.text': [], 'worker.delta': [], 'worker.thinking': [], 'worker.calling': [], 'worker.progress': [], 'worker.tool': [], 'worker.result': [], 'worker.usage': [], 'worker.modelTime': [], 'worker.rotated': [],
  'worker.meter': [], 'worker.retargeted': [], 'worker.parked': [], 'worker.resuming': [], 'worker.subagents': [], 'worker.ended': [], 'relay.changed': [], 'worker.screen': [], 'worker.image': [], 'worker.unmodeled': [],
  'permission.request': [], 'permission.decision': [], 'pool.state': [], 'task.told': [], 'task.heard': [], 'goal.owner': [], 'goal.planned': [], 'goal.planning': ['planning'], 'goal.approved': [], 'goal.resumed': [], 'goal.dropped': [],
  'goal.waiting': [], 'goal.input-warning': [], 'task.reviewed': [], 'task.review-accepted': [], 'task.review-decision': [], 'task.unreviewed': [], 'goal.landed': [], 'goal.merged': [], 'merge.conflicted': [], 'merge.red': [], 'goal.checking': ['checks'], 'goal.done': [],
  'request.diagnostic': [], 'task.correction': [], 'goal.parts-recorded': [],
  'worker.quota': [], 'theme.changed': [], 'settings.changed': [], 'profile.changed': [], 'tour.step': [], 'daemon.up': [],
};

/** A task this far: filed, started — on a room's CLI where `room` — and the next steps the scene adds. */
const begun = (o: { readonly room?: true } = {}): readonly Stamped[] => [
  RUNNING[0], RUNNING[1], RUNNING[2],
  stamped({ type: 'task.started', taskId: TASK, workerId: WORKER, adapter: o.room === true ? 'gemini' : 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, ...(o.room === true ? { room: true } : {}) }, 4),
].filter((e): e is Stamped => e !== undefined);
/** Every phase but the wait for a slot, which is still by design (the design's table: queued rows stand still). */
const SCENES: Readonly<Record<string, { readonly phase: Phase; readonly events: readonly Stamped[] }>> = {
  'a chat turn thinking': { phase: 'turn', events: [stamped({ type: 'turn.started', turnId: 'c1', kind: 'chat', input: 'what does the limiter do' }, 1)] },
  'a worker on a call': { phase: 'working', events: [...begun(), ...CALLED.slice(0, 1)] },
  'a room on its own CLI': { phase: 'room', events: begun({ room: true }) },
  'the gate running the checks': { phase: 'checks', events: [...begun(), stamped({ type: 'task.verifying', taskId: TASK, checks: ['test', 'lint'] }, 7)] },
  'the change under review': { phase: 'review', events: [...begun(), stamped({ type: 'review.priced', taskId: TASK, reviewTaskId: '59', ms: 0, costUsd: 0, tokens: 0 }, 7)] },
  'a merge in the merge queue': { phase: 'merging', events: [...begun(), DONE, stamped({ type: 'task.alert', taskId: TASK, kind: 'queued', detail: 'waits in the merge queue as queue/task-58: main moves to it once the whole suite passes with it' }, 8)] },
  'a goal its planner is on': { phase: 'planning', events: [stamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'build a url shortener' }, 1), stamped({ type: 'goal.planning', goalId: GOAL, line: 'build a url shortener', step: 'writing the plan' }, 2), stamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, 3)] },
  'a goal checking its own branch': { phase: 'checks', events: [CHECKING] },
};

/** What a scene puts in progress, read as the client reads it: the one list. */
const phasesOf = (events: readonly Stamped[]): readonly Phase[] => {
  const tree = events.reduce(reduceTree, emptyTree());
  const screen = events.reduce(reduce, initial('fake:model'));
  const watched = events.reduce(reduceWatched, emptyWatched);
  return activitiesOf({ busy: screen.busy, tree, goals: watched.goals }).map((a) => a.phase);
};

describe('every work in progress moves (the root guard)', () => {
  it('has a scene for every phase an event can begin', () => {
    const begun = new Set(Object.values(BEGINS).flat().filter((p) => p !== 'queued'));
    const shown = new Set(Object.values(SCENES).map((scene) => scene.phase));
    expect([...begun].filter((p) => !shown.has(p))).toEqual([]);
  });

  it.each(Object.entries(SCENES))('draws %s moving, and keeps the clock running for it', async (_, scene) => {
    expect(phasesOf(scene.events)).toContain(scene.phase);
    const m = on();
    const frames = everyFrame(m, []);
    emitted(m, ...scene.events);
    m.term.feed('\u0001');
    m.term.feed('0');
    const plan = m.app.plan();
    const grid = compose(plan, { cols: 160, rows: 44, ground: '' });
    const moving = grid.cells.filter((cell) => cell.live !== undefined);
    expect(moving.length).toBeGreaterThan(0);
    // …and they do move: within a second of the frame, some cell of them reads otherwise.
    const now = Date.now();
    const moved = [100, 300, 500, 700, 900].some((ms) => moving.some((cell) => movedCell(cell, now + ms) !== movedCell(cell, now)));
    expect(moved).toBe(true);
    // Every clock drawn for it runs between frames: a row that says `0m22s` of work under way and stands still for the
    // second is the lag the owner saw, wherever it is drawn — the chat, the board, the bar.
    const rows = Array.from({ length: grid.rows }, (_, y) => grid.cells.slice(y * grid.cols, (y + 1) * grid.cols));
    const still = rows.filter((cells) => /\b\d+m\d\ds\b/u.test(cells.map((cell) => cell.ch).join('')) && !cells.some((cell) => cell.live?.moving.kind === 'clock'));
    expect(still.map((cells) => cells.map((cell) => cell.ch).join('').replace(/\s+/gu, ' ').trim())).toEqual([]);
    // The terminal observer reads the loop's completed frame in a microtask after each write.
    await Promise.resolve();
    expect(frames.broken()).toEqual([]);
    expect(frames.writes()).toBeGreaterThan(0);
  });
});
