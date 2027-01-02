// P16 — Briefy's own light worker: where it may take a task — only where the repo asks for it — and the one hand-back
// when its report will not pass. The placement's *order* is `assign.test.ts`'s subject; this is the reading it rests on
// and the retry path that catches it when the reading was wrong.
import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll, GREEN, RED_TEST, redRepo } from '../workers/fixture.js';
import { adapterOf, observeMany, runOne, toolEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { Stamped } from '../core/events.js';
import { afterLight, lightFits, needsOutward } from './light.js';
import { onHost } from '../workers/jail-fixture.js';
import { ok } from '../core/result.js';
import { CORRECTION_HELD } from '../core/words.js';
import { requeueLight } from './relight.js';
import { freshStore, recording } from './fixture.js';
import { requestTaskStop } from './task-stop.js';
import { withRetryOwner, withRetryTask } from './retry-fixture.js';
import type { TestHarness } from './fixture.js';
import { beginRetryDispatch, grantRefusal, keepRefusals, loadedRefusals, retryDispatchHold } from './retry-limits.js';
import { KILL } from '../core/budgets.js';

describe('what a light worker may not take', () => {
  it('refuses anything reaching past this machine, because its jail has no network', () => {
    expect(needsOutward('open http://localhost:3000 and check the header', 'implement')).toBe(true);
    expect(needsOutward('fix the download button and the deploy docs', 'implement')).toBe(false);
    expect(needsOutward('report what the page says', 'browse')).toBe(true);
    expect(needsOutward('rename the export in src/a.ts', 'implement')).toBe(false);
  });

  it('leaves a review with the vendor whatever the repo asked for', () => {
    expect(lightFits({ spec: 'review src/a.ts', mode: 'review', policy: 'light' })).toBe(false);
  });

  // No guess at a task's size from the files its words name: light is the repo's own choice, `policy: light`.
  it('reads the repo policy alone: only light goes light, whatever files the spec names', () => {
    const small = { spec: 'rename the export in src/a.ts', mode: 'implement' } as const;
    expect(lightFits({ ...small, policy: 'full' })).toBe(false);
    expect(lightFits({ ...small, policy: 'balanced' })).toBe(false);
    expect(lightFits({ spec: 'change a.ts, b.ts and c.ts', mode: 'implement', policy: 'balanced' })).toBe(false);
    expect(lightFits({ ...small, policy: 'light' })).toBe(true);
    expect(lightFits({ spec: 'tidy the module', mode: 'implement', policy: 'light' })).toBe(true);
  });
});

/** A report naming the test file as the change it made, as both workers below say they did. */
const namesTheTest = (note: string): WorkerEvent => ({ type: 'output', output: { kind: 'report', summary: `done: ${note}`, changes: [{ path: RED_TEST, kind: 'modified', note }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] } });

/** Briefy's own worker, as a light placement sees it: its report claims the fix and the fix is never made. A report that
 *  claims no change at all is taken at its word and ends the task with a note (`recourse.ts honestlyEmpty`); a claimed
 *  change the branch does not hold is what the verifier refuses. On this machine, so light may put it first by itself:
 *  a key never takes work until a role picks it (task row 109). */
const claimsDone = (): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Edit', { file_path: RED_TEST });
        yield await Promise.resolve(namesTheTest('the sum test passes'));
      },
    { ...SCRIPTED, id: 'raw-ollama', quota: 'plan' },
  );

/** The vendor's worker, which actually fixes it — and remembers what it was told, so the test can read it. It
 *  reports the path it changed, because the verifier asks a report to name its own work. */
const fixesIt = (told: string[]): WorkerAdapter =>
  adapterOf(
    (o) =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
        told.push(input);
        await writeFile(join(o.cwd, RED_TEST), GREEN);
        commitAll(o.cwd, 'green');
        yield toolEvent('Edit', { file_path: RED_TEST });
        yield namesTheTest('the expectation was wrong');
      },
    { ...SCRIPTED, id: 'codex' },
  );

/** The red repo, its declaration asking for Briefy's own worker: light goes first only where the repo says so. */
const lightRepo = async (): Promise<string> => {
  const repo = await redRepo('p16');
  await writeFile(join(repo, '.briefy.json'), JSON.stringify({ checks: [{ name: 'test', run: `node --test ${RED_TEST}` }], policy: 'light' }));
  commitAll(repo, 'policy light');
  return repo;
};

const startsOf = (seen: readonly Stamped[]): readonly Extract<Stamped, { type: 'task.started' }>[] => seen.filter((e): e is Extract<Stamped, { type: 'task.started' }> => e.type === 'task.started');

type LightRefusal = { readonly charged: boolean; readonly refused: string; readonly summary: string };
type LightAssertion = (h: TestHarness) => void | Promise<void>;
const withLightRefusal = (at: LightRefusal, current: LightAssertion, next?: LightAssertion): Promise<void> =>
  withRetryTask('same task', 'implement', async (h) => {
    await withRetryOwner(h.store, '1', async (state) => {
      const p = { taskId: '1' };
      expect(beginRetryDispatch(h.store, p.taskId)).toBe('');
      if (at.charged) grantRefusal(h, p, state, { retries: KILL.verifyRetries - 1 });
      keepRefusals(h, p, state, { refused: at.refused, status: 'failed', grant: '' });
      h.store.updateTask(p.taskId, { state: 'failed', summary: at.summary });
      await current(h);
    });
    if (next !== undefined) await withRetryOwner(h.store, '1', () => next(h));
  });

