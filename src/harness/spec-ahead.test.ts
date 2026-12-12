// Row 59 (the owner, 2026-10-04: "noone likes to wait"): a goal's specs are drafted while its plan card is read, all
// at once and never more than three side by side, and the task approved under a draft starts on it with nothing said
// and nothing asked again. A draft's questions wait for its task; the judge's size is asked beside the expansion.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { briefOf } from '../core/goal.js';
import { ok, type Result } from '../core/result.js';
import { SPEC_ROW } from '../core/words.js';
import { fixtureRepo, until } from '../workers/fixture.js';
import { arbiterOn } from './arbiter.js';
import { bootHarness } from './fixture.js';
import type { Once } from './answerer.js';
import { createCompiler } from './spec-expand.js';
import { parseSpec } from './spec.js';
import { DEFAULT_CONFIG, ownCallsKept } from '../core/config.js';

const WAIT_MS = 5_000;
const DRAFTED_MS = 1_500;
const COVERAGE_ASK = 'What would a diligent engineer still leave out';
const expansion = (questions: readonly { readonly ask: string; readonly assume: string }[] = []): string =>
  JSON.stringify({ files: [], follow: '', out_of_scope: [], accept: [{ when: 'a todo is added', shall: 'show it in the list' }], interfaces: [], questions });

/** A provider that answers from `answer`, holding every call until `release` where it starts held — the one way to
 *  see how many calls are in flight at once. */
type Held = { readonly once: Once; readonly asked: string[]; readonly release: () => void };
const held = (answer: (prompt: string) => string, o: { readonly holding: boolean }): Held => {
  const asked: string[] = [];
  const waiting: (() => void)[] = [];
  let open = !o.holding;
  const once: Once = (prompt): Promise<Result<string, string>> => {
    asked.push(prompt);
    const reply = ok(answer(prompt));
    return open
      ? Promise.resolve(reply)
      : new Promise((resolve) => {
          waiting.push(() => {
            resolve(reply);
          });
        });
  };
  return { once, asked, release: () => { open = true; for (const w of waiting.splice(0)) w(); } };
};

const expansions = (p: Held): number => p.asked.filter((q) => !q.includes(COVERAGE_ASK)).length;

type World = { readonly dir: string; readonly h: ReturnType<typeof bootHarness>; readonly p: Held; readonly compile: ReturnType<typeof createCompiler>; readonly seen: Stamped[]; readonly dial: { nobodyAsked: boolean } };

