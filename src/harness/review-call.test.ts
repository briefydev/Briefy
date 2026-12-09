// One call, the diff, the other model (fix 4): which rung the review is put to, what it is handed, and what its
// answer has to be for the call to count as a review at all.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requiredTask } from '../memory/task-completion.js';
import { REVIEW } from '../core/budgets.js';
import { err, ok } from '../core/result.js';
import type { Rung } from './ladder.js';
import { reviewerRung, reviewInOneCall } from './review-call.js';
import { assertReviewRoute, reviewerHarness } from './review-fixture.js';
import { fileReviewTask, independentReviewAssignments, reviewerAsk, reviewLineOf } from './review-session.js';
import { buildBrief } from './brief.js';
import { floorSpec, withSpec } from './spec.js';
import { reviewNameOf, workNamed } from './review-name.js';
import { ownCallsInWorkers, type OwnCallsWord } from '../core/config.js';
import { createAssign, type Assign, type Placement } from './assign.js';
import { reviewInBatches } from './review-batches.js';
import { recheckFix } from './recheck.js';
import { filedTask, reportDone } from './fixture.js';
import { taskIn } from '../memory/store.js';
import { commitFiles, fixtureRepo, headSha } from '../workers/fixture.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { createCapacity } from './capacity.js';
import { createSwitcher } from './task-switch.js';
import { announce, type Leg } from './legs.js';
import { NO_REPORT, parseWorkerOutput } from '../workers/report.js';
import { git } from './results.js';
import { workerReplies } from './model-fixture.js';
import { answerInWorker } from './worker-answer.js';
import type { RoleRow } from './roles.js';
import { rowNews } from './row-news.js';
import { fakeDone } from './completion-fixture.js';
import { SCRIPTED } from '../evals/scripted.js';
import { KEYS } from '../providers/keys.js';
import { asAdapterId, type WorkerAdapter } from '../workers/adapter.js';
import { quotaStub } from '../evals/kit.js';

afterEach(() => { vi.useRealTimers(); setCatalog(EMPTY_CATALOG); });

const assignment = (order: readonly Placement[]): Assign => ({ rank: () => order, fitted: () => Promise.resolve(), reason: () => '', roles: () => [], modelOn: () => null, policy: () => 'balanced', setPolicy: () => Promise.resolve(), pin: () => ok(''), pins: () => ({}) });

const savedAssignment = () => {
  const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
  const other = asAdapterId(KEYS.find((k) => k.plan.adapter !== 'codex')?.plan.adapter ?? '');
  if (other === null) throw new Error('missing second plan adapter');
  const models = ['x-opus-5-5', 'x-opus-5', 'x-sonnet-6'];
  const adapter = (id: Placement['adapter'], listed = models, billed = false): WorkerAdapter => ({
    capability: { ...SCRIPTED, id, models: listed, quota: billed ? 'api' : 'plan' },
    spawn: () => { throw new Error('assignment must not spawn'); },
  });
  const adapters = [adapter('codex-native'), adapter(other), adapter('raw-openai', ['x-opus-7'], true)];
  const filed = r.h.store.addTask('Review goal g1 against its Done when', 'review', {
    originalRequest: 'Judge the diff, report and test output', operation: 'answer', targetId: null, fixId: null, goalId: null, repo: null, evidence: 'diff and report and test output',
    inputState: { writers: ['codex-native:x-opus-5-5', 'codex-native:x-sonnet-6'] },
  });
  if (!filed.ok) throw filed.error;
  r.h.store.updateTask(filed.value, { taskPin: `${other}:x-opus-5` });
  const base = createAssign({
    store: r.h.store, adapters: () => adapters, chosen: () => ({ reviewer: `${other}:x-sonnet-6` }), repoPolicy: () => 'full',
    quota: quotaStub(), fronts: () => [], saved: { policy: 'balanced', pin: '' }, save: () => Promise.resolve(), front: () => '', outcomes: () => new Map(),
  });
  return { id: filed.value, other, guard: independentReviewAssignments(base, () => true, r.h.store) };
};

describe('an answer reviewer’s saved route', () => {
  it('keeps the route the task was pinned to', () => {
    const t = savedAssignment();
    expect(t.guard.rank({ taskId: t.id, mode: 'review' })).toEqual([{ adapter: t.other, model: 'x-opus-5' }]);
  });
});

/** Reconstruct the assignment from the persisted filing, with none of the first runner's memory. */
const filedReviewer = (word: OwnCallsWord) => {
  const r = reviewerHarness({ word, answer: '{"findings":[]}' });
  const filed = fileReviewTask(r.job.session, 'a bounded reviewer job', 'review', { from: 'writer-branch', against: 'writer-cli:gpt-5.4' });
  if (!filed.ok) throw new Error(filed.error);
  const order: readonly Placement[] = [{ adapter: 'raw-openai', model: 'gpt-5.5' }, { adapter: 'raw-openai', model: 'gpt-5.4' }];
  const guard = independentReviewAssignments(assignment(order), () => ownCallsInWorkers(r.job.config(), r.job.folder), r.h.store);
  return { r, id: filed.value, guard, order };
};

/** A rung that answers with the text given and records what it was asked. */
const rung = (name: string, answer: string, asked: string[] = []): Rung => ({ name, ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(answer)); } });

const LADDER: readonly Rung[] = [rung('plan-session:model-a', '{"findings":[]}'), rung('plan-session:model-b', '{"findings":[]}'), rung('api-key:model-c', '{"findings":[]}')];

/** Goal judges need the real protected parent, not a display id without a stored goal. */
const reviewGoal = (h: ReturnType<typeof reviewerHarness>['h'], line: string): string => {
  const goal = h.store.addGoal(line, 'Keep the original Done when and use an independent reviewer');
  if (!goal.ok) throw goal.error;
  return goal.value;
};

