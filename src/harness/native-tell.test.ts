// A tell to a working task whose worker is bound to the task it was handed, as the native Codex worker is
// (`native-request.ts`): the line reaches that same worker once, with no resume, and the task finishes under the request
// that holds the tell.
import { afterEach, expect, it, vi } from 'vitest';
import { checklessRepo } from './task-fixture.js';
import { mustBoot, NO_AUTH, oneActAdapter } from '../evals/kit.js';
import * as verifier from './verify.js';
import { emptyCheckpoint, emptyReport } from '../workers/report.js';
import { nativeRequestBinding } from '../workers/native-request.js';
import { completionEvidence } from '../memory/task-completion.js';
import { taskIn } from '../memory/store.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';

afterEach(() => { vi.restoreAllMocks(); });

it('hands a tell to a working bound worker on that worker, once, and finishes under the request with the tell', async () => {
  const cwd = await checklessRepo();
  vi.spyOn(verifier, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [{ name: 'test', ok: true, evidence: 'green' }] });
  const message = 'Also cover the empty case';
  const inputs: string[] = [], refused: string[] = [], acts: boolean[] = [], workers = new Set<string>();
  let tell = (): void => undefined;
  const base = oneActAdapter((_o, input): WorkerEvent => {
    inputs.push(input);
    if (inputs.length > 1) return { type: 'output', output: emptyReport({ summary: 'covered' }) };
    tell();
    return { type: 'output', output: emptyCheckpoint({ goal: 'report on the existing code', remaining: ['finish the report'] }) };
  });
  const bound: WorkerAdapter = { ...base, spawn: (o) => {
    const own = base.spawn(o), binding = nativeRequestBinding({ required: true });
    workers.add(o.workerId);
    return { ...own, async *send(input, signal, report, options) {
      const held = binding.bind(options?.nativeRequest);
      if (!held.ok) { refused.push(held.error); yield { type: 'error', message: held.error }; return; }
      yield* own.send(input, signal, report, options);
      // An act of the turn after its words came, as each executor frame asks (`native-executor.ts authorityOf`).
      acts.push(binding.check().ok);
    } };
  } };
  const booted = await mustBoot({ cwd, adapters: [bound], db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  const runner = booted.runner;
  if (runner === null) throw new Error('runner missing');
  tell = () => { expect(runner.tell('7', message).ok).toBe(true); };
  try {
    const ran = await runner.run('7', 'report on the existing code', 'implement');
    expect(refused).toEqual([]);
    expect(acts).toEqual([true, true]);
    expect(ran.ok).toBe(true);
    expect(inputs.map((input) => input.split(message).length - 1)).toEqual([0, 1]);
    expect(workers.size).toBe(1);
    const row = taskIn(booted.store, '7');
    expect(row?.state).toBe('done');
    expect(row === undefined ? null : completionEvidence(booted.store, row)?.current).toBe(true);
  } finally { await booted.stop(); }
});
