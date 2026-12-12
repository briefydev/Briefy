// The checks contract (M11.3, plan §0c B): what proves a task's work, declared by the repo in `.briefy.json` and
// read from the task's base commit — never from the worker's branch, whose edits to the checks declared there are inert
// (a task that rewrites the gate that judges it is the verify.ts mistake in a new costume). A check the branch adds
// under a name of its own runs beside them, which only adds proof: its result is the verdict's `own`, apart from the
// project's (`addedAt`, `verify.ts gateOf`). Where nothing is declared,
// what the repo's markers ask for and this machine can run is the gate (`detect.ts`). **Nothing to run is an honest
// state, not a file** (row 41, 2026-10-01): it used to fail the gate, so the first task committed `{"checks": []}`
// onto the person's branch under their name to get past it — a file that then told every teammate who cloned the
// repo that nothing gates it. Now it holds, with a note that says plainly no check gates the task, and the verdict
// says `ungated` (`verify.ts`). The one contract that parks a task is a declaration the parser cannot read. A
// typed line's task, a goal's, a fix task and an adopted session all read it the same way, at their base.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { asLimitPatch, type LimitPatch } from '../core/limits.js';
import { KILL } from '../core/budgets.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { oneAtATime } from '../core/serialize.js';
import { compileRule } from '../memory/ratchet.js';
import type { ProposalInput } from '../memory/kinds.js';
import { standingOf } from '../memory/rules.js';
import { DECLARATION, declarationOf, MERGE_WAYS, MINUTES_MAX, namesRemovedLoop, preferenceOf, REUSE_HOURS_MAX, type Declaration, type DeclaredCheck, type DeclaredSlowCheck, type MergeWay } from '../core/prefer.js';
import { ensureCommitIdentity, IDENTITY_FAILED } from '../workers/worktree.js';
import { BRIEFY_COAUTHOR, coauthorLine } from '../workers/coauthor.js';
import { isObject } from '../core/schema.js';
import { gitSaid } from '../core/sentences.js';
import { daemonGit, defaultBranch } from '../workers/daemon-git.js';
import { FILES, TESTS } from './check-forms.js';
import { landedAfter } from './check-words.js';
import { diffBase, landingTip } from './diff-base.js';
import { detect, detectedIn, treeAt } from './detect.js';
import { asRepoPolicy, DEFAULT_REPO_POLICY, type RepoPolicy } from './light.js';
import { runnable, type Can } from './runnable.js';

const run = promisify(execFile);

export { DECLARATION };
export { declarationOf, type Declaration, type DeclaredCheck, type DeclaredSlowCheck };

/** `minutes`: how long this check may run, the repo's own word for a slow suite (2026-10-13: Briefy's own test ran past
 *  five minutes on a loaded machine and main read red). Absent, the verifier's five; never past an hour. */
/** `scoped`: the check run on what the task changed alone — the tests of the changed files, lint on the changed files —
 *  with `{files}` where the changed paths go or `{tests}` where their tests go, and `of` the endings of the paths it can
 *  use (every changed file where it gives none). `wider`: a second pass with `{files}`, run once `scoped` held, for what
 *  is left of the check's time — `vitest related` follows the imports a test beside each source cannot (2026-10-14:
 *  #195 changed a worker and legs.ts and broke parking.test.ts, which no `{tests}` pick would have run).
 *  The verifier runs it for a task; the merge gate runs `run` (2026-10-14: at load 64 to 85 the whole-repo forms hit their
 *  caps and refused #188 and #190, whose own tests, lint and types passed in 15 s and 41 s).
 *
 *  `covers`: the repo-relative globs (`*` inside a folder, `**` across them) of every file the check's result depends on —
 *  the sources it reads, the config and scripts it runs. A task that changed none of them runs no such check; absent,
 *  the check covers every file, so only a task that changed nothing skips it (`covered`). `of` is another thing: it
 *  filters the paths a scoped form is handed, and cannot say a config or a deleted file is read by the check.
 *  `select`: for a check whose scoped form takes `{tests}`, a command that is given the changed files in `{files}` and
 *  prints the test files that reach them as one JSON array on a line, without running them. They are run once, with
 *  the tests `testsOf` picks, in the scoped form, and `wider` is left unrun: one selection, one run of each file.
 *  `reuse`: the repo's word on how long a pass on one tree stands for that tree (`receipts.ts`): hours, a day where it
 *  says nothing, or `false` for a check that reads what no tree holds — the network, the clock, a database — which is
 *  then run every time it is asked.
 *  `full`: an explicit whole-suite command where `run` itself selects nearby tests. Tasks and goals keep their
 *  budgeted selection; the merge queue's full run covers what it leaves. Absent, `run` is the full form. */
/** `policy` is P16's: how heavy a worker this repo wants (`harness/light.ts`). It is optional and read apart
 *  from the checks — a repo that declares one and a repo that does not are both fully declared.
 *
 *  `ask` is P11's: the standing rules the **team** ships with the repo, written in the same grammar the owner
 *  types into briefy — `"never merge to main"`, `"ask me before deploy to production"`. They are committed, so
 *  a second developer inherits them without being told, and they meet the same judge a rule in memory does.
 *  One table, and this is how a repo puts rows into it (R7). */
