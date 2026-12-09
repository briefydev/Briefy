// The planner (A1, §11l step 1): one shallow call on the front's model — the line, the project card and what is
// already running, never a transcript — whose answer is a schema the developer approves. Off the hot path by
// construction: the ack is already on screen when this runs.
//
// **It reads the code** (the owner's plan, 2026-10-14, step 5 S2; `BRIEFY_PLAN_MAP=1`, a bench arm until measured): the
// repo map for the goal's words goes in beside the project card, and a planned file that is not in the tree while a file
// of that name is, elsewhere, is said on the card — the plan guessed the folder, and `takeTurns` orders work by these
// paths, so a guessed one orders nothing.
import { accountingParent } from './accounting-parent.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Bill } from './ladder.js';
import { KILL, PLAN, plannerInputBudget } from '../core/budgets.js';
import { parsePlan, type Plan, type Planned } from '../core/goal.js';
import { log } from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { posix } from 'node:path';
import { compileMemory } from '../memory/compile.js';
import { taskRows, type Store } from '../memory/store.js';
import { sizeLimitLine } from './size-reliability.js';
import type { Once } from './answerer.js';
import { assembled, type AsideInput } from './aside-input.js';
import { atLeast, DEFAULT_EFFORT, type Effort } from './effort.js';
import { repoFilesIn, SIZE, sizedIn, type Sized } from './estimate.js';
import { mapFor } from './repo-map.js';
import { pathsAt } from './spec-paths.js';
import { INVESTIGATION } from './spec.js';
import type { WorkerAnswer } from './worker-answer.js';

/** One stateless call on the front's model, outside the conversation — the answerer's, and one type of it (R7). */
export type { Once } from './answerer.js';

/** `owner`: the owner's own words that made the goal, as the door that filed it knew them — '' where none were typed.
 *  `findings` resolves IDs from this investigation alone to the full text its workers will carry.
 *  `step` hears what the planner is on, as it moves on: every front shows it until the card comes. */
/** A planner's answer. `vendor` marks an error that is the vendor call's own (a shut window, a 429), never text the
 *  model or the plan said: only that one is read as the login's window (`goal-planning.ts plannerFailed`). */
export type PlanResult = Result<Plan, string> & { readonly vendor?: true };
export type Planner = (line: string, owner?: string, followup?: { readonly report?: string; readonly findings?: ReadonlyMap<string, string>; readonly step?: (text: string) => void; readonly goalId?: string }) => Promise<PlanResult>;

const SHAPE = '{"tasks":[{"line":"...","mode":"implement","depends_on":[],"files":[],"carries":[],"rules":[],"adapter":null}]}';

/** **Where paths go** (task row 62, 2026-10-04): the line stays free of them, and `files` names them all. Goal g10's
 *  plan was wide and still lost ~19.5 of ~45 minutes to conflicts — two parts both created `TodoItem.tsx`, three
 *  edited `App.tsx`; goal g5's three were `Input.tsx`, `package.json` and `users.ts`. The list is what `takeTurns`
 *  orders by, so it must name the shared files too, not only the task's own. */
const FILES = 'files lists every file the task will create or edit, as a path from the repo root — the shared ones too: the app shell, package.json, a shared component, their tests. files is the one place paths go; the line stays free of them. Two tasks that list the same file never run at the same time: the later one waits for the earlier.';

/** **The goal's own words, carried** (S200, 2026-10-17): g34's brief gave S41 with its file:line and the cut-off quote,
 *  the plan's line named it in a paraphrase, and #634's worker — who never reads the goal — stopped on "S41 and its
 *  review findings are unavailable". One entry a finding, so the spec gives each its own acceptance line (S171). */
const CARRIES = 'carries copies, word for word, every finding (with its file:line and its quotes) and every owner\'s decision in the goal that this task acts on — one entry each, never two folded into one, never shortened or reworded: the worker never reads the goal, only its own task. Include every specification this task builds and all applicable shared requirements, including constraints and acceptance checks. Copy complete passages with their original line breaks, indentation and quoted whitespace. Every task must contain its specifications, never an instruction to read an external specification file or notes/. Paths inside them stay as the goal wrote them, and are listed in files too.';

