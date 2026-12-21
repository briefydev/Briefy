import { NO_CLOCK } from '../drive/clock.js';
import { describe, expect, it, vi } from 'vitest';
import type { DeviceGoals } from '../device/goals.js';
import { err, ok } from '../core/result.js';
import { deviceRun } from './device-run.js';
import { browseOnTask } from './browsers.js';
import { legProgress } from './task-fixture.js';
import { scriptedWorker } from '../evals/scripted.js';
import { rawSpawn } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import type { WorkerEvent } from '../workers/adapter.js';
import { createBus } from '../core/events.js';
import { freshStore } from './fixture.js';
import type { TaskRunnerOptions } from './legs.js';

type Finding = { readonly check: string; readonly ok: boolean; readonly why?: string };
const outcome = (findings: readonly Finding[]): ReturnType<DeviceGoals['do']> => Promise.resolve(ok({ done: findings.every((f) => f.ok), line: 'done', findings, cost: { usd: 0, turns: 2 }, thoughtMs: 1, ...NO_CLOCK, why: '' }));
const unused = (): Promise<ReturnType<typeof err<string>>> => Promise.resolve(err('unused'));
const goalsSaying = (calls: string[], findings: readonly Finding[]): DeviceGoals => ({ do: (goal, app) => { calls.push(`${goal} @ ${app ?? '-'}`); return outcome(findings); }, check: unused, read: unused });

describe('deviceRun', () => {
  it.each(['self', 'daemon'] as const)('checks on the leased session with usage relayed, or refuses before starting a %s worker without image tools', async (network) => {
    const store = freshStore(), bus = createBus();
    const sent: string[] = [], held: string[] = [], relayed: string[] = [];
    store.ensureTask('7', 'test the phone', 'run');
    bus.subscribe((e) => { relayed.push(e.type); });
    const worker = scriptedWorker({ ...rawSpawn({ cwd: '.', onPermission: () => Promise.resolve('allow') }), workerId: 'existing-worker' }, async function* (input): AsyncGenerator<WorkerEvent> {
      await Promise.resolve();
      sent.push(input);
      yield { type: 'usage', usage: { input: 7, output: 5, cacheRead: 0, cacheWrite: 0 }, contextTokens: 12, window: null, costUsd: 0, model: null };
    });
    const lease: Leased = {
      adapter: 'codex', model: null, taskId: '7', mode: 'run', port: 0, warm: true, jail: unjailed(),
      worktree: { repo: '.', path: '.', branch: 'task', base: '' },
      worker: { ...worker, capability: { ...worker.capability, network } },
    };
    const p = legProgress('7', lease);
    const budget = vi.spyOn(p.watch, 'leg'), stopped = vi.fn(() => null);
    const browse: NonNullable<TaskRunnerOptions['browse']> = async (request) => {
      const drive = request.drive;
      if (drive === undefined) throw new Error('the task did not supply its session');
      const done = drive.ok ? await drive.value('check the phone') : drive;
      return [{ name: 'device', ok: done.ok, evidence: done.ok ? 'checked' : done.error }];
    };
    try {
      const checks = await browseOnTask({ store, bus, browse }, p, { alert: () => undefined, held: (next) => { held.push(next.lease.worker.id); }, stopped })();
      if (network === 'self') {
        expect(checks).toEqual([{ name: 'device', ok: true, evidence: 'checked' }]);
        expect(sent).toEqual(['check the phone\n\nCurrent task request:\ntest the phone']);
        expect(held).toEqual(['existing-worker']);
        expect(budget.mock.calls.map(([spent]) => spent.raw)).toEqual([7]);
        expect(relayed.filter((type) => type === 'worker.usage')).toHaveLength(1);
        expect(stopped).toHaveBeenCalledTimes(1);
      } else {
        expect(checks[0]?.evidence).toContain('this raw worker cannot receive screenshots');
        expect(checks[0]?.ok).toBe(false);
        expect([sent, held, budget.mock.calls, relayed]).toEqual([[], [], [], []]);
      }
    } finally { store.close(); }
  });

  it('checks only an app the worker put on a phone, whatever the brief says, and says why when the task holds no phone', async () => {
    const calls: string[] = [];
    expect(await deviceRun({ goals: goalsSaying(calls, []), brief: 'run it and test the login', app: null })).toEqual([]);
    expect(await deviceRun({ goals: goalsSaying(calls, []), brief: 'run it on the simulator and test the login', app: null })).toEqual([]);
    expect(await deviceRun({ goals: null, brief: 'start the dev server', app: 'dev.x' })).toEqual([{ name: 'device', ok: true, warning: true, evidence: 'warning: this task holds no phone — the app was not checked on it' }]);
    expect(calls).toEqual([]);
    expect(await deviceRun({ goals: goalsSaying(calls, [{ check: 'expect text Welcome', ok: true }]), brief: 'start the dev server', app: 'dev.x' })).toEqual([{ name: 'device: expect text Welcome', ok: true, evidence: 'holds' }]);
    expect(calls).toEqual(['test the app on the phone: start the dev server @ dev.x']);
  });

  it('drives the brief as a test in the app the worker launched and reports every finding as a check that never refuses (D9)', async () => {
    const calls: string[] = [];
    const checks = await deviceRun({ goals: goalsSaying(calls, [{ check: 'expect text Welcome', ok: true }, { check: 'the login works', ok: false, why: 'the password field is missing' }]), brief: 'run it and test the login', app: 'dev.x' });
    expect(calls).toEqual(['test the app on the phone: run it and test the login @ dev.x']);
    expect(checks).toEqual([{ name: 'device: expect text Welcome', ok: true, evidence: 'holds' }, { name: 'device: the login works', ok: true, warning: true, evidence: 'warning: the password field is missing' }]);
    const down = await deviceRun({ goals: { ...goalsSaying(calls, []), do: () => Promise.resolve(err('device: nothing is booted')) }, brief: 'test it', app: 'dev.x' });
    expect(down).toEqual([{ name: 'device', ok: true, warning: true, evidence: 'warning: device: nothing is booted' }]);
  });
});
