// **After the merge lands** (T72, T73): the two things that used to be nobody's job.
//
// **The gate on the merged tree.** Every check a task's work had to pass, it passed *on its own branch*. Nothing ran them
// on the result — and a merge is where two green branches become one tree that neither of them was. `plan.md` 1.19/1.20
// has carried this since the first merge: "nothing runs the repo's checks on the merged result". Under full-auto
// it is the whole difference between *"you can walk away"* and *"you can walk away and find out later"*, because
// the owner is not there to type `npm test` after a merge they never saw happen.
//
// So the repo's own declared checks run on the commit the merge makes, **before the branch moves to it**
// (`merge-into.ts gated`, S121): a red one leaves the branch where it was. It used to land first and `git revert` after,
// and `/merge 279` left merge 1cf3348e and revert bff27488 in main's history for a check that was red all along. What
// comes back is the check's own name and its tail, which is what a person needs to know what broke.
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
// **The push.** A merge that lands only on the owner's disk is work that dies with the disk, and full-auto was
// asked for so the owner could leave. But pushing is outward, and outward is the one thing the dial never buys
// (`modes.ts`: full-auto means a worker may act on your code, never that it may publish it). So it happens only
// where a standing rule of the owner's own says so — `push task branches to origin`, `pushing to origin is fine` —
// read off the same table every other rule is, and judged by the same `mayBriefy` a typed `/pr` is. No rule, no
// push, and nothing to undo. A `never push to main` rule still refuses it, because the judge is asked either way.
// And what goes is the one commit the gate passed (S4, `pushLanded`): never whatever the branch holds by then.
import { plural } from '../core/words.js'; import { isLockFile, lockSaid } from '../core/changes.js';
import { homedir, tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkLimitMs, covered, type DeclaredCheck } from './checks.js';
import { err, ok, type Result } from '../core/result.js';
import { pushLeaveOf } from '../memory/rules.js';
import { detectJailBackend, jailFor } from '../workers/jail.js';
import { gitWritableOf } from '../workers/worktree.js';
import { mayBriefy, type OwnDeps } from './judge.js';
import type { Store } from '../memory/store.js';
import { checkoutAt } from './throwaway.js';
import { clean, command, type Check } from './verify.js';
import { keeping } from './kept.js';
import { probeIn } from './kept-probe.js';
import { gateRecorder, receiptsFor, type GateProof } from './receipts.js';
import { failureLines } from './check-words.js';
import { flakyOf, isFlaky } from './steady.js';
import { inSeries } from '../core/series.js';
import { mergeChecks, type CheckRun } from './check-lane.js';
import { mergeScope, type MergeScope } from './merge-scope.js';
import { existsIn, planned, QUEUE_DECIDES, timedOutOnly } from './verify-scope.js';
import { isTestFile } from './test-files.js';

type Git = (cwd: string, args: readonly string[]) => Promise<Result<string, string>>;

/** A suite that names the host-only cases (`workers/jail-fixture.ts`): one selected for nothing costs one run. */
const HOST_CASE = /\bon(?:Host|Socket)\b/u;

