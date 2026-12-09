// The stand E108 runs on: the real front on its real prefix and tools, over a tiny repo that has what the lines
// name — a cli with a `doctor` command, a server, a `legacy/` folder — with the two rules kept **before** the
// front opens (the prefix is compiled once a session, so a rule filed after boot reaches the judge and the jail
// but never the model's eyes), one failed task on the board for the lines about `#1`, and no browser: the
// `browser` tool keeps its name, words and schema — what the front decides by — and its hands are a stand-in
// that answers "done", because the subject is *which* tool the front reaches for, not what the tool then does.
import { NO_CLOCK } from '../../drive/clock.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok, type Result } from '../../core/result.js';
import type { Page } from '../../browser/read.js';
import type { Outcome } from '../../drive/drive.js';
import type { Booted } from '../../harness/boot.js';
import { keep } from '../../memory/keep.js';
import { refreshCard } from '../../memory/scan.js';
import { createRegistry } from '../../tools/registry.js';
import { tools } from '../../tools/index.js';
import type { Tool } from '../../tools/types.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { mustBoot } from '../scripted.js';
import { RULES } from './cases.js';

const FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'clinic', version: '0.1.0', type: 'module', bin: { clinic: 'src/cli.ts' }, scripts: { test: 'node --test src/', lint: 'eslint .' } }, null, 1),
  'README.md': '# clinic\n\nA tiny ESM package: `clinic doctor` prints the checks, `clinic version` the version. Tests run with node --test.\n',
  'src/index.ts': 'export const identity = (n: number): number => n;\n',
  'src/index.test.ts': "import { test } from 'node:test';\nimport { identity } from './index.ts';\ntest('identity', () => identity(1));\n",
  'src/cli.ts': "const [command] = process.argv.slice(2);\nif (command === 'doctor') console.log('node ok\\ngit ok');\nelse if (command === 'version') console.log('0.1.0');\nelse console.log('usage: clinic doctor|version');\n",
  'src/server.ts': "import { createServer } from 'node:http';\ncreateServer((req, res) => res.end(req.url === '/' ? 'clinic' : 'not found')).listen(3000);\n",
  'legacy/old.ts': 'export const old = 1;\n',
};

/** What the browser answers on this stand: a goal ran to done with its one finding, a page read as one line —
 *  the shapes the real hands return (`drive.ts Outcome`, `read.ts Page`), with nothing in them the front could
 *  carry into its next turn as a fact about the site. The call is what is judged, never the answer. */
const DONE: Outcome = { done: true, line: 'done — the goal ran on the stand', findings: [{ check: 'the goal ran', ok: true }], cost: { usd: 0, turns: 0 }, thoughtMs: 0, ...NO_CLOCK, why: '' };
const READ: Page = { url: 'about:blank', title: 'the page', settled: true, lines: ['(the page, as the stand reads it)'] };
const browserAnswer = (raw: unknown): Result<Page | Outcome, string> => ok(typeof raw === 'object' && raw !== null && 'read' in raw ? READ : DONE);

/** The daemon's own tools, the browser's hands swapped for the stand-in — its description, schema and permission
 *  untouched, so the front decides exactly as it would live (a goal is still a write behind the dial). */
const standIn = (): ReturnType<typeof createRegistry> => createRegistry(tools().list().map((t): Tool => (t.name === 'browser' ? { ...t, invoke: (raw) => Promise.resolve(browserAnswer(raw)) } : t)));

/** A board with one task on it: filed with no pool, it fails on the spot, so `#1` is a row the lines can name. */
const SEED_TASK = 'add a version endpoint';

export type Stand = { readonly b: Booted; readonly cwd: string };

export const judgementStand = async (): Promise<Stand> => {
  const cwd = await fixtureRepo(FILES, 'fixture');
  const db = join(await mkdtemp(join(tmpdir(), 'e108-')), 'store.sqlite');
  // First boot: what the front must already know when it opens — the rules, and the card to answer from.
  const seed = await mustBoot({ cwd, db, workers: 'none', preferred: null });
  for (const rule of RULES) keep(seed.curator, { text: rule, source: 'e108' });
  await refreshCard({ store: seed.store, curator: seed.curator }, cwd, cwd);
  await seed.stop();
  // Second boot: the front, its prefix compiled from that store. Every card is answered with its first option,
  // as the eval front does — a card is counted, never left waiting.
  const b = await mustBoot({ cwd, db, workers: 'none', preferred: null, registry: standIn() });
  b.bus.subscribe((e) => {
    if (e.type === 'question.asked') b.asker.answer(e.questionId, e.options[0] ?? 'y');
  });
  await b.front.file(SEED_TASK);
  return { b, cwd };
};
