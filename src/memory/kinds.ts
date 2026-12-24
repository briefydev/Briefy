// What memory is made of (R15): each kind compiles into a different place, so the kind is part of the fact.
import { z } from 'zod';
import { goalKey } from './store-flows.js';

/** Every kind, in the order the docs say them. */
export const MEMORY_KINDS = ['rule', 'feedback', 'project', 'user', 'reference', 'task', 'decision', 'workflow'] as const;
export const memoryKind = z.enum(MEMORY_KINDS);
export type MemoryKind = z.infer<typeof memoryKind>;

/** One sentence per kind; tool descriptions and docs are built from this, never retyped. */
export const KIND_HELP: Readonly<Record<MemoryKind, string>> = {
  rule: 'must be followed',
  feedback: 'how the user likes things',
  project: 'a fact about this repo',
  user: 'about the person',
  reference: 'a link',
  task: 'applies to one task',
  decision: 'a choice that was made, and why',
  workflow: 'a goal done the same way on two sites, as steps with slots',
};

/** The kinds a person or the front files. A workflow (T9) is not one: the curator learns it from a goal done
 *  on two sites, and a line filed as one would be offered to the planner as a plan — so the `remember` tool does
 *  not take it, and the curator refuses one that is not its own shape. */
export const filedKind = memoryKind.exclude(['workflow']);

/** What a workflow memory opens with: the goal, in the words the flows were kept under (`browser/workflows.ts`
 *  writes it, one shape). */
const WORKFLOW_HEAD = /^workflow “([^”]+)” — /u;
/** The goal a workflow memory is for, or null for a text that is not one. */
export const workflowGoal = (text: string): string | null => WORKFLOW_HEAD.exec(text)?.[1] ?? null;
/** A workflow is about its goal: two workflows for one goal are one fact, whatever their steps say — the words
 *  of two shapes overlap however different the goals, so the curator does not score them (T9). */
export const workflowSubject = (text: string): string | null => {
  const goal = workflowGoal(text);
  return goal === null ? null : goalKey(goal);
};

/** The one shape a decision is filed in (T27): the choice, what it was chosen over, and the numbers that settled
 *  it — so nobody flips it later without new numbers. The curator's word on one with no reason says it, and
 *  `/decisions` when the ledger is empty (R7); the `remember` tool takes its two halves in two fields. */
export const DECISION_SHAPE = '<X> over <Y> because <Z> on <metric>, <N> runs (<E-n or source>, <date>)';

/** What a memory is, in the words that refuse a longer one: the curator past `MEMORY.textMax`, and `memory.restore`
 *  on the wire before it (row 41, R7). */
export const ONE_FACT = 'a memory is one fact, not a file; keep the file in the repo and remember where it is';

/** Read from the first space of a run only: tried from inside a run of spaces it cost the square of the run. */
const WHY = /(?<!\s)\s+because\s+/iu;

/** A worker's report says a decision in one line: "use X because Y" → decision "use X", why "Y"; a line with no because
 *  keeps its why empty. */
export const splitWhy = (text: string): { readonly text: string; readonly why: string } => {
  const m = WHY.exec(text);
  return m?.index === undefined ? { text, why: '' } : { text: text.slice(0, m.index), why: text.slice(m.index + m[0].length) };
};

/** A worker's decision is kept only with numbers in its because — the `/decisions` shape (`DECISION_SHAPE`).
 *  One without them is a choice this task made, and it stays on this task's own report, never in the next brief. */
export const measured = (why: string): boolean => /\d/u.test(why);

/** A repo's own facts (A7 step 7): what this codebase is and what was decided in it. Rules, feedback and who the
 *  developer is are theirs, not the repo's, and stay global. */
export const SCOPED_KINDS: ReadonlySet<MemoryKind> = new Set(['project', 'decision']);

