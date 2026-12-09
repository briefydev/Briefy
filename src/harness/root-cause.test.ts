// Front-door E5: on 2026-10-27 one failure repeated on several tasks — a probe that did not load, a spec refusal — and
// each was patched where it landed until a person read the trail. The second task to fail on one signature files one
// task for its cause.
import { describe, expect, it, vi } from 'vitest';
import { held, recordedHarness } from './fixture.js';
import { attributionOf, claimIncident, claimsOf, createRootCause, markOf, signaturesOf } from './root-cause.js';
import type { Stamped } from '../core/events.js';
import { NATIVE_REFUSED, nativeUnread, OWN_FAULT } from '../core/words.js';
import { forRepo } from '../memory/store-repo.js';
import { err } from '../core/result.js';
import { fileHeal } from './main-watch.js';
import * as logging from '../core/log.js';

const failed = (taskId: string, message: string): Stamped => ({ type: 'task.failed', taskId, message, seq: 1, at: 0, repo: '' });
const sentBack = (taskId: string, why?: string): Stamped => ({ type: 'task.alert', taskId, kind: 'queue-out', detail: 'sent back', ...(why === undefined ? {} : { why }), seq: 1, at: 0, repo: '' });
const STOP = 'the turn ran past its 15-minute limit and stopped there — what it changed is still in its worktree';
const PROBE = (file: string, n: number): string => `held: test unresolved — ${file}: inconclusive — the run alone did not load — it said last: ${String(n)}| const x`;

describe('what makes two failures one', () => {
  it.each([
    { error: 'AssertionError: shared failure', suffix: '' },
    { error: 'Error: Test timed out in 5000ms', suffix: ' > keeps its word' },
  ])('preserves single-header signatures and legacy marks for $error', async ({ error, suffix }) => {
    const h = recordedHarness();
    const evidence = (file: string): string => `FAIL src/${file}.test.ts > keeps its word\n${error}\n ❯ setup src/setup.ts:8:1`;
    const signature = signaturesOf(sentBack('21', evidence('a')))[0] ?? '';
    expect(signature).toBe(`red in the merge queue: src/a.test.ts${suffix}`);
    const legacy = h.store.addGoal(`Repair (${markOf(`red in the merge queue: src/a.test.ts${suffix}`)})`);
    if (!legacy.ok) throw legacy.error;
    const file = vi.fn().mockResolvedValue('independent repair');
    expect(await claimIncident({ ...h, file }, { signature, line: 'Repair after restart' })).toEqual({ kind: 'reused', work: 'goal', id: legacy.value });
    const independent = signaturesOf(sentBack('25', evidence('b')))[0] ?? '';
    expect(await claimIncident({ ...h, file }, { signature: independent, line: 'Repair another incident' })).toMatchObject({ kind: 'filed', answer: 'independent repair' });
    expect(file).toHaveBeenCalledTimes(1);
  });

  it('reads a send-back by the test files it names, and a failure by its words without paths, numbers or ids', () => {
    expect(signaturesOf(sentBack('7', ' FAIL  src/a.test.ts > adds\nAssertionError: expected 2 to be 3'))).toEqual(['red in the merge queue: src/a.test.ts']);
    expect(signaturesOf(failed('7', PROBE('src/drive/drive.test.ts', 19)))).toEqual(signaturesOf(failed('9', PROBE('src/harness/modes.test.ts', 102))));
    expect(signaturesOf(failed('7', 'killed by you'))).toEqual([]);
    expect(signaturesOf(sentBack('7'))).toEqual([]);
    // g185 (2026-10-28): filed to find "the root cause" of two tasks the native Codex door would not start for its usage.
    expect(signaturesOf(failed('2399', NATIVE_REFUSED.usage))).toEqual([]);
    expect(signaturesOf(failed('policy-held', `${NATIVE_REFUSED.authority} Current policy prevents executor dispatch.`))).toEqual([]);
    expect(signaturesOf(failed('2400', `${NATIVE_REFUSED.reached}80% has been reached. Change or switch it off in Settings to continue, or wait for the reset.`))).toEqual([]);
    // The opted-in stop's refusal carries the vendor's failed-read reason after its fixed start: still a refusal, never a cause.
    expect(signaturesOf(failed('3604', nativeUnread('error sending request for url (https://chatgpt.com/backend-api/wham/usage)')))).toEqual([]);
    // g3 of the third walk (2026-11-28): filed in a user's repo for four reviews that failed on an error of Briefy's own.
    expect(signaturesOf(failed('27', `${OWN_FAULT}protected goal requirements exceed the worker brief budget`))).toEqual([]);
    // g209 (2026-10-28): the same 15-minute stop, told again with what followed it, filed a second cause beside g208.
    expect(signaturesOf(failed('2626', `${STOP}; no checkpoint came: ${STOP}`))).toEqual(signaturesOf(failed('2624', STOP)));
  });
});

