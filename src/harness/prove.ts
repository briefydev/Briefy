// **A must-fix shown, not said** (the owner, 2026-09-26: "think out of the box … no limits"). Every review product says
// what might be wrong, and the loudest complaint about all of them is the same: noise — findings that are not bugs, and
// one-click suggestions that do not fix them. So Briefy's review of a PR does what none of them does: each must-fix is
// written as a small test and run, jailed, on the PR's own code. A test that fails there shows the defect; one that
// passes says the finding was a question, not a must-fix. A one-line suggestion is tried as well — the test runs again
// with it applied — and a suggestion that does not make it pass says so. The tests ride along: `@briefy fix` is told
// to add them and make them pass, so the defect a review found stays found.
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { z } from 'zod';
import { numberedCheckSchema, type ReviewCheck } from '../workers/review-check.js';
import { loadedRunOf, printedCases, ranNoTest, stopReason, testRunOf, UNLOADED } from './check-words.js';
import { declaredChecks } from './checks.js';
import type { Rung } from './ladder.js';
import { runnerIn } from './merge-after.js';
import { blockingIn, REQUESTED_GUARD_RULE, setDown } from './severity.js';
import { linesByOwner } from './spec.js';
import { git } from './results.js';
import { checkoutAt } from './throwaway.js';
import { withoutAnsi } from '../workers/filter.js';
import type { Check } from './verify.js';
import { ownCallsInWorkers } from '../core/config.js';
import { reviewerAsk, reviewerOutput, type ReviewerJob } from './review-session.js';
import { sameKey } from '../core/same-path.js';
import { tryCatch } from '../core/result.js';

/** A must-fix as the review said it. */
export type Claim = { readonly path: string; readonly line: number; readonly claim: string; readonly suggestion: string };
const test = numberedCheckSchema;
type Test = z.infer<typeof test>;
/** A finding the prover says is no defect of behaviour — a missing test, a duplication, a preference — and why. */
const opinion = z.object({ n: z.number().int(), not: z.string().min(1) });
const answer = z.object({ tests: z.array(z.unknown()) });
/** A worker's answer: every entry a test or an opinion, each kept as it was written — parsed to a test alone, an entry
 *  loses the word beside it (`broke`), and the rule that reads the word never ran with own calls on (2026-12-03). */
const entry = z.union([test, opinion]);
const strictAnswer = z.object({ tests: z.array(z.unknown().refine((t) => entry.safeParse(t).success)) });
/** What a test's entry says the defect breaks (`BREAKS`). */
const broke = z.object({ n: z.number().int(), breaks: z.string() });

/** proven: fails here, passes with the suggestion · shown: fails here, no one-line fix to try · unfixed: fails with
 *  the suggestion too · passed: the test passed, so the finding is a question · opinion: no defect of behaviour, so
 *  nothing to fail · unasked: fails here, on nothing the request asked (`BREAKS`) · unloaded: the test itself did not
 *  run · none: no test was written. The last two say nothing either way. */
export type Verdict = 'proven' | 'shown' | 'unfixed' | 'passed' | 'opinion' | 'unasked' | 'unloaded' | 'none';
export type Proof = { readonly claim: Claim; readonly verdict: Verdict; readonly test: Test | null; readonly evidence: string };

export const PROOF_HEADING = '### Briefy proof';
const MOST = 5;
const TOKENS = 8000;
const FILE_CHARS = 12_000;
const SHORT = 8;
const TAIL = 600;

const SCRATCH = 'Return the test source and command as JSON. Briefy saves and runs those tests in an isolated writable scratch checkout and returns the source and result as evidence. Do not write into the reviewed checkout or execute commands yourself.';
const RUNNER = "Use the repo's own test runner where it has one (its checks and package.json are below); with none, a small script that exits non-zero while the defect is there. `file` is a NEW path in the repo, never an existing file; `run` is the shell command, from the repo root, that runs only that test.";
const FORMAT = 'Answer with this JSON object and nothing else: {"tests":[{"n":1,"file":"src/__proof__/cart.test.ts","content":"…","run":"npx vitest run src/__proof__/cart.test.ts"},{"n":2,"not":"a missing test, not a defect"}]}';
const ASK = [
  'You check the findings of a code review by writing tests. For each numbered finding, write ONE small test that FAILS on this code because of exactly that defect — an assertion about behaviour, never a missing import or a syntax error — and would pass once the defect is fixed.',
  SCRATCH, RUNNER,
  'A finding that is false on this code — what it calls missing is in the files listed, what it calls wrong is not — or no defect of behaviour — a missing test, duplicated code, naming, a design preference, a guess with no input that goes wrong — gets {"n":2,"not":"why, in a few words"} instead. A real defect you cannot test gets no entry.',
  FORMAT,
].join('\n');

