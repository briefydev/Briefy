import { z } from 'zod';
import { MODES, piecesOf } from '../core/intent.js';
import { ok } from '../core/result.js';
import { defineTool } from './types.js';
import type { Said } from '../harness/delegated.js';

/** **A line of several pieces is one goal** (proof run 16, 2026-09-26). "Features (1)…(5) … separate pull requests,
 *  one per feature … merge each PR into main before starting the next one": the front filed the first as a task on
 *  its own, said the rest "ship in later PRs", and nothing ever filed them — it did the same again when told to
 *  continue. A goal is the owner's answer to that line (2026-09-25: one PR per task inside a goal, merged in order),
 *  so a typed line asking to ship pieces apart is filed as a goal, never refused (the owner, 2026-12-05), and said so. */
const oneGoal = (pieces: number): string =>
  `note: filed as a goal — the line asks for ${String(pieces)} pieces of work, each its own pull request; the goal files each as its own task and merges their PRs in order`;

/** What each mode may do, in the words the front reads before it chooses one. The powers are `harness/modes.ts`'s
 *  and this sentence is the only place they are said to a model, so the two are reviewed together (R11). */
const MODE_HELP =
  'How the task runs, which decides what the worker may do: implement writes files and commits; investigate reads and reports; review judges a diff and may not change the code; run executes the project’s own tooling and commits nothing; browse drives a browser. Say it — you wrote the brief, so you know. Omitted, the words are classified. With goal: true it is the plan that names a mode per task, and this is ignored.';

/** The fields the call named, as the filing door reads them: only those it named. */
const namedBy = (input: { readonly mode?: (typeof MODES)[number] | undefined; readonly onGoal?: string | undefined; readonly depends_on?: readonly string[] | undefined; readonly project?: string | undefined }): Pick<Said, 'mode' | 'onGoal' | 'dependsOn' | 'project'> => ({
  ...(input.mode === undefined ? {} : { mode: input.mode }), ...(input.onGoal === undefined ? {} : { onGoal: input.onGoal }), ...(input.depends_on === undefined ? {} : { dependsOn: input.depends_on }), ...(input.project === undefined ? {} : { project: input.project }),
});

export const delegate = defineTool({
  name: 'delegate',
  description:
    // What a line wants — an answer, or work — is said once, in the chat's own instructions (`prefix-segments.ts ROUTING`).
    // **The brief adds to the typed line, and never speaks for it** (2026-11-29). "Each checkable outcome as its own entry"
    // had the chat write outcomes of its own choosing — a title, a clip order, a speed — for a film it had not seen, and
    // each was judged as the owner's. The line itself reaches the worker now (`delegated.ts typedBy`).
    'Hand a change the user asked for to a coding worker, in its own checkout of this repo. The worker reads the user’s typed line, whole, above your brief, and the line wins over it. The brief is three fields, never one paragraph: task (what to do, one or two sentences, no headings or bullets), doneWhen (each outcome the user asked for — in their line, an earlier turn or a file of theirs — as its own entry; none where they named none) and constraints (each limit they or a kept rule set, as its own entry) — they are kept exactly as given, never re-split. What the user left open (a title, an order, a number) is the worker’s choice: leave it out, or give it in task as your suggestion. Never include absolute paths or repo locations; say what to change, not where the repo is. Set goal: true when the line is several pieces of work — it is then planned into tasks: on full-auto they start at once, on any other dial the developer approves the plan first. In a folder that is not a git repo yet, delegate all the same: the same call sets up its safety net (git) and files the work. Never check with git first, and never ask the user about git. Its answer is the acknowledgement: reply with that line and nothing more. NOT for: a question (answer it) · a page, a site or an app in a browser (the browser tool) · the phone (device) · a line too open to brief a worker on — "make it faster", "add auth", "clean this up": faster where, which auth, clean what — ask_user with the two or three choices named, then delegate the answer.',
  schema: z.object({
    task: z.string().min(1).describe('the ask, whole, in English whatever language the line was typed in — no "Goal:" label, no bullets'),
    doneWhen: z.array(z.string().min(1)).default([]).describe('one checkable outcome per entry; empty means the mode’s own default'),
    constraints: z.array(z.string().min(1)).default([]).describe('one limit per entry'),
    goal: z.boolean().default(false),
    onGoal: z.string().regex(/^g\d+$/u).optional().describe('a goal not merged yet (g1) this change fixes or extends: it starts from that goal’s branch and lands back on it — say it whenever the work touches what only that goal built; the board names each goal’s state'),
    depends_on: z.array(z.string().regex(/^[1-9]\d*$/u)).optional().describe('IDs of already filed tasks whose results this task uses, e.g. ["3815"], never plan indexes. For "A, then B using A", file A first and pass its returned ID here when filing B on the same goal. B waits until A is reviewed and landed on that goal’s branch; words such as "after task #3815" in the brief do not create a wait. Omit for independent work.'),
    mode: z.enum(MODES).describe(MODE_HELP).optional(),
    project: z.string().min(1).optional().describe('where this work belongs: a project you made before, by the name the state lists, or "new: <short name>" — a new project, its folder called that name (a few words: who or what it is for) — when the line is for another client or purpose than this folder, or where no project lives. Omitted, it is filed here, or where no project lives, in a new one named by the date'),
  }),
  permission: 'read',
  cost: 'llm',
  message: true,
  // What comes back is the ack the composer's line would have got — `→ implement #12 · done when: …`, a plan's
  // card line, or the reason nothing was filed — so the model reads the same words the developer sees. The one
  // who wrote the brief names the mode (unnamed, the classifier reads it) and says whether it is a goal; the
  // front's own door files it — the composer's `+` and this call make the same task (`harness/delegated.ts`).
  // **The fields travel as fields** (tasks 2026-09-17 row 4): the compiler never sees them as prose to re-split.
  handler: async (input, ctx) => {
    const pieces = piecesOf(ctx.turnLine ?? '', { numberedOnly: true });
    const asGoal = !input.goal && [undefined, 'implement'].includes(input.mode) && pieces > 1;
    const ack = await ctx.file(input.task, { ...namedBy(input), owner: ctx.turnLine === '' ? input.task : ctx.turnLine ?? input.task, goal: input.goal || asGoal, spec: { doneWhen: input.doneWhen, constraints: input.constraints } });
    return ok(asGoal ? `${ack}\n${oneGoal(pieces)}` : ack);
  },
});
