// The tests come first, and a different mind writes them (P10).
//
// The supervisor is meant to be an all-rounder — plan, brief, answer, decide, report — and the one thing an
// all-rounder must never do is grade its own work. This is that principle one step earlier than the reviewer: the
// acceptance tests a task will be judged by are written **before** the builder starts, by a mind that never sees
// the builder's code. The builder is then handed something to make pass that it did not get to choose.
//
// It replaces nothing. The spec has carried a `Tests first:` line since M17 E1 — but that line asked the *builder*
// to write its own tests first, which is one mind marking its own paper a few minutes apart. The line stays, for a
// task the tester could not serve; what changes is that the acceptance lines are already committed on the branch
// before the builder is handed anything.
//
// **A leg, not a task, and not a second worktree.** The item said "its own worktree on the same branch". Two
// checkouts may not hold one branch, and the builder must start *on the tester's commit* — so what the tester
// needs is not a second directory but a session of its own that the builder's session cannot read. That is
// `pool.rotate`: same worktree, fresh session, on the model the role table named. The independence that matters is
// kept whole — the tester never sees the builder's code, because there is none yet (it runs only on a branch that
// is still its base), and the builder never sees the tester's reasoning, because that session is closed first.
import { stopWords } from '../core/words.js';
import type { Mode } from '../core/intent.js';
import { TESTER_OPENING } from '../core/worker-instructions.js';
import { ok, type Result } from '../core/result.js';
import type { Assign, Placement } from './assign.js';
import { board, leg, type Progress, type TaskRunnerOptions } from './legs.js';
import { SHELVED } from './parking.js';
import { asAdapterId, collide, identityOf, splitIdentity } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import { uncommittedWork } from '../workers/worktree.js';
import { daemonGit } from '../workers/daemon-git.js';
import { acceptanceOf, earsLine, parseSpec, runsTests, splitSpec, testsWritten, type Acceptance } from './spec.js';
import { checkLimitMs, declaredChecks, type DeclaredCheck } from './checks.js';
import { testerWrote, testsAddedInSource } from './hollow.js';
import { linesLost } from './base-lines.js';
import { changedIn, command, endsOf, testedRange } from './verify.js';
import { TESTER_LEG } from './spend.js';
import { hostOf, standingRules, type HostEvidence } from './brief.js';
import { projectedProgress } from './task-completion.js';

/** The lines a tester would write tests for — none means this task has no tester leg.
 *
 *  Read off the spec the compiler already wrote: the repo has a runner — `testsFirst` is exactly that fact, set by
 *  `floorSpec` from the declared checks. A repo with no runner has nothing to write a test *in*, so the task skips
 *  the leg. */
export const linesForTester = (brief: string, mode: Mode): readonly Acceptance[] => {
  const spec = mode === 'implement' ? parseSpec(brief) : null;
  return spec?.testsFirst === true ? acceptanceOf(spec) : [];
};

/** What the tester is asked for. Deliberately narrow: it writes tests and commits them, and it is told the one thing
 *  that makes the exercise worth anything — that they must **fail** now. A test written against code that does not
 *  exist and passing anyway asserts nothing, and it is the commonest way a tests-first step turns into theatre.
 *
 *  Two sentences were added by the first drive on real workers (R27, 2026-09-13). The tester read "no
 *  implementation" as "not in the repo" and asked to write one in `/tmp` to check its tests against — a place a
 *  jailed builder can read. And it turned the process lines of the omission list into a test that runs the whole
 *  suite from inside the suite, which then cost the builder four sessions and an edit to the test script. */
/** The tester's first words: a worker, a transcript or a fixture that needs to tell a tester's brief from a
 *  builder's reads it here, in the one spelling (R7). */
export { TESTER_OPENING } from '../core/worker-instructions.js';

/** **The tester's files pass the repo's other checks too** (the owner's plan, 2026-10-14, F6). The builder may not edit
 *  them, so a lint error inside one is a bar no build can clear: on the ladder, h-375b6056 ended in conflict on a test's
 *  `handed!(…)` after its dispute traded the `as` cast lint also bans for it. The declared checks that run no tests —
 *  lint, types — are named to the tester and to its dispute, in this one line. */