/** `limits` is P14's: what this repo may run at once and what it may spend, committed beside the checks so a
 *  second developer inherits them. A repo speaks for itself — the daemon-wide `workers` count and the day's
 *  ceiling stay the owner's (`harness/limits.ts`).
 *
 *  `merge` and `attribution` are §5's: how a task's branch lands, and whether a worker's commits name the model
 *  that wrote them. Both are the **team's** choice, committed with the repo, because teams differ on both — this
 *  repo's own R19 is this repo's answer to the second one and not anybody else's. Optional and read apart, the
 *  way `policy` and `ask` are: a repo that declares neither is still fully declared, and a word we do not have
 *  falls back to the default rather than refusing the merge (`asMergeWay`, the attribution list). `identity` is whose
 *  name Briefy's co-author line carries (`workers/coauthor.ts`), `Name <address>`: Briefy's own where it names none. */

const MS_PER_MINUTE = 60_000;
/** How long a check may run: its own `minutes`, else the verifier's limit. */
export const checkLimitMs = (c: { readonly minutes?: number | undefined }): number => (c.minutes === undefined ? KILL.verifyTimeoutMs : c.minutes * MS_PER_MINUTE);

/** A path as one word to `/bin/sh`: single-quoted, and never read as an option. */
const quoted = (path: string): string => `'${(path.startsWith('-') ? `./${path}` : path).replaceAll("'", "'\\''")}'`;

/** Whether a check's scoped form takes the tests of what changed (`{tests}`) rather than the changed paths. */
export const takesTests = (c: DeclaredCheck): boolean => c.scoped?.includes(TESTS) === true;

const TEST_FILE = /\.(?:test|spec)\.[^./]+$/u;
/** `x.ts`'s own test beside it, `x.test.ts` — or null for a path with no ending to put `.test` before. */
const besideOf = (path: string): string | null => {
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/') + 1 ? `${path.slice(0, dot)}.test${path.slice(dot)}` : null;
};

/** **The tests of what changed**: a changed test file itself, and beside each changed source `x.ts` its own
 *  `x.test.ts` where `exists` finds it. Picked here, never by a runner's import graph (2026-10-14: `vitest related` on
 *  a task's eight changed files, `checks.test.ts` among them, said `No test files found` and, under
 *  `--passWithNoTests`, exited 0 — a green no test stood behind). */
export const testsOf = (paths: readonly string[], exists: (path: string) => boolean): readonly string[] => [
  ...new Set(paths.flatMap((path) => {
    if (TEST_FILE.test(path)) return [path];
    const beside = besideOf(path);
    return beside !== null && exists(beside) ? [beside] : [];
  })),
];

/** **The command a check runs for a task that changed `changed`**: its scoped form with the paths it can use in
 *  `{files}`, or their tests (`testsOf`, on the disk `exists` reads) in `{tests}`; its full form where it has no scoped
 *  form, or git could not say what changed; null where nothing the scoped form checks changed — a docs-only change
 *  has no `.ts` to lint, a source with no test beside it no test to run — and the full form is the merge gate's. */
export const scopedRun = (c: DeclaredCheck, changed: readonly string[] | null, exists: (path: string) => boolean): Form | null => {
  if (c.scoped === undefined || changed === null) return { run: c.run, files: [] };
  const fit = fitOf(c, changed);
  const files = takesTests(c) ? testsOf(fit, exists) : fit;
  return files.length === 0 ? null : scopedWith(c.scoped, files);
};

/** A command and the files it was given. */
export type Form = { readonly run: string; readonly files: readonly string[] };

/** A check's scoped form with exactly these files in it, shell-quoted — the one place its words are written (R7). */
export const scopedWith = (scoped: string, files: readonly string[]): Form => {
  const words = files.map(quoted).join(' ');
  return { run: scoped.replaceAll(FILES, words).replaceAll(TESTS, words), files };
};

/** The changed paths a check's scoped forms can use, by its `of`. */
export const fitOf = (c: DeclaredCheck, changed: readonly string[]): readonly string[] => changed.filter((path) => c.of === undefined || c.of.some((end) => path.endsWith(end)));

/** A glob as a pattern: `**` across folders, `*` and `?` inside one. */
const globOf = (glob: string): RegExp => {
  const source = glob.replace(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replace(/\*\*\/|\*\*|\*|\?/gu, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m] ?? m);
  return new RegExp(`^${source}$`, 'u');
};

/** **Whether a task that touched `touched` changed anything this check covers.** `touched` is every path of the diff,
 *  a deleted one and both names of a rename among them; null where git could not say, and then it is covered. Nothing
 *  touched covers nothing, so a task that changed no file runs no check, a whole-repository one least of all. A check
 *  that declares no `covers` covers every file. */
export const covered = (c: DeclaredCheck, touched: readonly string[] | null): boolean => {
  if (touched === null) return true;
  if (c.covers === undefined) return touched.length > 0;
  const globs = c.covers.map(globOf);
  return touched.some((path) => globs.some((g) => g.test(path)));
};

/** **A check's second pass** (`wider`): its command with the changed paths it can use in `{files}`, or null where it
 *  declares none, git could not say what changed, or nothing it can use changed. */
export const widerRun = (c: DeclaredCheck, changed: readonly string[] | null): { readonly run: string; readonly files: readonly string[] } | null => {
  if (c.wider === undefined || changed === null) return null;
  const files = fitOf(c, changed);
  return files.length === 0 ? null : { run: c.wider.replaceAll(FILES, files.map(quoted).join(' ')), files };
};

export type Declared = { readonly checks: readonly DeclaredCheck[]; readonly slowChecks?: readonly DeclaredSlowCheck[]; readonly source: 'declared' | 'detected' | 'none' | 'malformed'; readonly note: string; /** The checks the markers asked for that this machine cannot run, where nothing else gates the task. */ readonly unrun?: readonly string[]; /** The file still names the removed `loop` key, which is ignored (`LOOP_REMOVED`). */ readonly loopRemoved?: true };

