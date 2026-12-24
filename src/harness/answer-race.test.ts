// S3 (b): an answer consumed once, whoever races for it. A permission card is held by one daemon and answered from its
// doors — here the repo it was raised in and another repo's, as a card crosses to every client (`ask.ts alsoAnswers`).
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createBus, type Stamped } from '../core/events.js';
import type { WorkerRef } from '../workers/adapter.js';
import { tempDir } from '../workers/fixture.js';
import { createAsker, repoAsker, type Answers } from './ask.js';
import { freshStore, shellReq } from './fixture.js';
import { permissionGate } from './permissions.js';

const store = async (name: string): Promise<{ readonly path: string; readonly open: () => ReturnType<typeof freshStore> }> => {
  const path = join(await tempDir(), name);
  return { path, open: () => freshStore(path) };
};

describe('one permission card answered by two doors at once', () => {
  const ref: WorkerRef = { workerId: 'w1', taskId: '1', mode: 'implement' };
  const push = shellReq('git push origin main');

  it.each([['always', 'always'], ['always', 'deny'], ['deny', 'always']] as const)('reaches the worker as one decision, with one grant at most (%s, %s)', async (first, second) => {
    const db = await store('answers.sqlite'), kept = db.open(), bus = createBus(), seen: Stamped[] = [];
    bus.subscribe((e) => { seen.push(e); });
    const daemon = { asker: createAsker(bus), askers: new Set<Answers>() };
    const [here, there] = ['/repos/a', '/repos/b'].map((repo) => repoAsker(bus, daemon, repo, repo).asker);
    if (here === undefined || there === undefined) throw new Error('no doors');
    const raised = new Promise<string>((resolve) => { bus.subscribe((e) => { if (e.type === 'question.asked') resolve(e.questionId); }); });
    try {
      const decided = permissionGate({ store: kept, bus, asker: here, profile: () => 'manual', repo: '/repos/a', now: () => 1 })(ref, push);
      const id = await raised;
      const doors = await Promise.all([{ door: here, word: first }, { door: there, word: second }].map(async ({ door, word }) => { await Promise.resolve(); return door.answer(id, word, 'owner'); }));
      expect(await decided).toBe(first);
      // The same words again are taken as said, as a reconnect resends them; other words are refused. Neither acts.
      expect(doors).toEqual([true, first === second]);
      expect(seen.filter((e) => e.type === 'question.answered')).toHaveLength(1);
      expect(seen.filter((e) => e.type === 'permission.decision')).toHaveLength(1);
      expect(there.closed(id)).toMatchObject({ why: `it was already answered: ${first}` });
      const grants = db.open();
      try { expect(grants.grants('/repos/a')).toMatchObject({ ok: true, value: { length: Number(first === 'always') } }); } finally { grants.close(); }
    } finally { kept.close(); }
  });
});

describe('a card listed in every repo', () => {
  it('names its folder, a repo or not, and none where it is the machine\'s own', () => {
    const bus = createBus(), daemon = { asker: createAsker(bus), askers: new Set<Answers>() }, stamps: (string | undefined)[] = [];
    bus.subscribe((e) => { if (e.type === 'question.asked') stamps.push(e.repo); });
    const a = repoAsker(bus, daemon, '/a', '/a'), bare = repoAsker(bus, daemon, '', '/b'), c = repoAsker(bus, daemon, '/c', '/c');
    for (const at of [a, bare, c]) void at.asker.ask('run it?', ['y', 'n']);
    void daemon.asker.ask('sign in again?', ['y', 'n']);
    expect(new Set(a.asker.pending().map((q) => q.repo))).toEqual(new Set(['/a', '/b', '/c', undefined]));
    expect(bare.asker.pending().map((q) => q.repo)).toEqual(['/b', undefined]);
    // Each chat is told of its own folder's cards and the machine's, and of no other repo's.
    expect(a.asker.here().map((q) => q.repo)).toEqual(['/a', undefined]);
    expect(bare.asker.here().map((q) => q.repo)).toEqual(['/b', undefined]);
    // The bare folder's asker is the machine's as that attachment holds it (`shadow.ts stop`); a repo's never is.
    expect([bare.machine === bare.asker, a.machine === a.asker]).toEqual([true, false]);
    // The 17-job matrix: the bare folder's card reached every window unnamed. Each card's event says its folder.
    expect(stamps).toEqual(['/a', '/b', '/c', undefined]);
  });
});
