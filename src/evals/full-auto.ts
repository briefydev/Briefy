// **The stand two evals drive full-auto on** (R7, and jscpd is a gate). E64 asks what the disposition *takes*;
// E140 asks what the loop *says* at the two endings that produce no review at all (2026-09-22 drive, row 5,
// second half). Both need the same three things — a repo whose contract declares a check, two adapters that
// behave by role, and a reviewer that is independent by the developer's own choice — and both had written them
// out.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Rung } from '../harness/ladder.js';
import { identityOf } from '../workers/adapter.js';
import { ok } from '../core/result.js';
import type { Booted } from '../harness/booted.js';
import { ADAPTER_IDS, familyOfAdapter, type AdapterId, type SpawnOptions, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { emptyReport } from '../workers/report.js';
import { commitAll } from '../workers/fixture.js';
import { adapterOf, capabilityNamed, toolEvent } from './kit.js';

/** The file the scripted builder adds, and the one a case reads out of the developer's own checkout. */
export const WORK_FILE = 'greatest.js';

/** The line every case files: one small helper, so the pipeline is the subject and the work never is. */
export const WORK_LINE = 'build a utils function to find the greatest of two numbers';

/** A repo whose contract declares a check: without one nothing mechanical vouches, and the take carries that note
 *  beside the one a case is about. */
export const DECLARING_REPO = { 'package.json': '{"name":"f","scripts":{"test":"exit 0"}}\n', '.briefy.json': '{"checks":[{"name":"test","run":"exit 0"}]}\n' };

/** What a reviewer reports, in the shape `review-call.ts` offers the model. */
export type Found = readonly { readonly path: string; readonly line: number; readonly severity: 'blocker' | 'must-fix' | 'nit'; readonly claim: string }[];

const CHECK_FILE = 'proof/greatest.test.mjs';
const CHECK = { n: 1, file: CHECK_FILE, run: `node ${CHECK_FILE}`, content: [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { greatestOfTwo } from '../greatest.js';",
  "test('negative and equal inputs', () => {",
  '  assert.equal(greatestOfTwo(-4, -2), -2);',
  '  assert.equal(greatestOfTwo(0, 0), 0);',
  `  console.log('briefy-test-ran ${CHECK_FILE}');`,
  '});', '',
].join('\n') };
const reviewReply = (input: string, found: Found): string => JSON.stringify({ findings: [...found], ...(input.includes('review_check') ? { review_check: CHECK } : {}) });

/** Either adapter returns check source with its verdict; the supervisor executes it. */
const both = (found: Found) => (o: SpawnOptions) =>
  async function* send(input: string): AsyncGenerator<WorkerEvent> {
    if (o.mode === 'review') {
      yield { type: 'output', output: emptyReport({ summary: 'read the diff against the spec', findings: [...found], ...(input.includes('review_check') ? { review_check: CHECK } : {}), notes: reviewReply(input, found) }) };
      return;
    }
    await writeFile(join(o.cwd, WORK_FILE), `export const greatestOfTwo = (a, b) => (a > b ? a : b); // ${o.workerId}\n`);
    commitAll(o.cwd, `add greatest (${o.workerId})`);
    yield toolEvent('Write', { file_path: WORK_FILE });
    yield { type: 'output', output: emptyReport({ summary: `added ${WORK_FILE}`, changes: [{ path: WORK_FILE, kind: 'added', note: '' }] }) };
  };

const [FIRST, SECOND] = ADAPTER_IDS;

/** Two adapters so a review has somewhere independent to go; both behave by role, not by name — and the names
 *  come from the declared list rather than this file, which may not carry a vendor's own name (R18). */
export const buildersAndReviewers = (found: Found = []): readonly WorkerAdapter[] => {
  const worker = (id: AdapterId): WorkerAdapter => adapterOf(both(found), capabilityNamed(id, 'plan', [`${id}-scripted`]));
  return FIRST === undefined || SECOND === undefined ? [] : [worker(FIRST), worker(SECOND)];
};

/** The direct-call route returns the same scripted review/proof answer as the worker route. */
export const fullAutoRungs = (): readonly Rung[] => buildersAndReviewers().flatMap(({ capability }) => capability.models.map((model) => ({ name: identityOf(capability.id, model), ask: (input: string) => Promise.resolve(ok(reviewReply(input, []))) })));

/** A review stays in the family that wrote the work unless a role says otherwise (16.5), and a scripted family
 *  has one model — so this developer chooses the other vendor for the reviewer, the way `/role reviewer` does,
 *  and the review is independent by choice rather than by accident of declaration order. */
export const chooseIndependentReviewer = async (b: Booted): Promise<void> => {
  const family = b.front.candidate.split(':')[0] ?? '';
  const home = ADAPTER_IDS.find((id) => familyOfAdapter(id) === family);
  const other = ADAPTER_IDS.find((id) => id !== home && (id === FIRST || id === SECOND));
  if (other !== undefined) await b.front.chooseRole('reviewer', other);
};

/** **The gate is the file, not the event**: whether the work reached the developer's own checkout. A merge that
 *  only says it happened is the exact failure the ⇡ row was invented to stop. */
export const landedIn = async (repo: string): Promise<boolean> => (await readFile(join(repo, WORK_FILE), 'utf8').catch(() => '')).includes('greatestOfTwo');
