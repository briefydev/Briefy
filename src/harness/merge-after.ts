// **After the merge lands** (T72, T73): the two things that used to be nobody's job.
//
// **The gate on the merged tree.** Every check a task's work had to pass, it passed *on its own branch*. Nothing ran them
// on the result — and a merge is where two green branches become one tree that neither of them was. Under full-auto
// nobody is there to type `npm test` after a merge they never saw happen.
//
// So the repo's own declared checks run on the commit the merge makes, **before the branch moves to it**
// (`merge-into.ts gated`): a red one leaves the branch where it was, and comes back as the check's name and tail.
//
// **Whose checks, and where they run.** The merged tree is the worker's code as much as the developer's — its
// tests, its scripts, its `package.json`, its `.briefy.json` — and on full-auto nobody read it before this runs. So
// the checks are the ones the developer's branch declared *before* the merge (its tip), never the ones the branch
// brought — the promise `checks.ts` makes of every gate. And they run the way the task's own gate ran them: jailed, in a checkout of their own — a
// throwaway one of the merge (`throwaway.ts`) — never as the developer in theirs, where a check could write their
// hooks, their untracked files, anything they can. Localhost and no further (`local`, task row 102): a test may serve
// on localhost (with no network a `listen` on 127.0.0.1 is refused, measured, and a good merge would be held back), and
// nothing leaves the machine — not even a name looked up, which `loopback` let out. A check is capped by `KILL.verifyTimeoutMs` like every other, so a repo whose tests hang costs one
// timeout and not the checkout's lock for ever.
//
import { plural } from '../core/words.js'; import { isLockFile, lockSaid } from '../core/changes.js';
import { homedir } from 'node:os';
import { checkLimitMs, covered, type DeclaredCheck } from './checks.js';
import { ok, type Result } from '../core/result.js';
import { detectedJail, detectJailBackend, type Jail } from '../workers/jail.js';
import { gitWritableOf } from '../workers/checkout-common.js';
import { checkoutAt } from './throwaway.js';
import { clean, command, touchedIn, type Check } from './verify.js';
import { ownChangedAt, pinnedCheck } from '../workers/check-files.js';
import { keeping } from './kept.js';
import { probeIn } from './kept-probe.js';
import { gateRecorder, receiptsFor, type GateProof } from './receipts.js';
import { failureLines } from './check-words.js';
import { flakyOf, isFlaky } from './steady.js';
import { inSeries } from '../core/series.js';
import { mergeChecks, type CheckRun } from './check-lane.js';
import { mergeScope, type MergeScope } from './merge-scope.js';
import { refusedSaid } from '../workers/check-door.js';
import { existsIn, planned, QUEUE_DECIDES, timedOutOnly } from './verify-scope.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

const WORDS_LINES = 2;

/** **A red check's own words** on one line (task row 102): the lines that say what failed (`verify.ts failureLines`),
 *  else its last ones — never a stack trace's tail, all a verdict had kept of a node:test assertion. */
export const lastWords = (evidence: string): string => {
  const red = failureLines(evidence);
  return (red.length > 0 ? red : evidence.trim().split('\n').filter((line) => line.trim() !== '').slice(-WORDS_LINES)).join(' · ').replace(/\s+/gu, ' ').split(' ').map(fromSlot).join(' ');
};
/** **A path in the task's checkout is said from the checkout**: `src/store.js`, as the repo names it. */
const fromSlot = (word: string): string => {
  const at = word.indexOf('/slot-');
  const end = at < 0 ? -1 : word.indexOf('/', at + 1);
  if (end < 0) return word;
  const lead = word.slice(0, word.indexOf('/')).replace(/file:$/u, '');
  return `${lead}${word.slice(end + 1)}`;
};

/** `test ✓ · lint ✗ (exited 1, saying nothing)` — the same shape a task's row already wears for its checks (M11.4), so
 *  the merge's verdict reads like every other verdict in the product. **A red check carries its own last words**
 *  (task row 102): a goal's verdict said `test ✗` and nothing else, and the chat guessed a cause that was not it. */
