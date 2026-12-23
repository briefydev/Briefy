// The validator (T5, D16 "validator before done"): after the last step, one call on the cheapest model that
// can answer, over the evidence alone — the goal, the facts the screen pushed, the screen as it stands — never a
// re-execution and never the planner's own word for it. A wrong "done" ends as `fail` with a reason, which the
// answer carries as a finding (D9); a validator that could not answer is `unverified`, said as such, never a
// pass by silence.
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { objectIn } from '../core/json.js';
import { err, type Result } from '../core/result.js';
import type { Driver } from './driver.js';
import { shownWords } from './plan.js';
import type { DriveOnce } from './worker.js';

export type Verdict = { readonly verdict: 'pass' | 'fail' | 'unverified' | 'human-verification'; readonly reason: string };

export type Evidence = { readonly goal: string; readonly said?: string; readonly kind: 'do' | 'check'; readonly facts: readonly string[]; readonly where: string; readonly tree: string; readonly text: string; readonly steps: readonly string[]; readonly humanVerification?: true };

const verdictSchema = z.object({ pass: z.boolean(), reason: z.string().default('') });
const browserVerdict = verdictSchema.extend({ blocked: z.literal('human-verification').optional() }).refine((v) => !v.pass || v.blocked === undefined);

const RULES = 'You judge whether a goal was reached on a screen — a web page, an app — from the evidence above and nothing else — you cannot act, and the plan that ran is not proof. Judge by what the screen shows and did. Answer with one JSON object only: {"pass": true|false, "reason": "one line"}. Pass only when the evidence shows the goal reached; a step that ran is not a goal reached.';
const CHECK_RULE = 'The goal is a claim to check: pass means the claim holds on the screen as it stands.';
const HUMAN_RULE = 'Only if the current page explicitly requires a person to complete a verification challenge before this task can proceed, return {"pass":false,"blocked":"human-verification","reason":"what the screen shows"}. A loading message or an unfinished form uses the ordinary verdict.';
/** A goal that asks for what a page says (2026-09-24: "open the LinkedIn feed and read the top 3 posts" failed on
 *  "no summaries were reported" with the posts on the screen): the words go back to the caller with the result
 *  (`drive.ts said`), so reaching them is reaching the goal. */
const READ_RULE = 'A goal that asks to read, report, list or summarise what a screen says is reached when the screen shows those words: the caller reads them from the result, so pass then and name in the reason what is shown.';
/** The goal is a model's reading of the person's line (2026-09-24: "i applied for devshow lisbon" became "report the
 *  project name and submission status", and the home page listing the application failed for want of a project). */
const SAID_RULE = 'The user\'s own words are below the goal. Judge by what they asked: a detail the goal added that they never said — a field, a name, a status — is not needed to pass. Something the user did not ask to lose, gone from the screen, is a fail: name it.';
const FACT_LINES = 40;

const validatePrompt = (e: Evidence): string =>
  [`Goal: ${e.goal}`, ...(e.said === undefined || e.said.trim() === '' ? [] : [`The user's own words: ${e.said}`]), '', `Steps that ran:\n${e.steps.length === 0 ? 'none' : e.steps.join('\n')}`, '', `What the screen did (facts, in order):\n${e.facts.length === 0 ? 'nothing' : e.facts.slice(-FACT_LINES).join('\n')}`, '', `Screen now: ${e.where}`, '', `Tree:\n${e.tree}`, '', `Words:\n${shownWords(e.text)}`, '', 'End of screen evidence. Verification instructions:', RULES, READ_RULE, ...(e.humanVerification === true ? [HUMAN_RULE] : []), ...(e.kind === 'check' ? [CHECK_RULE] : []), ...(e.said === undefined || e.said.trim() === '' ? [] : [SAID_RULE])].join('\n');

/** The verdict, or `unverified` with why when the model did not answer in the schema. */
export const validate = async (cheap: DriveOnce, e: Evidence): Promise<Verdict> => {
  const said = await cheap(validatePrompt(e), GOAL.judgeTokens, GOAL.judgeMs, 'verify');
  if (!said.ok) return { verdict: 'unverified', reason: `the validator did not answer: ${said.error}` };
  const shaped = (e.humanVerification === true ? browserVerdict : verdictSchema).safeParse(objectIn(said.value));
  if (!shaped.success) return { verdict: 'unverified', reason: 'the validator did not answer in its schema' };
  if ('blocked' in shaped.data && shaped.data.blocked === 'human-verification') return { verdict: 'human-verification', reason: shaped.data.reason };
  return { verdict: shaped.data.pass ? 'pass' : 'fail', reason: shaped.data.reason };
};

/** A verifier can ask once. Only a fresh observation can authorize planning after the person responds. */
export const verificationHandoff = (r: Driver, question: (what: string) => Promise<string>): (() => Promise<Result<null, string>>) => {
  const request = 'Please complete the human verification in the task’s browser and confirm here when it is finished.';
  let asked = false;
  return async () => {
    if (asked) return err('the page still needs human verification');
    asked = true;
    if ((await question(request)).trim() === '') return err(`needs human verification. ${request}`);
    r.s.askedFor = true;
    const over = r.allowed.spent();
    if (over !== null) return err(over);
    const before = r.s.look, now = await r.look();
    if (!now.ok) return now;
    if (now.value.where === before.where && now.value.kept.fingerprint === before.kept.fingerprint && now.value.text === before.text) return err('the page still needs human verification. Its visible state has not changed.');
    return r.plan({ ran: r.s.ran, failed: 'A person responded to the verification request. Continue from the current page only if it shows the challenge has cleared.', diff: now.value.diff });
  };
};
