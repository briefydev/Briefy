// S205: a task that took a free slot waited on its whole spec — three calls in a row — before any worker started. The
// worker now starts once the line is sized, and the spec is handed to it when written (`spec-beside.ts`); the run
// through the real runner is in `no-change.test.ts`.
import { describe, expect, it } from 'vitest';
import { createBeside, type Beside } from './spec-beside.js';
import type { Compiler } from './spec-expand.js';
import { NO_REPORT, emptyReport } from '../workers/report.js';
import { filedTask, freshStore, recording } from './fixture.js';
import { floorSpec, readersBrief, readersSpec, splitSpec, withSpec } from './spec.js';
import { dispatchRequest, inputBasis } from './task-completion.js';
import { CLOSING_TELLS, keptOn, type Kept } from './kept-session.js';
import { pausedOutcome } from './legs.js';
import { taskIn } from '../memory/store.js';

const FLOOR = 'add x\nSpec:\nSize: small';
const FULL = 'add x\nSpec:\nSize: small\nAccept: WHEN x is read, THE SYSTEM SHALL say hello';
const TOLD = "This task's spec is written: work to it and report against it.\nSpec:\nSize: small\nAccept: WHEN x is read, THE SYSTEM SHALL say hello";
const LINE = { taskId: '1', line: FLOOR };
const ASK = { taskId: '1', line: 'add x', mode: 'implement' as const, cwd: '.', base: '' };
const REPORTED = { output: emptyReport(), error: null };

type Begun = { readonly beside: Beside; readonly tells: string[]; readonly stops: string[]; readonly told: Map<string, string[]>; readonly release: () => Promise<void> };

/** A runner's copy of the spec for task 1, its compile sized at once and ending with `ended` on `release`. */
const begun = async (ended: Awaited<ReturnType<Compiler>> | Error, killed = false): Promise<Begun> => {
  const told = new Map<string, string[]>();
  const tells: string[] = [];
  const stops: string[] = [];
  const beside = createBeside({ told, killed: () => killed, stop: (_id, why) => { stops.push(why); }, tell: (id, text) => { tells.push(text); told.set(id, [...(told.get(id) ?? []), text]); } });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const compiled = await beside.compile(async (o) => {
    o.sized?.(FLOOR);
    await gate;
    if (ended instanceof Error) throw ended;
    return ended;
  }, ASK);
  expect(compiled).toEqual({ brief: FLOOR, refused: '' });
  // Released, and past the turn the compile's landing runs in.
  return { beside, tells, stops, told, release: async () => { release(); await new Promise<void>((resolve) => { setImmediate(resolve); }); } };
};

const releasedOwed = (b: Begun) => {
  const owed = b.beside.owed(b.beside.on(LINE), REPORTED);
  void b.release();
  return owed;
};

/** A runner's copy that only records what it tells. */
const heard = (): { readonly beside: Beside; readonly tells: string[] } => {
  const tells: string[] = [];
  return { tells, beside: createBeside({ told: new Map(), killed: () => false, stop: () => undefined, tell: (_id, text) => { tells.push(text); } }) };
};