/** What `briefy doctor` says once about a file that still names `loop`: one plain sentence, and nothing else changes. */
export const LOOP_REMOVED = `the lean loop was removed: ${DECLARATION}'s "loop" key is ignored and this repo runs the default path`;

/** Whether a task here may be judged at all: a declaration it can read, checks it detected — or nothing to run, which
 *  holds with its note and is said `ungated` on the verdict. Only a declaration the parser cannot read fails it. */
export const contractHolds = (d: Declared): boolean => d.source !== 'malformed';

/** Detection's own reading, here because every caller of the contract already imports it from this file (R7). */
export { detectedIn };

/** **How many checks vouch for a branch**: the checkout's declaration, or — where it declares nothing — what the
 *  branch brought, which the verifier already ran as the gate (`verify.ts gateOf`). The take read the declaration
 *  alone, so task #83's 13 green vitest tests were "nothing mechanical vouches" a moment after they ran (2026-09-24). */
export const vouchingFor = async (cwd: string, branch: string | null): Promise<number> => {
  const declared = await declaredChecks(cwd, '');
  if (declared.checks.length > 0 || declared.source === 'malformed' || branch === null || branch === '') return declared.checks.length;
  return (await detectedIn(cwd, branch)).length;
};

/** **What a branch brought as its own gate**, where its base declares none (`verify.ts gateOf`): the checks its own
 *  declaration names at its tip (`declared`), else those detected there, which are a guess. */
export const broughtAt = async (cwd: string): Promise<{ readonly checks: readonly DeclaredCheck[]; readonly declared: boolean }> => {
  const tip = await declaredChecks(cwd, 'HEAD');
  return tip.source === 'declared' && tip.checks.length > 0 ? { checks: tip.checks, declared: true } : { checks: await detectedIn(cwd, 'HEAD'), declared: false };
};

/** Those a branch's declaration names at its tip under a name `declared` — the gate's own, read at `at` or the base — does
 *  not use. A check of one of those names stays the gate's, however the branch rewrote or deleted it; a declaration that
 *  does not read adds none. Nor is one the branch's that its fork point `base` declared already: where the landing branch
 *  dropped or renamed it since, the branch only still holds it, and running it would put back a check the project took out. */
const ownAt = async (cwd: string, o: { readonly declared: readonly DeclaredCheck[]; readonly base: string; readonly at: string | undefined }): Promise<readonly DeclaredCheck[]> => {
  const tip = await declaredChecks(cwd, 'HEAD'), gates = new Set(o.declared.map((c) => c.name));
  const own = tip.source === 'declared' ? tip.checks.filter((c) => !gates.has(c.name)) : [];
  if (own.length === 0 || o.at === undefined || o.at === o.base || o.base === '') return own;
  const forked = new Set((await declaredChecks(cwd, o.base)).checks.map((c) => c.name));
  return own.filter((c) => !forked.has(c.name));
};

/** The most checks a branch adds beside the project's: each one holds a lane of the machine's one check queue while it
 *  runs, and the read of the first build gave one branch 40 at an hour each. */
const ADDED_MAX = 3;
/** How the contract line says the branch added checks beside the base's: never `verify.ts BROUGHT`'s words, which say the
 *  base had none (`no-checks.ts` reads those). */
const ADDED = 'the branch added';
/** The most characters of a name the branch gave a check that its contract line says. */
const NAME_CHARS = 40;
/** A name the worker wrote, as the contract line, the verifier's row for a refusal and the chat's report say it
 *  (`verify.ts`, `report-text.ts`): each run of spaces, line breaks and control characters one space, cut at
 *  `NAME_CHARS` — its words reach every surface's checks line and the chat's own tool output. */
export const nameSaid = (name: string): string => {
  const line = name.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return line.length > NAME_CHARS ? `${line.slice(0, NAME_CHARS - 1)}…` : line;
};

/** **The checks a branch added of its own**, where its base declares some (`verify.ts gateOf`), and the contract line's
 *  words for them: the first `ADDED_MAX` it declares (`ownAt`), each held to the longest time one of the project's own
 *  checks may run — its `minutes`, or the verifier's five where it gives none — so a worker's declaration never decides
 *  how long the gate holds the machine. The line says how many more were not run. None where the base declares no check
 *  or its declaration does not read. They only add proof: what they say is the verdict's `own`, never among its
 *  `checks`, so they never vouch (`verify.ts Verification`). */
export const addedAt = async (cwd: string, o: { readonly declared: Declared; readonly base: string; readonly at: string | undefined }): Promise<{ readonly checks: readonly DeclaredCheck[]; readonly said: string }> => {
  if (!contractHolds(o.declared) || o.declared.checks.length === 0) return { checks: [], said: '' };
  const own = await ownAt(cwd, { ...o, declared: o.declared.checks }), longest = Math.max(...o.declared.checks.map(checkLimitMs));
  const checks = own.slice(0, ADDED_MAX).map((c) => ({ ...c, minutes: Math.min(checkLimitMs(c), longest) / MS_PER_MINUTE }));
  const left = own.length - checks.length, more = left === 0 ? '' : `; it declared ${String(left)} more, not run: a task adds ${String(ADDED_MAX)} checks at most`;
  return { checks, said: checks.length === 0 ? '' : `${ADDED} ${checks.map((c) => nameSaid(c.name)).join(' · ')}, run beside the project’s checks${more}` };
};

