import { protectedBriefScope } from './goal-requirements.js';
// One line in → full brief out (R14, §7): the project card, what recall finds for this line, the siblings, the
// handoff and the task itself, knapsacked into the R14 caps. Deterministic: the same line and the same memory
// give the same bytes.
// The compiled rules and the feedback are deliberately NOT here: `rules-files.ts` writes them into the worktree
// at spawn (and again when a warm slot is claimed), every worker reads its own copy, and carrying them here too
// paid for the same bytes twice on every task. The brief names the file instead — E2 proves they never come
// back, E2c proves the file is now the propagation path, E3 proves a rotation keeps it.
// The project card stays, on the owner's word alone: cutting it was measured, not assumed. E19 first read 1
// exploratory call before the first edit with the card in the prompt against 5 with it only in the file
// (2026-08-27, one sample per arm). The ablation of 2026-09-21 (T28, three runs per arm, the tester's leg first)
// read 2.0 (0–4) with the whole brief against 1.0 (0–2) without the card, 2.3 without the task rules, 3.0 without
// the siblings, 3.0 (0–6) without the handoff — every gap inside the full brief's own spread, so E19 names all four
// dead weight on its fixture and moves no cap: `core/budgets.ts BRIEF` changes only as a decision of the owner's.
import { assembleBrief, OWNERS_SEGMENT, REVIEW_SEGMENT, type Assembled, type SegmentSpec } from '../core/brief.js';
import { BRIEF, WORKER } from '../core/budgets.js';
import type { Intent, Mode } from '../core/intent.js';
import { approxTokens, CHARS_PER_TOKEN, contentWords } from '../core/tokens.js';
import { cited, compileMemory } from '../memory/compile.js';
import { recallInContext, taskMemoryContext, type Store } from '../memory/store.js';
import { memoryGoalOf, type MemoryContext } from '../memory/store-memories.js';
import { forRepo } from '../memory/store-repo.js';
import { readersSpec, specAndReview, splitSpec } from './spec.js';
import { ownersWord } from './answers.js';
import { JAILED } from '../workers/jail-backend.js';
import type { JailBackend, Net } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';

/** Every worker runs in its own checkout; a brief that names another path would send it out of the sandbox. And any
 *  server it starts listens on the one port the task was given (`workers/env.ts freePort`): a worker served its build
 *  on 5000, which macOS AirPlay holds, and read AirTunes' 403 as its own (#74, 2026-09-16). Said as `$PORT`, so the
 *  bytes are the same for every task and stay in front of the cache key (M17 E6). */
/** "Commit where HEAD is": a checkout may be detached on purpose — Briefy moves the task's branch to its commits — and a
 *  worker told "your own branch" checked one out by name, and its merge commit was refused (proof run 10, 2026-09-26). */
const WORKTREE_RULE = 'Work only inside the current directory: it is your own git worktree. Never cd elsewhere, never touch other checkouts. Keep HEAD where it is, even when detached. Briefy commits your work when you report and moves your branch to it; never check out, create or switch a branch. Any server you start listens on $PORT, the free port this task was given — never a port of your own choosing.';
/** A reviewer reads the same checkout; telling it to commit there would contradict its own contract (A3). Nor does it
 *  run the checks again: the verifier already ran them on this tree, and a pass there is kept for it (`receipts.ts`).
 *  "Run its checks" made the review one more pass over the same tree (owner, 2026-10-20). */
const REVIEW_RULE = 'Work only inside the current directory: it is a checkout of the branch you are reviewing. Read it, change nothing and commit nothing. Briefy already ran its checks on this tree: never run them again; run one test only to prove a finding.';
/** Where the rules and the feedback are: one file per vendor name in this worktree. A worker whose harness
 *  loads its own rules file already has them, and is not told this (`Capability.rulesLoaded`): on the 16 November bench
 *  all 8 plan-CLI workers, told it, read AGENTS.md in their first call though their CLI had loaded the same rules under
 *  its own file name. The one whose harness does not opens this. Byte-stable, so the propagation eval can match it. */
export const RULES_REFERENCE =
  'Your rules and the feedback you were given before are in AGENTS.md in this directory: it is the authority on how to work here. Read it before you start unless it is already in front of you.';
