// User flow: the developer tells a running task something, and the worker gets those words at its next leg.
// E26 — telling a running session (A4, pain 5): your words reach the worker at its next leg, whether it was
// mid-checkpoint or mid-work, and they arrive as your words — never as a new task and never as a compaction.
// Scripted worker, deterministic judge: the eval reads exactly what the worker was handed.
import { OK_COLUMN, adapterOf, allPass, bootScripted, checkpointEvent, ratio, reportEvent, runEval, sampleOf, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly legs: number; readonly heard: boolean; readonly onTheNextLeg: boolean; readonly told: number };

const CHECKS = 3;
const TOLD = 'use jose, not jsonwebtoken';

/** Two legs: the first stops at a checkpoint, the second reports. Every input it was given is recorded. */
const worker = (seen: string[], firstInput: () => void): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(input: string): AsyncGenerator<WorkerEvent> {
        seen.push(input);
        if (seen.length === 1) firstInput();
        yield await Promise.resolve(seen.length === 1 ? checkpointEvent('add auth', ['read the routes']) : reportEvent('added auth with jose'));
      },
  );

await runEval<Metrics>({
  id: 'e26',
  casesPath: 'src/evals/sets/e26.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'tell', label: 'heard · at the next leg · on the bus', align: 'right' },
  ],
  footer: 'gate: what you tell a running session reaches it at its next leg, in your words, and is on the bus as task.told',
  run: async () => {
    const seen: string[] = [];
    let tell = (): void => undefined;
    const b = await bootScripted(worker(seen, () => { tell(); }));
    // task.started precedes dispatch. Tell after the first input is captured, so this measures mid-leg steering.
    tell = () => { b.tasks.tell('e26-01', TOLD); };
    const told: string[] = [];
    b.bus.subscribe((e) => {
      if (e.type === 'task.told') told.push(e.text);
    });
    const ran = b.runner === null ? null : await b.runner.run('e26-01', 'add auth to the api', 'implement');
    await b.stop();
    const first = seen[0] ?? '';
    const later = seen.slice(1).join('\n');
    const m: Metrics = {
      legs: seen.length,
      heard: later.includes(TOLD),
      // Your words arrive under a heading of their own, on a later leg — never spliced into the original brief.
      onTheNextLeg: !first.includes(TOLD) && later.includes('## from the user'),
      told: told.length,
    };
    const passed = [m.heard, m.onTheNextLeg, m.told === 1];
    const ok = ran !== null && ran.ok && passed.every(Boolean);
    write(`  tell ${ok ? 'ok ' : 'BAD'} legs=${String(m.legs)} heard=${String(m.heard)} nextLeg=${String(m.onTheNextLeg)} events=${String(m.told)}`);
    write(`  the worker's second input: ${(seen[1] ?? '').split('\n').filter((l) => l.includes(TOLD) || l.includes('from the user')).join(' | ')}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e26', candidate: 'tell', caseId: 'e26-01', ok, metrics: m })];
    return [allPass('tell', samples, { tell: ratio(passed.filter(Boolean).length, CHECKS) })];
  },
});
