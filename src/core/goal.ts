// A goal is one line the AO plans into tasks (A1): one shallow schema the developer approves before anything runs —
// never an agent negotiating with another. Shape, repair, dependency order and the card live here; the model call
// lives in `harness/planner.ts`, the lifecycle in `harness/goals.ts`.
import { z } from 'zod';
import { briefLine, compileIntent, parseBriefLine, piecesOf, saysOneTask, type Mode } from './intent.js';

const plannedSchema = z.object({
  line: z.string().min(1),
  mode: z.enum(['investigate', 'implement', 'review', 'browse', 'run']).default('implement'),
  /** Indexes into this same plan: the task starts when all of them have reported done. */
  depends_on: z.array(z.number().int().nonnegative()).default([]),
  /** **The files the task creates or edits, as the planner names them** (task row 62, 2026-10-04): the one place a
   *  plan says paths — the line stays free of them. Goal g10's list and inline-edit parts ran at once and both
   *  created `TodoItem.tsx`; nothing said so until they conflicted. `harness/planner.ts takeTurns` orders two tasks
   *  that name one. Anything but a list of paths is dropped, never the plan with it; absent, the task is as it was. */
  files: z.array(z.string()).optional().catch(undefined),
  /** The file that made `takeTurns` order this task after another, said on the card; the planner is never asked for it. */
  shares: z.string().optional().catch(undefined),
  /** **The waits only a shared file made** (S264, 2026-10-22): the depends_on indexes `takeTurns` added, never one the
   *  planner set. g125's eight eval transfers shared only `scripts/evals.sh`, and #1323-#1325 sat 5-6 hours behind a
   *  held #1322: a wait listed here holds while its predecessor runs, and lets go once it stalls (`goals.ts launch`).
   *  The planner is never asked for it. */
  shares_on: z.array(z.number().int().nonnegative()).optional().catch(undefined),
  /** **The goal brief's own words for this task** (S200, 2026-10-17): g34's brief gave each finding word for word —
   *  S41 with its file:line and the cut-off quote — and the plan's one-line task named it with a paraphrase or nothing;
   *  the worker, who never reads the goal, failed #634 on "S41 and its review findings are unavailable". One finding,
   *  quote or owner's decision an entry, each its own line of done (`briefOf`), so the spec gives each its own
   *  acceptance line and the review checks it apart from the rest (S171: two fixes in one line, one of them done). */
  carries: z.array(z.string()).optional().catch(undefined),
  /** **How the worker works, never what it builds** (S145/S171): the goal brief's rules for a worker — "if load is over
   *  12, wait before a test run", how many workers run — word for word. They reach the brief as constraints the spec's
   *  expansion is never shown (`workerRulesOut`), so none becomes an acceptance line a review then blocks on. */
  rules: z.array(z.string()).optional().catch(undefined),
  /** A worker the planner asks for by name; the assignment policy decides when it is null. */
  adapter: z.string().nullish(),
});

/** `notes`: what Briefy saw beside the plan (`planner.ts notesOf`), said on its card — never a reason to refuse it. A plan
 *  longer than `PLAN.maxTasks` is one of them, no longer a parse failure (the owner, 2026-12-05). */
const planSchema = z.object({ tasks: z.array(plannedSchema), notes: z.array(z.string()).optional().catch(undefined) });

export type Planned = z.infer<typeof plannedSchema>;
export type Plan = z.infer<typeof planSchema>;

/** What leads a carried line of done, and a worker rule's constraint: said so the worker reads which is which. */
const CARRIED = 'settled as the goal brief words it: ';
export const WORKER_RULE = 'how you work, never what you build: ';
/** Carry entries keep their layout and quoted whitespace as well as their words. */
const nonempty = (items: readonly string[] | undefined): readonly string[] => (items ?? []).filter((s) => s.trim() !== '');

/** A planned task as its brief is written from it: the line and mode, and what it carries of the goal's own words. */
export type Briefed = { readonly line: string; readonly mode: Mode; readonly carries?: readonly string[] | undefined; readonly rules?: readonly string[] | undefined };

/** The brief of a planned task: the same compiled intent a typed line gets, with the planner's mode (R7, R14), its
 *  carried words each a line of done and its worker rules each a constraint (S200, S145). One spelling, because a task
 *  is filed under it and its spec is drafted under it before it is filed (row 59). */
export const briefOf = (t: Briefed): string => {
  const i = compileIntent(t.line, t.mode);
  return briefLine({ ...i, constraints: [...i.constraints, ...nonempty(t.rules).map((r) => `${WORKER_RULE}${r}`)], doneWhen: [...i.doneWhen, ...nonempty(t.carries).map((c) => `${CARRIED}${c}`)] });
};

/** The files a planned task names, for its diff pane before the first change (S205); nothing where it named none. */
export const plannedFiles = (t: Planned): { files?: string[] } => (t.files === undefined ? {} : { files: t.files });