/** **A follow-up's findings, carried by ID** (g169): only a plan with an investigation's indexed findings is told of IDs.
 *  Told of them in every plan, g206's first plan (2026-10-28), which had no report, carried "F1", was refused three
 *  times and ran as one task. */
const FINDING_IDS = 'The investigation report\'s indexed findings are the one exception: carries names each by its ID alone (F1, F2, …), one entry each, and Briefy puts in its exact text. Its summary, decisions and notes are investigation context, not the goal\'s own words to copy into carries.';
const indexed = (findings: ReadonlyMap<string, string> | undefined): boolean => (findings?.size ?? 0) > 0;

/** **How a worker works is not what it builds** (S145/S171): "if load is over 12, wait before a test run" was planned
 *  into a task's line, its spec made it an Accept line, and a review blocked a diff reader for having no load gate. */
const WORKER_RULES = 'rules copies, word for word, the goal\'s rules for how a worker works — waiting before a test run while the machine is loaded, how many workers may run, commands never to run — into every task they apply to. They are never what the task builds: never put them in the line or in carries.';

const RULES: readonly string[] = [
  `Split the goal into at most ${String(PLAN.maxTasks)} tasks for coding workers. Each worker runs alone in its own checkout of the repo and reports back.`,
  'One task is one worker\'s brief: what to change and what "done" means, in one line, with no repo paths or file locations in it.',
  CARRIES,
  'The Goal and owner sections supply the words carries may copy. The Project card, planning rules, repo map, size and already-running board are context, never goal words.',
  WORKER_RULES,
  'Tasks that can run at the same time have an empty depends_on; a task that needs another task\'s result lists that task\'s index (0-based) and says so in its line ("uses task 0\'s result"), and so does a task the goal says comes after another ("after X is reviewed and landed", "uses X\'s result"). It names what it uses: the file of that task it reads ("uses task 0\'s result: its order.ts") or that task\'s findings ("uses task 0\'s findings"). Two tasks that only both edit one file leave depends_on empty: Briefy runs them in turn by that file.',
  'Never chain tasks that share no file and need none of one another\'s results: a chain makes them run one after another while workers stand free.',
  'mode: implement writes code · investigate answers a question · review reads a diff and changes nothing · browse drives a page.',
  `For every investigate task, including an investigation first for a one-task request: ${INVESTIGATION}`,
  'Fewer tasks is better: never split one file\'s change across two tasks, and never add a task for committing or reporting.',
  'When asked for remaining work after an investigation, plan only what the goal still needs; answer {"tasks":[]} if nothing remains.',
  'adapter is null unless the goal names a model to use.',
  FILES,
  `Answer with this JSON object and nothing else: ${SHAPE}`,
];

/** **What a worker is never handed** (the owner's speed drive, 2026-09-25). The drive's plan wrote "create a private
 *  GitHub repo and push", "open a pull request with a before/after video and merge it" into the workers' own
 *  briefs; a worker's sandbox can do none of them, and each one cost a card, a park or a fix task that could not
 *  fix anything. Briefy does them itself once the work lands, and each implement task becomes its own PR. */
const OUTWARD = 'Briefy itself creates the repository, pushes, opens and merges each pull request and films its before/after video once a task lands — never put any of that in a task line, and never ask a worker to leave a server running. Each implement task becomes its own pull request.';

/** **Done is what the checkout can prove** (the owner's run, 2026-09-25): the plan wrote "done when the app builds, is
 *  served from dist/ and every route loads with no console errors" into every page, and each worker spent minutes
 *  serving its own build and walking it in a browser before committing — the Users page parked there. */
const DONE = 'An implement task\'s "done" is what its own commands can prove in the checkout: it builds, the types check, the tests and linters pass. Never make it depend on serving the app, opening it in a browser or reading its console — Briefy runs the app and films it for the pull request itself.';

/** **Parts built at once** (the effort dial below `high`): a skeleton first that lays down every file the parts would
 *  otherwise both touch, then one task per part that needs only the skeleton — so they run side by side and their
 *  PRs merge without stepping on each other. At `high` the planner orders work as it always did. The skeleton names
 *  the app shell, package.json and a stub per part since task row 62 (2026-10-04): those are where g10 and g5 met. */
