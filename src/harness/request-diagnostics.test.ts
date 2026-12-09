import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { fakeDone } from './completion-fixture.js';
import { err, ok } from '../core/result.js';
import { withTaskOwner } from '../memory/task-owner.js';
import { taskIn } from '../memory/store.js';
import { filedTask, freshStore, recording } from './fixture.js';
import { correctionCause, grantRefusal, loadedRefusals, retryDispatchHold } from './retry-limits.js';
import { observeRequestDiagnostics, recordCorrection } from './request-diagnostics.js';
import { requestReliability, requestReliabilityText } from './request-reliability.js';

afterEach(() => { vi.restoreAllMocks(); });
const world = (path?: string) => {
  const store = freshStore(path), h = { store, ...recording(store) }, repo = '/diagnostic-fixture';
  const taken = h.store.takeRequest(repo, 'original-request', 'Keep the complete original request');
  if (!taken.ok) throw taken.error;
  const parent = { repo, ref: 'original-request', at: taken.value.request.at, origin: 'front' as const };
  const task = (): string => {
    const id = filedTask(h, 'Inspect the same request', { repo });
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing fixture task');
    const bound = h.store.bindWorkRequest({ kind: 'task', id, at: row.at }, parent);
    if (!bound.ok) throw bound.error;
    return id;
  };
  const stop = observeRequestDiagnostics(h.store, h.bus);
  return { ...h, repo, parent, task, stop, close: () => { stop(); h.store.close(); } };
};

type World = ReturnType<typeof world>;
const noCorrections = (h: World, id: string): void => { expect(h.store.events(id, 10, ['task.correction'])).toEqual(ok([])); };
const stoppedTask = (h: World): string => { const id = h.task(); h.stop(); return id; };
const underOwner = (h: World, id: string, work: () => void) => withTaskOwner(h.store, id, () => {
  work();
  return Promise.resolve(ok(undefined));
});
const pausedDiagnostics = () => {
  const h = world(), id = stoppedTask(h);
  let stop = (): void => undefined;
  return { h, id, resume: () => { stop = observeRequestDiagnostics(h.store, h.bus); }, close: () => { stop(); h.close(); } };
};
const goalFor = (h: World, line: string, patch: Parameters<World['store']['updateGoal']>[1]): string => {
  const made = h.store.addGoal(line);
  if (!made.ok) throw made.error;
  expect(h.store.updateGoal(made.value, patch).ok).toBe(true);
  return made.value;
};