/** The brief less its worker rules: what the spec's expansion is shown, so a rule for the worker is never a line of
 *  acceptance (S145: "if load is over 12, wait before a test run" became one, and a review made it a blocker). */
export const workerRulesOut = (brief: string): string => {
  const intent = parseBriefLine(brief);
  return briefLine({ ...intent, mode: 'implement', constraints: intent.constraints.filter((c) => !c.startsWith(WORKER_RULE)) });
};

/** Models answer with the object, with fences around it, or with a sentence before it: take the outermost braces. */
const jsonOf = (text: string): unknown => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
};

/** What may start now: a task whose every dependency is already in the order (Kahn, R10 — the plan is ≤ 8 nodes). */
const topoOrder = (tasks: readonly Planned[]): readonly number[] => {
  const done = new Set<number>();
  const out: number[] = [];
  for (;;) {
    const next = tasks.findIndex((t, i) => !done.has(i) && t.depends_on.every((d) => done.has(d)));
    if (next < 0) return out;
    done.add(next);
    out.push(next);
  }
};

/** A dependency on a task that is not in the plan, on itself, or inside a cycle is dropped: a plan must be runnable. */
const sanitizePlan = (plan: Plan): Plan => {
  const bounded = plan.tasks.map((t, i) => ({ ...t, depends_on: [...new Set(t.depends_on.filter((d) => d !== i && d < plan.tasks.length))] }));
  const order = new Set(topoOrder(bounded));
  return { ...plan, tasks: bounded.map((t, i) => sharesKept(order.has(i) ? t : { ...t, depends_on: [] })) };
};

/** A shared-file wait is one of the task's own waits: one no longer in its depends_on is dropped, and an empty list
 *  with it. */
export const sharesKept = (t: Planned): Planned => {
  const { shares_on: was, ...rest } = t;
  const kept = [...new Set((was ?? []).filter((d) => t.depends_on.includes(d)))];
  return kept.length === 0 ? rest : { ...rest, shares_on: kept };
};

export const parsePlan = (raw: unknown, o: { readonly allowEmpty?: boolean } = {}): Plan | null => {
  const parsed = planSchema.safeParse(typeof raw === 'string' ? jsonOf(raw) : raw);
  return parsed.success && (o.allowEmpty === true || parsed.data.tasks.length > 0) ? sanitizePlan(parsed.data) : null;
};

/** A goal's id (`g12`), never a task's, which is a number: what tells the two apart where one field carries either. */
export const isGoalRef = (id: string): boolean => /^g\d+$/u.test(id);

/** One task from a line nobody planned: the fallback when the planner is unavailable, and the shape of a plain line. */
export const singlePlan = (line: string, mode: Planned['mode']): Plan => ({ tasks: [{ line, mode, depends_on: [], adapter: null }] });

/** What one answer to the plan card means: run it unattended, run it approving each edit, or drop it. */
export type PlanVerdict = 'full-auto' | 'manual' | 'drop';

/** The three answers a plan card takes, in the order its rows read (§12 phase 3), as **one table** for the
 *  daemon and the cockpit alike (R7). The words are the reference CLI's own plan prompt, the shape the owner
 *  asked for (2026-09-16); `short` is the one-word form a key row has room for. They used to live twice: the
 *  labels in `harness/plan-card.ts`, and a legend of the cockpit's own — `run it · run with cards · say what to
 *  change` — over rows that said something else, so `3` dropped the plan while the footer promised words. And
 *  the daemon read the labels it had itself offered as feedback, because it lowercased the answer and compared
 *  it against the capitalised label: pressing `2` planned again "for: Yes, manually approve edits", for ever. */
export type PlanAnswer = { readonly answer: string; readonly short: string; readonly means: PlanVerdict };
export const PLAN_ANSWERS: readonly PlanAnswer[] = [
  { answer: 'Yes, and use auto mode', short: 'auto', means: 'full-auto' },
  { answer: 'Yes, manually approve edits', short: 'with cards', means: 'manual' },
  { answer: 'No, drop this plan', short: 'drop', means: 'drop' },
];

/** `· after 1, 3 · shares TodoItem.tsx`: the file named where a shared one, not the planner, made the task wait. */
const shared = (t: Planned): string => (t.shares === undefined ? '' : ` · shares ${fileName(t.shares)}`);
const after = (t: Planned): string => (t.depends_on.length === 0 ? '' : ` · after ${t.depends_on.map((d) => String(d + 1)).join(', ')}${shared(t)}`);
const on = (t: Planned): string => (typeof t.adapter === 'string' && t.adapter !== '' ? ` · ${t.adapter}` : '');

