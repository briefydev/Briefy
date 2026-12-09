// E23 — one daemon, every repo (A8, pain 5): two repos attached to the same daemon keep their own board, their
// own worktrees, their own project card and their own transcript, while the store, the bus and the card that asks
// you a question stay shared. Scripted workers; every claim read back off the store. A **bare folder** on the
// same daemon (T32) keeps its own transcript too: the owner opened one and found another repo's failed task and
// their own questions from it already there (2026-09-21) — the folder's store view is keyed '' and '' read as no
// filter, so it replayed everything.
import { bootShared, type Booted } from '../../harness/boot.js';
import { compileMemory } from '../../memory/compile.js';
import { basename } from 'node:path';
import { fixtureRepo, tempDir } from '../../workers/fixture.js';
import { allPass, attachTo, NO_AUTH, OK_COLUMN, quietWorker, ratio, runEval, runOne, sampleOf, write, type Sample, type WorkerAdapter } from '../kit.js';

type Metrics = {
  readonly separateRepos: boolean;
  readonly boardsApart: boolean;
  readonly cardsApart: boolean;
  readonly worktreesApart: boolean;
  readonly transcriptsApart: boolean;
  readonly oneStore: boolean;
};

const CHECKS = 6;
const TAIL = 10;
const REPOS = 2;

const quiet: WorkerAdapter = quietWorker();

const attach = async (shared: Awaited<ReturnType<typeof bootShared>>, cwd: string): Promise<Booted> => {
  if (!shared.ok) throw new Error(shared.error);
  const booted = await attachTo(shared.value, cwd, [quiet]);
  // E23 is about what two repos keep apart; the review loop is E27's subject and would add a task to each.
  await booted.tasks.setReviewMode('off');
  return booted;
};

type Judged = { readonly api: Booted; readonly site: Booted; readonly bare: Booted; readonly apiRepo: string; readonly siteRepo: string; readonly worktrees: readonly string[]; readonly everything: ReturnType<Booted['store']['tasks']> | null };

/** What the front says in the bare folder: one turn on its own bus, stamped by its folder. */
const BARE_LINE = 'hello from the bare folder';
const TURNS = ['turn.started', 'task.done'];

const countOf = (rows: ReturnType<Booted['store']['tasks']> | null): number => (rows?.ok === true ? rows.value.length : 0);

/** The attachment is the repo git names, however the caller spelled the path. */
const named = (b: Booted, cwd: string): boolean => b.repo.endsWith(basename(cwd));

/** A repo's replay carries its own tasks and nobody else's — and carries something: an empty tail would pass
 *  `every` while proving nothing (R20 review). */
const onlyAbout = (tail: ReturnType<Booted['store']['recent']>, taskId: string): boolean => {
  const events = tail.ok ? tail.value : [];
  return events.length > 0 && events.every((e) => JSON.stringify(e).includes(taskId));
};

/** Everything E23 claims, read off the two attachments and the one store underneath them. */
const cardsApart = (api: Booted, site: Booted): boolean => {
  const apiCard = compileMemory(api.store, api.repo).card;
  const siteCard = compileMemory(site.store, site.repo).card;
  return apiCard.includes('server.js') && !apiCard.includes('static page') && siteCard.includes('static page') && !siteCard.includes('server.js');
};

const judge = (j: Judged): Metrics => {
  const [apiTree = '', siteTree = ''] = j.worktrees;
  return {
    // git resolves symlinks (/var → /private/var on macOS), which is exactly why the repo key is git's answer.
    separateRepos: named(j.api, j.apiRepo) && named(j.site, j.siteRepo) && j.api.repo !== j.site.repo,
    boardsApart: boardOf(j.api).join() === 'api-1' && boardOf(j.site).join() === 'site-1',
    cardsApart: cardsApart(j.api, j.site),
    worktreesApart: apiTree !== '' && siteTree !== '' && apiTree !== siteTree,
    // …and the bare folder's replay is its one turn: neither repo's task, and its turn in neither repo's tail.
    transcriptsApart: onlyAbout(j.api.store.recent(TURNS, TAIL), 'api-1') && onlyAbout(j.site.store.recent(TURNS, TAIL), 'site-1') && onlyAbout(j.bare.store.recent(TURNS, TAIL), BARE_LINE),
    // One store underneath: both repos' rows are there when nobody asks for a repo in particular.
    oneStore: countOf(j.everything) === REPOS,
  };
};

const boardOf = (b: Booted): readonly string[] => {
  const rows = b.store.tasks();
  return rows.ok ? rows.value.map((r) => r.id) : [];
};

await runEval<Metrics>({
  id: 'e23',
  casesPath: 'src/evals/sets/e23.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'apart', label: 'board · card · worktrees · transcript', align: 'right' },
  ],
  footer: 'gate: two repos on one daemon keep their own board, card, worktrees and transcript, and share one store',
  run: async () => {
    const apiRepo = await fixtureRepo({ 'package.json': '{ "name": "api" }\n', 'server.js': 'export const serve = () => 1;\n' }, 'api');
    const siteRepo = await fixtureRepo({ 'package.json': '{ "name": "site" }\n', 'index.html': '<h1>site</h1>\n' }, 'site');
    const shared = await bootShared({ cwd: apiRepo, db: ':memory:', workers: 'none', preferred: null, auth: NO_AUTH });
    const api = await attach(shared, apiRepo);
    const site = await attach(shared, siteRepo);
    const bare = await attach(shared, await tempDir());
    bare.bus.emit({ type: 'turn.started', turnId: 'bare-t1', kind: 'chat', input: BARE_LINE });

    api.curator.propose({ text: 'the api is served by server.js', kind: 'project', source: 'user' });
    site.curator.propose({ text: 'the site is one static page', kind: 'project', source: 'user' });
    await runOne(api, 'api-1', 'add a health endpoint');
    await runOne(site, 'site-1', 'add a favicon');

    const worktrees = [api, site].map((b) => {
      const rows = b.store.tasks();
      return rows.ok ? (rows.value[0]?.worktree ?? '') : '';
    });
    const apart = judge({ api, site, bare, apiRepo, siteRepo, worktrees, everything: shared.ok ? shared.value.store.tasks() : null });
    write(`  api board=${boardOf(api).join()} in ${worktrees[0] ?? ''}`);
    write(`  site board=${boardOf(site).join()} in ${worktrees[1] ?? ''}`);
    const bareTail = bare.store.recent(TURNS, TAIL);
    write(`  bare folder ${bare.folder} replays ${String(bareTail.ok ? bareTail.value.length : -1)} event(s)`);
    await api.stop();
    await site.stop();
    await bare.stop();
    if (shared.ok) await shared.value.close();

    const passed = [apart.separateRepos, apart.boardsApart, apart.cardsApart, apart.worktreesApart, apart.transcriptsApart, apart.oneStore];
    const ok = passed.every(Boolean);
    write(`  two repos ${ok ? 'ok ' : 'BAD'} repos=${String(apart.separateRepos)} boards=${String(apart.boardsApart)} cards=${String(apart.cardsApart)} worktrees=${String(apart.worktreesApart)} transcripts=${String(apart.transcriptsApart)} oneStore=${String(apart.oneStore)}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e23', candidate: 'repos', caseId: 'e23-01', ok, metrics: apart })];
    return [allPass('repos', samples, { apart: ratio(passed.filter(Boolean).length, CHECKS) })];
  },
});
