// E168 — what two filmed demos found, held end to end (task row 102). On real models a goal whose tests serve on
// 127.0.0.1 was failed twice by its own check (the sandbox gave it no loopback, node:test waited on EPERM to the 300 s
// limit); a failed goal said `test ✗` and nothing else, and the chat named a cause that was not it; `/plan` typed after a
// question planned the question; and a goal that conflicted with your branch stopped at `/merge`. Each is driven here on a
// real boot, a real jail and real git — the workers scripted, no model.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePlan, type Plan } from '../../core/goal.js';
import { ok } from '../../core/result.js';
import { isDocsTask } from '../../harness/goal-docs.js';
import { wakeLine } from '../../harness/front-wake.js';
import { LAND_MARKER } from '../../harness/land-fix.js';
import { taskRows } from '../../memory/store.js';
import type { SpawnOptions } from '../../workers/adapter.js';
import { commitAll, fixtureRepo, until } from '../../workers/fixture.js';
import { askedOf, caseGroup, held, mustBoot, NO_AUTH, OK_COLUMN, oneActAdapter, playGoal, reportWith, runEval, type Checks, type WorkerEvent } from '../kit.js';

const WAIT_MS = 120_000;
/** How much of a line a BAD row quotes. */
const QUOTE = 200;
const MANIFEST = JSON.stringify({ name: 'e168', type: 'module', scripts: { test: 'node --test' } });
/** A test that serves itself on 127.0.0.1 — refused at once, not hung, where the jail gives it no loopback. */
const SERVES = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { createServer } from 'node:http';\ntest('serves itself on 127.0.0.1', async () => {\n  const s = createServer((q, r) => r.end('ok'));\n  await new Promise((done, fail) => { s.on('error', fail); s.listen(0, '127.0.0.1', done); });\n  const got = await (await fetch(`http://127.0.0.1:${s.address().port}/`)).text();\n  s.close();\n  assert.equal(got, 'ok');\n});\n";
/** A test each task passes alone and their goal fails together: the goal's own check is the only one that sees it. */
const APART = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\ntest('one and two never both', () => {\n  assert.ok(!(existsSync('one.txt') && existsSync('two.txt')), 'one.txt and two.txt are never both here');\n});\n";

/** A file written and committed — and nothing committed where it already said that: a verifier's retry asks again. */
const commit = (dir: string, file: string, text: string, message: string): void => {
  writeFileSync(join(dir, file), text);
  if (execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim() !== '') commitAll(dir, message);
};

/** The scripted crew, by what it is asked: a piece writes its file; the goal's docs task its README; a fix brings the
 *  branch in, keeping both. */