/** What a plan will cost before it starts (§12 phase 3), from the repo's finished tasks (`harness/estimate.ts`). */
export type PlanEstimate = { readonly ms: number; readonly costUsd: number; readonly tokens: number; readonly from: number };
const MINUTE_MS = 60_000;
const PERCENT = 100;
const CENTS = 2;
/** **An estimate's words, one reading for every surface** — the card, its dialog: how long, what it costs — dollars
 *  only where this repo has ever been charged any; window share otherwise, because on a plan login the price of a turn
 *  is not knowable and inventing one is the lie (§12) — and what it is read from. */
export const estimateParts = (e: PlanEstimate, windowTokens: number): { readonly time: string; readonly price: string; readonly basis: string } => {
  const share = windowTokens > 0 ? Math.round((e.tokens / windowTokens) * PERCENT) : 0;
  return {
    time: `~${String(Math.max(1, Math.round(e.ms / MINUTE_MS)))} min`,
    price: e.costUsd > 0 ? `~$${e.costUsd.toFixed(CENTS)}` : `~${String(share)}% of your window`,
    basis: e.from === 0 ? 'no finished tasks here yet, so this is a guess' : `from ${String(e.from)} finished task${e.from === 1 ? '' : 's'} in this repo`,
  };
};
export const estimateLine = (e: PlanEstimate, windowTokens: number): string => {
  const { time, price, basis } = estimateParts(e, windowTokens);
  return `${time} · ${price} — ${basis}`;
};

/** **What a plan's shape is, and why** (the first-time walk, 2026-11-28: "2 tasks, 1 can start now" under a plan whose own
 *  words said neither waited on the other — a file both change, `src/cli.js`, made the second wait, and nothing said so):
 *  how many tasks, how many start now, and each wait a shared file made, by the file. One reading for the card, its file
 *  and its dialog. */
type Shaped = { readonly depends_on: readonly number[]; readonly shares?: string | undefined; readonly shares_on?: readonly number[] | undefined };
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
export const planShape = (tasks: readonly Shaped[]): string => {
  const waits = tasks.flatMap((t, i) => {
    const on = t.shares_on ?? t.depends_on;
    return t.shares === undefined || on.length === 0 ? [] : [`${String(i + 1)} waits for ${on.map((d) => String(d + 1)).join(', ')}: both change ${fileName(t.shares)}`];
  });
  const shape = `${String(tasks.length)} task${tasks.length === 1 ? '' : 's'}, ${String(tasks.filter((t) => t.depends_on.length === 0).length)} can start now`;
  return waits.length === 0 ? shape : `${shape} — ${waits.join(' · ')}`;
};

/** The plan card (R11): everything that will run, in order, before anything does — and why, when the plan is a
 *  fallback rather than a planner's answer. */
/** The three answers a plan takes, in the order the card offers them (§12 phase 3): run it unattended, run it
 *  approving each edit, or say what is wrong with it and get another. `where` is the file `^G` opens. */
export const planCard = (line: string, plan: Plan, { note = '', where = '', estimate = '' }: { readonly note?: string; readonly where?: string; readonly estimate?: string } = {}): string =>
  [
    `plan for "${line}" — ${planShape(plan.tasks)}${estimate === '' ? '' : ` · ${estimate}`}`,
    ...plan.tasks.map((t, i) => `${String(i + 1)}. ${t.mode} · ${t.line}${after(t)}${on(t)}`),
    ...(plan.notes ?? []),
    ...(note === '' ? [] : [note]),
    ...(where === '' ? [] : [`^G edits ${where} · Esc keeps planning`]),
  ].join('\n');

/** A sequence in the ask, or work the section-aware intent compiler already split into several pieces.
 *  "First … then" is read from the last "first" before the "then", so a pasted line is never rescanned from
 *  every occurrence of "first" (2026-10-01). Acceptance sections are excluded before reading the sequence.
 *  A line that opens by saying it is one task stays one (`intent.ts saysOneTask`). */
const SEQUENCE = /\b(?:and then|then also|after that|,\s*then\b|first\b(?:(?!\bfirst\b).)*\bthen\b)/iu;

/** Deterministic (R1: the router never waits for a model): is this line more than one piece of work? */
/** A goal's id — `g1`, `g2` — never a task's (`store-goals.ts`): what a pane or a merge tells the two apart by. */
export const isGoalId = (id: string): boolean => /^g\d+$/u.test(id);
/** **How a piece of work's id is written**: a task's `#3`, a goal's `g1` — never `#g1` (the repeat walk, 2026-11-28: the
 *  goal's hold, its tab and its diff pane all said `#g1`). Every place that writes an id that may be a goal's says it so. */
export const workLabel = (id: string): string => (isGoalId(id) ? id : `#${id}`);

export const isGoal = (line: string): boolean => !saysOneTask(line) && (SEQUENCE.test(compileIntent(line).task) || piecesOf(line) > 1);