export const checksLine = (checks: readonly Check[]): string => [...checks.map(checkWords), ...new Set(checks.flatMap((c) => c.packages ?? []))].join(' · ');
/** A verdict's line: refused by timeouts alone is unknown, never red, each such check marked ⧖ with the test files it reached. */
export const verdictSaid = (v: { readonly passed: boolean; readonly checks: readonly Check[] }): { readonly passed: boolean; readonly words: string } => {
  if (v.passed || !timedOutOnly(v.checks)) return { passed: v.passed, words: checksLine(v.passed ? v.checks : v.checks.filter((c) => !c.ok)) };
  const reached = (c: Check): string => c.evidence.split('\n').findLast((line) => line.startsWith('· reached test files: '))?.replace('· ', '; ') ?? '';
  // A cut run that had named a failing file keeps the name: "failed nothing" was said over `2 failed` (2026-10-26).
  const named = (c: Check): string => ((c.failing ?? []).length === 0 ? '' : `; before it was stopped it named failing: ${(c.failing ?? []).join(', ')}`);
  return { passed: true, words: v.checks.filter((c) => !c.ok).map((c) => `${c.name} ⧖ (${beside(c)}${QUEUE_DECIDES}${reached(c)}${named(c)})`).join(' · ') };
};

/** What a red check's run was refused, before its words. */
const beside = (c: Check): string => { const said = refusedSaid(c); return said === '' ? '' : `${said}; `; };
/** One check on the line. A flaky one says so, with what its red run said (task row 105). */
const checkWords = (c: Check): string => {
  if (c.notChecked === true) return `${c.name} not checked (${lastWords(c.evidence)})`;
  if (!c.ok) {
    const reached = c.timedOut === true ? c.evidence.split('\n').findLast((line) => line.startsWith('· reached test files: ')) : undefined;
    const failing = (c.failing ?? []).length === 0 ? '' : `failing test files: ${(c.failing ?? []).join(', ')}; `;
    return `${c.name} ✗ (${beside(c)}${reached === undefined ? lastWords(c.evidence) : `timed out; ${failing}${reached.replace('· ', '')}`})`;
  }
  return isFlaky(c) ? `${c.name} ✓ (flaky: red, then green on a re-run · ${lastWords(c.evidence)})` : `${c.name} ✓`;
};

/** Handed each run of a check, with all it printed: the main watch's, which reads the killed ones. */
type Timed = (name: string, run: CheckRun) => void;

/** Run the repo's declared checks on the merge, jailed in a checkout of its own. A merge that cannot be checked out
 *  or jailed is not vouched for: that is a red check, and the merge is held back rather than landing unchecked. */
export const ranIn = (git: Git, repo: string, o: { readonly sha: string; readonly from: string; readonly checks: readonly DeclaredCheck[]; readonly timed?: Timed }): Promise<readonly Check[]> => mergeChecks(async () => {
  const { ran: first, scope } = await ranOnce(git, repo, o, { receipted: true });
  const red = new Set(first.filter((c) => !c.ok).map((c) => c.name));
  if (red.size === 0) return first;
  // **Red twice, or it is not red**: an install can break under load on a tree that is green, and what is red here holds
  // a merge back, so a failure is run once more, in a checkout of its own, before it counts. A flaky green
  // vouches for no tree, so this run keeps no receipt (`receipts.ts`); a red never had one to find.
  const { ran: again } = await ranOnce(git, repo, { ...o, checks: o.checks.filter((c) => red.has(c.name)) }, { scope });
  return first.map((c) => (c.ok ? c : secondOf(c, again.find((a) => a.name === c.name))));
});

/** A red check's second run: red again, that red; green, flaky; none, the first red. */
const secondOf = (red: Check, next: Check | undefined): Check => {
  if (next === undefined) return red;
  return next.ok ? flakyOf(red, next) : next;
};

/** A pass on packages that may not be the lockfile's vouches for no other run. */
const vouching = (how: { readonly receipted?: true }, said: string): { readonly receipted?: true } => (how.receipted === true && said === '' ? { receipted: true } : {});
/** The receipt of a run: none where a check's second checkout had packages that may not be the lockfile's. */
const receiptOf = async <T>(ran: readonly Check[], how: { readonly receipted?: true }, keep: (ran: readonly Check[]) => Promise<T>): Promise<T | null> => (how.receipted === true && ran.every((c) => c.packages === undefined) ? keep(ran) : null);
const onPackages = (said: string): Pick<Check, 'packages'> => (said === '' ? {} : { packages: said });

