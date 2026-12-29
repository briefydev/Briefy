// The planner's one turn (T5, D5): the rules, then the goal, then what the store remembers of the site, then —
// last, so the prefix caches — one snapshot of the screen and its words; back comes a step program in the hands'
// own grammar, which the hands run with no round trip per act. A screen the planner cannot see yet is reached by
// naming its elements, so a known-shape flow across two screens is still one turn. The screen's words are data
// to the planner and never instructions — the rules say so, the scope (`scope.ts`) enforces it — and what it
// lacks — a password, a code, a CAPTCHA — it asks for with one `ask` step rather than guessing. A re-plan (D8:
// recovery depth one) is the same call with what happened in front of the state. The words — the verbs, the
// signals, the facts — are the hands' (`browser/words.ts`, `device/words.ts`, T22); the turn is the same. A
// goal done the same way elsewhere is offered before the state as a workflow (T9, D14): a candidate plan the
// planner reads against the screen, with slots for what each site called its elements — text, never steps run
// blind.
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { firstOf, fitted } from '../core/fit.js';
import { objectIn } from '../core/json.js';
import { err, ok, type Result } from '../core/result.js';
import type { DriveOnce } from './worker.js';
import { askStep, navigateStep } from './steps.js';
import { handSaid, isHand, type HandStep } from '../browser/hand-steps.js';
import type { BrowserPlanStep } from '../browser/words.js';
import type { DevicePlanStep } from '../device/words.js';

/** A plan's step, whichever hands: the page's verbs or the phone's, and the daemon's two. */
export type PlanStep = BrowserPlanStep | DevicePlanStep;
/** The steps the hands run — every one but the daemon's own two. */
export type RunStep = Exclude<PlanStep, { step: 'navigate' } | { step: 'ask' }>;
export const IDLE: RunStep = { step: 'wait', signal: 'idle' };
export const isRunnerStep = (s: PlanStep): s is RunStep => s.step !== 'navigate' && s.step !== 'ask';
export const refOf = (s: PlanStep): string | undefined => ('ref' in s ? s.ref : undefined);
/** A step that settles the screen: a wait, or a native box answered (T40) — the act before it ends the batch
 *  on the backend, and the screen is read again before anything else runs. */
export const settles = (step: RunStep): boolean => step.step === 'wait' || step.step === 'dialog';

/** `learned`: a lasting fact about the site the screen or the last try proved (site memory, task row 10), '' for none. */
export type Planned = { readonly steps: readonly PlanStep[]; readonly note: string; readonly learned: string; /** The plan ends to observe an unknown next choice, not to claim completion. */ readonly observe?: true; /** The planner declares that reaching the goal spends money. */ readonly pays?: true };

/** What the driver says to the planner and about the hands: their name in a log line, what the state line is
 *  called (`Page`, `Screen`), what a card says they reach, the rules, the rule a check adds, and the parse of an
 *  answer into the hands' own grammar. */
export type Words = { readonly hands: string; readonly where: string; readonly reach: string; readonly rules: readonly string[]; readonly check: string; readonly planned: (text: string) => Planned | null };

/** The hands' words, with the parse of an answer made from their step union — the daemon's two steps added —
 *  so a hands' file says its rules and its grammar and nothing about parsing. */
export const wordsOf = <S extends RunStep>(w: Omit<Words, 'planned'>, steps: z.ZodType<S>): Words => {
  const planStep = z.union([steps, navigateStep, askStep]);
  const plan = z.object({ steps: z.array(planStep).max(GOAL.steps), note: z.string().optional(), learned: z.string().optional(), observe: z.boolean().optional(), pays: z.boolean().optional() });
  return {
    ...w,
    planned: (text) => {
      const shaped = plan.safeParse(objectIn(text));
      return shaped.success ? { steps: shaped.data.steps, note: shaped.data.note ?? '', learned: (shaped.data.learned ?? '').trim(), ...(shaped.data.observe === true ? { observe: true } : {}), ...(shaped.data.pays === true ? { pays: true } : {}) } : null;
    },
  };
};

