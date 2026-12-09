// E42 — one `task.done`, exactly one review (§13, complaint 11): with a repo-less attachment on the same daemon,
// a finished task must be reviewed once, by the attachment that owns it. It was reviewed twice, because
// `busFor(repo).subscribe` added to one shared listener set and the store scope then failed open, so every
// attachment's review loop saw every repo's `task.done`. Scripted workers; every claim read off the store.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Capability, WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { bootShared } from '../../harness/boot.js';
import { fakeDone } from '../../harness/completion-fixture.js';
import type { Store } from '../../memory/store.js';
import { fixtureRepo, until } from '../../workers/fixture.js';
import { NO_AUTH, OK_COLUMN, adapterOf, allPass, attachTo, capabilityNamed, ratio, reportWith, runEval, runOne, sampleOf, type Sample, untilQuiet, write } from '../kit.js';

type Metrics = {
  readonly reviews: number;
  readonly scopedBus: boolean;
  readonly legacyReviews: number;
  readonly reviewCarriesTheRepo: boolean;
  readonly outsideBoardEmpty: boolean;
  readonly noPoolRowWritten: boolean;
};

const CHECKS = 6;
const SETTLE_MS = 300;
const WAIT_MS = 15_000;
const IMPLEMENTER: Capability = capabilityNamed('codex', 'plan');
const REVIEWER: Capability = capabilityNamed('raw-openai', 'api');
const OUTSIDE_TASK = 'e42-outside';
// A row from before the daemon stamped repos: it is visible in every attachment's view on purpose ("your board,
// as it was"), so it is the case where only a scoped *subscribe* can stop a second attachment reviewing it.
const LEGACY_TASK = 'e42-legacy';
const LEGACY_BRANCH = 'briefy/task-e42-legacy';

const worker = (capability: Capability): WorkerAdapter =>
  adapterOf(
    () =>
      async function* send(input: string): AsyncGenerator<WorkerEvent> {
        yield await Promise.resolve(reportWith(input.includes('Review the change') ? 'nothing to raise' : 'did the piece it was given', []));
      },
    capability,
  );

const adapters = [worker(IMPLEMENTER), worker(REVIEWER)];

/** A directory that is not a git repo: `repoRoot` answers '', which is the attachment the leak spoke through. */
const outsideAnyRepo = (): Promise<string> => mkdtemp(join(tmpdir(), 'briefy-e42-'));

type Row = { readonly id: string; readonly mode: string; readonly state: string; readonly adapter: string | null; readonly repo: string | null; readonly reviewOf: string | null };
type Run = { readonly rows: readonly Row[]; readonly outsideBoard: number; readonly outsideState: string; readonly repo: string; readonly heard: { readonly inside: number; readonly second: number; readonly outside: number } };

/** A review of the task is on the store. Under load a review is filed after more than `SETTLE_MS` of a quiet bus — its
 *  branch is read off git first, and git says nothing on the bus — so quiet alone read no review at all (row 79: red
 *  one run in three on dev at load 100, green alone at rest). The wait is still capped at `WAIT_MS`. */
const reviewIn = (store: Pick<Store, 'tasks'>, taskId: string) => (): boolean => {
  const rows = store.tasks();
  return rows.ok && rows.value.some((r) => r.mode === 'review' && r.reviewOf === taskId);
};

