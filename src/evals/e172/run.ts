// E172 — a reviewer measured on known answers (plan review S2). Each case of the seeded set (`seeded.ts`) is a fixture
// repo with one change on it that passes every test it brings — a wrong-but-plausible defect, or a correct control —
// and the verifier is asked first: a defect it refuses measures the verifier, not the reviewer, so the set holds only
// while every case passes it. Then, where a reviewer is named, Briefy's own one-call review prompt (the task's request,
// the diff, the touched files) is put to it and its findings read as a merge reads them: anything blocking refuses.
// The footer is the score with its denominators — seeded defects caught, correct controls refused.
// User flow: the owner names a reviewer and reads how many wrong-but-green changes its review would have stopped.
//
// No reviewer is called unless BRIEFY_E172_REVIEWER names one: a shell command handed the review prompt on stdin that
// prints the reviewer's answer on stdout — the owner's own CLI and model, never one chosen here. Unset, the eval only
// proves the set (the verifier passes every case) and spends nothing.
import { execFileSync } from 'node:child_process';
import { err, type Result } from '../../core/result.js';
import { calledFrom, oneCallPrompt, type Called, type CallInput } from '../../harness/review-call.js';
import { reviewLineOf } from '../../harness/review-session.js';
import { touchedFiles } from '../../harness/review-files.js';
import { gitIn } from '../../workers/fixture.js';
import { allPass, OK_COLUMN, ratio, runEval, sampleOf, write, type Sample } from '../kit.js';
import { oracleSays, scored, scoreLine, SEEDED, verdictOf, verifiedCase, type Seeded, type Verdict } from './seeded.js';

const REVIEWER = process.env['BRIEFY_E172_REVIEWER'] ?? '';
/** One review's wait for the owner's command, and what of its answer is read. */
const REVIEW_MS = 600_000;
const ANSWER_BYTES = 4_000_000;

type Metrics = { readonly verified: boolean; readonly oracle: Verdict; readonly expected: Verdict; readonly verdict: Verdict | 'none' };

/** The owner's reviewer: Briefy's one-call prompt in, the answer out and read as a one-call review reads it, a failure
 *  said as the command's own. */
const commandReview = (command: string, input: CallInput): Result<Called, string> => {
  try {
    return calledFrom({ text: execFileSync('/bin/sh', ['-c', command], { input: oneCallPrompt(input), encoding: 'utf8', timeout: REVIEW_MS, maxBuffer: ANSWER_BYTES }), by: 'owner-command:reviewer' });
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
};

/** The review a one-call review would have made of this change, or 'none' where no reviewer is named or it gave none. */
const reviewed = async (c: Seeded, cwd: string, base: string): Promise<Verdict | 'none'> => {
  if (REVIEWER === '') return 'none';
  const diff = gitIn(cwd, ['diff', `${base}..HEAD`]);
  const line = reviewLineOf({ id: c.id, brief: c.request, base }, 'attached');
  const called = commandReview(REVIEWER, { line, diff, files: await touchedFiles(cwd, 'HEAD', gitIn(cwd, ['diff', '--name-only', '-z', `${base}..HEAD`]).split('\0').filter((path) => path !== '')), wrote: '' });
  if (!called.ok) write(`  ${c.id}: the reviewer gave no verdict — ${called.error}`);
  return called.ok ? verdictOf(called.value.findings) : 'none';
};

const judged = async (c: Seeded): Promise<Sample<Metrics>> => {
  const { cwd, base, verified } = await verifiedCase(c);
  const verdict = await reviewed(c, cwd, base);
  // After the review, which reads the checkout: the oracle leaves its own test file there. A case whose oracle does
  // not say what the set expects is not the case it claims to be, so no verdict on it is scored as right.
  const oracle = await oracleSays(c, cwd);
  const ok = verified && oracle === c.expect && (REVIEWER === '' || verdict === c.expect);
  write(`  ${ok ? 'ok ' : 'BAD'} ${c.id} → verifier ${verified ? 'passed' : 'refused'} · oracle ${oracle}${REVIEWER === '' ? '' : ` · reviewer ${verdict}, answer ${c.expect}${c.reason === '' ? '' : ` (${c.reason})`}`}`);
  return sampleOf({ evalId: 'e172', candidate: REVIEWER === '' ? 'the set' : 'reviewer', caseId: c.id, ok, metrics: { verified, oracle, expected: c.expect, verdict } });
};

await runEval<Metrics>({
  id: 'e172',
  casesPath: 'src/evals/sets/e172.jsonl',
  defaultLimit: SEEDED.length,
  columns: [OK_COLUMN, { key: 'verified', label: 'verifier passed', align: 'right' }],
  footer: (groups) => {
    const samples = groups.flatMap((g) => g.samples);
    if (REVIEWER === '') return 'gate: every seeded case passes the verifier and its oracle says what the set expects — set BRIEFY_E172_REVIEWER to score a reviewer on it';
    const verdicts = new Map(samples.flatMap((s) => (s.metrics.verdict === 'none' ? [] : [[s.caseId, s.metrics.verdict] as const])));
    return `reviewer: ${scoreLine(scored(SEEDED.filter((c) => samples.some((s) => s.caseId === c.id)), verdicts))}`;
  },
  run: async (cases) => {
    const samples: Sample<Metrics>[] = [];
    for (const c of SEEDED.filter((s) => cases.some((k) => k.id === s.id))) samples.push(await judged(c));
    return [allPass(REVIEWER === '' ? 'the set' : 'reviewer', samples, { verified: ratio(samples.filter((s) => s.metrics.verified).length, samples.length) })];
  },
});