const fromDeclaration = (text: string): Declared => {
  const decl = declarationOf(text);
  if (decl === null) return { checks: [], source: 'malformed', note: `${DECLARATION} doesn't read as a checks list (each entry needs a name and a run command, and may give minutes from 1 to ${String(MINUTES_MAX)}, a scoped command with ${FILES} or ${TESTS} in it, a wider one with ${FILES}, and reuse as false or hours from 1 to ${String(REUSE_HOURS_MAX)}; optional slowChecks entries need a name and a verdict path)` };
  const names = decl.checks.map((c) => c.name).join(' · ');
  return { checks: decl.checks, slowChecks: decl.slowChecks ?? [], ...(namesRemovedLoop(text) ? { loopRemoved: true } : {}), source: 'declared', note: decl.checks.length === 0 ? `${DECLARATION} declares no checks` : `${DECLARATION}: ${names}` };
};

/** What a check the markers asked for and this machine cannot run left behind, after the note it belongs to. */
const andUnrun = (unrun: readonly string[]): string => (unrun.length === 0 ? '' : `; ${unrun.join('; ')}`);

/** The checks for a checkout, read at `ref` — a task's base commit, or HEAD for the developer's own. `can` is what
 *  this machine runs (`runnable.ts`); a test hands it a machine of its own. */
export const declaredChecks = async (cwd: string, ref: string, can: Can = runnable): Promise<Declared> => {
  const t = await treeAt(cwd, ref === '' ? 'HEAD' : ref);
  const text = await t.read(DECLARATION);
  if (text !== null) return fromDeclaration(text);
  const { checks, unrun } = await detect(t, can);
  if (checks.length > 0) return { checks, source: 'detected', note: `detected ${checks.map((c) => c.name).join(' · ')} — if your CI runs more, /checks ci has your agent declare it${andUnrun(unrun)}` };
  return { checks: [], source: 'none', note: `no checks — ${unrun.length === 0 ? 'nothing here to run, so' : `${unrun.join('; ')};`} commit and summary are the gate`, unrun };
};

/** **Where a task's checks are read** (2026-10-14): the tip of the branch it lands on, which its own branch cannot
 *  change either, so a checks change made there reaches the tasks already running — #192, #195 and #200, based before
 *  c2f284fa scoped the test check, still ran the full fifteen-minute suite read at their base. The base where no
 *  landing branch is named or that branch is not there. Where git failed it rejects in git's words: a failure read as
 *  the base would judge a task by checks its landing branch has since changed, and say nothing. Read through the
 *  pinned git (§1.51). */
const checksAt = async (cwd: string, landsOn: string | null | undefined, base: string): Promise<string> => {
  const tip = await landingTip(cwd, landsOn);
  if (!tip.ok) throw new Error(`checks not read: ${tip.error}`);
  return tip.value ?? base;
};

/** A task's checks and the commit they are read at, from its checkout and its row: the one lookup the progress watch
 *  and the verifier share, so the row's checks and the verdict's are read at one ref — or, where git failed, its words,
 *  which the row says and the verifier refuses with. */
export type TaskChecks = { readonly ref: string; readonly checks: readonly DeclaredCheck[] };
export const taskChecks = async (lease: { readonly worktree: { readonly path: string; readonly base: string } }, row: { readonly landsOn?: string | null } | undefined): Promise<Result<TaskChecks, string>> => {
  const ref = await tryCatch(() => checksAt(lease.worktree.path, row?.landsOn, lease.worktree.base));
  return ref.ok ? ok({ ref: ref.value, checks: (await declaredChecks(lease.worktree.path, ref.value)).checks }) : err(ref.error.message);
};

/** Whether `ref` declares a check named `name`. */
const declares = async (cwd: string, ref: string, name: string): Promise<boolean> => (await declaredChecks(cwd, ref)).checks.some((c) => c.name === name);

/** **A check newer than the task's branch** (S109, 2026-10-15): the commit after `fork` and up to `at` — the landing tip
 *  its checks are read at — that added the `name` `at` declares: the oldest of the declaring commits running back from
 *  `at`, so a check added, dropped and added again is named by its last add. Null where the fork point declared it
 *  already or no commit between did. The screens check landed on main at 26f720e4; #253, forked before it, had no
 *  `screens:near` script, and `npm run -s` says nothing of a missing one, so it was refused as "screens exited 1, saying
 *  nothing". Where git failed, its words. */
const addedAfter = async (cwd: string, fork: string, at: string, name: string): Promise<Result<string | null, string>> => {
  if (fork === '' || fork === at || (await declares(cwd, fork, name))) return ok(null);
  const listed = await daemonGit(cwd, ['rev-list', `${fork}..${at}`, '--', DECLARATION]);
  if (!listed.ok) return err(gitSaid(listed.error.message));
  const shas = listed.value.split('\n').filter((sha) => sha !== '');
  const held = await Promise.all(shas.map((sha) => declares(cwd, sha, name)));
  const run = held.indexOf(false);
  return ok(shas[(run === -1 ? held.length : run) - 1] ?? null);
};

/** **A failed check the landing branch added after the task forked** (S109), as the verifier says it: that, with what
 *  to do, never only its own failure — and still a failure, never skipped. `base` is the task's fork point (`taskDiffBase`)
 *  and `checksRef` the landing tip its checks are read at; a check the fork point declared already keeps its words. */
export const newerSaid = async <C extends { readonly name: string; readonly ok: boolean; readonly evidence: string }>(o: { readonly cwd: string; readonly base: string; readonly checksRef: string | undefined }, c: C): Promise<C> => {
  if (c.ok || o.checksRef === undefined) return c;
  const added = await addedAfter(o.cwd, o.base, o.checksRef, c.name);
  if (!added.ok) return { ...c, evidence: `${c.evidence} · when ${c.name} reached the landing branch is not read: ${added.error}` };
  return added.value === null ? c : { ...c, evidence: landedAfter({ name: c.name, added: added.value, fork: o.base, said: c.evidence }) };
};

