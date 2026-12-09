// E100 — the compiler's rungs (T8; D3 D15): a goal done once runs again from the store at zero model turns
// after the daemon's store was closed and opened again; a moved button is a stale step, renewed, never the
// flow's end; a button whose words shortened is healed by the text match rung at zero turns, and the site
// module rewritten for that goal alone; a read-type check is answered from the site's own answers with no tab
// — the replay carrying the session cookie — and falls to the kept steps when an answer is not 2xx, then to
// the planner when a step stalls; the daemon renders the site module from the kept flows and commits it on
// its notebook within five seconds (T35: no worker, no task — the steps were known before one could start),
// the module runs in its fenced child, and a module whose test fails today is not used and the line says so.
// Gated on the real extension in a throwaway Chrome against a fixture app the eval serves; the planner and the
// validator are scripts, the daemon's part real.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Asked } from '../../browser/protocol.js';
import { moduleFile, readyRepo, SITES_DIR } from '../../browser/sites-repo.js';
import { closeSites, openSites, sitesFor } from '../../browser/sites.js';
import { flowsOn } from '../../drive/flows.js';
import { goalKey } from '../../memory/store-flows.js';
import { createBus } from '../../core/events.js';
import { createCurator } from '../../memory/curator.js';
import type { Sites } from '../../drive/keep.js';
import { openStore, type Store } from '../../memory/store.js';
import type { Fixture } from '../app-fixture.js';
import { goalRig, onStand, untilMs, type Rig, type Script, type Stand } from '../browser-stand.js';
import { all, asOutcome, held, OK_COLUMN, refIn, runEval, type Checks } from '../kit.js';
import { listFlow } from '../list-app.js';
import { serveFixture, type State } from './pages.js';

const CASE_COUNT = 6;
const KEPT_WITHIN_MS = 2000;
const REPLAY_WITHIN_MS = 1500;
/** A render, a proof in the child, a commit: the budget a worker never met (T35). */
const LAND_WITHIN_MS = 5000;
const WAIT_MS = 1000;
const TWO = 2;
const OK = 200;
const DOWN = 500;
/** Three goals rendered and one fixed: the notebook's commits after its first. */
const MODULE_COMMITS = 4;

type Case = Checks & { readonly ok: boolean };
/** What every case stands on: the fixture app and its state, the flow store, the facts the curator files, the notebook. */
type F = Fixture & { readonly state: State; readonly store: () => Store; readonly reopen: () => void; readonly facts: Store; readonly sites: Sites };

/** A goal's block as the module has it now, for the fix case's diff (`sites-repo.ts renderModule` marks them). */
const blockOf = (text: string, goal: string): string => {
  const mark = `  // goal: ${goal}\n`;
  const at = text.indexOf(mark);
  return at === -1 ? '' : text.slice(at, text.indexOf('  // end\n', at));
};

/** The goals on the store's flows and the sites repo's modules. */
const rig = (s: Stand, f: F, plan: Script): Rig => goalRig(s, { plan, flows: flowsOn(f.store()), sites: f.sites });

const navigated = (calls: readonly Asked[]): boolean => calls.some((c) => c.type === 'navigate');

/** The fixture, the store on disk, and the notebook open with a curator of its own — the facts a module's path
 *  is filed as live on a store the reopen does not touch, as the daemon's do. */
const serve = async (): Promise<F> => {
  const f = await serveFixture();
  const path = join(process.env['TMPDIR'] ?? '/tmp', `e100-${String(process.pid)}.sqlite`);
  let store = openStore(path);
  if (!store.ok) throw new Error(store.error.message);
  const facts = openStore(':memory:');
  if (!facts.ok) throw new Error(facts.error.message);
  const ready = await readyRepo();
  if (!ready.ok) throw new Error(ready.error);
  const opened = (): Store => (store.ok ? store.value : (() => { throw new Error('the store is closed'); })());
  const sitesOpen = await openSites({ store: opened });
  if (!sitesOpen.ok) throw new Error(sitesOpen.error);
  const sites = sitesFor({ curator: createCurator(facts.value, createBus()) });
  if (sites === null) throw new Error('no sites');
  return {
    ...f,
    state: f.state,
    store: opened,
    // The daemon restarted, as far as the flows are concerned: the store closed and opened again from its file.
    reopen: () => {
      opened().close();
      store = openStore(path);
    },
    facts: facts.value,
    sites,
    close: async () => {
      closeSites();
      opened().close();
      facts.value.close();
      await f.close();
    },
  };
};