describe('request diagnostics observe existing task authority', () => {
  it('deduplicates a shared original request and records failures and actual grants with source evidence', async () => {
    const h = world();
    try {
      const first = h.task(), second = h.task();
      const failed = h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: first, message: 'vendor closed without a report' });
      if (failed === null) throw new Error('missing failed source');
      h.bus.inject(failed);
      await underOwner(h, second, () => {
        grantRefusal({ ...h, diagnosticCause: 'verification' }, { taskId: second }, loadedRefusals(h, second), { retries: 1 });
        expect(retryDispatchHold(h.store, second)).toBe('');
      });
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { requests: 1, failed: 1, corrected: 1, missingAnnotations: 0, correctionCoverageGaps: 0, falseComplete: null, unknown: 1, causes: { unknown: 1, verification: 1 } } });
      const trace = h.store.events(first, 10, ['request.diagnostic']);
      expect(trace).toMatchObject({ ok: true, value: [{ source: { seq: failed.seq, type: 'task.failed' }, request: { ref: 'original-request' } }] });
      const text = requestReliabilityText(h.store, h.repo);
      expect(text).toContain('false completion not assessed');
      expect(text).toContain('owner-needed 0.0');
    } finally { h.close(); }
  });

  it('records an explicit owner-required decision without claiming semantic completion', () => {
    const h = world();
    try {
      const id = h.task();
      h.bus.forRepo(h.repo).emit({ type: 'task.review-decision', taskId: id, round: 3, tip: 'current', allow: 0, deadline: 1, timedOut: false, choice: 'waiting', applied: false, result: '', questionId: 'owner-card' });
      h.bus.forRepo(h.repo).emit({ type: 'task.verified', taskId: id, passed: true, checks: [] });
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { ownerNeeded: 1, unknown: 1, falseComplete: null } });
    } finally { h.close(); }
  });

  it('keeps a successful durable charge spent when diagnostic persistence fails, exposing missing coverage', async () => {
    const h = world();
    const next = h.store.nextSeq.bind(h.store);
    try {
      const id = h.task();
      const save = vi.spyOn(h.store, 'nextSeq').mockImplementation((event, options) => {
        if (event?.type === 'task.correction') throw new Error('diagnostic disk refused');
        return next(event, options);
      });
      await underOwner(h, id, () => {
        expect(() => { grantRefusal(h, { taskId: id }, loadedRefusals(h, id), { retries: 1 }); }).not.toThrow();
        expect(loadedRefusals(h, id).retries).toBe(1);
        expect(retryDispatchHold(h.store, id)).toBe('');
      });
      save.mockRestore();
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { corrected: 0, correctionCoverageGaps: 1, unknown: 1 } });
    } finally { h.close(); }
  });

  it('exposes missing annotations and read failures instead of a complete zero', () => {
    const h = world();
    try {
      const id = stoppedTask(h);
      h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: id, message: 'unannotated legacy failure' });
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { failed: 1, missingAnnotations: 1 } });
      vi.spyOn(h.store, 'recent').mockReturnValue(err(new Error('history unreadable')));
      expect(requestReliabilityText(h.store, h.repo)).toBe('request diagnostics unknown: history unreadable');
    } finally { h.close(); }
  });
  it('retains request observations across observer and store recovery', async () => {
    const path = join(await tempDir(), 'requests.db');
    const original = world(path);
    original.bus.forRepo(original.repo).emit({ type: 'task.failed', taskId: original.task(), message: 'retained failure' });
    original.close();
    const recovered = world(path);
    try {
      expect(requestReliability(recovered.store, recovered.repo)).toMatchObject({ ok: true, value: { requests: 1, failed: 1, missingAnnotations: 0, unknown: 1 } });
      const source = recovered.store.recent(['task.failed'], 1);
      if (!source.ok || source.value[0] === undefined) throw new Error('missing recovered source');
      recovered.bus.inject(source.value[0]);
      expect(requestReliability(recovered.store, recovered.repo)).toMatchObject({ ok: true, value: { requests: 1, failed: 1, missingAnnotations: 0 } });
    } finally { recovered.close(); }
  });

  it('refuses a complete denominator when diagnostic history exceeds the bounded read', () => {
    const h = world();
    try {
      const source = h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: h.task(), message: 'source' });
      if (source === null) throw new Error('missing source');
      const read = vi.spyOn(h.store, 'recent').mockReturnValue(ok(Array.from({ length: 1000 }, (_, index) => ({ ...source, seq: index + 1 }))));
      expect(requestReliabilityText(h.store, h.repo)).toBe('request diagnostics unknown: diagnostic history exceeds its read bound; coverage is unknown');
      expect(read).toHaveBeenCalledTimes(20);
    } finally { h.close(); }
  });

  it.each([{ timedOut: true }, { notChecked: true }, { warning: true }, { ungated: true }, { unrun: true }, { reused: true }] as const)('keeps incomplete check evidence unknown: %j', (flags) => {
    expect(correctionCause({ passed: false, checks: [{ name: 'gate', ok: false, evidence: 'not an observed failure', ...flags }] })).toBe('unknown');
    expect(correctionCause({ passed: false, checks: [{ name: 'gate', ok: false, evidence: 'assertion failed', exit: 1 }] })).toBe('verification');
  });

  it('schedules diagnostics for an already committed charge after the enclosing observer transaction', async () => {
    const h = world();
    try {
      const id = h.task(), next = h.store.nextSeq.bind(h.store);
      await underOwner(h, id, () => {
        const blocked = vi.spyOn(h.store, 'nextSeq').mockImplementation((event, options) => {
          if (event?.type === 'task.correction') throw new Error('diagnostic temporarily unavailable');
          return next(event, options);
        });
        grantRefusal(h, { taskId: id }, loadedRefusals(h, id), { retries: 1 });
        blocked.mockRestore();
        const charged = loadedRefusals(h, id).durable;
        if (charged === undefined) throw new Error('missing committed charge');
        const saved = h.store.transaction(() => {
          recordCorrection(h.store, { taskId: id, taskAt: charged.identity.taskAt, state: charged.state, cause: 'unknown' });
          noCorrections(h, id);
          return ok(undefined);
        });
        expect(saved.ok).toBe(true);
        expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { corrected: 1, correctionCoverageGaps: 0 } });
      });
    } finally { h.close(); }
  });

  it('preserves the existing refusal of grants inside an outer transaction', async () => {
    const h = world();
    try {
      const id = h.task();
      await underOwner(h, id, () => {
        const saved = h.store.transaction(() => {
          grantRefusal(h, { taskId: id }, loadedRefusals(h, id), { retries: 1 });
          return ok(undefined);
        });
        expect(saved.ok).toBe(false);
        if (saved.ok) throw new Error('correction unexpectedly admitted in an outer transaction');
        expect(saved.error.message).toContain('correction admission requires its own durable commit');
        expect(loadedRefusals(h, id).retries).toBe(0);
        noCorrections(h, id);
      });
    } finally { h.close(); }
  });

  it('annotates genuine older committed sources out of order, rejecting forged payloads and duplicates', () => {
    const paused = pausedDiagnostics(), { h, id } = paused;
    try {
      const first = h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: id, message: 'first committed failure' });
      const second = h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: id, message: 'second committed failure' });
      if (first?.type !== 'task.failed' || second?.type !== 'task.failed') throw new Error('missing committed sources');
      paused.resume();
      h.bus.inject({ ...first, message: 'forged failure' });
      expect(h.store.events(id, 10, ['request.diagnostic'])).toEqual(ok([]));
      h.bus.inject(second); h.bus.inject(first); h.bus.inject(first);
      const trace = h.store.events(id, 10, ['request.diagnostic']);
      if (!trace.ok) throw trace.error;
      expect(trace.value.map((event) => event.type === 'request.diagnostic' ? event.source.seq : null).sort()).toEqual([first.seq, second.seq].sort());
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { failed: 1, missingAnnotations: 0 } });
    } finally { paused.close(); }
  });

  it('does not annotate a committed source against a replacement task incarnation', () => {
    const paused = pausedDiagnostics(), { h, id } = paused;
    try {
      const source = h.bus.forRepo(h.repo).emit({ type: 'task.failed', taskId: id, message: 'old incarnation failure' });
      const row = taskIn(h.store, id);
      if (source === null || row === undefined) throw new Error('missing old task source');
      const read = vi.spyOn(h.store, 'task').mockReturnValue(ok({ ...row, at: source.at + 1 }));
      paused.resume();
      h.bus.inject(source);
      expect(h.store.events(id, 10, ['request.diagnostic'])).toEqual(ok([]));
      read.mockRestore();
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { failed: 1, missingAnnotations: 1 } });
    } finally { paused.close(); }
  });

  it.each(['goal.done', 'goal.dropped'] as const)('counts %s failures even when all bound crew completed', (type) => {
    const h = world();
    try {
      const goalId = goalFor(h, 'Deliver the original request', { owner: 'Keep all requirements', repo: h.repo, state: type === 'goal.done' ? 'running' : 'planning' });
      const goal = h.store.goal(goalId);
      if (!goal.ok || goal.value === null) throw new Error('missing fixture goal');
      expect(h.store.bindWorkRequest({ kind: 'goal', id: goalId, at: goal.value.at }, h.parent).ok).toBe(true);
      const id = h.task();
      expect(fakeDone(h.store, id, { goalId }, h.bus).ok).toBe(true);
      const event = type === 'goal.done' ? { type, goalId, summary: 'Crew finished but required integration failed', done: 1, failed: 0, notes: 0, state: 'failed' as const }
        : { type, goalId, reason: 'Planning cannot meet the accepted request', state: 'failed' as const };
      expect(h.store.writeRowEvent({ kind: 'goal', id: goalId, patch: { state: 'failed' } }, { ...event, repo: h.repo, at: Date.now() }, h.bus.inject).ok).toBe(true);
      expect(requestReliability(h.store, h.repo)).toMatchObject({ ok: true, value: { requests: 1, failed: 1, corrected: 0, missingAnnotations: 0, unknown: 1, falseComplete: null } });
    } finally { h.close(); }
  });
  it('deduplicates a replayed goal failure when work and original request use different repositories', () => {
    const h = world(), workRepo = '/different-work-repository';
    try {
      const goalId = goalFor(h, 'Deliver a request from another repository', { repo: workRepo });
      const goal = h.store.goal(goalId);
      if (!goal.ok || goal.value === null) throw new Error('missing cross-repository goal');
      expect(h.store.bindWorkRequest({ kind: 'goal', id: goalId, at: goal.value.at }, h.parent).ok).toBe(true);
      const written = h.store.writeRowEvent({ kind: 'goal', id: goalId, patch: { state: 'failed' } },
        { type: 'goal.dropped', goalId, state: 'failed', reason: 'Required planning evidence unavailable', repo: workRepo, at: Date.now() }, h.bus.inject);
      if (!written.ok) throw written.error;
      h.bus.inject(written.value); h.bus.inject(written.value);
      const diagnostics = h.store.recent(['request.diagnostic'], 10, h.parent.repo);
      if (!diagnostics.ok) throw diagnostics.error;
      expect(diagnostics.value).toHaveLength(1);
      expect(diagnostics.value[0]).toMatchObject({ source: { seq: written.value.seq, type: 'goal.dropped' }, request: h.parent, work: { kind: 'goal', id: goalId, at: goal.value.at } });
      expect(requestReliability(h.store, workRepo)).toMatchObject({ ok: true, value: { requests: 1, failed: 1, missingAnnotations: 0 } });
    } finally { h.close(); }
  });

});
