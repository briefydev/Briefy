import { describe, expect, it, vi, type MockInstance } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BRIEF, CACHE } from '../core/budgets.js';
import { compileMemory } from '../memory/compile.js';
import { rewind, seedStore, typedRule } from '../memory/fixture.js';
import { openDb } from '../memory/db.js';
import { forRepo } from '../memory/store-repo.js';
import { handoff } from '../workers/handoff.js';
import { emptyCheckpoint, FACTS_PROMPT } from '../workers/report.js';
import { approxTokens, commonPrefix } from '../core/tokens.js';
import type { Stamped } from '../core/events.js';
import { buildBrief, OWNERS_PRECEDENCE, RULES_REFERENCE, type HostEvidence } from './brief.js';
import { OWNERS_SEGMENT } from '../core/brief.js';
import { MODES, SPEC_HEAD } from '../core/intent.js';
import { adapterOf, askedOf, bootScripted, capabilityNamed, observe, reportEvent, runOne, taskState, write } from '../evals/kit.js';
import type { Capability } from '../workers/adapter.js';
import { FILES as PREFIX_FILES } from '../evals/shared/prefix-files.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { WARM_PREFIX } from '../workers/pool.js';
import * as environment from '../workers/worker-git.js';
import { briefOf } from '../core/goal.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { bootHarness, recordedHarness, recording } from './fixture.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { legProgress } from './task-fixture.js';
import { briefFor, pausedOutcome } from './legs.js';
import * as fileFacts from './file-facts.js';
import { createCurator } from '../memory/curator.js';
import { toolCtx } from '../tools/fixture.js';
import { remember } from '../tools/remember.js';
import { protectedTaskGoal } from './goal-requirements.js';
import { REVIEW_HEAD } from './spec.js';
import { reviewLineOf } from './review-session.js';

const MAC: HostEvidence = { platform: 'darwin', shell: '/bin/zsh', jail: 'seatbelt', net: 'none' };

type LegReads = { readonly lapse: MockInstance<typeof fileFacts.lapseChanged> };
/** A leg's git read stood in for while `run` holds it — the lapse of facts about changed files — then put back, with
 *  the harness's store closed, whatever `run` did. */
const withLegReads = async (h: ReturnType<typeof bootHarness>, run: (reads: LegReads) => Promise<void>): Promise<void> => {
  const reads: LegReads = { lapse: vi.spyOn(fileFacts, 'lapseChanged').mockResolvedValue(0) };
  try {
    await run(reads);
  } finally {
    reads.lapse.mockRestore();
    h.store.close();
  }
};

describe('a goal task’s brief', () => {
  const filedGoal = (store = seedStore([]), paragraph = 'Repair quote delivery. Preserve indentation, but keep the API.') => {
    const scoped = forRepo(store, '/r');
    const owner = 'Preserve my exact words.\n  Keep "quoted whitespace".';
    const finding = 'must-fix src/quotes.ts:17 — F1 — preserve "quoted text".';
    const goalLine = 'Repair every quote delivery path';
    const planned = { line: paragraph, mode: 'implement' as const, depends_on: [], carries: [goalLine, owner, finding], rules: ['Use the existing quote formatter.'] };
    const plan = { tasks: [planned] };
    const canonical = briefOf(planned);
    const goal = scoped.addGoal(goalLine, owner);
    if (!goal.ok) throw goal.error;
    scoped.updateGoal(goal.value, { plan: JSON.stringify(plan), report: JSON.stringify({ findings: [finding] }) });
    scoped.insertMemory({ text: 'The quotes module formats delivery messages', kind: 'project', tags: [], source: 'fixture' });
    scoped.insertMemory({ text: 'Quote delivery uses the formatter reference', kind: 'reference', tags: [], source: 'fixture' });
    const input = {
      line: `${canonical}\nSpec:\nAccept: WHEN formatting, THE SYSTEM SHALL preserve quoted text\nInterface: existing formatter`,
      taskId: '861', repo: '/r', mode: 'implement' as const, host: MAC,
      handoff: 'Previous worker transcript', siblings: ['task #44 formats labels'],
    };
    scoped.ensureTask(input.taskId, input.line, input.mode);
    scoped.updateTask(input.taskId, { goalId: goal.value });
    return { store, scoped, owner, finding, paragraph, goalId: goal.value, input };
  };

  it('keeps the full brief of a goal task and leaves its records unchanged', () => {
    const f = filedGoal();
    try {
      const goal = f.scoped.goal(f.goalId);
      const task = f.scoped.task(f.input.taskId);
      const brief = buildBrief(f.store, f.input);
      expect(f.scoped.goal(f.goalId)).toEqual(goal);
      expect(f.scoped.task(f.input.taskId)).toEqual(task);
      expect(buildBrief(f.store, f.input)).toEqual(brief);
      for (const kept of [f.finding, '## spec', '## project card', '## siblings', '## handoff'])
        expect(brief.text).toContain(kept);
    } finally { f.store.close(); }
  });
});

// F-e5b ledger — E5b/pain 5, causal-overlap regression 2026-09-14.
// Original "siblings"/"pair", sets/e3.jsonl's first two id/input rows, the
// under-300-lines memory and first-send checkpoint (half/rest, src/a.ts) map
// to the host case below. Original >=2 Task briefs, >=1 siblings section and
// every later brief naming another task survive; owner/self negatives and
// before/after release evidence strengthen them. Continue legs stay filtered.
// Explicit promises replace the 150/300ms stagger; real runner, allocator,
// checkpoint and verification remain. The old E5b execution stays pending
// a host run: nested sandboxes and this jail's allocator cannot prove it.
onHost('E5b siblings/pair names the running owner before either worker is released', async () => {
  const held = (id: string, input: string) => ({ id, input, brief: '', arrived: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>() });
  const pair = [
    held('e3-01', 'do all eight steps of the migration'),
    held('e3-02', 'rename area1 to core across the repo'),
  ] as const;
  const sent = new Map<string, string[]>();
  const owners = new Map<string, string>();
  const b = await bootScripted(adapterOf((o) => async function* (input) {
    const list = sent.get(o.workerId) ?? [];
    list.push(input);
    sent.set(o.workerId, list);
    if (list.length === 1) {
      const c = pair.find((p) => p.input === askedOf(input));
      if (c === undefined) throw new Error(`unexpected task: ${askedOf(input)}`);
      owners.set(o.workerId, c.id);
      c.brief = input;
      c.arrived.resolve(undefined);
      await c.release.promise;
      yield { type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 1, costUsd: 0, window: null, model: null };
      yield { type: 'output', output: emptyCheckpoint({ goal: 'g', done: ['half'], remaining: ['rest'], files_touched: ['src/a.ts'] }) };
    } else {
      yield reportEvent('done');
    }
  }));
  const runs: Promise<unknown>[] = [];
  try {
    b.store.insertMemory({ text: 'Every file stays under 300 lines', kind: 'rule', tags: [], source: 'e5b' });
    const runner = b.runner;
    const [first, second] = pair;
    if (runner === null) throw new Error('missing E5b runner');
    const start = async (c: (typeof pair)[number]): Promise<void> => {
      const running = runner.run(c.id, c.input, 'implement');
      runs.push(running);
      await Promise.race([c.arrived.promise, running.then((r) => { throw new Error(`worker ended before its brief: ${JSON.stringify(r)}`); })]);
    };
    await start(first);
    const firstBrief = first.brief;
    expect(firstBrief).toContain(first.input);
    // The stored rule is printed with its #id, so this brief's report is asked which facts it used.
    expect(firstBrief).toContain(FACTS_PROMPT);
    expect(firstBrief).not.toContain('## siblings');
    expect(firstBrief).not.toContain(`task #${second.id}`);
    await start(second);
    const all = [...sent.entries()].flatMap(([worker, inputs]) => inputs.filter((text) => text.includes('## Task')).map((text) => ({ owner: owners.get(worker), text })));
    const later = all.filter(({ text }) => text.includes('## siblings'));
    expect(all).toHaveLength(2);
    expect(later).toHaveLength(1);
    expect(later.map(({ owner }) => owner)).toEqual([second.id]);
    const nextBrief = later.map(({ text }) => text).join('\n');
    expect(nextBrief).toContain(`task #${first.id} (implement,`);
    expect(nextBrief).toContain(first.input);
    expect(nextBrief).not.toContain(`task #${second.id}`);
    for (const c of pair) expect(taskState(b, c.id)).toBe('running');
    expect([...sent.values()].map((inputs) => inputs.length)).toEqual([1, 1]);
    first.release.resolve(undefined);
    await runs[0];
    expect(taskState(b, first.id)).toBe('done');
    expect(taskState(b, second.id)).toBe('running');
    second.release.resolve(undefined);
    await runs[1];
    expect(taskState(b, second.id)).toBe('done');
    for (const inputs of sent.values()) {
      expect(inputs).toHaveLength(2);
      expect(inputs[1]).toMatch(/^Continue\./u);
      expect(inputs.filter((text) => text.includes('## Task'))).toHaveLength(1);
    }
  } finally {
    for (const c of pair) c.release.resolve(undefined);
    await Promise.allSettled(runs);
    await b.stop();
  }
});