export const keptClean = (others: readonly string[]): readonly string[] =>
  others.length === 0 ? [] : ['', `The builder may not touch your files, so they must also pass this repo's other checks as they stand: run ${others.map((c) => `\`${c}\``).join(', ')} and fix what they say about your files before you commit.`];

/** The standing rules a tester's brief carries as the builder's does (`brief.ts standingRules`), after its first words
 *  and before the task, so they stay in the bytes every tester of this daemon shares. A tester commits, as a builder
 *  does. `host`: the machine and jail its lease was given (`brief.ts hostOf`); without one it is told to read them. */
export const testerRules = (host: HostEvidence | undefined): readonly string[] => [...standingRules('implement', host), ''];

/** `others`: the checks its files must also pass (`keptClean`); `host`: as `testerRules` reads it. */
export const testerBrief = (task: string, lines: readonly Acceptance[], runner: string, { others = [], host }: { readonly others?: readonly string[]; readonly host?: HostEvidence } = {}): string =>
  [
    TESTER_OPENING,
    '',
    ...testerRules(host),
    `The task: ${task}`,
    '',
    'You will not write the implementation and you will never see it. Another worker builds against what you',
    'commit here, and it may not edit your files. Write the tests the way this repo already writes tests,',
    'in test files of their own — never inside a source file (a Rust `mod tests`: use `tests/`), which the builder',
    'has to edit, so the file could not be held whole.',
    '',
    'One test for each of these, named so a failure says which line it broke:',
    ...lines.map((a) => `- ${earsLine(a)}`),
    '',
    `Every one of them must **fail** right now, for the right reason — run \`${runner}\` and see them`,
    'fail before you report. A test that passes before the work is done asserts nothing.',
    ...keptClean(others),
    '',
    'Test what the code does. A line about the process — that the work is committed, that the whole suite passes,',
    'that a docs line exists — is checked after the build, not by a test: skip it, and never run the suite from a test.',
    '',
    'Test what a reader relies on — a returned value, a field, a line — never a whole file’s bytes: a test that',
    'pins a file byte for byte is a copy of that file, and it fails on the day someone reflows a paragraph.',
    '',
    'Save the test files and report; Briefy commits them. Change nothing else: no configuration, no dependencies, and no implementation anywhere —',
    'not in this repo and not as a scratch copy elsewhere to check your tests. Failing for the right reason is the check.',
    'Write the expected values yourself; never commit a snapshot your own run recorded, which is the missing code’s output.',
  ].join('\n');

/** What the builder is told on top of its brief, in the segment that already means "what the worker before you
 *  left": the tests exist, where they are, and that they are not its to change — nor the scripts that run them.
 *  Said up front, because finding that out from a rejection costs a whole leg.
 *
 *  `red` is what the tests did at the tester's tip: failing, already passing, or not known here — a builder that
 *  arrives later is told from the row, which keeps the tests and not what they did (§25.79 row 7). */
export const builderNote = (files: readonly string[], red: boolean | null = true): string => {
  // Whole files, a case added to one included (`verify.ts` `editedSince`): said here, or a builder that puts its own
  // case beside theirs learns it from a rejection.
  const guarded = 'You may not edit, rename or delete those files — not even to add a case — nor change the package scripts that run them; the verifier rejects the report if you do.';
  if (red === false) return `A different worker has already committed acceptance tests for this task: ${files.join(', ')} — but they already pass without your change, so they do not test it. ${guarded} Write tests of your own first, failing, in files of your own, for what the task changes.`;
  return `A different worker has already committed this task's acceptance tests${red === true ? ', failing' : ' before the build'}: ${files.join(', ')}. Make them pass. ${guarded} Put any tests of your own in files of your own.`;
};

/** What the builder is told about tests the tester committed inside a source file (a Rust `mod tests`, an in-source
 *  suite) despite being asked not to. The builder must edit that file, so it is not held whole (`hollow.ts`
 *  `testerWrote`) — but each case is held as written (`verify.ts` `asWritten`, strays row 4 C), and the note says
 *  exactly that: the builder that learns it from a rejection has spent a leg on it. */
export const inSourceNote = (files: readonly string[]): string =>
  `A different worker has already committed this task's acceptance tests inside ${files.join(', ')}, which you must edit: the rest of the file is yours, but each of those tests is held as written — make them pass, and do not delete, weaken, skip or rewrite one; the verifier rejects the report if you do. Put any tests of your own in files of your own.`;