/** **What the request asked is never an opinion** (decision 21, 2026-11-16): a first verdict's must-fix is proven before
 *  it files a fix, and a line the request asks for — a test included, as a fix's test that failed before it — blocks
 *  whether or not behaviour can show it; Briefy's usual lines and the worker's own do not. */
const REQUESTED = 'The task’s request follows. A finding that the change leaves one of its lines unmet — not a line marked as the worker’s own or as one of Briefy’s usual lines — or that names a security hole or data loss, is a defect, never an opinion: write a test where behaviour shows it, else give it no entry. A test the request asks for is one of its lines.';

/** **A defect a test shows holds work back only where the request asked for what it breaks** (the owner's go,
 *  2026-12-03). In the final race one task's three reviews chased how commit labels are named — each shown by a failing
 *  test — on a request about branch names: two fix rounds, 980k tokens on a 475k build, and the fault its hidden test
 *  checked was never found. So beside its test the prover quotes the owner's line the defect breaks, having been shown
 *  every word of the owner's the reviewer judged by (`recheck.ts requestOf`). **Only evidence that nobody asked sets a
 *  shown defect down** (`unasked`): the prover's own word that it breaks no line (`"breaks":""`), or a quote of a line
 *  that is the worker's own or one of Briefy's usual ones and none of the owner's. Any other word — the owner's line,
 *  a security hole, data loss, a paraphrase code cannot place — leaves it blocking, as every shown defect did before:
 *  a check of the wording that failed a true quote would lose the defect a test had just proven. An entry in the older
 *  shape, with no such word, says nothing either way and stands as it did. */
const BREAKS = 'Each test entry also carries "breaks": the one line or sentence of the task’s request above that the defect breaks, copied word for word — or "security hole" or "data loss" where it is one. A defect of behaviour that breaks no line of the request and is neither still gets its test, with "breaks":"". Example: {"n":1,"file":"…","content":"…","run":"…","breaks":"an empty cart shows no total"}';
/** Letters and digits alone: a quote is the same one whatever marks, breaks and spaces it was handed over in. */
const letters = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** The harms that hold work back whoever asked: named in a quote of the worker's own line too (the second read,
 *  2026-12-03 — "data loss", found in a worker's "…causes no data loss", set a truncating migration down to a note). */
const HARMS: readonly string[] = ['securityhole', 'dataloss'];
/** A quote under this many words names no line: it sits in a worker's line by chance as easily as by meaning. */
const QUOTE_WORDS = 3;
/** Whether what a prover said its failing test breaks shows that nobody asked for it (`BREAKS`). */
const unaskedBy = (request: string, breaks: string): boolean => {
  const said = letters(breaks), { owners, others } = linesByOwner(request);
  if (said === '') return true;
  if (HARMS.some((harm) => said.includes(harm)) || breaks.trim().split(/\s+/u).length < QUOTE_WORDS) return false;
  return !letters(owners.join('\n')).includes(said) && others.some((line) => letters(line).includes(said));
};

const LIST_CHARS = 8000;
/** Every path at a commit: what a claim that something is missing is checked against. */
export const filesAt = async (cwd: string, ref: string): Promise<string> => {
  const read = await git(cwd, ['ls-tree', '-r', '--name-only', ref]);
  return read.ok ? read.value.split('\n').filter((p) => p !== '').join(', ').slice(0, LIST_CHARS) : '';
};

const shown = async (cwd: string, head: string, path: string): Promise<string> => {
  const read = await git(cwd, ['show', `${head}:${path}`]);
  return read.ok ? `--- ${path}\n${read.value.slice(0, FILE_CHARS)}` : '';
};

