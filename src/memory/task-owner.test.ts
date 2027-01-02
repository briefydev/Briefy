import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { freshStore, recording, filedTask } from '../harness/fixture.js';
import { requestTaskStop } from '../harness/task-stop.js';
import { nativeSessionAuthority } from '../harness/native-authority.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { bindTaskOwner, claimNativeAssignment, releaseUnstarted, withTaskOwner } from './task-owner.js';

const setup = (path?: string) => {
  const store = freshStore(path);
  onTestFinished(() => { store.close(); });
  const id = filedTask({ store }, 'one request', { repo: '/r' });
  const events = recording();
  return { store, bus: events.bus, seen: events.seen, id };
};

const assignment = (s: ReturnType<typeof setup>, start?: Parameters<typeof claimNativeAssignment>[2]) => {
  const claimed = claimNativeAssignment(s, s.id, start);
  if (!claimed.ok) throw new Error(claimed.error);
  return claimed.value;
};

const finishedAssignment = (next: ReturnType<typeof assignment>) => {
  expect(next.check().ok).toBe(true);
  next.retired();
  return Promise.resolve(ok(undefined));
};

const rowOf = (s: ReturnType<typeof setup>, store = s.store) => {
  const row = store.task(s.id);
  if (!row.ok || row.value === null) throw new Error('task missing');
  return row.value;
};
const attemptedStart = (s: ReturnType<typeof setup>, start: () => void, store = s.store) =>
  withTaskOwner(store, s.id, () => { start(); return Promise.resolve(ok(undefined)); });
/** Retire the assignment only after the test has captured its delayed callback. */
const capturedAssignment = (s: ReturnType<typeof setup>, capture: (claim: ReturnType<typeof assignment>) => void) =>
  withTaskOwner(s.store, s.id, () => {
    const claim = assignment(s);
    capture(claim);
    claim.retired();
    return Promise.resolve(ok(undefined));
  });

it('claims once across competing scopes and releases only with assignment retirement proof', async () => {
  const s = setup();
  let starts = 0;
  expect(await withTaskOwner(s.store, s.id, async () => {
    const claim = assignment(s);
    starts += 1;
    expect(claim.check().ok).toBe(true);
    expect((await attemptedStart(s, () => { starts += 1; })).ok).toBe(false);
    claim.retired();
    return ok('finished');
  })).toEqual(ok('finished'));
  expect(starts).toBe(1);
  expect(s.store.task(s.id)).toMatchObject({ value: { ownerRevision: 1 } });
  expect(s.seen.filter((e) => e.type === 'task.alert').map((e) => e.repo)).toEqual(['/r', '/r']);
  expect((await withTaskOwner(s.store, s.id, () => {
    return finishedAssignment(assignment(s));
  })).ok).toBe(true);
  expect(s.store.task(s.id)).toMatchObject({ value: { ownerRevision: 2 } });
});

it('fences delayed writes and old dispatch after a successor uses the same task and worker identity', async () => {
  const s = setup();
  const delayed = Promise.withResolvers<undefined>();
  let late: Promise<Result<void, Error>> = Promise.resolve(ok(undefined));
  let previous: () => Result<void, string> = () => ok(undefined);
  await capturedAssignment(s, (claim) => {
    previous = claim.check;
    late = delayed.promise.then(() => s.store.updateTask(s.id, { lastAction: 'obsolete progress' }));
  });
  await withTaskOwner(s.store, s.id, async () => {
    const successor = assignment(s);
    expect(s.store.updateTask(s.id, { lastAction: 'current progress' }).ok).toBe(true);
    delayed.resolve(undefined);
    expect((await late).ok).toBe(false);
    expect(previous().ok).toBe(false);
    expect(s.store.task(s.id)).toMatchObject({ value: { lastAction: 'current progress', ownerRevision: 2 } });
    successor.retired();
    return ok(undefined);
  });
});

it('keeps unresolved assignment claims across reopening and refuses a new owner without takeover', async () => {
  const path = join(await tempDir(), 'owner.sqlite');
  const s = setup(path);
  expect((await withTaskOwner(s.store, s.id, () => {
    expect(claimNativeAssignment(s, s.id).ok).toBe(true);
    return Promise.resolve(err('close was not confirmed'));
  })).ok).toBe(false);
  const reopened = freshStore(path);
  try {
    let starts = 0;
    expect((await attemptedStart(s, () => { starts += 1; }, reopened)).ok).toBe(false);
    expect(starts).toBe(0);
    const held = reopened.task(s.id);
    if (!held.ok || held.value === null) throw new Error('task missing');
    expect(held.value.ownerRevision).toBe(1);
    expect(typeof held.value.ownerToken).toBe('string');
    expect(held.value.ownerToken).not.toBe('');
  } finally { reopened.close(); }
});

