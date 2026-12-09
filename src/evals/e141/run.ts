// E141 — **a task's cost is the whole task's** (2026-09-22 drive, row 6).
//
// The drive: task #1 spent `$0.7841` on the tester that wrote its acceptance tests and `$0.2442` on the builder
// that cleared them — `$1.0283`, which is what its store row held. Every screen said **`$0.24`**. `/budget` was
// right to the cent, so the only wrong number was the one attached to each task, and that is the number a
// developer reads while deciding whether to let the machine keep going. Task #6 was the same shape: `$0.861`
// actual, `$0.24` shown.
//
// One cause, six readings of it. `lastWorkerOf(tree, id).costUsd` answered "what did this task cost" on the board
// row, the status bar, the pane's `done · 3m34s · $…`, the living row under the composer, the folded group's total
// and `/report` — and the last worker of a task with a tester is the builder, which spent the smaller half. The
// ledger knew all along; nothing asked it.
//
// So this drives a **real task with a real tester leg**: two sessions, two ledger rows, one bill. Then it reads
// the number off each surface the way a client does — the store, the board row through `restoreTree`, the bar,
// the pane's ended line, and `/report` through the real `task.cost` door — and asks them to agree.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import type { Booted } from '../../harness/booted.js';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';

import { handlersFor } from '../../harness/handlers.js';
import { spentOnTask, taskCost, TESTER_LEG } from '../../harness/spend.js';
import { fetchAll } from '../../engine/attach.js';
import { emptyTree, reduceTree, restoreTree, taskSpend, type Tree } from '../../ui/tree.js';
import { statusSaid } from '../../ui/status.js';
import { liveTasks } from '../../ui/screens/live.js';
import { tasksScreen } from '../../ui/screens/tasks.js';
import { statusRow } from '../../ui/screens/status-row.js';
import { emptyWatched, liveStream } from '../../ui/screens/live-worker.js';
import { openedView } from '../../ui/opened-wire.js';
import { screenOfView } from '../../ui/screens/opened.js';
import { paneOnWorker, rowTexts } from '../frame-fixture.js';
import { caseGroup, clientOn, legAdapter, OK_COLUMN, ranOne, reading, rowOf, type Checks } from '../kit.js';
import { runEval } from '../runner.js';

const LINE = 'add remove(id) to the note store';
const NOW = 300_000;
const WINDOW = 200_000;
const WIDE = 160;

/** The drive's own two prices, to the cent the ledger kept them at. */
const TESTER_USD = 0.7841;
const BUILDER_USD = 0.2442;
const WHOLE_USD = TESTER_USD + BUILDER_USD;
/** What every surface said instead, and must never say again. */
const BUILDERS_SHARE = '$0.24';
const WHOLE = '$1.03';
const SPLIT = 'tester $0.78 · builder $0.24';
/** The two legs the drive's task ran, and how close a price has to be to count as the same one. */
const LEGS = 2;
const CENTS = 4;
const NEAR = 0.0001;
const same = (a: number, b: number): boolean => Math.abs(a - b) < NEAR;
const dollars = (n: number): string => `$${n.toFixed(CENTS)}`;

/** A repo with a runner the declared checks can find — which is what buys the task a tester leg at all. */
const CODE = 'src/store.js';
const RUNNER = {
  'package.json': JSON.stringify({ name: 'e141', type: 'module', scripts: { test: 'node --test' } }),
  [CODE]: 'export const notes = () => new Map();\n',
};
const TEST_FILE = 'test/remove.test.js';
/** Red before the build — `remove` is not exported yet, so the file will not even link — and green after it. */
const TESTS = ["import { test } from 'node:test';", "import assert from 'node:assert';", "import { remove } from '../src/store.js';", "test('remove(id) drops one note', () => {", "  const m = new Map([['a', 1]]);", "  assert.equal(remove(m, 'a'), true);", '});', ''].join('\n');
const BUILT = 'export const notes = () => new Map();\nexport const remove = (m, id) => m.delete(id);\n';

/** The task's two sessions, each spending what the drive's did. The tester commits the failing test and the
 *  builder reports; what matters to this gate is that the money lands on **two** worker rows of one task. */
const CONTEXT_TOKENS = 33_898;
const CONFIDENCE = 0.9;
const said = (summary: string, path: string, kind: 'added' | 'modified'): WorkerEvent => ({ type: 'output', output: { kind: 'report', summary, changes: [{ path, kind, note: '' }], decisions: [], open_questions: [], lessons: [], confidence: CONFIDENCE, done_when: [], findings: [] } });

