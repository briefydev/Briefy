import { z } from 'zod';
import { parsePlan, turnedGreen, type Plan } from '../core/goal.js';
import { MODES } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { defineTool } from './types.js';
import type { Said } from '../harness/delegated.js';

/** The declared checks a piece of work is to turn green, by name: the filing door refuses one the project does not declare. */
const CHECKS = z.array(z.string().min(1)).default([]);

/** **The chat plans; Briefy files what it planned** (wave 7): pieces that build on each other are its `tasks`, jobs of
 *  their own are a call each, and nothing here counts them. One piece, as the chat wrote it: its whole brief, its mode, and the pieces it builds on. */
const piece = z.object({
  task: z.string().min(1).describe('this piece’s whole brief — its worker reads only this, never the other pieces or the line'),
  title: z.string().optional().describe('two to five words that tell this piece from the others'),
  mode: z.enum(MODES).optional(),
  after: z.array(z.number().int().min(1)).default([]).describe('numbers of earlier pieces in this list (1 is the first) whose work this piece builds on; omit for independent work'),
  checks: CHECKS.describe('names of the project’s declared checks this piece is to turn green; empty otherwise'),
});

/** Two or more pieces are linked tasks on one goal; one or none is a plain task. */
const linked = (pieces: readonly z.infer<typeof piece>[]): Plan | null =>
  pieces.length <= 1 ? null : parsePlan({ tasks: pieces.map((p) => ({ line: p.task, title: p.title, mode: p.mode ?? 'implement', depends_on: p.after.map((n) => n - 1), ...(p.checks.length === 0 ? {} : { checks: p.checks }), adapter: null })) });

/** The checks a lone task is to turn green, a single listed piece's among them; a goal's stay on its pieces. Refused where
 *  they would be run on nothing: beside a goal's pieces, or on work with no change to check. */
const checksOf = (input: { readonly mode?: (typeof MODES)[number] | undefined; readonly checks: readonly string[]; readonly tasks: readonly z.infer<typeof piece>[] }): Result<readonly string[], string> => {
  const goal = input.tasks.length > 1, checks = goal ? input.checks : [...new Set([...input.checks, ...input.tasks.flatMap((t) => t.checks)])];
  if (goal && checks.length > 0) return err('not filed: with tasks, name each check on the piece that turns it green');
  const idle = (goal ? input.tasks : [{ mode: input.mode, checks }]).some((t) => t.checks.length > 0 && (t.mode ?? 'implement') !== 'implement');
  return idle ? err('not filed: checks are run on implement work only') : ok(checks);
};

/** What each mode may do, in the words the front reads before it chooses one. The powers are `harness/modes.ts`'s
 *  and this sentence is the only place they are said to a model, so the two are reviewed together (R11). */
const MODE_HELP =
  'How the task runs, which decides what the worker may do: implement writes files and commits; investigate reads and reports; review judges a diff and may not change the code; run executes the project’s own tooling and commits nothing; browse drives a browser. Say it — you wrote the brief, so you know. Omitted, it is implement. With tasks, each piece names its own mode, and this is ignored.';

/** The fields the call named, as the filing door reads them: only those it named. */
const namedBy = (input: { readonly mode?: (typeof MODES)[number] | undefined; readonly onGoal?: string | undefined; readonly depends_on?: readonly string[] | undefined; readonly project?: string | undefined; readonly review?: 'full' | undefined; readonly commits?: 'separate' | undefined }): Pick<Said, 'mode' | 'onGoal' | 'dependsOn' | 'project' | 'review' | 'commits'> => ({
  ...(input.mode === undefined ? {} : { mode: input.mode }), ...(input.onGoal === undefined ? {} : { onGoal: input.onGoal }), ...(input.depends_on === undefined ? {} : { dependsOn: input.depends_on }), ...(input.project === undefined ? {} : { project: input.project }), ...(input.review === undefined ? {} : { review: input.review }), ...(input.commits === undefined ? {} : { commits: input.commits }),
});

