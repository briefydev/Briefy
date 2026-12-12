// **A reviewer's own check that contradicts the repo's own test is a note, not a blocker** (walk 7). The review wrote
// `src/__proof__/merge-store.test.js`, expecting `tags` in count order; the shipped test `countTags sorts by tag`
// (test/tags.test.js:21) asserts alphabetical order. The failed proof became a must-fix, the worker rightly reported
// the contradiction, and the update of goal g1 failed on it. The repo's own test is the behaviour the owner shipped: a
// check written by the reviewer cannot outrank it. So when a worker's conflict names the review's own check and a test
// file the repo held before the task began, unchanged since (so a worker cannot write the test it names), that check is set down to a note on the review — for the person to read — and the
// worker is told to report its work as it stands.
//
// **Nor can it outrank the request** (the fifth 17-job matrix, 2026-12-01, devjson): the review's own check expected
// `lines === 2` where `stats()` has always said 3, and the worker stopped on "'Output without --json is unchanged' forbids
// changing that number". The person had to pick, the must-fix stood, and the PR they asked for was never pushed. A
// conflict that names the review's own check and quotes the request's own words is settled for the request the same way.
import { normalize } from 'node:path';
import { git } from '../core/git-output.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { findingsOf } from './findings.js';
import { feedbackOwed } from './kept-session.js';
import { blockingIn, OWN_CHECK, reviewFact, setDown } from './severity.js';
import { splitSpec } from './spec.js';

/** The file a review's own check runs from: the check its must-fix came with (`round-check.ts`), or as a finding an
 *  earlier version stored names it. */
const proofFileOf = (f: { readonly claim: string; readonly check?: { readonly file: string } | null | undefined }): string | null => {
  if (f.check !== undefined && f.check !== null) return f.check.file;
  if (!f.claim.startsWith(OWN_CHECK)) return null;
  const file = f.claim.slice(OWN_CHECK.length).split(', run as')[0]?.trim() ?? '';
  return file === '' ? null : file;
};

/** A test file a sentence names: `test/tags.test.js`, `src/a.spec.ts`. */
const TEST_FILE = /(?<![\w/.-])((?:[\w.-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?)(?::\d+)?/gu;
const PROOF_DIR = '__proof__';

/** The repo's own test files a conflict names, apart from the review's check: each one there at the task's base and
 *  unchanged in the worker's checkout since, so the worker's word alone cannot make one. */
const shippedTestsIn = async (said: string, proof: string, at: { readonly cwd: string; readonly base: string }): Promise<readonly string[]> => {
  const named = [...new Set([...said.matchAll(TEST_FILE)].map((m) => normalize(m[1] ?? '')))].filter((f) => f !== normalize(proof) && !f.split('/').includes(PROOF_DIR));
  const kept = await Promise.all(named.map(async (f) => (await git(at.cwd, ['cat-file', '-e', `${at.base}:${f}`])).ok && (await git(at.cwd, ['diff', '--quiet', at.base, '--', f])).ok));
  return named.filter((_, i) => kept[i] === true);
};

/** A quoted span long enough to be a sentence of the request, not a value: 'Output without --json is unchanged'. */
const QUOTED = /(?:^|[\s(:])['"“‘]([^'"”’\n]{12,})['"”’]/gu;
const plain = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim();
/** The first span the conflict quotes word for word from the request as filed (its brief, before Briefy's spec), or null. */
const requestQuoted = (said: string, brief: string): string | null => {
  const request = plain(splitSpec(brief).line);
  return [...said.matchAll(QUOTED)].map((m) => (m[1] ?? '').trim()).find((q) => request.includes(plain(q))) ?? null;
};

const briefOf = (store: Store, taskId: string): string => taskIn(store, taskId)?.brief ?? '';
/** What the review's check contradicts that outranks it: a test the repo shipped, or the request's own words. */
const outranking = async (said: string, proof: string, at: { readonly cwd: string; readonly base: string; readonly brief: string }): Promise<string | null> => {
  const shipped = await shippedTestsIn(said, proof, at);
  if (shipped.length > 0) return `the repo's own test ${shipped.join(', ')}`;
  const quoted = requestQuoted(said, at.brief);
  return quoted === null ? null : `the request's own words "${quoted}"`;
};

/** The task's branch is still the commit its newest review read: work since is a new review's to decide. */
export const readAtHead = async (cwd: string, row: TaskRow): Promise<boolean> => {
  const head = (row.review?.upTo ?? '') === '' ? null : await git(cwd, ['rev-parse', '--verify', '--quiet', `${row.branch ?? ''}^{commit}`]);
  return head?.ok === true && head.value.trim() === row.review?.upTo;
};

/** **A task done on the very commit its newest blocking review read is decided again** (17-job matrix, 2026-12-01): no review
 *  reads it again (`review-size.ts standsUnchanged`). With no must-fix standing now (one set down above) it is decided clear;
 *  after a session round that ran and changed nothing — never one still owed — Briefy's one retry is over (`retryOver`). */
type Verdict = { readonly blocking: number; readonly blockers: number; readonly fixTaskId: string; readonly inSession?: true | undefined };
type Again<R> = { readonly store: Store; readonly cwd: string; readonly ours: (row: TaskRow | undefined) => boolean; readonly newest: (taskId: string) => R | undefined; readonly decide: (r: R) => Promise<void> };
const standsNow = <R extends Verdict>(store: Store, row: TaskRow, newest: R | undefined): R | null => {
  if (row.state !== 'done' || newest === undefined || Math.max(newest.blocking, newest.blockers) === 0) return null;
  if (blockingIn(findingsOf(store, row.id)).length === 0) return { ...newest, blockers: 0, blocking: 0, fixTaskId: '' };
  return newest.inSession === true && !feedbackOwed(row) ? { ...newest, inSession: undefined } : null;
};
export const decidedAgain = async <R extends Verdict>(d: Again<R>, taskId: string): Promise<void> => {
  const row = taskIn(d.store, taskId), now = row !== undefined && d.ours(row) ? standsNow(d.store, row, d.newest(taskId)) : null;
  if (row !== undefined && now !== null && await readAtHead(d.cwd, row)) await d.decide(now);
};

/** The worker's words when its conflict is settled this way, or null where the conflict is not the review's check
 *  against a shipped test or the request. The finding is set down on the task's review, its reason first (`severity.ts setDown`). */
export const proofContradicted = async (store: Store, taskId: string, conflict: string, where: { readonly cwd: string; readonly base: string }): Promise<string | null> => {
  const found = findingsOf(store, taskId);
  const at = found.findIndex((f) => f.superseded === undefined && proofFileOf(f) !== null && conflict.includes(proofFileOf(f) ?? ''));
  const finding = found[at];
  const proof = finding === undefined ? null : proofFileOf(finding);
  if (finding === undefined || proof === null) return null;
  const over = await outranking(conflict, proof, { ...where, brief: briefOf(store, taskId) });
  if (over === null) return null;
  const next = found.map((f, i) => (i === at ? setDown(f, `the worker showed it contradicts ${over}`) : f));
  const had = taskIn(store, taskId)?.review;
  store.updateTask(taskId, { reviewFindings: JSON.stringify(next), review: reviewFact(next, { confidence: had?.confidence ?? null, upTo: had?.upTo ?? '' }) });
  return `Your conflict is settled: the review's own check ${proof} contradicts ${over}, so it is a note now, not a blocker. Change nothing for it; report your work as it stands, with no conflict.`;
};
