// S3 (b): an answer consumed once, whoever races for it. A permission card is held by one daemon and answered from its
// doors — here the repo it was raised in and another repo's, as a card crosses to every client (`ask.ts alsoAnswers`).
// An `/override` is the owner's approval kept in the store: check both independent handles and independent runtimes.
import { describe, expect, it, onTestFinished } from 'vitest';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { createBus, type Stamped } from '../core/events.js';
import { createCurator } from '../memory/curator.js';
import type { WorkerRef } from '../workers/adapter.js';
import { tempDir } from '../workers/fixture.js';
import { createAsker, repoAsker, type Answers } from './ask.js';
import { freshStore, shellReq } from './fixture.js';
import { mayBriefy } from './own-delivery.js';
import { permissionGate } from './permissions.js';

const store = async (name: string): Promise<{ readonly path: string; readonly open: () => ReturnType<typeof freshStore> }> => {
  const path = join(await tempDir(), name);
  return { path, open: () => freshStore(path) };
};

const approveMerge = (open: () => ReturnType<typeof freshStore>, why: string): number => {
  const owner = open();
  try {
    const rule = createCurator(owner, createBus(), '/repo').propose({ text: 'ask me before merge to main', kind: 'rule', tags: [], source: 'turn:t1' });
    if (!rule.ok) throw new Error(rule.error);
    expect(owner.overridden(rule.value.id, 1, why)).toEqual({ ok: true, value: 1 });
    return rule.value.id;
  } finally { owner.close(); }
};

// A real second runtime opens the production store, then waits on IPC before entering the production gate.
const consumerProgram = `
import { openStore } from ${JSON.stringify(new URL('../memory/store.ts', import.meta.url).href)};
import { mayBriefy } from ${JSON.stringify(new URL('./judge.ts', import.meta.url).href)};
const opened = openStore(process.argv[1]);
if (!opened.ok) throw opened.error;
const store = opened.value;
process.once('message', async (message) => {
  if (message !== 'consume') throw new Error('unexpected barrier message');
  try {
    const result = await mayBriefy({ store }, 'merge', 'briefy/t4 into main');
    store.close();
    process.send({ type: 'result', pid: process.pid, ok: result.ok, error: result.ok ? '' : result.error }, () => process.disconnect());
  } catch (cause) { store.close(); throw cause; }
});
process.send({ type: 'ready', pid: process.pid });
`;
const consumerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), pid: z.number() }),
  z.object({ type: z.literal('result'), pid: z.number(), ok: z.boolean(), error: z.string() }),
]);
type Consumed = Extract<z.infer<typeof consumerMessage>, { type: 'result' }>;
const processConsumer = (path: string) => {
  const ready = Promise.withResolvers<number>(), result = Promise.withResolvers<Consumed>();
  const exited = Promise.withResolvers<undefined>();
  const child = spawn(process.execPath, ['-e', consumerProgram, path], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let errorText = '', consumed: Consumed | null = null;
  // Both promises are still awaited below; attach handlers now so an early process error cannot be unhandled.
  void ready.promise.catch(() => undefined); void result.promise.catch(() => undefined);
  const failed = (cause: Error): void => { ready.reject(cause); result.reject(cause); };
  child.stderr?.on('data', (chunk: Buffer) => { errorText += chunk.toString(); });
  child.on('error', failed);
  child.on('message', (message) => {
    const parsed = consumerMessage.safeParse(message);
    if (!parsed.success) { failed(new Error('invalid consumer IPC message')); return; }
    if (parsed.data.type === 'ready') ready.resolve(parsed.data.pid);
    else consumed = parsed.data;
  });
  child.once('close', (code, signal) => {
    if (code === 0 && consumed !== null) result.resolve(consumed);
    else failed(new Error(`approval consumer exited ${String(code)}/${String(signal)}: ${errorText}`));
    exited.resolve(undefined);
  });
  return {
    ready: ready.promise, result: result.promise,
    consume: () => child.send('consume', (error) => { if (error !== null) failed(error); }),
    close: async (): Promise<void> => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited.promise; },
  };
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
    // The bare folder's asker is the machine's as that attachment holds it (`shadow.ts stop`); a repo's never is.
    expect([bare.machine === bare.asker, a.machine === a.asker]).toEqual([true, false]);
    // The 17-job matrix: the bare folder's card reached every window unnamed. Each card's event says its folder.
    expect(stamps).toEqual(['/a', '/b', '/c', undefined]);
  });
});

describe('one pending /override consumed by two daemons at once', () => {
  it('lets exactly one act through and leaves the rule asking for the other', async () => {
    const db = await store('override.sqlite');
    approveMerge(db.open, 'this one merge is fine');
    const daemons = [db.open(), db.open()];
    let merged = 0;
    try {
      const said = await Promise.all(daemons.map(async (s) => {
        const may = await mayBriefy({ store: s }, 'merge', 'briefy/t4 into main');
        if (may.ok) merged += 1;
        return may;
      }));
      expect(merged).toBe(1);
      expect(said.filter((r) => !r.ok && r.error.includes('your rule says to ask first'))).toHaveLength(1);
      // Spent: a third act asks again.
      expect((await mayBriefy({ store: daemons[0] ?? db.open() }, 'merge', 'briefy/t4 into main')).ok).toBe(false);
    } finally { for (const s of daemons) s.close(); }
  });

  it('consumes one approval across two independently opened processes and keeps it spent after reopen', async () => {
    const db = await store('process-override.sqlite');
    const ruleId = approveMerge(db.open, 'one process may merge');
    const consumers = [processConsumer(db.path), processConsumer(db.path)];
    const close = async (): Promise<void> => { await Promise.all(consumers.map((child) => child.close())); };
    onTestFinished(close);
    try {
      const pids = await Promise.all(consumers.map((child) => child.ready));
      expect(new Set(pids).size).toBe(2);
      expect(pids).not.toContain(process.pid);
      // Both stores are open before either consumer is released; no sleep determines the winner.
      for (const child of consumers) child.consume();
      const results = await Promise.all(consumers.map((child) => child.result));
      expect(results.map((result) => result.pid).sort()).toEqual([...pids].sort());
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok && result.error.includes('your rule says to ask first'))).toHaveLength(1);
      const reopened = db.open();
      try {
        expect(reopened.consumeOverride(ruleId)).toEqual({ ok: true, value: false });
        expect((await mayBriefy({ store: reopened }, 'merge', 'briefy/t4 into main')).ok).toBe(false);
      } finally { reopened.close(); }
    } finally { await close(); }
  });

});