describe('shared failure attribution', () => {
  it('keeps service and vendor holds, base reds and change failures separate without losing their own words', () => {
    const message = 'AssertionError: expected 2 to be 3';
    const evidence = { kind: 'based', file: 'src/a.test.ts', base: 'abc1234', run: 'test a', cases: { head: ['adds'], base: ['adds'] } } as const;
    expect(attributionOf({ message, evidence })).toMatchObject({ kind: 'base', message, evidence });
    expect(attributionOf({ message, mainRepair: '84' })).toMatchObject({ kind: 'base', message, mainRepair: '84' });
    expect(attributionOf({ message, mainRepair: ' ' })).toMatchObject({ kind: 'unknown', message });
    expect(attributionOf({ message, evidence: { ...evidence, cases: { head: ['adds'], base: ['adds', 'removes'] } } })).toMatchObject({ kind: 'base', message });
    expect(attributionOf({ message, evidence: { ...evidence, cases: { head: ['adds', 'removes'], base: ['adds'] } } })).toMatchObject({ kind: 'change', message });
    expect(attributionOf({ message, evidence: { ...evidence, cases: { head: ['removes'], base: ['adds'] } } })).toMatchObject({ kind: 'change', message });
    const startup = { kind: 'startup', file: 'tests', base: evidence.base, error: 'SyntaxError: invalid setup' } as const;
    expect(attributionOf({ message: startup.error, evidence: startup })).toMatchObject({ kind: 'base', message: startup.error });
    expect(attributionOf({ message: startup.error, evidence: { ...startup, kind: 'startup-regression' } })).toMatchObject({ kind: 'change', message: startup.error });
    expect(attributionOf({ message, evidence: { kind: 'reachable', file: evidence.file, hits: ['src/a.ts:7'], why: message } })).toMatchObject({ kind: 'change', message });
    expect(attributionOf({ message, evidence: { kind: 'inconclusive', file: evidence.file, why: 'base unavailable' } })).toMatchObject({ kind: 'unknown', message });
    const wait = { kind: 'vendor', on: 'worker', wake: 'clock' } as const;
    expect(attributionOf({ message: 'signed out', incident: 'worker sign-in', wait })).toMatchObject({ kind: 'outside', signature: 'worker sign-in', wait });
    expect(attributionOf({ message: 'download timed out', classification: { infrastructure: true } })).toMatchObject({ kind: 'outside', message: 'download timed out' });
    expect(attributionOf({ message, classification: { infrastructure: false } })).toMatchObject({ kind: 'unknown' });
    expect(attributionOf({ message: 'download /service/a failed with HTTP 502' }).signature).not.toBe(attributionOf({ message: 'download /service/b failed with HTTP 503' }).signature);
    expect(attributionOf({ message, evidence }).signature).not.toBe(attributionOf({ message, evidence: { ...evidence, file: 'src/b.test.ts' } }).signature);
  });
});

