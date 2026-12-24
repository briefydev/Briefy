import { protectedBriefScope } from './goal-requirements.js';
// One line in → full brief out (R14, §7): the project card, what recall finds for this line, the siblings, the
// handoff and the task itself, knapsacked into the R14 caps. Deterministic: the same line and the same memory
// give the same bytes.
// The compiled rules and the feedback are deliberately NOT here: `rules-files.ts` writes them into the worktree
// at spawn (and again when a warm slot is claimed), every worker reads its own copy, and carrying them here too
// paid for the same bytes twice on every task. The brief names the file instead — E2 proves they never come
// back, E2c proves the file is now the propagation path, E3 proves a rotation keeps it.
// The project card stays on the owner's word: its ablation (E19) found every gap inside the full brief's own spread,
// and `core/budgets.ts BRIEF` changes only as a decision of the owner's.
import { assembleBrief, OWNERS_SEGMENT, REVIEW_SEGMENT, WRITER_SEGMENT, type Assembled, type SegmentSpec } from '../core/brief.js';
import { BRIEF, WORKER } from '../core/budgets.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { CHARS_PER_TOKEN, contentWords } from '../core/tokens.js';
import { cited, compileMemory } from '../memory/compile.js';
import { recallInContext, taskIn, taskMemoryContext, type Store } from '../memory/store.js';
import { writtenBy } from '../memory/work-origin.js';
import { memoryGoalOf, type MemoryContext } from '../memory/store-memories.js';
import { forRepo } from '../memory/store-repo.js';
import { readersSpec, specAndReview, splitSpec } from './spec.js';
import { ownersWord } from './answers.js';
import { JAILED } from '../workers/jail-backend.js';
import type { JailBackend, Net } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import type { LeftOut } from '../workers/brief-rest.js';

/** The worktree isolates the task (`workers/worktree.ts`), Briefy moves the task's branch to the commits on HEAD
 *  (`head.ts`), and any server listens on the task's port (`workers/env.ts freePort`), said as `$PORT` so the bytes
 *  stay the same for every task. */
const WORKTREE_RULE = 'Work only inside the current directory: it is your own git worktree. Never cd elsewhere, never touch other checkouts. Keep HEAD where it is, even when detached: Briefy moves your branch to your commits, so never check out, create or switch a branch. Any server you start listens on $PORT, the free port this task was given — never a port of your own choosing.';
/** A reviewer reads the same checkout and commits nothing. Nor does it run the checks again: the verifier already ran
 *  them on this tree, and a pass there is kept for it (`receipts.ts`). */
const REVIEW_RULE = 'Work only inside the current directory: it is a checkout of the branch you are reviewing. Read it, change nothing and commit nothing. Briefy already ran its checks on this tree: never run them again; run one test only to prove a finding.';
/** Where the project's rules are for a worker whose harness does not load its own rules file
 *  (`Capability.rulesLoaded`): one that does already has them, and is not told this. Byte-stable, so the propagation
 *  eval can match it. */
export const RULES_REFERENCE =
  'Your rules and the feedback you were given before are in AGENTS.md in this directory: it is the authority on how to work here. Read it before you start unless it is already in front of you.';
/** The jail never shows a login, key, token or keychain (`workers/jail.test.ts` pins the keychain), and a worker that
 *  probes for one is parked by the taint guard. */
const SECRETS_RULE =
  'Logins, keys, tokens and the keychain are never visible inside the jail: never probe for one, not even to see whether it exists. Work that needs a logged-in CLI or a real account uses a stand-in, or reports that part as host-only.';
/** The gate on the worker's commit is the checks declared at its base (`checks.ts`): the branch's edits to them are
 *  inert there, and would weaken the gate of every later task once landed. A committer's: a reviewer has `REVIEW_RULE`. */
