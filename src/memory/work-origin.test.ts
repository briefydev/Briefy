// Where work came from is kept by the door that files it and read off the row, never off the words of its brief.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { openStore, type Store } from './store.js';
import { clausesBy, isFrom, lineSender, originLine } from './work-origin.js';

const opened = (path = ':memory:', reading?: true): Store => {
  const store = openStore(path, () => undefined, reading === undefined ? {} : { reading });
  if (!store.ok) throw store.error;
  return store.value;
};
const value = <T>(r: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};
// A fix's opening words, as anybody can type them.
const LAND_WORDS = 'Bring your branch into this work (task #1): `git merge main`';

describe('the origin a row is filed with', () => {
  it('is read back on the row and its listing, for a task and for a goal', () => {
    const store = opened();
    const task = value(store.addTaskFrom({ kind: 'land', ref: '7' }, 'keep both sides', 'implement'));
    const goal = value(store.addGoalFrom({ kind: 'delegated', ref: 't3' }, 'ship search'));
    expect([value(store.task(task))?.origin, value(store.tasks()).map((r) => r.origin), value(store.goal(goal))?.origin, value(store.goals()).map((g) => g.origin)])
      .toEqual([{ kind: 'land', ref: '7' }, [{ kind: 'land', ref: '7' }], { kind: 'delegated', ref: 't3' }, [{ kind: 'delegated', ref: 't3' }]]);
    store.close();
  });

  it('is never read off a brief: a row filed with none is from no door, whatever its words say', () => {
    const store = opened();
    const typed = value(store.addTaskFrom({ kind: 'typed', ref: 't1' }, LAND_WORDS, 'implement'));
    const bare = value(store.addTask(LAND_WORDS, 'implement'));
    const rows = [value(store.task(typed)), value(store.task(bare))].map((r) => r ?? {});
    expect(rows.map((r) => [isFrom(r, 'land'), isFrom(r, 'typed')])).toEqual([[false, true], [false, false]]);
    expect(value(store.task(bare))?.origin).toBeUndefined();
    store.close();
  });

  it('names the work a line’s turn filed, tasks then goals, and none for a door that is no line or a turn with no id', () => {
    const store = opened();
    const goal = value(store.addGoalFrom({ kind: 'delegated', ref: 't1' }, 'ship search'));
    const first = value(store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'add the index', 'implement'));
    const second = value(store.addTaskFrom({ kind: 'typed', ref: 't1' }, 'add the box', 'implement'));
    value(store.addTaskFrom({ kind: 'delegated', ref: 't2' }, 'another turn’s', 'implement'));
    value(store.addTaskFrom({ kind: 'land', ref: 't1' }, 'a fix for work that shares the id', 'implement'));
    value(store.addTaskFrom({ kind: 'typed', ref: '' }, 'no turn', 'implement'));
    expect([value(store.workFrom('t1')), value(store.workFrom('')), value(store.workFrom('t9'))]).toEqual([[first, second, goal], [], []]);
    store.close();
  });

  it('goes with the row it was kept for: a deleted task takes it, and an id filed again without one reads unknown', () => {
    const store = opened();
    value(store.ensureTask('5', 'the first', 'implement', { kind: 'browse', ref: 't1' }));
    expect(value(store.task('5'))?.origin).toEqual({ kind: 'browse', ref: 't1' });
    value(store.deleteTask('5'));
    value(store.ensureTask('5', 'the second', 'implement'));
    expect([value(store.task('5'))?.origin, value(store.workFrom('t1'))]).toEqual([undefined, []]);
    store.close();
  });
});

describe('a store an older Briefy wrote', () => {
  it('reads every row as unknown where the table was never made, and where the row under an origin is another row', async () => {
    const path = join(await tempDir(), 'memory.sqlite');
    const store = opened(path);
    const id = value(store.addTaskFrom({ kind: 'land', ref: '1' }, LAND_WORDS, 'implement'));
    store.close();
    // The same id over a row with another creation stamp, as a build that keeps no origins leaves one.
    const moved = openDb(path);
    moved.exec('UPDATE tasks SET at = at + 1');
    moved.close();
    const again = opened(path);
    expect(value(again.task(id))?.origin).toBeUndefined();
    again.close();
    const older = openDb(path);
    older.exec('DROP TABLE work_origins');
    older.close();
    const reading = opened(path, true);
    expect([value(reading.task(id))?.origin, value(reading.tasks()).map((r) => r.origin), value(reading.workFrom('1'))]).toEqual([undefined, [undefined], []]);
    reading.close();
  });
});

describe('the door, in words', () => {
  it('says whose words a brief’s done-when and limits are, and says unknown where no origin was kept', () => {
    expect([clausesBy({ kind: 'typed', ref: 't1' }), clausesBy({ kind: 'delegated', ref: 't1' }), clausesBy(undefined)]).toEqual(['yours', 'the chat’s, not yours', 'unknown']);
    expect(originLine({ kind: 'delegated', ref: 't4' })).toBe('filed by the chat, from the line it answered (t4) · its done-when and limits are the chat’s, not yours');
    expect(originLine(undefined)).toBe('filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown');
  });

  it('names a line’s door by what its client said of itself', () => {
    expect([lineSender({}), lineSender({ via: 'say' }), lineSender({ via: 'mcp' }), lineSender({ door: 'remote' }), lineSender({ door: 'remote', via: 'slack' }), lineSender({ door: 'remote', via: 'telegram' }), lineSender({ via: 'slack' })])
      .toEqual(['typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'typed']);
  });
});