const worker = (): WorkerAdapter =>
  legAdapter(async function* leg(o, on): AsyncGenerator<WorkerEvent> {
    yield await Promise.resolve<WorkerEvent>({ type: 'usage', usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT_TOKENS, costUsd: on.tester ? TESTER_USD : BUILDER_USD, window: null, model: null });
    if (on.tester) {
      mkdirSync(join(o.cwd, 'test'), { recursive: true });
      writeFileSync(join(o.cwd, TEST_FILE), TESTS);
      commitAll(o.cwd, 'tester: the acceptance test, failing');
      yield said('wrote the acceptance test', TEST_FILE, 'added');
      return;
    }
    // It really builds: a task whose checks refuse runs a **second** builder leg, which would price a third
    // session into the sum and stop this gate being about the drive's shape at all.
    writeFileSync(join(o.cwd, CODE), BUILT);
    commitAll(o.cwd, 'builder: remove(id)');
    yield said('added remove(id)', CODE, 'modified');
  });

type Drove = { readonly b: Booted; readonly id: string; readonly tree: Tree; readonly live: Tree; readonly workers: number; readonly state: string };
type Held = Checks & { readonly ok: boolean };

/** One real task, run to its end, and the **two** trees a client can hold of it — because the drive's client held
 *  the second one. `tree` is what a client that connects afterwards builds: the board, then the replayed tail over
 *  it. `live` is what a client that watched the task holds — every event as it happened, `worker.usage` included,
 *  which is the only path that accumulates a worker's own spend and the path that read `$0.24`. */
const drove = async (): Promise<Drove> => {
  const repo = await fixtureRepo(RUNNER, 'a note store with a runner');
  const { b, seen, id } = await ranOne(worker(), repo, LINE);
  const { rows, replay } = await fetchAll(clientOn(handlersFor(b).handlers));
  const tree = replay.reduce(reduceTree, restoreTree(rows));
  return { b, id, tree, live: seen.reduce(reduceTree, emptyTree()), workers: tree.tasks[id]?.workers.length ?? 0, state: rowOf(b, id)?.state ?? '' };
};

/** The frame a client draws with that task's pane in front of it, off whichever of its two trees is asked for. */
const frameOn = (d: Drove, tree: Tree): ReturnType<typeof paneOnWorker> => paneOnWorker({ events: [], taskId: d.id, now: NOW, tree, diffOff: true });

// ── 1. the ledger, and the row the daemon keeps off it ──────────────────────────────────────────────────────

const theLedgerSaysIt = (d: Drove): Held => {
  const spent = spentOnTask(d.b.store, d.id);
  const row = rowOf(d.b, d.id)?.costUsd ?? 0;
  const of = (role: string): number => spent.shares.find((s) => s.role === role)?.costUsd ?? 0;
  const legs = spent.shares.map((s) => s.role);
  const saw = [`state: ${d.state} · sessions: ${String(d.workers)}`, `ledger:  ${spent.shares.map((s) => `${s.role} ${dollars(s.costUsd)}`).join(' · ') || '(nothing)'}`, `whole:   ${dollars(spent.costUsd)}`, `row:     cost_usd ${dollars(row)}`].join('\n');
  return reading('the ledger and the task row', saw, [
    ['the run is the drive’s shape: a tester wrote the bar, a builder cleared it, the checks passed', d.state === 'done' && d.workers >= LEGS],
    ['…and exactly two of its sessions spent anything', spent.shares.length === LEGS],
    ['every leg of it is on the ledger, by name', legs.includes(TESTER_LEG) && legs.includes('builder')],
    ['…the tester’s own share is its own', same(of(TESTER_LEG), TESTER_USD)],
    ['…and the builder’s is not the whole task’s', same(of('builder'), BUILDER_USD)],
    ['the whole task is the sum of its legs', same(spent.costUsd, WHOLE_USD)],
    ['and the row the daemon keeps says the same number', same(row, WHOLE_USD)],
  ]);
};

// ── 2. the four surfaces a client draws it on ──────────────────────────────────────────────────────────────

const screensOn = (d: Drove, tree: Tree): { readonly board: string; readonly bar: string; readonly pane: string; readonly gauges: string } => {
  const f = frameOn(d, tree);
  return {
    board: rowTexts(tasksScreen(liveTasks(f.live))).filter((line) => line.includes(`#${d.id}`)).join('\n'),
    bar: statusSaid(f.status),
    pane: statusRow({ tree, taskId: d.id, watched: emptyWatched, now: NOW, windowTokens: WINDOW, waiting: null, still: true, to: WIDE }).map((cell) => cell.text).join(''),
    // The worker screen's own instruments row, which sits one line above the bar on the same screen.
    gauges: liveStream({ tree, taskId: d.id, watched: emptyWatched, now: NOW, windowTokens: WINDOW }).instruments.spend,
  };
};

