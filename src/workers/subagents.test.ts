// P15: a sub-agent is a unit of the fleet's ceiling while it runs. The check the item names is the ceiling test with
// fan-out: a worker's sub-agents fill the ceiling, a task behind them waits, the next sub-agent is refused rather
// than queued, and a unit given back goes to the task that was waiting — never to another sub-agent jumping it.
import { describe, expect, it } from 'vitest';
import { recording } from '../harness/fixture.js';
import { createSemaphore } from '../core/semaphore.js';
import { adapterOf, observe, reportEvent, untilEvent } from '../evals/kit.js';
import type { SpawnOptions, WorkerEvent } from './adapter.js';
import { fixtureRepo } from './fixture.js';
import { createSubagents, endingWith } from './subagents.js';

const REPO = '/repo/a';

const standOn = (o: { readonly ceiling: number; readonly fanOut: number; readonly here?: number }) => {
  const fleet = createSemaphore({ all: () => o.ceiling, here: () => o.here ?? o.ceiling });
  const { bus, seen } = recording();
  const subagents = createSubagents({ repo: REPO, bus, fleet, fanOut: () => o.fanOut, ref: (workerId) => ({ workerId, taskId: '1', mode: 'implement' }) });
  /** What the worker's row reads: its running count, off the last event that said it. */
  const running = (): number => seen.flatMap((e) => (e.type === 'worker.subagents' ? [e.running] : [])).at(-1) ?? 0;
  const ended = (id: string): void => {
    bus.emit({ type: 'worker.result', taskId: '1', workerId: 'w-1', id, tail: 'done', ok: true, lines: [] });
  };
  return { fleet, subagents, seen, running, ended };
};

/** A task holding its slot, and its worker's first sub-agent already running on a unit of its own. */
const oneRunning = async (o: Parameters<typeof standOn>[0]): Promise<ReturnType<typeof standOn> & { readonly forbid: ReturnType<ReturnType<typeof standOn>['subagents']['forbidFor']> }> => {
  const s = standOn(o);
  await s.fleet.take('1', REPO);
  const forbid = s.subagents.forbidFor('w-1', () => null);
  expect(forbid('Agent', {}, 'a1')).toBeNull();
  return { ...s, forbid };
};

