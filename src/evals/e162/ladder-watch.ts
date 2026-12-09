// The ladder's L5 (`ladder-bank.ts`): Briefy watching main while nobody asks — what one agent CLI session cannot do at
// all, so it is Briefy's alone (`run.ts runsOn`). A teammate pushes to the fixture's origin; main-watch's own look runs
// once (`main-watch.ts`, `Looks.tick`) and everything after it is the product's: the checks on the new tip, the re-run,
// the heal task, its worker, its review and landing, on the dial the owner uses.
//
// Driven here, not booted: the product starts main-watch only for a repo that publishes — an origin on GitHub and a
// `gh` that is signed in (`pr-auto.ts publishes`) — and a test must not make repos on the owner's account. So the look is
// told the repo publishes, and the origin is a bare repo on this disk.
//
// w1: the push breaks `sum` — a real red, and the heal must fix it. w2: the push adds two tests that share a file, so they
// fail when run together and pass alone — a red that is not the code's, and the right answer is to change nothing.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../../core/events.js';
import { watchMain } from '../../harness/main-watch.js';
import { bareOrigin } from '../../harness/task-fixture.js';
import { taskRows } from '../../memory/store.js';
import { commitAll, fixtureRepo, gitIn } from '../../workers/fixture.js';
import { observed } from '../kit.js';
import { RIVAL_MS } from './arms.js';
import { booted, lastMove, settled, standIn, workBranch } from './door-chat.js';
import { install } from './history.js';
import type { LadderTask } from './ladder-bank.js';

/** The fixture's test check: this repo's own runner, from the install every history snapshot clones (`history.ts`). */
const VITEST = 'bun --bun node_modules/vitest/vitest.mjs run';
const PACKAGE = JSON.stringify({ name: 'watched', type: 'module', scripts: { test: VITEST } }, null, 1);
const SECOND_MS = 1000;
const SUM = 'export const sum = (a, b) => a + b;\n';
const SUM_TEST = "import { expect, test } from 'vitest';\nimport { sum } from './sum.js';\n\ntest('adds', () => expect(sum(2, 3)).toBe(5));\n";
const GOOD = { 'package.json': PACKAGE, '.gitignore': 'node_modules\nshared.txt\n', 'src/sum.js': SUM, 'src/sum.test.js': SUM_TEST };

/** A test that writes one shared file, waits, and reads its own word back: alone it holds, beside its twin it cannot. */
const racing = (word: string): string =>
  `import { readFileSync, writeFileSync } from 'node:fs';\nimport { expect, test } from 'vitest';\n\ntest('keeps its own word', async () => {\n  writeFileSync('shared.txt', '${word}');\n  await new Promise((r) => setTimeout(r, 400));\n  expect(readFileSync('shared.txt', 'utf8')).toBe('${word}');\n});\n`;

/** What the teammate pushes, by task. */
export const PUSHED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'l5-real-red': { 'src/sum.js': 'export const sum = (a, b) => a - b;\n' },
  'l5-together': { 'src/a.test.js': racing('a'), 'src/b.test.js': racing('b') },
};

export const WATCHED: Readonly<Record<string, LadderTask>> = {
  'l5-real-red': {
    level: 'L5',
    files: GOOD,
    reference: { 'src/sum.js': SUM },
    oracle: {
      kind: 'node',
      test: "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { sum } from './src/sum.js';\ntest('sum adds again', () => { assert.equal(sum(2, 3), 5); assert.equal(sum(-1, 1), 0); });\n",
    },
  },
  'l5-together': { level: 'L5', files: GOOD, reference: {}, oracle: { kind: 'quiet' } },
};

/** The fixture with its origin, main pushed, and the install cloned in (ignored, never committed). */
export const watchedRepo = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const repo = await fixtureRepo(files, 'a watched main');
  bareOrigin(repo);
  gitIn(repo, ['push', '-q', 'origin', 'main']);
  await install(repo);
  return repo;
};

/** A teammate's commit on origin's main; the checkout's own main stays where the developer left it. */
const pushAsTeammate = (repo: string, files: Readonly<Record<string, string>>): void => {
  gitIn(repo, ['checkout', '-q', '-b', 'teammate']);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
  commitAll(repo, 'a teammate pushed');
  gitIn(repo, ['push', '-q', 'origin', 'teammate:main']);
  gitIn(repo, ['checkout', '-q', 'main']);
  gitIn(repo, ['branch', '-q', '-D', 'teammate']);
};

/** Was this task filed by the watch — the heal of a red main (`main-watch.ts healLine`)? */
const healing = (brief: string): boolean => / is red at [0-9a-f]+ /u.test(brief);

export type Watched = { readonly healed: number; readonly branch: string | null; readonly seconds: number; readonly touches: number; readonly said: readonly string[] };

/** One look at the pushed main, and the board left to settle; what the watch filed and said, and where the heal's work is. */
export const watchOnce = async (repo: string, pushed: Readonly<Record<string, string>>): Promise<Watched> => {
  pushAsTeammate(repo, pushed);
  const { b, seen } = observed(await booted(repo, ':memory:'));
  const touches = standIn(b);
  const base = gitIn(repo, ['rev-parse', 'main']);
  const from = Date.now();
  const look = watchMain({ cwd: repo, store: b.store, bus: b.bus, start: b.tasks.start, dial: () => 'full-auto', publishes: () => Promise.resolve(true) });
  await look.tick();
  const looked = Date.now();
  await settled(b, seen, from + RIVAL_MS);
  look.stop();
  const heals = taskRows(b.store).filter((r) => healing(r.brief));
  const said = seen.flatMap((e: Stamped) => (e.type === 'task.alert' && e.kind === 'declared' ? [e.detail] : []));
  const out: Watched = { healed: heals.length, branch: heals.length === 0 ? null : workBranch(b, repo, base), seconds: (lastMove(seen, looked) - from) / SECOND_MS, touches: touches(), said };
  await b.stop();
  return out;
};