/** Where a task's diff starts, from its checkout and its row, at the checkout's HEAD (`diff-base.ts`): what the verifier,
 *  the salvaged report and a timed-out leg's check all read, so a resume's lease never stands in for the fork point;
 *  where git failed, its words, which the caller refuses with. */
export const taskDiffBase = (lease: { readonly worktree: { readonly path: string; readonly base: string } }, row: { readonly landsOn?: string | null; readonly base?: string | null } | undefined): Promise<Result<string, string>> =>
  diffBase({ cwd: lease.worktree.path, head: 'HEAD', landsOn: row?.landsOn ?? '', leaseBase: lease.worktree.base, ...(row?.base === null || row?.base === undefined ? {} : { rowBase: row.base }) });

/** How heavy a worker this repo wants, from its own declaration (P16), read at the checkout's HEAD the way the
 *  checks contract is read at a task's base. A repo that declares nothing — or declares a word we do not have —
 *  gets the default rather than a refusal: `policy` decides which worker takes a task, never whether one may,
 *  and a typo in it must not stop work the checks still gate. */
/** The packs the repo's declaration names (`packs.ts`), as written — undefined where it names none, has no
 *  declaration, or one that does not read: then every pack Briefy ships is handed. */
export const declaredPacks = async (cwd: string): Promise<readonly string[] | undefined> => (await declaredAt(cwd))?.packs;

export const declaredPolicy = async (cwd: string): Promise<RepoPolicy> => asRepoPolicy((await declaredAt(cwd))?.policy ?? '') ?? DEFAULT_REPO_POLICY;

/** A commit's declaration as git shows it, HEAD's unless another is named — or git's refusal, which says "no such
 *  path" and "no such repo" alike. */
const shownAt = (cwd: string, ref = 'HEAD'): Promise<Result<{ readonly stdout: string }, Error>> => tryCatch(() => run('git', ['-C', cwd, 'show', `${ref}:${DECLARATION}`]));

/** The declaration at the checkout's **HEAD**, parsed, or null where there is none to read or none that reads.
 *  The checks themselves are read at a task's *base* instead — a task must not be judged by a gate its own
 *  branch rewrote — but everything a repo declares *about itself* is read here, by one function (R7). A second
 *  copy of this five-line read is how `policy` and `ask` would come to disagree about a malformed file. */
const declaredAt = async (cwd: string): Promise<Declaration | null> => {
  // The file itself, in one command. `treeAt` lists the tree first, which nothing here reads — a second process
  // per call, on a path every task start now walks (§5, the attribution).
  const shown = await shownAt(cwd);
  return shown.ok ? declarationOf(shown.value.stdout) : null;
};

/** **Whether a commit holds no declaration at all, on git's own word** (the owner, 2026-11-25): its tree listed from
 *  the root, and no such name in it. A git that could not answer is not that: a rule must never fall out of force over
 *  a file nobody read, so only a listing that succeeded and came back empty says the team's file is gone. */
const absentAt = async (cwd: string, ref: string): Promise<boolean> => {
  const listed = await tryCatch(() => run('git', ['-C', cwd, 'ls-tree', '--full-tree', '--name-only', ref, '--', DECLARATION]));
  return listed.ok && listed.value.stdout.trim() === '';
};

/** An `ask` list as the team wrote it — the lines the grammar drops too — or null where it was **not read**. */
type Listed = readonly string[] | null;

/** The declaration at a commit with **whether its `ask` list was read**: `[]` for a file with none or no file at all,
 *  null where git failed or the file does not parse. Asked at attach alone; the absent case costs one listing more. */
const readAt = async (cwd: string, ref: string): Promise<{ readonly decl: Declaration | null; readonly listed: Listed }> => {
  const shown = await shownAt(cwd, ref);
  if (!shown.ok) return { decl: null, listed: (await absentAt(cwd, ref)) ? [] : null };
  const decl = declarationOf(shown.value.stdout);
  return { decl, listed: decl === null ? null : (decl.ask ?? []) };
};

/** The file in the folder, committed or not — a line `addDeclaredRule` found there is held before any commit holds
 *  it: `[]` only where the disk says there is no file, null where there is one that does not read or the disk will not
 *  say. Asked without a synchronous call: this runs on the daemon's loop (`daemon-loop.test.ts`). */
const folderAsk = async (cwd: string): Promise<Listed> => {
  const text = await tryCatch(() => readFile(join(cwd, DECLARATION), 'utf8'));
  if (!text.ok) return 'code' in text.error && text.error.code === 'ENOENT' ? [] : null;
  const decl = declarationOf(text.value);
  return decl === null ? null : (decl.ask ?? []);
};

/** HEAD's commit and the landing branch's as this clone has it, never fetched — null where git could not name both. */
const tipsAt = async (cwd: string, branch: string): Promise<{ readonly here: string; readonly there: string } | null> => {
  const at = await tryCatch(() => run('git', ['-C', cwd, 'rev-parse', 'HEAD', `refs/heads/${branch}^{commit}`]));
  const [here, there] = at.ok ? at.value.stdout.trim().split('\n') : [];
  return here === undefined || there === undefined ? null : { here, there };
};

/** Every line of these lists, once — or null where any one of them was not read. */
const together = (lists: readonly Listed[]): Listed => (lists.includes(null) ? null : [...new Set(lists.flatMap((l) => l ?? []))]);