/** **Independent calls in one turn** (harness research round 5; on by default since task row 62, 2026-10-04). A worker's
 *  time is the model's, not its tools' (13.7 h against 3.5 h over 378 sessions), yet Opus 5.5 put two calls in one turn
 *  in only 16 % of its turns, and a session's first quarter is reads before any edit. On the owner's 61 real worker
 *  sessions the first edit came after a median 4 turns and 37 s, 2 of those turns a single call, in a median session of
 *  258 s: a turn is ~9 s there, so folding those two is a ceiling of ~10-18 s a task — and the rule is house-rule bytes,
 *  the same for every task, so it costs no task its prompt cache.
 *  It still read as optional: in #428's session 46 of 56 API calls carried one tool call (operator's research,
 *  2026-10-16). So it names searches as well as reads, says it with an example, and two lines join it on the same
 *  switch — a narrow range instead of a whole file, and the checks in one command, every one of them still run.
 *  S180 adds the fourth beside them: a file is edited with the editor tool, never rewritten through a shell script.
 *
 *  **Off by default since 4 December 2026** (owner: "our harness is running on top of the model, so it can't take
 *  more time or more tokens"). On that day's race, 8 hard tasks on Opus 5.5 medium with the same model on both arms,
 *  Briefy's workers under these four lines made 163 editor calls where the plain CLI made 4 (it edits in a few
 *  batched shell steps), 198 model requests against 120, 211k output tokens against 73k and 2,547 s of worker time
 *  against 944 s: the rules meant to save turns cost them. A worker now works as its own CLI does.
 *  `BRIEFY_ONE_TURN=1` puts them back, for the bench arm that measures them (E162). */
const ONE_TURN_RULES = [
  'Calls that do not depend on each other go in one turn, as several tool calls in one message: every search, grep and read you already know you need. Example: read src/a.ts, read src/a.test.ts and grep for the symbol together — one turn, not three.',
  'Read narrow ranges: on a large file, grep for the line first, then read only the lines around it (offset and limit), never the whole file to find one function.',
  'Group checks into one command, joined with `;` so a failing check skips none of the others. Example: `<test the touched file>; <typecheck>; <lint the touched files>` in one shell call. Batch every check; never drop one to save a call.',
  'Edit files with the editor tool, never by rewriting them through a shell script (sed, awk, a heredoc or a one-off script).',
];
const oneTurn = (): readonly string[] => (process.env['BRIEFY_ONE_TURN'] === '1' ? ONE_TURN_RULES : []);
/** S179 stands beside S180 but off its switch: a safety rule, not a bench arm, so every brief carries it. The jail
 *  never shows a login, key, token or keychain (owner's proof, 2026-10-17; `workers/jail.test.ts` pins the keychain),
 *  yet #544's worker probed its agent's login files to learn whether a stand could log in, and the taint guard parked it. */
const SECRETS_RULE =
  'Logins, keys, tokens and the keychain are never visible inside the jail: never probe for one, not even to see whether it exists. Work that needs a logged-in CLI or a real account uses a stand-in, or reports that part as host-only.';
/** **The worker habits that survived their re-check**, standing beside S179 and off the one-turn switch for the same
 *  reason: each is a fault reviews kept finding, not a bench arm — a suite rerun for a file that was green alone, a
 *  question the log already answered, a command added and never once run, an assertion that could not fail. Every mode
 *  reads them: a reviewer is the one who rejects the padding and the unrun command. Commit style is not here: it is
 *  read off the repo's own history into the rules file's Committing section (`rules-files.ts`, `subject-style.ts`). */
const HABIT_RULES = [
  'A failure that passes when its file runs alone is load or order, not the change: report both runs, and never rerun the whole suite for it.',
  'Before asking anyone, look: the code, `git log`, AGENTS.md, the card and the logs. Ask only what they cannot answer, and say what you checked.',
  'A command, script or flag that is added gets run: run it once and quote the tail of its output — imported or listed is not run.',
  'Every assertion added must fail if the behaviour it names breaks. Reject padding: no `expect(true)`, no assertion on a constant or on a value the test just built, no `toBeDefined` in place of the value.',
  'Worker research, plans, handoffs, deferrals and evidence belong in reports or follow-up tasks; preserve removed records there. Requested product docs/assets belong in the repo.',
];
/** **Checks run once per change** (owner, 2026-10-20): the worker ran its checks, then the verifier ran the same ones
 *  on the same tree, then the review again — about half of all task time (worker checks 43 h and verifier 35 h of
 *  161 h over 8 days). The verifier is the one full pass, and a check that passed on the exact tree is not run again
 *  (`receipts.ts`), so a worker runs only what its change touches. A committer's: a reviewer has `REVIEW_RULE`.
 *  Its last lines are the one ask that gets a repo its checks: Briefy guesses none, so the worker declares one where
 *  none proves its change, and that branch's declaration runs as its gate (`checks.ts broughtAt`, `addedAt`). */