describe('which model reviews', () => {
  it('the cheapest rung whose model is not the one that wrote the change (A11), and the cheapest of all otherwise', () => {
    expect(reviewerRung(LADDER, 'vendor-cli:model-a')?.name).toBe('plan-session:model-b');
    expect(reviewerRung(LADDER, 'other-cli:model-c')?.name).toBe('plan-session:model-a');
    // A writer whose model is unknown collides with nothing; a ladder of one model is that model.
    expect(reviewerRung(LADDER, 'vendor-cli')?.name).toBe('plan-session:model-a');
    expect(reviewerRung([LADDER[0] ?? rung('', '')], 'vendor-cli:model-a')?.name).toBe('plan-session:model-a');
    expect(reviewerRung([], 'vendor-cli:model-a')).toBeNull();
  });

  it('reads the live reviewer role for each goal check rather than caching the first route’s model', async () => {
    const answer = '{"verdict":"met","gap":""}';
    const r = reviewerHarness({ word: 'on', answer });
    const pin = vi.fn<Assign['pin']>().mockReturnValue(ok('pinned'));
    let reviewer = 'gpt-6-sol';
    const roles: Assign['roles'] = () => [{ role: 'reviewer', model: `codex-native:${reviewer}`, by: 'chosen for this role', why: '' }];
    const { run } = workerReplies(r.h, [answer, answer]);
    const worker = answerInWorker({ ...r.h, runner: { run }, reviewer: {
      assign: { ...assignment([{ adapter: 'codex-native', model: 'gpt-6-sol' }]), pin, roles },
      offers: () => [{ id: 'codex-native', models: ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.2-sol'].map((model) => ({ model, efforts: [] })) }],
    } });
    const firstGoal = reviewGoal(r.h, 'First goal');
    const nextGoal = reviewGoal(r.h, 'Next goal');
    expect(await worker('Judge the first goal', { mode: 'review', goalId: firstGoal, writers: ['codex-native:gpt-6.1-sol'] })).toEqual(ok(answer));
    reviewer = 'gpt-6.2-sol';
    expect(await worker('Judge the next goal', { mode: 'review', goalId: nextGoal, writers: ['codex-native:gpt-6.1-sol'] })).toEqual(ok(answer));
    expect(pin.mock.calls).toEqual([['1', 'codex-native:gpt-6-sol'], ['2', 'codex-native:gpt-6.2-sol']]);
    expect(taskIn(r.h.store, '1')?.goalId).toBe(firstGoal);
    expect(taskIn(r.h.store, '2')?.goalId).toBe(nextGoal);
    expect(taskIn(r.h.store, '2')?.lastAction).toBe('codex-native:gpt-6.2-sol — configured reviewer; no writer used this model');
  });

  it.each([
    { models: ['gpt-6-luna', 'gpt-6-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol'], reviewer: 'gpt-6-sol', picked: 'gpt-6-sol', ownerNamed: '' },
    { models: ['gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol'], reviewer: 'gpt-6.1-sol', picked: 'gpt-6-sol', ownerNamed: '' },
    { models: [], reviewer: 'gpt-6-sol', picked: 'gpt-6-sol', ownerNamed: '' },
    { models: ['gpt-6.1-sol', 'gpt-6-astra'], reviewer: 'gpt-6.1-sol', picked: 'gpt-6-astra', ownerNamed: 'gpt-6-astra' },
    // No unused owner-named or Sol model: the existing rule takes the cheapest unused one, and the row says why.
    { models: ['gpt-6.1-sol', 'gpt-6-astra'], reviewer: 'gpt-6.1-sol', picked: 'gpt-6-astra', ownerNamed: '', fellBack: true },
    // Every offered model is a writer's. These pinned "no call at all" (A11, 2026-11-03); the owner's decision 6
    // (2026-11-16) superseded it: the writer's own model reviews in a fresh session, and the row says so.
    { models: ['gpt-6.1-sol'], reviewer: 'gpt-6.1-sol', picked: 'gpt-6.1-sol', ownerNamed: '', only: true },
    { models: [], reviewer: 'gpt-6.1-sol', picked: 'gpt-6.1-sol', ownerNamed: '', only: true },
  ].flatMap((at) => [{ ...at, fallback: false }, { ...at, fallback: true }]))('pins the goal judge’s permitted reviewer, else the existing fallback with its reason, and a writer’s own model only where none is unused ($reviewer, $models, fallback $fallback, owner $ownerNamed)', async ({ models, reviewer, picked, fallback, ownerNamed, fellBack, only }) => {
    const answer = '{"verdict":"met","gap":""}';
    const r = reviewerHarness({ word: 'on', answer });
    const offRows = rowNews(r.h.store, r.h.bus, () => true);
    const pin = vi.fn<Assign['pin']>().mockReturnValue(ok('pinned'));
    const order: readonly Placement[] = [
      { adapter: 'codex-native', model: reviewer },
      ...(fallback ? [{ adapter: 'raw-ollama' as const, model: 'gpt-6-astra' }] : []),
    ];
    const roles: readonly RoleRow[] = [
      { role: 'worker', model: 'codex-native:gpt-6.1-sol', by: 'chosen for this role', why: '' },
      { role: 'reviewer', model: `codex-native:${reviewer}`, by: 'chosen for this role', why: '' },
      // A detected default is not permission to use another tier.
      { role: 'tester', model: `codex-native:${ownerNamed || 'gpt-6-astra'}`, by: ownerNamed === '' ? 'detected default' : 'chosen for this role', why: '' },
      // The chat's own model is no permission for a reviewer tier, and a choice naming no model permits none.
      { role: 'front', model: 'codex-native-thread:gpt-6-luna', by: 'chosen for this role', why: '' },
      { role: 'tester', model: 'codex-native', by: 'chosen for this role', why: '' },
    ];
    const assign = independentReviewAssignments({ ...assignment(order), pin, roles: () => roles }, () => true, r.h.store);
    const { run } = workerReplies(r.h, [answer]);
    const worker = answerInWorker({ ...r.h, runner: { run }, reviewer: { assign, offers: () => [
      { id: 'codex-native', models: models.map((model) => ({ model, efforts: [] })) },
      { id: 'raw-ollama', models: [{ model: 'gpt-6.1-sol', efforts: [] }] },
    ] } });
    const goalId = reviewGoal(r.h, 'Judge the completed work against its Done when');
    const result = await worker(`Judge goal ${goalId} against its Done when`, { mode: 'review', goalId, writers: ['codex-native:gpt-6.1-sol', 'codex-native:gpt-6.1-sol'] });
    {
      expect(result).toEqual(ok(answer));
      const answerTask = requiredTask(r.h.store, '1');
      expect(answerTask.goalId).toBe(goalId);
      expect(pin).toHaveBeenCalledWith('1', `codex-native:${picked}`);
      expect(run).toHaveBeenCalledTimes(1);
      const reason = only === true ? `codex-native:${reviewer} was used by a writer, and every offered model was used by a writer: reviewed in a fresh session of the only model set up`
        : reviewer !== 'gpt-6.1-sol' ? 'configured reviewer; no writer used this model'
        : fellBack === true ? `codex-native:${reviewer} was used by a writer; no unused model is named by an owner role or in its family, so the existing fallback took the cheapest unused model`
          : `codex-native:${reviewer} was used by a writer; unused model ${ownerNamed === '' ? 'in the reviewer model family' : 'named by an owner role'}`;
      const lastAction = `codex-native:${picked} — ${reason}`;
      expect(run.mock.calls[0]?.slice(2)).toEqual(['review', { answer: true, taskAt: answerTask.at, against: 'codex-native:gpt-6.1-sol', assignmentReason: lastAction }]);
      expect(taskIn(r.h.store, '1')?.lastAction).toBe(lastAction);
      expect(r.h.seen.filter((e) => e.type === 'task.row').at(-1)).toMatchObject({ taskId: '1', row: { lastAction } });
    }
    offRows();
  });

  it.each([
    { available: 'codex-native:gpt-6-sol', permitted: [], reason: 'configured reviewer; no writer used this model' },
    { available: 'codex-native:gpt-6.2-sol', permitted: [], reason: 'codex-native:gpt-6-sol is unavailable; unused model in the reviewer model family' },
    { available: 'codex-native:gpt-6-astra', permitted: ['other:gpt-6-astra'], reason: 'codex-native:gpt-6-sol is unavailable; unused model named by an owner role' },
    { available: 'codex-native:gpt-6-luna', permitted: [], reason: 'codex-native:gpt-6-sol is unavailable; no unused model is named by an owner role or in its family, so the existing fallback took the cheapest unused model' },
  ])('returns the identity, callable rung and selection reason ($available)', ({ available, permitted, reason }) => {
    const offered = rung(available, '');
    const picked = reviewerRung([offered], 'writer:gpt-6.1-sol', { preferred: 'codex-native:gpt-6-sol', writers: [], permitted });
    expect(picked).toEqual(ok({ identity: available, rung: offered, reason }));
  });

  it('takes the existing fallback, never a writer’s model, when no reviewer model is configured', () => {
    expect(reviewerRung(LADDER, 'vendor-cli:model-a', { preferred: 'codex-native', writers: [], permitted: [] }))
      .toEqual(ok({ identity: 'plan-session:model-b', rung: LADDER[1], reason: 'no reviewer model is configured, so the existing fallback took the cheapest unused model' }));
    // Every offered model a writer's: this pinned a refusal (A11), which the owner's decision 6 (2026-11-16) superseded.
    expect(reviewerRung(LADDER, 'vendor-cli:model-a', { preferred: 'codex-native', writers: ['a:model-b', 'b:model-c'], permitted: [] }))
      .toEqual(ok({ identity: 'plan-session:model-b', rung: LADDER[1], reason: 'no reviewer model is configured, and every offered model was used by a writer: reviewed in a fresh session of a writer’s own model' }));
  });

  // A writer naming no model rules out its own sign-in's routes, and a role choice naming none permits no tier:
  // neither fails the whole selection.
  it.each([
    { case: 'modelless writer on no offered sign-in', writers: ['unknown'], permitted: [], picked: 'plan-session:model-a' },
    { case: 'modelless writer on an offered sign-in', writers: ['plan-session'], permitted: [], picked: 'api-key:model-c' },
    { case: 'empty role choice', writers: [], permitted: [''], picked: 'plan-session:model-a' },
  ])('keeps selecting past a policy identity that names no model ($case)', ({ writers, permitted, picked }) => {
    const reason = 'codex-native:gpt-6-sol is unavailable; no unused model is named by an owner role or in its family, so the existing fallback took the cheapest unused model';
    expect(reviewerRung(LADDER, '', { preferred: 'codex-native:gpt-6-sol', writers, permitted }))
      .toEqual(ok({ identity: picked, rung: LADDER.find((r) => r.name === picked), reason }));
  });
});

describe('the call', () => {
  it('hands the model the review line, the diff and the shape to answer in, and reads the findings back', async () => {
    const asked: string[] = [];
    const answer = 'Here you go:\n```json\n{"findings":[{"path":"src/sum.ts","line":4,"severity":"blocker","claim":"walks past the end"}]}\n```';
    const said = await reviewInOneCall({ line: 'Review the change task #7 made', diff: 'diff --git a/src/sum.ts', wrote: 'vendor-cli:model-a', rungs: [rung('plan-session:model-b', answer, asked)] });
    expect(said.ok && said.value.by).toBe('plan-session:model-b');
    expect(said.ok && said.value.findings).toEqual([{ path: 'src/sum.ts', line: 4, severity: 'blocker', claim: 'walks past the end' }]);
    // A change that does not do what was asked has a place to be reported: the nearest changed line.
    expect(asked[0]).toContain('where the change does not do what the task asked, that is a finding too');
    expect(asked[0]).toContain('Review the change task #7 made');
    expect(asked[0]).toContain('The diff:\ndiff --git a/src/sum.ts');
    expect(asked[0]).toContain('"findings"');
    expect(asked[0]).not.toContain('"review_check":null');
  });

  it('hands the touched files whole beside the diff, and says a guess about unseen code is no finding (2026-09-24 drive)', async () => {
    const asked: string[] = [];
    await reviewInOneCall({ line: 'l', diff: 'd', files: '--- src/entries.js\nexport function remove() {}', wrote: '', rungs: [rung('r:m', '{"findings":[]}', asked)] });
    expect(asked[0]).toContain('The files it touches, whole:\n--- src/entries.js\nexport function remove() {}');
    expect(asked[0]).toContain('A claim about code you were not shown is a guess, not a finding');
  });

  it('cuts a diff past the budget and says so, rather than sending it whole', async () => {
    const asked: string[] = [];
    await reviewInOneCall({ line: 'l', diff: 'x'.repeat(REVIEW.oneCallChars + 10), wrote: '', rungs: [rung('r:m', '{"findings":[]}', asked)] });
    expect(asked[0]).toContain(`… diff cut at ${String(REVIEW.oneCallChars)} characters`);
    expect(asked[0]).toContain(`The diff:\n${'x'.repeat(REVIEW.oneCallChars)}\n… diff cut`);
    expect(asked[0]).not.toContain('x'.repeat(REVIEW.oneCallChars + 1));
  });

  it('refuses a malformed direct check by key and keeps an explicit reason', async () => {
    const ask = (review_check: unknown) => reviewInOneCall({ line: 'review', diff: 'code', wrote: '', rungs: [rung('r:m', JSON.stringify({ findings: [], review_check }))] });
    const invalid = await ask({ file: 'proof/check.cjs', content: 'assert.ok(true)' });
    expect(!invalid.ok && invalid.error).toContain('review_check.run');
    const reason = { reason: 'The required hardware is unavailable.' };
    expect(await ask(reason)).toMatchObject({ ok: true, value: { findings: [], check: reason } });
  });

  it('is an error — the caller’s cue for a session — with no ladder, a model that failed, or an answer that is not findings', async () => {
    expect((await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [] })).ok).toBe(false);
    const failed: Rung = { name: 'r:m', ask: () => Promise.resolve(err('timed out')) };
    expect(await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [failed] })).toEqual(err('timed out'));
    const prose = await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [rung('r:m', 'Looks fine to me.')] });
    expect(!prose.ok && prose.error).toBe('r:m answered something other than findings');
    // One finding with no path or line beside a whole one: dropping it filed the rest as the whole review.
    const halfPlaced = JSON.stringify({ findings: [{ path: 'src/a.ts', line: 1, severity: 'nit', claim: 'a name' }, { severity: 'must-fix', claim: 'it does not do what was asked' }] });
    for (const answer of ['{}', '{"reason":"looks fine"}', '{"findings":null}']) {
      expect(await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [rung('r:m', answer)] }))
        .toEqual(err('r:m answered something other than findings'));
    }
    // A list that lost an item is refused whole, in words that are true of it: what it held is said, never "something else".
    const lost = 'a finding in it had no path, line or known severity';
    expect(await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [rung('r:m', '{"findings":[{"severity":"must-fix"}]}')] })).toEqual(err(`r:m's list is no verdict: ${lost}`));
    expect(await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [rung('r:m', halfPlaced)] }))
      .toEqual(err(`r:m's list is no verdict: ${lost} — it held: unplaced must-fix — it does not do what was asked · nit src/a.ts:1 — a name`));
  });
});