describe('sub-agents in the fleet ceiling', () => {
  it('fills the ceiling, refuses the next one, and hands a unit given back to the task that was waiting', async () => {
    const s = await oneRunning({ ceiling: 3, fanOut: 3 });
    const { forbid } = s;
    expect(forbid('Task', {}, 'a2')).toBeNull();
    expect(s.running()).toBe(2);
    expect(s.fleet.state()).toMatchObject({ taken: 3, limit: 3 });
    let second = false;
    const queued = s.fleet.take('2', REPO).then(() => {
      second = true;
    });
    expect(forbid('Agent', {}, 'a3')).toBe('the fleet is at its ceiling — 3 of 3 running: do this part yourself rather than in a sub-agent');
    s.ended('a1');
    await queued;
    expect(second).toBe(true);
    expect(s.running()).toBe(1);
    // The unit went to the task: the ceiling is still full, so the worker's next sub-agent is refused again.
    expect(forbid('Agent', {}, 'a4')).toMatch(/^the fleet is at its ceiling — 3 of 3/u);
    expect(s.seen.some((e) => e.type === 'wip.changed' && e.taken === 3)).toBe(true);
  });

  it('names the ceiling that refused it: the repo\'s own cap is not the fleet\'s', async () => {
    const { forbid } = await oneRunning({ ceiling: 6, here: 2, fanOut: 3 });
    expect(forbid('Agent', {}, 'a2')).toBe('this repo is at its ceiling — 2 of 2 running here: do this part yourself rather than in a sub-agent');
  });

  it('lends by the cap its worker\'s task met where it was placed: a plan\'s window never holds a key\'s worker back (S213)', async () => {
    // A plan's window holds every start of unknown placement to one; a start billed to a key meets three.
    const fleet = createSemaphore({ all: (start) => (start?.billed === true ? 3 : 1), here: () => 3 });
    const subagents = createSubagents({ repo: REPO, bus: recording().bus, fleet, fanOut: () => 2, ref: (workerId) => ({ workerId, taskId: '1', mode: 'implement' }) });
    await fleet.take('1', REPO, 'build', () => ({ adapter: 'key', billed: true }));
    expect(subagents.forbidFor('w-1', () => null)('Agent', {}, 'a1')).toBeNull();
    expect(fleet.state().taken).toBe(2);
  });

  it('holds a worker to its fan-out budget below the ceiling', () => {
    const s = standOn({ ceiling: 10, fanOut: 2 });
    const forbid = s.subagents.forbidFor('w-1', () => null);
    expect([forbid('Agent', {}, 'a1'), forbid('Agent', {}, 'a2')]).toEqual([null, null]);
    expect(forbid('Agent', {}, 'a3')).toBe('fan-out budget: at most 2 subagents per worker');
    expect(s.fleet.state().taken).toBe(2);
  });

  /** One sub-agent sent to the background, running on a unit of its own. */
  const inBackground = () => {
    const s = standOn({ ceiling: 4, fanOut: 3 });
    const forbid = s.subagents.forbidFor('w-1', () => null);
    expect(forbid('Agent', { prompt: 'watch the build', run_in_background: true }, 'bg-1')).toBeNull();
    return { ...s, forbid };
  };

  it('keeps the unit of a sub-agent sent to the background past its launch result, and gives it back at its end (R20 pass 8)', () => {
    const s = inBackground();
    // The launch: its result comes at once, while the sub-agent runs on.
    s.ended('bg-1');
    expect(s.fleet.state().taken).toBe(1);
    s.subagents.ended('w-1', 'bg-1');
    expect([s.fleet.state().taken, s.running()]).toEqual([0, 0]);
    // The worker is not blocked from parking by a sub-agent that has finished.
    expect(s.subagents.running('w-1')).toBe(false);
  });

  it('gives a background unit back once, whichever of its end and its launch result is read first', () => {
    const s = inBackground();
    s.forbid('Agent', {}, 'fg-1');
    s.subagents.ended('w-1', 'bg-1');
    s.ended('bg-1');
    expect(s.fleet.state().taken).toBe(1);
    expect(s.subagents.running('w-1')).toBe(true);
  });

  it('gives a terminal\'s sub-agents back when the terminal closes, and nothing the worker still runs (R20 pass 8)', () => {
    const s = standOn({ ceiling: 4, fanOut: 3 });
    const ended: string[] = [];
    const worker = s.subagents.forbidFor('w-1', () => null);
    expect(worker('Agent', {}, 'fg-1')).toBeNull();
    // The terminal's hook carries no tool-use id, and nothing relays that terminal's results.
    const terminal = endingWith({
      forbid: worker,
      ended: (id) => {
        ended.push(id);
        s.subagents.ended('w-1', id);
      },
    });
    expect([terminal.forbid('Agent', {}), terminal.forbid('Bash', { command: 'ls' })]).toEqual([null, null]);
    expect(s.fleet.state().taken).toBe(2);
    terminal.end();
    expect(ended).toHaveLength(2);
    expect([s.fleet.state().taken, s.running()]).toEqual([1, 1]);
    terminal.end();
    expect(ended).toHaveLength(2);
  });

  it('gives back every unit a worker still holds when it goes, and passes every other tool to the rules', () => {
    const s = standOn({ ceiling: 4, fanOut: 3 });
    const forbid = s.subagents.forbidFor('w-1', (tool) => (tool === 'Bash' ? 'never run a shell' : null));
    forbid('Agent', {}, 'a1');
    forbid('Agent', {}, 'a2');
    expect(forbid('Bash', {})).toBe('never run a shell');
    s.subagents.gone('w-1');
    expect(s.fleet.state().taken).toBe(0);
    expect(s.running()).toBe(0);
  });
});

/** One task on a daemon whose worker makes one sub-agent call, `input` its input, and `between` what happens after
 *  the call's result and before its report — and every count of the WIP semaphore on the way. */
const onADaemon = async (input: Record<string, unknown>, between: (o: SpawnOptions, said: readonly number[]) => void = () => undefined): Promise<{ readonly counts: readonly number[]; readonly said: readonly number[] }> => {
  const counts: number[] = [];
  /** What the worker's row has said of its running sub-agents so far. */
  const said: number[] = [];
  const adapter = adapterOf((o) =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      const refused = o.forbid('Agent', input, 'tu-1');
      yield { type: 'tool', id: 'tu-1', name: 'Agent', input: {}, parent: null };
      await new Promise((resolve) => setTimeout(resolve, 50));
      yield { type: 'result', id: 'tu-1', tail: refused ?? 'the sub-agent answered', ok: refused === null, lines: [] };
      await new Promise((resolve) => setTimeout(resolve, 50));
      between(o, said);
      yield reportEvent('looked around');
    },
  );
  // Sub-agents are off by default (tasks 2026-09-17 row 9); this repo declares the limit that offers them, counted.
  const { b } = await observe(adapter, await fixtureRepo({ 'README.md': 'x\n', '.briefy.json': JSON.stringify({ checks: [], limits: { fanOut: 3 } }) }, 'declare sub-agents'));
  if (!b.runner) throw new Error('no runner');
  b.bus.subscribe((e) => {
    if (e.type === 'wip.changed') counts.push(e.taken);
    if (e.type === 'worker.subagents') said.push(e.running);
  });
  const running = b.runner.run('1', 'look around', 'investigate');
  await untilEvent(b, (e) => e.type === 'worker.subagents' && e.running === 0);
  await running;
  await b.stop();
  return { counts, said };
};