describe('the light worker\'s one hand-back', () => {
  it.each(['current', 'stopped', 'wrong state'] as const)('requeues only its failed current run (%s)', (kind) => {
    const store = freshStore();
    try {
      expect(store.ensureTask('1', 'same task', 'implement')).toEqual(ok(undefined));
      expect(store.updateTask('1', { state: kind === 'wrong state' ? 'running' : 'failed' })).toEqual(ok(undefined));
      if (kind === 'stopped') {
        const row = store.task('1'); if (!row.ok || row.value === null) throw new Error('missing light task');
        expect(requestTaskStop({ store, bus: recording(store).bus }, row.value, 'owner stop', 'user').ok).toBe(true);
      }
      expect(requeueLight(store, '1', 0).ok).toBe(kind === 'current');
      expect(store.task('1')).toMatchObject({ ok: true, value: { state: kind === 'current' ? 'queued' : kind === 'wrong state' ? 'running' : 'failed' } });
    } finally { store.close(); }
  });

  it('charges the final light hand-back once and keeps it spent across owners', async () => {
    const refusal = 'verifier: test failed';
    await withLightRefusal({ charged: true, refused: 'same failing check', summary: refusal }, (h) => {
      expect(requeueLight(h.store, '1', 0, refusal)).toEqual(ok(undefined));
      expect(loadedRefusals(h, '1')).toMatchObject({ retries: KILL.verifyRetries, status: 'issued' });
      expect(retryDispatchHold(h.store, '1')).toBe('');
      h.store.updateTask('1', { state: 'failed', summary: refusal });
      keepRefusals(h, { taskId: '1' }, loadedRefusals(h, '1'), { status: 'failed', grant: '' });
      expect(requeueLight(h.store, '1', 0, refusal).ok).toBe(false);
    }, (h) => {
      expect(requeueLight(h.store, '1', 0, refusal).ok).toBe(false);
      expect(retryDispatchHold(h.store, '1')).toBe(CORRECTION_HELD);
      expect(loadedRefusals(h, '1').retries).toBe(KILL.verifyRetries);
    });
  });

  it('cannot grant a prior owner’s unspent hand-back after restart', async () => {
    await withLightRefusal({ charged: true, refused: 'failing check', summary: 'verifier: test failed' }, () => undefined, (h) => {
      expect(requeueLight(h.store, '1', 0, 'verifier: test failed').ok).toBe(false);
      expect(loadedRefusals(h, '1').retries).toBe(KILL.verifyRetries - 1);
      expect(retryDispatchHold(h.store, '1')).toBe(CORRECTION_HELD);
    });
  });

  it.each(['uncharged', 'different refusal'] as const)('does not grant a hand-back for a merely failed row (%s)', async (kind) => {
    await withLightRefusal({ charged: kind === 'different refusal', refused: 'failing check', summary: kind === 'uncharged' ? 'verifier: test failed' : 'verifier: lint failed' }, (h) => {
      expect(requeueLight(h.store, '1', 0, 'verifier: test failed').ok).toBe(false);
      expect(loadedRefusals(h, '1').retries).toBe(kind === 'uncharged' ? 0 : KILL.verifyRetries - 1);
    });
  });

  onHost('re-places the task on the vendor\'s worker with the spec and the failures, once', async () => {
    const told: string[] = [];
    const { b, seen } = await observeMany([claimsDone(), fixesIt(told)], await lightRepo());
    // The vendor's worker is the one the role names: light goes in front of it, on the route it shares (`assign.ts lightIn`).
    await b.front.chooseRole('worker', 'codex');
    await runOne(b, '1', `fix the failing expectation in ${RED_TEST}`);
    const retries = b.store.taskRetries('1');
    expect(retries.ok && retries.value.state).toMatchObject({ retries: KILL.verifyRetries, status: 'clear' });
    await b.stop();

    // Briefy's own worker went first and wore the word; the vendor's took over and did not.
    expect(startsOf(seen).map((e) => [e.adapter, e.light])).toEqual([['raw-ollama', true], ['codex', false]]);
    // Twice refused, and only then handed over: the same check failed with the same output both times, and the
    // judge's rule is that it never runs a third (fix 3, `recourse.ts`) — the loop used to run it three rounds.
    expect(seen.filter((e) => e.type === 'task.verified' && !e.passed)).toHaveLength(2);
    expect(seen.filter((e) => e.type === 'task.alert' && e.kind === 'rotate').map((e) => (e.type === 'task.alert' ? e.detail : ''))).toEqual(['raw-ollama → codex · the verifier would not take a lighter worker\'s report']);
    // The spec is unchanged and the checks that refused the first report ride beside it.
    expect(told[0]).toContain(`fix the failing expectation in ${RED_TEST}`);
    expect(told[0]).toContain('the verifier would not take its report');
    // The event, not the row: the work may land by itself right after, and its row then reads `merged`.
    expect(seen.filter((e) => e.type === 'task.done' && e.taskId === '1')).toHaveLength(1);
  }, 60_000);
});

describe('what the vendor\'s worker is told', () => {
  it('names the checks that refused, and never rewrites the task', () => {
    const said = afterLight('verifier: test failed');
    expect(said).toContain('verifier: test failed');
    expect(said).toContain('unchanged');
  });
});
