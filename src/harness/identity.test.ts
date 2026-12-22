import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { err } from '../core/result.js';
import { openStore, type Origin, type Store } from '../memory/store.js';
import { alreadyFiled, answersBrief, briefId, fileTask, identify, shortHash, stampIdentity, taskHashOf, type Made } from './identity.js';

const MADE: Made & { readonly origin: Origin } = { origin: { kind: 'typed', ref: 't1' }, repoRoot: '/repo', base: 'abc123', brief: 'add dark mode', rulesHash: 'r', cardHash: 'c' };
const KEY = 'a-test-install-key';

it('does not return an identity whose durable stamp failed', () => {
  const s = store();
  const made = s.addTask('add dark mode', 'implement'); if (!made.ok) throw made.error;
  const save = vi.spyOn(s, 'updateTask').mockReturnValue(err(new Error('stamp refused')));
  try {
    expect(() => stampIdentity(s, made.value, MADE, '')).toThrow('stamp refused');
    save.mockRestore();
    expect(s.task(made.value)).toMatchObject({ ok: true, value: { taskHash: '' } });
  } finally { save.mockRestore(); s.close(); }
});

/** A store of its own per case: filing is what is being measured, so no two cases may share a board. */
const store = (): Store => {
  const opened = openStore(':memory:');
  return opened.ok ? opened.value : (() => { throw new Error(opened.error.message); })();
};

describe('what made a task, hashed', () => {
  it('changes when any one of the five does, and cannot be spelled into a collision', () => {
    const hash = taskHashOf(MADE);
    expect(hash).toHaveLength(64);
    expect(taskHashOf(MADE)).toBe(hash);
    for (const field of ['repoRoot', 'base', 'brief', 'rulesHash', 'cardHash'] as const) {
      expect(taskHashOf({ ...MADE, [field]: `${MADE[field]}!` })).not.toBe(hash);
    }
    // The joiner is a NUL, so a brief that spells the boundary in its own text cannot be made to hash as another
    // tuple: `brief: 'a', rulesHash: 'b'` and `brief: 'a\nb', rulesHash: ''` are different tasks.
    expect(taskHashOf({ ...MADE, brief: 'a', rulesHash: 'b' })).not.toBe(taskHashOf({ ...MADE, brief: 'a\nb', rulesHash: '' }));
  });

  it('signs the brief so a report can name it and cannot invent it', () => {
    const hash = taskHashOf(MADE);
    const id = briefId(hash, KEY);
    expect(id.startsWith(`${shortHash(hash)}.`)).toBe(true);
    // Another install signs the same hash differently: the mac is the half a worker cannot compute.
    expect(briefId(hash, 'another-install')).not.toBe(id);
    expect(answersBrief(id, id)).toBe(true);
    // Saying nothing is not a claim — a worker on a terminal is handed no schema at all.
    expect(answersBrief('', id)).toBe(true);
    expect(answersBrief('   ', id)).toBe(true);
    // The forged report: the right shape, a hash that is not this brief's, and the mac it would need.
    const other = briefId(taskHashOf({ ...MADE, brief: 'something else entirely' }), KEY);
    expect(answersBrief(other, id)).toBe(false);
    expect(answersBrief(`${shortHash(hash)}.0000000000000000`, id)).toBe(false);
    expect(answersBrief(shortHash(hash), id)).toBe(false);
    // The fourth walk (2026-11-29): a goal's judge wrote its verdict's headline in the field, and the goal waited on
    // "the report answers Goal verdict: met, not this brief". Words name no brief, as silence does.
    expect([answersBrief('Goal verdict: met', id), answersBrief('n/a', id), answersBrief('review of the goal', id)]).toEqual([true, true, true]);
  });
});