/** What the builder is told about tests the tester wrote and never committed (§25.79 row 6) — a pre-commit hook
 *  that runs the suite refuses exactly the failing commit a tester is asked for. They are **named, not stashed**:
 *  a worktree's stash is the repository's one `refs/stash`, the developer's own list, and removing them would
 *  throw away the only tests another mind wrote. Handed over as what they are — in the tree, unguarded. */
export const leftoverNote = (files: readonly string[]): string =>
  `A different worker wrote tests for this task but did not commit them: ${files.join(', ')}. They are in the working tree, uncommitted and not guarded — read them, make them pass, fix one only if it is wrong, and report them with your work. Write any further tests first, failing.`;

/** Who writes the tests: the role table's own answer, asked against the builder (`roles.ts` `independent`), so
 *  tester-vs-writer is decided by the rule that already decides reviewer-vs-writer and by no second opinion. */
export const testerFor = (assign: Pick<Assign, 'roles'>, builder: Placement, o: { readonly small?: boolean } = {}): Placement | null => {
  const row = assign.roles(builder.model === null ? builder.adapter : `${builder.adapter}:${builder.model}`, { cheapTester: o.small === true }).find((r) => r.role === 'tester');
  const id = splitIdentity(row?.model ?? '');
  const adapter = asAdapterId(id.adapter);
  return adapter === null ? null : { adapter, model: id.model === '' ? null : id.model };
};

export type TesterInput = {
  /** The task as `begin` left it: on the builder's lease, which is what the tester must differ from and what the
   *  task goes back to — the lease, not the ranking's placement, because a spare can carry the model the lease has. */
  readonly p: Progress;
  /** Whether this attempt cut the task's branch. Only a branch nobody has built on gets a tester: a resume, a
   *  re-placement and a second adapter after a no-start all arrive on a branch that may already hold the build —
   *  committed, or uncommitted in a kept checkout whose HEAD is still its base — and a tester then would read the
   *  very code it must never see. */
  readonly fresh: boolean;
  /** The runner's record of the worker a kill and `^A a` reach: the tester's, while it writes. */
  readonly hold: (lease: Leased) => void;
  /** The tasks whose tester is writing, which the runner reads to hold a message, a pause or a switch back from it.
   *  A task is in it only once a tester is due — never for the moment it takes to find out that none is. */
  readonly testing: Set<string>;
  /** Why the task was stopped while the tester wrote, if it was. */
  readonly stopped: () => string | undefined;
  /** A tester parked on a long wait comes back on its own session with the answer (P15, `parking.ts`). */
  readonly parked: (p: Progress) => Promise<Result<{ readonly p: Progress; readonly input: string }, string> | null>;
};

/** The task, on the builder's session — or the reason it must end here instead. */
export type Tested = { readonly p: Progress; readonly stop: string | null };

/** The checkout's HEAD, read through Briefy's own record of its git dir (§1.51): the leg that just ended could write
 *  the checkout's `.git`, and a tip read through it is whatever repo the tester named — as the user, unjailed. */
const headOf = async (cwd: string): Promise<string> => {
  const head = await daemonGit(cwd, ['rev-parse', 'HEAD']);
  return head.ok ? head.value : '';
};

export const placementOf = (lease: Leased): Placement => ({ adapter: lease.adapter, model: lease.model });

/** Same worktree, a fresh session on the placement named — model and all, `null` included — said the way every
 *  rotation is said (R29), and the session's own tells forgotten, or the builder's first served model would read as
 *  a mismatch against the tester's. A model of none is written as none, or the row would keep the tester's. */
export const handTo = async (o: TaskRunnerOptions, i: Pick<TesterInput, 'hold'>, p: Progress, on: { readonly to: Placement; readonly role: string }): Promise<Result<Progress, string>> => {
  const { to, role } = on;
  const next = await o.pool.rotate(p.lease, to.adapter, to.model);
  if (!next.ok) return next;
  o.bus.emit({ type: 'worker.rotated', taskId: p.taskId, from: p.lease.worker.id, to: next.value.worker.id, contextTokens: 0 });
  board(o, p.taskId, { workerId: next.value.worker.id, adapter: next.value.adapter, model: next.value.model ?? '' });
  p.watch.rotated();
  i.hold(next.value);
  // The role travels with the session, so every ledger row the leg writes says whose the money is (row 6): the
  // tester's `$0.78` and the builder's `$0.24` were one column apart in the store and one number on the screen.
  return ok({ ...p, lease: next.value, role });
};