type Written = { readonly by: string; readonly tests: readonly Test[]; readonly not: ReadonlyMap<number, string>; readonly breaks?: ReadonlyMap<number, string>; readonly positive?: true };
/** The numbered findings, as a prover is shown them and its answer names them: what one saved ask is matched on. */
const listed = (claims: readonly Claim[]): readonly string[] => ['Findings:', ...claims.map((c, i) => `${String(i + 1)}. ${c.path}:${String(c.line)} — ${c.claim}`)];
const CHECKS = 'Checks: ';
/** **The same findings on the same commit are the ask already filed**, in the words and with the input it was filed with:
 *  an update words the rest of it anew, and the saved one then ran for nobody beside a second. Other findings are another
 *  ask, as its answer says only their numbers. */
const savedAsk = (job: ReviewerJob, o: { readonly head: string; readonly claims: readonly Claim[] }): ReviewerJob => {
  const replay = job.replay ?? job.filed?.find((r) => r.inputState?.head === o.head && (r.originalRequest ?? '').includes(`\n\n${listed(o.claims).join('\n\n')}\n\n${CHECKS}`));
  return replay === undefined ? job : { ...job, replay };
};
const askOf = (o: { readonly claims: readonly Claim[]; readonly request?: string }): readonly string[] =>
  [ASK, ...(o.request === undefined ? [] : [REQUESTED, REQUESTED_GUARD_RULE, o.request, BREAKS]), ...listed(o.claims)];

/** Runner facts accompany the verdict so its check writer sees the same facts the old separate job saw. */
export const reviewCheckContext = async (cwd: string, head: string): Promise<string> => {
  const checks = await declaredChecks(cwd, head);
  return [`${CHECKS}${checks.checks.map((c) => `${c.name}: ${c.run}`).join(' · ') || 'none declared'}`, await shown(cwd, head, 'package.json')].join('\n\n');
};

/** One call: the must-fix, the files they name, and what the repo runs its tests with. */
const written = async (rung: Rung | null, cwd: string, o: { readonly head: string; readonly claims: readonly Claim[]; readonly request?: string }, job?: ReviewerJob): Promise<Written> => {
  const files = await Promise.all([...new Set(o.claims.map((c) => c.path))].map((p) => shown(cwd, o.head, p)));
  const request = job === undefined ? undefined : { ...savedAsk(job, o), proof: true as const, inputState: { ...job.inputState, head: o.head } };
  const said = await reviewerAsk(request, rung,
    [...askOf(o), await reviewCheckContext(cwd, o.head), `Files in the repo: ${await filesAt(cwd, o.head)}`, ...files].join('\n\n'),
    TOKENS,
  );
  const workers = request !== undefined && (request.replay !== undefined || ownCallsInWorkers(request.config(), request.folder));
  const schema = workers ? strictAnswer : answer;
  const read = reviewerOutput(said, schema, { strict: workers, invalid: 'proof writer answered something other than tests', failedPrefix: 'proof writer: ' });
  const all = read?.tests ?? [];
  return {
    by: said.ok ? said.value.by : '',
    tests: all.flatMap((t) => {
      const one = test.safeParse(t);
      return one.success ? [one.data] : [];
    }),
    not: new Map(all.flatMap((t) => {
      const one = opinion.safeParse(t);
      return one.success ? [[one.data.n, one.data.not] as const] : [];
    })),
    breaks: new Map(all.flatMap((t) => {
      const one = broke.safeParse(t);
      return one.success ? [[one.data.n, one.data.breaks] as const] : [];
    })),
  };
};

/** Daemon writes never follow a checkout's links, including dangling links and linked parents. */
const inside = async (dir: string, file: string): Promise<string | null> => {
  const rel = normalize(file);
  if (isAbsolute(rel) || rel.startsWith('..') || rel === '.') return null;
  let at = dir;
  for (const part of rel.split(sep)) {
    at = join(at, part);
    const got = await tryCatch(() => lstat(at));
    if (got.ok ? got.value.isSymbolicLink() : !('code' in got.error) || got.error.code !== 'ENOENT') return null;
  }
  return at;
};

/** Each test written where it asked — never over a file the PR already has, which would prove nothing. */
const placed = async (dir: string, tests: readonly Test[]): Promise<readonly Test[]> => {
  const out: Test[] = [];
  for (const t of tests) {
    const at = await inside(dir, t.file);
    if (at === null || existsSync(at)) continue;
    await mkdir(dirname(at), { recursive: true });
    await writeFile(at, t.content, { flag: 'wx' });
    out.push(t);
  }
  return out;
};