const ONCE_RULE = 'Checks run once per change: while fixing, run only your touched files’ tests, the typecheck and lint on those files, never the whole suite, a gate or an eval your task does not name. Briefy’s verifier is the one full pass on your commit, and a check passed on that exact tree is never run again. Briefy runs exactly the checks .briefy.json declares at your base. Where none proves this change, add one to its "checks" as {"name","run"} (for a test runner that takes files, also "scoped" with {tests}), in a form that never changes files, and run it once. Never change or remove a check already there.';
/** Save each finished part on disk so a hand-over or interrupted turn retains it.
 *  Not a reviewer's: it commits nothing (`REVIEW_RULE`). */
const GREEN_RULE = 'Keep each finished part on disk before any slow step. Briefy retains your worktree across a checkpoint or interruption and commits your changes when you report; you do not need to run git add or git commit.';

/** **What the worker's machine is**, read by the daemon off the host it runs on and the jail this lease was given
 *  (`legs.ts briefFor`), never assumed: a worker that wrote GNU flags on macOS, or an unquoted glob in zsh, spent turns
 *  on the shell's error rather than the task. The same for every task of this daemon in this mode, so it stays in the
 *  cached front. */
export type HostEvidence = { readonly platform: NodeJS.Platform; readonly shell: string; readonly jail: JailBackend; readonly net: Net };
/** Without a reading — a bench arm, an eval — the worker is told to take one, never told a machine. */
const UNREAD_HOST = 'This brief carries no reading of the host: before relying on a tool’s flags, run `uname -s` and `echo $SHELL`, and write for what they say.';
const MACHINES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'This host is macOS, with BSD tools: `sed -i` needs a suffix argument (`sed -i \'\'`), `grep` has no `-P`, `date` no `-d`, and `timeout` may be missing.',
  linux: 'This host is Linux, with GNU tools: `sed -i`, `grep -P`, `date -d` and `timeout` behave as GNU documents them.',
};
const SHELLS: Readonly<Record<string, string>> = {
  zsh: 'Your shell is zsh: an unmatched glob is an error, so quote a glob meant for a tool (`--include=\'*.ts\'`).',
  bash: 'Your shell is bash: quote a glob or a variable meant for a tool.',
};
/** A shell is a file name; anything else in `SHELL` is not a reading to repeat to the worker. */
const SHELL_NAME = /^[\w.+-]+$/u;
const shellSaid = (shell: string): string => {
  const name = shell.split('/').pop() ?? '';
  if (!SHELL_NAME.test(name)) return 'No shell is named here: write POSIX sh.';
  return SHELLS[name] ?? `Your shell is ${name}: quote a glob or a variable meant for a tool, and check its syntax before relying on bash's.`;
};
const NETS: Readonly<Record<Net, string>> = {
  none: 'It has no network: never install or fetch, use what the checkout already has.',
  local: 'Its network reaches localhost only: never install or fetch.',
  loopback: 'Its network reaches loopback only: never install or fetch.',
  https: 'Its network is https out and loopback.',
  proxied: 'Its network is https out through the daemon’s proxy, and loopback.',
};
/** Seatbelt's own limit, measured (S168): macOS refuses a sandbox started inside one, so a check that starts its own
 *  reads as having run nothing. */
const NESTED: Partial<Record<JailBackend, string>> = { seatbelt: ' macOS refuses a sandbox nested inside it, so a check that starts one cannot run here.' };
/** The mark and the expected outputs: a check the jail cannot run is the jail's, said as host-only — never a reason to
 *  clear the mark that lets the suite skip it, or to rewrite what the check expects to what the jail produced. */