/** What the tester left: the test files it committed, the source files it committed tests inside, and what it wrote
 *  and did not commit. `stop`: its park was shelved on a card nobody answered, and the task pauses there (S57). */
type Written = { readonly p: Progress; readonly files: readonly string[]; readonly inSource: readonly string[]; readonly left: readonly string[]; readonly stop?: string };

/** Porcelain v1 puts two status letters and a space before the path. */
const PORCELAIN_PATH = 3;
/** …and quotes a path with a space in it: the name a person reads is the one inside. */
const unquoted = (path: string): string => (path.length > 1 && path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path);

/** The paths `git status` names in the checkout, harness files excluded — the reading a reclaim keeps a checkout on. */
const leftIn = async (path: string): Promise<readonly string[]> => {
  const r = await uncommittedWork(path);
  return r.ok ? r.value.split('\n').filter((l) => l.trim() !== '').map((l) => unquoted(l.slice(PORCELAIN_PATH).split(' -> ').at(-1) ?? l)) : [];
};

/** The tester's legs, to the session the last of them ended on. A tester waiting on a card long enough gives its
 *  process back like any worker, and its leg is not over for it: it comes back on its own session with the answer,
 *  rather than being handed to the builder mid-write with its question unanswered (R20 review, M1, P15) — and where
 *  nobody answered that card, it is not handed over either: the task pauses on it, to ask again (`stop`, S57). */
const legsOf = async (o: TaskRunnerOptions, i: TesterInput, p: Progress, brief: string): Promise<{ readonly on: Progress; readonly stop?: string }> => {
  let on = p;
  let input = brief;
  for (;;) {
    on = (await leg(o, on, { input, onAlert: () => undefined })).on;
    const back = await i.parked(on);
    if (back?.ok !== true) return back?.error === SHELVED ? { on, stop: SHELVED } : { on };
    ({ p: on, input } = back.value);
    i.hold(on.lease);
  }
};

/** The tester writes, and git — not its report — says what it committed. Any commit at all moves where the builder
 *  is judged from, even one that changed no file: a builder must commit on top of the tester, never be credited
 *  with the tester's commit as its own.
 *
 *  **The leg is not billed to the builder's runaway budget.** The watch's leg cap and token budget bound the build;
 *  counting the tester's leg there killed a live task at 3,081,175 tokens whose builder alone had spent 2,647,319
 *  (R27, 2026-09-13). What the tester cost is on the ledger and the row like any other leg's. */
const write = async (o: TaskRunnerOptions, i: TesterInput, p: Progress, { lines, runners, others }: Writing): Promise<Written> => {
  const { path, base } = p.lease.worktree;
  const ran = await legsOf(o, i, p, testerBrief(splitSpec(p.line).line, lines, runners[0] ?? '', { others, host: hostOf(p.lease) }));
  const { on } = ran;
  if (ran.stop !== undefined) return { p: on, files: [], inSource: [], left: [], stop: ran.stop };
  const tip = await headOf(path);
  if (tip === '' || tip === base) return { p: on, files: [], inSource: [], left: await leftIn(path) };
  const committed = (await changedIn(path, testedRange(base, tip))) ?? [];
  const bent = await linesLost(path, testedRange(base, tip), testerWrote(committed));
  if (bent.length > 0) return notTaken(o, on, bent);
  board(o, p.taskId, { tested: testedRange(base, tip) });
  return { p: on, files: testerWrote(committed), inSource: await testsAddedInSource(path, base, tip, committed), left: await leftIn(path) };
};

/** **A tester's commit that changed a test already there is not taken** (`base-lines.ts`): undone whole — no build
 *  exists yet, so nothing but the tester's own is lost — and the task goes on as when a tester committed nothing. */
const notTaken = async (o: TaskRunnerOptions, p: Progress, bent: readonly string[]): Promise<Written> => {
  say(o, p.taskId, `tester: its commit changed tests already in the repo (${bent.join(' · ')}) — not taken`);
  await daemonGit(p.lease.worktree.path, ['reset', '--hard', p.lease.worktree.base]);
  return { p, files: [], inSource: [], left: await leftIn(p.lease.worktree.path) };
};