describe('filing the same line on the same base', () => {
  it('returns the task that already exists and files nothing', () => {
    const s = store();
    const first = fileTask(s, MADE, 'implement');
    expect(first.ok && first.value.existing).toBe(false);

    // The ledger, before the second filing and after it: one row, the same row, untouched.
    const before = s.tasks();
    const second = fileTask(s, MADE, 'implement');
    const after = s.tasks();
    expect(second.ok && second.value.existing).toBe(true);
    expect(second.ok && second.value.id).toBe(first.ok && first.value.id);
    expect(after.ok && after.value.length).toBe(1);
    expect(JSON.stringify(after.ok && after.value)).toBe(JSON.stringify(before.ok && before.value));
    // And the developer is told which task it already is, rather than nothing at all.
    expect(alreadyFiled(first.ok ? first.value.id : '', first.ok ? first.value.hash : '')).toContain('already filed as #1');
  });

  it('files a second task when the line moves, or when the base under it does', () => {
    const s = store();
    fileTask(s, MADE, 'implement');
    fileTask(s, { ...MADE, brief: 'add dark mode, in TypeScript' }, 'implement');
    fileTask(s, { ...MADE, base: 'def456' }, 'implement');
    // Same line, same base, different repo: a task of its own, and never the other repo's.
    fileTask(s, { ...MADE, repoRoot: '/elsewhere' }, 'implement');
    const rows = s.tasks();
    expect(rows.ok && rows.value.length).toBe(4);
    expect(rows.ok && new Set(rows.value.map((r) => r.taskHash)).size).toBe(4);
  });

  it('gives a task filed some other way an identity of its own, once', () => {
    const s = store();
    const filed = s.addTask('a goal’s task', 'implement');
    const id = filed.ok ? filed.value : '';
    const first = stampIdentity(s, id, MADE, '');
    expect(first).toBe(taskHashOf(MADE));
    // What the row now carries is what a second pass reads back: an identity is what *made* the task, and a
    // later leg — a rotation, a resume — must not remake it under the worker's feet.
    const rows = s.tasks();
    const had = rows.ok ? (rows.value.find((r) => r.id === id)?.taskHash ?? '') : '';
    expect(had).toBe(first);
    expect(stampIdentity(s, id, { ...MADE, base: 'moved-on' }, had)).toBe(first);
  });
});

// S27: every fix was `fix/what-review-task-N`, from its own opening words. A fix is named for the task it answers to.
describe('the branch a task starts on', () => {
  it('names a fix for the task it fixes, through its review or straight off a one-call review', () => {
    const s = store();
    const filed = (line: string, mode: 'implement' | 'review', reviewOf: string | null): string => {
      const id = s.addTask(line, mode);
      if (!id.ok) throw id.error;
      if (reviewOf !== null) s.updateTask(id.value, { reviewOf });
      return id.value;
    };
    const task = filed('turn clock checkpoint', 'implement', null);
    const fixLine = `Fix what the review of task #${task} found. Blockers:\n- src/clock.ts:12 skips the checkpoint`;
    const viaReview = filed(fixLine, 'implement', filed(`review task #${task}`, 'review', task));
    const oneCall = filed(fixLine, 'implement', task);
    const loose = filed(fixLine, 'implement', null);
    const branch = (taskId: string): string => identify({ store: s, repo: tmpdir() }, { taskId, line: fixLine, mode: 'implement' }, undefined).branch;
    // A fix is one by what it answers to: the same words on a row that answers to nothing name no fix.
    expect([branch(viaReview), branch(oneCall), branch(loose)]).toEqual(['fix/turn-clock-checkpoint', 'fix/turn-clock-checkpoint', 'feat/fix-what-review-task']);
  });

  // The first-run walk, 2026-11-28: seven reviews were cut `chore/are-reviewing-change…` and a plan
  // `chore/split-goal-into-most`, from the prompts Briefy itself writes them.
  it('names a review or a plan Briefy filed for the work it reads, and one you typed by its own line', () => {
    const s = store();
    const task = s.addTask('add a search command', 'implement'), goal = s.addGoal('ship the export feature');
    if (!task.ok || !goal.ok) throw new Error('no rows');
    const filed = (line: string, mode: 'review' | 'investigate', patch: { readonly reviewOf?: string; readonly goalId?: string }): string => {
      const id = s.addTask(line, mode);
      if (!id.ok) throw id.error;
      s.updateTask(id.value, patch);
      return id.value;
    };
    const branch = (taskId: string, line: string, mode: 'review' | 'investigate'): string => identify({ store: s, repo: tmpdir() }, { taskId, line, mode }, undefined).branch;
    const PROMPT = 'You are reviewing a change, not fixing it.';
    expect(branch(filed(PROMPT, 'review', { reviewOf: task.value }), PROMPT, 'review')).toBe('chore/review-add-search-command');
    expect(branch(filed('Split the goal into the most tasks', 'investigate', { goalId: goal.value }), 'Split the goal into the most tasks', 'investigate')).toBe('chore/plan-ship-export-feature');
    expect(branch(filed(PROMPT, 'review', { goalId: goal.value }), PROMPT, 'review')).toBe('chore/review-ship-export-feature');
    expect(branch(filed('find out why the build is slow', 'investigate', {}), 'find out why the build is slow', 'investigate')).toBe('chore/find-out-why-build');
  });
});