const CHECKS_RULE = 'Briefy runs the checks .briefy.json declares at your base on your commit, and their result is the gate: never change or remove one of them.';
/** **What the worker's machine is**, read by the daemon off the host it runs on and the jail this lease was given
 *  (`legs.ts briefFor`), never assumed: a worker that wrote GNU flags on macOS, or an unquoted glob in zsh, spent turns
 *  on the shell's error rather than the task. The same for every task of this daemon in this mode, so it stays in the
 *  cached front. */
export type HostEvidence = { readonly platform: NodeJS.Platform; readonly shell: string; readonly jail: JailBackend; readonly net: Net; /** `Leased.open`. */ readonly open?: true | undefined };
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
/** Seatbelt's own limit: macOS refuses a sandbox started inside one, so a check that starts its own
 *  reads as having run nothing. */
const NESTED: Partial<Record<JailBackend, string>> = { seatbelt: ' macOS refuses a sandbox nested inside it, so a check that starts one cannot run here.' };
/** The mark and the expected outputs: a check the jail cannot run is the jail's, said as host-only — never a reason to
 *  clear the mark that lets the suite skip it, or to rewrite what the check expects to what the jail produced. */
const jailSaid = ({ jail, net, open }: HostEvidence): string =>
  jail === 'off'
    ? `This worker runs unconfined: ${open === true ? 'its work was typed at this machine' : 'the jail is off'}. ${NETS[net]}`
    : `You run inside the ${jail} jail, marked ${JAILED}=${jail}: never unset or override that mark — checks read it to skip host-only cases.${NESTED[jail] ?? ''} Report a check the jail cannot run as host-only; never rewrite an expected output to what the jail produced. ${NETS[net]}`;
const hostRules = (h: HostEvidence | undefined): readonly string[] =>
  h === undefined ? [UNREAD_HOST] : [jailSaid(h), `${MACHINES[h.platform] ?? `This host is ${h.platform}: check a tool’s flags before relying on them.`} ${shellSaid(h.shell)}`];
/** The machine this lease's worker runs on: the daemon's own platform and the shell it hands on (`workers/env.ts` keeps
 *  `SHELL`), and the jail the pool wrapped it in — read here, so the brief tells no worker a machine it is not on. */
export const hostOf = (lease: Pick<Leased, 'jail' | 'open'>): HostEvidence => ({ platform: process.platform, shell: process.env['SHELL'] ?? '', jail: lease.jail.backend, net: lease.jail.net, open: lease.open });

/** Said first to a session taken up again, whose brief told it that it ran open and which goes on in the sandbox. */
export const sandboxedNow = (was: Pick<Leased, 'open'>, now: Leased): string => (was.open === true && now.open !== true ? `This task now goes on in the sandbox. ${jailSaid(hostOf(now))}\n` : '');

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

/** **The standing rules every worker brief carries**: the secrets rule and the machine, and for a committer the gate.
 *  How to work is the project's own instructions'. */
const standingRules = (mode: Mode | undefined, host: HostEvidence | undefined): readonly string[] => [SECRETS_RULE, ...hostRules(host), ...(mode === 'review' ? [] : [CHECKS_RULE])];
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
  return [...own, ...reference, ...standingRules(mode, host)].map((text, i) => ({ text, priority: TASK_PRIORITY - i }));
};

/** `cites`: the brief prints a fact with its #id, so its report is asked which it used (`report.ts FACTS_PROMPT`). */
export type Brief = Assembled & { readonly recalled: readonly number[]; readonly cites: boolean; /** What memory's own caps and the brief's left out. */ readonly left: LeftOut };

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

/** `repo`: whose facts this brief may recall — never another repo's (A7, A8). `taskId`: whose owner's word rides above the task (S97), none without;
 *  `queued`: its tells the next leg hands over instead (`answers.ts ownersWord`). `host`: the machine and jail the
 *  worker runs on, told it in the house rules; without one it is told to read them itself. `rulesLoaded`: the worker's
 *  route loads the rules file as its CLI's own instructions (`Capability.rulesLoaded`), so the brief does not point at it. */