describe('the spec written beside a started worker', () => {
  it.each(['fresh', 'reopened'] as const)('builds a %s session request with the beside spec once and no replayed hand-over', async (session) => {
    const spec = floorSpec({ line: 'add x', mode: 'implement', size: 'small', doneWhen: ['the existing boundary is preserved'], checks: [], feedback: [], lessons: [] });
    const full = withSpec('add x', spec), b = await begun({ brief: full, refused: '' });
    b.beside.on(LINE);
    await b.release();
    const store = freshStore(), { bus } = recording(store), id = filedTask({ store }, FLOOR, { worktree: '.' });
    try {
      const basis = inputBasis(store, id);
      const saved: Kept = { adapter: 'codex', model: null, workerId: 'w1', home: '.', cwd: '.', session: 'saved', contextTokens: 0, ceiling: 1000, why: pausedOutcome(CLOSING_TELLS), basis };
      expect(store.updateTask(id, { brief: full, ...(session === 'reopened' ? { reopen: JSON.stringify(saved) } : {}) }).ok).toBe(true);
      const text = b.tells[0];
      if (text === undefined) throw new Error('spec was not told');
      expect(text.length).toBeGreaterThan(240);
      const told = bus.emit({ type: 'task.told', taskId: id, text, by: 'briefy' });
      expect(told?.seq).toBeGreaterThan(basis.told);
      if (session === 'reopened') expect(keptOn(taskIn(store, id)?.reopen ?? '')).toEqual(saved);
      else expect(dispatchRequest(store, id, text).ok).toBe(true);
      const next = dispatchRequest(store, id, 'Continue the task.', session === 'reopened' ? basis : undefined);
      if (!next.ok) throw next.error;
      // Without what only Briefy's own sizing reads, as the first hand-over was.
      const handed = readersBrief(full);
      expect([full.includes('\nSize: '), handed.includes('\nSize: ')]).toEqual([true, false]);
      expect([handed, 'Briefy passed on:', "This task's spec is written:"].map((text) => next.value.input.split(text).length - 1)).toEqual([1, 0, 0]);
      expect(next.value.input).toContain(`Current task request:\n${handed}`);
      // Handed that copy, a session shown the same request words holds the request: it is not sent again.
      const again = dispatchRequest(store, id, `The spec:\n${readersSpec(splitSpec(full).spec)}`, basis);
      expect(again.ok ? again.value.input : again.error.message).not.toContain('Current task request:');
    } finally { store.close(); }
  });

  it('returns a compile that ends before it is sized as it is, with nothing told', async () => {
    const beside = createBeside({ told: new Map(), killed: () => false, stop: () => undefined, tell: () => undefined });
    expect(await beside.compile(() => Promise.resolve({ brief: FULL, refused: '' }), ASK)).toEqual({ brief: FULL, refused: '' });
    expect(beside.on(LINE)).toEqual(LINE);
    expect(await beside.owed(LINE, REPORTED)).toBeNull();
  });

  it('waits for the whole spec where the route binds its worker to the request, and tells nothing', async () => {
    const { beside, tells } = heard();
    const compiled = await beside.compile(async (o) => { o.sized?.(FLOOR); await Promise.resolve(); return { brief: FULL, refused: '' }; }, { ...ASK, whole: true });
    expect(compiled).toEqual({ brief: FULL, refused: '' });
    expect(beside.on(LINE)).toEqual(LINE);
    expect(tells).toEqual([]);
  });

  it('starts the worker on the floor and tells it the spec once written', async () => {
    const b = await begun({ brief: FULL, refused: '' });
    expect(b.beside.on(LINE).line).toBe(FLOOR);
    await b.release();
    expect(b.tells).toEqual([TOLD]);
    expect(b.beside.on(LINE).line).toBe(FULL);
  });

  it('swaps the spec into a first input not yet given, and tells nothing', async () => {
    const b = await begun({ brief: FULL, refused: '' });
    await b.release();
    expect(b.tells).toEqual([]);
    expect(b.beside.on(LINE).line).toBe(FULL);
  });

  // The owner, 2026-12-05: a finished report is never sent back for when its spec came.
  it('takes a report that came before its spec: the spec kept for its checks, its unread hand-over off the queue', async () => {
    const b = await begun({ brief: FULL, refused: '' });
    expect(await releasedOwed(b)).toBeNull();
    expect(b.tells).toEqual([TOLD]);
    expect(b.told.get('1')).toEqual([]);
    expect(b.beside.kept('1')).toBe(true);
    expect(b.beside.on(LINE).line).toBe(FULL);
  });

  // 2026-11-16 (`no-change.test.ts`): the hand-over, told while the leg ran, read as a stop, so a leg that had reported
  // was asked for a checkpoint instead of being asked again with its spec.
  it('asks no checkpoint of a reported leg whose only told word is its spec, and does of any other leg or word', async () => {
    const b = await begun({ brief: FULL, refused: '' });
    b.beside.on(LINE);
    await b.release();
    expect([b.beside.reasks('1', REPORTED), b.beside.reasks('1', { output: null, error: NO_REPORT })]).toEqual([true, false]);
    b.told.set('1', [...(b.told.get('1') ?? []), 'and keep the old route']);
    expect(b.beside.reasks('1', REPORTED)).toBe(false);
  });

  it('pauses the worker on a spec the developer refused, saying which', async () => {
    const b = await begun({ brief: 'add x', refused: 'Accept line 1 contradicts your answer' });
    expect(await releasedOwed(b)).toEqual({ outcome: { ok: false, error: 'paused Accept line 1 contradicts your answer; /resume to continue' } });
    expect(b.stops).toEqual(['Accept line 1 contradicts your answer']);
    expect(b.beside.stopped('1')).toBe('paused Accept line 1 contradicts your answer; /resume to continue');
  });

  it('pauses on a spec that could not be written', async () => {
    const b = await begun(new Error('the ladder is down'));
    await b.release();
    expect(b.stops).toEqual(['the spec could not be written: the ladder is down']);
  });

  it('lets a kill while the spec was written win: nothing told, nothing stopped, the floor kept', async () => {
    const b = await begun({ brief: 'add x', refused: '' }, true);
    b.beside.on(LINE);
    await b.release();
    expect([b.tells, b.stops]).toEqual([[], []]);
    expect(b.beside.on(LINE).line).toBe(FLOOR);
    expect(b.beside.stopped('1')).toBeNull();
  });
});