/** **The lines the team's file still holds, wherever the team holds it** (the independent read of 2026-11-25): HEAD's
 *  list, the list on the branch this repo lands on (`daemon-git.ts defaultBranch`) and the folder's own. HEAD alone is
 *  whatever is checked out — a branch cut before the team added a line, a bisect, a stopped rebase — and read alone it
 *  took a rule main still holds out of force. Null where any of the three was not read, or the landing branch is not
 *  here; where HEAD is at that branch's commit, its file is read once. `landsOn`: that branch, '' where HEAD's list
 *  was not read and nothing more was asked. */
const teamHolds = async (cwd: string, head: Listed): Promise<{ readonly listed: Listed; readonly landsOn: string }> => {
  if (head === null) return { listed: null, landsOn: '' };
  const landsOn = await defaultBranch(cwd);
  const tips = await tipsAt(cwd, landsOn);
  if (tips === null) return { listed: null, landsOn };
  const landing = tips.here === tips.there ? head : (await readAt(cwd, tips.there)).listed;
  return { listed: together([head, landing, await folderAsk(cwd)]), landsOn };
};

/** How a finished branch lands (§5, `core/prefer.ts MERGE_WAYS`). `squash` is what GitHub defaults to and what a task
 *  wants: one commit on the developer's branch saying what the task did. `merge` keeps every commit under a merge
 *  commit, which is what a *goal* wants — the goal stays one node with its tasks under it — so the default is per unit,
 *  not per repo. `rebase` replays the commits and leaves no merge commit at all. A word the repo declared, narrowed to
 *  the three; anything else is `null` and the caller's default stands. */
const asMergeWay = (word: string): MergeWay | null => MERGE_WAYS.find((w) => w === word) ?? null;

/** Whether a worker's commits carry lines of Briefy's. `none` is the default (task row 107, rooms too): a trailer nobody
 *  asked for is a line in every commit message of a repo whose team may have a rule against exactly that. `briefy`:
 *  the task and the brief that made each commit; `model`: those and the model that wrote it. */
const ATTRIBUTIONS = ['none', 'briefy', 'model'] as const;
export type Attribution = (typeof ATTRIBUTIONS)[number];
const DEFAULT_ATTRIBUTION: Attribution = 'none';

/** What this repo asked for about identity, in one read: how its branches land, and whether commits name a model.
 *  `stated`: whether it wrote an `attribution` at all — its `none` is a no to Briefy's co-author line, its silence is
 *  not (`core/prefer.ts creditsBriefy`). `coauthor`: Briefy's co-author line as its `identity` names it, Briefy's own
 *  where it names none — or why the identity it named cannot be carried, never a line guessed in its place. */
export const declaredIdentity = async (cwd: string): Promise<{ readonly merge: MergeWay | null; readonly attribution: Attribution; readonly stated: boolean; readonly coauthor: Result<string, string> }> => {
  const declared = await declaredAt(cwd);
  return {
    merge: asMergeWay(declared?.merge ?? ''),
    attribution: ATTRIBUTIONS.find((a) => a === declared?.attribution) ?? DEFAULT_ATTRIBUTION,
    stated: declared?.attribution !== undefined,
    coauthor: declared?.identity === undefined ? ok(BRIEFY_COAUTHOR) : coauthorLine(declared.identity),
  };
};

/** The standing rules this repo ships with (P11). A line the grammar cannot read is dropped rather than
 *  refused, for the same reason a bad `policy` is: a typo in a rule must not stop work the checks still gate,
 *  and `/memory` is where the owner sees which of their lines actually compiled to something. */
/** **Everything a repo declares about itself, in one read** (P14): how heavy a worker it wants (P16), the
 *  standing rules it ships (P11), and what it may run at once. The three used to be two `declaredAt` calls and
 *  would have been three — two git invocations each, on the boot path, all answering out of the same file. One
 *  read, so a malformed declaration cannot be read three ways and the boot pays for it once (R7, R1). */
/** `listed` tells "read, and the team's file holds these lines" from "not read" (`teamHolds`): `ask`, HEAD's own, is
 *  empty for both, and a rule the file no longer holds goes only on the first (`team-rule.ts teamRulesAt`). */
export const declaredSelf = async (cwd: string): Promise<{ readonly policy: RepoPolicy; readonly ask: readonly string[]; readonly listed: readonly string[] | null; readonly landsOn: string; readonly limits: LimitPatch }> => {
  const { decl, listed } = await readAt(cwd, 'HEAD');
  return {
    policy: asRepoPolicy(decl?.policy ?? '') ?? DEFAULT_REPO_POLICY,
    ask: (decl?.ask ?? []).filter(teamTakes),
    ...(await teamHolds(cwd, listed)),
    limits: asLimitPatch(decl?.limits),
  };
};

/** **What the team's file takes** (P11, task row 93): a rule the judge can hold — `never …`, `ask me before …` — or a
 *  preference, which binds no act and sets how work lands (`always squash merges`, `core/prefer.ts`). Prose is dropped:
 *  nothing can enforce it, so it is not a rule this list can contribute. */
export const teamTakes = (line: string): boolean => standingOf(line) !== null || preferenceOf(line) !== null;

/** **A rule the repo ships is a rule of that repo alone** (task row 91): proposed with `here`, so it is kept for the repo
 *  that committed it. Kept by its kind it held everywhere — repo A's "never merge into master" refused repo B's merge. */
export const declaredRule = (text: string): ProposalInput => ({ text, kind: 'rule', tags: [], source: DECLARATION, provenance: 'user', confidence: 1, why: 'declared by this repo', here: true });