// The fourth walk (2026-11-29): a hold thrown at a resume ("paused Correction outcome … is unresolved") was said as "a
// fault in Briefy, not in your work: paused …" and drawn as a failure. A pause is thrown too, and is read by how it opens.
onHost('a pause thrown inside a run stays a pause, in its own words', async () => {
  const b = await bootScripted(adapterOf(() => async function* () { yield await Promise.resolve(reportEvent('done')); }));
  const held = pausedOutcome('its correction is unresolved');
  const probe = vi.spyOn(environment, 'workerGit').mockRejectedValue(new Error(held));
  try {
    expect(await runOne(b, '1', 'add a route')).toEqual({ ok: false, error: held });
    expect([taskState(b, '1'), b.runner?.holding()]).toEqual(['paused', []]);
  } finally {
    probe.mockRestore();
    await b.stop();
  }
});

describe('E2 brief parity', () => {
  const rules = ['Never add a co-author trailer to commits', 'Every file stays under 300 lines of code'];
  const facts = [
    'The router lives in src/core/router.ts and is deterministic',
    'The daemon listens on a unix socket at ~/.briefy/briefy.sock',
    'Memories are stored in SQLite FTS5 via src/memory/store.ts',
    'Evals live in src/evals with one runner kernel',
    'The Ink client renders src/ui/state.ts; no logic in the client',
    'Codex workers spawn codex exec per turn',
    'Latency budgets live in src/core/budgets.ts',
    'When touching the router, extend src/core/router.test.ts first',
    'Socket changes need the framing test in src/core/rpc.ts',
  ];
  const store = seedStore([...rules.map((text) => ({ text, kind: 'rule' as const })), ...facts.map((text) => ({ text, kind: 'task' as const }))]);
  const samples = [
    { id: 'e2-01', input: 'add a memory route to the router', paragraph: "I want the router to recognise sentences like 'remember that…' and route them as memory instead of chat. Please add that route to the deterministic router and keep the existing tests passing." },
    { id: 'e2-02', input: 'fix the socket framing bug', paragraph: "There's a bug in how the daemon splits incoming socket data into lines when a JSON message spans two chunks. Fix the framing so partial lines are buffered correctly." },
    { id: 'e2-03', input: 'make recall case-insensitive', paragraph: 'Recall returns nothing when the query differs only in case from the stored memory. Make the SQLite FTS5 recall case-insensitive without breaking the BM25 ordering.' },
    { id: 'e2-04', input: 'rename the budgets file', paragraph: 'The latency budgets file has an unclear name; rename it to something clearer and update every import so the build and lint stay green.' },
    { id: 'e2-05', input: 'add an eval for the daemon', paragraph: 'We have evals for latency and output; add one that exercises the daemon over its unix socket with the same runner kernel the other evals use.' },
    { id: 'e2-06', input: 'speed up codex workers', paragraph: 'Codex workers are slow because each turn spawns a new codex exec process. Investigate whether the thread can be kept warm and reduce per-turn latency.' },
    { id: 'e2-07', input: 'test the ink client reducer', paragraph: "The Ink client's state reducer has no coverage for tool events. Add tests that feed tool.called and tool.result events and assert the rendered lines." },
    { id: 'e2-08', input: 'document the memory store', paragraph: 'Write a short doc for the SQLite FTS5 memory store: schema, recall query shape, and why the curator is the only writer.' },
    { id: 'e2-09', input: 'remove the co-author trailer from the last commit', paragraph: 'The last commit accidentally carries a co-author trailer, which our rules forbid. Amend it so the trailer is gone and the hook passes.' },
    { id: 'e2-10', input: 'split the router file', paragraph: 'src/core/router.ts is getting long; split it by responsibility so each file stays well under 300 lines, and extend the router tests first.' },
  ].map((pair) => {
    const a = buildBrief(store, { line: pair.input });
    const b = buildBrief(store, { line: pair.paragraph });
    const union = new Set([...a.recalled, ...b.recalled]).size;
    const shared = new Set(a.recalled.filter((id) => b.recalled.includes(id))).size;
    const overlap = union === 0 ? 1 : shared / union;
    const framed = [a, b].every((brief) => brief.text.includes(RULES_REFERENCE) && !brief.text.includes(rules[0] ?? ''));
    return { ...pair, a, b, overlap, framed };
  });
  store.close();
  it.each(samples)('$id keeps the rules pointer and shared frame without a rules copy', ({ a, b }) => {
    expect(a.cacheKey).toBe(b.cacheKey);
    for (const brief of [a, b]) {
      expect(brief.text.split(RULES_REFERENCE)).toHaveLength(2);
      for (const rule of rules) expect(brief.text).not.toContain(rule);
    }
  });
  it('keeps all ten pairs at 90% parity with 50% recall overlap', () => {
    const failures = samples.filter((s) => !s.framed || s.overlap < 0.5).map((s) => `${s.id}: ${String(s.overlap)}`);
    expect(samples).toHaveLength(10);
    expect((samples.length - failures.length) / samples.length, failures.join(', ')).toBeGreaterThanOrEqual(0.9);
  });
});

/** Briefy's own working habits and report style: none of them is in a worker's brief. */
const HABITS = ['Before your first tool call', 'to-do list', 'Keep your work on disk as you go', 'stop after a coherent chunk', 'lessons', 'confidence', 'no story, no commit hashes', 'when: <the situation>'];