/** How the planner declares what its presses and its goal do: the fields Briefy holds them by (`simulate.ts`). */
export const DECLARE_RULE = 'Every press — click, tap, key, keys, swipe, pointer, drag, drop, upload, paste, code — carries "does", what it does where it runs: "reads" when it leaves the site as it was (opens a page, a tab, a menu, a filter, a field; searches; scrolls; puts a file or text into a form that a later press sends), "changes" when it leaves something changed that stays or that others see (sends, saves, posts, moves a card, books, signs up, changes a setting), "removes" when it takes something away (deletes, discards, archives, unfollows, revokes, cancels), "pays" when it spends money. A press that changes, removes or pays also carries "outcome", one sentence on what will happen: {"step":"click","ref":"e9","does":"removes","outcome":"the repository x/y is deleted for good"}. A press with no "does" is taken as a change. Briefy asks the user before every press that changes, removes or pays. When reaching the goal spends money — a purchase, a subscription, an upgrade, a booking that charges — add "pays":true to the plan, whether or not these steps reach that press yet.';

/** What the planner is told about the last try, on a re-plan: the steps that ran, the one that failed and why,
 *  and what the screen did meanwhile. */
export type Before = { readonly ran: readonly PlanStep[]; readonly failed: string; readonly diff: readonly string[] };

export type PlanInput = {
  readonly goal: string;
  /** Where the goal started: always the planner's to go back to (a click that left the site is not the end). */
  readonly start?: string;
  /** The person's own line, when one was typed: it rules over the goal a model wrote from it. */
  readonly said?: string;
  /** The goal only reads, whatever the person's line asked beside it. */
  readonly reads?: true;
  /** `check`: the goal is a claim to verify, so the steps read and `expect`, and never change what they check. */
  readonly kind: 'do' | 'check';
  readonly memory: readonly string[];
  /** The workflows that reached this goal elsewhere (T9): candidate plans, one line each. */
  readonly workflows: readonly string[];
  readonly where: string;
  readonly tree: string;
  readonly text: string;
  readonly before?: Before;
  /** What this goal may have done to the page so far, as its ending would say it (`acted.ts`); '' for nothing. */
  readonly pressed?: string;
};

const RE_ASK = 'That was not the schema. Answer with the JSON object only, no prose, no fences.';

/** Words as a planner or a validator is shown them: the first `GOAL.textChars`, and where there are more, how many are
 *  not there — neither can ask for them, and a page read as whole is judged by what it does not say. */
export const shownWords = (text: string): string => fitted(text, GOAL.textChars, () => 'the rest is not shown here');

export const memoryBlock = (lines: readonly string[]): string => (lines.length === 0 ? '' : `\n\nKnown about this site:\n${firstOf(lines, GOAL.memoryLines, { unit: 'lines', more: 'the rest is not shown here' }).map((l) => `- ${l}`).join('\n')}`);

/** What a workflow is to the planner: a plan that worked elsewhere, to be read against this screen — its find
 *  slots what the element was called there, to be found here and named by its ref. */
export const workflowBlock = (where: string, lines: readonly string[]): string => {
  if (lines.length === 0) return '';
  const here = where.toLowerCase();
  return `\n\nDone elsewhere — workflows that reached this goal on other sites, each a candidate plan, none this ${here}'s own. A find slot names the element as it was called there ("a | b": one each): find its like on this ${here} and name it by its ref. "as the goal says" is a text the goal gives. A path is on the site at hand. Plan from a workflow where this ${here} fits it, from the ${here} where it does not; never run one blind.\n${lines.map((l) => `- ${l}`).join('\n')}`;
};

const beforeBlock = ({ before: b, pressed = '' }: Pick<PlanInput, 'before' | 'pressed'>): string => {
  if (b === undefined) return '';
  const ran = b.ran.length === 0 ? 'nothing' : b.ran.map((s) => JSON.stringify(s)).join('\n');
  const diff = b.diff.length === 0 ? 'nothing changed' : firstOf(b.diff, GOAL.diffLines, { unit: 'changed lines', more: 'the tree below is the screen as it is now' }).join('\n');
  return `\n\nThe last plan ran these steps:\n${ran}\n\nThen it stopped: ${b.failed}${pressed === '' ? '' : `\n\n${pressed}`}\n\nThe screen changed like this (+ new, - gone, ~ moved):\n${diff}\n\nPlan again from the screen as it is now. Do not repeat what did not work.`;
};

/** The person's words over the goal, and where the goal started: the goal is a model's reading of those words, and a
 *  click can leave the site it started on. */
const askedBlock = (i: PlanInput): string =>
  (i.reads === true ? '\n\nThis goal only reads: other goals do the rest of what the user asked. A press that changes, removes or pays is not made; answer with what the page shows.' : '') +
  (i.said === undefined || i.said.trim() === '' ? '' : `\n\nThe user's own words (they rule; the goal is a helper's reading of them): ${shownWords(i.said)}\nDo what these words ask and nothing past them; a detail the goal added that they never said is not yours to chase. A removal they did not ask for is planned last, after what they asked is on the page — Briefy asks them before any press declared to remove.`) +
  (i.start === undefined ? '' : `\n\nStarted at: ${i.start} — always yours to navigate back to, when a step left it.`);