const world = async (o: { readonly holding?: boolean; readonly questions?: readonly { readonly ask: string; readonly assume: string }[]; readonly size?: Once } = {}): Promise<World> => {
  const dir = await fixtureRepo({ 'src/a.ts': 'export {};\n' }, 'init');
  const h = bootHarness();
  const p = held((prompt) => (prompt.includes(COVERAGE_ASK) ? '{"accept":[]}' : expansion(o.questions)), { holding: o.holding === true });
  const dial = { nobodyAsked: true };
  // Specs drafted ahead by the supervisor's own call are the old way, said off: own calls are on by default since the owner's decision 1 (2026-11-16).
  const compile = createCompiler({ config: () => ownCallsKept(DEFAULT_CONFIG, dir, 'off'), store: h.store, bus: h.bus, repo: dir, rungs: () => [{ name: 'cheapest', ask: p.once }], nobodyAsked: () => dial.nobodyAsked, asker: h.asker, ...(o.size === undefined ? {} : { judge: arbiterOn(o.size) }) });
  const seen: Stamped[] = [];
  h.bus.subscribe((e) => seen.push(e));
  return { dir, h, p, compile, seen, dial };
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

/** A one-task plan whose draft has a question, drafted under a dial that asks, with its calls made. */
const asking = async (): Promise<World> => {
  const w = await world({ questions: [{ ask: 'one list or many?', assume: 'one' }] });
  w.dial.nobodyAsked = false;
  plan(w, 'g1', [LINES[0] ?? '']);
  expect(await until(() => w.p.asked.length === 2, WAIT_MS)).toBe(true);
  return w;
};

describe('specs drafted ahead (row 59)', () => {
  it.each(['resumed', 'awaiting', 'failed'] as const)('keeps drafts through %s until their tasks start — nothing said or asked again', async (state) => {
    const w = await world();
    plan(w, 'g1', LINES);
    expect(await until(() => w.p.asked.length === 2 * LINES.length, WAIT_MS)).toBe(true);
    // A draft ends on the repo's own paths (`git ls-tree`) after its last call: nothing on the bus says when, by design.
    await new Promise((resolve) => setTimeout(resolve, DRAFTED_MS));
    const [first] = approve(w, 'g1', LINES);
    w.h.bus.emit({ type: 'goal.resumed', goalId: 'g1' });
    if (state !== 'resumed') w.h.bus.emit({ type: 'goal.dropped', goalId: 'g1', state, reason: 'can resume' });
    const calls = w.p.asked.length;
    const out = await compileOf(w, first ?? '', briefOf({ line: LINES[0] ?? '', mode: 'implement' }));
    expect(w.p.asked).toHaveLength(calls);
    expect(parseSpec(out.brief)?.acceptance.map((a) => a.shall)).toContain('show it in the list');
    expect(saidSpec(w, first ?? '')).toBe(false);
    expect(w.seen.some((e) => e.type === 'task.compiled' && e.taskId === first)).toBe(true);
  });

  // S200: a planned task carries the goal's findings, and it is filed under a brief with them in it.
  it('keys a draft by the brief a task carrying the goal’s words is filed under, so it starts on that draft', async () => {
    const w = await world();
    const task = { line: LINES[0] ?? '', mode: 'implement', carries: ['S41: src/a.ts:1 exports nothing'], rules: ['wait while load is over 12'] } as const;
    w.h.bus.emit({ type: 'goal.planned', goalId: 'g1', line: 'a todo app', tasks: [{ ...task, carries: [...task.carries], rules: [...task.rules], dependsOn: [] }], estimate: null, note: '', file: '' });
    expect(await until(() => w.p.asked.length === 2, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, DRAFTED_MS));
    const brief = briefOf({ ...task, mode: 'implement' });
    const filed = w.h.store.addTask(brief, 'implement');
    if (!filed.ok) throw new Error(filed.error.message);
    w.h.store.updateTask(filed.value, { goalId: 'g1' });
    w.h.bus.emit({ type: 'goal.approved', goalId: 'g1', taskIds: [filed.value] });
    const calls = w.p.asked.length;
    await compileOf(w, filed.value, brief);
    expect(w.p.asked).toHaveLength(calls);
    expect(saidSpec(w, filed.value)).toBe(false);
  });

  it('starts a dependent on its draft with its predecessors’ reports on the line it was started with', async () => {
    const w = await world();
    plan(w, 'g1', LINES);
    const [, second] = approve(w, 'g1', LINES);
    const line = `${briefOf({ line: LINES[1] ?? '', mode: 'implement' })}\n\nAlready done for this goal:\n- task #1: the list is in`;
    const out = await compileOf(w, second ?? '', line);
    expect(out.brief.startsWith(line)).toBe(true);
    expect(parseSpec(out.brief)).not.toBeNull();
    // Compiling the dependent joins only its draft; the other planned draft may still be preparing.
    expect(await until(() => expansions(w.p) === LINES.length, WAIT_MS)).toBe(true);
    expect(expansions(w.p)).toBe(LINES.length);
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
    expect(said).toEqual(['', 'sizing', 'writing', 'coverage'].map((p) => `${SPEC_ROW} · ${p === '' ? '' : `${p} · `}${assumed}`));
    const sent = w.seen.find((e) => e.type === 'task.compiled' && e.taskId === '9');
    expect(sent?.type === 'task.compiled' ? sent.brief : '').toBe(out.brief);
  });

  // The 2026-09-16 #2 bug, through the parts: `/kill` lands while the expansion is away, and `coverage` — said after
  // it came back — wrote over the failed row's line and raised an alert after `task.failed`.
  it('says no part of the spec on a row a kill closed while the expansion was away', async () => {
    const w = await world({ holding: true });
    w.h.store.ensureTask('9', 'add a search box', 'implement');
    const kill: { why?: string } = {};
    const out = w.compile({ taskId: '9', line: 'add a search box', mode: 'implement', cwd: w.dir, base: '', stopped: () => kill.why });
    expect(await until(() => w.p.asked.length === 1, WAIT_MS)).toBe(true);
    kill.why = 'killed by you';
    w.h.store.updateTask('9', { state: 'failed', lastAction: kill.why });
    const before = w.seen.length;
    w.p.release();
    await out;
    expect(w.seen.slice(before).filter((e) => e.type === 'task.alert' && e.taskId === '9')).toEqual([]);
    const rows = w.h.store.tasks();
    expect(rows.ok ? rows.value.find((t) => t.id === '9')?.lastAction : '').toBe('killed by you');
  });

  it('drafts three at once, in the plan’s order, and a plan stopped before the rest began never starts them', async () => {
    const w = await world({ holding: true });
    const five = ['one', 'two', 'three', 'four', 'five'].map((n) => `add step ${n}`);
    plan(w, 'g1', five);
    expect(await until(() => expansions(w.p) === 3, WAIT_MS)).toBe(true);
    w.h.bus.emit({ type: 'goal.dropped', goalId: 'g1', reason: 'stopped by you' });
    w.p.release();
    // The three in flight finish their own calls; the two still queued are gone with the plan.
    expect(await until(() => w.p.asked.length === 6, WAIT_MS)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(expansions(w.p)).toBe(3);
  });

  it('asks a draft’s questions only once it is a task’s, on that task’s card', async () => {
    const w = await asking();
    expect(w.seen.some((e) => e.type === 'question.asked')).toBe(false);
    const [id] = approve(w, 'g1', [LINES[0] ?? '']);
    expect(await until(() => w.seen.some((e) => e.type === 'question.asked' && e.taskId === id), WAIT_MS)).toBe(true);
    const asked = w.seen.find((e) => e.type === 'question.asked');
    expect(asked?.type === 'question.asked' ? asked.text : '').toContain(`Before task #${id ?? ''} starts`);
    if (asked?.type === 'question.asked') w.h.asker.answer(asked.questionId, '');
    const out = await compileOf(w, id ?? '', briefOf({ line: LINES[0] ?? '', mode: 'implement' }));
    expect(out.brief).toContain('one list or many? — assumed: one');
  });

  it('asks nobody for a plan approved to run unattended: what its draft would have asked is assumed', async () => {
    const w = await asking();
    w.dial.nobodyAsked = true;
    const [id] = approve(w, 'g1', [LINES[0] ?? '']);
    const out = await compileOf(w, id ?? '', briefOf({ line: LINES[0] ?? '', mode: 'implement' }));
    expect(w.seen.some((e) => e.type === 'question.asked')).toBe(false);
    expect(out.brief).toContain('one list or many? — assumed: one');
  });

  it('asks the judge’s size beside the expansion, never before it', async () => {
    const size = held(() => JSON.stringify({ size: 'large' }), { holding: true });
    const w = await world({ size: size.once });
    w.h.store.ensureTask('9', 'add a search box', 'implement');
    const out = compileOf(w, '9', 'add a search box');
    // The expansion is asked while the size is still out — it used to wait the judge's whole call.
    expect(await until(() => size.asked.length === 1 && expansions(w.p) === 1, WAIT_MS)).toBe(true);
    size.release();
    expect(parseSpec((await out).brief)?.size).toBe('large');
  });
});