describe('buildBrief', () => {
  it('delivers goal rules only to that goal’s planner, implementer, fix and reviewer, while retaining untagged recall', async () => {
    const store = seedStore([
      { text: 'The router lives in src/core/router.ts', kind: 'task' },
      { text: 'Payments use Stripe test keys', kind: 'reference' },
    ]);
    const scoped = forRepo(store, '/r');
    const goal = scoped.addGoal('Build the sidebar');
    if (!goal.ok) throw goal.error;
    const { bus } = recording();
    const ctx = toolCtx('/r', { store: scoped, bus, curator: createCurator(scoped, bus, '/r') });
    for (const [kind, id] of [['task', 3], ['reference', 4]] as const) {
      expect(await remember.invoke({ text: `${kind}: draw actual sidebar frames`, kind, onGoal: goal.value, tags: ['visual-acceptance'] }, ctx)).toEqual({ ok: true, value: `kept m${String(id)}` });
      expect(store.memoryById(id)).toMatchObject({ ok: true, value: { tags: ['visual-acceptance', `goal:${goal.value}`], repo: '/r', source: 'turn:t1' } });
    }
    for (const [id, mode, reviewOf] of [
      ['plan', 'investigate', null],
      ['implement', 'implement', null],
      ['review', 'review', 'implement'],
      ['fix', 'implement', 'review'],
    ] as const) {
      scoped.ensureTask(id, 'Change the router', mode);
      scoped.updateTask(id, { goalId: goal.value, reviewOf });
      // The rule applies by goal even though neither the task nor the plan mentions frames.
      const brief = buildBrief(store, { line: 'Change the router', taskId: id, mode, repo: '/r' });
      expect(brief.recalled).toEqual([3, 4, 1]);
      expect(brief.text).toContain('#3 task: draw actual sidebar frames');
      expect(brief.text).toContain('#4 reference: draw actual sidebar frames');
      expect(brief.text).toContain('#1 The router lives');
      expect(brief.text).not.toContain('Payments use Stripe');
    }
    const unrelated = scoped.addGoal('Unrelated sidebar work');
    if (!unrelated.ok) throw unrelated.error;
    for (const [id, goalId] of [['other', unrelated.value], ['standalone', null]] as const) {
      scoped.ensureTask(id, 'Change sidebar frames in the router', 'implement');
      scoped.updateTask(id, { goalId });
      const brief = buildBrief(store, { line: 'Change sidebar frames in the router for g19', taskId: id, repo: '/r' });
      expect(brief.recalled).toEqual([1]);
      expect(brief.text).not.toContain('draw actual sidebar frames');
    }
    for (const taskId of [undefined, 'missing']) {
      expect(buildBrief(store, { line: 'Change sidebar frames in the router for g19', repo: '/r', ...(taskId === undefined ? {} : { taskId }) }).recalled).toEqual([1]);
    }
    expect(() => buildBrief(store, { line: 'Change sidebar frames in the router', taskId: 'implement', repo: '/other' })).toThrow('protected task belongs to a different repository');
    expect(buildBrief(store, { line: 'Change sidebar frames in the router', taskId: 'implement' }).recalled).toEqual([1]);
    const other = scoped.addGoal('Build another sidebar');
    if (!other.ok) throw other.error;
    const text = 'task: draw actual sidebar frames';
    expect(await remember.invoke({ text, kind: 'task', onGoal: other.value }, ctx)).toEqual({ ok: true, value: 'kept m5' });
    expect(await remember.invoke({ text, kind: 'task' }, ctx)).toEqual({ ok: true, value: 'kept m6' });
    expect(await remember.invoke({ text, kind: 'task', onGoal: goal.value }, ctx)).toEqual({ ok: true, value: 'already known (m3)' });
    scoped.updateTask('other', { goalId: other.value });
    const otherBrief = buildBrief(store, { line: 'Change sidebar frames', taskId: 'other', repo: '/r' });
    expect(otherBrief.recalled).toEqual([5, 6]);
    expect(buildBrief(store, { line: 'Change sidebar frames', taskId: 'standalone', repo: '/r' }).recalled).toEqual([6]);
    expect(await remember.invoke({ text, kind: 'task', onGoal: 'g999' }, ctx)).toEqual({ ok: false, error: 'no goal g999 in this repo' });
    expect(await remember.invoke({ text, kind: 'rule', onGoal: goal.value }, ctx)).toEqual({ ok: false, error: 'onGoal needs kind task or reference' });
    const elsewhere = forRepo(store, '/other').addGoal('Unrelated work');
    if (!elsewhere.ok) throw elsewhere.error;
    expect(await remember.invoke({ text, kind: 'task', onGoal: elsewhere.value }, ctx)).toEqual({ ok: false, error: `no goal ${elsewhere.value} in this repo` });
  });

  it('keeps a legacy goal instruction in its goal across implementation, fix and review briefs', async () => {
    const path = join(await tempDir(), 'goal-scope.sqlite');
    let store = seedStore([], path);
    const db = openDb(path);
    const instruction = "Owner instruction for goal g19's plan and EVERY task in it: 'make sure the UI looks extremely clean'. Draw REAL sidebar frames at BOTH 120x40 and 80x24, including actual frames in each task report. Carry this requirement into the goal's plan and every current or future implementation, fix and review task.";
    try {
      // User-supplied lead, not a read of the user's database. Its absent scope row is intentional.
      store.close();
      rewind(db, 53);
      db.prepare('INSERT INTO memories (rowid, text, tags, kind, source, at, provenance, confidence, expires_at, why, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(935, instruction, 'goal:g19 visual-acceptance', 'task', 'tool:t27', Date.parse('2026-10-16T00:00:00Z'), 'user', 1, null, '', 69);
      expect(db.prepare('SELECT COUNT(*) AS n FROM memory_scope WHERE memory_id = ?').get(935)?.['n']).toBe(0);
      store = seedStore([], path);
      for (let i = 1; i <= 20; i++) {
        const made = store.addGoal(`Existing goal ${String(i)}`);
        if (!made.ok) throw made.error;
        store.updateGoal(made.value, { repo: '/scope' });
      }
      expect(db.prepare('SELECT repo, goal_id FROM memory_scope WHERE memory_id = ?').get(935)).toEqual({ repo: '', goal_id: 'g19' });
      expect(store.memoryById(935)).toMatchObject({ ok: true, value: { source: 'tool:t27', confirmed: 69, repo: null, tags: ['goal:g19', 'visual-acceptance'] } });
      const project = store.insertMemory({ text: 'Preserve task source attribution and telemetry throughout this project', kind: 'task', repo: '/scope', source: 'fixture' });
      if (!project.ok) throw project.error;
      for (const [kind, text] of [['rule', 'Use deterministic checksums'], ['project', 'Runtime inventory lives in src/inventory.ts']] as const) {
        const kept = store.insertMemory({ kind, text, tags: ['goal:g19'], repo: '/scope', source: 'fixture' });
        if (!kept.ok) throw kept.error;
      }
      const jobs = [
        { id: 'scope-build', mode: 'implement', goalId: 'g19', line: 'Implement task source attribution' },
        { id: 'scope-fix', mode: 'implement', goalId: 'g19', line: 'Fix task source attribution' },
        { id: 'scope-review', mode: 'review', goalId: 'g19', line: 'Review task source attribution' },
        { id: 'scope-other', mode: 'implement', goalId: 'g20', line: 'Implement task source attribution' },
        { id: 'scope-alone', mode: 'implement', goalId: null, line: 'Implement task source attribution' },
        { id: 'scope-keywords', mode: 'implement', goalId: 'g19', line: 'Ship telemetry exporter' },
      ] as const;
      const briefs = jobs.map((job) => {
        const filed = store.ensureTask(job.id, job.line, job.mode);
        if (!filed.ok) throw filed.error;
        const scoped = store.updateTask(job.id, { goalId: job.goalId, repo: '/scope' });
        if (!scoped.ok) throw scoped.error;
        return buildBrief(store, { taskId: job.id, mode: job.mode, line: job.line, repo: '/scope' });
      });
      // Assert both selection and final assembly: a textual ban or artifact cleanup cannot satisfy this.
      expect({
        selectedGoal: briefs.map((brief) => brief.recalled.includes(935)),
        assembledGoal: briefs.map((brief) => brief.text.includes(instruction)),
        projectRule: briefs.map((brief) => brief.text.includes('Preserve task source attribution and telemetry throughout this project')),
        goalRule: briefs.map((brief) => brief.text.includes('Use deterministic checksums')),
        goalCard: briefs.map((brief) => brief.text.includes('Runtime inventory lives in src/inventory.ts')),
        labelled: briefs.map((brief) => brief.text.includes('(applies to goal g19)')),
      }).toEqual({
        selectedGoal: [true, true, true, false, false, true],
        assembledGoal: [true, true, true, false, false, true],
        projectRule: [true, true, true, true, true, true],
        goalRule: [true, true, true, false, false, true],
        goalCard: [true, true, true, false, false, true],
        labelled: [true, true, true, false, false, true],
      });
      expect(() => buildBrief(store, { taskId: 'scope-build', line: 'Implement task source attribution', repo: '/another' })).toThrow('protected task belongs to a different repository; no brief was built');
    } finally {
      db.close();
      store.close();
    }
    expect(() => buildBrief(store, { line: 'Implement task source attribution', repo: '/scope' })).toThrow('database is not open');
  });

  // M17 E6 reversed this test's first line. It used to read "puts the task first" — which meant every brief this
  // daemon sent began with the one line no two tasks share, so no brief had a prefix any other could hit.
  it('puts the stable bytes first, names the rules file, and carries only the recalled facts that match the line', () => {
    const store = seedStore([
      { text: 'Never add a co-author trailer', kind: 'rule' },
      { text: 'The router lives in src/core/router.ts', kind: 'task' },
      { text: 'Payments use Stripe test keys', kind: 'task' },
    ]);
    const brief = buildBrief(store, { line: 'add a memory route to the router' });
    expect(brief.text.startsWith('## rules\nWork only inside the current directory')).toBe(true);
    expect(brief.text).toContain('## task\nadd a memory route to the router');
    expect(brief.text.indexOf('## project card')).toBeLessThan(brief.text.indexOf('## task'));
    expect(brief.text).toContain(RULES_REFERENCE);
    expect(brief.text).toContain('## task rules\n- #2 The router lives in src/core/router.ts');
    expect(brief.text).not.toContain('Payments use Stripe test keys');
    expect(brief.recalled).toEqual([2]);
    expect(brief.tokens).toBeLessThanOrEqual(8000);
    const again = buildBrief(store, { line: 'add a memory route to the router' });
    expect(again.text).toBe(brief.text);
    // The second task of this repo begins with the same bytes as the first: that is the whole of E6's mechanism,
    // and the share it covers is the ceiling on the hit rate E79 measures.
    const next = buildBrief(store, { line: 'add a second route to the router' });
    expect(next.cacheKey).toBe(brief.cacheKey);
    const head = next.text.indexOf('## task');
    expect(head).toBeGreaterThan(0);
    expect(next.text.slice(0, head)).toBe(brief.text.slice(0, head));
    expect(next.prefixTokens).toBeGreaterThan(0);
  });

  // F-e79 file ledger (M17 E6, R23): sets/e79.jsonl e79-01 "add a health endpoint" and
  // e79-02 "add a metrics endpoint" move unchanged into the labelled table below.
  // e79/run.ts reader/judge -> "E79 %s shares its recorded stable head and starts the next task warm":
  // retain FILES, both actual runner inputs (second adds " and a test for it"), first input per spawn,
  // byte-prefix coverage through ## Task, and actual second task.started warmth. First start is cold.
  // Cache-read, spent and token-share values remain printed measurements, never a provider gate.
  // core/brief.test.ts "writes every stable segment first, whatever order they are declared in, and
  // keys on exactly those bytes" holds assembly. workers/pool.test.ts "keeps the spare when it was
  // warmed on the model the task asks for — that identity is the 0 ms" keeps actual reuse identity;
  // "throws the spare away when it was warmed without one, which every task would pay once a role
  // names a model" keeps its negative twin. Only duplicate run/set and MORE/npm entries may retire.
  // A real pool: inside the worker jail, scratch's socket-path preflight fails before a worker starts (S242).
  onHost.each([['e79-01', 'add a health endpoint'], ['e79-02', 'add a metrics endpoint']])(
    'E79 %s shares its recorded stable head and starts the next task warm',
    async (id, input) => {
      const captures: { workerId: string; text: string | null }[] = [];
      const adapter = adapterOf((spawn) => {
        const captured: (typeof captures)[number] = { workerId: spawn.workerId, text: null };
        captures.push(captured);
        return async function* (text) {
          captured.text ??= text;
          yield await Promise.resolve(reportEvent('read the brief'));
        };
      });
      const cwd = await fixtureRepo(PREFIX_FILES, 'base');
      const { b, seen } = await observe(adapter, cwd);
      try {
        const firstRun = await runOne(b, `${id}-first`, input);
        expect(firstRun, JSON.stringify(firstRun)).toMatchObject({ ok: true });
        const nextRun = await runOne(b, `${id}-second`, `${input} and a test for it`);
        expect(nextRun, JSON.stringify(nextRun)).toMatchObject({ ok: true });
        const starts = seen.filter((e) => e.type === 'task.started');
        expect(starts.map((e) => e.taskId)).toEqual([`${id}-first`, `${id}-second`]);
        expect(starts[0]?.reason).not.toContain(WARM_PREFIX);
        expect(starts[1]?.reason).toContain(WARM_PREFIX);
        // The tests-first leg rotates away from the announced lease and back to the builder.
        // Follow that actual chain rather than confusing an initial spare with the brief's reader.
        const readers = starts.map((start) => {
          let worker = start.workerId;
          for (const e of seen) {
            if (e.type === 'worker.rotated' && e.taskId === start.taskId) {
              expect(e.from).toBe(worker);
              worker = e.to;
            }
          }
          return worker;
        });
        const recorded = captures.filter((c) => c.text !== null);
        expect(recorded.map((c) => c.workerId)).toEqual(readers);
        const [first = '', next = ''] = recorded.map((c) => c.text ?? '');
        expect(first).toContain(`## Task\n${input}`);
        expect(next).toContain(`## Task\n${input} and a test for it`);
        const head = next.indexOf('## Task'), shared = commonPrefix(first, next);
        expect(head).toBeGreaterThan(0);
        expect(first.slice(0, head)).toBe(next.slice(0, head));
        expect(shared).toBeGreaterThanOrEqual(head);
        const usage = b.store.usage({ taskId: `${id}-second` });
        const cacheRead = usage.ok ? usage.value.reduce((n, r) => n + r.cacheRead, 0) : 0;
        const prefixTokens = approxTokens(next.slice(0, shared)), briefTokens = approxTokens(next);
        write(`${id} share=${String(prefixTokens / briefTokens)} target=${String(CACHE.hitRate)} tokens=${String(prefixTokens)}/${String(briefTokens)} cacheRead=${String(cacheRead)}`);
      } finally {
        await b.stop();
      }
    },
  );

  // Row 52, item 3: a report names the facts its work stood on, and it can only name what it was shown a handle for.
  it('prints each recalled fact’s id beside it, the handle a report names it by', () => {
    const store = seedStore([
      { text: 'This repo is an Ink client on a unix socket', kind: 'project' },
      { text: 'The router lives in src/core/router.ts', kind: 'task' },
    ]);
    const text = buildBrief(store, { line: 'add a memory route to the router' }).text;
    expect(text).toContain('## project card\n- #1 This repo is an Ink client on a unix socket');
    expect(text).toContain('## task rules\n- #2 The router lives in src/core/router.ts');
  });

  // S179: #544's worker probed its agent's login files to learn whether a stand could log in and was parked for it.
  // A standing safety rule: every mode carries it.
  // Briefy's own habits go to no project: how to work there is its own instructions'. A committer is told the gate
  // and nothing about how to test, save or declare; a reviewer never runs the checks again on the tree the verifier passed.
  it('tells every worker that logins, keys, tokens and the keychain are never probed, and none of Briefy’s own habits', () => {
    const rule = 'Logins, keys, tokens and the keychain are never visible inside the jail: never probe for one, not even to see whether it exists.';
    const habits = ['run only your touched files’ tests', 'never the whole suite', 'passes when its file runs alone', 'never rerun the whole suite for it', 'Before asking anyone, look', 'gets run: run it once and quote the tail of its output', 'Reject padding: no `expect(true)`', 'Keep each finished part on disk', 'Where none proves this change, add one', 'run it once', 'the one full pass'];
    const gate = 'Briefy runs the checks .briefy.json declares at your base on your commit, and their result is the gate: never change or remove one of them.';
    const reviewed = 'Briefy already ran its checks on this tree: never run them again; run one test only to prove a finding.';
    const store = seedStore([]);
    for (const mode of MODES) {
      const brief = buildBrief(store, { line: 'add a route', mode, host: MAC });
      const front = brief.text.slice(0, brief.text.indexOf('## task'));
      expect(front).toContain(rule);
      expect(front).toContain('uses a stand-in, or reports that part as host-only');
      for (const habit of habits) expect(brief.text).not.toContain(habit);
      expect(front.includes(gate)).toBe(mode !== 'review');
      expect(front.includes(reviewed)).toBe(mode === 'review');
      expect(front).not.toContain('run its checks');
      expect(front).not.toContain('a gate, a long eval');
      expect(brief.droppedItems['rules']).toEqual([]);
    }
    expect(buildBrief(store, { line: 'add a route' }).text).toContain(rule);
    expect(buildBrief(store, { line: 'add a route' }).cites).toBe(false);
  });

  it('tells the worker the machine, shell and jail it was given, and to read them where it was given none', () => {
    const store = seedStore([]);
    const front = (host?: HostEvidence): string => {
      const text = buildBrief(store, { line: 'add a route', ...(host === undefined ? {} : { host }) }).text;
      return text.slice(0, text.indexOf('## task'));
    };
    const mac = front(MAC);
    expect(mac).toContain('This host is macOS, with BSD tools');
    expect(mac).toContain('Your shell is zsh: an unmatched glob is an error');
    expect(mac).toContain('You run inside the seatbelt jail, marked BRIEFY_JAILED=seatbelt: never unset or override that mark');
    expect(mac).toContain('never rewrite an expected output to what the jail produced');
    expect(mac).toContain('macOS refuses a sandbox nested inside it');
    expect(mac).toContain('It has no network');
    const linux = front({ platform: 'linux', shell: '/usr/bin/bash', jail: 'bwrap', net: 'https' });
    expect(linux).toContain('This host is Linux, with GNU tools');
    expect(linux).toContain('Your shell is bash');
    expect(linux).toContain('marked BRIEFY_JAILED=bwrap');
    expect(linux).toContain('Its network is https out and loopback.');
    for (const other of ['macOS', 'zsh', 'seatbelt', 'nested']) expect(linux).not.toContain(other);
    const open = front({ platform: 'freebsd', shell: '/usr/local/bin/fish', jail: 'off', net: 'proxied' });
    expect(open).toContain('This worker runs unconfined: the jail is off.');
    expect(open).not.toContain('BRIEFY_JAILED');
    expect(front({ ...MAC, jail: 'off', open: true })).toContain('This worker runs unconfined: its work was typed at this machine.');
    const told = 'a command or a check of this task that installs git hooks may fail';
    expect([front({ ...MAC, jail: 'off', open: true }).includes(told), front({ ...MAC, jail: 'off', open: true, hooksFolder: true }).includes(told)]).toEqual([false, true]);
    expect(open).toContain('This host is freebsd: check a tool’s flags before relying on them.');
    expect(open).toContain('Your shell is fish: quote a glob or a variable');
    // What `SHELL` holds is repeated only when it is a file name.
    expect(front({ ...MAC, shell: '/bin/z sh; rm -rf ~' })).toContain('No shell is named here: write POSIX sh.');
    expect(front({ ...MAC, shell: '' })).toContain('No shell is named here');
    const unread = front();
    expect(unread).toContain('run `uname -s` and `echo $SHELL`');
    for (const told of ['macOS', 'Linux', 'zsh', 'BRIEFY_JAILED']) expect(unread).not.toContain(told);
    // The same machine gives the same front, so the reading costs no task its prompt cache; another machine another.
    const key = (host: HostEvidence): string => buildBrief(store, { line: 'add a route', host }).cacheKey;
    expect(key(MAC)).toBe(buildBrief(store, { line: 'add a second route', host: MAC }).cacheKey);
    expect(key(MAC)).not.toBe(key({ ...MAC, shell: '/bin/bash' }));
  });

  // The production path: `legs.ts briefFor` reads the host off the daemon and the jail off the lease. The jail is
  // turned off here so the test runs on any machine; the shell is stubbed so what it says is known. Its real pool
  // needs the host: inside the worker jail, scratch's socket-path preflight fails before a worker starts (S242).
  onHost.each([
    ['available', ''],
    ['missing', 'git unavailable to workers: git is not on the daemon PATH'],
    ['broken', 'git unavailable to workers: license refused'],
    ['different resolution', 'git unavailable to workers: worker shell /bin/zsh resolves git to /other/git instead of /daemon/git'],
  ] as const)('delivers the standing brief with available or missing Git and rejects installed Git failures: %s', async (git, diagnostic) => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    vi.stubEnv('SHELL', '/bin/zsh');
    const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    const sent: string[] = [];
    const b = await bootScripted(
      adapterOf(() => async function* (input) {
        sent.push(input);
        yield await Promise.resolve(reportEvent('done'));
      }),
      cwd,
    );
    const probe = vi.spyOn(environment, 'workerGit');
    if (git !== 'available') probe.mockResolvedValue({ ok: false, error: diagnostic, ...(git === 'missing' ? { missing: 'git' as const } : {}) });
    try {
      const started = await b.runner?.run('1', 'add a route', 'implement');
      expect(probe.mock.calls[0]?.[0]).toBe(cwd);
      if (git === 'broken' || git === 'different resolution') {
        expect(started).toEqual({ ok: false, error: diagnostic });
        expect(sent).toEqual([]);
      } else {
        const machine = process.platform === 'darwin' ? 'This host is macOS' : process.platform === 'linux' ? 'This host is Linux' : `This host is ${process.platform}`;
        // What the hand-back needs: where the work is committed, the report's fields, and that nothing is pushed.
        for (const told of ['Briefy commits your uncommitted work with that message when you report', 'brief, the brief id you were given, copied exactly', 'Do not push or open a pull request yourself', 'This worker runs unconfined: the jail is off.', machine, 'Your shell is zsh'])
          expect(sent[0], JSON.stringify(started)).toContain(told);
        // How to work is the project's and the CLI's own: no narration, to-do list, pacing or report style of Briefy's.
        expect(HABITS.filter((habit) => sent[0]?.includes(habit))).toEqual([]);
        expect(sent[0]).not.toContain('carries no reading of the host');
      }
    } finally {
      probe.mockRestore();
      await b.stop();
      vi.unstubAllEnvs();
    }
  });

  // Decision 26, 2026-11-16: told to by this line, all 8 plan-CLI workers of the bench read AGENTS.md in their first
  // call, though their CLI had already loaded the same rules under its own file name. Which route loads it is the
  // route's own word (`Capability.rulesLoaded`, pinned for that CLI in its worker's tests).
  it('points the worker at its rules file only on a route whose CLI does not load it, and changes nothing else', async () => {
    const h = bootHarness('/r');
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    const on = (capability: Capability): Promise<string> => {
      const lease = { ...held, mode: 'implement' as const, worker: { ...held.worker, capability } };
      return briefFor(answerRunner(h, lease).options, { ...legProgress('1', lease), line: 'add a route' });
    };
    await withLegReads(h, async () => {
      const told = await on(capabilityNamed('raw-openai', 'api'));
      const loaded = await on({ ...capabilityNamed('codex', 'plan'), rulesLoaded: true });
      expect(told.split(RULES_REFERENCE)).toHaveLength(2);
      expect(loaded).not.toContain(RULES_REFERENCE);
      expect(told.split('\n').filter((line) => !line.includes(RULES_REFERENCE))).toEqual(loaded.split('\n'));
    });
  });

  it('briefs the user’s own work with what they keep and their own tasks, says once what it leaves out, and briefs any other as before', async () => {
    const h = bootHarness('/r'), own = new Set(['1', '2', '20']);
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    for (const [text, kept] of [['ANOTHER’S: a route goes in one.ts', {}], ['BEFORE: a route goes in two.ts', { owner: true, before: true }], ['THEIRS: a route goes in three.ts', { owner: true }]] as const) h.store.insertMemory({ text, kind: 'decision', source: 'turn:t1', repo: '/r', ...kept });
    h.store.insertMemory({ text: 'workflow “log in” — browser, learned on 2 sites (a, b): []', kind: 'workflow', source: 'workflows', provenance: 'curator', repo: '/r' });
    h.bus.subscribe((e) => void h.store.appendEvent(e));
    // The user's own running task comes after more of other senders' than a brief lists.
    const running = Array.from({ length: 9 }, (_, i) => String(i + 10)).concat('20');
    for (const id of ['1', '2', '3', ...running]) h.store.ensureTask(id, `task ${id} of a route`, 'implement');
    for (const id of running) h.store.updateTask(id, { state: 'running', repo: '/r' });
    const goal = h.store.addGoal('add the routes'), goalId = goal.ok ? goal.value : '';
    h.store.updateGoal(goalId, { repo: '/r' });
    for (const id of ['1', '2']) h.store.updateTask(id, { goalId, repo: '/r' });
    const of = (id: string, open = {}): Promise<string> => {
      const lease = { ...held, ...open, mode: 'implement' as const };
      return briefFor({ ...answerRunner(h, lease).options, config: () => ({ context: [{ name: 'code', command: ['index-server'], url: '' }, { name: 'theirs', command: ['own-index'], url: '', here: true }] }), ownContext: (each) => own.has(each), traced: (each) => own.has(each) }, { ...legProgress(id, lease), line: 'add a route' });
    };
    const says = (brief: string): readonly boolean[] => ['ANOTHER’S', 'BEFORE', 'THEIRS', 'task 15 of', 'task 20 of'].map((part) => brief.includes(part));
    await withLegReads(h, async () => {
      expect([says(await of('1')), says(await of('1')), says(await of('2'))]).toEqual([1, 2, 3].map(() => [false, false, true, false, true]));
      expect(says(await of('3')).slice(0, 3)).toEqual([true, true, true]);
      // A worker that started open is told no more once its work is no longer the user's alone.
      expect(says(await of('3', { open: true }))).toEqual([false, false, true, false, true]);
      const said = h.seen.flatMap((e) => (e.type === 'task.alert' && e.detail.startsWith('This work is not told') ? [[e.taskId, e.detail]] : []));
      expect(said).toEqual([['1', 'This work is not told of 2 lines of memory not recorded as yours, nor of #10, #11, #12, #13, #14, #15, #16, #17, #18, running beside it for others, which may change the same files, nor of 1 context server not recorded as added by you. `/import` at this machine’s own terminal makes 1 line and 1 context server of these yours; a line you say at this machine is used']]);
    });
  });

  // A local worker was not told where the repo's tests live: the brief now carries the declared checks.
  it('tells the worker the repo’s declared checks, read from its checkout at the base, with the files each covers', async () => {
    const repo = await fixtureRepo({ 'a.txt': 'a\n', '.briefy.json': JSON.stringify({ checks: [{ name: 'test', run: 'npm test', covers: ['src/**'] }, { name: 'lint', run: 'npx eslint .' }] }) }, 'declare checks');
    const h = bootHarness('/r');
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    const lease = { ...held, mode: 'implement' as const, worktree: { ...held.worktree, path: repo, base: 'HEAD' } };
    await withLegReads(h, async () => {
      const brief = await briefFor(answerRunner(h, lease).options, { ...legProgress('1', lease), line: 'add a route' });
      expect(brief).toContain('- test: `npm test` · covers src/**\n- lint: `npx eslint .`');
      expect(brief.indexOf('- test: `npm test`')).toBeLessThan(brief.indexOf('add a route'));
    });
  });

  it('tells the worker its work lands as separate commits only where they were asked for and the repository keeps them', async () => {
    const h = recordedHarness();
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    const told = async (repo: string, commits?: 'separate'): Promise<boolean> => {
      const filed = h.store.addTask('add a route', 'implement');
      if (!filed.ok) throw filed.error;
      h.bus.emit({ type: 'task.created', taskId: filed.value, brief: 'add a route', compiled: null, commits });
      const lease = { ...held, mode: 'implement' as const, taskId: filed.value, worktree: { ...held.worktree, path: repo, base: 'HEAD' } };
      return (await briefFor({ ...answerRunner(h, lease).options, repo }, { ...legProgress(filed.value, lease), line: 'add a route' })).includes('This work lands as separate commits.');
    };
    const plain = await fixtureRepo({ 'a.txt': 'a\n' }, 'first');
    const squashes = await fixtureRepo({ '.briefy.json': JSON.stringify({ checks: [], merge: 'squash' }) }, 'land by squash');
    await withLegReads(h, async () => {
      expect([await told(plain, 'separate'), await told(plain), await told(squashes, 'separate')]).toEqual([true, false, false]);
    });
  });

  // A rule memory's own cap left out was never said to the worker, and a cut hand-over was counted, not kept.
  it('keeps every line it has no room for in one file of the worker’s own, and says which parts and where', async () => {
    const scratch = await tempDir(), h = bootHarness('/r');
    const rules = Array.from({ length: 200 }, (_, i) => `rule ${String(i)} ${'x'.repeat(80)}`), handed = Array.from({ length: 400 }, (_, i) => `handed ${String(i)} ${'y'.repeat(40)}`);
    for (const rule of rules) typedRule(h.store, rule);
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    const told = async (jail: typeof held.jail, handoffText: string): Promise<string> => {
      const lease = { ...held, mode: 'implement' as const, jail };
      return briefFor(answerRunner(h, lease).options, { ...legProgress('1', lease), line: 'add a route', handoffText });
    };
    await withLegReads(h, async () => {
      const brief = await told({ ...held.jail, scratch }, handed.join('\n'));
      const file = join(scratch, 'brief-left-out.md'), rest = await readFile(file, 'utf8');
      expect(brief).toMatch(/Cut for size, left out of this brief: rules \(\d+\), handoff \(\d+\)\. All of it is in /u);
      expect(brief).toContain(file);
      for (const line of handed) expect(brief.includes(line) || rest.includes(line)).toBe(true);
      // What memory's cap left out of the rules file the worker reads is here, whole.
      const kept = compileMemory(h.store, '/r').rules;
      for (const rule of rules) expect(kept.includes(rule) || rest.includes(rule)).toBe(true);
      expect(await told(held.jail, handed.join('\n'))).toContain('It could not be kept in a file.');
    });
  });

  // The leg's own line says a short reviewer job: what it is held to and was cut is a file of its own, said as its evidence.
  it('gives a short reviewer leg its cut rules in a file of its own scratch, as part of its evidence', async () => {
    const scratch = await tempDir(), h = bootHarness('/r');
    for (const i of Array.from({ length: 200 }, (_, n) => n)) typedRule(h.store, `rule ${String(i)} ${'x'.repeat(80)}`);
    const held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); });
    const lease = { ...held, mode: 'review' as const, jail: { ...held.jail, scratch } };
    await withLegReads(h, async () => {
      const brief = await briefFor(answerRunner(h, lease).options, { ...legProgress('1', lease), mode: 'review', line: `Review it.\n\n${SHORT_REVIEW} Read only the supplied evidence.` });
      const file = join(scratch, 'brief-left-out.md');
      expect(brief).toContain(`It is part of the evidence supplied to you, in ${file}: read it before you decide`);
      expect(await readFile(file, 'utf8')).toMatch(/^## rules\n/u);
    });
  });

  it('says nothing of a cut where the brief holds everything', async () => {
    const h = bootHarness('/r'), held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); }), scratch = await tempDir();
    const lease = { ...held, mode: 'implement' as const, jail: { ...held.jail, scratch } };
    await withLegReads(h, async () => {
      expect(await briefFor(answerRunner(h, lease).options, { ...legProgress('1', lease), line: 'add a route' })).not.toContain('Cut for size');
      expect(await readdir(scratch)).toEqual([]);
    });
  });

  it('tells a browse task, and no other, that its page closes with it and to report the address instead', () => {
    const store = seedStore([]);
    const told = (mode: 'browse' | 'implement' | 'investigate' | 'review' | 'run'): boolean => buildBrief(store, { line: 'find the article and leave it open', mode }).text.includes('Never report a page as left open; give its final address in your report instead.');
    expect(told('browse')).toBe(true);
    for (const mode of ['implement', 'investigate', 'review', 'run'] as const) expect(told(mode), mode).toBe(false);
    store.close();
  });

  it('never carries the compiled rules or the feedback — the worktree file does — but keeps the card', () => {
    const store = seedStore([
      { text: 'Never add a co-author trailer', kind: 'rule' },
      { text: 'You prefer tables over prose', kind: 'feedback' },
      { text: 'This repo is an Ink client on a unix socket', kind: 'project' },
    ]);
    const text = buildBrief(store, { line: 'add a co-author check to the commit hook' }).text;
    expect(text).not.toContain('Never add a co-author trailer');
    expect(text).not.toContain('You prefer tables over prose');
    // The card is grounding, not a constraint: E19 measured 1 exploratory call with it and 5 without.
    expect(text).toContain('## project card\n- #3 This repo is an Ink client on a unix socket');
    expect(text.split('This repo is an Ink client on a unix socket')).toHaveLength(2);
  });

  // A handoff over its 1.5k cap is cut from the bottom, so what sits at the bottom decides what a successor
  // loses. It used to be `failed_attempts` — the one list the research says an in-place compaction drops, and
  // the one thing a fresh session cannot re-derive. `done` and `decisions` are in git and on the board.
  it('cuts a long handoff from the bottom: the don\'t-repeat list survives, `done` is what goes', () => {
    const many = (n: number, prefix: string, pad: number): string[] => Array.from({ length: n }, (_, i) => `${prefix} ${String(i)} ${'x'.repeat(pad)}`);
    const cp = emptyCheckpoint({ goal: 'migrate the store', remaining: many(10, 'still to do', 40), failed_attempts: many(25, 'did not work', 100), done: many(20, 'already done', 180), decisions: many(20, 'decided', 180) });
    const text = handoff(cp, null).text;
    expect(approxTokens(text)).toBeGreaterThan(2000);
    const brief = buildBrief(seedStore([]), { line: 'migrate the store', handoff: text });
    const dropped = brief.droppedItems['handoff'] ?? [];
    for (const kept of [...cp.failed_attempts, ...cp.remaining]) expect(brief.text).toContain(`- ${kept}`);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.filter((l) => !l.startsWith('- already done') && !l.startsWith('- decided'))).toEqual([]);
    expect(approxTokens(brief.text)).toBeLessThanOrEqual(BRIEF.total);
  });
  // Investigate #517: the places the last leg found ride the same 1.5k segment. Over the cap, `decisions` still goes
  // first and `done` next; the goal, the to-do and the found places stay, each found line whole.
  it('keeps the found places inside the handoff cap, cutting decisions then done first', () => {
    const many = (n: number, prefix: string, pad: number): string[] => Array.from({ length: n }, (_, i) => `${prefix} ${String(i)} ${'x'.repeat(pad)}`);
    const found = Array.from({ length: 8 }, (_, i) => ({ path: `src/f${String(i)}.ts`, line: i + 1, claim: `the cap is read here ${'y'.repeat(60)}` }));
    const cp = emptyCheckpoint({ goal: 'migrate the store', remaining: many(5, 'still to do', 40), found, done: many(30, 'already done', 180), decisions: many(20, 'decided', 180) });
    const brief = buildBrief(seedStore([]), { line: 'migrate the store', handoff: handoff(cp, null).text });
    const segment = brief.text.slice(brief.text.indexOf('## handoff'));
    expect(segment).toContain('goal: migrate the store');
    for (const f of found) expect(segment).toContain(`- ${f.path}:${String(f.line)} — ${f.claim}`);
    const dropped = brief.droppedItems['handoff'] ?? [];
    expect(dropped.filter((l) => !l.startsWith('- already done') && !l.startsWith('- decided') && l !== 'decisions:')).toEqual([]);
    // Decisions go before done: a done line is cut only once every decision is.
    expect(dropped.some((l) => l.startsWith('- already done'))).toBe(true);
    expect(segment).not.toContain('- decided');
    expect(approxTokens(segment)).toBeLessThanOrEqual(BRIEF.handoff + approxTokens('## handoff\n'));
  });
});