/** Select from the task's committed change, never from unrelated suites or uncommitted checkout writes. */
const hostFiles = async (git: Git, repo: string, o: { readonly branch: string; readonly base: string }): Promise<Result<{ readonly sha: string; readonly files: readonly string[] }, string>> => {
  const tip = await git(repo, ['rev-parse', o.branch]);
  if (!tip.ok) return tip;
  const sha = tip.value.trim();
  const changed = await git(repo, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', `${o.base}..${sha}`]);
  if (!changed.ok) return changed;
  const files: string[] = [];
  for (const file of new Set(changed.value.split('\0').filter((f) => isTestFile(f) && /\.[cm]?[jt]sx?$/u.test(f)))) {
    const text = await git(repo, ['show', `${sha}:${file}`]);
    if (!text.ok) return text;
    if (HOST_CASE.test(text.value)) files.push(file);
  }
  return ok({ sha, files });
};

/** The queue's trusted host execution, narrowed to this task's changed host suites after review clearance.
 *  Ordinary checks stay jailed. Each selected file gets one run through the existing merge check lane, with
 *  the repository's Vitest invocation and a private home even while its configuration is loading. */
export const hostChecks = (git: Git, repo: string, o: { readonly branch: string; readonly base: string; readonly clear: () => Promise<string | null> }): Promise<Result<readonly Check[], string>> => mergeChecks(async () => {
  const selected = await hostFiles(git, repo, o);
  if (!selected.ok) return selected;
  const { sha, files } = selected.value;
  if (files.length === 0) return ok([]);
  const held = await o.clear();
  if (held !== null) return err(held);
  const out = await checkoutAt(git, repo, sha);
  if (!out.ok) return out;
  const home = await mkdtemp(join(tmpdir(), 'briefy-merge-home-'));
  try {
    const ran: Check[] = [];
    const config = join(home, 'vitest.config.mjs');
    for (const file of files) {
      const wait = await o.clear();
      if (wait !== null) return err(wait);
      // Positional Vitest filters match substrings, including unrelated suites. Keep the repo's setup but
      // replace its include with one literal glob; an empty includeSource also prevents extra in-source suites.
      const literal = file.replace(/([()[\]{}!*+?@|\\])/gu, '\\$1');
      await writeFile(config, `import config from ${JSON.stringify(join(out.value.dir, 'vitest.config.ts'))};\nexport default async (env) => { const base = await (typeof config === 'function' ? config(env) : config); return { ...base, test: { ...base.test, include: [${JSON.stringify(literal)}], includeSource: [] } }; };\n`);
      ran.push(await command(out.value.dir, `host ${file}`, { file: 'env', args: [`BRIEFY_HOME=${home}`, 'bun', '--bun', 'node_modules/vitest/vitest.mjs', 'run', '--configLoader', 'runner', '--config', config, file] }, { whole: true }));
    }
    return ok(ran);
  } finally {
    await rm(home, { recursive: true, force: true });
    await out.value.drop();
  }
});

const WORDS_LINES = 2;

/** **A red check's own words** on one line (task row 102): the lines that say what failed (`verify.ts failureLines`),
 *  else its last ones — never a stack trace's tail, all a verdict had kept of a node:test assertion. */
const lastWords = (evidence: string): string => {
  const red = failureLines(evidence);
  return (red.length > 0 ? red : evidence.trim().split('\n').filter((line) => line.trim() !== '').slice(-WORDS_LINES)).join(' · ').replace(/\s+/gu, ' ').split(' ').map(fromSlot).join(' ');
};
/** **A path in the task's checkout is said from the checkout** (walk 7, 2026-11-29: a red test's line was a wall of
 *  `/private/tmp/…/worktrees/…/slot-51013-1d85f27f-19/src/store.js`): `src/store.js`, as the repo names it. */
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
export const checksLine = (checks: readonly Check[]): string => checks.map(checkWords).join(' · ');
/** A verdict's line: refused by timeouts alone is unknown, never red — g165's goal was failed on such a /recheck under load
 *  (2026-10-28) — each such check marked ⧖, as the goal judge reads it, with the test files it reached. */
export const verdictSaid = (v: { readonly passed: boolean; readonly checks: readonly Check[] }): { readonly passed: boolean; readonly words: string } => {
  if (v.passed || !timedOutOnly(v.checks)) return { passed: v.passed, words: checksLine(v.passed ? v.checks : v.checks.filter((c) => !c.ok)) };
  const reached = (c: Check): string => c.evidence.split('\n').findLast((line) => line.startsWith('· reached test files: '))?.replace('· ', '; ') ?? '';
  // A cut run that had named a failing file keeps the name: "failed nothing" was said over `2 failed` (2026-10-26).
  const named = (c: Check): string => ((c.failing ?? []).length === 0 ? '' : `; before it was stopped it named failing: ${(c.failing ?? []).join(', ')}`);
  return { passed: true, words: v.checks.filter((c) => !c.ok).map((c) => `${c.name} ⧖ (${QUEUE_DECIDES}${reached(c)}${named(c)})`).join(' · ') };
};

/** One check on the line. A flaky one says so, with what its red run said (task row 105). */
const checkWords = (c: Check): string => {
  if (!c.ok) {
    const reached = c.timedOut === true ? c.evidence.split('\n').findLast((line) => line.startsWith('· reached test files: ')) : undefined;
    const failing = (c.failing ?? []).length === 0 ? '' : `failing test files: ${(c.failing ?? []).join(', ')}; `;
    return `${c.name} ✗ (${reached === undefined ? lastWords(c.evidence) : `timed out; ${failing}${reached.replace('· ', '')}`})`;
  }
  return isFlaky(c) ? `${c.name} ✓ (flaky: red, then green on a re-run · ${lastWords(c.evidence)})` : `${c.name} ✓`;
};

/** Handed each run of a check, with all it printed: the main watch's, which reads the killed ones. */
type Timed = (name: string, run: CheckRun) => void;

/** Run the repo's declared checks on the merge, jailed in a checkout of its own. A merge that cannot be checked out
 *  or jailed is not vouched for: that is a red check, and the merge is held back rather than landing unchecked. */
export const ranIn = (git: Git, repo: string, o: { readonly sha: string; readonly checks: readonly DeclaredCheck[]; readonly timed?: Timed }): Promise<readonly Check[]> => mergeChecks(async () => {
  const { ran: first, scope } = await ranOnce(git, repo, o, { receipted: true });
  const red = new Set(first.filter((c) => !c.ok).map((c) => c.name));
  if (red.size === 0) return first;
  // **Red twice, or it is not red** (proof run 10, 2026-09-26): a checkout whose install broke under load failed
  // test, lint and typecheck on a main that was green, and a repair was filed for nothing. What is red here
  // fixes a PR or holds a merge back, so a failure is run once more, in a checkout of its own, before it counts.
  // Green the second time, it says it was flaky (task row 105): before, the line read a plain `test ✓`. A flaky green
  // vouches for no tree, so this run keeps no receipt (`receipts.ts`); a red never had one to find.
  const { ran: again } = await ranOnce(git, repo, { ...o, checks: o.checks.filter((c) => red.has(c.name)) }, { scope });
  return first.map((c) => (c.ok ? c : secondOf(c, again.find((a) => a.name === c.name))));
});

/** A red check's second run: red again, that red; green, flaky; none, the first red. */
const secondOf = (red: Check, next: Check | undefined): Check => {
  if (next === undefined) return red;
  return next.ok ? flakyOf(red, next) : next;
};

const ranOnce = async (git: Git, repo: string, o: { readonly sha: string; readonly checks: readonly DeclaredCheck[]; readonly timed?: Timed }, how: { readonly receipted?: true; readonly scope?: MergeScope | null }): Promise<{ readonly ran: readonly Check[]; readonly scope: MergeScope | null }> => {
  const out = await checkoutAt(git, repo, o.sha);
  if (!out.ok) return { ran: [{ name: 'checkout', ok: false, evidence: out.error }], scope: null };
  try {
    const dir = out.value.dir;
    const boundary = detectJailBackend();
    if (!boundary.ok) return { ran: [{ name: 'jail', ok: false, evidence: boundary.error }], scope: null };
    const where = { cwd: dir, boundary: { backend: boundary.value, net: 'local' as const }, tidy: () => clean(dir, undefined), checks: o.checks };
    const scope = how.scope === undefined ? await mergeScope(git, { ...where, sha: o.sha }) : how.scope;
    const keep = await gateRecorder({ ...where, kind: scope === null ? 'full' : 'merge', ...(scope === null ? {} : { baseline: scope }) });
    const run = runnerIn(dir, { ...how, scope, ...(o.timed === undefined ? {} : { timed: o.timed }) });
    // One after another, each in the time its repo gives it (`core/series.ts`): side by side, main read red on a loaded machine.
    const ran = run.ok ? await inSeries(o.checks, run.value) : [{ name: 'jail', ok: false, evidence: run.error }];
    const proof = how.receipted === true ? await keep(ran) : null;
    return { ran: ran.map((c) => (proof?.proof === undefined ? c : { ...c, proof: proof.proof })), scope };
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

/** A check run in a throwaway checkout the way a task's gate runs it: jailed, the checkout alone writable, localhost and
 *  none of Briefy's doors (`jail.ts forChecks`). `whole`: each check's evidence is all it printed (`verify.ts command`).
 *  `receipted`: a check that passed this same request on this exact tree before is not run again (`receipts.ts`) — the
 *  merge's gate, where a red is run twice. */
export const runnerIn = (dir: string, o: { readonly whole?: true; readonly receipted?: true; readonly scope?: MergeScope | null; readonly timed?: Timed } = {}): Result<(c: DeclaredCheck) => Promise<Check>, string> => {
  const backend = detectJailBackend();
  if (!backend.ok) return err(backend.error);
  const jail = jailFor({ backend: backend.value, worktree: dir, ...gitWritableOf(dir), net: 'local', doors: [], home: homedir(), denied: [], vendor: [] });
  const one = (c: DeclaredCheck, line = c.run, whole = o.whole === true): Promise<Check> => command(dir, c.name, jail.wrap('/bin/sh', ['-c', line]), { ms: checkLimitMs(c), timed: (_stdout, run) => o.timed?.(c.name, run), ...(whole ? { whole: true } : {}) });
  const receipt = receiptsFor({ cwd: dir, boundary: jail, tidy: () => clean(dir, undefined) });
  return ok(async (c) => {
    const scope = o.scope ?? null;
    if (scope !== null && !covered(c, scope.files)) return { name: c.name, ok: true, reused: true, evidence: `covered by green baseline ${scope.sha}` };
    const files = scope?.files.filter((file) => covered(c, [file])) ?? null;
    // A check that keeps files keeps them here too: on the merged tree a file it did not make is red, as on a task's.
    const run = async (): Promise<Check> => keeping(dir, c, await scopedIn(c, { dir, files, one }), { probe: probeIn(jail) });
    return o.receipted !== true ? run() : receipt({ purpose: 'run', declared: c, lines: [c.run], ms: checkLimitMs(c), changed: files, base: scope?.sha ?? '' }, run);
  });
};

/** Selection stays inside the receipted run too: reusing a completed request runs no selector. */
const scopedIn = async (c: DeclaredCheck, o: { readonly dir: string; readonly files: readonly string[] | null; readonly one: (c: DeclaredCheck, line: string, whole?: boolean) => Promise<Check> }): Promise<Check> => {
  const form = await planned(c, { cwd: o.dir, scope: o.files?.filter(existsIn(o.dir)) ?? null, ...(o.files === null ? { full: true } : { touched: o.files }), select: (line) => o.one(c, line, true) });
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
  // Its lock files are counted as every other surface counts the change — out, said once (`changes.ts lockSaid`): the
  // merge said "12 files landed" under an offer of 11 (walk 2, 2026-11-28).
  const names = all.filter((name) => !isLockFile(name)), lock = all.filter(isLockFile), locks = lockSaid(lock.map((file) => ({ file })));
  if (names.length === 0) return lock.length === 0 ? '' : ` — only ${plural(lock.length, 'lock file')} landed: ${lock.join(', ')}`;
  return ` — ${plural(names.length, 'file')} landed: ${names.slice(0, MERGE_FILES).join(', ')}${names.length > MERGE_FILES ? ` … +${String(names.length - MERGE_FILES)} more` : ''}${locks === '' ? '' : `, ${locks}`}`;
};

/** A part of a merge's answer that is only there sometimes — the gate's line, the push's — hung off the end
 *  without leaving a dangling separator when it is empty. */
export const said = (part: string): string => (part === '' ? '' : ` · ${part}`);

/** **The rules that let the work leave the machine** (T73): an order or a leave to push — `push task branches to
 *  origin`, `pushing to origin is fine`, `push to origin main after a green gate` — and with none nothing is pushed,
 *  which is how this falls closed. Read in the owner's grammar and nowhere else (R7, `rules.ts pushLeaveOf`), and never
 *  off a line that only names a push: "the staging push needs a vpn token", a note filed with `#`, pushed main (row 41). */
export const pushRules = (store: Pick<Store, 'byKind'>, repo: string): readonly { readonly text: string; readonly branch: string | null }[] => {
  const rows = store.byKind('rule', repo);
  return (rows.ok ? rows.value : []).flatMap((m) => {
    const leave = pushLeaveOf(m.text);
    return leave === null ? [] : [{ text: m.text, branch: leave.branch }];
  });
};

/** What a push is of: the branch the merge landed on, and the gate's record of the commit it made (S2) — the daemon's
 *  own, handed over by the merge that made it, never read back from a file or anything a task wrote. */
export type Pushing = { readonly onto: string; readonly gated: Gated | undefined };

/** The gate's record, where it vouches for a push to `onto`; else why not: a name git cannot push to, no record, no
 *  checks in it, one that did not pass, or no whole commit and tree. */
const vouched = async (git: Git, repo: string, p: Pushing): Promise<Result<Gated, string>> => {
  const named = await git(repo, ['check-ref-format', `refs/heads/${p.onto}`]);
  if (!named.ok) return err(`${p.onto} is not a branch name git can push to`);
  const { gated } = p;
  if (gated === undefined) return err('no green gate vouched for this merge');
  if (gated.checks.length === 0) return err('the gate declared no checks');
  const red = gated.checks.filter((c) => c.verdict !== 'pass').map((c) => c.name);
  if (red.length > 0) return err(`the gate did not pass ${red.join(', ')}`);
  return FULL_SHA.test(gated.sha) && FULL_SHA.test(gated.tree) ? ok(gated) : err("the gate's record names no whole commit");
};

/** Why the branch is not what the gate passed, read off the repo just before the push: it moved since, or its commit's
 *  tree is not the one the gate ran on. Null where both are the record's. */
const unlike = async (git: Git, repo: string, onto: string, gated: Gated): Promise<string | null> => {
  const at = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${onto}^{commit}`]);
  if (!at.ok || at.value.trim() !== gated.sha) return `${onto} is no longer at ${gated.sha.slice(0, SHORT)}, the commit the gate passed`;
  const tree = await git(repo, ['rev-parse', '--verify', '--quiet', `${gated.sha}^{tree}`]);
  return tree.ok && tree.value.trim() === gated.tree ? null : `the tree of ${gated.sha.slice(0, SHORT)} is not the one the gate passed`;
};

const SHORT = 8;

/** **Push only the commit the gate passed, where the owner's rule names its branch** (S4). Every rule waits on the gate,
 *  said with one or not: a leave whose branch is this one, or none; a record of a gate that declared checks and passed
 *  them all; the judge's yes — so a `never push to main` rule refuses this exactly as it refuses `/pr`'s push (P11) —
 *  and, read last, the branch still at the record's commit with the record's tree. Then that commit, and nothing else,
 *  goes to the branch on origin: `<sha>:refs/heads/<onto>`, with no force and the repo's own pre-push hook. With no rule
 *  nothing is said; any other refusal says why, on the end of the merge's own line, and origin is left as it was. */
export const pushLanded = async (deps: OwnDeps, git: Git, repo: string, p: Pushing): Promise<Result<string, string>> => {
  const leaves = pushRules(deps.store, repo);
  if (leaves.length === 0) return ok('');
  const kept = (why: string): Result<string, string> => err(`not pushed to origin: ${why}`);
  const rule = leaves.find((l) => l.branch === null || l.branch === p.onto);
  if (rule === undefined) return kept(`your rule names ${[...new Set(leaves.map((l) => l.branch))].join(', ')}, not ${p.onto} (your rule: ${leaves[0]?.text ?? ''})`);
  const theirs = ` (your rule: ${rule.text})`;
  const gated = await vouched(git, repo, p);
  if (!gated.ok) return kept(`${gated.error}${theirs}`);
  const allowed = await mayBriefy(deps, 'push', `${p.onto} to origin`);
  if (!allowed.ok) return kept(allowed.error);
  const { sha } = gated.value;
  const moved = await unlike(git, repo, p.onto, gated.value);
  if (moved !== null) return kept(`${moved}${theirs}`);
  const pushed = await git(repo, ['push', 'origin', `${sha}:refs/heads/${p.onto}`]);
  return pushed.ok ? ok(`pushed ${p.onto} to origin at ${sha.slice(0, SHORT)}, the commit the gate passed${theirs}`) : err(`${p.onto} did not push: ${pushed.error}`);
};
