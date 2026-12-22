// `/tell` names a task by its id, and an id is the daemon's, not a project's: one tasks table serves every repo
// (`store-tasks.ts` nextTaskId). A tell typed in one project to a task running in another reaches it, and says
// where it went (task row 27's known gap: it answered "not running" while the task ran).
import { basename } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { err } from '../core/result.js';
import { attachTo, slowWorker } from '../evals/kit.js';
import { NO_AUTH } from '../evals/scripted.js';
import { tempRepo, until } from '../workers/fixture.js';
import { bootShared } from './boot.js';
import type { Booted } from './booted.js';
import { approvedGoalDone } from './accepted-goal-fixture.js';
import { withoutHostDoors } from './model-fixture.js';

beforeEach(withoutHostDoors);
afterEach(() => { vi.restoreAllMocks(); });

const LEG_MS = 3_000;
const WAIT_MS = 10_000;

/** Two projects attached to one daemon, one slow worker between them. */
const twoProjects = async (): Promise<{ readonly there: string; readonly a: Booted; readonly b: Booted; readonly close: () => Promise<void> }> => {
  const [here, there] = await Promise.all([tempRepo(), tempRepo()]);
  const shared = await bootShared({ cwd: here, db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null });
  if (!shared.ok) throw new Error(shared.error);
  const adapter = slowWorker(LEG_MS);
  return { there, a: await attachTo(shared.value, here, [adapter]), b: await attachTo(shared.value, there, [adapter]), close: shared.value.close };
};

describe('/tell across projects', () => {
  it('reaches a task running in another project, says which, and lets go of a project that left', async () => {
    const { there, a, b, close } = await twoProjects();
    if (!b.runner) throw new Error('no runner');
    const running = b.runner.run('1', 'do a thing', 'implement');
    expect(await until(() => b.tasks.tell('1', 'probe').ok, WAIT_MS)).toBe(true);
    const told = a.tasks.tell('1', 'also handle negative numbers');
    expect(told.ok && told.value.endsWith(`in ${basename(there)}`)).toBe(true);
    expect(a.tasks.tell('99', 'nobody')).toEqual({ ok: false, error: 'task #99 is not running' });
    await running;
    await b.stop();
    expect(a.tasks.tell('1', 'after its project left')).toEqual({ ok: false, error: 'task #1 is not running' });
    await a.stop();
    await close();
  }, 30_000);
});