const ranOnce = async (git: Git, repo: string, o: { readonly sha: string; readonly from: string; readonly checks: readonly DeclaredCheck[]; readonly timed?: Timed }, how: { readonly receipted?: true; readonly scope?: MergeScope | null }): Promise<{ readonly ran: readonly Check[]; readonly scope: MergeScope | null }> => {
  const out = await checkoutAt(git, repo, o.sha, { base: o.from, bare: true });
  if (!out.ok) return { ran: [{ name: 'checkout', ok: false, evidence: out.error }], scope: null };
  try {
    const { dir, said, bare } = out.value;
    if (bare) return { ran: o.checks.map((c) => ({ name: c.name, ok: false, unrun: true, notChecked: true, evidence: said })), scope: null };
    const boundary = detectJailBackend();
    if (!boundary.ok) return { ran: [{ name: 'jail', ok: false, evidence: boundary.error }], scope: null };
    const where = { cwd: dir, boundary: { backend: boundary.value, net: 'local' as const }, tidy: () => clean(dir, undefined), checks: o.checks };
    const scope = how.scope === undefined ? await mergeScope(git, { ...where, sha: o.sha }) : how.scope;
    const keep = await gateRecorder({ ...where, kind: scope === null ? 'full' : 'merge', ...(scope === null ? {} : { baseline: scope }) });
    const kept = vouching(how, said);
    const run = runnerIn(dir, { ...kept, scope, ...(o.timed === undefined ? {} : { timed: o.timed }) });
    // One after another, each in the time its repo gives it (`core/series.ts`): side by side, main read red on a loaded machine.
    const ran = run.ok ? await inSeries(o.checks, async (c) => { const paths = await ownChangedAt(c, { cwd: repo, from: o.from, to: () => Promise.resolve(o.sha) }, () => touchedIn(repo, `${o.from}..${o.sha}`)); return paths?.length === 0 ? run.value(c) : pinnedWhole(git, c, { cwd: repo, ref: o.sha, from: o.from, paths, asLeft: () => run.value(c) }); }) : [{ name: 'jail', ok: false, evidence: run.error }];
    const proof = await receiptOf(ran, kept, keep);
    return { ran: ran.map((c) => ({ ...c, ...(proof?.proof === undefined ? {} : { proof: proof.proof }), ...onPackages(said) })), scope };
  } finally {
    await out.value.drop();
  }
};

/** **The gate's verdict, kept with the exact commit it ran on** (S2): the merge's full sha and its tree, the ref the checks
 *  were read at, each check's verdict, and when. Made here, by the daemon's own merge, and kept on the row in Briefy's own
 *  store, which every jail is denied — so a later push can prove it pushes what the gate passed (`pushLanded`, S4). */
export type Gated = { readonly sha: string; readonly tree: string; readonly contractAt: string; readonly checks: readonly { readonly name: string; readonly verdict: string }[]; readonly at: number; readonly proof?: GateProof & { readonly contractAt: string } };

const FULL_SHA = /^[0-9a-f]{40}$/u;

/** The record of a gate that vouched for `sha`: none where nothing ran (no checks declared), where any check is red — a
 *  checkout or a jail that failed is one (`ranOnce`) — or where the commit or its tree cannot be read whole. */
export const gatedRecord = async (git: Git, repo: string, o: { readonly sha: string; readonly contractAt: string; readonly ran: readonly Check[] }): Promise<Gated | undefined> => {
  if (o.ran.length === 0 || o.ran.some((c) => !c.ok) || !FULL_SHA.test(o.sha)) return undefined;
  const tree = await git(repo, ['rev-parse', '--verify', '--quiet', `${o.sha}^{tree}`]);
  if (!tree.ok || !FULL_SHA.test(tree.value.trim())) return undefined;
  const proof = o.ran.find((c) => c.proof?.tree === tree.value.trim())?.proof;
  return { sha: o.sha, tree: tree.value.trim(), contractAt: o.contractAt, checks: o.ran.map((c) => ({ name: c.name, verdict: 'pass' })), at: Date.now(), ...(proof === undefined ? {} : { proof: { ...proof, contractAt: o.contractAt } }) };
};

/** A throwaway checkout's jail for a check: the checkout alone writable, localhost and none of Briefy's doors (`jail.ts forChecks`). */
export const checkJail = (dir: string): Result<Jail, string> => detectedJail({ worktree: dir, ...gitWritableOf(dir), net: 'local', doors: [], home: homedir(), denied: [], vendor: [] });
/** A check run in a throwaway checkout the way a task's gate runs it (`checkJail`). `whole`: each check's evidence is
 *  all it printed (`verify.ts command`). `receipted`: a check that passed this same request on this exact tree before is
 *  not run again (`receipts.ts`) — the merge's gate, where a red is run twice. */