describe('one claim for an incident', () => {
  it('reuses an unmarked main repair across affected files and a restarted root-cause filer', async () => {
    const h = recordedHarness();
    const evidence = 'FAIL src/a.test.ts\nFAIL src/b.test.ts\nFAIL src/c.test.ts\nError: shared setup crashed\n ❯ setup src/setup.ts:8:1';
    const repairs = fileHeal({ ...h, cwd: '.', start: () => undefined }, {
      branch: 'main', sha: 'a'.repeat(40), subject: 'setup', red: [{ name: 'test', evidence, alone: { files: ['src/a.test.ts'], run: 'bun test' } }],
    });
    const task = h.store.task(repairs?.get('src/a.test.ts') ?? '');
    if (!task.ok || task.value === null) throw new Error('missing main repair');
    // A repair filed by an older daemon has evidence but no incident mark.
    h.store.updateTask(task.value.id, { brief: `## Task\n${task.value.brief.replace(/\(root-cause:[0-9a-f]{8}\)/gu, '')}` });
    const file = vi.fn().mockResolvedValue('unexpected duplicate');
    const roots = createRootCause({ ...h, file });
    for (const taskId of ['21', '25']) h.bus.emit({ type: 'task.alert', taskId, kind: 'queue-out', detail: 'red', why: evidence });
    roots.stop();
    const signature = signaturesOf(sentBack('27', evidence))[0] ?? '';
    expect(await claimIncident({ ...h, file }, { signature, line: 'repair after restart' })).toEqual({ kind: 'reused', work: 'task', id: task.value.id });
    expect(file).not.toHaveBeenCalled();
  });

  it.each([{ signature: '', line: 'repair' }, { signature: 'setup', line: '  ' }])('refuses an empty incident boundary: %j', async (incident) => {
    const h = recordedHarness();
    const file = vi.fn().mockResolvedValue('invalid repair');
    expect(await claimIncident({ ...h, file }, incident)).toMatchObject({ kind: 'unavailable', why: 'An incident needs a signature and a repair request' });
    expect(file).not.toHaveBeenCalled();
  });

  it('files once for the six red files behind g249–g254, across callers and a restart before the filing answers', async () => {
    const h = recordedHarness();
    const filing = held('→ implement #9');
    const incident = 'test runner cannot load its shared setup';
    const claimed = claimsOf(h);
    const first = claimIncident({ store: h.store, bus: h.bus, claimed, file: filing.call }, { signature: incident, line: 'Repair the shared setup' });
    const concurrent = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((file) =>
      claimIncident({ store: h.store, bus: h.bus, claimed, file: filing.call }, { signature: incident, line: `Repair src/${file}.test.ts` })));
    expect(concurrent.map((c) => c.kind)).toEqual(Array.from({ length: 6 }, () => 'claimed'));
    // New daemon, no in-memory claims and no repair task/goal row yet.
    expect(await claimIncident({ store: h.store, bus: h.bus, file: filing.call }, { signature: incident, line: 'Repair after restart' })).toMatchObject({ kind: 'claimed' });
    expect(filing.calls()).toBe(1);
    filing.land();
    expect(await first).toMatchObject({ kind: 'filed', answer: '→ implement #9' });
    expect(h.seen.flatMap((e) => e.type === 'task.alert' && e.kind === 'declared' ? [e.detail] : [])).toContain('→ implement #9');
  });

  it('reuses a matching open goal or formatted repair task, but gives an independent cause its own claim', async () => {
    const h = recordedHarness();
    const signature = 'failed: shared setup cannot load the runner';
    const goal = h.store.addGoal(`Repair (${markOf(signature)}) the shared setup`);
    if (!goal.ok) throw goal.error;
    const other = 'failed: database migration rejects duplicate rows';
    const task = h.store.addTask('## Task\nFix why the database migration rejects duplicate rows', 'implement');
    if (!task.ok) throw task.error;
    const filing = held('new repair');
    const options = { store: h.store, bus: h.bus, file: filing.call };
    expect(await claimIncident(options, { signature, line: 'setup repair' })).toMatchObject({ kind: 'reused', work: 'goal', id: goal.value });
    expect(await claimIncident(options, { signature: other, line: 'migration repair' })).toMatchObject({ kind: 'reused', work: 'task', id: task.value });
    const independent = claimIncident(options, { signature: 'failed: schema has an unexpected column', line: 'schema repair' });
    expect(filing.calls()).toBe(1);
    filing.land();
    expect(await independent).toMatchObject({ kind: 'filed', answer: 'new repair' });
  });

  it.each([false, true])('recovers a rejected filing with a durable, exclusive retry (restart: %s)', async (restart) => {
    const h = recordedHarness();
    let calls = 0;
    const file = (): Promise<string> => { calls += 1; return Promise.reject(new Error('filing disconnected')); };
    const signature = 'failed: common setup cannot load the runner';
    const claimed = claimsOf(h);
    expect(await claimIncident({ store: { ...h.store, findRequest: () => err(new Error('store unreadable')) }, bus: h.bus, file }, { signature, line: 'repair' })).toMatchObject({ kind: 'unavailable', why: 'store unreadable' });
    expect(calls).toBe(0);
    expect(await claimIncident({ store: h.store, bus: h.bus, claimed, file }, { signature, line: 'repair' })).toMatchObject({ kind: 'unavailable', why: 'filing disconnected' });
    expect(calls).toBe(1);
    expect(h.store.findRequest('', `incident:${markOf(signature)}`)).toMatchObject({ ok: true, value: { answer: JSON.stringify(err('filing disconnected')) } });
    expect(h.seen.flatMap((e) => e.type === 'task.alert' ? [e.detail] : [])).toContain('Repair filing failed; retry available: filing disconnected');
    expect(await claimIncident({ store: h.store, bus: h.bus, claimed, file }, { signature, line: 'second rejected attempt' })).toMatchObject({ kind: 'unavailable', why: 'filing disconnected' });
    expect(calls).toBe(2);
    const filing = held('→ implement #10');
    const options = { store: h.store, bus: h.bus, file: filing.call, claimed: restart ? new Set<string>() : claimed };
    const retry = claimIncident(options, { signature, line: 'repair again' });
    expect(filing.calls()).toBe(1);
    expect(await claimIncident({ ...options, claimed: new Set<string>() }, { signature, line: 'competing retry' })).toMatchObject({ kind: 'claimed' });
    filing.land();
    expect(await retry).toMatchObject({ kind: 'filed', answer: '→ implement #10' });
    expect(await claimIncident({ ...options, claimed: new Set<string>() }, { signature, line: 'after retry' })).toMatchObject({ kind: 'claimed' });
    expect(filing.calls()).toBe(1);
  });

  it('keeps a repair created before a lost answer reserved across repositories and restarts', async () => {
    const h = recordedHarness();
    const signature = 'shared setup cannot load the runner';
    const store = forRepo(h.store, '/r/a');
    let calls = 0;
    let repair = '';
    const file = (line: string): Promise<string> => {
      calls += 1;
      const goal = store.addGoal(line);
      if (!goal.ok) throw goal.error;
      repair = goal.value;
      return Promise.reject(new Error('answer lost after filing'));
    };
    const options = { store, bus: h.bus, file, claimed: claimsOf(h) };
    const incident = { signature, line: 'Repair setup' };
    expect(await claimIncident(options, incident)).toMatchObject({ kind: 'reused', work: 'goal', id: repair });
    const elsewhere = { ...options, store: forRepo(h.store, '/r/b') };
    expect(await claimIncident(elsewhere, incident)).toMatchObject({ kind: 'claimed' });
    expect(await claimIncident({ ...elsewhere, claimed: new Set<string>() }, incident)).toMatchObject({ kind: 'claimed' });
    expect(await claimIncident({ ...options, claimed: new Set<string>() }, { signature, line: 'Repair setup again' })).toMatchObject({ kind: 'reused', work: 'goal', id: repair });
    expect(calls).toBe(1);
  });

  it('keeps an uncertain claim when its rejection cannot be persisted', async () => {
    const h = recordedHarness();
    let calls = 0;
    const options = {
      store: { ...h.store, answerRequest: () => err(new Error('store read-only')) },
      bus: h.bus,
      claimed: claimsOf(h),
      file: (): Promise<string> => { calls += 1; return Promise.reject(new Error('filing failed')); },
    };
    const incident = { signature: 'runner setup crashed', line: 'repair setup' };
    expect(await claimIncident(options, incident)).toMatchObject({ kind: 'unavailable', why: 'filing failed; could not record rejection: store read-only' });
    expect(await claimIncident(options, incident)).toMatchObject({ kind: 'claimed' });
    expect(await claimIncident({ ...options, claimed: new Set<string>() }, incident)).toMatchObject({ kind: 'claimed' });
    expect(calls).toBe(1);
  });

  it('does not file when a competing caller wins the insert after the initial read', async () => {
    const h = recordedHarness();
    const filing = held('must not file');
    const store = { ...h.store, takeRequest: (repo: string, ref: string) => h.store.takeRequest(repo, ref, 'another caller owns this incident') };
    expect(await claimIncident({ store, bus: h.bus, file: filing.call }, { signature: 'runner setup crashed', line: 'repair setup' })).toMatchObject({ kind: 'claimed' });
    expect(filing.calls()).toBe(0);
  });
});