// `/tell gN` (the conflict-settled-once goal): words told to a running goal are its owner's words, kept on its row for
// every later task of it — the gap was that only filing and the plan card ever wrote them.
describe('/tell a goal', () => {
  it('keeps your words on a running goal of this project, adds to them, and on no other goal', async () => {
    const { a, b, close } = await twoProjects();
    const mine = a.store.addGoal('rename the picker rows. Keep their ids.', 'rename the picker rows');
    const theirs = b.store.addGoal('rows in the other project', '');
    if (!mine.ok || !theirs.ok) throw new Error('no goal filed');
    a.store.updateGoal(mine.value, { state: 'running' });
    b.store.updateGoal(theirs.value, { state: 'running' });
    const foreign = b.store.goal(theirs.value);
    if (!foreign.ok || foreign.value === null) throw new Error('no foreign work');
    const seen: Stamped[] = [];
    a.bus.subscribe((e) => {
      seen.push(e);
    });
    const kept = 'rename the picker rows\nthe picker rows keep their ids';
    expect(a.tasks.tell(mine.value, '  the picker rows keep their ids \n')).toEqual({
      ok: true, value: 'kept on “rename the picker rows”: its later tasks read it as your word',
    });
    expect(a.store.goal(mine.value)).toMatchObject({ ok: true, value: { owner: kept } });
    expect(seen.filter((e) => e.type === 'goal.owner')).toEqual([expect.objectContaining({ goalId: mine.value, owner: kept })]);
    expect(a.tasks.tell(mine.value, 'and the tests say so')).toEqual({
      ok: true, value: 'kept on “rename the picker rows”: its later tasks read it as your word',
    });
    // Worded by the chat, the goal keeps the line you typed, and what it was passed on as.
    expect(a.tasks.tell(mine.value, 'Preserve row ids', { typed: 'tell g1 the ids stay' }).ok).toBe(true);
    const words = `${kept}\nand the tests say so\ntell g1 the ids stay (passed on as: Preserve row ids)`;
    expect(a.store.goal(mine.value)).toMatchObject({ ok: true, value: { owner: words } });
    // Briefy's own words are never the owner's; another project's goal and a missing one take nothing.
    const read = vi.spyOn(a.store, 'goal');
    expect(a.tasks.tell(mine.value, 'carried on', 'briefy')).toEqual({ ok: false, error: 'this work keeps only your own words' });
    // Automated comes before blank, and both come before even looking up missing work.
    expect(a.tasks.tell('g999', ' \n ', 'briefy')).toEqual({ ok: false, error: 'this work keeps only your own words' });
    for (const id of [mine.value, theirs.value, 'g999']) {
      expect(a.tasks.tell(id, ' \n\t ')).toEqual({ ok: false, error: 'say what to tell this work' });
    }
    expect(read).not.toHaveBeenCalled();
    // The scoped store hides foreign rows; a stand-in reaches the defensive project check.
    expect(a.tasks.tell(theirs.value, 'not this project')).toEqual({ ok: false, error: 'no planned work found' });
    read.mockReturnValueOnce({ ok: true, value: { ...foreign.value, state: 'done' } });
    expect(a.tasks.tell(theirs.value, 'not this project')).toEqual({
      ok: false, error: `“rows in the other project” is in ${basename(b.repo)} — tell it there`,
    });
    expect(a.tasks.tell('g999', 'nobody')).toEqual({ ok: false, error: 'no planned work found' });
    read.mockReturnValueOnce(err(new Error('read refused')));
    expect(a.tasks.tell(mine.value, 'not read')).toEqual({ ok: false, error: 'read refused' });
    const write = vi.spyOn(a.store, 'updateGoal').mockReturnValueOnce(err(new Error('write refused')));
    expect(a.tasks.tell(mine.value, 'not written')).toEqual({
      ok: false, error: 'not kept on “rename the picker rows”: write refused',
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(mine.value, { owner: `${words}\nnot written` });
    write.mockRestore();
    // A goal that ended takes no more words, and a task's id still goes to its task.
    const current = a.store.goal(mine.value);
    if (!current.ok || current.value === null) throw new Error('no own work');
    for (const state of ['done', 'failed', 'dropped', 'merged'] as const) {
      read.mockReturnValueOnce({ ok: true, value: { ...current.value, state } });
      expect(a.tasks.tell(mine.value, 'too late')).toEqual({
        ok: false, error: `“rename the picker rows” is ${state} — nothing to tell it`,
      });
    }
    read.mockReturnValueOnce({ ok: true, value: { ...foreign.value, state: 'done', repo: null } });
    expect(a.tasks.tell(theirs.value, 'no project')).toEqual({
      ok: false, error: '“rows in the other project” is no project\'s — tell it there',
    });
    read.mockRestore();
    expect(a.store.goal(mine.value)).toMatchObject({ ok: true, value: { owner: words } });
    expect(b.store.goal(theirs.value)).toMatchObject({ ok: true, value: { owner: '' } });
    expect(seen.filter((e) => e.type === 'goal.owner')).toEqual([
      expect.objectContaining({ goalId: mine.value, owner: kept }),
      expect.objectContaining({ goalId: mine.value, owner: `${kept}\nand the tests say so` }),
      expect.objectContaining({ goalId: mine.value, owner: words }),
    ]);
    const untitled = a.store.addGoal('');
    if (!untitled.ok) throw new Error('no untitled work filed');
    expect(a.tasks.tell(untitled.value, 'keep these words')).toEqual({
      ok: true, value: `kept on “${untitled.value}”: its later tasks read it as your word`,
    });
    expect(a.store.goal(untitled.value)).toMatchObject({ ok: true, value: { owner: 'keep these words' } });
    expect(seen.filter((e) => e.type === 'goal.owner').at(-1)).toMatchObject({ goalId: untitled.value, owner: 'keep these words' });
    expect(a.store.updateGoal(untitled.value, { state: 'running' }).ok).toBe(true);
    // Work filed with no parts of its own is approved through the real door before it can settle done.
    approvedGoalDone({ store: a.store, bus: createBus() }, untitled.value, '');
    expect(a.tasks.tell(untitled.value, 'too late')).toEqual({ ok: false, error: `“${untitled.value}” is done — nothing to tell it` });
    expect(seen.filter((e) => e.type === 'goal.owner')).toHaveLength(3);
    expect(a.tasks.tell('99', 'nobody')).toEqual({ ok: false, error: 'task #99 is not running' });
    await b.stop();
    await a.stop();
    await close();
  }, 30_000);
});