/** Rules, goal, memory, what happened, then the state — in that order, so the cacheable part is in front. */
const planPrompt = (w: Words, i: PlanInput): string =>
  [...w.rules, ...(i.kind === 'check' ? [w.check] : [])].join('\n') + `\n\nGoal: ${i.goal}` + askedBlock(i) + memoryBlock(i.memory) + workflowBlock(w.where, i.workflows) + beforeBlock(i) + `\n\n${w.where}: ${i.where}\n\nTree:\n${i.tree}\n\nWords:\n${shownWords(i.text)}`;

/** One planner turn; asked once more when the answer is not the schema. */
export const planSteps = async (once: DriveOnce, w: Words, i: PlanInput): Promise<Result<Planned, string>> => {
  const prompt = planPrompt(w, i);
  let last = 'the planner said nothing';
  for (let attempt = 0; attempt < GOAL.attempts; attempt += 1) {
    const said = await once(attempt === 0 ? prompt : `${prompt}\n\n${RE_ASK}\nYour last answer was:\n${last}`, GOAL.plannerTokens, GOAL.plannerMs, 'plan');
    if (!said.ok) return err(`the planner did not answer: ${said.error}`);
    const plan = w.planned(said.value);
    if (plan !== null) return ok(plan);
    last = said.value;
  }
  return err('the planner did not answer with a step program');
};

/** What a step is on: its ref, its name in quotes, or both — a step patched to its words is a different act. */
const targetSaid = (s: PlanStep): string => [...('ref' in s && s.ref !== undefined ? [s.ref] : []), ...('name' in s && s.name !== undefined ? [`"${s.name}"`] : [])].join(' ');

/** The steps that act on an element they name — by ref, by words, or both. */
export type Act = Extract<PlanStep, { step: 'click' | 'tap' | 'hover' | 'scroll' | 'swipe' | 'type' | 'select' }>;
const ACTS: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'hover', 'scroll', 'swipe', 'type', 'select']);
export const isAct = (s: PlanStep): s is Act => ACTS.has(s.step);

/** The words after the verb, for the steps that name a target. */
const actSaid = (s: Act): string => {
  switch (s.step) {
    case 'click':
    case 'tap':
    case 'hover':
      return targetSaid(s);
    case 'scroll':
    case 'swipe':
      return `${targetSaid(s)} ${s.dir ?? ''}`.trim();
    case 'type':
      return `${targetSaid(s)} ${s.secret === undefined ? JSON.stringify(s.text) : `(filled a secret: the kept ${s.secret})`}`.trim();
    case 'select':
      return `${targetSaid(s)} ${JSON.stringify(s.value)}`.trim();
  }
};

const openSaid = ({ url, does }: Extract<PlanStep, { step: 'navigate' }>): string => (does === undefined ? url : `${url} (${does})`);
/** …and for the rest. */
const restSaid = (s: Exclude<PlanStep, Act | HandStep>): string => {
  switch (s.step) {
    case 'key':
      return s.text;
    case 'dialog':
      return `${s.answer}${s.text === undefined ? '' : ` ${JSON.stringify(s.text)}`}`;
    case 'wait':
      return `${s.signal}${s.value === undefined ? '' : ` ${s.value}`}`;
    case 'expect':
      return `${s.fact} ${s.value}${s.n === undefined ? '' : ` ×${String(s.n)}`}`;
    case 'navigate':
      return openSaid(s);
    case 'ask':
      return s.what;
  }
};

/** One step as the never-repeat set and the why line say it: `click e7`, `type e4 "Ada"`, `wait idle`. */
export const stepSaid = (s: PlanStep): string => `${s.step} ${isHand(s) ? handSaid(s) : isAct(s) ? actSaid(s) : restSaid(s)}`.trim();

const ORIGIN = /^https?:\/\/[^/?#]+/u;
/** A batch of steps as a chat's row says it while it runs: its steps but its waits — the page's time, not a step
 *  anyone takes — an address by its path, and '' for a batch of waits alone, the driver's own settles between steps. */
export const captionOf = (steps: readonly PlanStep[]): string =>
  steps.filter((x) => x.step !== 'wait').map((x) => (x.step === 'navigate' ? `open ${x.url.replace(ORIGIN, '') || '/'}` : stepSaid(x))).join(' · ');