const jailSaid = (jail: JailBackend, net: Net): string =>
  jail === 'off'
    ? `This worker runs unconfined: the jail is off. ${NETS[net]}`
    : `You run inside the ${jail} jail, marked ${JAILED}=${jail}: never unset or override that mark — checks read it to skip host-only cases.${NESTED[jail] ?? ''} Report a check the jail cannot run as host-only; never rewrite an expected output to what the jail produced. ${NETS[net]}`;
const hostRules = (h: HostEvidence | undefined): readonly string[] =>
  h === undefined ? [UNREAD_HOST] : [jailSaid(h.jail, h.net), `${MACHINES[h.platform] ?? `This host is ${h.platform}: check a tool’s flags before relying on them.`} ${shellSaid(h.shell)}`];
/** The machine this lease's worker runs on: the daemon's own platform and the shell it hands on (`workers/env.ts` keeps
 *  `SHELL`), and the jail the pool wrapped it in — read here, so the brief tells no worker a machine it is not on. */
export const hostOf = (lease: Pick<Leased, 'jail'>): HostEvidence => ({ platform: process.platform, shell: process.env['SHELL'] ?? '', jail: lease.jail.backend, net: lease.jail.net });

/** What the other live tasks are doing, for the legacy brief's sibling segment (pain 5). */
export const siblingsOf = (store: Store, taskId: string): string[] => {
  const rows = store.tasks();
  if (!rows.ok) return [];
  return rows.value
    .filter((r) => r.id !== taskId && (r.state === 'running' || r.state === 'blocked' || r.state === 'verifying'))
    .slice(0, WORKER.siblingsShown)
    .map((r) => `task #${r.id} (${r.mode}, ${r.adapter ?? '?'}): ${r.brief.split('\n')[0] ?? ''}${r.checkpoint === null ? '' : ` — touching ${filesOf(r.checkpoint)}`}`);
};

const filesOf = (checkpoint: string): string => {
  const m = /"files_touched":\s*\[([^\]]*)\]/u.exec(checkpoint);
  const files = m?.[1]?.replaceAll('"', '').trim() ?? '';
  return files === '' ? 'nothing yet' : files;
};

/** **The standing rules every worker brief carries**, whoever writes the rest of it: the secrets rule, the machine and
 *  the jail, and the habits — here in `houseRules`, and in the tester's and the dispute's own briefs (`tester.ts`,
 *  `dispute.ts`), which are not built here. A reviewer commits nothing, so it goes without the check-once and green-work
 *  rules: its own line says the checks already ran. */
export const standingRules = (mode: Mode | undefined, host: HostEvidence | undefined): readonly string[] => [SECRETS_RULE, ...hostRules(host), ...HABIT_RULES, ...(mode === 'review' ? [] : [ONCE_RULE, GREEN_RULE])];
const RECALL_LIMIT = 8;
const TASK_PRIORITY = 1_000;

const lines = (text: string, priority: number): SegmentSpec['items'] =>
  text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l, i) => ({ text: l, priority: priority - i }));

/** A browse task's page goes with the task (`workers/browsers.ts`). Reports said "left it open" of one shut 282 ms later. */
const PAGE_RULE = 'Every page you open in Briefy’s browser closes when this task ends: nothing can be left open for the user. Never report a page as left open; give its final address in your report instead.';

/** Where a worker may work and where its rules are: **the same bytes for every task of this repo in this mode**,
 *  and therefore the front of the cache key (M17 E6). They were the second and third lines of the task segment
 *  until then, behind a task line no two tasks share, so no brief this daemon ever sent had a prefix another
 *  could hit. Never dropped: the first of them is the sandbox. */
const houseRules = ({ mode, host, rulesLoaded }: Pick<BriefInput, 'mode' | 'host' | 'rulesLoaded'>): SegmentSpec['items'] => {
  const own = mode === 'review' ? [REVIEW_RULE] : [WORKTREE_RULE, ...(mode === 'browse' ? [PAGE_RULE] : [])];
  const reference = rulesLoaded === true ? [] : [RULES_REFERENCE];
  return [...own, ...reference, ...standingRules(mode, host), ...oneTurn()].map((text, i) => ({ text, priority: TASK_PRIORITY - i }));
};

export type Brief = Assembled & { readonly recalled: readonly number[]; readonly intent?: Intent };

/** Goal instructions inherit without keyword overlap. Broad task/reference facts still follow recall;
 *  project/decision facts are already in the goal-aware card. Shared rules files contain only broad rules. */