/** Each suggestion put in for the line it names — from the bottom of each file up, so the lines above stay where they were. */
const applied = async (dir: string, claims: readonly Claim[]): Promise<void> => {
  for (const path of new Set(claims.map((c) => c.path))) {
    const at = await inside(dir, path);
    if (at === null || !existsSync(at)) continue;
    const lines = (await readFile(at, 'utf8')).split('\n');
    // A model's trailing line breaks go from the first of them: tried from each, a run of them cost its square (row 41).
    for (const c of claims.filter((x) => x.path === path).sort((a, b) => b.line - a.line)) lines.splice(c.line - 1, 1, ...c.suggestion.replace(/(?<!\n)\n+$/u, '').split('\n'));
    await writeFile(at, lines.join('\n'));
  }
};

const verdictOf = (first: Check, retried: Check | undefined): Verdict => {
  if (first.ungated === true || first.unrun === true || first.notChecked === true) return 'unloaded';
  if (first.ok) return 'passed';
  if (UNLOADED.test(first.evidence)) return 'unloaded';
  return retried === undefined ? 'shown' : retried.ok ? 'proven' : 'unfixed';
};

/** `cases`: the files whose cases the run printed, read before its evidence was cut. */
type Ran = { readonly t: Test; readonly check: Check; readonly cases: readonly string[] };
/** A run whose file's marker line was never seen, as it ended: what it counted, else how it exited. */
const unmarked = (file: string, check: Check): string => {
  const line = `no \`briefy-test-ran ${file}\` line was printed`;
  const n = loadedRunOf(check.evidence);
  if (n !== null) return `the run of ${file} counted ${String(n.passed)} passed and ${String(n.failed)} failed, but ${line}`;
  if (check.ok && ranNoTest(check)) return `${file} ran zero test cases — ${line}`;
  return `${file} ${check.ok ? 'exited 0' : 'failed'} and no test case was counted — ${line}`;
};
const unavailable = (check: Check): boolean => check.ungated === true || check.unrun === true || check.notChecked === true || check.reused === true || check.timedOut === true;
/** Exit zero does not establish that a case ran; its marker line, printed inside the case, does in any runner (go test
 *  counts nothing Briefy reads: go-http, 2026-12-05). Null where seen; else why not: not run, cut, no marker, zero cases. */
const unobserved = (dir: string, { t, check, cases }: Ran): string | null => {
  const marked = cases.some((file) => sameKey(resolve(dir, file), resolve(dir, t.file))), counted = testRunOf(check.evidence);
  if (marked && !unavailable(check) && (counted === null || counted.passed + counted.failed > 0)) return null;
  if (check.execution === undefined) return `${t.file} did not run`;
  if (check.timedOut === true) return `${t.file} did not finish: it was stopped at its time limit`;
  return marked ? `no completed, counted run of ${t.file}` : unmarked(t.file, check);
};
/** Its last words, after the limit that stopped it. Without its colours: a runner paints its failure, and GitHub showed the paint as `^[[31m`. */
const lastWords = (check: Check): string => {
  const text = withoutAnsi(check.evidence), stop = check.timedOut === true ? stopReason(text) : '', said = text.slice(stop.length);
  return said.length <= TAIL ? text : `${stop === '' ? '' : `${stop}\n…\n`}${said.slice(-TAIL)}`;
};

/** A claim no test ran for: an opinion where the prover said why, else unproven. */
const unrun = (claim: Claim, not: string | undefined): Proof => (not === undefined ? { claim, verdict: 'none', test: null, evidence: '' } : { claim, verdict: 'opinion', test: null, evidence: not });
type Run = (c: { readonly name: string; readonly run: string }) => Promise<Check>;
/** The files whose cases each run printed, by its name. */
type Cases = ReadonlyMap<string, readonly string[]>;

