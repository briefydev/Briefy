// Row 59 (the owner, 2026-10-04: "noone likes to wait"): a goal's specs are drafted while its plan card is read, and
// the task approved under a draft starts on it with nothing said again.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { briefOf } from '../core/goal.js';
import { SPEC_ROW } from '../core/words.js';
import { fixtureRepo } from '../workers/fixture.js';
import { bootHarness } from './fixture.js';
import { createCompiler } from './spec-expand.js';
import { parseSpec } from './spec.js';

const DRAFTED_MS = 1_500;

type World = { readonly dir: string; readonly h: ReturnType<typeof bootHarness>; readonly compile: ReturnType<typeof createCompiler>; readonly seen: Stamped[] };

const world = async (own: readonly string[] = []): Promise<World> => {
  const dir = await fixtureRepo({ 'src/a.ts': 'export {};\n' }, 'init');
  const h = bootHarness();
  const compile = createCompiler({ store: h.store, bus: h.bus, repo: dir, ownContext: (id) => own.includes(id) });
  const seen: Stamped[] = [];
  h.bus.subscribe((e) => seen.push(e));
  return { dir, h, compile, seen };
};

const plan = (w: World, goalId: string, lines: readonly string[]): void => {
  w.h.bus.emit({ type: 'goal.planned', goalId, line: 'a todo app', tasks: lines.map((line) => ({ line, mode: 'implement', dependsOn: [] })), estimate: null, note: '', file: '' });
};

/** Approved as `goals.ts` approves: each task filed under its brief, then the event. */
const approve = (w: World, goalId: string, lines: readonly string[]): readonly string[] => {
  const ids = lines.map((line) => {
    const filed = w.h.store.addTask(briefOf({ line, mode: 'implement' }), 'implement');
    if (!filed.ok) throw new Error(filed.error.message);
    w.h.store.updateTask(filed.value, { goalId });
    return filed.value;
  });
  w.h.bus.emit({ type: 'goal.approved', goalId, taskIds: [...ids] });
  return ids;
};

const compileOf = (w: World, taskId: string, line: string): ReturnType<World['compile']> => w.compile({ taskId, line, mode: 'implement', cwd: w.dir, base: '' });
const saidSpec = (w: World, taskId: string): boolean => w.seen.some((e) => e.type === 'task.alert' && e.taskId === taskId && e.detail === SPEC_ROW);

const LINES = ['add a todo list', 'add a delete button'];

/** Two tasks of g1, approved once their drafts are written. */
const drafted = async (w: World): Promise<readonly string[]> => {
  plan(w, 'g1', LINES);
  // A draft ends on the repo's own paths (`git ls-tree`): nothing on the bus says when, by design.
  await new Promise((resolve) => setTimeout(resolve, DRAFTED_MS));
  return approve(w, 'g1', LINES);
};