const crew = (asked: string, o: SpawnOptions): WorkerEvent => {
  if (asked.includes(LAND_MARKER)) {
    const into = /git merge ([^\s`]+)/u.exec(asked)?.[1] ?? 'main';
    try {
      execFileSync('git', ['-C', o.cwd, 'merge', '--no-commit', into], { stdio: 'ignore' });
    } catch {
      // The conflict this task is for: both sides kept.
    }
    commit(o.cwd, 'a.js', 'export const a = 2 + 3; // both kept\n', `bring ${into} in, both kept`);
    return reportWith(`brought ${into} in and kept both`, ['a.js']);
  }
  if (isDocsTask(asked)) {
    commit(o.cwd, 'README.md', '# e168\n', 'the docs, once for the goal');
    return reportWith('wrote the README once for the goal', ['README.md']);
  }
  const file = asked.includes('two') ? 'two.txt' : asked.includes('a.js') ? 'a.js' : 'one.txt';
  commit(o.cwd, file, file === 'a.js' ? 'export const a = 2;\n' : `${file}\n`, `write ${file}`);
  return reportWith(`wrote ${file}`, [file]);
};

/** A boot whose planner answers `plan` and keeps the owner's words it was handed. */
const act = (o: SpawnOptions, brief: string): WorkerEvent => crew(askedOf(brief), o);

const booted = async (repo: string, plan: Plan): Promise<{ readonly b: Awaited<ReturnType<typeof mustBoot>>; readonly owners: string[] }> => {
  const owners: string[] = [];
  const b = await mustBoot({ cwd: repo, db: ':memory:', workers: 'cold', adapters: [oneActAdapter(act)], preferred: null, auth: NO_AUTH, planner: (_line, owner) => { owners.push(owner ?? ''); return Promise.resolve(ok(plan)); } });
  await b.tasks.setReviewMode('off');
  return { b, owners };
};

const planOf = (lines: readonly string[]): Plan => parsePlan(JSON.stringify({ tasks: lines.map((line) => ({ line, depends_on: [] })) })) ?? { tasks: [] };
const goalRow = (b: Awaited<ReturnType<typeof mustBoot>>): { readonly state: string; readonly summary: string; readonly owner: string } => {
  const goals = b.store.goals();
  const g = goals.ok ? goals.value[0] : undefined;
  return { state: g?.state ?? '?', summary: g?.summary ?? '', owner: g?.owner ?? '' };
};

/** A goal whose tests serve on 127.0.0.1 is done — its check said when it started, and never ran into the limit. */
const serves = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await fixtureRepo({ 'package.json': MANIFEST, 'test/serve.test.js': SERVES }, 'base');
  const { b } = await booted(repo, planOf(['write one.txt']));
  const seen: string[] = [];
  b.bus.subscribe((e) => seen.push(e.type));
  const t0 = performance.now();
  await playGoal(b, 'write one.txt');
  const g = goalRow(b);
  await b.stop();
  return held([
    [`the goal is done (it was ${g.state}: ${g.summary.slice(0, QUOTE)})`, g.state === 'done'],
    ['its own check was said as it started', seen.includes('goal.checking') && seen.indexOf('goal.checking') < seen.indexOf('goal.done')],
    [`it never waited on a refused listen (${String(Math.round(performance.now() - t0))} ms)`, performance.now() - t0 < WAIT_MS],
  ]);
};

/** A goal whose work fails its own check says which check and in its own words, first — and the news says so. Since plan
 *  step 3 (2026-10-13) the goal waits on the task its check refused instead of failing with it; the words lead all the same. */
const says = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await fixtureRepo({ 'package.json': MANIFEST, 'test/apart.test.js': APART }, 'base');
  const { b } = await booted(repo, planOf(['write one.txt', 'write two.txt']));
  let news = '';
  b.bus.subscribe((e) => {
    if (e.type === 'goal.done' || e.type === 'goal.waiting') news = wakeLine(e) ?? '';
  });
  await playGoal(b, 'write one.txt and two.txt');
  const g = goalRow(b);
  await b.stop();
  return held([
    [`the goal waits on the task its check refused (${g.state}: ${g.summary.slice(0, QUOTE)})`, g.state === 'awaiting' && /^waiting on #\d+: /u.test(g.summary)],
    [`its summary leads with the red check and its words: ${g.summary.slice(0, QUOTE)}`, /^waiting on #\d+: test ✗ \(/u.test(g.summary) && g.summary.includes('never both here')],
    [`the news says it waits and why: ${news.slice(0, QUOTE)}`, /^goal g1 waits on #\d+ — waiting on #\d+: test ✗ \(/u.test(news)],
  ]);
};

/** `/plan` after a question plans its own words: the planner is handed them, and the goal keeps them. */
const planned = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await fixtureRepo({ 'one.txt': 'base\n' }, 'base');
  const { b, owners } = await booted(repo, planOf(['write one.txt']));
  b.bus.emit({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'how does the game decide the snake dies?' });
  const goal = 'make it worth replaying: a high score, p pauses, and it speeds up';
  await b.front.run(`/plan ${goal}`);
  await until(() => owners.length > 0, WAIT_MS);
  const g = goalRow(b);
  await b.stop();
  return held([
    [`the planner was handed the /plan words (${JSON.stringify(owners)})`, owners[0] === goal],
    [`the goal keeps them (${JSON.stringify(g.owner)})`, g.owner === goal],
  ]);
};

/** A goal that conflicts with your branch at `/merge` names the path and gets its fix; then it merges with both kept. */
const conflicts = async (): Promise<Checks & { readonly ok: boolean }> => {
  const repo = await fixtureRepo({ 'a.js': 'export const a = 1;\n' }, 'base');
  const { b } = await booted(repo, planOf(['change a.js to 2']));
  await playGoal(b, 'change a.js to 2');
  commit(repo, 'a.js', 'export const a = 3;\n', 'another agent landed first');
  const refused = await b.front.run('/merge g1');
  const first = refused.ok ? refused.value.text : refused.error;
  const fixed = await until(() => goalRow(b).state === 'done' && taskRows(b.store).some((t) => t.brief.includes(LAND_MARKER) && t.state === 'done'), WAIT_MS);
  const merged = await b.front.run('/merge g1');
  const second = merged.ok ? merged.value.text : merged.error;
  const landed = readFileSync(join(repo, 'a.js'), 'utf8');
  await b.stop();
  return held([
    [`the refusal names the path and its fix: ${first.slice(0, QUOTE)}`, /goal g1 did not merge — it conflicts with main in a\.js · task #\d+ brings main into it and keeps both sides/u.test(first)],
    ['the fix ran on the goal and the goal checked itself again', fixed],
    [`then it merged, both kept: ${second.slice(0, QUOTE)} · a.js = ${landed.trim()}`, second.startsWith('merged goal g1') && landed === 'export const a = 2 + 3; // both kept\n'],
  ]);
};

const CASES = [
  ['e168-serves', serves],
  ['e168-says', says],
  ['e168-plan', planned],
  ['e168-conflict', conflicts],
] as const;

await runEval<Checks>({
  id: 'e168',
  casesPath: 'src/evals/sets/e168.jsonl',
  defaultLimit: CASES.length,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: a goal serving on 127.0.0.1 is done · a red goal leads with its check’s own words · /plan plans its own words · a conflict at /merge gets its fix and lands with both kept',
  run: async () => [await caseGroup('e168', 'demo problems', CASES)],
});