/** Every test run once on the head; each that failed and has a suggestion, run again with every suggestion in. */
const ranAll = async (dir: string, { run, cases }: { readonly run: Run; readonly cases: Cases }, o: { readonly claims: readonly Claim[]; readonly tests: readonly Test[]; readonly not: ReadonlyMap<number, string>; readonly positive?: true }): Promise<readonly Proof[]> => {
  const tests = await placed(dir, o.tests);
  const first = new Map(await Promise.all(tests.map(async (t): Promise<[number, Ran]> => {
    const check = await run({ name: String(t.n), run: t.run });
    return [t.n, { t, check, cases: cases.get(String(t.n)) ?? [] }];
  })));
  const failed = (c: Claim): Ran | undefined => {
    const got = first.get(o.claims.indexOf(c) + 1);
    return got !== undefined && !got.check.ok && !UNLOADED.test(got.check.evidence) ? got : undefined;
  };
  const fixable = o.claims.filter((c) => c.suggestion.trim() !== '' && failed(c) !== undefined);
  await applied(dir, fixable);
  const again = new Map(await Promise.all(fixable.map(async (c): Promise<[Claim, Check]> => [c, await run({ name: 'again', run: failed(c)?.t.run ?? 'false' })])));
  return o.claims.map((claim, i) => {
    const got = first.get(i + 1);
    if (got === undefined) return unrun(claim, o.not.get(i + 1));
    const missing = o.positive === true ? unobserved(dir, got) : null;
    if (missing !== null) return { claim, verdict: 'unloaded', test: got.t, evidence: `independent check execution unknown: ${missing}\n${lastWords(got.check)}` };
    return { claim, verdict: verdictOf(got.check, again.get(claim)), test: got.t, evidence: lastWords(got.check) };
  });
};

/** The must-fix of one review, each written as a test and run on the PR's head — and again with its suggestion in. */
const runWritten = async (cwd: string, head: string, claims: readonly Claim[], wrote: Written): Promise<readonly Proof[]> => {
  const none = (evidence: string): readonly Proof[] => claims.map((claim) => ({ claim, verdict: 'none', test: null, evidence }));
  if (wrote.tests.length === 0) return claims.map((c, i) => unrun(c, wrote.not.get(i + 1)));
  const out = await checkoutAt(git, cwd, head);
  if (!out.ok) return none(out.error);
  try {
    const cases = new Map<string, readonly string[]>();
    const run = runnerIn(out.value.dir, { timed: (name, ran) => { cases.set(name, printedCases(`${ran.stdout}\n${ran.stderr}`)); } });
    return run.ok ? await ranAll(out.value.dir, { run: run.value, cases }, { claims, ...wrote }) : none(run.error);
  } finally {
    await out.value.drop();
  }
};

type ProofRequest = { readonly cwd: string; readonly rung: Rung | null; readonly job?: ReviewerJob | undefined };
/** `request`: the owner's words, for a review of Briefy's task (`recheck.ts requestOf`); a PR's review has none. */
export const proveClaims = async (d: ProofRequest, o: { readonly head: string; readonly claims: readonly Claim[]; readonly request?: string }): Promise<readonly Proof[]> => {
  const claims = o.claims.slice(0, MOST), wrote = await written(d.rung, d.cwd, { ...o, claims }, d.job);
  const proofs = await runWritten(d.cwd, o.head, claims, wrote);
  const { request } = o;
  if (request === undefined) return proofs;
  return proofs.map((p, i): Proof => {
    const breaks = wrote.breaks?.get(i + 1);
    return failing(p.verdict) && breaks !== undefined && unaskedBy(request, breaks) ? { ...p, verdict: 'unasked' } : p;
  });
};
/** **A run names its file by path, by its own name or as a module** (the 17-job matrix, 2026-11-30: two reviews of a
 *  plain Python folder ran `python3 -m unittest proof_invoice_pdf_test` and `unittest discover -s proof -p
 *  "test_chart_july.py"`; neither named the path, so both were read as no check and the merge asked "not reviewed").
 *  What proves the file ran is its own marker line in a counted run (`unobserved`), never the command's words. */