const FOUND = { path: 'src/a.ts', line: 1, severity: 'must-fix', claim: 'still divides by zero' } as const;
const NO_ANSWER = 'the reviewer left no valid findings answer';
const ANSWER = JSON.stringify({ findings: [FOUND] });
const fixRows = (r: ReturnType<typeof reviewerHarness>, branch: string) => {
  const ofId = filedTask(r.h, 'divide safely', { branch });
  const fixId = filedTask(r.h, 'fix division', { branch: 'HEAD', adapter: 'writer-cli', model: 'model-a' });
  const of = taskIn(r.h.store, ofId);
  const fix = taskIn(r.h.store, fixId);
  if (of === undefined || fix === undefined) throw new Error('missing task');
  return { ofId, fixId, of, fix };
};

/** A filed review row's name, and what its filing said of it, oldest first. */
const filedName = (r: ReturnType<typeof reviewerHarness>, id: string) => {
  const said = r.h.store.events(id, 10, ['task.created', 'task.renamed']);
  if (!said.ok) throw said.error;
  return { name: taskIn(r.h.store, id)?.name, said: [...said.value].sort((a, b) => a.seq - b.seq).map((e) => (e.type === 'task.renamed' ? `${e.type}=${e.name}` : e.type)) };
};

// The review race of 2026-12-03 (E173): the one-call review refused 8 of 43 known-good diffs. The claims below are cut
// from those rows (an edge real use seldom meets, a scope worry with no failing input) and from the planted defects it
// rightly caught (an ordinary input that breaks the request): only a confirmed, common failure still blocks.
describe('a blocker stands only on its own confirmation', () => {
  const UNSHOWN = 'not a blocker, as no ordinary use is shown to meet it';
  const answered = async (finding: Record<string, unknown>) => {
    const asked: string[] = [];
    const called = await reviewInOneCall({ line: 'l', diff: 'd', wrote: '', rungs: [rung('r:m', JSON.stringify({ findings: [{ path: 'src/a.js', line: 1, severity: 'must-fix', ...finding }] }), asked)] });
    return { asked, found: called.ok ? called.value.findings : [] };
  };

  it.each([
    { case: 'a surrogate pair in a non-BMP name (c-initials)', claim: '`w[0]` takes the first UTF-16 code unit, not the first letter.', input: "initials('\\u{1E922}\\u{1E923}') gives two unpaired surrogates", reach: 'rare', why: UNSHOWN },
    { case: 'a ratio past 2^53 (o-5b7ed214)', claim: 'multipleOf(7) accepts 2**60.', input: 'z.number().multipleOf(7).parse(2**60) succeeds', reach: 'rare', why: UNSHOWN },
    { case: 'a scope worry with no failing input (o-a38ab4a8)', claim: 'This change is outside the task and was not finished.', input: '', reach: 'common', why: 'not a blocker, as it names no input that goes wrong' },
    { case: 'a reach the reviewer could not settle', claim: 'A cycle not wrapped in z.lazy may lose its default.', input: 'z.input(Node) on a recursive object', reach: 'unknown', why: UNSHOWN },
  ])('sets down an unconfirmed blocker to a nit that says why, and keeps it ($case)', async ({ claim, input, reach, why }) => {
    const { found } = await answered({ claim, input, reach });
    expect(found.map((f) => [f.path, f.line, f.severity])).toEqual([['src/a.js', 1, 'nit']]);
    expect(found[0]?.claim).toContain(why);
    expect(found[0]?.claim).toContain(claim);
  });

  it.each([
    { case: 'retry calls once too often (d-retry-extra)', claim: 'The loop runs times+1 passes.', input: 'retry(fail, 3) calls fn 4 times' },
    { case: 'the boundary of a discount (d-discount-boundary)', claim: '`total > 100` leaves out 100 itself.', input: 'discounted(100) returns 100, not 90' },
  ])('keeps a confirmed, common failure blocking, without the confirmation words ($case)', async ({ claim, input }) => {
    const { asked, found } = await answered({ claim, input, reach: 'common' });
    expect(found).toEqual([{ path: 'src/a.js', line: 1, severity: 'must-fix', claim }]);
    expect(asked[0]).toContain('confirm it against the code shown');
  });

  it('keeps a blocker in the older shape, with neither word, as it was said', async () => {
    const { found } = await answered({ claim: 'It does not do what was asked.' });
    expect(found).toEqual([{ path: 'src/a.js', line: 1, severity: 'must-fix', claim: 'It does not do what was asked.' }]);
  });
});

