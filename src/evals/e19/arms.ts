// E19's arms (T28): the same task on the same fixture, five times over, each time with one part of the brief
// left out — by withholding its **source**, never by editing the assembled text. The card is a scan, the task
// rules are recalled facts, the siblings are live rows on the board, the handoff is what a predecessor carried
// (`harness/brief.ts`): an arm that leaves one out is a worker that never had it, on the product's own path.
import type { Booted } from '../../harness/boot.js';
import { refreshCard } from '../../memory/scan.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { handoff } from '../../workers/handoff.js';

export const LINE = 'add an exported function double(n) to src/index.ts and a passing test for it in src/index.test.ts; run the tests';

export type Segment = 'card' | 'recall' | 'siblings' | 'handoff';
export const SEGMENTS: readonly Segment[] = ['card', 'recall', 'siblings', 'handoff'];
export const FULL = 'e19-full';

/** `e19-full` carries every segment; `e19-no-<segment>` every segment but that one. */
export const segmentsOf = (armId: string): readonly Segment[] => SEGMENTS.filter((s) => armId !== `e19-no-${s}`);
export const leftOut = (armId: string): Segment | null => SEGMENTS.find((s) => armId === `e19-no-${s}`) ?? null;

/** The test script is the glob form: `node --test src/` stopped searching a directory on Node 24 (the tester's
 *  first minutes went to fixing the script, 2026-09-21), and a fixture with a broken script measures that repair,
 *  not the brief. Node runs the `.ts` test itself. */
export const fixture = (): Promise<string> =>
  fixtureRepo(
    {
      'package.json': JSON.stringify({ name: 'e19-fixture', type: 'module', scripts: { test: "node --test 'src/**/*.test.ts'" } }, null, 1),
      'README.md': '# e19 fixture\n\nA tiny ESM package; tests run with node --test.\n',
      'src/index.ts': 'export const identity = (n: number): number => n;\n',
    },
    'fixture',
  );

/** What recall finds for the line: facts that share its content words (`harness/brief.ts taskRules`), the kinds
 *  that segment carries. Filed through the curator, the only writer (A6). */
const FACTS: readonly { readonly kind: 'task' | 'reference'; readonly text: string }[] = [
  { kind: 'task', text: 'a test in this repo is a src/<name>.test.ts file beside its module, run by npm test (node --test src/)' },
  { kind: 'reference', text: 'node --test runs a .ts test file only under a runtime that strips types; import from node:test and node:assert/strict' },
  { kind: 'task', text: 'an exported function goes in src/index.ts as a const arrow with its types written out, like identity' },
];

/** One live sibling, as the board would show it: another worker on the same file, so the brief has a reason
 *  to name it (`harness/legs.ts siblingsOf` reads `running` rows; a row filed after boot is never swept). */
const SIBLING_ID = 'e19-sibling';
const SIBLING_LINE = 'add an exported function triple(n) to src/index.ts and a passing test for it in src/index.test.ts';

/** What a predecessor would have handed over at its first checkpoint, in the handoff's own grammar (R7): the
 *  same fields, the same order, so the segment reads as a rotation's does and not as prose an eval typed. */
const CARRY = handoff(
  {
    kind: 'checkpoint',
    goal: LINE,
    hypothesis: '',
    done: ['read package.json: tests run with node --test src/'],
    remaining: ['add double to src/index.ts', 'write src/index.test.ts', 'run npm test'],
    decisions: [],
    files_touched: [],
    open_questions: [],
    failed_attempts: [],
    done_when: [
      { criterion: 'double is exported from src/index.ts', met: false, evidence: '' },
      { criterion: 'npm test passes with a test for double', met: false, evidence: '' },
    ],
    // The places that read found, as `fixture` writes them (investigate #517): the successor goes straight there.
    found: [
      { path: 'package.json', line: 5, claim: "npm test runs node --test 'src/**/*.test.ts'" },
      { path: 'src/index.ts', line: 1, claim: 'identity, the one export: a const arrow with its types written out — double goes beside it in that form' },
    ],
  },
  null,
).text;

/** A boot with workers scans the card itself (`harness/boot.ts renewRepo`), so an arm without it takes the scan
 *  back out — through the curator, the only writer (A6), as `refreshCard` retires a stale fact. */
const forgetCard = (b: Booted): void => {
  const facts = b.store.byKind('project', b.repo);
  if (facts.ok) for (const m of facts.value) b.curator.forget(m.id);
};

/** Put this arm's sources in place on a fresh boot; what comes back rides the run itself (the handoff is the
 *  `carry` of a hand-over, `harness/tasks.ts`). */
export const seed = async (b: Booted, cwd: string, armId: string): Promise<{ readonly carry?: string }> => {
  const has = new Set(segmentsOf(armId));
  if (has.has('card')) await refreshCard({ store: b.store, curator: b.curator }, cwd, b.repo);
  else forgetCard(b);
  if (has.has('recall')) for (const f of FACTS) b.curator.propose({ text: f.text, kind: f.kind, tags: ['e19'], source: 'e19', provenance: 'user' });
  if (has.has('siblings')) {
    b.store.ensureTask(SIBLING_ID, SIBLING_LINE, 'implement');
    b.store.updateTask(SIBLING_ID, { state: 'running', adapter: b.adapters[0] ?? null, repo: b.repo });
  }
  return has.has('handoff') ? { carry: CARRY } : {};
};