/** Execute the verdict's own check once. This path never asks a model or opens a writer session. */
export const proveClean = async (d: { readonly cwd: string; readonly by: string; readonly check: ReviewCheck | null }, o: { readonly head: string; readonly path: string; readonly requirement: string }): Promise<{ readonly by: string; readonly proof: Proof | null }> => {
  // Whether the check's file ran is read off its own printed line (`runWritten`), never off how the command names it:
  // a Go check runs by package and test name, and was read as no check at all (bank, 2026-12-05).
  if (d.check === null) return { by: d.by, proof: null };
  const claims: readonly Claim[] = [{ path: o.path, line: 1, claim: o.requirement, suggestion: '' }];
  const proofs = await runWritten(d.cwd, o.head, claims, { by: d.by, tests: [{ ...d.check, n: 1 }], not: new Map(), positive: true });
  return { by: d.by, proof: proofs[0] ?? null };
};

const SAYS: Record<Verdict, string> = {
  proven: '**proven** — fails on this code, and passes with the suggested line',
  shown: '**shown** — fails on this code',
  unfixed: '**shown, suggestion wrong** — fails on this code, and still fails with the suggested line',
  passed: '**not shown** — its test passed: read it as a question, not a must-fix',
  opinion: '**not a defect of behaviour** — nothing a test could fail on',
  unasked: '**shown, not asked** — fails on this code, on nothing the request asked',
  unloaded: '**not shown** — its test did not run, so it counts neither way',
  none: '**not shown** — no test could be written for it',
};

export const failing = (v: Verdict): boolean => v === 'proven' || v === 'shown' || v === 'unfixed';

/** The PR's comment: each must-fix and what its test did, then the tests themselves — each test's trailing line breaks
 *  taken from the first of them, as `applied` takes a suggestion's (row 41). */
export const proofBody = (head: string, proofs: readonly Proof[]): string =>
  [
    `${PROOF_HEADING} · ${String(proofs.filter((p) => failing(p.verdict)).length)} of ${String(proofs.length)} must-fix shown failing on \`${head.slice(0, SHORT)}\``,
    "Each must-fix of the review was written as a test and run on this PR's code, jailed.",
    proofs.map((p) => `- \`${p.claim.path}:${String(p.claim.line)}\` ${SAYS[p.verdict]}`).join('\n'),
    ...proofs.flatMap((p) => (p.test === null ? [] : [[`<details><summary><code>${p.test.file}</code> · ${p.verdict}</summary>`, '', `Run: \`${p.test.run}\``, '', '```', p.test.content.replace(/(?<!\n)\n+$/u, ''), '```', ...(failing(p.verdict) ? ['', 'It failed with:', '```', p.evidence.trim(), '```'] : []), '</details>'].join('\n')])),
  ].join('\n\n');

/** The line the review answers with: how many of its must-fix a test showed. */
export const proofLine = (proofs: readonly Proof[]): string => (proofs.length === 0 ? '' : ` · ${String(proofs.filter((p) => failing(p.verdict)).length)} of ${String(proofs.length)} must-fix shown failing by a test`);

/** Why a must-fix stops blocking: evidence against it. A test that did not run, or none written, says nothing either way. */
const SET_DOWN: Partial<Record<Verdict, string>> = { passed: 'a test written for it passes on this code', opinion: 'it names no defect of behaviour', unasked: 'a test shows it, but it breaks no line of the request' };

type Found = { readonly path: string; readonly line: number; readonly severity: string; readonly claim: string; readonly suggestion?: string };

/** **Only a defect shown holds work back.** A review's findings with each must-fix proven first (`proveClaims`): one no
 *  test could show failing is set down to a nit that says why; one a test shows, or none could judge, stands. */
export const shownOnly = async <F extends Found>(d: { readonly cwd: string; readonly rung: Rung | null; readonly job?: ReviewerJob | undefined }, o: { readonly head: string; readonly found: readonly F[]; readonly request?: string }): Promise<readonly F[]> => {
  const blocking = blockingIn(o.found);
  if (blocking.length === 0) return o.found;
  const proofs = await proveClaims(d, { head: o.head, claims: blocking.map((f) => ({ path: f.path, line: f.line, claim: f.claim, suggestion: f.suggestion ?? '' })), ...(o.request === undefined ? {} : { request: o.request }) });
  return o.found.map((f) => {
    const p = proofs[blocking.indexOf(f)];
    const why = p === undefined ? undefined : SET_DOWN[p.verdict];
    return p === undefined || why === undefined ? f : setDown(f, `${why}${p.verdict === 'opinion' ? ` (${p.evidence})` : ''}`);
  });
};