/** What the tests did at the tester's tip, with no build: failed, or passed and bind nothing new. */
type Proof = { readonly red: boolean; readonly evidence: string };

/** **The tester's tests must fail before the build** (§25.79 row 3). Each command that runs this repo's tests
 *  (`runnersFor`), once, at the tester's own tip, jailed and run exactly as the verifier runs it (`command`, R7),
 *  stopping at the first that fails. Null when the repo names no such command: no run, no claim either way.
 *
 *  **The runner, never any acceptance command** (R20 review of this change). An expanded spec puts checks such as
 *  `node -e …` or a `curl | grep` behind a line, and those fail on unbuilt code whatever the tests assert — so a
 *  vacuous test read as red, the builder was told "failing", and the digest said so.
 *
 *  **Here, not in the verifier**, because this is the one moment the tester's tip *is* the checkout: by the time the
 *  verifier runs, HEAD is the build, and asking there would take a second checkout of the tip — its dependencies
 *  and all — for a fact that is free now. Nothing else is watching the tree yet: the progress watch starts after
 *  this leg, so a red run here is never read as a task going backwards.
 *
 *  **What red means**: at least one acceptance command fails with the tester's tests in place and no
 *  implementation. It does not prove the failure is the tests' own — a suite already red at the base reads red —
 *  and that half is the builder's to meet, since the verifier runs the same commands at the end. What it does prove
 *  is the thing a vacuous test cannot survive: `assert.ok(true)` passes here, and is said.
 *
 *  **What green does**: it is said on the row, recorded as binding nothing, and the builder is told the tests do not
 *  test its change and to write failing ones of its own; the tests stay guarded, because deleting a passing test
 *  still moves the bar. The tester is **never sent back** to make them red: a tester pushed to fail an honest test is
 *  being pushed to assert something false, and the builder would then have to break correct code to pass it. */
const proved = async (p: Progress, runners: readonly string[]): Promise<Proof | null> => {
  if (runners.length === 0) return null;
  // Each in the time its repo gives the check that runs it (`checks.ts minutes`).
  const declared = (await declaredChecks(p.lease.worktree.path, p.lease.worktree.base)).checks;
  for (const check of runners) {
    const c = await command(p.lease.worktree.path, check, p.lease.jail.forChecks().wrap('/bin/sh', ['-c', check]), { ms: checkLimitMs(declared.find((d) => d.run === check) ?? {}) });
    if (!c.ok) return { red: true, evidence: c.evidence };
  }
  return { red: false, evidence: `${runners.join(' · ')} passed with the tests in place and no build` };
};

/** The commands that run this repo's tests: the declared checks that do — the one reading of "runs tests" the spec
 *  already makes (R7). Never a line's own: a line names no command any more (`spec.ts`). */
export const runnersIn = (declared: readonly DeclaredCheck[]): readonly string[] => [...new Set(declared.filter(runsTests).map((c) => c.run))];

/** The declared checks that run no tests (lint, types): the ones the tester's files must pass as they are (F6). */
export const othersIn = (declared: readonly DeclaredCheck[]): readonly string[] => [...new Set(declared.filter((c) => !runsTests(c)).map((c) => c.run))];

/** This task's test runners and its other checks, from one reading of what the repo declares at the task's base. */
const checksFor = async (p: Progress): Promise<Pick<Writing, 'runners' | 'others'>> => {
  const { checks } = await declaredChecks(p.lease.worktree.path, p.lease.worktree.base);
  return { runners: runnersIn(checks), others: othersIn(checks) };
};

export const say = (o: TaskRunnerOptions, taskId: string, detail: string): void => {
  o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail });
};

/** The row's sentence and the builder's note for what the tester left — one reading of it, so the two never say
 *  different things about the same tests. `null` for the note: nothing was left, and the spec's own tests-first line
 *  already asks the builder to write its own. */