const INDENT = 2;

export const declarationText = (checks: readonly DeclaredCheck[], slowChecks?: readonly DeclaredSlowCheck[]): string => `${JSON.stringify({ checks, slowChecks }, null, INDENT)}\n`;

const headSha = async (cwd: string): Promise<Result<string, string>> => {
  const head = await tryCatch(() => run('git', ['-C', cwd, 'rev-parse', 'HEAD']));
  return head.ok ? ok(head.value.stdout.trim()) : err(head.error.message);
};

/** The declaration a commit would hold: the developer's own file in the checkout, read before it is committed
 *  under their name — a half-written one is refused, never committed and then failed at the gate (R20 review),
 *  and one they fixed but did not commit is taken as it stands. Null when the checkout holds no file. */
const ownDeclaration = async (cwd: string): Promise<Declared | null> => (existsSync(join(cwd, DECLARATION)) ? fromDeclaration(await readFile(join(cwd, DECLARATION), 'utf8')) : null);

/** What the committed contract says it holds: the developer's own words, none, or the detected names. None is said
 *  without "nothing to run": a repo whose tests need a runner this machine lacks has tests, and runs none of them. */
const namesOf = (own: Declared | null, detected: readonly DeclaredCheck[]): string => (own !== null ? 'as you wrote them' : detected.length === 0 ? 'none — no check runs here, so commit and summary are the gate' : detected.map((c) => c.name).join(' · '));

/** **`/checks write`, the person's own command**: detect, write and commit the contract in one move. Nothing else
 *  writes it — a task never did by right, and since row 41 (2026-10-01) none does at all: a commit on the person's
 *  branch is theirs to ask for. Only `.briefy.json` enters the commit: the checkout's other changes stay the
 *  developer's, and a declaration they already wrote by hand but had not committed is committed as it stands, never
 *  rewritten (R20 review). A declaration that exists and cannot be read is theirs to fix, never overwritten. The sha
 *  is the commit the contract landed in. The note is `subject · result`, the form the room draws it in (ui/forms.ts). */
export const declareChecks = async (cwd: string): Promise<Result<{ readonly sha: string; readonly note: string }, string>> => {
  const d = await declaredChecks(cwd, 'HEAD');
  if (d.source === 'declared') {
    // A declaration of none is the one briefy still fills in itself (`refreshChecks`), so `/checks write` does
    // now what the next task would: one voice on the file, never "add them by hand" and then a commit (row 15).
    const grew = await refreshChecks(cwd);
    if (!grew.ok) return grew;
    if (grew.value !== null) return ok(grew.value);
    const head = await headSha(cwd);
    return head.ok ? ok({ sha: head.value, note: `already declared · ${d.note}` }) : err(head.error);
  }
  const own = await ownDeclaration(cwd);
  const held = own ?? d;
  if (held.source === 'malformed') return err(`${held.note} — fix it and commit it`);
  const committed = await commitDeclaration(cwd, 'Declare the checks tasks here are held to', own === null ? d.checks : null);
  if (!committed.ok) return committed;
  const names = namesOf(own, d.checks);
  return ok({ sha: committed.value, note: `${DECLARATION} written and committed · checks: ${names}` });
};

/** The declaration written where it can be committed under the developer's name, and committed. Its own function
 *  since T70 gave it a second caller (R7): `/checks write` and a later refresh write the same file the same way,
 *  and only the message and whether the file is ours to write differ.
 *
 *  `write` is null where the file is the developer's own, already on disk and taken as it stands. */
export const commitDeclaration = async (cwd: string, message: string, write: readonly DeclaredCheck[] | null, slowChecks?: readonly DeclaredSlowCheck[]): Promise<Result<string, string>> => {
  const identity = await ensureCommitIdentity(cwd);
  if (!identity.ok) return err(`${IDENTITY_FAILED}: ${identity.error.message}`);
  if (write !== null) {
    const written = await tryCatch(() => writeFile(join(cwd, DECLARATION), declarationText(write, slowChecks)));
    if (!written.ok) return err(written.error.message);
  }
  const committed = await commitOnly(cwd, [DECLARATION], message);
  return committed.ok ? committed : err(`${DECLARATION} is written but not committed (${committed.error}) — commit it`);
};

/** These paths, and only these, committed on the checkout's HEAD through the repo's own hooks, under the name
 *  `ensureCommitIdentity` set: the commit's sha, or git's words — a hook's refusal among them. One way to commit for
 *  the declaration, a stopped task's kept work (`salvage.ts keep`, R7) and files dropped into a project
 *  (`project-files.ts`), which are kept `force`d: a name the ignore file matches was dropped to be worked on. */
export const commitOnly = async (cwd: string, paths: readonly string[], message: string, o: { readonly force?: true } = {}): Promise<Result<string, string>> => {
  // Only a path still on disk is added: `add` refuses one a staged rename took out of the index, and `commit --only`
  // takes a deletion on its own. None at all adds nothing, never `add -A` with no path, which is every path.
  const present = paths.filter((p) => attempt(() => lstatSync(join(cwd, p))).ok);
  const committed = await tryCatch(async () => {
    if (present.length > 0) await run('git', ['--literal-pathspecs', '-C', cwd, 'add', '-A', ...(o.force === true ? ['-f'] : []), '--', ...present]);
    await run('git', ['--literal-pathspecs', '-C', cwd, 'commit', '-q', '--only', '-m', message, '--', ...paths]);
    return (await run('git', ['-C', cwd, 'rev-parse', 'HEAD'])).stdout.trim();
  });
  return committed.ok ? ok(committed.value) : err(gitSaid(committed.error.message));
};