const taskRules = (store: Store, line: string, context: MemoryContext): { items: SegmentSpec['items']; ids: number[] } => {
  const words = contentWords(line);
  const hits = recallInContext(store, words.join(' '), RECALL_LIMIT, context);
  const goalId = context.goalId ?? null;
  const goal = goalId === null ? [] : (['rule', 'feedback', 'user', 'task', 'reference'] as const).flatMap((kind) => {
    const rows = store.byKind(kind, context.repo, context.goalId);
    if (!rows.ok) throw rows.error;
    return rows.value.filter((m) => memoryGoalOf(m) === context.goalId);
  });
  const relevant = [...new Map([...goal, ...hits.filter((m) => m.kind === 'task' || m.kind === 'reference')].map((m) => [m.id, m])).values()];
  return { items: relevant.map((m, i) => ({ text: `- ${cited(m)}`, priority: TASK_PRIORITY - i })), ids: relevant.map((m) => m.id) };
};

/** `repo`: whose facts this brief may recall — never another repo's (A7, A8). `map`: the repo map's ranked lines
 *  (`repo-map.ts`), a bench arm's, none off it. `taskId`: whose owner's word rides above the task (S97), none without;
 *  `queued`: its tells the next leg hands over instead (`answers.ts ownersWord`). `host`: the machine and jail the
 *  worker runs on, told it in the house rules; without one it is told to read them itself. `rulesLoaded`: the worker's
 *  route loads the rules file as its CLI's own instructions (`Capability.rulesLoaded`), so the brief does not point at it. */
export type BriefInput = { readonly line: string; readonly handoff?: string; readonly siblings?: readonly string[]; readonly mode?: Mode; readonly repo?: string; readonly map?: readonly string[]; readonly taskId?: string; readonly queued?: readonly string[]; readonly host?: HostEvidence; readonly rulesLoaded?: boolean };

/** **The owner's word above the brief** (S97): a worker resumed or handed over read the owner's card answers and
 *  `/resume` words below the brief's literal line, kept to the line, and undid what they had decided — task #215's
 *  cited IDs taken out of its merge message to match the brief (2719e1d2), task #279 refusing the test edit the
 *  owner had just authorised. So they come before the task, saying they win; and saying what they never lift. */
export const OWNERS_PRECEDENCE = "The owner said these to this task or its goal. Goal decisions stay settled for every task of that goal. Where they differ from the task, its constraints or its spec below, these win. They never lift repository rules, the rules above, the sandbox, a card or a secret's protection.";
/** `carried`: the line already holds the goal's words whole (a review's settled scope, `answers.ts settledScope`), so
 *  they are not written a second time; the goal's inherited word is still left to them, not added back. */
const ownersWordOf = (store: Store, taskId: string | undefined, queued: readonly string[] | undefined, options: { readonly goal: string; readonly carried: boolean }): SegmentSpec['items'] => {
  const goal = options.carried ? '' : options.goal;
  const said = [goal, taskId === undefined ? '' : ownersWord(store, taskId, queued, options.goal === '')].filter((text) => text !== '').join('\n\n');
  return said === '' ? [] : [{ text: keptWhole(`${OWNERS_PRECEDENCE}\n${said}`), priority: TASK_PRIORITY }];
};

/** The task's own spec, split off the line it was filed with (M17 E1). It rides its own segment rather than the
 *  task's: the card and the rules above it are the bytes a vendor caches between tasks, and the spec is the part
 *  that changes every time — and a segment is what lets it be capped, named and read back by `contextOf`. */
const SPEC_PRIORITY = 900;
/** The repo map's cap (task row 52, `repo-map.ts`), in tokens: aider's own default map size (`repomap.py` map_tokens). */
export const MAP_TOKENS = 1024;
/** **The owner's words, the task and its spec are never cut, and a brief is never failed for its size** (the owner,
 *  2026-12-05). A goal's words over `BRIEF.total` threw "protected goal requirements exceed the worker brief budget" and
 *  failed the task or its review (g305's #4887, 2026-12-04; the third walk, 2026-11-28), and the spec's own cap dropped
 *  lines from its end, the owner's Done-when among them, without a word. These segments carry no budget cap now; what
 *  gives way is the context, each cut said at the brief's end (`cutForSize`). One hard limit stays, half a 200k-token
 *  window: a pasted log past it would fail on the vendor's "prompt too long" as if the worker had. */