it('rolls back failed claim events and starts no assignment', async () => {
  const path = join(await tempDir(), 'owner-failure.sqlite');
  const s = setup(path);
  const raw = openDb(path);
  raw.exec("CREATE TRIGGER reject_owner BEFORE INSERT ON events WHEN NEW.type = 'task.alert' BEGIN SELECT RAISE(ABORT, 'disk unavailable'); END");
  try {
    let starts = 0;
    await withTaskOwner(s.store, s.id, () => {
      if (claimNativeAssignment(s, s.id).ok) starts += 1;
      return Promise.resolve(ok(undefined));
    });
    expect(starts).toBe(0);
    const row = rowOf(s);
    expect(row.ownerRevision).toBeUndefined();
    expect(row.ownerToken).toBeUndefined();
    expect(s.seen).toHaveLength(0);
  } finally { raw.close(); }
});

it('preserves a committed stop before native dispatch while allowing authoritative user control writes', async () => {
  const s = setup();
  await withTaskOwner(s.store, s.id, () => {
    const claim = assignment(s);
    const row = rowOf(s);
    expect(requestTaskStop(s, row, 'stop now', 'user').ok).toBe(true);
    expect(nativeSessionAuthority(s.store, s.id).ok).toBe(false);
    claim.retired();
    return Promise.resolve(ok(undefined));
  });
  expect(s.store.task(s.id)).toMatchObject({ value: { stopReason: 'stop now' } });
});

it('joins an already-started predecessor retirement before releasing the owner', async () => {
  const s = setup();
  const pending = Promise.withResolvers<undefined>();
  let complete: () => void = () => undefined;
  let ended = false;
  const running = withTaskOwner(s.store, s.id, () => {
    const claim = assignment(s);
    claim.closing();
    complete = claim.retired;
    pending.resolve(undefined);
    return Promise.resolve(ok('successor finished'));
  });
  void running.then(() => { ended = true; });
  await pending.promise;
  expect(ended).toBe(false);
  complete();
  expect(await running).toEqual(ok('successor finished'));
  const row = rowOf(s);
  expect(row.ownerToken).toBeUndefined();
});

it('prevents a losing independent store from overwriting the winning task after failed admission', async () => {
  const path = join(await tempDir(), 'owner-contention.sqlite');
  const s = setup(path);
  const other = freshStore(path);
  const gate = Promise.withResolvers<undefined>();
  try {
    const losing = withTaskOwner(other, s.id, async () => {
      await gate.promise;
      expect(other.updateTask(s.id, { lastAction: 'pre-admission loser' }).ok).toBe(false);
      expect(claimNativeAssignment({ store: other, bus: s.bus }, s.id).ok).toBe(false);
      expect(other.updateTask(s.id, { state: 'running', workerId: 'loser', lastAction: 'loser begin' }).ok).toBe(false);
      expect(other.writeRowEvent({ kind: 'task', id: s.id, patch: { state: 'failed', summary: 'loser announce' } }, { type: 'task.failed', taskId: s.id, message: 'loser announce', at: Date.now(), repo: '/r' }, s.bus.inject).ok).toBe(false);
      return ok(undefined);
    });
    await withTaskOwner(s.store, s.id, async () => {
      const winner = assignment(s);
      expect(s.store.updateTask(s.id, { state: 'running', workerId: 'winner', lastAction: 'winner progress' }).ok).toBe(true);
      gate.resolve(undefined);
      await losing;
      const row = rowOf(s, other);
      expect(row).toMatchObject({ state: 'running', workerId: 'winner', lastAction: 'winner progress', ownerRevision: 1 });
      expect(s.seen.filter((event) => event.type === 'task.failed')).toHaveLength(0);
      winner.retired();
      return ok(undefined);
    });
  } finally { gate.resolve(undefined); other.close(); }
});

it('binds shared watcher callbacks to their original generation instead of a successor context', async () => {
  const s = setup();
  let obsolete: () => void = () => undefined;
  let writes = 0;
  await capturedAssignment(s, () => {
    obsolete = bindTaskOwner(() => { writes += 1; s.store.updateTask(s.id, { lastAction: 'obsolete watcher' }); });
  });
  await withTaskOwner(s.store, s.id, () => {
    const successor = assignment(s);
    obsolete();
    expect(writes).toBe(0);
    successor.retired();
    return Promise.resolve(ok(undefined));
  });
});

it('holds a retired assignment callback even while its original task runner remains current', async () => {
  const s = setup();
  await withTaskOwner(s.store, s.id, () => {
    const prior = assignment(s);
    let writes = 0;
    const progress = bindTaskOwner(() => { writes += 1; s.store.updateTask(s.id, { checks: 'obsolete' }); }, prior.check);
    prior.retired();
    const next = assignment(s);
    progress();
    expect(writes).toBe(0);
    return finishedAssignment(next);
  });
});