describe('a root-cause task for a failure that repeats', () => {
  it('files one repair for six files sharing an error and preserves an independent error in the same run', () => {
    // g249–g254: filing by red filename gave one incident six root-cause goals.
    const h = recordedHarness();
    const repairs: string[] = [];
    const roots = createRootCause({ store: h.store, bus: h.bus, repo: '', file: (line) => {
      repairs.push(line);
      return Promise.resolve('setup repair filed');
    } });
    const shared = ['a', 'b', 'c', 'd', 'e', 'f'].map((file) => ` FAIL  src/${file}.test.ts`).join('\n');
    const why = `${shared}\nError: setup crashed\n ❯ setup src/setup.ts:8:1\n FAIL  src/a.test.ts\nAssertionError: expected false to be true`;
    for (const taskId of ['21', '25']) h.bus.emit({ type: 'task.alert', taskId, kind: 'queue-out', detail: 'red', why });
    expect(repairs).toHaveLength(2);
    expect(repairs.filter((line) => line.includes('red in the merge queue: Error: setup crashed'))).toHaveLength(1);
    expect(repairs.filter((line) => line.includes('red in the merge queue: src/a.test.ts'))).toHaveLength(1);
    roots.stop();
  });

  it.each(['tasks', 'goals', 'filing'])('logs a rejected %s read or filing and can file on a later ending', async (source) => {
    const h = recordedHarness();
    const report = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    const file = vi.fn<(line: string) => Promise<string>>().mockResolvedValue('#9');
    const roots = createRootCause({ store: h.store, bus: h.bus, repo: '', file });
    const error = new Error(`${source} unavailable`);
    try {
      h.bus.emit({ type: 'task.failed', taskId: '21', message: STOP });
      const tasks = vi.spyOn(h.store, 'tasks');
      const goals = vi.spyOn(h.store, 'goals');
      if (source === 'tasks') tasks.mockReturnValueOnce(err(error));
      if (source === 'goals') goals.mockReturnValueOnce(err(error));
      if (source === 'filing') file.mockRejectedValueOnce(error);
      h.bus.emit({ type: 'task.failed', taskId: '25', message: STOP });
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(` — Error: ${source} unavailable`));
      expect(file).toHaveBeenCalledTimes(source === 'filing' ? 1 : 0);
      tasks.mockRestore();
      goals.mockRestore();
      h.bus.emit({ type: 'task.failed', taskId: '27', message: STOP });
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(file).toHaveBeenCalledTimes(source === 'filing' ? 2 : 1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(file.mock.calls.at(-1)?.[0]).toContain('of a failure that repeated on 2 tasks');
    } finally {
      roots.stop();
      vi.restoreAllMocks();
      h.store.close();
    }
  });

  it('files one task for its cause when a second task fails on it, with both pieces of evidence, and never twice', async () => {
    const h = recordedHarness();
    const filed: string[] = [];
    const roots = createRootCause({ store: h.store, bus: h.bus, repo: '', file: (line) => { filed.push(line); return Promise.resolve('→ implement #9'); } });
    h.bus.emit({ type: 'task.failed', taskId: '21', message: PROBE('src/harness/tester.test.ts', 6) });
    expect(filed).toEqual([]);
    h.bus.emit({ type: 'task.failed', taskId: '25', message: PROBE('src/drive/drive.test.ts', 19) });
    await Promise.resolve();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatch(/^Find and fix the root cause \(root-cause:[0-9a-f]{8}\) of a failure that repeated on 2 tasks/u);
    expect(filed[0]).toContain('#21: held: test unresolved — src/harness/tester.test.ts');
    expect(filed[0]).toContain('#25: held: test unresolved — src/drive/drive.test.ts');
    // A third task on it, and the same failure said again, file nothing more.
    h.bus.emit({ type: 'task.failed', taskId: '27', message: PROBE('src/harness/review.test.ts', 6) });
    h.bus.emit({ type: 'task.failed', taskId: '25', message: PROBE('src/drive/drive.test.ts', 19) });
    // Another failure, once, files nothing; nor does a failure you stopped, however often.
    h.bus.emit({ type: 'task.failed', taskId: '30', message: 'conflict: the spec keeper refused src/x.ts' });
    for (const id of ['31', '32']) h.bus.emit({ type: 'task.failed', taskId: id, message: 'killed by you' });
    expect(filed).toHaveLength(1);
    roots.stop();
  });

  it('files nothing for a failure that open work already quotes, and files it again once that work has merged', () => {
    // g208 and g209 (2026-10-28 18:41, 18:49) were filed for the stop g207 (18:40) quotes in its own line.
    const cover = (state: 'planning' | 'merged'): readonly string[] => {
      const h = recordedHarness();
      const goal = h.store.addGoal(`Make a vendor stall never fail a task: "${STOP}; no checkpoint came" (#2585 17:22, #2624 18:26)`);
      if (goal.ok && state === 'merged') h.store.updateGoal(goal.value, { state });
      const filed: string[] = [];
      const roots = createRootCause({ store: h.store, bus: h.bus, repo: '', file: (line) => { filed.push(line); return Promise.resolve('ok'); } });
      h.bus.emit({ type: 'task.failed', taskId: '2624', message: STOP.replace('15', '20') });
      h.bus.emit({ type: 'task.failed', taskId: '2626', message: `${STOP}; no checkpoint came: ${STOP}` });
      roots.stop();
      return filed;
    };
    expect(cover('planning')).toEqual([]);
    expect(cover('merged')).toHaveLength(1);
  });

  it('files nothing a restart would file again: the cause\'s task is marked in its brief', () => {
    const h = recordedHarness();
    const first: string[] = [];
    const once = createRootCause({ store: h.store, bus: h.bus, repo: '', file: (line) => { first.push(line); return Promise.resolve('ok'); } });
    for (const id of ['21', '25']) h.bus.emit({ type: 'task.failed', taskId: id, message: PROBE(`src/${id}.test.ts`, 1) });
    once.stop();
    h.store.addTask(first[0] ?? '', 'implement');
    const again: string[] = [];
    const restarted = createRootCause({ store: h.store, bus: h.bus, repo: '', file: (line) => { again.push(line); return Promise.resolve('ok'); } });
    h.bus.emit({ type: 'task.failed', taskId: '27', message: PROBE('src/27.test.ts', 1) });
    expect([first.length, again]).toEqual([1, []]);
    restarted.stop();
  });

  it('files one cause once across the repos one daemon serves, while the first filing is still on its way', () => {
    // g242 and g243 (2026-10-31 03:04, 3 s apart): one usage read failed twice in each of two repos, and each repo's
    // filer, reading only its own rows, filed root-cause:8a949a55 again before the other's goal row existed.
    const h = recordedHarness();
    const claimed = claimsOf(h);
    const filed: string[] = [];
    const READ = 'failed to fetch codex rate limits: error sending request for url (https://usage.example/backend-api/wham/usage)';
    const roots = ['/r/a', '/r/b'].map((repo) => createRootCause({ store: forRepo(h.store, repo), bus: h.bus.forRepo(repo), repo, claimed, file: (line) => { filed.push(line); return new Promise<string>(() => undefined); } }));
    for (const [repo, ids] of [['/r/a', ['3587', '3588']], ['/r/b', ['3593', '3594']]] as const) for (const taskId of ids) h.bus.forRepo(repo).emit({ type: 'task.failed', taskId, message: READ });
    expect(filed).toHaveLength(1);
    for (const r of roots) r.stop();
  });
});