const play = async (line: string): Promise<Run> => {
  const repo = await fixtureRepo({ 'package.json': '{ "name": "e42" }\n' }, 'base');
  const shared = await bootShared({ cwd: repo, db: ':memory:', workers: 'cold', adapters, preferred: null, auth: NO_AUTH });
  if (!shared.ok) throw new Error(shared.error);
  const inside = await attachTo(shared.value, repo, adapters);
  const second = await attachTo(shared.value, await fixtureRepo({ 'package.json': '{ "name": "e42-second" }\n' }, 'base'), adapters);
  const outside = await attachTo(shared.value, await outsideAnyRepo(), adapters);
  await inside.tasks.setReviewMode('on');
  await second.tasks.setReviewMode('on');
  await outside.tasks.setReviewMode('on');
  inside.tasks.pin('e42-01', 'codex');
  const settled = untilQuiet(shared.value.bus, SETTLE_MS, reviewIn(shared.value.store, 'e42-01'));
  await runOne(inside, 'e42-01', line);
  await Promise.race([settled, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
  // A row from before repos were told apart. v15 stamps it with the one repo the store served, so it belongs to
  // exactly one attachment and is reviewed exactly once — by that one. Before v15 it was visible to all three.
  const legacy = shared.value.store.ensureTask(LEGACY_TASK, 'a row from before repos were told apart', 'implement');
  if (!legacy.ok) throw legacy.error;
  const completed = fakeDone(shared.value.store, LEGACY_TASK, { branch: LEGACY_BRANCH, repo: inside.repo, summary: 'done', workerId: 'w' }, inside.bus);
  if (!completed.ok) throw completed.error;
  // …and a second one, from another attachment, would come within the settle after it.
  await until(reviewIn(shared.value.store, LEGACY_TASK), WAIT_MS);
  await new Promise<void>((r) => setTimeout(r, SETTLE_MS));
  // And the bus itself, asked directly: an event emitted in one repo reaches that repo's listeners and nobody
  // else's. This is the leak, isolated — the store scope cannot mask it, because there is no store involved.
  const heard = { inside: 0, second: 0, outside: 0 };
  inside.bus.subscribe(() => {
    heard.inside += 1;
  });
  second.bus.subscribe(() => {
    heard.second += 1;
  });
  outside.bus.subscribe(() => {
    heard.outside += 1;
  });
  inside.bus.emit({ type: 'task.told', taskId: 'probe', text: 'one repo only' });
  // Read now: anything that happens later on any bus would be counted too, and this is about one emit.
  const scoped = { ...heard };
  // A task started where there is no pool must be written, not left at its schema default (`queued`, no adapter).
  outside.store.ensureTask(OUTSIDE_TASK, 'a task nobody can run', 'implement');
  outside.tasks.start(OUTSIDE_TASK, 'a task nobody can run', 'implement');
  const all = shared.value.store.tasks();
  const board = outside.store.tasks();
  await inside.stop();
  await second.stop();
  await outside.stop();
  await shared.value.close();
  return {
    heard: scoped,
    rows: all.ok ? all.value : [],
    // A bare folder's board lists nothing (`store-repo.ts`), not even the unstamped row it wrote: that row is read
    // off the store, where every repo's rows are.
    outsideBoard: board.ok ? board.value.length : -1,
    outsideState: all.ok ? (all.value.find((r) => r.id === OUTSIDE_TASK)?.state ?? '?') : '?',
    repo: inside.repo,
  };
};

await runEval<Metrics>({
  id: 'e42',
  casesPath: 'src/evals/sets/e42.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'checks', label: 'one review · one for an unstamped row · stamped · board apart · row written', align: 'right' },
  ],
  footer: 'gate: with three attachments, a finished task and an unstamped row each file exactly one review; the review carries its repo; a repo-less attachment never sees another repo\u2019s task; a task with no pool is written failed',
  run: async (cases) => {
    const r = await play(cases[0]?.input ?? 'add a helper');
    const reviews = r.rows.filter((row) => row.mode === 'review' && row.reviewOf === 'e42-01');
    const legacy = r.rows.filter((row) => row.mode === 'review' && row.reviewOf === LEGACY_TASK);
    const m: Metrics = {
      reviews: reviews.length,
      scopedBus: r.heard.inside === 1 && r.heard.second === 0 && r.heard.outside === 0,
      legacyReviews: legacy.length,
      reviewCarriesTheRepo: reviews[0]?.repo === r.repo,
      outsideBoardEmpty: r.outsideBoard === 0,
      noPoolRowWritten: r.outsideState === 'failed',
    };
    const passed = [m.reviews === 1, m.scopedBus, m.legacyReviews === 1, m.reviewCarriesTheRepo, m.outsideBoardEmpty, m.noPoolRowWritten];
    const ok = passed.every(Boolean);
    write(`  one review ${ok ? 'ok ' : 'BAD'} reviews=${String(m.reviews)} scopedBus=${String(m.scopedBus)} reviewsOfAnUnstampedRow=${String(m.legacyReviews)} stamped=${String(m.reviewCarriesTheRepo)} outsideSees=${String(r.outsideBoard)} noPoolRow=${r.outsideState}`);
    write(`  rows: ${r.rows.map((row) => `#${row.id} ${row.mode} ${row.state} ${row.adapter ?? '-'} repo=${row.repo === null ? 'null' : 'set'}`).join(' · ')}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e42', candidate: 'one-review', caseId: cases[0]?.id ?? 'e42-01', ok, metrics: m })];
    return [allPass('one-review', samples, { checks: ratio(passed.filter(Boolean).length, CHECKS) })];
  },
});