it('retains durable ownership when the retirement event cannot commit', async () => {
  const path = join(await tempDir(), 'owner-release-failure.sqlite');
  const s = setup(path);
  const raw = openDb(path);
  try {
    const finished = await withTaskOwner(s.store, s.id, () => {
      const claim = assignment(s);
      raw.exec("CREATE TRIGGER reject_release BEFORE INSERT ON events WHEN json_extract(NEW.body, '$.detail') = 'Native execution owner retired.' BEGIN SELECT RAISE(ABORT, 'disk unavailable'); END");
      claim.retired();
      return Promise.resolve(ok(undefined));
    });
    expect(finished.ok).toBe(false);
    const row = rowOf(s);
    expect(typeof row.ownerToken).toBe('string');
    expect(row.ownerRevision).toBe(1);
    expect(s.seen.filter((event) => event.type === 'task.alert')).toHaveLength(1);
    let starts = 0;
    expect((await attemptedStart(s, () => { starts += 1; })).ok).toBe(false);
    expect(starts).toBe(0);
  } finally { raw.close(); }
});

it('admits a new native assignment only after the exact predecessor retirement proof', async () => {
  const s = setup();
  expect((await withTaskOwner(s.store, s.id, () => {
    const prior = assignment(s);
    expect(claimNativeAssignment(s, s.id).ok).toBe(false);
    prior.closing();
    expect(claimNativeAssignment(s, s.id).ok).toBe(false);
    prior.retired();
    return finishedAssignment(assignment(s));
  })).ok).toBe(true);
});

/** A claim left behind by a run that ended before its assignment retired, one leg recorded per count of startup attempts. */
const leftClaim = async (s: ReturnType<typeof setup>, attempts: readonly number[]) => {
  const legs: ReturnType<typeof assignment>[] = [];
  await attemptedStart(s, () => {
    for (const count of attempts) {
      const owner = { profile: '/private/profile', workerHome: null, owner: { launchId: randomUUID(), pid: 601, origin: { pid: 600, start: 42 }, generation: 'g' }, environmentId: 'env', threadId: 'thread' };
      legs.at(-1)?.retired();
      const leg = assignment(s, { workerId: 'worker', leg: `leg-${String(legs.length)}`, runtime: { version: '1', sha256: 'a'.repeat(64) } });
      for (let n = 0; n < count; n += 1) {
        const begun = leg.evidence?.begin('request');
        if (begun?.ok !== true) throw new Error('no startup intent');
        expect(leg.evidence?.observed(begun.value, owner).ok).toBe(true);
      }
      legs.push(leg);
    }
  });
  return legs;
};

it('gives back a claim whose record proves no start, and a run still holding it can then start nothing', async () => {
  const s = setup();
  const [leg] = await leftClaim(s, [0]);
  expect(releaseUnstarted(s, rowOf(s)).ownerToken).toBe('');
  expect(rowOf(s).ownerToken).toBeUndefined();
  expect(leg?.evidence?.begin('late').ok).toBe(false);
  expect(leg?.check().ok).toBe(false);
  expect(releaseUnstarted(s, rowOf(s))).toEqual(rowOf(s));
});

it.each([
  ['a start was attempted', [1], null],
  ['an earlier assignment of the claim started', [1, 0], null],
  ['a replaced record', [0], '{}'],
  ['an unreadable record', [0], 'not json'],
] as const)('keeps a claim held where its record is %s', async (_why, attempts, body) => {
  const s = setup();
  await leftClaim(s, attempts);
  const key = s.seen.flatMap((e) => (e.type === 'task.alert' && e.why !== undefined ? [e.why] : []))[0] ?? '';
  if (body !== null) expect(s.store.keepReceipt({ key, repo: '/r', head: '', tree: '', name: 'native-assignment', at: 1, body }).ok).toBe(true);
  const held = rowOf(s);
  expect(releaseUnstarted(s, held)).toEqual(held);
  expect(rowOf(s).ownerToken).toBe(held.ownerToken);
});

it('keeps a claim held where no assignment was ever recorded, or the claim is another’s by now', async () => {
  const s = setup();
  await attemptedStart(s, () => { assignment(s); });
  expect(releaseUnstarted(s, rowOf(s)).ownerToken).not.toBe('');
  const t = setup();
  await leftClaim(t, [0]);
  const stale = rowOf(t);
  expect(t.store.updateTask(t.id, { ownerRevision: 2, ownerToken: 'successor' }).ok).toBe(true);
  expect(releaseUnstarted(t, stale)).toEqual(stale);
  expect(rowOf(t).ownerToken).toBe('successor');
});