const WHOLE = 100_000;
const WHOLE_CHARS = WHOLE * CHARS_PER_TOKEN;
/** Room left under the limit for the cut's own line. */
const CUT_ROOM = 400;
/** A cut text keeps its start and its end. */
const ENDS = 2;
/** Past the hard limit, an owner's or task text loses its middle, and says how much (the owner, 2026-12-05). */
const keptWhole = (text: string): string => {
  if (text.length <= WHOLE_CHARS) return text;
  const half = Math.floor((WHOLE_CHARS - CUT_ROOM) / ENDS), cut = text.length - ENDS * half;
  return `${text.slice(0, half)}\n[Cut for size: ${String(cut)} characters of the owner's text]\n${text.slice(-half)}`;
};
const cutNote = (a: Assembled): string => {
  const cut = Object.entries(a.droppedItems).filter(([, lost]) => lost.length > 0).map(([name, lost]) => `${name} (${String(lost.length)})`);
  return cut.length === 0 ? '' : `\n\nCut for size, left out of this brief: ${cut.join(', ')}.`;
};
/** The note takes its room from the context, so the brief still holds `BRIEF.total`. */
const cutForSize = (segments: readonly SegmentSpec[]): Assembled => {
  const first = assembleBrief(segments, BRIEF.total), said = cutNote(first);
  if (said === '') return first;
  const fitted = assembleBrief(segments, BRIEF.total - approxTokens(said) - CUT_SLACK), text = `${fitted.text}${cutNote(fitted)}`;
  return { ...fitted, text, tokens: approxTokens(text) };
};
/** Room for the note's counts to grow a digit when the context gives way again. */
const CUT_SLACK = 4;

export const buildBrief = (store: Store, input: BriefInput): Brief => {
  const { line, spec: whole } = splitSpec(input.line);
  const { spec, review } = specAndReview(whole);
  const handoff = input.handoff ?? '';
  const scope = protectedBriefScope(store, input.taskId, input.repo ?? '');
  const repo = scope.repo;
  const context = taskMemoryContext(store, repo, input.taskId);
  const task = taskRules(store, line, context);
  const carried = scope.words !== '' && line.includes(scope.words);
  const segments: readonly SegmentSpec[] = [
    // Stable first, in cache-key order: the house rules, then this repo's card. `assembleBrief` puts every
    // stable segment in front whatever order they are declared in, so this is the readable order, not the
    // load-bearing one (R7).
    { name: 'rules', cap: BRIEF.rules, items: houseRules(input), stable: true },
    { name: 'project card', cap: BRIEF.card, items: lines(compileMemory(store, repo, { cite: true, goalId: context.goalId ?? null }).card, RECALL_LIMIT), stable: true },
    // Before the task; protected from global shrinking, with whole-item overflow reported in `droppedItems`.
    { name: OWNERS_SEGMENT, cap: WHOLE, items: ownersWordOf(forRepo(store, repo), input.taskId, input.queued, { goal: scope.words, carried }) },
    { name: 'task', cap: WHOLE, items: [{ text: keptWhole(line), priority: TASK_PRIORITY }] },
    { name: 'spec', cap: WHOLE, items: lines(readersSpec(spec), SPEC_PRIORITY) },
    // The review job after the spec (`spec.ts REVIEW_HEAD`), one item and uncapped here: it is capped at source.
    ...(review === '' ? [] : [{ name: REVIEW_SEGMENT, cap: Number.POSITIVE_INFINITY, items: [{ text: review, priority: SPEC_PRIORITY }] }]),
    { name: 'task rules', cap: BRIEF.taskRules, items: task.items },
    { name: 'siblings', cap: BRIEF.siblings, items: (input.siblings ?? []).map((text, i) => ({ text: `- ${text}`, priority: RECALL_LIMIT - i })) },
    { name: 'handoff', cap: BRIEF.handoff, items: lines(handoff, RECALL_LIMIT) },
    // The repo map (task row 52): after the task, so out of the cached front, in rank order under its own cap — and
    // below every other item, so a full brief gives it up first.
    { name: 'repo map', cap: MAP_TOKENS, items: (input.map ?? []).map((text, i) => ({ text, priority: -TASK_PRIORITY - i })) },
  ];
  return { ...cutForSize(segments), recalled: task.ids };
};