describe('specs drafted ahead (row 59)', () => {
  it.each(['resumed', 'awaiting', 'failed'] as const)('keeps drafts through %s until their tasks start — nothing said again', async (state) => {
    const w = await world(), [first] = await drafted(w);
    w.h.bus.emit({ type: 'goal.resumed', goalId: 'g1' });
    if (state !== 'resumed') w.h.bus.emit({ type: 'goal.dropped', goalId: 'g1', state, reason: 'can resume' });
    const out = await compileOf(w, first ?? '', briefOf({ line: LINES[0] ?? '', mode: 'implement' }));
    expect(parseSpec(out.brief)).not.toBeNull();
    expect(saidSpec(w, first ?? '')).toBe(false);
    expect(w.seen.some((e) => e.type === 'task.compiled' && e.taskId === first)).toBe(true);
  });

  // S200: a planned task carries the goal's findings, and it is filed under a brief with them in it.
  it('keys a draft by the brief a task carrying the goal’s words is filed under, so it starts on that draft', async () => {
    const w = await world();
    const task = { line: LINES[0] ?? '', mode: 'implement', carries: ['S41: src/a.ts:1 exports nothing'], rules: ['wait while load is over 12'] } as const;
    w.h.bus.emit({ type: 'goal.planned', goalId: 'g1', line: 'a todo app', tasks: [{ ...task, carries: [...task.carries], rules: [...task.rules], dependsOn: [] }], estimate: null, note: '', file: '' });
    await new Promise((resolve) => setTimeout(resolve, DRAFTED_MS));
    const brief = briefOf({ ...task, mode: 'implement' });
    const filed = w.h.store.addTask(brief, 'implement');
    if (!filed.ok) throw new Error(filed.error.message);
    w.h.store.updateTask(filed.value, { goalId: 'g1' });
    w.h.bus.emit({ type: 'goal.approved', goalId: 'g1', taskIds: [filed.value] });
    await compileOf(w, filed.value, brief);
    expect(saidSpec(w, filed.value)).toBe(false);
  });

  it('drafts for the goal its plan is of: one that is the user’s own gets their corrections alone', async () => {
    for (const own of [['g1'], []]) {
      const w = await world(own), others = 'a todo list keeps its rows across a reload';
      w.h.store.insertMemory({ text: others, kind: 'feedback', repo: w.dir, source: 'tool:t1' });
      const [first] = await drafted(w), out = await compileOf(w, first ?? '', briefOf({ line: LINES[0] ?? '', mode: 'implement' }));
      // Taken from the draft: the task itself is not the user's here, so one compiled now would say it.
      expect([saidSpec(w, first ?? ''), parseSpec(out.brief)?.omissions.some((a) => a.shall === others)]).toEqual([false, own.length === 0]);
    }
  });

  it('starts a dependent on its draft with its predecessors’ reports on the line it was started with', async () => {
    const w = await world();
    plan(w, 'g1', LINES);
    const [, second] = approve(w, 'g1', LINES);
    const line = `${briefOf({ line: LINES[1] ?? '', mode: 'implement' })}\n\nAlready done for this goal:\n- task #1: the list is in`;
    const out = await compileOf(w, second ?? '', line);
    expect(out.brief.startsWith(line)).toBe(true);
    expect(parseSpec(out.brief)).not.toBeNull();
  });

  it('says on the row that its spec is being written when there is no draft to take', async () => {
    const w = await world();
    w.h.store.ensureTask('9', 'add a search box', 'implement');
    await compileOf(w, '9', 'add a search box');
    expect(saidSpec(w, '9')).toBe(true);
  });

  const assumed = 'assumed the change is committed on the task branch';
  /** Task #9 compiled with no draft to take, its row saying what its filing assumed. */
  const compiledAssuming = async (): Promise<{ readonly w: World; readonly out: Awaited<ReturnType<World['compile']>> }> => {
    const w = await world();
    w.h.store.ensureTask('9', 'add a search box', 'implement');
    w.h.store.updateTask('9', { lastAction: assumed });
    return { w, out: await compileOf(w, '9', 'add a search box') };
  };

  it('keeps what the filing assumed on the row, after the step, where the step used to write over it', async () => {
    const { w } = await compiledAssuming();
    const first = w.seen.find((e) => e.type === 'task.alert' && e.taskId === '9');
    expect(first?.type === 'task.alert' ? first.detail : '').toBe(`${SPEC_ROW} · ${assumed}`);
  });

  // S205: the row said `writing its spec` for the whole compile. It says each part as it begins, what the filing assumed
  // kept after it, and the spec rides `task.compiled` so the open client's start card lists its acceptance lines.
  it('says each part of the spec as it begins, keeps the assumption after it, and sends the brief it wrote', async () => {
    const { w, out } = await compiledAssuming();
    const said = w.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '9' ? [e.detail] : []));
    expect(said).toEqual([`${SPEC_ROW} · ${assumed}`, `${SPEC_ROW} · sizing · ${assumed}`]);
    const sent = w.seen.find((e) => e.type === 'task.compiled' && e.taskId === '9');
    expect(sent?.type === 'task.compiled' ? sent.brief : '').toBe(out.brief);
  });
});