describe('sub-agents off (tasks 2026-09-17 row 9)', () => {
  it('refuses every sub-agent call on the hook while the fan-out limit is 0, before any unit is borrowed', () => {
    const s = standOn({ ceiling: 4, fanOut: 0 });
    const forbid = s.subagents.forbidFor('w-1', () => null);
    expect(forbid('Agent', {}, 'a1')).toBe('a worker starts no agents of its own: the fleet is Briefy’s, and a sub-agent runs outside its jail, its budget and its board');
    expect(forbid('Task', {}, 'a2')).toMatch(/^a worker starts no agents/u);
    expect(forbid('collaborationspawn_agent', { message: 'look around' }, 'a4')).toMatch(/^a worker starts no agents/u);
    expect(s.fleet.state().taken).toBe(0);
    expect(forbid('Read', {}, 'a3')).toBeNull();
  });

  // Decisions 5 and 26, 2026-11-16: one workflow "can spawn dozens of agents" (CLI 2.1.325's own description of it), and a
  // spawn the budget would allow but cannot meter is refused — so at every fan-out, not only at 0.
  it.each([0, 3])('refuses a workflow once at fan-out %i, with no unit taken and the rules never asked', (fanOut) => {
    const s = standOn({ ceiling: 4, fanOut });
    const asked: string[] = [];
    const forbid = s.subagents.forbidFor('w-1', (tool) => {
      asked.push(tool);
      return null;
    });
    expect(forbid('Workflow', { script: 'export const meta = { name: "fan" }' }, 'wf-1')).toBe('a worker runs no workflow: one workflow can start many agents, and Briefy cannot count them against this task’s budget');
    expect([asked, s.fleet.state().taken, s.running()]).toEqual([[], 0, 0]);
    // Refused before the count: the budget it would have spent is still there for a sub-agent the fan-out allows.
    expect(forbid('Agent', {}, 'a1')).toBe(fanOut === 0 ? 'a worker starts no agents of its own: the fleet is Briefy’s, and a sub-agent runs outside its jail, its budget and its board' : null);
  });

  // 2026-11-16: a Codex worker's own spawn reaches its hook as `collaborationspawn_agent` (CLI 0.166.0), and went by
  // uncounted while the one list named only the plan worker's tools.
  it('counts a Codex worker’s own sub-agent against the budget, and takes its unit back at its end', () => {
    const s = standOn({ ceiling: 4, fanOut: 1 });
    const forbid = s.subagents.forbidFor('w-1', () => null);
    expect(forbid('collaborationspawn_agent', { message: 'look around' }, 'c1')).toBeNull();
    expect(s.fleet.state().taken).toBe(1);
    expect(forbid('spawn_agent', { message: 'and again' }, 'c2')).toMatch(/^fan-out budget/u);
    s.subagents.ended('w-1', 'c1');
    expect(s.fleet.state().taken).toBe(0);
  });
});

describe('sub-agents on a daemon', () => {
  it('count toward the WIP semaphore every repo shares while they run, and leave it at their result', async () => {
    const { counts, said } = await onADaemon({ prompt: 'look around' });
    expect(said).toEqual([1, 0]);
    // The task's own slot, then its sub-agent's on top of it, then back.
    expect(counts).toContain(2);
  });

  it('leave it at their end when sent to the background, not at the launch result, while the task still runs (R20 pass 8)', async () => {
    let atLaunch: readonly number[] = [];
    let atEnd: readonly number[] = [];
    await onADaemon({ prompt: 'watch the build', run_in_background: true }, (o, said) => {
      atLaunch = [...said];
      o.ended?.('tu-1');
      atEnd = [...said];
    });
    // Still running once the launch result was read; given back by its end, before the task's report.
    expect([atLaunch, atEnd]).toEqual([[1], [1, 0]]);
  });
});