export const delegate = defineTool({
  name: 'delegate',
  description:
    // What a line wants — an answer, or work — is said once, in the chat's own instructions (`prefix-segments.ts ROUTING`).
    // **The brief adds to the typed line, and never speaks for it** (2026-11-29). "Each checkable outcome as its own entry"
    // had the chat write outcomes of its own choosing — a title, a clip order, a speed — for a film it had not seen, and
    // each was judged as the owner's. The line itself reaches the worker now (`delegated.ts typedBy`).
    'Hand a change the user asked for to a coding worker, in its own checkout of this repo. The worker reads the user’s typed line, whole, above your brief, and the line wins over it. The brief is three fields, never one paragraph: task (what to do, one or two sentences, no headings or bullets), doneWhen (each outcome the user asked for — in their line, an earlier turn or a file of theirs — as its own entry; none where they named none) and constraints (each limit they or a kept rule set, as its own entry) — they are kept exactly as given, never re-split. How it ends reaches you here by itself: with nothing else left to do, end your answer, and never sleep or poll for it. What the user left open (a title, an order, a number) is the worker’s choice: leave it out, or give it in task as your suggestion. Never include absolute paths or repo locations; say what to change, not where the repo is. Separate jobs are separate calls, made together: each runs, is reviewed and merges on its own. Only pieces that build on each other, or that the user wants landed as one, go in tasks: linked tasks on one goal. In a folder that is not a git repo yet, delegate all the same: the same call sets up its safety net (git) and files the work. Never check with git first, and never ask the user about git. NOT for: a question (answer it) · a page, a site or an app in a browser (the browser tool) · the phone (device) · a line too open to brief a worker on — "make it faster", "add auth", "clean this up": faster where, which auth, clean what — ask_user with the two or three choices named, then delegate the answer.',
  schema: z.object({
    task: z.string().min(1).describe('the ask, whole, in English whatever language the line was typed in — no "Goal:" label, no bullets'),
    doneWhen: z.array(z.string().min(1)).default([]).describe('one checkable outcome per entry; empty when the user named none'),
    checks: CHECKS.describe('the names of the checks this project declares in .briefy.json that the user asked to have made to pass (its tests, its build, its lint), exactly as declared, e.g. ["test"]; empty otherwise. Briefy then runs each whole and sends the work back while it is red, even where it was already failing before the task began. Only for implement work; with tasks, name them on the piece that turns them green'),
    constraints: z.array(z.string().min(1)).default([]).describe('one limit per entry'),
    tasks: z.array(piece).default([]).describe('pieces that build on each other, in order; empty for a job of its own'),
    onGoal: z.string().regex(/^g\d+$/u).optional().describe('the id of a goal the board lists, not merged yet, that this change fixes or extends: it starts from that goal’s branch and lands back on it — say it whenever the work touches what only that goal built; the board names each goal’s state'),
    depends_on: z.array(z.string().regex(/^[1-9]\d*$/u)).optional().describe('IDs of already filed tasks whose results this task uses, e.g. ["3815"], never plan indexes. For "A, then B using A", file A first and pass its returned ID here when filing B on the same goal. B waits until A is reviewed and landed on that goal’s branch; words such as "after task #3815" in the brief do not create a wait. Omit for independent work.'),
    mode: z.enum(MODES).describe(MODE_HELP).optional(),
    review: z.literal('full').optional().describe('"full" only where the user asked for this work to be reviewed carefully or in depth: a reviewer’s session reads it, however small. Left out, Briefy sizes the review by the change'),
    commits: z.literal('separate').optional().describe('"separate" only where the user asked for the work to land as separate commits: its commits are then kept, under a merge commit. The answer says how the work will land; tell the user where the repository’s .briefy.json overrides them'),
    project: z.string().min(1).optional().describe('where this work belongs: a project you made before, by its name, or "new: <short name>" — a new project, its folder called that name (a few words: who or what it is for) — when the line is for another client or purpose than this folder, or where no project lives. Omitted, it is filed here, or where no project lives, in a new one named by the date'),
  }),
  permission: 'read',
  cost: 'llm',
  changes: (input) => (input.tasks.length > 1 ? input.tasks : [input]).some(({ mode = 'implement' }) => mode === 'implement' || mode === 'run'),
  // What comes back is the ack the composer's line would have got — `→ implement #12 · done when: …`, a plan's
  // card line, or the reason nothing was filed — so the model reads the same words the developer sees. The one
  // who wrote the brief names the mode (unnamed, implement) and lists the pieces of a goal; the
  // front's own door files it — the composer's `+` and this call make the same task (`harness/delegated.ts`).
  // **The fields travel as fields** (tasks 2026-09-17 row 4): the compiler never sees them as prose to re-split.
  handler: async (input, ctx) => {
    const checks = checksOf(input);
    if (!checks.ok) return checks;
    const pieces = linked(input.tasks), plan = pieces === null ? null : { ...pieces, review: input.review, commits: input.commits };
    return ok(await ctx.file(input.task, { ...namedBy(input), owner: ctx.turnLine === '' ? input.task : ctx.turnLine ?? input.task, ...(plan === null ? {} : { plan }), ...(checks.value.length === 0 ? {} : { checks: checks.value }), spec: { doneWhen: [...input.doneWhen, ...checks.value.map(turnedGreen)], constraints: input.constraints } }));
  },
});
