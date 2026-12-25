// Where work came from is kept by the door that files it and read off the row, never off the words of its brief.
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { TerminalEnvironment } from '../workers/terminal-env.js';
import { openDb } from './db.js';
import { openedAt as opened, valueOf as value } from './fixture.js';
import { ownWorkIn } from './store-goals.js';
import { forRepo } from './store-repo.js';
import { asPersonFor, byPhone, filedWhere, isFrom, lineSender, ownWork, type AsPerson, type ByPhone, type Origin } from './work-origin.js';
import { clausesBy, originLine } from './origin-text.js';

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

  it('keeps what its door knew beside it, read back whole, and none where the kept text is not facts', async () => {
    const path = join(await tempDir(), 'memory.sqlite');
    const store = opened(path);
    const facts = { tip: 'abc123', files: ['a, b.ts', 'c.ts'] };
    const id = value(store.addTaskFrom({ kind: 'land', ref: '7', facts }, 'keep both sides', 'implement'));
    expect([value(store.task(id))?.origin?.facts, value(store.tasks())[0]?.origin?.facts]).toEqual([facts, facts]);
    store.close();
    const damaged = openDb(path);
    damaged.exec(`UPDATE work_origins SET facts = '{"files":"a.ts"}'`);
    damaged.close();
    const again = opened(path);
    expect(value(again.task(id))?.origin).toEqual({ kind: 'land', ref: '7' });
    again.close();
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

const newStore = async (): Promise<{ readonly path: string; readonly store: ReturnType<typeof opened> }> => { const path = join(await tempDir(), 'memory.sqlite'); return { path, store: opened(path) }; };

/** A store on disk holding one fix filed for a conflict, closed. */
const keptFix = async (): Promise<{ readonly path: string; readonly id: string }> => {
  const { path, store } = await newStore();
  const id = value(store.addTaskFrom({ kind: 'land', ref: '1' }, LAND_WORDS, 'implement'));
  store.close();
  return { path, id };
};

describe('a store an older Briefy wrote', () => {
  it('reads every row as unknown where the table was never made, and where the row under an origin is another row', async () => {
    const { path, id } = await keptFix();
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

describe('a store whose origins were kept before their facts', () => {
  it('reads those rows with none, read-only too, and keeps facts for what is filed from then on', async () => {
    const { path, id } = await keptFix();
    const older = openDb(path);
    older.exec('ALTER TABLE work_origins DROP COLUMN facts');
    older.close();
    const reading = opened(path, true);
    expect(value(reading.task(id))?.origin).toEqual({ kind: 'land', ref: '1' });
    reading.close();
    const again = opened(path);
    const next = value(again.addTaskFrom({ kind: 'land', ref: '1', facts: { tip: 'abc' } }, 'keep both sides', 'implement'));
    expect([id, next].map((t) => value(again.task(t))?.origin)).toEqual([{ kind: 'land', ref: '1' }, { kind: 'land', ref: '1', facts: { tip: 'abc' } }]);
    again.close();
  });
});

describe('what a brief said before facts were kept', () => {
  it('is made facts once, as the store is opened, for the doors that wrote those lines alone', async () => {
    const { path, store } = await newStore();
    const goal = value(store.addGoalFrom({ kind: 'typed', ref: 't1' }, 'ship search'));
    const raced = 'add the box\nRace r1 · attempt 2 of 3 · codex', carrying = 'its rest\n\nCarries on task #4, stopped at its cap';
    const race = value(store.addTaskFrom({ kind: 'race', ref: 'r1' }, raced, 'implement'));
    const fix = value(store.addTaskFrom({ kind: 'merge-fix', ref: '1' }, 'keep both\nConflicting paths: a.ts, b/c.ts.', 'implement'));
    const typed = value(store.addTaskFrom({ kind: 'typed', ref: 't2' }, raced, 'implement'));
    const bare = value(store.addTask(carrying, 'implement'));
    value(store.updateTask(bare, { goalId: goal }));
    store.close();
    const older = openDb(path);
    older.exec('ALTER TABLE work_origins DROP COLUMN facts');
    older.close();
    const again = opened(path);
    expect([race, fix, typed, bare].map((t) => value(again.task(t))?.origin)).toEqual([
      { kind: 'race', ref: 'r1', facts: { attempts: 3, by: 'codex' } }, { kind: 'merge-fix', ref: '1', facts: { files: ['a.ts', 'b/c.ts'] } },
      { kind: 'typed', ref: 't2' }, { kind: 'goal', ref: goal, facts: { carries: '4' } },
    ]);
    // From then on a brief's words are words.
    const next = value(again.addTaskFrom({ kind: 'race', ref: 'r2' }, raced, 'implement'));
    again.close();
    const last = opened(path);
    expect(value(last.task(next))?.origin).toEqual({ kind: 'race', ref: 'r2' });
    last.close();
  });
});

// Beside the origin, and filed in the same write: the checks a task is to turn green.
describe('the declared checks a task was filed to turn green', () => {
  it('are read off its row, by a store opened again and by one only read, and are gone with the row', async () => {
    const { path, store } = await newStore();
    const id = value(store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'make it pass', 'implement', { mustPass: ['test', 'lint'] }));
    const plain = value(store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'add the box', 'implement'));
    value(store.updateTask(id, { state: 'running' }));
    store.close();
    const reading = opened(path, true);
    expect([value(reading.task(id))?.mustPass, value(reading.task(plain))?.mustPass]).toEqual([['test', 'lint'], undefined]);
    reading.close();
    const again = opened(path);
    value(again.deleteTask(id));
    value(again.ensureTask(id, 'another task', 'implement'));
    expect(value(again.task(id))?.mustPass).toBeUndefined();
    again.close();
  });
});

describe('the door, in words', () => {
  it('says whose words a brief’s done-when and limits are, and says unknown where no origin was kept', () => {
    expect([clausesBy({ kind: 'typed', ref: 't1' }), clausesBy({ kind: 'delegated', ref: 't1' }), clausesBy(undefined)]).toEqual(['yours', 'the chat’s, not yours', 'unknown']);
    expect(originLine({ kind: 'delegated', ref: 't4' })).toBe('filed by the chat, from the line it answered (t4) · its done-when and limits are the chat’s, not yours');
    expect(originLine(undefined)).toBe('filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown');
  });

  it('names a line’s door by what its client said of itself', () => {
    const lines = [{}, { via: 'say' }, { via: 'mcp' }, { door: 'remote' }, { door: 'remote', via: 'slack' }, { door: 'remote', via: 'telegram' }, { via: 'slack' }] as const;
    expect(lines.map((line) => lineSender(line, 'window'))).toEqual(['typed', 'say', 'mcp', 'phone', 'slack', 'telegram', 'typed']);
    // From no window, only a line that would have read as typed changes.
    expect(lines.map((line) => lineSender(line, 'program'))).toEqual(['program', 'say', 'mcp', 'phone', 'slack', 'telegram', 'program']);
  });
});

/** What a row says that a turn of the person's own filed. */
const THEIRS = { ranAsPerson: true } as const;

describe('whose work it is', () => {
  /** A row that was kept as another sender's reads so after, as the store's does. */
  const ownIn = (rows: Readonly<Record<string, Origin & { readonly goalId?: string }>>, keep: (id: string) => boolean = () => true) => {
    const kept = new Set<string>(), said: string[] = [], own = ownWork({ keep: (id) => { const done = keep(id); if (done) kept.add(id); return done; }, coming: () => true, refused: () => undefined, terminal: () => undefined, filedFor: () => [], ran: () => true, say: (id, words) => { said.push(`${id} ${words}`); }, row: (id) => { const row = rows[id]; return row === undefined ? undefined : { origin: kept.has(id) ? { ...row, facts: { ...row.facts, others: true } } : row, goalId: row.goalId ?? null }; }, tasks: (goalId) => Object.keys(rows).filter((id) => rows[id]?.goalId === goalId) });
    return { ...own, said };
  };
  const at = (rows: Parameters<typeof ownIn>[0]) => ownIn(rows).traced;

  it('leads back to a phone from its own line, from what its turn filed and from work on either, and from nothing else', () => {
    const own = ownIn({ 1: { kind: 'phone', ref: 'l1' }, 2: byPhone({ kind: 'delegated', ref: 'l2' }), 3: { kind: 'merge-fix', ref: '1' }, 4: { kind: 'delegated', ref: 'l3' }, 5: { kind: 'typed', ref: 'l4' } });
    expect(['1', '2', '3', '4', '5', '6'].filter(own.fromPhone)).toEqual(['1', '2', '3']);
  });

  it('takes a phone’s mark nowhere the user’s is asked for, nor the user’s where a phone’s is', () => {
    expectTypeOf<ByPhone>().not.toExtend<AsPerson>();
    expectTypeOf<AsPerson>().not.toExtend<ByPhone>();
  });

  it('is the person’s for a race they started, and nobody else’s race', () => {
    const traced = at({ 1: { kind: 'race', ref: 'r1', facts: THEIRS }, 2: { kind: 'race', ref: 'r2', facts: { attempts: 2 } }, 3: { kind: 'race', ref: 'r3' }, 4: { kind: 'merge-fix', ref: '1' } });
    expect(['1', '2', '3', '4'].filter(traced)).toEqual(['1', '4']);
  });

  it('is not from when another’s words were taken, is said once, and stays the person’s where they were refused', async () => {
    const kept = new Set<string>(), rows: Parameters<typeof ownIn>[0] = { g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'typed', ref: 't1', facts: THEIRS } };
    const own = ownWork({
      row: (id) => { const row = rows[id]; return row === undefined ? undefined : { origin: { ...row, facts: { ...row.facts, others: kept.has(id) } }, goalId: row.goalId ?? null }; },
      tasks: () => ['1'], keep: (id) => { kept.add(id); return true; }, coming: () => true, refused: () => undefined, terminal: () => undefined, filedFor: () => [], ran: () => true, say: (id, words) => { said.push(`${id} ${words}`); },
    }), said: string[] = [];
    expect(own.heard('phone')('1', () => err('it has ended'))).toEqual(err('it has ended'));
    expect([own.traced('1'), own.traced('2'), said]).toEqual([true, true, []]);
    const sending = own.heard('phone')('#1', () => Promise.resolve(ok('told')));
    // On their way they may have been read already.
    expect([own.traced('1'), said]).toEqual([false, []]);
    await sending;
    own.heard('slack')('1', () => ok('told'));
    own.heard('slack')('g1', () => ok('told'));
    expect([own.traced('1'), own.traced('g1'), own.traced('2'), own.why('g1')]).toEqual([false, false, true, '#1 took words from your phone']);
    expect(said).toEqual(['1 took words from your phone, so what comes of it and of g1 runs in the sandbox']);
  });

  it('has its running work moved, and the words recorded, before they are passed on, and the row told once', () => {
    const order: string[] = [], said: string[] = [], rows: Parameters<typeof ownIn>[0] = { g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'goal', ref: 'g1', goalId: 'g1' } };
    const own: ReturnType<typeof ownWork> = ownWork({
      row: (id) => { const row = rows[id]; return row === undefined ? undefined : { origin: row, goalId: row.goalId ?? null }; },
      tasks: () => ['1', '2'], keep: () => true, coming: () => true, refused: () => undefined, say: (id, words) => { said.push(`${id} ${words}`); }, terminal: () => undefined, filedFor: () => [], ran: () => true,
      moves: { input: (_on, why) => { order.push(`moved ${String(own.traced('1') || own.traced('2'))}`); said.push(...['1', '2'].map((id) => `${id} ${why(id, 'on')}`)); return ['1', '2']; }, left: (on) => { order.push(`left of ${on}`); } },
    });
    own.heard('phone')('1', () => { order.push('told'); return ok('told'); });
    expect(order).toEqual(['moved false', 'left of 1', 'told']);
    expect(said).toEqual(['1 words came from your phone, so it goes on in the sandbox, and so does the rest of g1', '2 words for #1 came from your phone, so this goes on in the sandbox too']);
  });

  it('is no longer the person’s once its worker moved for words it then refused, and stays theirs where none did', () => {
    const open = new Set(['1']), others = new Set<string>(), refused: string[] = [], left: string[] = [];
    const own: ReturnType<typeof ownWork> = ownWork({
      row: (id) => ({ origin: { kind: 'typed', ref: 't1', facts: { ...THEIRS, others: others.has(id) } }, goalId: null }),
      tasks: () => [], keep: (id) => { others.add(id); return true; }, coming: () => true, refused: (id) => { refused.push(id); }, say: () => undefined, terminal: () => undefined, filedFor: () => [], ran: () => true,
      moves: { input: () => [...open].filter((id) => !own.traced(id)), left: (on) => { left.push(on); } },
    });
    for (const id of ['2', '1']) expect(own.heard('phone')(id, () => err('its card has closed'))).toEqual(err('its card has closed'));
    expect([own.traced('1'), own.traced('2'), [...others], refused, left]).toEqual([false, true, ['1'], ['2'], ['1']]);
  });

  it('rests on its goal, that goal’s other work and what each was filed for, and on nothing else', () => {
    const own = ownIn({
      g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'merge-fix', ref: '4', goalId: 'g1' }, 3: { kind: 'merge-fix', ref: '1' },
      4: { kind: 'typed', ref: 't1', facts: THEIRS }, 5: { kind: 'typed', ref: 't1', facts: THEIRS },
    });
    const on = (id: string): readonly string[] => ['g1', '1', '2', '3', '4', '5'].filter((each) => own.restsOn(id, each));
    expect(['1', '3', '4', 'unknown'].map(on)).toEqual([['g1', '1', '2', '4'], ['g1', '1', '2', '3', '4'], ['4'], []]);
  });

  it('is nobody’s where that another spoke to it could not be kept', () => {
    const own = ownIn({ 1: { kind: 'typed', ref: 't1', facts: THEIRS } }, () => false);
    own.heard('program')('1', () => ok('told'));
    expect([own.traced('1'), own.said]).toEqual([false, ['1 took words from another program on this machine, so what comes of it runs in the sandbox']]);
  });

  it('says of an agent of theirs that the work filed for it is what changes', () => {
    const own = ownIn({ 1: { kind: 'room', ref: '', facts: THEIRS }, 2: { kind: 'land', ref: '1' } });
    expect(own.traced('2')).toBe(true);
    own.heard('phone')('1', () => ok('told'));
    expect([own.traced('2'), own.said]).toEqual([false, ['1 took words from your phone, so work filed for it runs in the sandbox']]);
  });

  it('is the person’s where every door leads back to a turn that ran as them', () => {
    const traced = at({
      1: { kind: 'typed', ref: 't1', facts: THEIRS }, g1: { kind: 'delegated', ref: 't1', facts: THEIRS }, 2: { kind: 'goal', ref: 'g1' }, 3: { kind: 'goal-gap', ref: 'g1' },
      4: { kind: 'queue-fix', ref: 'g1' }, 5: { kind: 'merge-fix', ref: '2' }, 6: { kind: 'pr-fix', ref: '5' }, 7: { kind: 'review', ref: '6' },
    });
    expect(['1', 'g1', '2', '3', '4', '5', '6', '7'].filter((id) => !traced(id))).toEqual([]);
  });

  it('is not where it began with an issue, a pull request’s comment, a schedule or another’s turn, nor is what follows from it', () => {
    const traced = at({
      1: { kind: 'issue', ref: 'github:9' }, 2: { kind: 'merge-fix', ref: '1' }, 3: { kind: 'pr-review', ref: '8' }, 4: { kind: 'pr-fix', ref: '3' },
      5: { kind: 'schedule', ref: '' }, 6: { kind: 'typed', ref: 't2' }, 7: { kind: 'goal-gap', ref: 'gone' }, 8: { kind: 'merge-fix', ref: '9' }, 9: { kind: 'merge-fix', ref: '8' },
    });
    expect(['1', '2', '3', '4', '5', '6', '7', '8', '9', 'unknown', ''].filter(traced)).toEqual([]);
  });

  it('is not once another sender said something to it, nor is its goal, that goal’s other work or what was filed for it', () => {
    const goal = { g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 3: { kind: 'merge-fix', ref: '1' }, 4: { kind: 'typed', ref: 't1', facts: THEIRS } } as const;
    const ids = Object.keys(goal);
    expect(ids.filter((id) => !at(goal)(id))).toEqual([]);
    expect(ids.filter(at({ ...goal, 2: { ...goal[2], facts: { others: true } } }))).toEqual(['4']);
    expect(ids.filter(at({ ...goal, g1: { ...goal.g1, facts: { ...THEIRS, others: true } } }))).toEqual(['4']);
  });

  it('is not where another sender’s task joined its goal', () => {
    const traced = at({ g1: { kind: 'delegated', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'delegated', ref: 't2', goalId: 'g1' } });
    expect(['g1', '1', '2'].filter(traced)).toEqual([]);
  });

  it('is shared once another sender’s words or work are recorded for it or for work it rests on, and not where that is only not known', () => {
    const rows = { g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 3: { kind: 'merge-fix', ref: '1' }, 4: { kind: 'typed', ref: 't1', facts: THEIRS } } as const, ids = Object.keys(rows);
    const shared = (of: Parameters<typeof ownIn>[0]): readonly string[] => ids.filter(ownIn(of).shared);
    expect(shared(rows)).toEqual([]);
    expect(shared({ ...rows, 2: { ...rows[2], facts: { others: true } } })).toEqual(['1', '2', '3', 'g1']);
    expect(shared({ ...rows, 2: { kind: 'phone', ref: 't2', goalId: 'g1' } })).toEqual(['1', '2', '3', 'g1']);
    // Left by a daemon that ended with words on their way: they may have been taken.
    for (const coming of ['an earlier daemon', true] as const) expect(shared({ ...rows, 4: { ...rows[4], facts: { ...THEIRS, coming } } })).toEqual(['4']);
    expect(ownIn(rows).shared('unknown')).toBe(false);
  });

  it('is shared once words were taken that its row could not keep, with all that rests on it', () => {
    const own = ownIn({ g1: { kind: 'typed', ref: 't1', facts: THEIRS }, 1: { kind: 'goal', ref: 'g1', goalId: 'g1' }, 2: { kind: 'typed', ref: 't1', facts: THEIRS } }, () => false);
    own.heard('phone')('g1', () => ok('told'));
    expect(['g1', '1', '2'].map(own.shared)).toEqual([true, true, false]);
  });

  it('is shared once words were taken while its row could not be read, and not before', () => {
    const own = ownWork({ row: () => null, tasks: () => null, keep: () => true, coming: () => true, refused: () => undefined, say: () => undefined, terminal: () => undefined, filedFor: () => null, ran: () => true });
    expect(own.shared('1')).toBe(false);
    own.heard('phone')('1', () => ok('told'));
    expect(own.shared('1')).toBe(true);
  });

  it('reads a row marked before the mark named its daemon as left by an earlier one, with its other facts, and settles it with the next words', () => {
    const store = opened(), facts = { ...THEIRS, tip: 'abc', coming: true } as const, id = value(store.addTaskFrom({ kind: 'typed', ref: 't1', facts }, 'a', 'implement')), own = ownWorkIn(() => store, () => undefined);
    expect([value(store.task(id))?.origin?.facts, own.traced(id), own.shared(id)]).toEqual([facts, false, true]);
    own.heard('phone')(id, () => err('it has ended'));
    expect([value(store.task(id))?.origin?.facts, own.traced(id), own.shared(id)]).toEqual([{ ...THEIRS, tip: 'abc', others: true }, false, true]);
    store.close();
  });

  it('keeps which tasks a session was asked for with no sandbox for, beside its other facts, until that has ended', () => {
    const store = opened(), one = value(store.addTaskFrom({ kind: 'typed', ref: 't1' }, 'a', 'implement')), two = value(store.addTaskFrom({ kind: 'typed', ref: 't1', facts: THEIRS }, 'b', 'implement'));
    const none = value(store.addTask('c', 'implement'));
    const asked = (): readonly string[] => [...value(store.sessionsOpened())].toSorted();
    expect([asked(), store.sessionOpens(one).ok, store.sessionOpens(two).ok, store.sessionOpens(none).ok]).toEqual([[], true, true, false]);
    expect(asked()).toEqual([one, two].toSorted());
    expect([store.sessionEnded(one).ok, asked(), [one, two].map((id) => value(store.task(id))?.origin?.facts)]).toEqual([true, [two], [undefined, { ...THEIRS, opened: true }]]);
    store.close();
  });

  it('says no longer that all its work ran with no sandbox once a session is asked for, until how that runs is known, and a sandboxed start stands', () => {
    const store = opened(), [open, boxed] = ['a', 'b'].map((line) => value(store.addTaskFrom({ kind: 'typed', ref: 't1', facts: THEIRS }, line, 'implement'))), ran = (id = ''): unknown => value(store.task(id))?.origin?.facts?.open;
    value(store.taskRan(open ?? '', 'open'));
    value(store.taskRan(boxed ?? '', 'sandboxed'));
    for (const id of [open, boxed]) value(store.sessionOpens(id ?? ''));
    expect([ran(open), ran(boxed)]).toEqual([undefined, false]);
    for (const id of [open, boxed]) value(store.taskRan(id ?? '', 'open'));
    expect([ran(open), ran(boxed)]).toEqual([true, false]);
    store.close();
  });

  it('is not shared for words still on their way in this daemon, whichever of its repositories they came through', () => {
    const store = opened(), id = value(store.addTaskFrom({ kind: 'typed', ref: 't1', facts: THEIRS }, 'a', 'implement')), other = ownWorkIn(() => store, () => undefined);
    value(store.othersComing(id));
    expect([other.shared(id), other.traced(id)]).toEqual([false, false]);
    value(store.othersRefused(id));
    expect([other.shared(id), other.traced(id)]).toEqual([false, true]);
    store.close();
  });

  it('keeps what another sender said with the row, beside its facts, and gives a row of no known origin none', () => {
    const store = opened();
    const plain = value(store.addTaskFrom({ kind: 'typed', ref: 't1' }, 'a', 'implement')), fix = value(store.addTaskFrom({ kind: 'land', ref: plain, facts: { tip: 'abc' } }, 'b', 'implement'));
    const none = value(store.addTask('c', 'implement')), goal = value(store.addGoalFrom({ kind: 'typed', ref: 't1' }, 'd'));
    for (const each of [plain, fix, none, goal]) expect(store.heardOthers(each).ok).toBe(true);
    const facts = [plain, fix, none].map((each) => value(store.task(each))?.origin?.facts);
    expect([...facts, value(store.goal(goal))?.origin?.facts]).toEqual([{ others: true }, { tip: 'abc', others: true }, undefined, { others: true }]);
    store.close();
  });
});

describe('whether what a task’s workers are told is the person’s alone', () => {
  const OPEN = { ranAsPerson: true, mayOpen: true } as const;
  /** …of a daemon in a repo where their work may open, or may not. */
  const open = (store: ReturnType<typeof opened>, could = true) => { const own = ownWorkIn(() => store, () => undefined); return { ...own, asPerson: (origin: Origin): Origin => filedWhere(own.asPerson(origin), () => could) }; };
  const task = (store: ReturnType<typeof opened>, origin: Origin, goalId?: string): string => {
    const id = value(store.addTaskFrom(origin, 'add the box', 'implement'));
    if (goalId !== undefined) value(store.updateTask(id, { goalId }));
    return id;
  };

  it('is settled as its root is filed, for all that follows from it, and read the same by a daemon started since', async () => {
    const { path, store } = await newStore(), own = open(store);
    const line = task(store, own.asPerson({ kind: 'typed', ref: 't1' })), goal = value(store.addGoalFrom(own.asPerson({ kind: 'delegated', ref: 't1' }), 'ship search'));
    const ids = [line, task(store, { kind: 'review', ref: line }), task(store, { kind: 'answer', ref: line }), goal, task(store, { kind: 'goal', ref: goal }, goal)];
    const closed = task(store, open(store, false).asPerson({ kind: 'typed', ref: 't2' })), fix = task(store, { kind: 'merge-fix', ref: closed });
    expect(value(store.task(line))?.origin?.facts).toEqual(OPEN);
    expect([...ids, closed, fix].map((id) => [own.traced(id), own.ownContext(id)])).toEqual([...ids.map(() => [true, true]), [true, false], [true, false]]);
    store.close();
    const again = opened(path);
    // What could open now is not asked again.
    for (const could of [true, false]) expect([...ids, closed, fix].map(open(again, could).ownContext)).toEqual([...ids.map(() => true), false, false]);
    again.close();
  });

  it('is so for no other sender’s work, nor for a goal with one part that was not', () => {
    const store = opened(), own = open(store);
    const goal = value(store.addGoalFrom(own.asPerson({ kind: 'typed', ref: 't1' }), 'ship search')), part = task(store, { kind: 'goal', ref: goal }, goal);
    const others = [task(store, { kind: 'phone', ref: 't2', facts: OPEN }), task(store, { kind: 'typed', ref: 't2', facts: { mayOpen: true } }), task(store, { kind: 'issue', ref: 'github:9' }), value(store.addTask('no origin', 'implement'))];
    expect([[goal, part], others, ['unknown', '']].map((ids) => ids.map(own.ownContext))).toEqual([[true, true], [false, false, false, false], [false, false]]);
    task(store, open(store, false).asPerson({ kind: 'typed', ref: 't3' }), goal);
    expect([goal, part].map(own.ownContext)).toEqual([false, false]);
    store.close();
  });

  it('holds while another’s words are on their way and after they were refused, and ends for good once some are taken', async () => {
    const store = opened(), own = open(store), id = task(store, own.asPerson({ kind: 'typed', ref: 't1' })), fix = task(store, { kind: 'review', ref: id });
    const held = (): readonly unknown[] => [own, open(store)].flatMap((each) => [id, fix].map(each.ownContext));
    const refusal = Promise.withResolvers<ReturnType<typeof err<string>>>(), slow = own.heard('phone')(id, () => refusal.promise);
    expect([own.traced(id), held()]).toEqual([false, [true, true, true, true]]);
    refusal.resolve(err('it has ended'));
    await slow;
    expect([own.traced(id), held()]).toEqual([true, [true, true, true, true]]);
    own.heard('phone')(id, () => ok('told'));
    expect(held()).toEqual([false, false, false, false]);
    store.close();
  });

  it('is held to be so where a row or a goal’s tasks cannot be read, which is not traced, unless another row says otherwise', () => {
    const store = opened(), own = open(store), goal = value(store.addGoalFrom(own.asPerson({ kind: 'typed', ref: 't1' }), 'ship search'));
    const part = task(store, { kind: 'goal', ref: goal }, goal), other = task(store, { kind: 'issue', ref: 'github:9' }), fix = task(store, { kind: 'merge-fix', ref: other });
    const unread = err(new Error('the disk is full')), held = (): readonly unknown[] => [part, fix].map((id) => [own.ownContext(id), own.traced(id)]);
    const rows = vi.spyOn(store, 'goalTasks').mockReturnValue(unread);
    expect(held()).toEqual([[true, false], [false, false]]);
    rows.mockRestore();
    const real = store.task.bind(store);
    vi.spyOn(store, 'task').mockImplementation((id) => (id === part ? unread : real(id)));
    expect(held()).toEqual([[true, false], [false, false]]);
    store.close();
  });

  it('is not once words were passed on by a call that threw or was rejected, which its row keeps', async () => {
    const store = opened(), own = open(store), ids = ['t1', 't2'].map((ref) => task(store, own.asPerson({ kind: 'typed', ref })));
    const failed = new Error('the line dropped');
    expect(() => own.heard('phone')(ids[0] ?? '', () => { throw failed; })).toThrow(failed);
    await expect(own.heard('phone')(ids[1] ?? '', () => Promise.reject(failed))).rejects.toBe(failed);
    expect(ids.map((id) => [own.ownContext(id), own.traced(id), value(store.task(id))?.origin?.facts])).toEqual(ids.map(() => [false, false, { ...OPEN, others: true }]));
    store.close();
  });

  it('is not once words were taken that its row could not keep', () => {
    const store = opened(), own = open(store), [id, fix] = [task(store, own.asPerson({ kind: 'typed', ref: 't1' })), task(store, { kind: 'review', ref: '1' })];
    vi.spyOn(store, 'heardOthers').mockReturnValue(err(new Error('the disk is full')));
    own.heard('phone')(id, () => ok('told'));
    expect([id, fix].map((each) => [own.ownContext(each), own.traced(each)])).toEqual([[false, false], [false, false]]);
    // The next words change nothing of it, refused or not.
    own.heard('phone')(id, () => err('it has ended'));
    expect([own.ownContext(id), own.traced(id)]).toEqual([false, false]);
    store.close();
  });

  it('holds after a daemon stopped with words on their way, whose workers are sandboxed', () => {
    const store = opened(), own = open(store), id = task(store, own.asPerson({ kind: 'typed', ref: 't1' }));
    void own.heard('phone')(id, () => new Promise<ReturnType<typeof ok<string>>>(() => undefined));
    const since = open(store);
    expect([since.traced(id), since.ownContext(id)]).toEqual([false, true]);
    store.close();
  });
});

describe('whose work it is, once the daemon that filed it is gone', () => {
  type Store = ReturnType<typeof opened>;
  /** Whose work it is to a daemon that just started on this store. */
  const started = (store: Store) => ownWorkIn(() => store, () => undefined);
  const task = (store: Store, origin: Origin): string => value(store.addTaskFrom(origin, 'add the box', 'implement'));
  /** A daemon on a store of its own, which ran `t1` as the person. */
  const running = () => { const store = opened(), own = started(store); return { store, own, asPerson: own.asPerson }; };

  it.each(['typed', 'delegated'] as const)('stays the person’s where it was filed %s on a turn that ran as them, on a store opened again', async (kind) => {
    const { path, store } = await newStore(), before = started(store);
    const [mine, other] = [task(store, before.asPerson({ kind, ref: 't1' })), task(store, { kind, ref: 't2' })];
    const fix = task(store, { kind: 'merge-fix', ref: mine });
    expect([mine, other, fix].map(before.traced)).toEqual([true, false, true]);
    store.close();
    const again = opened(path);
    expect([mine, other, fix].map(started(again).traced)).toEqual([true, false, true]);
    expect([mine, other].map((id) => value(again.task(id))?.origin)).toEqual([{ kind, ref: 't1', facts: THEIRS }, { kind, ref: 't2' }]);
    again.close();
  });

  it('is not known where its row keeps no word of it, whatever its turn was', () => {
    const { store, own } = running();
    const ids = [task(store, { kind: 'typed', ref: 't1' }), task(store, { kind: 'race', ref: 'r1' }), value(store.addTask('no origin', 'implement'))];
    expect([ids.map(own.traced), ids.map(started(store).traced)]).toEqual([[false, false, false], [false, false, false]]);
    store.close();
  });

  it('is said by the person’s doors alone: a row of another door that says it is not believed', () => {
    const { store, own } = running(), claimed = task(store, { kind: 'phone', ref: 't1', facts: THEIRS });
    expect([own.traced(claimed), started(store).traced(claimed)]).toEqual([false, false]);
    store.close();
  });

  it('stays the person’s for a race they started, and for no other', () => {
    const { store, own, asPerson } = running(), race: Origin = { kind: 'race', ref: 'r1', facts: { attempts: 2, by: 'codex' } };
    const ids = [task(store, asPerson(race)), task(store, race)];
    expect([ids.map(own.traced), ids.map(started(store).traced)]).toEqual([[true, false], [true, false]]);
    store.close();
  });

  it('stays the person’s for an agent they opened, and for none opened by another caller or filed with no word of who did', async () => {
    const { path, store } = await newStore(), room: Origin = { kind: 'room', ref: '' };
    const ids = (['here', 'window', 'program', undefined] as const).map((who) => task(store, asPersonFor(who)?.(room) ?? room));
    store.close();
    const again = opened(path);
    expect(ids.map(started(again).traced)).toEqual([true, false, false, false]);
    again.close();
  });

  it('stays the person’s for their goal and its tasks, until another sender’s task joins it', () => {
    const { store, own, asPerson } = running();
    const goal = value(store.addGoalFrom(asPerson({ kind: 'delegated', ref: 't1' }), 'ship search'));
    const part = (origin: Origin): string => { const id = task(store, origin); value(store.updateTask(id, { goalId: goal })); return id; };
    const ids = [goal, part({ kind: 'goal', ref: goal }), part({ kind: 'goal-gap', ref: goal })];
    expect([ids.map(own.traced), ids.map(started(store).traced)]).toEqual([[true, true, true], [true, true, true]]);
    part({ kind: 'delegated', ref: 't2' });
    expect(ids.map(started(store).traced)).toEqual([false, false, false]);
    store.close();
  });

  it('is not the person’s where another sender said something to it, before or since', () => {
    const { store, own, asPerson } = running(), ids = [1, 2, 3].map(() => task(store, asPerson({ kind: 'typed', ref: 't1' })));
    const [before = '', since = ''] = ids;
    own.heard('phone')(before, () => ok('told'));
    const next = started(store);
    expect(ids.map(next.traced)).toEqual([false, true, true]);
    next.heard('slack')(since, () => ok('told'));
    expect([ids.map(next.traced), ids.map(started(store).traced)]).toEqual([[false, false, true], [false, false, true]]);
    expect(value(store.task(since))?.origin?.facts).toEqual({ ranAsPerson: true, others: true });
    store.close();
  });

  it('is said once to have taken another’s words, by the daemon that started since', () => {
    const { store, asPerson } = running(), id = task(store, asPerson({ kind: 'typed', ref: 't1' })), said: string[] = [];
    const next = ownWorkIn(() => store, (of, line) => { said.push(`${of} ${line}`); });
    for (const words of ['one', 'two']) next.heard('phone')(id, () => ok(words));
    expect(said).toEqual([`${id} took words from your phone, so what comes of it runs in the sandbox`]);
    store.close();
  });

  it('stays the person’s where another’s words were refused, with its row as it was', () => {
    const { store, own, asPerson } = running(), id = task(store, asPerson({ kind: 'typed', ref: 't1' })), plain = task(store, { kind: 'goal', ref: 'g1' });
    for (const each of [id, plain]) own.heard('phone')(each, () => err('it has ended'));
    expect([own.traced(id), started(store).traced(id)]).toEqual([true, true]);
    expect([id, plain].map((each) => value(store.task(each))?.origin)).toEqual([{ kind: 'typed', ref: 't1', facts: { ranAsPerson: true } }, { kind: 'goal', ref: 'g1' }]);
    store.close();
  });

  it('is nobody’s where the daemon stopped with another’s words on their way, whatever becomes of later ones', () => {
    const { store, own, asPerson } = running(), id = task(store, asPerson({ kind: 'typed', ref: 't1' }));
    void own.heard('phone')(id, () => new Promise<ReturnType<typeof ok<string>>>(() => undefined));
    const next = started(store);
    expect(next.traced(id)).toBe(false);
    next.heard('phone')(id, () => err('it has ended'));
    expect([next.traced(id), started(store).traced(id)]).toEqual([false, false]);
    store.close();
  });

  it('is nobody’s while one of two lines from elsewhere is unanswered, and the person’s once both are refused', async () => {
    const { store, own, asPerson } = running(), id = task(store, asPerson({ kind: 'typed', ref: 't1' })), refusal = Promise.withResolvers<ReturnType<typeof err<string>>>();
    const slow = own.heard('phone')(id, () => refusal.promise);
    own.heard('slack')(id, () => err('it has ended'));
    expect([own.traced(id), started(store).traced(id)]).toEqual([false, false]);
    refusal.resolve(err('it has ended'));
    await slow;
    expect([own.traced(id), started(store).traced(id)]).toEqual([true, true]);
    store.close();
  });

  it('takes no words from elsewhere that could not be marked on it first, whosever work it is', () => {
    const { store, asPerson } = running(), ids = [task(store, asPerson({ kind: 'typed', ref: 't1' })), task(store, { kind: 'typed', ref: 't2' })];
    const read: string[] = [];
    const own = ownWorkIn(() => ({ ...store, othersComing: () => err(new Error('the disk is full')) }), () => undefined);
    const said = ids.map((id) => own.heard('phone')(id, () => { read.push(id); return ok('told'); }));
    expect(said).toEqual(ids.map((id) => err(`the words for #${id} could not be recorded as another sender’s; they were not passed on`)));
    expect([read, ids.map(own.traced)]).toEqual([[], [true, false]]);
    store.close();
  });

  it('is nobody’s where the daemon stopped with words on their way through a front of another repo, which cannot read it', () => {
    const shared = opened(), [there, here] = [forRepo(shared, '/r/api'), forRepo(shared, '/r/site')];
    const id = task(here, started(here).asPerson({ kind: 'typed', ref: 't1' }));
    expect([value(there.task(id)), started(here).traced(id)]).toEqual([null, true]);
    void started(there).heard('phone')(id, () => new Promise<ReturnType<typeof ok<string>>>(() => undefined));
    expect(started(here).traced(id)).toBe(false);
    shared.close();
  });

  it('is nobody’s where the daemon stopped with words on their way to one task of a goal, though earlier ones to another were refused', async () => {
    const { store, own, asPerson } = running(), goal = value(store.addGoalFrom(asPerson({ kind: 'typed', ref: 't1' }), 'ship search')), refusal = Promise.withResolvers<ReturnType<typeof err<string>>>();
    const [first = '', second = ''] = [1, 2].map(() => { const id = task(store, { kind: 'goal', ref: goal }); value(store.updateTask(id, { goalId: goal })); return id; });
    const slow = own.heard('phone')(first, () => refusal.promise);
    void own.heard('phone')(second, () => new Promise<ReturnType<typeof ok<string>>>(() => undefined));
    refusal.resolve(err('it has ended'));
    await slow;
    expect([goal, first, second].filter(started(store).traced)).toEqual([]);
    store.close();
  });

  it('is nobody’s while words by another front are on their way, after some by this one were refused', () => {
    const { store, own, asPerson } = running(), id = task(store, asPerson({ kind: 'typed', ref: 't1' }));
    own.heard('phone')(id, () => err('it has ended'));
    void started(store).heard('phone')(id, () => new Promise<ReturnType<typeof ok<string>>>(() => undefined));
    expect(own.traced(id)).toBe(false);
    store.close();
  });
});

describe('the terminal the person’s work was asked for in', () => {
  const VALUE = 'a-value-no-file-holds';
  const terminal = (typed: string): TerminalEnvironment => { const made = TerminalEnvironment.from({ TYPED: typed }); if (made === undefined) throw new Error('no environment'); return made; };
  const task = (store: ReturnType<typeof opened>, origin: Origin): string => value(store.addTaskFrom(origin, 'add the box', 'implement'));
  /** A store, whose work it holds, and two terminals a line was typed in. */
  const twoTerminals = async () => {
    const { path, store } = await newStore(), own = ownWorkIn(() => store, () => undefined), [a, b] = [terminal(VALUE), terminal('b')];
    return { path, store, own, a, b, inA: own.asPersonIn(a), inB: own.asPersonIn(b), openA: (origin: Origin): Origin => filedWhere(own.asPersonIn(a)(origin), () => true) };
  };

  it('is known for that work and for all that was filed for it, each its own, to every reader of the store', async () => {
    const { store, own, a, b, inA, inB } = await twoTerminals(), goal = value(store.addGoalFrom(inA({ kind: 'delegated', ref: 't1' }), 'ship search'));
    const part = task(store, { kind: 'goal', ref: goal }), fix = task(store, { kind: 'merge-fix', ref: part }), other = task(store, inB({ kind: 'typed', ref: 't2' }));
    value(store.updateTask(part, { goalId: goal }));
    for (const reads of [own, ownWorkIn(() => store, () => undefined)]) {
      const found = [goal, part, fix, other].map((id) => reads.terminalOf([id]));
      expect([found.map((each) => each === a), found.map((each) => each === b)]).toEqual([[true, true, true, false], [false, false, false, true]]);
      expect([[goal, part, fix], [part, other], []].map((ids) => reads.terminalOf(ids) === a)).toEqual([true, false, false]);
      expect(reads.terminalOf([part, other])).toBeUndefined();
    }
    store.close();
  });

  it('is held beside what the row keeps of whether that work may run with no sandbox, neither at the cost of the other', async () => {
    const { store, own, a, inA } = await twoTerminals();
    const ids = [true, false].map((could) => task(store, filedWhere(inA({ kind: 'typed', ref: 't1' }), () => could)));
    expect(ids.map((id) => value(store.task(id))?.origin?.facts)).toEqual([{ ranAsPerson: true, mayOpen: true }, { ranAsPerson: true }]);
    expect(ids.map((id) => [own.terminalOf([id]) === a, own.ownContext(id)])).toEqual([[true, true], [true, false]]);
    store.close();
  });

  it('is one for work of two connections that sent the same variables, and none where one value differs', async () => {
    const { store, own } = await twoTerminals();
    const asked = [{ PATH: '/bin', TOKEN: 'one' }, { TOKEN: 'one', PATH: '/bin' }, { PATH: '/bin', TOKEN: 'two' }, { PATH: '/bin' }].map((sent, n) => {
      const ref = `c${String(n)}`;
      return task(store, own.asPersonIn(TerminalEnvironment.from(sent))({ kind: 'typed', ref }));
    });
    const [first = '', again = '', other = '', fewer = ''] = asked;
    expect([[first, again], [first, other], [first, fewer], [fewer, first]].map((ids) => own.terminalOf(ids)?.variables())).toEqual([{ PATH: '/bin', TOKEN: 'one' }, undefined, undefined, undefined]);
    store.close();
  });

  it('is none for work that is not theirs, or stopped being theirs alone, though its row names the same turn', async () => {
    const { store, own, a, inA } = await twoTerminals(), mine = task(store, inA({ kind: 'typed', ref: 't1' }));
    const claimed = [task(store, { kind: 'typed', ref: 't1' }), task(store, { kind: 'program', ref: 't1' }), task(store, { kind: 'typed', ref: 't1', facts: THEIRS })];
    const phone = task(store, { ...inA({ kind: 'typed', ref: 't1' }), kind: 'phone' });
    expect([mine, ...claimed, phone].map((id) => own.terminalOf([id]) === a)).toEqual([true, false, false, false, false]);
    expect([...claimed, phone].map((id) => own.terminalOf([id]))).toEqual([undefined, undefined, undefined, undefined]);
    own.heard('phone')(mine, () => ok('told'));
    expect(own.terminalOf([mine])).toBeUndefined();
    store.close();
  });

  it('is what the checks of that work run with while each worker on it ran with no sandbox, kept with the row through a restart', async () => {
    const { path, store, own, a, openA } = await twoTerminals(), [ran = '', unsaid = '', boxed = '', unstarted = ''] = [1, 2, 3, 4].map(() => task(store, openA({ kind: 'typed', ref: 't1' })));
    for (const id of [ran, unsaid, boxed]) value(store.updateTask(id, { branch: `feat/${id}` }));
    own.started(ran, 'open');
    for (const as of ['open', 'sandboxed', 'open'] as const) own.started(boxed, as);
    expect([ran, unsaid, boxed].map((id) => own.sharedRun([id]))).toEqual([{ terminal: a }, null, null]);
    const gone: unknown = expect.stringContaining('is not available');
    store.close();
    // The row still says how it ran, and the environment is gone.
    const again = opened(path), { sharedRun, ranSandboxed } = ownWorkIn(() => again, () => undefined);
    expect([ran, unsaid, boxed].map((id) => sharedRun([id]))).toEqual([{ boxed: gone }, null, null]);
    expect([ran, unsaid, boxed, unstarted].map((id) => ranSandboxed(id))).toEqual([false, true, true, false]);
    again.close();
  });

  it('is not that where any work beside it, or filed for it, is another’s or ran in the sandbox, a review apart', async () => {
    const { store, own, a, openA } = await twoTerminals(), goal = value(store.addGoalFrom(openA({ kind: 'delegated', ref: 't1' }), 'ship search')), alone = task(store, openA({ kind: 'typed', ref: 't1' }));
    const part = (origin: Origin): string => { const id = task(store, origin); value(store.updateTask(id, { goalId: goal })); return id; };
    own.started(part({ kind: 'goal', ref: goal }), 'open');
    own.started(alone, 'open');
    // A worker that only reads is not kept as having run (`sandbox-for.ts`).
    value(store.addTaskFrom({ kind: 'review', ref: alone }, 'read it', 'review'));
    expect([goal, alone].map((id) => own.sharedRun([id]))).toEqual([{ terminal: a }, { terminal: a }]);
    own.started(task(store, { kind: 'merge-fix', ref: alone }), 'sandboxed');
    // One that ran with none says why its checks do not.
    const mixed: unknown = expect.stringContaining('not every task');
    expect([goal, alone].map((id) => own.sharedRun([id]))).toEqual([{ terminal: a }, { boxed: mixed }]);
    own.started(part({ kind: 'goal', ref: goal }), 'sandboxed');
    expect(own.sharedRun([goal])).toEqual({ boxed: mixed });
    part({ kind: 'phone', ref: 'm1' });
    expect([[goal], []].map((ids) => own.sharedRun(ids))).toEqual([null, null]);
    store.close();
  });

  it('says a sandboxed worker may have changed a task where one ran on its goal, on what it was filed from, or on a fix it takes', async () => {
    const { store, own, openA } = await twoTerminals(), line = { kind: 'typed', ref: 't1' } as const, goal = value(store.addGoalFrom(openA(line), 'ship search'));
    const part = (): string => { const id = task(store, { kind: 'goal', ref: goal }); value(store.updateTask(id, { goalId: goal })); return id; };
    const [first, sibling, reviewed, conflicted, alone] = [part(), part(), task(store, openA(line)), task(store, openA(line)), task(store, openA(line))];
    const [fix, landing] = [task(store, { kind: 'review', ref: reviewed }), task(store, { kind: 'land', ref: conflicted })];
    const all = [first, sibling, reviewed, fix, conflicted, landing, alone];
    for (const id of [first, reviewed, conflicted, alone]) own.started(id, 'open');
    expect(all.filter((id) => own.ranSandboxed(id))).toEqual([]);
    // The fix's last commit is what the task it fixes goes on from.
    for (const id of [first, fix, conflicted]) own.started(id, 'sandboxed');
    expect(all.filter((id) => own.ranSandboxed(id))).toEqual([first, sibling, reviewed, fix, conflicted, landing]);
    // Asked with some of it left out, only the rest counts.
    expect(all.filter((id) => own.ranSandboxed(id, new Set([first, fix])))).toEqual([conflicted, landing]);
    store.close();
  });

  it('keeps a sandboxed start that could not be saved, and saves it at the next start of any task', async () => {
    const { store, openA } = await twoTerminals(), [id = '', other = ''] = [1, 2].map(() => task(store, openA({ kind: 'typed', ref: 't1' })));
    let full = false;
    const reading = () => ownWorkIn(() => ({ ...store, taskRan: (...ran) => (full ? err(new Error('the disk is full')) : store.taskRan(...ran)) }), () => undefined), own = reading();
    own.started(id, 'open');
    full = true;
    own.started(id, 'sandboxed');
    expect([own.ranSandboxed(id), reading().ranSandboxed(id)]).toEqual([true, false]);
    full = false;
    own.started(other, 'open');
    expect([id, other].map((each) => reading().ranSandboxed(each))).toEqual([true, false]);
    store.close();
  });

  it('is not that for work filed while the setting was the sandbox, nor where a row of it cannot be read', async () => {
    const { store, own, a, inA, openA } = await twoTerminals(), line = { kind: 'typed', ref: 't1' } as const;
    const [boxed = '', free = ''] = [filedWhere(inA(line), () => false), openA(line)].map((origin) => task(store, origin));
    const unread = ownWorkIn(() => ({ ...store, task: () => err(new Error('the store is locked')) }), () => undefined);
    expect([own.sharedRun([boxed]), own.sharedRun([free]), unread.sharedRun([free])]).toEqual([null, { terminal: a }, null]);
    store.close();
  });

  it('is in no file of the store, and is none once the daemon that held it is gone, where the work is still theirs', async () => {
    const { path, store, own, inA } = await twoTerminals(), id = task(store, inA({ kind: 'typed', ref: 't1' }));
    expect(own.terminalOf([id])?.variables()).toEqual({ TYPED: VALUE });
    expect(value(store.task(id))?.origin).toEqual({ kind: 'typed', ref: 't1', facts: THEIRS });
    const folder = dirname(path), files = await Promise.all((await readdir(folder)).map((name) => readFile(join(folder, name))));
    expect([files.length > 0, files.filter((bytes) => bytes.includes(VALUE)).length]).toEqual([true, 0]);
    store.close();
    const again = opened(path), next = ownWorkIn(() => again, () => undefined);
    expect([next.traced(id), next.terminalOf([id])]).toEqual([true, undefined]);
    again.close();
  });

  it('is let go once another sender’s words are recorded with the row, and not for a refusal or the end of the work', async () => {
    const { store, own, inA } = await twoTerminals(), [told = '', twice = '', kept = ''] = [1, 2, 3].map(() => task(store, inA({ kind: 'typed', ref: 't1' })));
    const held = (id: string): boolean => store.terminalOf(id) !== undefined;
    own.heard('phone')(told, () => ok('told'));
    value(store.othersComing(twice));
    const waiting = held(twice);
    // A second line on its way before the first is settled is recorded as taken.
    value(store.othersComing(twice));
    own.heard('phone')(kept, () => err('it has ended'));
    for (const state of ['running', 'failed'] as const) value(store.updateTask(kept, { state }));
    expect([held(told), waiting, held(twice), held(kept)]).toEqual([false, true, false, true]);
    store.close();
  });

  it('is never that of an earlier row with the same id, whose filing was undone', async () => {
    const { store, own, inA } = await twoTerminals(), undone: string[] = [];
    store.transaction(() => { undone.push(task(store, inA({ kind: 'typed', ref: 't1' }))); return err(new Error('undone')); });
    const id = task(store, own.asPerson({ kind: 'typed', ref: 't3' }));
    expect([undone, own.traced(id), own.terminalOf([id])]).toEqual([[id], true, undefined]);
    store.close();
  });
});