/** **A repo that grew a test runner after briefy first looked** (T70).
 *
 *  The first task in a folder with nothing detectable used to commit `{"checks": []}` (until row 41, 2026-10-01),
 *  and `/checks write` still does where the person asks. But a declaration is read before detection, so from that
 *  commit on briefy never looked again: the developer added `package.json` with a `test` script, and every task
 *  there was still gated by nothing, the row still read `checks: none`, and full-auto still held every finished task
 *  because nothing mechanical vouched for the diff. The repo had a gate; briefy was reading a note it had written to
 *  itself before the gate existed — and repos that carry one from those days still do.
 *
 *  So an **empty** declaration is re-read against what can be detected now, and where something is found it is
 *  written and committed in the same one move `/checks write` makes. Only the empty one: a declaration with a
 *  check in it is the developer's answer and is never second-guessed, and one that names fewer checks than
 *  briefy can see is a choice — `/checks` is where that conversation happens (pass 4 §2). */
export const refreshChecks = async (cwd: string): Promise<Result<{ readonly sha: string; readonly note: string } | null, string>> => {
  const d = await declaredChecks(cwd, 'HEAD');
  if (d.source !== 'declared' || d.checks.length > 0) return ok(null);
  const found = await detectedIn(cwd, 'HEAD');
  if (found.length === 0) return ok(null);
  // The one write a filing makes in your checkout, so it takes the checkout's own turn — the one a merge takes
  // (`results.ts mergeTask`): a filing no longer waits behind a merge for anything else (front-door E1).
  const committed = await oneAtATime(cwd, () => patchDeclaration(cwd, (kept) => ({ ...kept, checks: found }), 'Declare the checks this repo grew'));
  if (!committed.ok) return committed;
  return ok({ sha: committed.value, note: `${DECLARATION} declared none and this repo now runs ${found.map((c) => c.name).join(' · ')} — declared` });
};

/** The checks the rules compile to (M12.1): "always run X before every commit" is a check, not a sentence. */
export type RuleCheck = DeclaredCheck & { readonly rule: string };

export const ruleChecks = (rules: readonly string[]): readonly RuleCheck[] => rules.flatMap((r) => {
  const c = compileRule(r).check;
  return c === null ? [] : [{ ...c, rule: r }];
});

/** **A check GitHub taught** (row 1, step 5): red CI named a check this repo's local gate was missing, and the
 *  fix named the command that reproduces it here. Added to the declaration and committed, in the same one move
 *  the first task's declaration makes; a name already declared is left as the owner wrote it. */
export const addDeclaredCheck = async (cwd: string, check: DeclaredCheck): Promise<Result<string, string>> => {
  const held = await declaredToGrow(cwd);
  if (!held.ok) return held;
  const d = held.value;
  if (d.checks.some((c) => c.name === check.name)) return ok(`${check.name} is already declared`);
  const committed = await patchDeclaration(cwd, (kept) => ({ ...kept, checks: [...d.checks, check] }), `Declare the check CI taught: ${check.name}`);
  return committed.ok ? ok(`${check.name} (${check.run}) now runs before every PR — ${DECLARATION}`) : committed;
};

/** The declaration as HEAD holds it, to grow — or what to fix first: one that cannot be read is the owner's to fix. */
const declaredToGrow = async (cwd: string): Promise<Result<Declared, string>> => {
  const d = await declaredChecks(cwd, 'HEAD');
  return d.source === 'malformed' ? err(`${d.note} — fix it and commit it`) : ok(d);
};

/** The declaration with one key moved, written and committed on its own (R7): the owner's other keys (`policy`, `ask`,
 *  `merge` …) stay as they are. The sha is the commit it landed in. */
const patchDeclaration = async (cwd: string, patch: (kept: Readonly<Record<string, unknown>>) => Record<string, unknown>, message: string): Promise<Result<string, string>> => {
  const written = await tryCatch(() => writeFile(join(cwd, DECLARATION), `${JSON.stringify(patch(onDisk(cwd)), null, INDENT)}\n`));
  if (!written.ok) return err(written.error.message);
  return commitDeclaration(cwd, message, null);
};

/** The declaration as it stands in the checkout — what a commit of it would hold — or an empty one. */
const onDisk = (cwd: string): Readonly<Record<string, unknown>> => {
  const path = join(cwd, DECLARATION);
  const had = existsSync(path) ? attempt((): unknown => JSON.parse(readFileSync(path, 'utf8'))) : ok({});
  return had.ok && isObject(had.value) ? had.value : {};
};

/** **A rule for the team** (task row 93): `for the team: never merge into master` joins the repo's `ask` list and is
 *  committed on its own, as `/checks write` commits the checks — so everyone who pulls it is held to it, and a worker's
 *  branch cannot loosen it (`declared-ratchet.ts`). A file not there yet is declared with the checks this repo has, the
 *  way `/checks write` would declare them. The sha it landed in, or '' where the team declared it already. */
export const addDeclaredRule = async (cwd: string, line: string): Promise<Result<string, string>> => {
  const listed = onDisk(cwd)['ask'];
  const ask = Array.isArray(listed) ? listed.filter((a): a is string => typeof a === 'string') : [];
  if (ask.includes(line)) return ok('');
  const d = await declaredToGrow(cwd);
  return d.ok ? patchDeclaration(cwd, (kept) => ({ ...kept, checks: Array.isArray(kept['checks']) ? kept['checks'] : d.value.checks, ask: [...ask, line] }), `Declare a rule for the team: ${line}`) : d;
};