const AT_ONCE = 'Plan for speed: when the goal has parts that could be built at the same time, make task 0 a small skeleton that creates every file those parts share — the app shell, routes, navigation entries, shared types, theme, mock data, package.json with every dependency the parts need, and a stub for each part\'s page or component — then give each part its own task that depends only on task 0 and only fills its own files. "Merged in order" does not mean built in order: Briefy merges the pull requests in plan order itself, so never chain parts just to order their merges.';

/** **A line that says it comes after another** (S149): "X after Y is reviewed and landed", "uses Y's result". Plans said
 *  so and set no depends_on, so both started together (#483/#484). An order is the goal's own; a use is the plan's
 *  claim, held to naming what it uses (S264, `consumed`). */
const ORDER = /\b(?:after|once|until)\s[^.;:]*?\b(?:reviewed|landed|lands|merged)\b/iu;
const USES = /\buses?\s(?:task\s+\d+|[^.;:]*?['’]s)\s+(?:results?|findings|report)\b/iu;
const AFTER = new RegExp(`${ORDER.source}|${USES.source}`, 'iu');
/** A line that names the earlier task's report or findings as what it takes. */
const REPORT = /['’]s\s+(?:\w+\s+)?(?:report|findings)\b|\b(?:its|their)\s+(?:\w+\s+)?(?:report|findings)\b/iu;

/** **A chain that may be parts at once** (proof run 5, 2026-09-26): the same goal line was planned as parts at once
 *  twice and as one chain the third time, reading "merged in order" as "built in order". A plan whose task 0 depends on
 *  nothing and whose every later task depends on exactly the one before it, no line saying the order itself (S149), is
 *  said on the card below `high` — never re-wired: the plan is the agent's (the owner, 2026-12-05). */
export const oneChain = (plan: Plan): boolean => {
  const [first, ...rest] = plan.tasks;
  return first?.depends_on.length === 0 && rest.length > 1 && rest.every((t, i) => t.depends_on.length === 1 && t.depends_on[0] === i) && !rest.some((t) => AFTER.test(t.line));
};

/** A file as one key however it was spelled: `./src/App.tsx` and `src/App.tsx` are one file. */
const keyOf = (path: string): string => path.trim().replace(/^\.?\//u, '');

/** The first file the later task names that the earlier one names too — null where either names none. */
const sharedFile = (earlier: Planned, later: Planned): string | null => {
  const theirs = new Set((earlier.files ?? []).map(keyOf));
  return (later.files ?? []).map(keyOf).find((f) => f !== '' && theirs.has(f)) ?? null;
};

/** Whether task `from` waits on task `to`, through any chain of depends_on (a plan is ≤ `PLAN.maxTasks` nodes). */
const reaches = (tasks: readonly Planned[], from: number, to: number): boolean => {
  const seen = new Set<number>();
  const next = [from];
  for (let i = next.pop(); i !== undefined; i = next.pop()) {
    if (i === to) return true;
    if (!seen.has(i)) next.push(...(tasks[i]?.depends_on ?? []));
    seen.add(i);
  }
  return false;
};

/** Task `j` waiting on earlier task `i`, or null: only where they name one file and neither waits on the other —
 *  so a plan's order is never undone, and no edge can close a cycle. */
const waitsOn = (tasks: readonly Planned[], j: number, i: number): Planned | null => {
  const [earlier, later] = [tasks[i], tasks[j]];
  if (earlier === undefined || later === undefined) return null;
  const file = sharedFile(earlier, later);
  if (file === null || reaches(tasks, j, i) || reaches(tasks, i, j)) return null;
  return { ...later, depends_on: [...later.depends_on, i], shares: later.shares ?? file, shares_on: [...(later.shares_on ?? []), i] };
};

/** The plan with no shared-file wait but the ones `takeTurns` adds: a model that wrote one is never taken at its word. */
const unshared = (plan: Plan): Plan => (plan.tasks.some((t) => t.shares_on !== undefined) ? { ...plan, tasks: plan.tasks.map((t) => { const { shares_on: written, ...rest } = t; return written === undefined ? t : rest; }) } : plan);

/** **Two tasks that name one file take turns** (task row 62, 2026-10-04). Goal g10 was planned wide — a skeleton,
 *  three parts on it, a last task on the three — and the model's promise that each part "changes only its own files"
 *  was the only guard: the list and inline-edit parts both created `src/components/TodoItem.tsx`, and the goal's merge
 *  conflict (fix task 136, 367 s) and two PR conflicts with main (tasks 137 and 139, 319 s and 486 s) were ~19.5 of
 *  its ~45 minutes. Here, two tasks that could run at the same time and name a common file are ordered: the later one
 *  (by index) waits on the earlier — nearest first, so a sibling already waited on through a nearer one gets no
 *  second edge. Only edges from a later task to an earlier one are added, so the plan stays runnable; a task that
 *  names no files is never guessed at, and a plan with none is returned as it came. At every word of the dial, after
 *  `atOnce`: it adds only what a file forces. */
export const takeTurns = (given: Plan): Plan => {
  const plan = unshared(given);
  const tasks = [...plan.tasks];
  for (let j = 1; j < tasks.length; j += 1) {
    for (let i = j - 1; i >= 0; i -= 1) {
      const waiting = waitsOn(tasks, j, i);
      if (waiting !== null) tasks[j] = waiting;
    }
  }
  return tasks.some((t, k) => t !== plan.tasks[k]) ? { ...plan, tasks } : plan;
};

/** Whether the later line names what it takes of the earlier task: its report or findings, or a file the earlier task
 *  makes that the later one reads and does not edit itself — one both edit is a turn to take, not a result (S264). */
const consumed = (earlier: Planned, later: Planned): boolean => {
  if (REPORT.test(later.line)) return true;
  const base = (f: string): string => posix.basename(keyOf(f));
  const own = new Set((later.files ?? []).map(base));
  const made = new Set((earlier.files ?? []).map(base).filter((f) => f !== '' && !own.has(f)));
  return (later.line.match(/[\w./-]+/gu) ?? []).some((w) => made.has(posix.basename(w.replace(/\.$/u, ''))));
};

/** A task that writes code and names the files it edits. */
const coding = (t: Planned): boolean => t.mode === 'implement' && (t.files ?? []).some((f) => keyOf(f) !== '');

/** A link no file or word explains (S203): both tasks write code and name files, the later line says no order the goal
 *  set and names nothing it takes of the earlier — and it says it uses the earlier's result anyway (S264), or the two
 *  name no file in common in a plan that is one strict chain. */
const unforced = (earlier: Planned, later: Planned, o: { readonly chain: boolean }): boolean =>
  coding(earlier) && coding(later) && !ORDER.test(later.line) && !consumed(earlier, later) && (USES.test(later.line) || (o.chain && sharedFile(earlier, later) === null));

/** **Only tasks that need each other wait** (S203, 2026-10-18): g36's plan was one strict chain, #685→#691. Tasks 0-4
 *  all edited `front.ts` (right), but task 5 (`core/router.ts`, `floors.ts`) and task 6 (`workers/stream.ts`)
 *  shared no file with any other and waited hours behind them. In a plan that is one strict chain — each task waiting
 *  on exactly the one before — the links no file or word explains are said on the card, never dropped: `files` holds what a
 *  task edits, not what it reads, so "show the orders from the new endpoint" needs the endpoint task while sharing no
 *  file with it (#798 review). The model frees a task or says it uses the result; a link it keeps is its own.
 *  **A use names what it uses** (S264, 2026-10-22): g125's eight eval transfers each said they used the task before's
 *  result, read none of it and shared only `scripts/evals.sh` — #1323-#1325 waited 5-6 hours behind a held #1322. A
 *  link whose line says "uses task N's result" and names no file of it and no findings is said in any shape. */
export const unneeded = (plan: Plan): readonly string[] => {
  const chain = plan.tasks.length > 1 && plan.tasks.every((t, i) => (i === 0 ? t.depends_on.length === 0 : t.depends_on.length === 1 && t.depends_on[0] === i - 1));
  return plan.tasks.flatMap((t, j) => t.depends_on.flatMap((i) => { const before = plan.tasks[i]; return before !== undefined && unforced(before, t, { chain }) ? [`task ${String(j)} waits on task ${String(i)}: ${t.line}`] : []; }));
};

/** **A line's `task N` is the card's number** (g139, 2026-10-23): the card lists 1 to 3, and each line said "uses task 0's
 *  result" — the model writes the 0-based index it is told to (RULES). Said 1-based once the plan is taken, after every
 *  check above has read it 0-based — its lines and its notes; `depends_on` stays the index it is. */
const oneBased = (text: string, tasks: number): string => text.replace(/\btask\s+(\d+)\b/giu, (said, n: string) => (Number(n) < tasks ? `task ${String(Number(n) + 1)}` : said));
const numbered = (plan: Plan): Plan => ({ ...plan, tasks: plan.tasks.map((t) => ({ ...t, line: oneBased(t.line, plan.tasks.length) })) });

/** **The owner's own words, beside the chat's line** (proof run 20, 2026-09-30): the chat rewrote the owner's goal and
 *  left out its five numbered features; the plan built "an analytics page" nobody asked for, and the Orders page they
 *  did ask for was never built — run 19's rewrite of the same words had kept every one. What the owner typed comes with
 *  the goal (`store-goals.ts owner`), never only the rewrite — and never looked up by time: `/plan` was a command turn,
 *  the lookup took the chat question before it, and the plan built the question (task row 102). */
const OWNED = 'The owner\'s own words follow the goal: the goal line is the chat\'s summary of them and may leave things out. Every feature, page and part they name gets its task, called what they called it, and nothing they did not ask for is added. Where their words only agree to what the chat proposed ("yes", "go ahead"), the goal line is what they agreed to: plan it as written.';

const RE_ASK = 'That was not the schema. Answer with the JSON object only, no prose, no fences.';
/** **What a plan is told beside it, never asked again for** (the owner, 2026-12-05: "Briefy may add proof, never replace
 *  what the agent knows"). Each was a re-ask, or a refusal on the last answer that ran the goal as one task. */
const MISPLACED = 'note: not where the repo has a file of that name —';
const PARAPHRASED = 'note: carried as written, not word for word from the goal —';
const UNORDERED = 'note: says it comes after another task, with no depends_on —';
const UNNEEDED = 'note: waits on another task and names nothing it takes from it —';
const CHAINED = 'note: each task waits on the one before; parts that need only the first could run side by side';

/** The map's lines a plan is shown: its preface and the thirty files the goal's words point to first. */
const MAP_LINES = 31;
/** The repo's paths a misplaced file is said beside. */
const ELSEWHERE = 2;

/** A planned file not in the tree while a file of its name is, elsewhere in it: the plan guessed the folder. */
const misplaced = (plan: Plan, known: ReadonlySet<string>): readonly string[] => {
  const where = new Map<string, string[]>();
  for (const path of known) if (/\.\w+$/u.test(path)) where.set(posix.basename(path), [...(where.get(posix.basename(path)) ?? []), path]);
  return plan.tasks.flatMap((t) => (t.files ?? []).map(keyOf).flatMap((f) => (known.has(f) || !where.has(posix.basename(f)) ? [] : [`${f} — not in the repo; it has ${(where.get(posix.basename(f)) ?? []).slice(0, ELSEWHERE).join(', ')}`])));
};

/** What is already moving, so the plan does not re-order work a worker is doing right now (pain 5). */
const boardLines = (store: Store): string => {
  const rows = store.tasks();
  if (!rows.ok) return 'nothing';
  const live = rows.value.filter((r) => r.state === 'running' || r.state === 'queued' || r.state === 'verifying').slice(-PLAN.boardLines);
  return live.map((r) => `#${r.id} ${r.state}: ${r.brief.split('\n')[0] ?? ''}`).join('\n') || 'nothing';
};

/** **Each task inside its legs** (the owner, 2026-10-15): #250, #316 and #321 were each one task and each ran 13 legs
 *  against the 12-leg cap. The budget is two thirds of the cap the tasks will run under, never a number of its own, and
 *  the goal's size line (`estimate.ts sizeOf`) is the evidence it is read beside. */
const budget = (sized: Sized): string =>
  `Each task must finish inside ${String(sized.mark)} of the ${String(sized.cap)} legs a task may take — about ${String(SIZE.legsPerChange)} legs a separate change and ${String(SIZE.legsPerFile)} a file it edits — so split work that would not into ordered tasks, each depending on the one before where it builds on it.`;

/** The planner's input (`aside-input.ts`): the rules, then the card and the repo map, then what changes from one
 *  goal to the next — the board, the goal, its size and the owner's own words — last. `findings`: a follow-up's indexed
 *  investigation findings (`FINDING_IDS`). */
type PlanInputOptions = { readonly line: string; readonly owner: string; readonly card: string; readonly board: string; readonly effort: Effort; readonly map: readonly string[]; readonly sized: Sized; /** Measured finished share by length (`size-reliability.ts sizeLimitLine`); empty, none said. */ readonly measured?: string; readonly findings?: ReadonlyMap<string, string> | undefined; readonly report?: string | undefined };
const inputRules = (o: PlanInputOptions, owner: { readonly included: boolean }): string => {
  return [...RULES, ...(indexed(o.findings) ? [FINDING_IDS] : []), budget(o.sized), OUTWARD, DONE, ...(atLeast(o.effort, 'high') ? [] : [AT_ONCE]), ...(owner.included ? [OWNED] : [])].join('\n');
};
export const planInput = (o: PlanInputOptions): AsideInput => {
  const owned = o.owner !== '' && !o.line.includes(o.owner);
  return {
    rules: inputRules(o, { included: owned }),
    parts: [
      { name: 'card', head: 'Project:\n', text: o.card, stable: true },
      { name: 'map', head: 'Repo map — plan with these paths:\n', text: o.map.join('\n'), stable: true },
      { name: 'board', head: 'Already running:\n', text: o.board, stable: false },
      { name: 'goal', head: 'Goal: ', text: o.line, stable: false },
      { name: 'report', head: 'Investigation context (carry indexed findings by ID):\n', text: o.report ?? '', stable: false },
      { name: 'size', head: 'Size: ', text: o.sized.line, stable: false },
      { name: 'measured', head: 'Measured: ', text: o.measured ?? '', stable: false },
      { name: 'owner', head: "The owner's own words:\n", text: owned ? o.owner : '', stable: false },
    ],
  };
};

/** What the planner is shown of the code, off its arm (S2): the map for the goal's words and the tree's paths. */
const codeFor = async (repo: string, line: string, step: (text: string) => void): Promise<{ readonly map: readonly string[]; readonly known: ReadonlySet<string> | null }> => {
  if (process.env['BRIEFY_PLAN_MAP'] !== '1' || repo === '') return { map: [], known: null };
  step('mapping the repo');
  return { map: (await mapFor({ repo, base: 'HEAD', line })).slice(0, MAP_LINES), known: await pathsAt(repo, 'HEAD') };
};

const FINDING_ID = /^F\d+$/u;

/** Only Goal and owner passages, plus indexed findings, are what a carry is read against. */
type CarrySource = { readonly goal: readonly string[]; readonly findings: ReadonlyMap<string, string> | undefined };

/** A carry that is neither the goal's own words nor a known finding: said, never dropped or rewritten. */
const carryFault = (carry: string, o: CarrySource): string | null => {
  if (o.findings !== undefined && FINDING_ID.test(carry)) return o.findings.has(carry) ? null : `unknown investigation finding ${carry}`;
  return o.goal.some((text) => text.includes(carry)) ? null : carry;
};

/** Unknown report references or carries that are not the goal's own words, said with the task they are on. */
const paraphrased = (plan: Plan, o: CarrySource): readonly string[] =>
  plan.tasks.flatMap((t, i) => (t.carries ?? []).flatMap((c) => {
    const fault = carryFault(c, o);
    return fault === null ? [] : [`task ${String(i)}: ${fault}`];
  }));

/** Only an accepted plan is expanded: the card, saved plan and worker briefs all receive the canonical text. */
const expanded = (plan: Plan, findings: ReadonlyMap<string, string> | undefined): Plan =>
  findings === undefined ? plan : { ...plan, tasks: plan.tasks.map((t) => ({
    ...t,
    ...(t.carries === undefined ? {} : { carries: t.carries.map((c) => FINDING_ID.test(c) ? findings.get(c) ?? c : c) }),
  })) };

/** Tasks whose line says they come after another while their depends_on is empty (S149) — never task 0, which has no
 *  task before it to come after (g166, 2026-10-28). */
const unordered = (plan: Plan): readonly string[] => plan.tasks.flatMap((t, i) => (i > 0 && t.depends_on.length === 0 && AFTER.test(t.line) ? [`task ${String(i)}: ${t.line}`] : []));

type Read = CarrySource & { readonly known: ReadonlySet<string> | null; readonly effort: Effort };
/** What the card says beside a plan: the folders it guessed (S2, on the arm), the goal's words it reworded (S200), the
 *  order it said and did not set (S149), the links nothing explains (S203), a chain below `high`, and a plan longer
 *  than asked for. The plan runs as the agent wrote it. */
const notesOf = (plan: Plan, o: Read): readonly string[] => ([
  [MISPLACED, o.known === null ? [] : misplaced(plan, o.known)],
  [PARAPHRASED, paraphrased(plan, o)],
  [UNORDERED, unordered(plan)],
  [UNNEEDED, unneeded(plan)],
  [CHAINED, !atLeast(o.effort, 'high') && oneChain(plan) ? [''] : []],
  [`note: ${String(plan.tasks.length)} tasks, more than the ${String(PLAN.maxTasks)} asked for`, plan.tasks.length > PLAN.maxTasks ? [''] : []],
] as const).flatMap(([head, lines]) => (lines.length === 0 ? [] : [oneBased(`${head} ${lines.join('; ')}`.trim(), plan.tasks.length)]));

/** An input over the planner's budget: said in the daemon log and returned, with no call made. */
const unplanned = (why: string): Result<Plan, string> => {
  log(`the goal was not planned: ${why}`);
  return err(`the goal was not planned: ${why}`);
};

const acceptedPlan = (plan: Plan, o: Read): Plan => {
  const notes = [...(plan.notes ?? []), ...notesOf(plan, o)]
  return { ...expanded(numbered(takeTurns(plan)), o.findings), ...(notes.length === 0 ? {} : { notes }) };
};

/** One answer, and once more only where it was not the schema: a plan that parsed is taken as written, with notes. */
const planned = async (once: Once, prompt: string, o: Read & { readonly step: (text: string) => void; readonly worker: boolean }): Promise<PlanResult> => {
  let ask = prompt;
  let last = 'the planner said nothing';
  for (let attempt = 0; attempt < PLAN.attempts; attempt += 1) {
    o.step(o.worker ? (attempt === 0 ? 'reading the code and writing the plan' : 'reading the code and writing the plan again') : (attempt === 0 ? 'writing the plan' : 'writing the plan again'));
    const answered = await once(ask, PLAN.maxOutputTokens);
    if (!answered.ok) return { ok: false, error: answered.error, vendor: true };
    const plan = parsePlan(answered.value, { allowEmpty: true });
    if (plan !== null) return ok(acceptedPlan(plan, o));
    last = answered.value;
    ask = `${prompt}\n\n${RE_ASK}\nYour last answer was:\n${last}`;
  }
  return err(`the planner did not answer with a plan: ${last.slice(0, PLAN.predecessorChars)}`);
};

/** Who hears the planner's steps: the goal's own planning line (`goal-planning.ts planningOf`), or no one. */
const stepOf = (followup: Parameters<Planner>[2]): ((text: string) => void) => followup?.step ?? ((): void => undefined);

/** Indexed report findings go through their IDs, not the literal-carry substring check. */
const indexedReport = (followup: NonNullable<Parameters<Planner>[2]>): string =>
  followup.findings === undefined ? '' : followup.report ?? '';

const literalGoal = (line: string, followup: NonNullable<Parameters<Planner>[2]>): string =>
  line.replace(indexedReport(followup), '');

/** Keep the original sealed caller, including its held prefix, on the direct path. */
const plannerSource = (o: { readonly worker: boolean; readonly once: Once; readonly answer: WorkerAnswer | undefined; readonly goalId: string | undefined; readonly goalAt?: number; readonly parentRequest?: RequestIdentity }): Once =>
  o.worker ? (prompt) => o.answer?.(prompt, { mode: 'investigate', ...(o.goalId === undefined ? {} : { goalId: o.goalId }), ...(o.goalAt === undefined ? {} : { goalAt: o.goalAt }), ...(o.parentRequest === undefined ? {} : { parentRequest: o.parentRequest }) }) ?? Promise.resolve(err('no worker is available to plan the goal')) : o.once;

const workerPlans = (o: { readonly ownCalls?: () => boolean }): boolean => o.ownCalls?.() === true;

const plannerBinding = (o: { readonly store: Store; readonly repo: string }, goalId: string | undefined): Result<{ readonly bill: Bill; readonly goalAt?: number; readonly parentRequest?: RequestIdentity }, string> => {
  if (goalId === undefined) return ok({ bill: {} });
  const goal = o.store.goal(goalId);
  if (!goal.ok || goal.value === null) return err('the planning goal is unavailable');
  const goalAt = goal.value.at, parent = accountingParent(o.store, o.repo, { goalId, goalAt });
  if (!parent.ok) return err(parent.error.message);
  return ok({ bill: { goalId, goalAt, request: parent.value, role: 'planner' }, goalAt, parentRequest: parent.value });
};

const parentedPlanner = (o: { readonly ownCalls?: () => boolean; readonly once: Once; readonly onceFor?: (bill: Bill) => Once; readonly worker?: WorkerAnswer }, binding: { readonly worker: boolean; readonly bill: Bill; readonly goalAt?: number; readonly parentRequest?: RequestIdentity }, goalId: string | undefined): Once => {
  const billed = goalId === undefined ? o.once : o.onceFor?.(binding.bill) ?? o.once;
  return plannerSource({ worker: binding.worker, once: billed, answer: o.worker, goalId, ...(binding.goalAt === undefined ? {} : { goalAt: binding.goalAt }), ...(binding.parentRequest === undefined ? {} : { parentRequest: binding.parentRequest }) });
};

export const createPlanner =
  (o: { readonly once: Once; readonly onceFor?: (bill: Bill) => Once; readonly store: Store; readonly repo: string; readonly ownCalls?: () => boolean; readonly worker?: WorkerAnswer; readonly effort?: () => Effort; /** This repo's leg cap (P14); absent, the default. */ readonly legs?: () => number }): Planner =>
  async (line, owner = '', followup = {}) => {
    const effort = o.effort?.() ?? DEFAULT_EFFORT;
    const binding = plannerBinding(o, followup.goalId);
    if (!binding.ok) return binding;
    const worker = workerPlans(o);
    const once = parentedPlanner(o, { ...binding.value, worker }, followup.goalId);
    const step = stepOf(followup);
    const code = await codeFor(o.repo, line, step);
    const sized = sizedIn(o.store, o.repo, line, { cap: o.legs?.() ?? KILL.maxLegs, inRepo: await repoFilesIn(o.repo, line) });
    step('reading the project card');
    const literal = literalGoal(line, followup);
    const card = compileMemory(o.store, o.repo, followup).card;
    const input = planInput({ line: literal, owner, card, board: boardLines(o.store), effort, map: code.map, sized, measured: sizeLimitLine(taskRows(o.store), o.repo), findings: followup.findings, report: indexedReport(followup) });
    const goal = input.parts.filter((p) => ['goal', 'owner'].includes(p.name)).map((p) => p.text);
    const stable = [input.rules, ...input.parts.filter((p) => p.stable && p.text !== '').map((p) => `${p.head ?? ''}${p.text}`)].join('\n\n');
    const built = assembled(input, { budget: plannerInputBudget(stable, `${line}\n${owner}`), ...(once.held === undefined ? {} : { held: once.held() }) });
    return built.ok ? planned(once, built.value.prompt, { known: code.known, effort, goal, findings: followup.findings, step, worker }) : unplanned(built.error);
  };