export type BriefInput = { readonly line: string; readonly handoff?: string; readonly siblings?: readonly string[]; /** The repo's declared checks, one line each: how and where its tests run. */ readonly checks?: readonly string[]; /** It lands as separate commits, as the person asked. */ readonly separate?: boolean; readonly mode?: Mode; readonly repo?: string; readonly taskId?: string; readonly queued?: readonly string[]; readonly host?: HostEvidence; readonly rulesLoaded?: boolean };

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
/** **The owner's words, the task and its spec are never cut, and a brief is never failed for its size**: what gives way
 *  is the context, each cut said with where the whole of it is (`workers/brief-rest.ts`). One hard limit stays, half a
 *  200k-token window: a pasted log past it would fail on the vendor's "prompt too long" as if the worker had. */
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

/** A section of its own: `legs.ts briefFor` says the task from its line, not from the brief's task section. */
const landingItems = ({ separate }: BriefInput): SegmentSpec['items'] => lines(separate === true ? 'This work lands as separate commits.' : '', SPEC_PRIORITY);
export const buildBrief = (store: Store, input: BriefInput): Brief => {
  const { line, spec: whole } = splitSpec(input.line);
  const { spec, review } = specAndReview(whole);
  const handoff = input.handoff ?? '';
  const scope = protectedBriefScope(store, input.taskId, input.repo ?? '');
  const repo = scope.repo;
  const context = taskMemoryContext(store, repo, input.taskId);
  const task = taskRules(store, line, context);
  const carried = scope.words !== '' && line.includes(scope.words);
  const memory = compileMemory(store, repo, { cite: true, goalId: context.goalId ?? null }), card = lines(memory.card, RECALL_LIMIT);
  const segments: readonly SegmentSpec[] = [
    // Stable first, in cache-key order: the house rules, then this repo's card. `assembleBrief` puts every
    // stable segment in front whatever order they are declared in, so this is the readable order, not the
    // load-bearing one (R7).
    { name: 'rules', cap: BRIEF.rules, items: houseRules(input), stable: true },
    { name: 'project card', cap: BRIEF.card, items: card, stable: true },
    { name: 'checks', cap: WHOLE, items: (input.checks ?? []).map((text, i) => ({ text, priority: TASK_PRIORITY - i })), stable: true },
    // Before the task; protected from global shrinking, with whole-item overflow reported in `droppedItems`.
    { name: OWNERS_SEGMENT, cap: WHOLE, items: ownersWordOf(forRepo(store, repo), input.taskId, input.queued, { goal: scope.words, carried }) },
    { name: 'task', cap: WHOLE, items: [{ text: keptWhole(line), priority: TASK_PRIORITY }] },
    // Beside the task, not in it: `legs.ts briefFor` says the task from its own line, and drops the section above.
    { name: WRITER_SEGMENT, cap: WHOLE, items: writtenBy(taskIn(store, input.taskId ?? '')?.origin, parseBriefLine(line)).map((text) => ({ text, priority: TASK_PRIORITY })) },
    { name: 'landing', cap: WHOLE, items: landingItems(input) },
    { name: 'spec', cap: WHOLE, items: lines(readersSpec(spec), SPEC_PRIORITY) },
    // The review job after the spec (`spec.ts REVIEW_HEAD`), one item and uncapped here: it is capped at source.
    ...(review === '' ? [] : [{ name: REVIEW_SEGMENT, cap: Number.POSITIVE_INFINITY, items: [{ text: review, priority: SPEC_PRIORITY }] }]),
    { name: 'task rules', cap: BRIEF.taskRules, items: task.items },
    { name: 'siblings', cap: BRIEF.siblings, items: (input.siblings ?? []).map((text, i) => ({ text: `- ${text}`, priority: RECALL_LIMIT - i })) },
    { name: 'handoff', cap: BRIEF.handoff, items: lines(handoff, RECALL_LIMIT) },
  ];
  const made = assembleBrief(segments, BRIEF.total);
  return { ...made, recalled: task.ids, cites: card.length + task.items.length > 0, left: [...Object.entries(memory.dropped), ...Object.entries(made.droppedItems)] };
};
