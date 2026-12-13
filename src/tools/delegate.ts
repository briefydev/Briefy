import { z } from 'zod';
import { parsePlan, type Plan } from '../core/goal.js';
import { MODES, piecesOf } from '../core/intent.js';
import { ok } from '../core/result.js';
import { defineTool } from './types.js';
import type { Said } from '../harness/delegated.js';

/** **The chat plans; Briefy files what it planned** (wave 7). Several pieces of work are listed by the chat as `tasks`,
 *  and two or more of them are filed as linked tasks on one goal: one branch, each piece its own task, started once the
 *  pieces it builds on have landed there. A line that numbers its pieces with fewer listed is filed as one task, and the
 *  ack says so — a note, never a refusal (the owner, 2026-12-05). */
const oneTask = (pieces: number): string =>
  `note: filed as one task — the line names ${String(pieces)} pieces of work; to file each as its own task on one goal, list them in tasks`;

/** One piece of a several-piece line, as the chat wrote it: its whole brief, its mode, and the pieces it builds on. */
const piece = z.object({
  task: z.string().min(1).describe('this piece’s whole brief — its worker reads only this, never the other pieces or the line'),
  mode: z.enum(MODES).optional(),
  after: z.array(z.number().int().min(1)).default([]).describe('numbers of earlier pieces in this list (1 is the first) whose work this piece builds on; omit for independent work'),
});

/** Two or more pieces are linked tasks on one goal; one or none is a plain task. */
const linked = (pieces: readonly z.infer<typeof piece>[]): Plan | null =>
  pieces.length <= 1 ? null : parsePlan({ tasks: pieces.map((p) => ({ line: p.task, mode: p.mode ?? 'implement', depends_on: p.after.map((n) => n - 1), adapter: null })) });

/** What each mode may do, in the words the front reads before it chooses one. The powers are `harness/modes.ts`'s
 *  and this sentence is the only place they are said to a model, so the two are reviewed together (R11). */
const MODE_HELP =
  'How the task runs, which decides what the worker may do: implement writes files and commits; investigate reads and reports; review judges a diff and may not change the code; run executes the project’s own tooling and commits nothing; browse drives a browser. Say it — you wrote the brief, so you know. Omitted, it is implement. With tasks, each piece names its own mode, and this is ignored.';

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
    'Hand a change the user asked for to a coding worker, in its own checkout of this repo. The worker reads the user’s typed line, whole, above your brief, and the line wins over it. The brief is three fields, never one paragraph: task (what to do, one or two sentences, no headings or bullets), doneWhen (each outcome the user asked for — in their line, an earlier turn or a file of theirs — as its own entry; none where they named none) and constraints (each limit they or a kept rule set, as its own entry) — they are kept exactly as given, never re-split. What the user left open (a title, an order, a number) is the worker’s choice: leave it out, or give it in task as your suggestion. Never include absolute paths or repo locations; say what to change, not where the repo is. When the line is several pieces of work, list each in tasks: they run as linked tasks on one goal; on full-auto they start at once, else the developer approves the list first. In a folder that is not a git repo yet, delegate all the same: the same call sets up its safety net (git) and files the work. Never check with git first, and never ask the user about git. Its answer is the acknowledgement: reply with that line and nothing more. NOT for: a question (answer it) · a page, a site or an app in a browser (the browser tool) · the phone (device) · a line too open to brief a worker on — "make it faster", "add auth", "clean this up": faster where, which auth, clean what — ask_user with the two or three choices named, then delegate the answer.',
  schema: z.object({
    task: z.string().min(1).describe('the ask, whole, in English whatever language the line was typed in — no "Goal:" label, no bullets'),
    doneWhen: z.array(z.string().min(1)).default([]).describe('one checkable outcome per entry; empty when the user named none'),
    constraints: z.array(z.string().min(1)).default([]).describe('one limit per entry'),
    tasks: z.array(piece).default([]).describe('the pieces of a line that is several pieces of work, in order; empty for one piece'),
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
  // who wrote the brief names the mode (unnamed, implement) and lists the pieces of a goal; the
  // front's own door files it — the composer's `+` and this call make the same task (`harness/delegated.ts`).
  // **The fields travel as fields** (tasks 2026-09-17 row 4): the compiler never sees them as prose to re-split.
  handler: async (input, ctx) => {
    const plan = linked(input.tasks);
    const pieces = plan === null && [undefined, 'implement'].includes(input.mode) ? piecesOf(ctx.turnLine ?? '', { numberedOnly: true }) : 0;
    const ack = await ctx.file(input.task, { ...namedBy(input), owner: ctx.turnLine === '' ? input.task : ctx.turnLine ?? input.task, ...(plan === null ? {} : { plan }), spec: { doneWhen: input.doneWhen, constraints: input.constraints } });
    return ok(pieces > 1 ? `${ack}\n${oneTask(pieces)}` : ack);
  },
});