describe('review jobs on the existing worker path', () => {
  it.each(['off', 'on'] as const)('%s: quick review returns findings and excludes the writer from a separate session', async (word) => {
    const r = reviewerHarness({ word, answer: ANSWER });
    const result = await reviewInOneCall({ line: 'Review the change', diff: '+a / 0', wrote: 'writer-cli:model-a', rungs: [r.rung], job: { ...r.job, from: 'task-7' } });
    expect(result).toEqual(ok({ findings: [FOUND], by: 'review-cli:model-b' }));
    assertReviewRoute(r, word, 1);
    if (word === 'on') {
      expect(r.starts[0]).toMatchObject({ mode: 'review', against: 'writer-cli:model-a', from: 'task-7' });
      expect(r.starts[0]?.line).toContain('Read only the supplied evidence');
      expect(r.starts[0]?.line).toContain('findings in report.findings');
    }
  });

  // Everything after a review brief's `Spec:` took the spec's 800-token cap unless a worker wrote the spec, so a long
  // spec Briefy wrote pushed the diff and the answer instructions out of the quick review's brief (`spec.ts REVIEW_HEAD`).
  // The spec is whole as well: its own cap dropped lines from its end, the owner's Done-when among them, without a word,
  // so it carries no cap now (the owner, 2026-12-05, `brief.ts WHOLE`).
  it('keeps the diff and the answer instructions whole beside a long writer-less spec, and the spec whole too', async () => {
    const r = reviewerHarness({ word: 'on', answer: ANSWER });
    const line = 'divide safely\nDone when: dividing by zero is refused';
    const doneWhen = Array.from({ length: 80 }, (_, i) => `case ${String(i)} returns its exact quotient without rounding`);
    const brief = withSpec(line, floorSpec({ line, mode: 'implement', size: 'large', doneWhen, checks: [], feedback: [], lessons: [] }));
    const diff = Array.from({ length: 200 }, (_, i) => `+export const q${String(i)} = (a: number, b: number): number => a / b;`).join('\n');
    await reviewInOneCall({ line: reviewLineOf({ id: '7', brief, base: 'abc' }, 'attached'), diff, wrote: 'writer-cli:model-a', rungs: [r.rung], job: { ...r.job, from: 'task-7' } });
    const built = buildBrief(r.h.store, { line: r.starts[0]?.line ?? '', mode: 'review' });
    expect(built.text).toContain(`The diff:\n${diff}`);
    expect(built.text).toContain('Return one report with the requested findings in report.findings and the check source in report.review_check.');
    expect(built.droppedItems['review']).toEqual([]);
    expect(built.droppedItems['spec']).toEqual([]);
    expect(built.text).toContain(doneWhen.at(-1));
    // A full session's asks sit after the spec in the same way.
    expect(buildBrief(r.h.store, { line: reviewLineOf({ id: '7', brief, base: 'abc' }), mode: 'review' }).text).toContain('Done when: findings listed by severity with file:line, and review_check source or a specific reason no check can run returned in the same report');
  });

  it('off sends the same prompt and token cap as the existing direct call', async () => {
    const r = reviewerHarness({ word: 'off', answer: ANSWER });
    const calls: unknown[] = [];
    const direct: Rung = { name: r.rung.name, ask: (...args) => { calls.push(args); return r.rung.ask(...args); } };
    const input = { line: 'review', diff: '+x', decided: 'keep x', files: 'x', wrote: 'writer-cli:model-a', rungs: [direct] };
    const before = await reviewInOneCall(input);
    expect(await reviewInOneCall({ ...input, job: r.job })).toEqual(before);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(r.starts).toEqual([]);
  });

  it.each(['off', 'on'] as const)('%s: batched review returns every part without a direct call when on', async (word) => {
    const r = reviewerHarness({ word, answer: ANSWER });
    const repo = await fixtureRepo({ 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' }, 'base');
    const base = headSha(repo);
    await commitFiles(repo, { 'src/a.ts': `${'a'.repeat(30_000)}\n`, 'src/b.ts': `${'b'.repeat(30_000)}\n` }, 'change');
    const id = filedTask(r.h, 'review both files', { state: 'done', branch: 'HEAD', base });
    const row = taskIn(r.h.store, id);
    if (row === undefined) throw new Error('missing task');
    // A restart between two parts must find the whole batch on record: every part is saved before the first starts.
    const start = r.job.session.start;
    const saved: string[][] = [];
    const job = { ...r.job, session: { ...r.job.session, start: (...a: Parameters<typeof start>) => {
      if (saved.length === 0) {
        const batch = taskIn(r.h.store, a[0])?.shortRequest?.inputState.batchId;
        const rows = r.h.store.tasks();
        saved.push(rows.ok ? rows.value.filter((t) => batch !== undefined && t.shortRequest?.inputState.batchId === batch && t.shortRequest.inputState.batchSize === 2).map((t) => t.id) : []);
      }
      start(...a);
    } } };
    const result = await reviewInBatches({ store: r.h.store, repo, row, line: 'Review', decided: '', wrote: 'writer-cli:model-a', rungs: [r.rung], job });
    expect(result).toEqual(ok({ findings: [FOUND, FOUND], by: 'review-cli:model-b', head: headSha(repo) }));
    assertReviewRoute(r, word, 2);
    if (word === 'on') {
      expect(saved).toEqual([r.starts.map((s) => s.id)]);
      expect(new Set(r.starts.map((s) => s.id)).size).toBe(2);
      expect(r.starts[0]?.line).toContain('part 1 of 2');
      expect(r.starts[1]?.line).toContain('part 2 of 2');
    }
  });

  it.each(['off', 'on'] as const)('%s: fix re-check returns the finding that still stands against the fix', async (word) => {
    const r = reviewerHarness({ word, answer: (prompt) => prompt.includes('You check the findings') ? '{"tests":[]}' : ANSWER });
    const repo = await fixtureRepo({ 'src/a.ts': 'a / 0\n' }, 'base');
    const base = headSha(repo);
    await commitFiles(repo, { 'src/a.ts': 'b / 0\n' }, 'fix');
    const { ofId, fixId, of, fix } = fixRows(r, base);
    // As `review.ts jobFor(fix, of)` hands it: the task the fix answers to, and the fix it re-checks.
    const accept = 'Accept: WHEN it divides, THE SYSTEM SHALL refuse zero';
    const named = { ...of, name: 'divider', brief: `divide safely\nSpec:\nSize: small\nLegs: one task fits, 0 call sites\n${accept}` };
    const job = { ...r.job, of: named, fix };
    const result = await recheckFix(repo, { of: named, fix, had: [FOUND], job },(i) => reviewInOneCall({ ...i, rungs: [r.rung], job }), r.rung);
    expect(result).toEqual({ found: [FOUND], by: 'review-cli:model-b', why: '', head: headSha(repo), rootHead: base });
    assertReviewRoute(r, word, 2);
    const prompt = word === 'on' ? r.starts[0]?.line : r.asked[0];
    expect(prompt).toContain(`Re-check fix #${fixId} of task #${ofId}`);
    expect(prompt).toContain(`Original requirements:\ndivide safely\nSpec:\n${accept}\n`);
    expect(prompt).toContain(FOUND.claim);
    if (word === 'on') expect(r.starts[0]?.against).toBe('writer-cli:model-a');
    const name = `Re-check #${fixId} for #${ofId} · divider`;
    expect(r.starts.map((s) => filedName(r, s.id))).toEqual(r.starts.map(() => ({ name, said: ['task.created', `task.renamed=${name}`] })));
  });

  it.each([
    { name: 'empty structured findings with omitted confidence', report: { findings: [], notes: '' }, cleared: true },
    { name: 'empty structured findings with null confidence', report: { findings: [], notes: '', confidence: null }, cleared: true },
    { name: 'an explicit structured verdict ahead of notes', report: { findings: [], notes: ANSWER }, cleared: true },
    { name: 'legacy empty findings in notes', report: { notes: '{"findings":[]}' }, cleared: true },
    { name: 'JSON notes without findings', report: { notes: '{}' }, cleared: false, why: NO_ANSWER },
    { name: 'JSON reasoning without findings', report: { notes: '{"reason":"looks fine"}' }, cleared: false, why: NO_ANSWER },
    { name: 'malformed findings in notes', report: { notes: '{"findings":[{"severity":"must-fix"}]}' }, cleared: false, why: NO_ANSWER },
    { name: 'omitted findings with positive confidence', report: { confidence: 0.9, notes: '' }, cleared: false, why: NO_ANSWER },
    { name: 'null findings', report: { findings: null, notes: '{}' }, cleared: false, why: NO_ANSWER },
    { name: 'filtered malformed findings', report: { findings: [{ severity: 'must-fix' }], confidence: 0.9, notes: '' }, cleared: false, why: NO_ANSWER },
    { name: 'one finding kept beside one dropped for want of a path and line', report: { findings: [FOUND, { severity: 'must-fix', claim: 'it does not do what was asked' }], notes: '' }, cleared: false, why: "the reviewer's list is no verdict: a finding in it had no path, line or known severity — it held: must-fix src/a.ts:1 — still divides by zero" },
  ])('settles a stored re-check only on an explicit verdict: $name', async ({ report, cleared, why }) => {
    const r = reviewerHarness({ word: 'on', answer: '' });
    const repo = await fixtureRepo({ 'src/a.ts': 'a / 0\n' }, 'base');
    const base = headSha(repo);
    const tracked = await git(repo, ['update-ref', 'refs/heads/reviewed', base]);
    if (!tracked.ok) throw new Error(tracked.error);
    await commitFiles(repo, { 'src/a.ts': 'a / 1\n' }, 'fix');
    const head = headSha(repo);
    const { of, fix } = fixRows(r, 'reviewed');
    const job = { ...r.job, session: { ...r.job.session, start: (id: string) => {
      expect(r.h.store.updateTask(id, { adapter: 'review-cli', model: 'model-b' })).toEqual(ok(undefined));
      const output = parseWorkerOutput(JSON.stringify({ kind: 'report', summary: 'reviewed', ...report }));
      const saved = output?.kind === 'report'
        ? fakeDone(r.h.store, id, { workerId: '', report: JSON.stringify(output) }, r.h.bus)
        : announce({ store: r.h.store, bus: r.h.bus, curator: r.h.curator, repo }, id, err(NO_REPORT), '');
      expect(saved).toEqual(ok(undefined));
    } } };
    const result = await recheckFix(repo, { of, fix, had: [FOUND], job }, (i) => reviewInOneCall({ ...i, rungs: [], job }));
    expect(result).toEqual(cleared
      ? { found: [], by: 'review-cli:model-b', why: '', head, rootHead: head }
      : { found: [FOUND], by: '', why, head: '' });
    expect(await git(repo, ['rev-parse', 'reviewed'])).toEqual(ok(`${cleared ? head : base}\n`));
  });

  it('on accepts an empty verdict without an API ladder, but refuses malformed or self-reviewed answers', async () => {
    const run = (o: Parameters<typeof reviewerHarness>[0]) => {
      const r = reviewerHarness(o);
      return { r, result: reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli:model-a', rungs: [], job: r.job }) };
    };
    const clean = run({ word: 'on', answer: '{"findings":[]}' });
    expect(await clean.result).toEqual(ok({ findings: [], by: 'review-cli:model-b' }));
    expect(clean.r.starts).toHaveLength(1);
    const bad = run({ word: 'on', answer: '{}' });
    expect(await bad.result).toEqual(err('the reviewer left no valid findings answer'));
    const self = run({ word: 'on', answer: ANSWER, model: 'model-a' });
    expect(await self.result).toEqual(err('the reviewer did not run on an independent model'));
    const failed = run({ word: 'on', answer: ANSWER, failure: 'review worker unavailable' });
    expect(await failed.result).toEqual(err('review worker unavailable'));
    expect(failed.r.asked).toEqual([]);
    // No other model (the owner's roles give the writer's own): a fresh session on it, without the writer exclusion,
    // rather than no review (2026-11-16 decision). The quick review takes the same road since 2026-12-03 (the final race:
    // one model, a full session for each of 8 changes, 7 of them small); a writer it cannot name it still refuses.
    const alone = run({ word: 'on', answer: ANSWER, reviewer: 'other-cli:model-a', model: 'model-a' });
    expect(await alone.result).toEqual(ok({ findings: [FOUND], by: 'review-cli:model-a' }));
    expect(alone.r.starts.map((s) => [s.mode, s.against])).toEqual([['review', '']]);
    const quick = reviewerHarness({ word: 'on', answer: ANSWER, reviewer: 'other-cli:model-a', model: 'model-a' });
    expect(await reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli:model-a', rungs: [], job: { ...quick.job, ownCheck: true } })).toEqual(ok({ findings: [FOUND], by: 'review-cli:model-a' }));
    expect(quick.starts.map((s) => [s.mode, s.against])).toEqual([['review', '']]);
    const unnamed = reviewerHarness({ word: 'on', answer: ANSWER, reviewer: 'other-cli:model-a', model: 'model-a' });
    expect(await reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli', rungs: [], job: { ...unnamed.job, ownCheck: true } })).toEqual(err('the writer’s model is unknown'));
    expect(unnamed.starts).toEqual([]);
    expect(await reviewerAsk(clean.r.job, clean.r.rung, ' ', 100)).toEqual(err('the reviewer job has no brief'));
  });

  // 2026-11-16: a short job paused for its route ended its caller, so a fix's re-check stood refused and its blockers
  // stood for good while the job only waited on the independent reviewer. It waits now, said on the reviewed task's row.
  it('waits through its route’s pause and says so, and through your own pause of a quick review, but a re-check ends on it, and a removal ends any', async () => {
    const ask = async (end: (r: ReturnType<typeof reviewerHarness>, id: string) => void, recheck = false) => {
      const r = reviewerHarness({ word: 'on', answer: ANSWER });
      const of = taskIn(r.h.store, filedTask(r.h, 'divide safely', { branch: 'b' }));
      if (of === undefined) throw new Error('missing task');
      const started: string[] = [];
      const result = reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli:model-a', rungs: [], job: { ...r.job, of, ...(recheck ? { fix: of } : {}), session: { ...r.job.session, start: (id: string) => { started.push(id); } } } });
      await vi.waitFor(() => { expect(started).toHaveLength(1); });
      const id = started[0] ?? '';
      end(r, id);
      return { r, of, id, result: await result };
    };
    const waited = await ask((r, id) => {
      r.h.bus.emit({ type: 'task.paused', taskId: id, why: 'review-cli:model-b at capacity', lift: `/resume ${id}` });
      r.job.session.start(id, '', 'review');
    });
    expect(waited.result).toEqual(ok({ findings: [FOUND], by: 'review-cli:model-b' }));
    expect(waited.r.h.seen.filter((e) => e.type === 'task.alert' && e.taskId === waited.of.id).map((e) => e.type === 'task.alert' && e.detail)).toEqual([`review waits for its reviewer #${waited.id}: review-cli:model-b at capacity — /resume ${waited.id} carries on`]);
    const byYou = (r: ReturnType<typeof reviewerHarness>, id: string): void => { r.h.bus.emit({ type: 'task.paused', taskId: id, why: 'by you', lift: `/resume ${id}` }); };
    expect((await ask((r, id) => { byYou(r, id); r.job.session.start(id, '', 'review'); })).result).toEqual(ok({ findings: [FOUND], by: 'review-cli:model-b' }));
    expect((await ask(byYou, true)).result).toEqual(err('reviewer paused: by you'));
    const refused = await ask((r, id) => {
      r.h.bus.emit({ type: 'task.paused', taskId: id, why: 'spend allowance unavailable: unreadable usage', lift: `/resume ${id}` });
      r.h.bus.emit({ type: 'task.paused', taskId: id, why: 'spend allowance unavailable: unreadable usage', lift: `/resume ${id}` });
    });
    expect(refused.result).toEqual(err(`review refused: reviewer #${refused.id} could not run — spend allowance unavailable: unreadable usage`));
    expect(refused.r.h.seen.filter((e) => e.type === 'task.alert' && e.taskId === refused.of.id)).toHaveLength(0);
    const removed = await ask((r, id) => { r.h.bus.emit({ type: 'task.dismissed', taskId: id }); });
    expect(removed.result).toEqual(err(`reviewer job #${removed.id} was removed`));
  });

  it('refuses clean JSON from a short reviewer report that disowns reading the change', async () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
    const job = { ...r.job, session: { ...r.job.session, start: (id: string) => {
      r.h.store.updateTask(id, { adapter: 'review-cli', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'repository reads were refused', confidence: 0, findings: [], notes: '{"findings":[]}' }) });
      reportDone(r.h, id);
    } } };
    const result = await reviewInOneCall({ line: 'Review', diff: '+x', wrote: 'writer-cli:model-a', rungs: [], job });
    expect(result).toEqual(err('the reviewer did not read the change — repository reads were refused · the reviewer reported no confidence in it'));
  });
});

describe('the reviewer’s existing assignment order', () => {
  it('recovers a full fallback session on the owner’s reviewer without restoring the writer exclusion', () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}', reviewer: 'review-cli:model-a', model: 'model-a' });
    const of = filedTask(r.h, 'the change', { adapter: 'writer-cli', model: 'model-a', branch: 'writer-branch' });
    const row = taskIn(r.h.store, of);
    if (row === undefined) throw new Error('missing task');
    const filed = fileReviewTask(r.job.session, 'review the whole branch', 'review', { from: 'writer-branch', of: row, persist: true });
    if (!filed.ok) throw new Error(filed.error);
    // The board's row says what it reviews (2026-10-28: 15 queued rows all read "You are reviewing a change, not…").
    expect(filedName(r, filed.value)).toEqual({ name: `Review #${of} · the change`, said: ['task.created', `task.renamed=Review #${of} · the change`] });
    // A line too long is cut where a phrase ends (`work-title.ts clipPhrase`); one with no words leaves the number alone,
    // never a dangling ` · `.
    expect(reviewNameOf({ id: '9', name: '', brief: 'make the rate limiter read its window from the config file' })).toBe('Review #9 · make the rate limiter read its window');
    expect(reviewNameOf({ id: '9', name: '', brief: '' })).toBe('Review #9');
    // Replies use the same complete titles as the board, including stored names, older work and helper rows.
    const planned = r.h.store.addGoal('Ship retry handling. More detail.');
    if (!planned.ok) throw planned.error;
    r.h.store.updateTask(of, { name: 'Make the rate limiter read its window from the config file', goalId: 'g99' });
    expect([of, planned.value, 'g99', filed.value, 'g404', '404'].map((id) => workNamed(id, 'An outdated ask', r.h.store))).toEqual([
      '“Make the rate limiter read its window from the config file”',
      '“Ship retry handling”',
      '“Make the rate limiter read its window from the config file”',
      '“Review · Make the rate limiter read its window from the config file”',
      '“planned work”',
      '“planned work”',
    ]);
    expect(workNamed('g7', 'One task. Make the rate limiter read its window from the config file. More detail.\nAccept: WHEN asked, THE SYSTEM SHALL comply')).toBe('“Make the rate limiter read its window from the config file”');
    expect(workNamed('g7', '')).toBe('“planned work”');
    expect(workNamed('7', 'Read the code and plan goal g7')).toBe('“Plan”');
    expect(() => workNamed(of, '', { ...r.h.store, task: () => err(new Error('task unavailable')) })).toThrow('task unavailable');
    expect(() => workNamed('g99', '', { ...r.h.store, goal: () => err(new Error('work unavailable')) })).toThrow('work unavailable');
    expect(() => workNamed('g99', '', { ...r.h.store, tasks: () => err(new Error('tasks unavailable')) })).toThrow('tasks unavailable');
    const order: readonly Placement[] = [{ adapter: 'codex', model: 'model-a' }];
    const assign = assignment(order);
    const guard = independentReviewAssignments(assign, () => true, r.h.store);
    expect(guard.filed(filed.value)).toEqual({ from: 'writer-branch' });
    expect(guard.rank({ taskId: filed.value, mode: 'review' })).toBe(order);
    expect(guard.allowsModel(filed.value, 'model-a')).toBe(true);
  });

  it.each(['off', 'on'] as const)('%s: excludes the writer and unknown models before a lease, including fallback routes', (word) => {
    const r = reviewerHarness({ word, answer: '' });
    const order: readonly Placement[] = [{ adapter: 'codex', model: 'model-a' }, { adapter: 'raw-ollama', model: null }, { adapter: 'codex-native', model: 'model-b' }];
    const assign = assignment(order);
    const guarded = independentReviewAssignments(assign, () => ownCallsInWorkers(r.job.config(), r.job.folder));
    const ranked = guarded.rank({ taskId: 'review-1', mode: 'review', against: 'writer-cli:model-a' });
    if (word === 'on') expect(ranked).toEqual([{ adapter: 'codex-native', model: 'model-b' }]);
    else expect(ranked).toBe(order);
    expect(guarded.rank({ taskId: 'worker-1', mode: 'implement', against: 'writer-cli:model-a' })).toBe(order);
  });

  it.each(['off', 'on'] as const)('%s: restores the writer and branch after restart, even after a reviewer cut its own branch', (word) => {
    const { r, id, guard, order } = filedReviewer(word);
    r.h.store.updateTask(id, { branch: 'reviewer-branch' });
    expect(guard.filed(id)).toEqual(word === 'on' ? { from: 'writer-branch', against: 'writer-cli:gpt-5.4' } : undefined);
    expect(guard.rank({ taskId: id, mode: 'review' })).toEqual(word === 'on' ? [order[0]] : order);
    expect(guard.allowsModel(id, null)).toBe(word === 'off');
  });

  it.each(['off', 'on'] as const)('%s: capacity cannot override a reviewer onto the writer at spawn or during a turn', async (word) => {
    vi.useFakeTimers();
    setCatalog({ at: 'today', families: { 'openai-api': ['gpt-5.5', 'gpt-5.4'] } });
    const { id, guard } = filedReviewer(word);
    type Going = { readonly taskId: string; readonly lease: Placement };
    const moves: string[] = [];
    // The owner's kept `move`: without it no task leaves its model, so only the exclusion can hold the reviewer.
    const capacity = createCapacity<Going>({
      consent: { word: () => 'move', ask: () => undefined }, allowsModel: guard.allowsModel, stopped: () => false, say: () => undefined, problem: () => undefined,
      move: (p, model) => { moves.push(model); return Promise.resolve(ok({ ...p, lease: { ...p.lease, model } })); },
    });
    const turn = vi.fn((p: Going): Promise<Leg> => Promise.resolve({ output: null, error: p.lease.model === 'gpt-5.5' ? '529 overloaded' : null, touched: false, contextTokens: null, window: null, spent: { raw: 0, weighted: 0, cacheRatio: 1 } }));
    const running = capacity.run({ taskId: id, lease: { adapter: 'raw-openai', model: 'gpt-5.5' } }, 'review', turn);
    await vi.runAllTimersAsync();
    const result = await running;
    expect(turn).toHaveBeenCalledTimes(word === 'on' ? 4 : 5);
    expect(moves).toEqual(word === 'on' ? [] : ['gpt-5.4']);
    expect(result.leg.error).toBe(word === 'on' ? 'gpt-5.5 at capacity: 529 overloaded; the next model is excluded for this task' : null);
    expect(capacity.model('raw-openai', 'gpt-5.5', id)).toBe(word === 'on' ? 'gpt-5.5' : 'gpt-5.4');
  });

  it.each(['off', 'on'] as const)('%s: a live switch or retarget cannot bypass the reviewer exclusion', async (word) => {
    const { r, id, guard } = filedReviewer(word);
    const retarget = vi.fn((model: string) => Promise.resolve(ok(model)));
    const lease = { adapter: 'raw-openai' as const, model: 'gpt-5.5', worker: { id: 'reviewer', retarget } };
    const switcher = createSwitcher({
      store: r.h.store, bus: r.h.bus, allowsModel: guard.allowsModel,
      active: new Map([[id, lease]]), switches: new Map(), told: new Map(),
      blocked: () => null, interrupt: () => ok('interrupted'), board: () => undefined,
    });
    const to = { adapter: 'raw-openai' as const, model: 'gpt-5.4' };
    expect((await switcher.retarget(id, to)).ok).toBe(word === 'off');
    expect((await switcher.switch(id, to)).ok).toBe(word === 'off');
    expect(retarget).toHaveBeenCalledTimes(word === 'on' ? 0 : 1);
  });
});
