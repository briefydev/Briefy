// What memory is made of (R15): each kind compiles into a different place, so the kind is part of the fact.
import { z } from 'zod';
import { goalKey } from './store-flows.js';

export const memoryKind = z.enum(['rule', 'feedback', 'project', 'user', 'reference', 'task', 'decision', 'workflow']);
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
 *  it — so nobody flips it later without new numbers. The `remember` tool's description says it, the curator's
 *  refusal says it, and `/decisions` says it when the ledger is empty (R7). */
export const DECISION_SHAPE = '<X> over <Y> because <Z> on <metric>, <N> runs (<E-n or source>, <date>)';

/** What a memory is, in the words that refuse a longer one: the curator past `MEMORY.textMax`, and `memory.restore`
 *  on the wire before it (row 41, R7). */
export const ONE_FACT = 'a memory is one fact, not a file; keep the file in the repo and remember where it is';

/** Read from the first space of a run only: `kindOf` asks it of the raw line, and tried from inside a run of spaces
 *  it cost the square of the run (2026-10-01). */
const WHY = /(?<!\s)\s+(?:because|since|so that)\s+/iu;

/** "use X because Y" → decision "use X", why "Y"; a text with no because keeps its why empty. */
export const splitWhy = (text: string): { readonly text: string; readonly why: string } => {
  const m = WHY.exec(text);
  return m?.index === undefined ? { text, why: '' } : { text: text.slice(0, m.index), why: text.slice(m.index + m[0].length) };
};

/** **A worker's account of its own task is not a fact about the repo** (T68 row 1). What it did not do and what
 *  it did as told are report text: on the developer drive #1's builder kept *"Did not edit, rename, or delete
 *  test/slug.test.js…"* and *"Did not change the package.json test script…"* as project memory, and both rode into
 *  #2's and #3's specs as `Note:` lines. **Nor is its guess, or what its checkout lacked** (play-test, 2026-09-30):
 *  a task cut from the wrong base kept *"Assumed (no coupons.json format exists in the repo): …"* as a decision
 *  at 0.85 for fourteen days, while the goal beside it held exactly that file. An assumption is this task's, and
 *  "X does not exist" is true of one checkout at one moment. */
const TASK_LOCAL = /^(?:did not|didn['’]t)\b|\b(?:per|as per) (?:the |my |your )?(?:instructions?|brief|task|spec)\b|\bas (?:instructed|asked|told)\b|^assum(?:ed|ing|ption)\b|\b(?:does not|doesn['’]t|do not|don['’]t) (?:yet )?exist\b|\b(?:no|neither|none of)\b[^;\n]{0,60}\bexists?\b/iu;
export const taskLocal = (text: string): boolean => TASK_LOCAL.test(text.trim());

/** A worker's decision is kept only with numbers in its because — the `/decisions` shape (`DECISION_SHAPE`).
 *  One without them is a choice this task made, and it stays on this task's own report, never in the next brief. */
export const measured = (why: string): boolean => /\d/u.test(why);

/** A line filed in the decision's shape: a choice over another, with its because. `kindOf` reads a typed
 *  `remember:` line by it, so a decision typed in the chat is kept as one and not as a project fact. */
export const readsAsDecision = (text: string): boolean => {
  const { text: choice, why } = splitWhy(text);
  return why !== '' && /\bover\b/iu.test(choice);
};

/** A repo's own facts (A7 step 7): what this codebase is and what was decided in it. Rules, feedback and who the
 *  developer is are theirs, not the repo's, and stay global. */
export const SCOPED_KINDS: ReadonlySet<MemoryKind> = new Set(['project', 'decision']);

/** Who a fact came from decides how long it lives (pain 3): people are believed until corrected; workers infer,
 *  so their facts expire unless reconfirmed; a scan is replaced by the next scan. */
export const provenance = z.enum(['user', 'worker', 'scan', 'curator']);
export type Provenance = z.infer<typeof provenance>;

export const proposalSchema = z.object({
  text: z.string().min(1),
  kind: memoryKind.default('feedback'),
  tags: z.array(z.string()).default([]),
  /** Who proposed it: a tool call, a memory turn, the curator's own turn analysis. */
  source: z.string().default('unknown'),
  provenance: provenance.default('user'),
  confidence: z.number().min(0).max(1).default(1),
  /** Decisions carry their reason; everything else leaves it empty. */
  why: z.string().default(''),
  /** **Kept for the curator's repo alone, whatever its kind** (task row 53): a line `/import` read off the repo's own
   *  instruction files or a CLI's notes for it. Left false, the kind decides (`SCOPED_KINDS`), as for a typed line. */
  here: z.boolean().default(false),
});
export type Proposal = z.infer<typeof proposalSchema>;
/** What callers pass: every field beyond the text may be left to its default. */
export type ProposalInput = z.input<typeof proposalSchema>;

/** What the source of a dismissal's reason opens with, before its task. The row is `user` feedback because the owner
 *  said it, and it is the next review's to read: never a correction a later task is judged by (`spec-expand.ts
 *  recalled`), never an answer to a worker (`answers.ts`), and below what the owner said themselves (`compile.ts`). */
export const DISMISS = 'dismiss:';
export const dismissed = (m: { readonly source: string }): boolean => m.source.startsWith(DISMISS);
