// The supervisor's expansion (M17 E1, the PhD brief §3): one task line, one call on the cheapest role rung, and
// the line comes back as a spec. The deterministic compiler in `core/intent.ts` stays the fast path — it gives
// the ack in a millisecond and it is never wrong about mode — and this sits above it, inside a fixed output
// budget, because the whole promise is that the spec costs less than the ten explanations it replaces (§4).
//
// Two calls where nothing was asked: the expansion at `SPEC.maxOutputTokens`, and one coverage pass at
// `SPEC.coverageTokens` that asks what a diligent engineer would still leave out and may add at most
// `SPEC.coverageLines` acceptance lines. A third only where the developer answered the spec's own questions — the
// re-derivation at `SPEC.answeredTokens` (T58, `spec-answered.ts`), which is what an answer is *for*. Every cap is
// asserted with a fake provider in `spec.test.ts`: a budget nobody measures is a comment.
//
// **The judge sizes the line first** (fix 3, `arbiter.ts`): one call before the expansion, and a `trivial` line
// gets no coverage pass, no omission list and no tester — a README line was compiled into twelve acceptance tests
// and cost 170 s on 2026-09-16, of which the tester and the reviewer were three quarters.
//
// The model writes acceptance *lines*, never the command that proves one (`spec.ts`, the owner's #74): a gate a
// model invents is judged by regex, and the repo's own checks are the gate. The rewrite of what it wrote from the
// checkout root (D5) went with it — nothing is left to rewrite.
import { z } from 'zod';
import { ASIDE_INPUT, SPEC, WORKER } from '../core/budgets.js';
import { ownCallsOr } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { workerRulesOut } from '../core/goal.js';
import { parsed as parseJson } from '../core/json.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { log } from '../core/log.js';
import { ok, type Result } from '../core/result.js';
import type { Role } from '../core/roles.js';
import { contentWords } from '../core/tokens.js';
import { compileMemory } from '../memory/compile.js';
import { lessonsFor, citedCandidate } from '../memory/lesson.js';
import { taskIn, taskMemoryContext, type Store, type TaskRow } from '../memory/store.js';
import { isDocsTask } from './goal-docs.js';
import { specAddressRefusal } from './account.js';
import type { Sized } from './arbiter.js';
import { assembled, type AsideInput } from './aside-input.js';
import { NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import { declaredChecks } from './checks.js';
import { climb, type Bill, type Rung } from './ladder.js';
import { revisePrompt, revisedSchema, revisedWith, workerCarried, workerFloor, type Revision } from './spec-answered.js';
import { pinsAt, pinsText, questionSchema, settle, type Pin, type Settled } from './spec-pins.js';
import { FILE_SCOPE_RULE, pathsAt, realPaths, scopeAt } from './spec-paths.js';
import { acceptanceOf, acceptedSchema, clauseSchema, floorSpec, investigationSpec, renderSpec, scopedOmissions, withSpec, type Acceptance, type Spec, type SpecInput } from './spec.js';
import type { TestsMode } from './tests-mode.js';
import { carriedFor } from './learned.js';
import { dismissed } from '../memory/kinds.js';
import { createAhead, sizedAhead } from './spec-ahead.js';
import { compiledSpec } from './spec-beside.js';
import { waiting } from './legs.js';
import { TERMINAL } from './landing.js';
import { SPEC_ROW, specPhased, type SpecPhase } from '../core/words.js';
import { saysAssumed } from './openings.js';
import { repoFilesIn, sizeFor, type SizingContext } from './estimate.js';

const expansionSchema = z.object({
  files: z.array(clauseSchema).default([]),
  follow: z.string().max(SPEC.lineChars).default(''),
  out_of_scope: z.array(clauseSchema).default([]),
  accept: z.array(acceptedSchema).default([]),
  interfaces: z.array(clauseSchema).default([]),
  questions: z.array(questionSchema).default([]),
});

const coverageSchema = z.object({ accept: z.array(acceptedSchema).default([]) });

const SHAPE = '{"files":["src/a.ts"],"follow":"src/b.ts","out_of_scope":["the router"],"accept":[{"when":"…","shall":"…"}],"interfaces":["fn(a: T): U"],"questions":[{"ask":"…","assume":"what you would assume if nobody answered","undo":"easy","at":""}]}';

const RULES: readonly string[] = [
  'You are compiling one task line into a spec for a coding worker that will never speak to the developer.',
  'files: the repo paths this task touches. follow: one existing path that already does this pattern — an identifier, never its contents.',
  FILE_SCOPE_RULE,
  'accept: acceptance criteria. `when` and `shall` complete "WHEN <when>, THE SYSTEM SHALL <shall>". What the code must do, as a tester would write a test for it — never a command, never a port or a path: the repo’s own checks are the gate.',
  'interfaces: signatures, endpoints and file names the task must produce or keep.',
  'questions: at most three things the repo, the project card and the task line cannot settle; each carries the assumption you would make if nobody answered. No questions is the right answer when nothing is unclear.',
  // 2026-09-24 drive: "add sub with a test" stopped before it started on "should the test file live beside math.mjs
  // or in a test/ directory?" — a choice the worker makes, and a card the developer answered for nothing.
  'Ask only what changes what gets built — behaviour, data, who may do what. Never ask what a senior engineer decides on sight: where a file lives, a name, a test layout, a style the repo already shows — assume it and let the report say so.',
  'undo: "easy" when a wrong guess is put right by a small edit once the work is seen — a key, a label, a speed, a colour, a default; "hard" when it deletes or moves data, changes an interface others call, costs money or reaches outside the repo. Only a hard question waits for the developer; an easy one is assumed, and the report says so.',
  // The thin-line research, 2026-11-16: the branch-naming line overturned an existing test it never named (`spec-pins.ts`).
  'Pinned: lines of this repo’s tests that pin the code this task changes. Where the task changes what one of them expects and does not say the new value, ask that one question: copy its file:line as "at", and say its input and what each reading would make it give. Ask nothing about a pin the task settles.',
  'Identifiers, not prose. Nothing about style, nothing about how to write code, no restating of the line.',
  // **Nothing of the model's own** (T60 row 1): the account's address reached a LICENSE and a committed test
  // through this call on 2026-09-21, because nothing had ever told it that its own session is not one of this
  // task's facts (`account.ts`).
  'Use only the repo, the project above and the task line. Nothing from your own account or session is a fact about this work: no name, no email address, no organisation.',
  `Answer with this JSON object and nothing else: ${SHAPE}`,
];

const COVERAGE = 'What would a diligent engineer still leave out of this spec? Answer with at most three more acceptance lines as {"accept":[{"when":"…","shall":"…"}]} and nothing else. Add nothing that is already there.';

const RE_ASK = 'That was not the schema. Answer with the JSON object only, no prose, no fences.';

/** What the expansion spent, and what it bought. The row is the honest half of a token budget: a cap written in
 *  `core/budgets.ts` and never compared against anything is a wish (R23). */
type SpecLedger = {
  readonly role: Role;
  readonly expandTokens: number;
  readonly coverageTokens: number;
  /** Acceptance lines the coverage pass added — never more than `SPEC.coverageLines`. */
  readonly added: number;
  /** Questions the developer **answered**, and questions nobody did — the assumed ones, whether the supervisor
   *  answered them itself under full-auto or the card came down blank. Together they are the questions that were
   *  put; apart they are the only two the brief spells differently (T58 row 3), and the numbers name the same
   *  sets the `Answered:` and `Assumed:` lines do. */
  readonly asked: number;
  readonly assumed: number;
};

/** The spec the line expanded to — or, where an answer cannot be squared with a line, the one reason it must not
 *  be built at all (T58 row 2). `refused` is empty for every spec that may start. */
type Expansion = { readonly spec: Spec; readonly ledger: SpecLedger; readonly refused: string; /** What the line is, where it asks for no change at all (#153). */ readonly nothing?: string };

export type ExpandInput = Omit<SpecInput, 'size'> & {
  /** The judge's size, which may still be on its way (row 59): the expansion's prompt never reads it — only the floor
   *  and the trim after the expansion do — so the two calls run side by side and the size is awaited only there. It
   *  says too whether the line is work at all, so a greeting is turned away before the expansion is read. */
  readonly size: Sized | Promise<Sized>;
  /** Called with the floor once the line is sized and found to be work, while the expansion is still away: the worker
   *  starts on it and is handed the spec when it is written (S205). Not called where the floor is the whole answer —
   *  no model to ask — or where the tester needs the acceptance lines before anything starts (`tester.ts`). */
  readonly sized?: ((floor: Spec) => void) | undefined;
  readonly card: string;
  /** Nobody is asked here — full-auto, shadow or live, or a kept `never ask me` (`never.ts nobodyAskedFor`): the
   *  supervisor answers the spec's own questions and the spec records `Assumed:` lines the report must restate (the
   *  full-auto research §3). */
  readonly nobodyAsked: boolean;
  /** One card, at most `SPEC.questions` questions, before the task starts. Answers come back in order. */
  readonly ask: (questions: readonly string[]) => Promise<readonly string[]>;
  /** Told each part of the expansion as it begins (S205): the row says `sizing`, `writing`, `coverage` in turn. */
  readonly phase?: ((p: SpecPhase) => void) | undefined;
  /** The existing test lines that pin what the line changes (`spec-pins.ts`): shown to the expansion, and the only lines a
   *  question may cite. Absent, none. */
  readonly pins?: readonly Pin[] | undefined;
};

const EMPTY_LEDGER: Omit<SpecLedger, 'added' | 'asked' | 'assumed'> = { role: 'supervisor', expandTokens: SPEC.maxOutputTokens, coverageTokens: SPEC.coverageTokens };

/** The rules and the card first, the same bytes from one line to the next; the mode and the line last
 *  (`aside-input.ts`). A ladder's rung holds no card, so the card is sent whole — and never cut: a card over the
 *  budget is an error, and the floor stands. */
export const specInput = (i: Pick<ExpandInput, 'card' | 'mode' | 'line' | 'pins'>): AsideInput => ({
  rules: RULES.join('\n'),
  parts: [
    { name: 'card', head: 'Project:\n', text: i.card === '' ? '(nothing recorded yet)' : i.card, stable: true },
    { name: 'mode', head: 'Mode: ', text: i.mode, stable: false },
    // A worker rule is how the worker works, never a line of acceptance (S145/S171): the expansion is never shown one.
    { name: 'line', head: 'Task: ', text: workerRulesOut(i.line), stable: false },
    { name: 'pins', head: 'Pinned:\n', text: pinsText(i.pins ?? []), stable: false },
  ],
});

/** Pins are evidence, never the reason a line goes unexpanded: over the budget, the line is asked without them. */
const prompt = (i: ExpandInput): Result<string, string> => {
  const built = assembled(specInput(i), { budget: ASIDE_INPUT.spec });
  if (!built.ok && (i.pins ?? []).length > 0) return prompt({ ...i, pins: [] });
  return built.ok ? ok(built.value.prompt) : built;
};

/** One budgeted attempt on the cheapest rung; a rung that cannot answer with the schema is *unsure*, and the
 *  climb hands the next one up the repair prompt with what its junior said (M17 E6). Never a second attempt on
 *  the same model — a model that did not answer with the schema is likelier to do it again than a stronger one
 *  is to fail — and never more than `LADDER.rungs` of them. Past the last rung the floor stands, which is this
 *  caller's default: a working spec, written by nobody's model. */
const onLadder = async <T>(rungs: readonly Rung[], text: string, cap: number, schema: z.ZodType<T>): Promise<T | null> =>
  (
    await climb<T>(rungs, async (rung, last) => {
      const said = await rung.ask(last === '' ? text : `${text}\n\n${RE_ASK}\nYour last answer was:\n${last}`, cap);
      if (!said.ok) return { answer: null, said: said.error };
      const shaped = schema.safeParse(parseJson(said.value));
      return shaped.success ? { answer: shaped.data, said: said.value } : { answer: null, said: said.value };
    })
  ).answer;

const knownShall = (spec: Spec): ReadonlySet<string> => new Set(acceptanceOf(spec).map((a) => a.shall.toLowerCase().trim()));

/** Spec Kit's *analyze*, at the price of a sentence. Capped in the prompt and capped again here, because a cap
 *  a model is merely asked to respect is not a cap. */
const coverage = async (rungs: readonly Rung[], spec: Spec, base: string): Promise<readonly Acceptance[]> => {
  const more = await onLadder(rungs, `${base}\n\nThe spec so far:\n${acceptanceOf(spec).map((a) => `- ${a.shall}`).join('\n')}\n\n${COVERAGE}`, SPEC.coverageTokens, coverageSchema);
  if (more === null) return [];
  const known = knownShall(spec);
  return more.accept.filter((a) => !known.has(a.shall.toLowerCase().trim())).slice(0, SPEC.coverageLines);
};

/** The one more bounded call an answer buys (T58 row 1): the Accept, Omission and Interface lines re-derived with
 *  what the developer said, before `task.compiled` and so before the tester writes a line from them. Skipped where
 *  nobody answered — full-auto's own assumptions came out of the same call that wrote the lines, so there is
 *  nothing there for them to disagree with. */
const revised = async (rungs: readonly Rung[], o: { readonly base: string; readonly spec: Spec; readonly settled: Settled; readonly feedback: readonly string[] }): Promise<Revision> => {
  const answered = o.settled.answered;
  return revisedWith({
    spec: o.spec,
    answered,
    feedback: o.feedback,
    said: answered.length === 0 ? null : await onLadder(rungs, revisePrompt({ base: o.base, spec: o.spec, answered }), SPEC.answeredTokens, revisedSchema),
  });
};

/** **The scope has the last word on the omission list** (T59 row 2). Last, because the expansion is where the
 *  `Out of scope` lines are first known at all — the floor writes the omissions before anything has been asked —
 *  and because everything that may add a line to the list has run by here: the coverage pass and the
 *  re-derivation an answer buys. What goes is said in the spec itself, so the worker, the tester and the reviewer
 *  read the same account of it as the developer (`spec.ts scopedOmissions`). */
const scoped = (spec: Spec): Spec => {
  const { kept, dropped } = scopedOmissions(spec.omissions, spec.outOfScope);
  return dropped.length === 0 ? spec : { ...spec, omissions: kept, dropped };
};

/** The ledger of a compile that went no further than the expansion's own call. */
const UNSPENT: SpecLedger = { ...EMPTY_LEDGER, coverageTokens: 0, added: 0, asked: 0, assumed: 0 };

/** The worker may start on the floor while the expansion is away (S205) — never where the tester writes the acceptance
 *  lines as tests first, since the floor holds only the developer's own (`tester.ts`). */
const startOn = (o: Pick<ExpandInput, 'sized'>, floor: Spec): void => { if (!floor.testsFirst) o.sized?.(floor); };

/** The judge's size, said as `sizing` while it is awaited, then `writing` while the expansion is still being asked. */
const judged = async (o: ExpandInput, w: { readonly asking: boolean }): Promise<Sized> => {
  o.phase?.('sizing');
  const size = await o.size;
  if (w.asking) o.phase?.('writing');
  return size;
};

/** The pass for what the spec left out, said as `coverage`. A trivial line is not asked it (`expandSpec`). */
const covered = async (rungs: readonly Rung[], o: { readonly spec: Spec; readonly base: string; readonly size: SpecInput['size']; readonly phase: ExpandInput['phase'] }): Promise<readonly Acceptance[]> => {
  if (o.size === 'trivial') return [];
  o.phase?.('coverage');
  return coverage(rungs, o.spec, o.base);
};

/** The line, expanded. `rungs` is the supervisor's ladder, cheapest first; with none — an eval, a machine with
 *  no login — the floor stands on its own and the ledger says nothing was spent. */
export const expandSpec = async (rungs: readonly Rung[], o: ExpandInput): Promise<Expansion> => {
  const built = prompt(o);
  if (!built.ok && rungs.length > 0) log(`the spec was not expanded: ${built.error}`);
  const base = built.ok ? built.value : '';
  const asked = rungs.length === 0 || !built.ok ? null : onLadder(rungs, base, SPEC.maxOutputTokens, expansionSchema);
  const sized = await judged(o, { asking: asked !== null });
  const i = { ...o, size: sized.size };
  const floor = floorSpec(i);
  if (sized.nothing !== '') return { spec: floor, refused: '', ledger: UNSPENT, nothing: sized.nothing };
  if (asked === null) return { spec: floor, refused: '', ledger: { ...UNSPENT, expandTokens: 0 } };
  startOn(o, floor);
  const said = await asked;
  if (said === null) return { spec: floor, refused: '', ledger: UNSPENT };
  const known = knownShall(floor);
  const widened: Spec = {
    ...floor,
    files: said.files,
    follow: said.follow.trim(),
    outOfScope: [...floor.outOfScope, ...said.out_of_scope],
    interfaces: said.interfaces,
    acceptance: [...floor.acceptance, ...said.accept.filter((a) => !known.has(a.shall.toLowerCase().trim()))],
  };
  // A trivial line is not asked what a diligent engineer would leave out: that pass is what turned one README
  // line into twelve tests, and the judge has already said there is nothing to leave out.
  const added = await covered(rungs, { spec: widened, base, size: i.size, phase: o.phase });
  const settled = await settle(i, said.questions);
  // What the developer asked stays whole; the model's own lines stop at what the change's size is worth.
  const keep = Math.max(SPEC.acceptLines[i.size], floor.acceptance.length);
  const full: Spec = { ...widened, acceptance: [...widened.acceptance, ...added].slice(0, keep), assumptions: settled.assumptions };
  const answer = await revised(rungs, { base, spec: full, settled, feedback: i.feedback });
  return {
    spec: investigationSpec(scoped(answer.spec), i.mode),
    refused: answer.refused,
    ledger: { ...EMPTY_LEDGER, added: added.length, asked: settled.answered.length, assumed: settled.assumptions.length },
  };
};

/** What the compile hands back: the brief a worker is started on, or — where the developer's own answer cannot be
 *  squared with a line of the spec — the one reason it must not be started at all (T58 row 2). `refused` is empty
 *  for every brief that may run, and the runner says the other kind on the row rather than building to a contract
 *  it already knows is wrong. */
/** `closed`: the compile ended the row itself, so the runner says nothing more of it. */
type Compiled = { readonly brief: string; readonly refused: string; readonly closed?: true };

/** The compiler as the runner holds it: one task line in, the same line with its spec appended out. The spec
 *  lives in the brief itself rather than in a column of its own — the brief is already a serialisation with a
 *  grammar every reader shares (`core/intent.ts`), it already travels to the worker, the reviewer and the
 *  verifier, and a task filed before this existed simply has no `Spec:` line. No schema moved (R28 is not owed). */
export type Compiler = (o: {
  readonly taskId: string;
  readonly line: string;
  readonly mode: Mode;
  readonly cwd: string;
  readonly base: string;
  /** Why the task was stopped while this compile was away on its awaits — the supervisor's two calls and the card
   *  — or nothing. Read before a card goes up and before the spec is written: a kill that landed in between has
   *  closed the row already, so neither happens for it (the owner's task #2, 2026-09-16). Absent where nothing can
   *  stop the task: an eval compiling a line on its own. */
  readonly stopped?: () => string | undefined;
  /** Called with the line and its floor spec once the line is sized and is work, before the spec is written: the
   *  worker may start on it, and the compile still ends as it always has (S205, `spec-beside.ts`). */
  readonly sized?: (brief: string) => void;
}) => Promise<Compiled>;

export type CompilerDeps = SizingContext & {
  readonly store: Store;
  /** Where the compile says it is done: the row seeds the next client, the bus reaches the one that is open. */
  readonly bus: EventBus;
  /** The supervisor's ladder, cheapest rung first (`harness/ladder.ts`); empty where nothing can answer at all,
   *  and the floor still stands. */
  readonly rungs: (bill?: Bill) => readonly Rung[];
  /** Read when the task starts, off the dial as asked for: in shadow as much as live (the owner, 2026-09-14, #62). */
  readonly nobodyAsked: () => boolean;
  readonly asker: Asker;
  /** The owner's `/tests` word, read as each task compiles (task row 60). Absent — a test, an eval — reads as `on`. */
  readonly tests?: () => TestsMode;
};

/** What the owner already said, and what this repo already learnt, both ranked against *this* line — never the
 *  whole of memory poured into every task. `feedback` is theirs; a `project` fact a worker proposed is one of
 *  this repo's own lessons (`memory/curator.ts` files a report's `lessons` as exactly that). */
const recalled = (d: CompilerDeps, o: { readonly line: string; readonly mode: Mode; readonly taskId?: string }, carried: readonly Acceptance[] = []): { readonly feedback: readonly string[]; readonly lessons: readonly string[]; readonly handed: readonly number[] } => {
  const words = contentWords(o.line);
  const context = taskMemoryContext(d.store, d.repo, o.taskId);
  const hits = d.store.recall(words.join(' '), RECALL, d.repo, { goalId: context.goalId ?? null });
  if (!hits.ok) throw hits.error;
  const found = hits.value;
  // **The owner's corrections come first, by tag, not by wording** (part E item 2). `carriedFor` reads the mode
  // and the paths a correction was filed under; the recall hits follow it, so a `feedback` row written before
  // this item — untagged — still reaches a brief exactly as it did. Without the first list a correction reached
  // the next task only if that task's line happened to share a word with it, and a standing correction for every
  // task of a mode could not be reached at all.
  // **Only the owner's own words are acceptance** (row 5): a `feedback` row a worker wrote — a report's lesson
  // curated under the wrong kind, a failure line — is a note like any lesson, never a SHALL the next task is
  // judged by. `carriedFor` reads the kept rows, which the loop writes with `user` provenance on the owner's `y`.
  // **Nor is a dismissal** (the owner's store, 2026-10-24): its reason is theirs, kept so the next review drops the
  // finding (`dismiss.ts`), and #1499 and #1500 were judged by other tasks' dismissals as Omissions.
  const theirs = (m: { readonly provenance: string; readonly source: string }): boolean => m.provenance === 'user' && !dismissed(m);
  const kept = d.store.byKind('feedback', d.repo, context.goalId ?? null);
  if (!kept.ok) throw kept.error;
  const corrections = kept.value.filter(theirs);
  // A carried correction is still theirs even when the new task's wording no longer recalls it.
  const inherited = carried.length === 0 ? [] : corrections.filter((m) => carried.some((a) => a.shall === m.text)).map((m) => m.text);
  const lessons = lessonsFor(d.store, { line: o.line, ...context });
  return {
    feedback: [...new Set([...carriedFor(corrections, o), ...found.filter((m) => m.kind === 'feedback' && theirs(m)).map((m) => m.text), ...inherited])],
    // At most three, each with the id a report names it by (row 52): never every lesson the repo ever kept.
    lessons: lessons.map(citedCandidate),
    // …and which they were, kept on `task.compiled` so each lesson's usefulness can be weighed (`lesson-prune.ts`).
    handed: lessons.map((m) => m.id),
  };
};

const RECALL = 8;

/** The words a card comes down with that are nobody's answer, every one read as a blank — which is assumed. */
const NOBODYS: ReadonlySet<string> = new Set([NO_CLIENT, WITHDRAWN, UNASKED]);

/** **The dial took the card** (the owner, 2026-09-16, #70): what the supervisor did with it is what full-auto does with
 *  every pre-start question — assumed, as the brief says — and the digest says when, so a card that vanished under the
 *  owner's hand is not a card that vanished. Listed, never folded: `routine` is the gate's word for an ordinary act, and
 *  a question the owner was mid-way through reading is not one. */
const tookTheCard = (d: CompilerDeps, taskId: string, count: number): void => {
  d.bus.emit({ type: 'supervisor.decided', taskId, what: `took its pre-start card when you moved to full-auto: ${String(count)} question${count === 1 ? '' : 's'} assumed, as the brief says`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
};

/** One card, before the task starts, with every question on it — never one card per question and never a
 *  question mid-task. Nobody there to answer it is not a reason to hold a task for ever: the wait is the same
 *  one a worker's own question gets (`WORKER.askTimeoutMs`), and what nobody answered is assumed instead.
 *
 *  **A card the task went on without comes down** (the owner's screenshot, 2026-09-14 04:39). It was left up for a
 *  late answer nothing reads — the spec was already written — so #62 ran to the end under "waiting on you", and
 *  every client that attached after was handed the card again. So the clock closes it, and it names its task: a stop
 *  takes it down too (`ask.ts withdraw`). Neither is an answer, and both are read as a blank, which is assumed. So is
 *  the dial reaching full-auto under it (`dialTakes`; the owner, 2026-09-16, #70): full-auto raises no such card, so
 *  the one already up is assumed as full-auto would have, and the digest says so. */
const oneCard = (d: CompilerDeps, o: { readonly taskId: string; readonly id: string }, questions: readonly string[]): Promise<readonly string[]> => {
  const text = [`Before task #${o.taskId} starts, ${String(questions.length)} thing${questions.length === 1 ? '' : 's'} the repo and memory do not settle:`, ...questions.map((q, n) => `${String(n + 1)}. ${q}`), 'One line each. Anything you leave blank, Briefy assumes and the report has to say so.'].join('\n');
  const asked = d.asker.ask(text, [], { id: o.id, taskId: o.taskId, kind: 'question', stopsWithTask: true, dialTakes: true }).then((said): readonly string[] => {
    if (said === UNASKED) tookTheCard(d, o.taskId, questions.length);
    return NOBODYS.has(said) ? [] : said.split('\n');
  });
  // Unref'd: nothing holds the process open for a card.
  const waited = new Promise<readonly string[]>((resolve) => {
    setTimeout(() => {
      d.asker.answer(o.id, WITHDRAWN);
      resolve([]);
    }, WORKER.askTimeoutMs).unref();
  });
  return Promise.race([asked, waited]);
};

/** The task's row where it is one of a goal's parts, its docs task too; undefined for any other task. */
const goalPartOf = (store: Store, taskId: string): TaskRow | undefined => { const rows = store.tasks(); return rows.ok ? rows.value.find((r) => r.id === taskId && (r.goalId ?? '') !== '') : undefined; };
/** A task one of a goal's: its siblings run beside it on the same files, so it leaves the shared docs to the goal. */
const inGoal = (part: TaskRow | undefined): boolean => part !== undefined && !isDocsTask(part.brief);

/** A row a stop has already closed: a card a draft would raise for it stands for the whole of `WORKER.askTimeoutMs`. */
const closed = (store: Store, taskId: string): boolean => {
  const rows = store.tasks();
  return rows.ok && rows.value.some((r) => r.id === taskId && TERMINAL.has(r.state));
};

/** What a line compiles to before a task is started on it (row 59): the spec and what it cost, or the one reason it
 *  must not be built. Nothing is written to a row here but what the compile's own `phase` says (S205) — a draft made
 *  while the plan card is read has none and may go with the card; the compile that takes it writes the row. */
type Draft = Expansion & { readonly handed?: readonly number[] };

/** `goalPart`: one of a goal's tasks, never turned away as asking for no change (`draftSpec`). */
type DraftInput = { readonly line: string; readonly mode: Mode; readonly cwd: string; readonly base: string; readonly inGoal: boolean; readonly goalPart: boolean; readonly ask: ExpandInput['ask']; readonly sized?: ExpandInput['sized']; readonly phase?: ExpandInput['phase']; readonly taskId?: string; readonly taskAt?: number };

/** The pins a draft's expansion is shown (`spec-pins.ts`); none where own calls run in workers, which ask no expansion. */
const pinsOf = (d: CompilerDeps, o: DraftInput): Promise<readonly Pin[]> => (ownCallsOr(d.config, d.repo) ? Promise.resolve([]) : pinsAt(o));

const draftSpec = async (d: CompilerDeps, o: DraftInput): Promise<Draft> => {
  const bill: Bill = o.taskId === undefined ? {} : { taskId: o.taskId, ...(o.taskAt === undefined ? {} : { taskAt: o.taskAt }), role: 'compiler' };
  // Read beside the awaits below, not after them: the expansion cannot be asked before its pins are in.
  const pinned = pinsOf(d, o);
  const declared = await declaredChecks(o.cwd, o.base);
  const { feedback, lessons, handed } = recalled(d, o);
  const { card } = compileMemory(d.store, d.repo, taskMemoryContext(d.store, d.repo, o.taskId));
  // The first gate (fix 3): how big the line is — asked beside the expansion, whose prompt never reads it (row 59).
  const { size, legs } = sizeFor(d, { bill, line: o.line, card, checks: declared.checks.map((c) => c.name) }, o.mode, await repoFilesIn(d.repo, o.line));
  const input = { line: o.line, mode: o.mode, doneWhen: parseBriefLine(o.line).doneWhen, checks: declared.checks, feedback, lessons, inGoal: o.inGoal, tests: d.tests?.() };
  if (ownCallsOr(d.config, d.repo)) return { ...await workerFloor(input, Promise.resolve(size), () => legs().line, o.phase), ledger: UNSPENT, refused: '', handed };
  // **A goal's part is never dropped as no change** (the plan's second review, S5), as no own-calls task is
  // (`arbiter.ts`, `estimate.ts sizeFor`): its plan was accepted, and a `dropped` row is no state its goal settles in
  // (`goals.ts settled`) nor one a remove or a resume lets go of — the goal waited on it for good, saying nothing.
  const { spec: expanded, ledger, refused, nothing } = await expandSpec(d.rungs(bill), { ...input, size: o.goalPart ? Promise.resolve(size).then((s) => ({ ...s, nothing: '' })) : size, card, nobodyAsked: d.nobodyAsked(), ask: o.ask, sized: o.sized, phase: o.phase, pins: await pinned });
  if (refused !== '' || nothing !== undefined) return { spec: expanded, ledger, refused, ...(nothing === undefined ? {} : { nothing }) };
  // **And how many legs it should take, said with the evidence** (the owner, 2026-10-15): a brief past two thirds of
  // the cap was planned as a goal before it was filed (`delegated.ts oversized`), so this line says why one task fits.
  const spec = { ...realPaths(expanded, await scopeAt(o, await pathsAt(o.cwd, o.base))), legs: legs().line };
  // **And never an address this repo cannot account for** (T60 row 1, `account.ts`). Read here, where the brief
  // is about to become the row a worker is started on — and the two git calls behind it are made only for a
  // spec that names an address at all, which is almost none of them.
  return { spec, ledger, refused: await specAddressRefusal(renderSpec(spec), `${o.line}\n${card}`, o.cwd), handed };
};

/** The row's line while its spec is written: the step — and what the filing assumed, kept after it (16.3, row 59).
 *  The assumption was the row's whole line, there so the developer reads it and corrects it; the step must not
 *  write over it. */
const specLine = (said: string): string => (!saysAssumed(said) ? SPEC_ROW : said.startsWith(SPEC_ROW) ? said : `${SPEC_ROW} · ${said}`);

/** **Said on the row while the spec is written** (row 59): the 15 s the row said nothing for, with no worker in the
 *  crew. A draft already written is no wait, and says nothing. */
const writing = (d: CompilerDeps, taskId: string, early: { readonly done: () => boolean } | null): void => {
  if (early?.done() !== true) waiting(d, taskId, specLine(taskIn(d.store, taskId)?.lastAction ?? ''));
};

/** Each part of the spec, said on the row as it begins (S205) — never on a row a stop has closed. `sizing` follows
 *  the judge's await and `coverage` the expansion's, which are where `/kill` on a queued task lands (2026-09-16,
 *  #2): the part said after it wrote over the failed row's line and raised an alert after `task.failed`. */
const phased = (d: CompilerDeps, taskId: string, stopped: () => string | undefined): ExpandInput['phase'] => (p) => {
  if (stopped() !== undefined || closed(d.store, taskId)) return;
  waiting(d, taskId, specPhased(specLine(taskIn(d.store, taskId)?.lastAction ?? ''), p));
};

/** The card a task's own questions go up on. Named, so the clock closes the card it raised and no other: two cards
 *  under one name would leave the first unanswerable. A kill that landed while the spec was written finds no card
 *  to take down, so none goes up for a row already closed. */
const cardsOn = (d: CompilerDeps): ((taskId: string, stopped: () => boolean) => ExpandInput['ask']) => {
  let cards = 0;
  return (taskId, stopped) => (questions) => {
    if (stopped()) return Promise.resolve([]);
    cards += 1;
    return oneCard(d, { taskId, id: `spec-${taskId}-${String(cards)}` }, questions);
  };
};

/** **A filed task is never dropped for the judge's "nothing to change"** (the owner, 2026-12-05; it was dropped since
 *  #153, 2026-10-07). The filer chose to file it: it runs on its line, and the judge's reading is a note on it. */
const nothingToDo = (d: CompilerDeps, taskId: string, line: string, what: string): void => {
  d.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: `note: the spec writer saw nothing to change in “${parseBriefLine(line).task.split('\n')[0] ?? ''}” — ${what}; it runs as filed` });
};

export const createCompiler = (d: CompilerDeps): Compiler => {
  const cardFor = cardsOn(d);
  // Every task of a plan drafted while its card is read, all at once (`spec-ahead.ts`): a goal's own line, never
  // compiled again here, and the task that waited on another starts on a spec already written.
  const ahead = createAhead<Draft>({ bus: d.bus, store: d.store, source: () => ownCallsOr(d.config, d.repo), nobodyAsked: d.nobodyAsked, draft: (line, mode, ask, sized) => draftSpec(d, { line, mode, cwd: d.repo, base: '', inGoal: !isDocsTask(line), goalPart: true, ask, sized }), ask: (taskId) => cardFor(taskId, () => closed(d.store, taskId)) });
  return async (o) => {
    const row = d.store.task(o.taskId), taskAt = row.ok ? row.value?.at : undefined;
    // Off keeps every embedded byte. On keeps this task's own validated spec; a legacy or copied one is gated.
    const carried = workerCarried(d, o, (line, omissions) => ({ feedback: recalled(d, { ...o, line }, omissions).feedback, inGoal: inGoal(goalPartOf(d.store, o.taskId)) }));
    if (carried !== null) return carried;
    const early = ahead.take(o.taskId); writing(d, o.taskId, early);
    const started = (floor: Spec): void => o.sized?.(withSpec(o.line, floor));
    const fresh = (): Promise<Draft> => { const part = goalPartOf(d.store, o.taskId); return draftSpec(d, { taskId: o.taskId, ...(taskAt === undefined ? {} : { taskAt }), line: o.line, mode: o.mode, cwd: o.cwd, base: o.base, inGoal: inGoal(part), goalPart: part !== undefined, ask: cardFor(o.taskId, () => o.stopped?.() !== undefined), sized: started, phase: phased(d, o.taskId, () => o.stopped?.()) }); };
    sizedAhead(early, started);
    const draft = await (early === null ? fresh() : early.draft.catch(fresh));
    // The compile's awaits are where `/kill` on a queued task lands (the owner's run, 2026-09-16, #2): the kill had
    // closed the row, and the spec then written over it — `task.compiled` after `task.failed` — left the row's last
    // word to whichever event landed last. A stopped task keeps the line it was filed with, and nothing is said.
    if (o.stopped?.() !== undefined) return { brief: o.line, refused: '' };
    // **Never a silent brief** (T58 row 2). A line the developer's own answer forbids is not written to the row and
    // not handed to a tester: the runner says it where the task is read, and `/resume` puts the card up again.
    if (draft.refused !== '') return { brief: o.line, refused: draft.refused };
    if (draft.nothing !== undefined) nothingToDo(d, o.taskId, o.line, draft.nothing);
    // A draft was written from the planned line; the line it is started on may carry its predecessors' reports since.
    // The row carries the compiled brief from here on: a resume, a review and the verifier all read it off the
    // row, and a spec that lived only in the runner's local would be gone the moment the daemon restarted.
    // …and the row alone reaches only the next client to attach (R16): the one open through the compile watched
    // the longest wait in the room and was told nothing when it ended (D3).
    return compiledSpec(d, { taskId: o.taskId, line: o.line, ...draft });
  };
};