/** What the task's last worker spent on its own — the number every surface used to show for the whole task. */
const lastShare = (tree: Tree, id: string): number => tree.workers[tree.tasks[id]?.workers.at(-1) ?? '']?.costUsd ?? 0;

const everyScreenSaysIt = (d: Drove): Held => {
  // The client that watched the task is the one the drive read `$0.24` on, so it is the one asked first.
  const live = screensOn(d, d.live);
  const back = screensOn(d, d.tree);
  const said = [live.board, live.bar, live.pane, live.gauges];
  const whole = taskSpend(d.live, d.id).costUsd;
  const share = lastShare(d.live, d.id);
  const saw = [`board: ${live.board}`, `bar:   ${live.bar}`, `pane:  ${live.pane}`, `gauges: ${live.gauges}`, `live tree:   ${dollars(whole)}`, `reconnected: ${dollars(taskSpend(d.tree, d.id).costUsd)}`, `its builder’s own share: ${dollars(share)}`].join('\n');
  return reading('the board row, the bar and the pane', saw, [
    ['the tree carries the bill on the task, not on its last worker', same(whole, WHOLE_USD)],
    ['…while the last worker keeps its own share, which is the number every screen used to show', same(share, BUILDER_USD)],
    ['the board row’s right column is the whole task', live.board.includes(WHOLE)],
    ['the status bar is the whole task', live.bar.includes(WHOLE)],
    ['the pane’s ended line — `done · … · $…` — is the whole task', live.pane.includes('done ·') && live.pane.includes(WHOLE)],
    ['…and its instruments row, one line above the bar, is not a second price for the same task', live.gauges === WHOLE],
    ['and not one of the three still shows the builder’s share, which is what the drive read', said.every((line) => !line.includes(BUILDERS_SHARE))],
    ['a client that only just connected says the same three numbers, off the row the daemon kept', back.board.includes(WHOLE) && back.bar.includes(WHOLE) && back.pane.includes(WHOLE)],
  ]);
};

// ── 3. /report, through the real door ──────────────────────────────────────────────────────────────────────

const theReportSaysIt = async (d: Drove): Promise<Held> => {
  const client = clientOn(handlersFor(d.b).handlers);
  const view = await openedView(client, { kind: 'report', arg: d.id, at: 0 }, () => ({ now: NOW }));
  const cost = view?.kind === 'report' ? view.report.cost : { total: '', split: '', reviews: [] };
  const drawn = view === null ? [] : rowTexts(screenOfView(view));
  const asked = taskCost(d.b.store, d.id);
  return reading('/report', `cost:   ${cost.total}\nsplit:  ${cost.split || '(none)'}\ndrawn:\n${drawn.filter((l) => l.includes('$')).join('\n') || '(no line with a price)'}`, [
    ['`/report` says what the whole task cost', cost.total === WHOLE],
    ['…and where the money went, in one line', cost.split === SPLIT],
    ['the line reaches the screen, not only the view model', drawn.some((l) => l.includes(WHOLE)) && drawn.some((l) => l.includes(SPLIT))],
    ['the door answers off the ledger, so the modal and the store cannot disagree', same(asked.costUsd, WHOLE_USD)],
    ['and a task nobody reviewed names no review’s cost', asked.reviews.length === 0],
  ]);
};

await runEval<Checks>({
  id: 'e141',
  casesPath: 'src/evals/sets/e141.jsonl',
  defaultLimit: 3,
  columns: [OK_COLUMN, { key: 'checks', label: 'accept lines held', align: 'right' }],
  footer: 'gate: a task that ran a tester and a builder is priced at the sum of both on the ledger, the row, the board row, the status bar, the pane’s ended line and `/report` — which also says the split by leg',
  run: async () => {
    const d = await drove();
    const group = await caseGroup('e141', 'whole-cost', [
      ['e141-01 the ledger and the row', () => theLedgerSaysIt(d)],
      ['e141-02 every screen says the whole task', () => everyScreenSaysIt(d)],
      ['e141-03 /report says it, and the split', () => theReportSaysIt(d)],
    ]);
    await d.b.stop();
    return [group];
  },
});