export const toldOf = (w: Omit<Written, 'p'>, proof: Proof | null): { readonly row: string; readonly note: string | null } => {
  const committed = w.files.length + w.inSource.length;
  if (committed === 0 && w.left.length > 0) return { row: `tester: committed nothing — ${w.left.join(', ')} left uncommitted and unguarded, handed to the builder`, note: leftoverNote(w.left) };
  if (committed === 0) return { row: 'tester: no test file was committed — the builder writes its own tests first', note: null };
  // Each kind the tester left is said, and only test files are called guarded.
  const said = [
    w.files.length === 0 ? null : { row: `${w.files.join(', ')} ${committedSaid(proof)}`, note: builderNote(w.files, proof?.red ?? null) },
    w.inSource.length === 0 ? null : { row: `tests inside ${w.inSource.join(', ')}, which the builder must edit — each case held as written, not the file`, note: inSourceNote(w.inSource) },
    w.left.length === 0 ? null : { row: `${w.left.join(', ')} left uncommitted, unguarded`, note: leftoverNote(w.left) },
  ].filter((part) => part !== null);
  return { row: `tester: ${said.map((part) => part.row).join(' · ')}`, note: said.map((part) => part.note).join(' ') };
};

/** What the row says of committed tests, by what they did at the tester's tip. */
const committedSaid = (proof: Proof | null): string => {
  if (proof === null) return 'committed — the builder may not edit them';
  return proof.red ? 'committed, failing — the builder may not edit them' : 'committed, but they already pass before the build — they bind nothing new';
};

/** Back to the builder once the tester has written, on the commit it left, and told — in the spec's own tests-first
 *  line, which every brief of this run carries — what it may not touch. Never left on the tester's session, which
 *  was chosen for being unlike the mind that now has to build. The proof is recorded before the hand-back, so the
 *  digest has it whatever the builder then does (R29). */
const handBack = async (o: TaskRunnerOptions, i: TesterInput, writing: Writing, w: Written): Promise<Tested> => {
  const proof = w.files.length === 0 ? null : await proved(w.p, writing.runners);
  if (proof !== null) o.bus.emit({ type: 'task.tested', taskId: i.p.taskId, by: identityOf(w.p.lease.adapter, w.p.lease.model), files: [...w.files], red: proof.red, evidence: proof.evidence, independent: !oneMind(placementOf(i.p.lease), writing.tester) });
  // The run can take as long as the suite does: a kill that landed in it ends the task here, not a leg later.
  const stopped = i.stopped();
  if (stopped !== undefined) return { p: w.p, stop: stopWords(stopped, `killed by you: ${stopped}`) };
  const told = toldOf(w, proof);
  say(o, i.p.taskId, told.row);
  const back = await handTo(o, i, w.p, { to: placementOf(i.p.lease), role: i.p.role });
  if (!back.ok) return { p: w.p, stop: `tester: could not hand the task back — ${back.error}` };
  const note = told.note;
  return { p: note === null ? back.value : projectedProgress(o.store, back.value, (brief) => testsWritten(brief, note)), stop: null };
};

/** **One model grading itself is said, never passed over** (§25.79 row 2): a family with one model puts the tester on
 *  the builder's own, and the tests are then that model writing the bar it is about to clear. Only when both models
 *  are known alike: a bare adapter beside a named model is not evidence either way.
 *
 *  **Said, and recorded — not refused** (R20 pass 8, filed: "different model is not enforced per task"). The leg
 *  still runs, for three reasons. Enforcing it means crossing to another vendor, which is crossed only by the
 *  owner's choice (`roles.ts`), or skipping the leg, which decides which tasks get a tester — the owner's open
 *  question. And what the leg buys does not depend on the model: the bar is fixed before any code exists, in a
 *  session the builder never reads, and the guard holds it; only the second reading of the spec is lost. The review
 *  already stands on the same ground — on one model it still reads, says so, and vouches for nothing
 *  (`disposition.ts`). What is not allowed is the claim: `task.tested` carries `independent`, and no sentence
 *  downstream calls these tests a second mind. */
const oneMind = (builder: Placement, tester: Placement): boolean =>
  (builder.model === null) === (tester.model === null) && collide(identityOf(builder.adapter, builder.model), identityOf(tester.adapter, tester.model));

const sameMind = (o: TaskRunnerOptions, taskId: string, builder: Placement, tester: Placement): void => {
  if (!oneMind(builder, tester)) return;
  o.bus.emit({ type: 'task.alert', taskId, kind: 'model-mismatch', detail: `tester on ${identityOf(tester.adapter, tester.model)}, the model that builds it — these tests are not independent; /role tester <adapter:model> names another` });
};