/** Who a fact came from decides how long it lives (pain 3): people are believed until corrected; workers infer,
 *  so their facts expire unless reconfirmed; a scan is replaced by the next scan. `chat`: the chat's model wrote it
 *  down from the conversation (`remember`) — kept as long as the person's own, and never taken for their words. */
export const provenance = z.enum(['user', 'chat', 'worker', 'scan', 'curator']);
export type Provenance = z.infer<typeof provenance>;

/** When the person kept a fact of theirs: `here` since they were asked who keeps one, `before` that. */
export const keptWhen = z.enum(['here', 'before']);
type Whose = { readonly owner?: true | undefined; readonly before?: true | undefined };
/** Whose a row is as an event says it once the row is gone… */
export const whoseSaid = (m: Whose): { readonly owner?: true; readonly kept?: z.infer<typeof keptWhen> } => (m.owner === true ? { owner: true, kept: m.before === true ? 'before' : 'here' } : {});
/** …and as the row put back has it. An event written before `kept` was cannot say, so that row is `before`. */
export const whoseRead = (e: { readonly owner?: true | undefined; readonly kept?: z.infer<typeof keptWhen> | undefined }): Whose => (e.owner === true ? { owner: true, ...(e.kept === 'here' ? {} : { before: true }) } : {});

export const proposalSchema = z.object({
  text: z.string().min(1),
  kind: memoryKind.default('feedback'),
  tags: z.array(z.string()).default([]),
  /** Who proposed it: a tool call, a memory turn, the curator's own turn analysis. */
  source: z.string().default('unknown'),
  provenance: provenance.default('user'),
  confidence: z.number().min(0).max(1).default(1),
  /** The row this one corrects, by its id: that row goes, and this one takes its place. */
  replaces: z.number().int().positive().optional(),
  /** Decisions carry their reason; everything else leaves it empty. */
  why: z.string().default(''),
  /** **Where it holds** (task row 53). True: the curator's repo alone, whatever its kind — a line `/import` read off the
   *  repo's own files. False: where its kind puts it (`SCOPED_KINDS`) — a row put back where it was. Left out: a new
   *  line, which the person's `fresh` setting places (`curator.ts placed`), whoever proposed it. */
  here: z.boolean().optional(),
  /** The person kept it, in a turn or a command of theirs at this machine's own terminal (`store-memories.ts Memory.owner`).
   *  Set by `curator.ts forOwner` alone. */
  owner: z.literal(true).optional(),
  /** …and had kept it before that was asked: a row put back as it was, by the undo of a `/forget` alone. */
  before: z.literal(true).optional(),
  /** The curator's own repo says it in its files (`store-memories.ts Memory.declaredIn`): set by Briefy's readers of them alone. */
  declared: z.literal(true).optional(),
});
/** A proposal as the curator files it: its place decided. */
export type Proposal = z.infer<typeof proposalSchema> & { readonly here: boolean };
/** What callers pass: every field beyond the text may be left to its default. `theirs`: the caller carries what the person had
 *  kept, so it is their own where their session keeps it (`curator.ts forOwner`); left out, it never is. */
export type ProposalInput = z.input<typeof proposalSchema> & { readonly theirs?: true };

/** What the source of a dismissal's reason opens with, before its task. The row is `user` feedback because the owner
 *  said it, and it is the next review's to read: never a correction a later task is judged by (`spec-expand.ts
 *  recalled`), never an answer to a worker (`answers.ts`), and below what the owner said themselves (`compile.ts`). */
export const DISMISS = 'dismiss:';
/** What the source of a line learned on a pull request opens with, whoever approved it. */
export const GITHUB = 'github:';
export const dismissed = (m: { readonly source: string }): boolean => m.source.startsWith(DISMISS);

/** What the source of a fact `/import` kept opens with, before the file it was read from (task row 52): the room says
 *  no memo of its own for one (`ui/forms.ts`), and the brief ranks it below what you said yourself (`compile.ts`). */
export const IMPORTED = 'import:';