/** The module's file for the fixture's site, and its text now. */
const moduleOf = (f: F): { readonly path: string; readonly text: () => string } => {
  const path = join(SITES_DIR, moduleFile(f.origin));
  return { path, text: () => (existsSync(path) ? readFileSync(path, 'utf8') : '') };
};

/** The module as the notebook has it committed — what "landed" means; the checkout is mid-write for a moment. */
const committed = (f: F): string => {
  try {
    return execFileSync('git', ['-C', SITES_DIR, 'show', `HEAD:${moduleFile(f.origin)}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
};

/** The module landed with this goal's block saying `has`, and the goal's flow marked with it — within the
 *  budget: how long it took, or null. */
const landed = (f: F, goal: string, has: string): Promise<number | null> => {
  const marked = (): boolean => {
    const row = f.store().flowOf('browser', f.origin, goalKey(goal));
    return row.ok && row.value?.module === moduleFile(f.origin);
  };
  return untilMs(() => blockOf(committed(f), goal).includes(has) && marked(), LAND_WITHIN_MS);
};

/** The list flow, kept on the store: the second run — the store closed and opened again in between — makes no
 *  model call and is done in under two seconds; the requests the page made are kept with it. */
const kept = async (s: Stand, f: F): Promise<Case> => {
  const url = `${f.origin}/list`;
  const goal = 'add "Buy milk" to the list, then set the theme to Dark in settings and save';
  const first = rig(s, f, listFlow);
  const done = asOutcome(await first.goals.do(goal, url));
  const row = f.store().flowOf('browser', f.origin, goalKey(goal));
  const requests = row.ok && row.value !== null ? row.value.requests : '[]';
  f.reopen();
  const again = rig(s, f, listFlow);
  const second = asOutcome(await again.goals.do(goal, url));
  const took = await landed(f, goal, '"Buy milk"');
  return held([
    [`done on one planner turn: ${done.line}`, all([done.done, first.planned.length === 1])],
    [`the requests are kept with the flow: ${requests}`, all([requests.startsWith(`[{"method":"GET","url":"${url}","type":"html"}`), requests.includes('/api/save')])],
    [`the second run, after the store was closed and opened again: ${second.line}`, all([second.done, again.planned.length === 0, second.cost.turns === 0, second.thoughtMs < KEPT_WITHIN_MS])],
    [`the module rendered and committed ${String(took)} ms after: ${blockOf(committed(f), goal).split('\n')[1] ?? 'no block'}`, took !== null],
  ]);
};

const MOVED_GOAL = 'press Start, then Continue now';
const movedFlow: Script = (p) => ({
  steps: [{ step: 'click', ref: refIn(p, /button "Start" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle' }, { step: 'click', ref: refIn(p, /button "Continue now" \[(e\d+)\]/u) }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Done' }],
});

/** The moved goal driven on one of its three pages: the rig, and the outcome. */
const pressed = async (s: Stand, f: F, page: string): Promise<{ readonly r: Rig; readonly done: ReturnType<typeof asOutcome> }> => {
  const r = rig(s, f, movedFlow);
  return { r, done: asOutcome(await r.goals.do(MOVED_GOAL, `${f.origin}${page}`)) };
};

/** A button that moved with its words kept: the kept step finds it, the print says it moved, the flow is
 *  renewed under a new row and stands — no planner turn, no render. */
/** The goal's live row: its id and its module, or nothing. */
const rowOf = (f: F): { readonly id: number; readonly module: string | null } | null => {
  const row = f.store().flowOf('browser', f.origin, goalKey(MOVED_GOAL));
  return row.ok && row.value !== null ? { id: row.value.id, module: row.value.module } : null;
};

const moved = async (s: Stand, f: F): Promise<Case> => {
  const { r: a, done: first } = await pressed(s, f, '/moved-a');
  const took = await landed(f, MOVED_GOAL, '"Continue now"');
  const before = rowOf(f);
  const { r: b, done: second } = await pressed(s, f, '/moved-b');
  const after = rowOf(f);
  const renewed = b.logged.find((l) => l.includes('renewed')) ?? 'nothing renewed';
  return held([
    [`done on one planner turn, the module landed in ${String(took)} ms: ${first.line}`, all([first.done, a.planned.length === 1, took !== null])],
    [`the moved button: no planner turn, the module's steps ran: ${second.line}`, all([second.done, b.planned.length === 0, second.line.includes('the site module')])],
    [`the step is stale, the flow stands: ${renewed}`, renewed.includes('step 3 click "Continue now" moved: "Continue now" at #box>button:nth-of-type(2) → "Continue now" at footer>button')],
    [`a new row supersedes the old (${String(before?.id)} → ${String(after?.id)}), the module carried`, before !== null && after !== null && after.id > before.id && after.module === moduleFile(f.origin)],
  ]);
};

/** A button whose words shortened: the kept step fails, the text match rung patches it to the words the page
 *  has — no planner turn — the flow is healed, and the module is rewritten with only that goal changed. */
const healed = async (s: Stand, f: F): Promise<Case> => {
  const goal = 'add "Buy milk" to the list, then set the theme to Dark in settings and save';
  const listBefore = blockOf(committed(f), goal);
  const movedBefore = blockOf(committed(f), MOVED_GOAL);
  const { r, done } = await pressed(s, f, '/moved-c');
  const took = await landed(f, MOVED_GOAL, '"name":"Continue",');
  const text = committed(f);
  const line = blockOf(text, MOVED_GOAL).split('\n')[1] ?? '';
  const stepsLine = line.slice(line.indexOf('() => ') + '() => '.length);
  const facts = f.facts.recall(moduleFile(f.origin), TWO + 1);
  const fact = facts.ok ? (facts.value.find((m) => m.text.startsWith('the site module for')) ?? null) : null;
  return held([
    [`healed on the ladder at zero planner turns: ${done.line}`, all([done.done, r.planned.length === 0, r.logged.some((l) => l.includes('the flow is healed'))])],
    [`the fix landed in ${String(took)} ms with only that goal changed (the list goal as it was: ${String(blockOf(text, goal) === listBefore)}): ${stepsLine}`, all([took !== null, blockOf(text, goal) === listBefore, blockOf(text, MOVED_GOAL) !== movedBefore, stepsLine.includes('"name":"Continue"'), !stepsLine.includes('Continue now')])],
    [`the module's path is a fact of the repo: ${fact?.text ?? 'none'}`, fact?.text.includes(moduleFile(f.origin)) ?? false],
  ]);
};

const itemsFlow: Script = () => ({ steps: [{ step: 'wait', signal: 'text', value: 'Items', timeoutMs: WAIT_MS }, { step: 'expect', fact: 'text', value: 'Milk' }] });
const thingsFlow: Script = () => ({ steps: [{ step: 'wait', signal: 'text', value: 'Things', timeoutMs: WAIT_MS }, { step: 'expect', fact: 'text', value: 'Milk' }] });
const CLAIM = 'the items page lists Milk';

/** A read-type check: the second run is answered from the site's own answers with no tab, the session cookie
 *  carried; an answer that is not 2xx falls to the kept steps in the page; a step that stalls there falls to
 *  the planner. */
const replay = async (s: Stand, f: F): Promise<Case> => {
  const url = `${f.origin}/items`;
  const first = rig(s, f, itemsFlow);
  const browsed = asOutcome(await first.goals.check(CLAIM, url));
  const again = rig(s, f, itemsFlow);
  const replayed = asOutcome(await again.goals.check(CLAIM, url));
  f.state.items = DOWN;
  const down = rig(s, f, itemsFlow);
  const fell = asOutcome(await down.goals.check(CLAIM, url));
  f.state.heading = 'Things';
  const stalled = rig(s, f, thingsFlow);
  const planned = asOutcome(await stalled.goals.check(CLAIM, url));
  f.state.items = OK;
  f.state.heading = 'Items';
  return held([
    [`browsed once: ${browsed.line}`, all([browsed.done, first.planned.length === 1])],
    [`replayed, no tab, the cookie carried: ${replayed.line}`, all([replayed.done, again.planned.length === 0, !navigated(again.calls), replayed.line.endsWith('replayed'), replayed.thoughtMs < REPLAY_WITHIN_MS, replayed.findings.length === 1])],
    [`the API down: fell to the kept steps in the page — ${down.logged.find((l) => l.includes('the replay fell')) ?? 'nothing fell'}`, all([!fell.done, navigated(down.calls), down.planned.length === 0, down.logged.some((l) => l.includes('answered 500'))])],
    [`the heading gone too: fell to the planner — ${planned.line}`, all([!planned.done, navigated(stalled.calls), stalled.planned.length === 1, stalled.logged.some((l) => l.includes('the replay fell'))])],
  ]);
};

/** A module whose test fails today is not used, and the line says so; put right, it is used again. */
const untested = async (s: Stand, f: F): Promise<Case> => {
  const m = moduleOf(f);
  const good = m.text();
  writeFileSync(m.path, good.replace(/export const test = [^\n]*/u, 'export const test = (): boolean => false;'));
  const { r, done } = await pressed(s, f, '/moved-c');
  writeFileSync(m.path, good);
  const { r: back, done: used } = await pressed(s, f, '/moved-c');
  return held([
    [`not used, said on the line: ${done.line}`, all([done.done, r.planned.length === 0, done.line.includes('failed its test today'), done.line.includes('the kept steps ran')])],
    [`put right, used again: ${used.line}`, all([used.done, back.planned.length === 0, used.line.includes(`the site module ${moduleFile(f.origin)}:`)])],
  ]);
};

/** The notebook as the daemon made it: the check, the declaration, the README; one commit per render, the
 *  checkout clean, and `check.ts` — the shape's own judge — holding every module on it. */
const repo = (f: F): Case => {
  const git = (args: readonly string[]): string => execFileSync('git', ['-C', SITES_DIR, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const subjects = git(['log', '--format=%s']).split('\n');
  const checked = ((): boolean => {
    try {
      execFileSync(process.execPath, ['check.ts'], { cwd: SITES_DIR, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  return held([
    [`the notebook carries its check and its declaration`, all([existsSync(join(SITES_DIR, 'check.ts')), existsSync(join(SITES_DIR, '.briefy.json')), existsSync(join(SITES_DIR, 'README.md'))])],
    [`${String(subjects.length - 1)} renders committed on it — three goals and one fix — the checkout clean (${subjects.slice(0, -1).reverse().join(' · ')})`, all([subjects.length === MODULE_COMMITS + 1, git(['status', '--porcelain']) === '', f.origin !== ''])],
    [`node check.ts holds every module on it: ${checked ? 'ok' : 'refused'}`, checked],
  ]);
};

await runEval<Checks>({
  id: 'e100',
  casesPath: 'src/evals/sets/e100.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a second run of a T5 flow makes 0 model calls and completes in < 2 s · a moved button costs one ladder step and the module is rendered again with only that goal changed, committed within 5 s · a replayed request that returns non-2xx falls to rung C, then D · a module whose test() fails is not used and a row says so',
  run: () =>
    onStand('e100', serve, (s, _chrome, f) => [
      ['e100-kept', () => kept(s, f)],
      ['e100-moved', () => moved(s, f)],
      ['e100-healed', () => healed(s, f)],
      ['e100-replay', () => replay(s, f)],
      ['e100-untested', () => untested(s, f)],
      ['e100-repo', () => Promise.resolve(repo(f))],
    ]),
});
