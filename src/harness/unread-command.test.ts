// On full-auto a command that Briefy cannot read whole waits for the person, where the worker runs with no sandbox: its
// process ends, other tasks go on, and the answer takes its session up again.
import { afterEach, expect, it } from 'vitest';
import { ok, type Result } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { mustBoot, NO_AUTH, observed, reportEvent, toolEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { denialOf, PARKED_CALL, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { describePermission } from '../workers/describe.js';
import { fixtureRepo, until } from '../workers/fixture.js';
import { cuttable } from '../workers/parking.js';
import type { Booted } from './boot.js';
import { handlersFor } from './handlers.js';

const WAIT_MS = 30_000, CASE_MS = 90_000, PARK_AFTER_MS = 150;
const ASKS = 'check the notes', OTHER = 'list the names', SESSION = 'the-first-session';
/** What the workers did: each start's session, and what became of the command each time it was sent. */
type Log = { readonly opened: (string | undefined)[]; readonly runs: ('ran' | 'refused')[] };

/** The first session sends a command nobody can read whole, and once more where it is taken up again. It is not told by its
 *  brief: a task's brief names the others that run beside it. */
const worker = (log: Log): WorkerAdapter => {
  const capability = { ...SCRIPTED, mayOpen: '/bin/sh' as const };
  return { capability, spawn: (o) => {
    const channels = cuttable(o);
    return {
      id: o.workerId, capability, interrupt: () => Promise.resolve(), close: () => Promise.resolve(),
      park: () => { channels.cut(); return Promise.resolve(ok(SESSION)); },
      async *send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Read', { file_path: 'notes.md' });
        if (o.resume !== undefined || log.opened.length === 0) {
          log.opened.push(o.resume);
          const said = await channels.onPermission(describePermission('Bash', { command: 'echo "$(echo ")"' }, o.cwd));
          if (denialOf(said) === PARKED_CALL) { yield { type: 'error', message: 'interrupted: parked' }; return; }
          log.runs.push(said === 'allow' ? 'ran' : 'refused');
        }
        yield reportEvent('the notes are as they were');
      },
    };
  } };
};

const booted: Booted[] = [];
afterEach(async () => {
  for (const b of booted.splice(0)) await b.stop();
  holdSettings({});
});

it.each([['allow', 'ran'], ['deny', 'refused']] as const)('waits with no process and no client while another task goes on, and %s decides the repeated call once', async (answer, became) => {
  const log: Log = { opened: [], runs: [] };
  const b = await mustBoot({ cwd: await fixtureRepo({ 'notes.md': 'the old name\n' }, 'the notes'), db: ':memory:', workers: 'cold', preferred: null, auth: NO_AUTH, dial: 'manual', parkAfterMs: PARK_AFTER_MS, adapters: [worker(log)] });
  booted.push(b);
  await handlersFor(b).handlers.get('profile.set')?.({ profile: 'full-auto' }, undefined, () => Promise.resolve('here'));
  const { seen } = observed(b), { runner } = b;
  holdSettings({ [b.repo]: { ownWork: 'open' } });
  await b.tasks.setReviewMode('off');
  if (runner === null) throw new Error('this boot has no runner');
  const run = (line: string): Promise<Result<unknown, string>> => {
    const filed = b.store.addTaskFrom({ kind: 'typed', ref: 't1', facts: { ranAsPerson: true } }, line, 'investigate');
    if (!filed.ok) throw filed.error;
    return runner.run(filed.value, line, 'investigate');
  };
  const waits = run(ASKS);
  expect(await until(() => seen.some((e) => e.type === 'worker.parked'), WAIT_MS)).toBe(true);
  const [card] = b.asker.pending();
  expect([b.asker.denyAll(), b.asker.pending()]).toEqual([0, [card]]);
  expect((await run(OTHER)).ok).toBe(true);
  expect(log).toEqual({ opened: [undefined], runs: [] });
  b.asker.answer(card?.questionId ?? '', answer, 'owner');
  expect((await waits).ok).toBe(true);
  expect(log).toEqual({ opened: [undefined, SESSION], runs: [became] });
  expect(seen.filter((e) => e.type === 'permission.request')).toHaveLength(1);
}, CASE_MS);
