// P16 — Briefy's own light worker: what a spec has to be for one to take it, and the one hand-back when its
// report will not pass. The placement's *order* is `assign.test.ts`'s subject; this is the reading it rests on
// and the retry path that catches it when the reading was wrong.
import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll, GREEN, RED_TEST, redRepo } from '../workers/fixture.js';
import { adapterOf, observeMany, reportEvent, runOne, taskState, toolEvent, type WorkerAdapter, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import type { Stamped } from '../core/events.js';
import { afterLight, lightFits, needsOutward, scopedFiles } from './light.js';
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

describe('the files a spec scopes', () => {
  it('counts the paths it names, once each, and never the sentence around them', () => {
    expect(scopedFiles('rename the export in src/harness/light.ts and its call in src/harness/assign.ts')).toEqual(['src/harness/light.ts', 'src/harness/assign.ts']);
    expect(scopedFiles('fix the flake in src/evals/e77/run.ts.')).toEqual(['src/evals/e77/run.ts']);
    expect(scopedFiles('touch README.md twice: README.md')).toEqual(['README.md']);
  });

  it('is not fooled by a sentence with dots in it — the ending has to be one we know', () => {
    expect(scopedFiles('bump the dial from 1.4 to 1.5, e.g. in the usual place')).toEqual([]);
  });
});

describe('what a light worker may not take', () => {
  it('refuses anything reaching past this machine, because its jail has no network', () => {
    expect(needsOutward('open http://localhost:3000 and check the header', 'implement')).toBe(true);
    expect(needsOutward('npm install zod and use it in src/a.ts', 'implement')).toBe(true);
    expect(needsOutward('report what the page says', 'browse')).toBe(true);
    expect(needsOutward('rename the export in src/a.ts', 'implement')).toBe(false);
  });

  it('leaves a review with the vendor whatever the repo asked for', () => {
    expect(lightFits({ spec: 'review src/a.ts', mode: 'review', policy: 'light' })).toBe(false);
  });

  it('reads the repo policy: full never goes light, light goes light without counting files', () => {
    const small = { spec: 'rename the export in src/a.ts', mode: 'implement' } as const;
    expect(lightFits({ ...small, policy: 'full' })).toBe(false);
    expect(lightFits({ ...small, policy: 'balanced' })).toBe(true);
    expect(lightFits({ spec: 'tidy the module', mode: 'implement', policy: 'balanced' })).toBe(false);
    expect(lightFits({ spec: 'tidy the module', mode: 'implement', policy: 'light' })).toBe(true);
  });

  it('stops at three files under balanced', () => {
    const of = (spec: string): boolean => lightFits({ spec, mode: 'implement', policy: 'balanced' });
    expect(of('change a.ts, b.ts and c.ts')).toBe(true);
    expect(of('change a.ts, b.ts, c.ts and d.ts')).toBe(false);
  });
});

/** Briefy's own worker, as a light placement sees it: it claims the work is done and never makes it so. On this machine, so
 *  light may put it first by itself: a key never takes work until a role picks it (task row 109). */
const claimsDone = (): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Edit', { file_path: RED_TEST });
        yield await Promise.resolve(reportEvent('done: the sum test passes'));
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
        yield { type: 'output', output: { kind: 'report', summary: 'done: the expectation was wrong', changes: [{ path: RED_TEST, kind: 'modified', note: 'the expectation was wrong' }], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] } };
      },
    { ...SCRIPTED, id: 'codex' },
  );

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
        expect(requestTaskStop({ store, bus: recording(store).bus }, row.value, 'owner stop').ok).toBe(true);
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
    // These scripted workers write no spec of their own: the old way, said off (own calls are on by default since 2026-11-16).
    const { b, seen } = await observeMany([claimsDone(), fixesIt(told)], await redRepo('p16'), { ownCalls: 'off' });
    await runOne(b, '1', `fix the failing expectation in ${RED_TEST}`);
    const state = taskState(b, '1');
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
    expect(state).toBe('done');
  }, 60_000);
});

describe('what the vendor\'s worker is told', () => {
  it('names the checks that refused, and never rewrites the task', () => {
    const said = afterLight('verifier: test failed');
    expect(said).toContain('verifier: test failed');
    expect(said).toContain('unchanged');
  });
});