/** The tester this task gets, the lines it writes from, and the commands that run them — or none. */
type Writing = { readonly tester: Placement; readonly lines: readonly Acceptance[]; readonly runners: readonly string[]; readonly others: readonly string[] };

/** **The owner's `/tests` word decides, not the dial** (task row 60): it was read when the spec was compiled, and a
 *  spec with no `Tests first:` line — `/tests off`, or `auto` on a task that is not large — has no lines for a tester,
 *  so no leg runs and the builder is never told to write tests. The declared checks still gate the report. */
const due = async (o: TaskRunnerOptions, i: TesterInput): Promise<Writing | null> => {
  const lines = i.fresh ? linesForTester(i.p.line, i.p.mode) : [];
  const tester = lines.length === 0 ? null : testerFor(o.assign, placementOf(i.p.lease), { small: parseSpec(i.p.line)?.size === 'small' });
  return tester === null || (await headOf(i.p.lease.worktree.path)) !== i.p.lease.worktree.base ? null : { tester, lines, ...(await checksFor(i.p)) };
};

/** Over to the tester, write, and back — with a kill read once its session exists and again once it has written. */
const testerLeg = async (o: TaskRunnerOptions, i: TesterInput, writing: Writing): Promise<Tested> => {
  const { tester, lines } = writing;
  say(o, i.p.taskId, `tester: ${String(lines.length)} acceptance test${lines.length === 1 ? '' : 's'} on ${tester.model ?? tester.adapter}, before the build`);
  sameMind(o, i.p.taskId, placementOf(i.p.lease), tester);
  // A rotation refuses before it closes anything, so a tester that cannot start leaves the builder's session whole.
  const onTester = await handTo(o, i, i.p, { to: tester, role: TESTER_LEG });
  if (!onTester.ok) {
    say(o, i.p.taskId, `tester: could not start (${onTester.error}) — the builder writes its own tests first`);
    return { p: i.p, stop: null };
  }
  const wrote = i.stopped() === undefined ? await write(o, i, onTester.value, writing) : { p: onTester.value, files: [], inSource: [], left: [] };
  const stopped = i.stopped();
  if (stopped !== undefined) return { p: wrote.p, stop: stopWords(stopped, `killed by you: ${stopped}`) };
  return wrote.stop === undefined ? handBack(o, i, writing, wrote) : { p: wrote.p, stop: wrote.stop };
};

/** **A builder that arrives on tests already written is told about them** (§25.79 row 7) — a resume, a second
 *  adapter after a no-start, a checkout cut again. The note rode the first run's spec line and never the row's
 *  brief, so every later builder met the tests first as a rejection. Read off the row's range, which is git's own
 *  answer to which files they are; what they did at the tip is not kept there, so the note claims neither. The
 *  tests the tester wrote inside a source file are read off the same range and said in the same words as to the
 *  first builder (`toldOf`, strays note): told only of the test files, a later builder met those as a rejection. */
const alreadyTested = async (o: TaskRunnerOptions, p: Progress): Promise<Progress> => {
  const rows = o.store.tasks();
  const tested = (rows.ok ? rows.value.find((r) => r.id === p.taskId)?.tested : null) ?? '';
  const { path } = p.lease.worktree;
  const committed = tested === '' ? [] : ((await changedIn(path, tested)) ?? []);
  const { from, to } = endsOf(tested);
  const inSource = committed.length === 0 ? [] : await testsAddedInSource(path, from, to, committed);
  const { note } = toldOf({ files: testerWrote(committed), inSource, left: [] }, null);
  return note === null ? p : projectedProgress(o.store, p, (brief) => testsWritten(brief, note));
};

/** **The tester's leg, or nothing at all** — and a failure in it is never the task's failure.
 *
 *  A tester that could not start or committed nothing leaves the task as it would have been without one — refusing
 *  to build because the tests could not be written turns a second opinion into a single point of failure — but it
 *  says so, because a task that quietly built without its tests would otherwise read as tested. */
export const testedFirst = async (o: TaskRunnerOptions, i: TesterInput): Promise<Tested> => {
  const writing = await due(o, i);
  if (writing === null) return { p: await alreadyTested(o, i.p), stop: null };
  i.testing.add(i.p.taskId);
  return testerLeg(o, i, writing).finally(() => i.testing.delete(i.p.taskId));
};
