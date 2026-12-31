// A tell to a working task whose worker is bound to the task it was handed, as the native Codex worker is
// (`native-request.ts`): the tell cuts the turn, the checkpoint asked next is sent on that worker under the request it
// was handed, the line reaches that same worker once with no resume, and the task finishes under the request that
// holds the tell. Spawns are not counted: the pool warms a spare after each lease (`pool.ts` `refill`).
import { afterEach, expect, it, vi } from 'vitest';
import { checklessRepo } from './task-fixture.js';
import { adapterOf, mustBoot, NO_AUTH } from '../evals/kit.js';
import * as verifier from './verify.js';
import { CHECKPOINT_PROMPT, emptyCheckpoint, emptyReport } from '../workers/report.js';
import { nativeRequestBinding } from '../workers/native-request.js';
import { completionEvidence } from '../memory/task-completion.js';
import { taskIn } from '../memory/store.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';

afterEach(() => { vi.restoreAllMocks(); });

it('cuts a working bound worker’s turn for a tell, asks its checkpoint and hands the line on that worker, once', async () => {
  const cwd = await checklessRepo();
  vi.spyOn(verifier, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [{ name: 'test', ok: true, evidence: 'green' }] });
  const message = 'Also cover the empty case';
  const sends: { readonly worker: string; readonly input: string }[] = [], refused: string[] = [], acts: boolean[] = [];
  let tell = (): void => undefined;
  const base = adapterOf((o) => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    sends.push({ worker: o.workerId, input });
    await Promise.resolve();
    // The first turn is cut by the tell and ends with no output, as an interrupted turn does.
    if (sends.length === 1) { tell(); return; }
    yield { type: 'output', output: sends.length === 2 ? emptyCheckpoint({ goal: 'report on the existing code', remaining: ['finish the report'] }) : emptyReport({ summary: 'covered' }) };
  });
  const bound: WorkerAdapter = { ...base, spawn: (o) => {
    const own = base.spawn(o), binding = nativeRequestBinding({ required: true });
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
    expect(acts).toEqual([true, true, true]);
    expect(ran.ok).toBe(true);
    expect(sends.map((s) => s.input.split(message).length - 1)).toEqual([0, 0, 1]);
    expect(sends[1]?.input).toContain(CHECKPOINT_PROMPT);
    expect(new Set(sends.map((s) => s.worker)).size).toBe(1);
    const row = taskIn(booted.store, '7');
    expect(row?.state).toBe('done');
    expect(row === undefined ? null : completionEvidence(booted.store, row)?.current).toBe(true);
  } finally { await booted.stop(); }
});