// What the user said to a task after its brief rides above the brief and says it wins over its line.
describe('the user’s word above the brief', () => {
  const at = (hour: number, minute: number): number => new Date(2026, 9, 15, hour, minute).getTime();
  const said = (store: ReturnType<typeof seedStore>, e: Stamped): void => {
    store.appendEvent(e);
  };
  const goalFor = (store: ReturnType<typeof seedStore>, owner: string): string => {
    const scoped = forRepo(store, '/r');
    const goal = scoped.addGoal('Keep settled decisions', owner);
    if (!goal.ok) throw goal.error;
    scoped.ensureTask('215', 'Follow the goal', 'implement');
    scoped.updateTask('215', { goalId: goal.value });
    return goal.value;
  };

  // Were `/resume 279 Take your option (a), I authorise it` to ride only the handoff, below the brief's "never edit a
  // test", its worker would fail again on a test edit only the user can authorise.
  it('puts task #279’s /resume words above its task line, saying they win, and nothing without a task id', () => {
    const store = seedStore([]);
    said(store, { type: 'task.told', taskId: '279', text: 'Take your option (a), I authorise it', seq: 1, at: at(16, 44), repo: '/r' });
    const line = 'Fix S112\nConstraint: never edit a test';
    const text = buildBrief(store, { line, taskId: '279' }).text;
    const owner = text.indexOf(`## ${OWNERS_SEGMENT}`);
    expect(text.indexOf('## rules')).toBeLessThan(owner);
    expect(owner).toBeLessThan(text.indexOf('## task'));
    expect(text.indexOf('## task')).toBeLessThan(text.indexOf('never edit a test'));
    expect(text.slice(owner, text.indexOf('## task'))).toBe(`## ${OWNERS_SEGMENT}\n${OWNERS_PRECEDENCE}\n- 2026-10-15 16:44 you said: Take your option (a), I authorise it\n\n`);
    expect(buildBrief(store, { line }).text).not.toContain(OWNERS_SEGMENT);
    expect(buildBrief(store, { line, taskId: '280' }).text).not.toContain(OWNERS_SEGMENT);
  });

  // 2026-11-29: a worker read the chat's reading of a person's line (409 words from 48), and never the line.
  it('puts the line the person typed above the task the chat wrote from it, whole, saying the line wins', () => {
    const store = seedStore([]);
    const filed = store.ensureTask('281', 'Cut a 30 second Short titled "Opening day"', 'implement');
    const row = store.task('281');
    if (!filed.ok || !row.ok || row.value === null) throw new Error('no task row');
    store.updateTask('281', { repo: '/r' });
    said(store, { type: 'task.created', taskId: '281', brief: row.value.brief, owner: 'make a short from these for the opening day', compiled: null, seq: 1, at: row.value.at, repo: '/r' });
    const brief = buildBrief(store, { line: 'Cut a 30 second Short titled "Opening day"\nDone when: the title reads "Opening day"', taskId: '281', repo: '/r' }).text;
    const above = brief.slice(brief.indexOf(`## ${OWNERS_SEGMENT}`), brief.indexOf('## task')).split('\n');
    expect(above.slice(0, 4)).toEqual([`## ${OWNERS_SEGMENT}`, OWNERS_PRECEDENCE, 'When this task was filed, the owner typed this to Briefy’s chat:', 'make a short from these for the opening day']);
    expect(above[4]).toContain('Where the task goes against the line, the line wins.');
  });

  it('tells the worker and the reviewer when the chat or a plan wrote the done-when and limits, and nothing where the person did or nobody knows', async () => {
    const h = bootHarness('/r'), held = answerLease(async function* () { yield await Promise.resolve(reportEvent('unused')); }), line = 'add the box\nDone when: it opens\nConstraint: no new library';
    const heard = async (kind: 'delegated' | 'goal' | 'typed' | null, brief = line): Promise<readonly (readonly string[])[]> => {
      const filed = kind === null ? h.store.addTask(brief, 'implement') : h.store.addTaskFrom({ kind, ref: 't1' }, brief, 'implement');
      const row = filed.ok ? h.store.task(filed.value) : filed;
      if (!row.ok || row.value === null) throw new Error('no task row');
      const lease = { ...held, mode: 'implement' as const, taskId: row.value.id };
      const told = await briefFor(answerRunner(h, lease).options, { ...legProgress(row.value.id, lease), line: brief });
      return [told, reviewLineOf(row.value)].map((text) => text.split('\n').filter((l) => l.endsWith(', not the owner.')));
    };
    const both = (said: string): readonly (readonly string[])[] => [[said], [said]];
    await withLegReads(h, async () => {
      expect(await heard('delegated')).toEqual(both('Briefy’s chat wrote the Done when and constraints of this task, not the owner.'));
      expect(await heard('goal', 'add the box\nDone when: it opens')).toEqual(both('The goal’s plan wrote the Done when of this task, not the owner.'));
      expect([await heard('delegated', 'add the box'), await heard('typed'), await heard(null)]).toEqual([[[], []], [[], []], [[], []]]);
    });
  });

  it('inherits goal decisions only within the brief’s repository, even when task and goal repositories match', () => {
    const store = seedStore([]);
    const inherited = 'The owner settled it: preserve the existing test.';
    const goal = goalFor(store, inherited);
    const input = { line: 'Follow the goal', taskId: '215' };
    expect(buildBrief(store, { ...input, repo: '/r' }).text).toContain(`For goal ${goal}, you said:\n${inherited}`);
    expect(() => buildBrief(store, { ...input, repo: '/other' })).toThrow('protected task belongs to a different repository');
    const text = buildBrief(store, { ...input, repo: '' }).text;
    expect(text).not.toContain(inherited);
    expect(text).not.toContain(OWNERS_SEGMENT);
    expect(text).toContain('## task\nFollow the goal');
  });

  // The third walk (2026-11-28): the first review of every bigger change in a goal failed at once, "protected goal
  // requirements exceed the worker brief budget". The review job (its diff and files, capped at source) is no part of
  // the budget the goal's words must fit in.
  it('carries a goal’s words beside a review job bigger than the whole brief budget', () => {
    const store = seedStore([]);
    const settled = 'The owner settled it: no runtime dependencies.';
    goalFor(store, settled);
    const job = Array.from({ length: 2 * BRIEF.total }, (_, i) => `+ changed line ${String(i)}`).join('\n');
    const brief = buildBrief(store, { line: `Review the change\n${SPEC_HEAD}\nAccept: the tests pass\n${REVIEW_HEAD}\nThe diff:\n${job}`, taskId: '215', repo: '/r', mode: 'review' });
    expect(brief.tokens).toBeGreaterThan(BRIEF.total);
    expect(brief.text).toContain(settled);
    expect(brief.text).toContain(`+ changed line ${String(2 * BRIEF.total - 1)}`);
    expect(brief.droppedItems[OWNERS_SEGMENT]).toEqual([]);
  });

  // A review of a merge-in task must not fail on "protected goal requirements exceed the worker brief budget". Its line
  // already holds the goal's words (the reviewed task's settled scope, ~4k tokens), and the user's segment must not
  // write the same words again.
  it('writes a goal’s words once when the review line already carries them', () => {
    const store = seedStore([]);
    goalFor(store, Array.from({ length: 300 }, (_, i) => `Decision ${String(i)}: keep compare, CSV export and validation.`).join('\n'));
    const words = protectedTaskGoal(store, '215');
    expect(approxTokens(words)).toBeGreaterThan(BRIEF.total / 2);
    const scope = `The owner's decisions on scope for task #215 are settled.\n${words}`;
    const brief = buildBrief(store, { line: `Review the change task #215 made on this branch: merge main\n${scope}\n${SPEC_HEAD}\nAccept: the tests pass\n${REVIEW_HEAD}\nThe diff:\n+ resolved`, taskId: '215', repo: '/r', mode: 'review' });
    expect(brief.text.split(words)).toHaveLength(2);
    expect(brief.text).toContain(`## task\nReview the change task #215 made on this branch: merge main\n${scope}`);
    expect(brief.droppedItems['task']).toEqual([]);
    expect(brief.tokens).toBeLessThanOrEqual(BRIEF.total);
  });

  // A brief is never failed for its size, and the user's words are never cut.
  it('keeps growing goal decisions whole, however long, and builds the brief', () => {
    const store = seedStore([]);
    const goal = goalFor(store, '');
    for (const count of [1, 600, 1200]) {
      const decisions = Array.from({ length: count }, (_, i) => `Decision ${String(i)}: Preserve applicable instructions and report unfinished work.`).join('\n');
      store.updateGoal(goal, { owner: decisions });
      const brief = buildBrief(store, { line: 'Follow the goal', taskId: '215', repo: '/r' });
      const words = `${OWNERS_PRECEDENCE}\n${protectedTaskGoal(store, '215')}`;
      if (count === 1) expect(brief.tokens).toBeLessThanOrEqual(BRIEF.total);
      expect(brief.text).toContain('## task\nFollow the goal');
      expect(brief.text).toContain(words);
      expect(brief.included[OWNERS_SEGMENT]).toBe(1);
      expect(brief.droppedItems[OWNERS_SEGMENT]).toEqual([]);
    }
  });

  // The spec must have no cap of its own that drops its last lines, the user's Done-when among them, unsaid.
  it('keeps a long spec whole, and says what context was cut for size', () => {
    const store = seedStore([]);
    const accepts = Array.from({ length: 400 }, (_, i) => `Accept: WHEN line ${String(i)} is read, THE SYSTEM SHALL keep it`).join('\n');
    const brief = buildBrief(store, { line: `Follow the goal\n${SPEC_HEAD}\n${accepts}`, repo: '/r', handoff: Array.from({ length: 2000 }, (_, i) => `handed ${String(i)}`).join('\n') });
    expect(brief.text).toContain('WHEN line 399 is read');
    expect(brief.droppedItems['spec']).toEqual([]);
    expect(brief.left.find(([part]) => part === 'handoff')?.[1].length).toBeGreaterThan(0);
  });

  // A pasted log past the hard limit would fail on the vendor's "prompt too long", read as the worker's fault.
  it('cuts the middle of user words past the hard limit, saying how much, and keeps both ends', () => {
    const store = seedStore([]);
    const goal = goalFor(store, '');
    store.updateGoal(goal, { owner: `FIRST LINE\n${'log line\n'.repeat(60_000)}LAST LINE` });
    const brief = buildBrief(store, { line: 'Follow the goal', taskId: '215', repo: '/r' });
    expect(brief.text).toContain('FIRST LINE');
    expect(brief.text).toContain('LAST LINE');
    expect(brief.text).toContain("characters of the owner's text]");
    expect(brief.droppedItems[OWNERS_SEGMENT]).toEqual([]);
    expect(brief.tokens).toBeLessThan(110_000);
  });

  // A task handed over from one pool worker to another: the user's card answer keeps the cited IDs in the short merge
  // message, and the next worker must not take them out to match the brief.
  it('carries task #215’s 04:51 card answer across a handover, above the task and the handoff, however full the brief', () => {
    const store = seedStore([]);
    const scoped = forRepo(store, '/r');
    const inherited = `Keep the cited IDs.\n\nThe owner settled it: preserve the existing test and fix the implementation.\n${'Keep the settlement whole. '.repeat(12)}`;
    const goal = scoped.addGoal('Shorten merge messages', inherited);
    if (!goal.ok) throw goal.error;
    scoped.ensureTask('215', 'Shorten the merge message', 'implement');
    store.updateTask('215', { goalId: goal.value });
    said(store, { type: 'task.answered', taskId: '215', question: 'Keep the cited IDs in the short merge message?', answer: 'Yes, keep them', from: 'user', seq: 1, at: at(4, 51), repo: '/r' });
    const cp = emptyCheckpoint({ goal: 'shorten the merge message', remaining: ['drop what the brief calls noise'], decisions: Array.from({ length: 40 }, (_, i) => `decided ${String(i)} ${'x'.repeat(180)}`) });
    const siblings = Array.from({ length: 40 }, (_, i) => `task #${String(300 + i)} ${'y'.repeat(300)}`);
    const brief = buildBrief(store, { line: 'Shorten the merge message\nConstraint: drop the cited IDs\nSpec:\nAccept: WHEN shortening, THE SYSTEM SHALL drop the cited IDs', handoff: handoff(cp, null).text, siblings, taskId: '215', repo: '/r' });
    const owner = brief.text.indexOf(`## ${OWNERS_SEGMENT}`);
    expect(owner).toBeGreaterThan(0);
    expect(owner).toBeLessThan(brief.text.indexOf('## task'));
    expect(owner).toBeLessThan(brief.text.indexOf('## handoff'));
    expect(brief.text).toContain(`For goal ${goal.value}, you said:\n${inherited}`);
    expect(brief.text.indexOf(inherited)).toBeLessThan(brief.text.indexOf('Constraint: drop the cited IDs'));
    expect(brief.text.indexOf(inherited)).toBeLessThan(brief.text.indexOf('Accept: WHEN shortening'));
    expect(brief.text).toContain('Goal decisions stay settled for every task of that goal');
    expect(brief.text).toContain('Where they differ from the task, its constraints or its spec below, these win');
    expect(brief.text).toContain("They never lift repository rules, the rules above, the sandbox, a card or a secret's protection");
    expect(brief.text).toContain('- 2026-10-15 04:51 you answered "Keep the cited IDs in the short merge message?": Yes, keep them');
    expect(brief.included[OWNERS_SEGMENT]).toBeGreaterThan(0);
    expect(brief.droppedItems[OWNERS_SEGMENT] ?? []).toEqual([]);
    expect(buildBrief(store, { line: 'Standalone task' }).text).not.toContain(inherited);
    store.updateGoal(goal.value, { owner: '' });
    const cleared = buildBrief(store, { line: 'No inherited words', taskId: '215', repo: '/r' }).text;
    expect(cleared).not.toContain(inherited);
    expect(cleared).toContain('Original goal line:\nShorten merge messages');
  });
});