export const runnerIn = (dir: string, o: { readonly whole?: true; readonly receipted?: true; readonly scope?: MergeScope | null; readonly timed?: Timed } = {}): Result<(c: DeclaredCheck) => Promise<Check>, string> => {
  const held = checkJail(dir);
  if (!held.ok) return held;
  const one = (c: DeclaredCheck, line = c.run, whole = o.whole === true): Promise<Check> => command(dir, c.name, held.value.wrap('/bin/sh', ['-c', line]), { ms: checkLimitMs(c), timed: (_stdout, run) => o.timed?.(c.name, run), ...(whole ? { whole: true } : {}) });
  const receipt = receiptsFor({ cwd: dir, boundary: held.value, tidy: () => clean(dir, undefined) });
  return ok(async (c) => {
    const scope = o.scope ?? null;
    if (scope !== null && !covered(c, scope.files)) return { name: c.name, ok: true, reused: true, evidence: `covered by green baseline ${scope.sha}` };
    const files = scope?.files.filter((file) => covered(c, [file])) ?? null;
    // A check that keeps files keeps them here too: on the merged tree a file it did not make is red, as on a task's.
    const run = async (): Promise<Check> => keeping(dir, c, await scopedIn(c, { dir, files, one }), { probe: probeIn(held.value) });
    return o.receipted !== true ? run() : receipt({ purpose: 'run', declared: c, lines: [c.run], ms: checkLimitMs(c), changed: files, base: scope?.sha ?? '' }, run);
  });
};

/** A check run as the work left it, then whole with its own files as `from` has them, in a throwaway of `ref` (`pinnedCheck`). */
export const pinnedWhole = async (git: Git, c: DeclaredCheck, o: Omit<Parameters<typeof pinnedCheck>[0], 'name' | 'cut'>): Promise<Check> => {
  const notes = new Set<string>();
  const cut = async (sha: string): ReturnType<typeof checkoutAt> => { const out = await checkoutAt(git, o.cwd, sha); if (out.ok) notes.add(out.value.said); return out; };
  const row: Check = await pinnedCheck({ ...o, name: c.name, cut }, async (dir) => { const run = runnerIn(dir, { whole: true }); return run.ok ? run.value(c) : { name: c.name, ok: false, evidence: run.error }; });
  return { ...row, ...onPackages([...notes].filter((said) => said !== '').join('; ')) };
};

/** A merge runs no `wider` pass: a source with no test beside it runs the check whole. A reused request selects nothing. */
const scopedIn = async (c: DeclaredCheck, o: { readonly dir: string; readonly files: readonly string[] | null; readonly one: (c: DeclaredCheck, line: string, whole?: boolean) => Promise<Check> }): Promise<Check> => {
  const form = await planned({ ...c, wider: undefined }, { cwd: o.dir, scope: o.files?.filter(existsIn(o.dir)) ?? null, ...(o.files === null ? { full: true } : { touched: o.files }), select: (line) => o.one(c, line, true) });
  if (form === null) return { name: c.name, ok: true, ungated: true, evidence: 'not applicable — no tests or files selected by this check' };
  if (form.error !== undefined) return { name: c.name, ok: false, evidence: form.error };
  const ran = await o.one(c, form.run);
  return form.files.length === 0 ? ran : { ...ran, scoped: true };
};

/** How many landed paths the merge line names before it folds the rest into a count. */
const MERGE_FILES = 6;

/** The merge line's tail: the paths that landed, folded into a count past `MERGE_FILES`. The merge is the moment
 *  the empty folder fills, and saying which paths changed closes the loop the ⇡ row opened (R27). */
export const landedLine = (all: readonly string[]): string => {
  // Its lock files are counted as every other surface counts the change: out, said once (`changes.ts lockSaid`).
  const names = all.filter((name) => !isLockFile(name)), lock = all.filter(isLockFile), locks = lockSaid(lock.map((file) => ({ file })));
  if (names.length === 0) return lock.length === 0 ? '' : ` — only ${plural(lock.length, 'lock file')} landed: ${lock.join(', ')}`;
  return ` — ${plural(names.length, 'file')} landed: ${names.slice(0, MERGE_FILES).join(', ')}${names.length > MERGE_FILES ? ` … +${String(names.length - MERGE_FILES)} more` : ''}${locks === '' ? '' : `, ${locks}`}`;
};

/** A part of a merge's answer that is only there sometimes — the gate's line, the push's — hung off the end
 *  without leaving a dangling separator when it is empty. */
export const said = (part: string): string => (part === '' ? '' : ` · ${part}`);

