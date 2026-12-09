// The loop of one goal on one pair of hands (T5, T22; D5 D6 D7 D8 D9 D16 D17): the plan — the planner's, or a
// kept flow's (T8) — run in batches cut at a navigate, at an `ask`, and before a step that cannot be taken
// back — its outcome the plan's own word (T48), else a look ahead paid for; after each batch the screen is read
// again and diffed. Nothing loops: the same acts on the same screen are never run twice, two batches that leave
// the screen as it was are stuck, and every obstacle climbs the ladder once — re-read, text match, direct URL,
// one re-plan — then the report.
// A kept flow that stalls climbs the same ladder on the step that stalled, never the whole goal (T8: "a
// broken flow heals one step"). Every step that ran is kept by its words and its print as it goes, so what a
// done goal leaves (`keep.ts`) is the flow that got it there whatever plan each step came from.
import { GOAL } from '../core/budgets.js';
import { ok, type Result } from '../core/result.js';
import { describeGoalRetry, describeGoalWrite, worldChangeReach } from '../workers/describe.js';
import { isLoopbackUrl } from '../harness/hosts.js';
import { movesMoney } from '../harness/modes.js';
import { keptStep, type Kept, type Print } from './flows.js';
import type { Hands, Look, Ran } from './hands.js';
import { chooseRef } from './choose.js';
import { failedKind, heal, repeatKey, whyLine, type Healing, type Obstacle, type ObstacleKind, type Rung } from './heal.js';
import { filesUnasked, gated, lookedAt, outcomeOf, targetOf } from './gate.js';
import { planSteps, stepSaid, type Before, type PlanStep, type RunStep } from './plan.js';
import { inScope, isWrite, scopeOf, scopeSaid, siteOf, writesAfter, type Scope } from './scope.js';
import { foreseen } from './simulate.js';
import { removalUnasked, unaskedSaid } from './removal.js';
import { given } from './addresses.js';
import type { Ask, DriveDeps, Finding } from './drive.js';

const MS_PER_S = 1000;
const IDLE: RunStep = { step: 'wait', signal: 'idle' };
/** An `ask` that wants the site's login: a password, a username, an email to sign in with. */
const asksForLogin = (what: string): boolean => /password|passphrase|passcode|username|user name|sign[- ]?in|log[- ]?in|credential|email/iu.test(what);
/** An `ask` that only says the page has not drawn yet — "re-run once the Featured list is loaded" went up as a card
 *  with nothing to answer but skip, and held the goal 41 s (2026-09-24). Waiting is the driver's, not the person's. */
const NOT_DRAWN = /\b(?:not|n't)\s+(?:yet\s+)?(?:rendered|loaded|drawn|visible|shown|listed|populated)\b|\bstill\s+loading\b|\bspinner\b|\bonce\b.{0,60}\b(?:loads|loaded|rendered|renders|visible|appears)\b/iu;
/** …or asks for the tree read again — "reload the tree after scrolling so I can name the edit button" went up as a
 *  card on full-auto (2026-09-24). Reading the screen is the driver's, never the person's. */
const TREE_ASK = /\b(?:page\s+)?tree\b|\brefs?\b|\bre-?(?:read|load)\b|\bafter\s+scrolling\b/iu;
/** What only the person holds: a code sent to them, a CAPTCHA — asked on every dial, as a login is. */
const ONLY_THEIRS = /captcha|one[- ]time|\botp\b|2fa|two[- ]factor|verification|security code|\bsms\b|authenticator/iu;
/** Asks a full-auto goal answers itself, re-planning on the screen read again: then it stops. */
const ALONE_MAX = 2;
const SETTLE: RunStep = { step: 'wait', signal: 'quiet' };
/** A settle that ran out — `idle` or `quiet`, a guess at when a page is done, never a thing named — is no failure
 *  (2026-09-24: ETHGlobal's Dashboard drew in three seconds and the goal gave up at five). A route, a text or a
 *  selector that did not come still is. */
const RAN_OUT = /^step \d+ wait: (?:idle|quiet) did not come within \d+ ms$/u;
/** What the planner is told instead of a card (T43): the login is kept, and typed by the daemon. */
const LOGIN_KEPT = 'the login for this site is kept by the user and typed by Briefy: put {"step":"type","ref":<the username field>,"secret":"username"} and {"step":"type","ref":<the password field>,"secret":"password"} in the plan, with no text, then submit; never ask for them';

const isRunnerStep = (s: PlanStep): s is RunStep => s.step !== 'navigate' && s.step !== 'ask';
const refOf = (s: PlanStep): string | undefined => ('ref' in s ? s.ref : undefined);

export type Stop = { readonly why: string };
/** A step as it ran, by its words, with its print: what the flow is made of. */
type FlowStep = { readonly step: PlanStep; readonly print: Print };
type State = { /** Every page this goal has been on, by its address: where a navigate may go back to. */ been: Set<string>; /** The screen was read again for a planner that said it had not drawn: once a goal. */ reread: boolean; /** Asks answered by the planner itself on full-auto. */ alone: number; /** This plan deliberately ends to observe its next choice. */ observe: boolean; steps: readonly PlanStep[]; at: number; look: Look; /** The look the plan was written against: where a step's ref has its line. */ written: Look; ran: PlanStep[]; flow: FlowStep[]; executed: number; turns: number; replans: number; tried: string[]; rungs: Set<Rung>; seen: Set<string>; stuck: number; findings: Finding[]; asked: boolean; /** The planner asked the user for something: what was typed is not kept. */ askedFor: boolean; simulated: Set<number>; visited: Set<string>; /** The last step that failed on the screen, for a stop that comes after it. */ failed: string; /** The flow this goal ran to done before, if one is kept — the plan, with no turn paid. */ kept: Kept | null; known: boolean; /** What the site module had to say (T8) — on the line, so a row says it. */ note: string };

/** A step that settles the screen: a wait, or a native box answered (T40) — the act before it ends the batch
 *  on the backend, and the screen is read again before anything else runs. */
const settles = (step: RunStep): boolean => step.step === 'wait' || step.step === 'dialog';

/** Where a batch ends: at a navigate or an ask, at a step still to be read before it runs (`stops`), and after a
 *  wait or a native box (T40) — the checks right behind it included — so every batch is one settle point, and the
 *  never-repeat set and the stuck rule read the screen between any two acts that wait on it (D8). */
const cutsAt = (s: State, i: number, o: { readonly waited: boolean; readonly stops: (i: number) => boolean }): boolean => {
  const step = s.steps[i];
  if (step === undefined || !isRunnerStep(step)) return true;
  if (o.waited && step.step !== 'expect') return true;
  return i > s.at && o.stops(i) && !s.simulated.has(i);
};

/** The batch from `at`, ending on a wait so the screen is quiet when it is read again. */
const batchFrom = (s: State, stops: (i: number) => boolean): readonly RunStep[] => {
  const out: RunStep[] = [];
  let waited = false;
  for (let i = s.at; i < s.steps.length && !cutsAt(s, i, { waited, stops }); i += 1) {
    const step = s.steps[i];
    if (step === undefined || !isRunnerStep(step)) break;
    out.push(step);
    waited = waited || settles(step);
  }
  const last = out.at(-1);
  return last === undefined || settles(last) || last.step === 'expect' ? out : [...out, IDLE];
};

/** What a run knows before its first step: the first look, and the flow kept from before, if any. */
export type Opening = { readonly first: Look; readonly kept: Kept | null };

/** The driver as `drive.ts` holds it: its state, the plan's two ways in, one step, the clocks. */
export type Driver = Pick<Hands, 'look'> & {
  readonly s: State;
  readonly elapsed: () => number;
  readonly stop: (why: string) => Stop;
  readonly plan: (before?: Before) => Promise<Result<null, string>>;
  readonly known: (steps: readonly PlanStep[]) => void;
  readonly step: () => Promise<Stop | null>;
  readonly budgetSpent: () => string | null;
  /** The screen given until it is quiet, and read again: what the validator judges. */
  readonly settled: () => Promise<void>;
};

/** A goal driven on one pair of hands. */
export const driver = (d: DriveDeps, ask: Ask, hands: Hands, o: Opening): Driver => {
  const began = Date.now();
  const scope: Scope = scopeOf({ goal: ask.goal, start: ask.start, mode: ask.mode });
  const s: State = { been: new Set([ask.start]), reread: false, alone: 0, observe: false, steps: [], at: 0, look: o.first, written: o.first, ran: [], flow: [], executed: 0, turns: 0, replans: 0, tried: [], rungs: new Set(), seen: new Set(), stuck: 0, findings: [], asked: false, askedFor: false, simulated: new Set(), visited: new Set([ask.start]), failed: '', kept: o.kept, known: false, note: '' };
  const elapsed = (): number => Date.now() - began;
  const stop = (why: string): Stop => ({ why: whyLine(why, s.tried, elapsed()) });
  /** The files of step `i` the person never named and this goal never downloaded (`gate.ts`). */
  const unasked = (i: number): readonly string[] => { const st = s.steps[i]; return st === undefined ? [] : filesUnasked(ask, st, hands.downloaded?.() ?? []); };
  /** The screen is this machine's: a page on loopback, the task's own app (#81), or hands that say their screen is. */
  const own = (): boolean => hands.own === true || isLoopbackUrl(hands.where());
  /** Whether step `i` is read before it runs: the gate's press (`gate.ts`), or files nobody named. */
  const stops = (i: number): boolean => gated(s.steps, i, s.look, { own: own(), worker: d.ownCalls?.() === true }) || unasked(i).length > 0;
  const relook = async (): Promise<Result<Look, string>> => {
    const looked = await hands.look();
    if (looked.ok) s.look = looked.value;
    s.been.add(hands.where());
    return looked;
  };
  const relookOrStop = async (): Promise<Stop | null> => { const looked = await relook(); return looked.ok ? null : stop(looked.error); };
  /** A new program owns its observation request and must earn its own action clearances. */
  const replaceSteps = (steps: readonly PlanStep[], observe = false): void => { s.steps = steps; s.observe = observe; s.simulated.clear(); };
  const plan = async (before?: Before): Promise<Result<null, string>> => {
    s.turns += 1;
    const planned = await planSteps(d.once, d.words, { goal: ask.goal, start: ask.start, ...(ask.said === undefined ? {} : { said: ask.said }), kind: ask.kind, memory: d.memory(siteOf(hands.where())), workflows: d.workflows?.offered(d.words.hands, ask.goal) ?? [], where: s.look.where, tree: s.look.kept.lines.join('\n'), text: s.look.text, ...(before === undefined ? {} : { before }) });
    if (!planned.ok) return planned;
    replaceSteps(planned.value.steps, planned.value.observe === true);
    s.at = 0;
    s.written = s.look;
    d.decided?.({ goal: ask.goal, where: s.look.where, tree: s.look.kept.lines.join('\n'), text: s.look.text.slice(0, GOAL.textChars), steps: s.steps });
    if (planned.value.note !== '') d.log(`${d.words.hands}: the planner notes — ${planned.value.note}`);
    if (planned.value.learned !== '') d.learn?.(siteOf(hands.where()), planned.value.learned);
    return ok(null);
  };
  /** The kept flow as the plan, with no turn paid (D3): the module's steps when it has them, else the store's. */
  const known = (steps: readonly PlanStep[]): void => {
    replaceSteps(steps);
    s.known = true;
    d.log(`${d.words.hands}: a known flow — ${String(steps.length)} steps, no planner turn`);
  };
  /** A planner turn told what stopped the last plan, on the screen as it is now: null, or the stop. */
  const planOn = async (failed: string): Promise<Stop | null> => {
    const planned = await plan({ ran: s.ran, failed, diff: s.look.diff });
    return planned.ok ? null : stop(planned.error);
  };
  /** One more planner turn, told what happened: recovery depth one (D8). */
  const replan = (failed: string): Promise<Stop | null> => {
    s.replans += 1;
    s.rungs.clear();
    return planOn(failed);
  };
  /** A successful navigation spends one step, whether planned or chosen by recovery. */
  const navigate = async (url: string): Promise<Result<boolean, string>> => {
    s.visited.add(url); const went = await hands.navigate(url);
    if (went.ok) s.executed += 1; return went;
  };
  /** The rung, done: the step patched to its words, a navigate where the goal names, the re-plan. */
  const climb = async (next: Healing, step: PlanStep, error: string): Promise<Stop | null> => {
    if (next.rung === null) return stop(next.why);
    if (next.rung === 'choose') return null;
    s.rungs.add(next.rung);
    s.tried.push(next.rung);
    if (next.rung === 'text match') s.steps = s.steps.map((x, i) => (i === s.at ? next.step : x));
    if (next.rung === 'direct URL') {
      const went = await navigate(next.url);
      if (!went.ok) return stop(went.error);
      const looked = await relook();
      if (!looked.ok) return stop(looked.error);
    }
    return next.rung === 'direct URL' || next.rung === 're-plan' ? replan(`${stepSaid(step)}: ${error}`) : null;
  };
  /** The choose rung (T47): one small call on the cheap door — the goal, the step, the tree as it stands — for
   *  the one element the step means. A ref on the tree patches the step, which runs again; none climbs on. */
  const chosen = async (next: Extract<Healing, { rung: 'choose' }>): Promise<boolean> => {
    s.rungs.add('choose');
    s.tried.push('choose');
    s.turns += 1;
    const pick = await chooseRef(d.cheap, { goal: ask.goal, step: next.step, said: stepSaid(next.step), look: s.look });
    if (pick === null) return false;
    s.steps = s.steps.map((x, i) => (i === s.at ? pick.step : x));
    d.log(`${d.words.hands}: choose ${pick.ref} "${pick.name}"`);
    return true;
  };
  /** The strategy after a step stalled: the asking profiles' one card, at the first change of strategy (D7),
   *  then the ladder's next rung. A kept flow's step climbs the same ladder as a planned one: the flow is
   *  healed there, not forgotten (T8). */
  const stalled = async (step: PlanStep, error: string, before: Look, recovery: { readonly kind: ObstacleKind; readonly needsObservation?: true | undefined }): Promise<Stop | null> => {
    if (recovery.needsObservation !== true && d.profile() !== 'full-auto' && !s.asked) {
      s.asked = true;
      if (!(await d.card(describeGoalRetry(d.words, { goal: ask.goal, error })))) return stop(`${error}; you said not to try another way`);
    }
    if (s.known && s.tried.length === 0) s.tried.push('the known flow');
    const obstacle = (): Obstacle => ({ step, error, kind: recovery.kind, before, now: s.look, written: s.written, goal: ask.goal, visited: s.visited, tried: s.rungs, mayReplan: s.replans < GOAL.replans });
    let next = heal(obstacle());
    if (next.rung === 'choose') {
      if (await chosen(next)) return null;
      next = heal(obstacle());
    }
    return climb(next, step, error);
  };
  /** An obstacle: the ladder's next rung, or the stop. A failed `expect` is a finding, not an obstacle. */
  const obstacle = (hit: string, before: Look, recovery: { readonly kind: ObstacleKind; readonly needsObservation?: true | undefined } = { kind: 'failed' }): Promise<Stop | null> => {
    const step = s.steps[s.at];
    // A screen that would not move after a step failed on it is said with that failure: it is what a reader asks.
    const error = recovery.kind === 'stuck' && s.failed !== '' ? `${hit}, after ${s.failed}` : hit;
    if (recovery.kind !== 'stuck') s.failed = hit;
    if (step === undefined) return Promise.resolve(stop(error));
    if (step.step === 'expect') {
      // A planner's check for a page its plan never saw is a guess (GitHub's /repos, 2026-09-24): the validator
      // judges that page from its words instead. A kept flow's checks ran to done before, so they still count.
      if (!s.known && s.look.where !== s.written.where) d.log(`${d.words.hands}: a check written blind for ${s.look.where} missed — the validator judges it`);
      else s.findings.push({ check: stepSaid(step), ok: false, why: error });
      s.at += 1;
      return Promise.resolve(null);
    }
    // A goal held to its kept steps climbs no ladder (`DriveDeps.keptOnly`): the step it could not take is its end,
    // said once — the runner's own `step 1 click: ` before its error left off.
    return d.keptOnly === true ? Promise.resolve(stop(`${stepSaid(step)}: ${error.replace(/^step \d+ \S+: /u, '')}`)) : stalled(step, error, before, recovery);
  };
  /** An address in the goal's sites that nobody gave, planned (`addresses.ts`); a kept flow's went somewhere real. */
  const guessed = (url: string): boolean => inScope(scope, url) && !s.known && !given(url, { goal: ask.goal, ...(ask.said === undefined ? {} : { said: ask.said }), been: s.been, text: s.look.text });
  const navigateStep = async (step: Extract<PlanStep, { step: 'navigate' }>): Promise<Stop | null> => {
    const before = s.look;
    if (!inScope(scope, step.url)) {
      if (!writesAfter(s.steps, s.at)) {
        d.log(`${d.words.hands}: refused navigate ${step.url} — outside the goal's scope (${scopeSaid(scope)})`);
        return obstacle(`navigate ${step.url} refused: outside the goal's scope`, before);
      }
      const acts = s.steps.slice(s.at + 1).filter(isWrite).map(stepSaid).join(', ');
      // Full-auto asks nobody (the owner, 2026-09-24), and a write off the goal's sites is what a page's words would
      // steer a planner to: refused as a read is, never carried out unasked.
      if (d.profile() === 'full-auto') {
        d.log(`${d.words.hands}: refused navigate ${step.url} — writes outside the goal's scope (${scopeSaid(scope)}), and full-auto asks nobody`);
        return obstacle(`navigate ${step.url} refused: writes outside the goal's scope`, before);
      }
      if (!(await d.card(describeGoalWrite(d.words, { goal: ask.goal, origin: siteOf(step.url), steps: acts })))) return stop(`you refused a write on ${siteOf(step.url)}`);
    }
    // A planner sees a link's words, never its address: a path nobody gave is a guess (`addresses.ts`). A kept flow's
    // navigates went somewhere real before.
    if (guessed(step.url)) {
      d.log(`${d.words.hands}: refused navigate ${step.url} — an address nobody gave`);
      return obstacle(`navigate ${step.url} refused: an address nobody gave — click the link that goes there`, before);
    }
    const went = await navigate(step.url);
    if (!went.ok) return stop(went.error);
    s.ran.push(step);
    s.flow.push({ step, print: null });
    s.at += 1;
    return relookOrStop();
  };
  /** The screen given until it is quiet and read again, the line logged, and one more plan told why (R7: the
   *  planner's not-drawn ask and a full-auto ask both come here). */
  const againAfter = async (o: { readonly said: string; readonly failed: string }): Promise<Stop | null> => {
    const waited = await hands.run([SETTLE]);
    if (!waited.ok) return stop(waited.error);
    const looked = await relook();
    if (!looked.ok) return stop(looked.error);
    d.log(`${d.words.hands}: ${o.said}`);
    return planOn(o.failed);
  };
  /** A page the planner says has not drawn: given until it is quiet, read again, planned on once more — no card. */
  const reread = (what: string): Promise<Stop | null> => {
    s.reread = true;
    return againAfter({ said: 'the planner said the page had not drawn — read again, no card', failed: `you said: ${what} — the page was given time and read again; plan on what it shows now, and never ask the user to wait for a page` });
  };
  /** An ask that is the driver's to answer, once a goal: wait for the page, read the tree again. */
  const drivers = (what: string): boolean => !s.reread && (NOT_DRAWN.test(what) || TREE_ASK.test(what));
  /** An ask the planner answers itself: a decision on full-auto, never a secret only the person holds. */
  const decides = (what: string): boolean => d.profile() === 'full-auto' && !ONLY_THEIRS.test(what) && !asksForLogin(what) && !removalUnasked(ask, what);
  /** An `ask` on full-auto (the owner, 2026-09-24: "I'm in fully auto mode and it keeps asking me"): nobody is
   *  asked a decision. The screen is read again and the planner decides as a careful user would — twice at most.
   *  A secret only the person holds — a login nobody kept, a code, a CAPTCHA — is no decision, and is still asked. */
  const alone = (what: string): Promise<Stop | null> => {
    if (s.alone >= ALONE_MAX) return Promise.resolve(stop(`the planner kept asking on full-auto: ${what}`));
    s.alone += 1;
    return againAfter({ said: `full-auto — the planner asked "${what}", nobody is asked; it decides on the screen read again`, failed: `you asked: ${what} — nobody is asked on full-auto: the screen was read again; decide from what it shows as a careful user would, and never ask again` });
  };
  /** An `ask` for a login the store keeps is the daemon's to answer (T43): no card, the planner told to type
   *  the two as secrets. Anything else — a code, a CAPTCHA, a site with no login kept — is the person's. */
  const askStep = async (step: Extract<PlanStep, { step: 'ask' }>): Promise<Stop | null> => {
    if (drivers(step.what)) return reread(step.what);
    const kept = asksForLogin(step.what) && d.login?.(siteOf(hands.where())) === true;
    if (decides(step.what)) return alone(step.what);
    const answer = kept ? LOGIN_KEPT : await d.question(step.what);
    if (answer === '') return stop(`needs ${step.what}`);
    s.askedFor = !kept;
    const planned = await plan({ ran: s.ran, failed: `you asked: ${step.what} — ${kept ? answer : `the user answered: ${answer}`}`, diff: [] });
    return planned.ok ? null : stop(planned.error);
  };
  /** Before a step that cannot be taken back: the look ahead, then the step or a card (D17). The card's reach is
   *  the browser layer's word for a world change, and its text names the origin, so the gate can say whose site
   *  and what lifts it — never "cannot name where to" (task #81). */
  const lookAhead = async (step: RunStep): Promise<Stop | null> => {
    const origin = siteOf(hands.where());
    const files = unasked(s.at);
    if (files.length > 0) return filesIn(step, files, origin);
    const line = targetOf(s.steps, s.at, s.look) ?? stepSaid(step);
    // A removal the person's words never asked for is theirs to allow on every dial, as money is (`removal.ts`).
    if (removalUnasked(ask, `${line} ${outcomeOf(step)}`)) return unaskedRemoval(step, line, origin);
    return pressAfterLook(step, { line, origin });
  };
  /** The prediction and its permission outcome, shared by freshly planned and kept steps. */
  const pressAfterLook = async (step: RunStep, at: { readonly line: string; readonly origin: string }): Promise<Stop | null> => {
    const { line, origin } = at;
    const worker = d.ownCalls?.() === true;
    const seen = await foreseen((...args) => { s.turns += 1; return d.once(...args); }, { goal: ask.goal, step: lookedAt(step), line, where: hands.where(), outcome: outcomeOf(step), profile: d.profile, own, worker });
    // Full-auto asks nobody (the owner, 2026-09-24): a press the look ahead says goes past the goal is not made, and
    // the goal stops saying why. Money is the one card every dial keeps (§13).
    if (!worker && !seen.proceed && d.profile() === 'full-auto' && !movesMoney(line)) return stop(`not pressed: ${stepSaid(step)} — ${seen.outcome}; full-auto asks nobody, so a press past the goal is not made`);
    // The worker's unsettled prediction reaches the same gate as its tools: ask, or park on full-auto.
    if (!seen.proceed && !(await carded(step, `${stepSaid(step)} on ${line} at ${origin} — ${seen.outcome}`, origin))) return stop(`${worker && d.profile() === 'full-auto' ? 'not pressed' : 'you refused'} ${stepSaid(step)}: ${seen.outcome}`);
    return cleared();
  };
  /** One card on the step at hand: its words, the origin its reach is said by. */
  // The worker's request uses the same tool identity as its MCP/relay acts, so the existing gate reads its world
  // change reach. A bare "browser"/"device" is unknown to that gate and full-auto would allow it as local work.
  const carded = (step: RunStep, what: string, origin: string): Promise<boolean> => d.card({ tool: d.ownCalls?.() === true ? `mcp__briefy__${d.words.hands}` : d.words.hands, input: { goal: ask.goal, step: stepSaid(step) }, what: `${d.words.hands}: ${what}`, blastRadius: worldChangeReach(origin), reversible: false });
  /** The step at hand read and let through: it runs at the head of the next batch. */
  const cleared = (): null => { s.simulated.add(s.at); return null; };
  /** Files the person's words never named and this goal never downloaded, into a page — where a page's words would
   *  steer a planner to send one: one card where the dial asks; on full-auto, which asks nobody, the goal stops
   *  saying so — no other plan makes an unnamed file named. */
  const filesIn = async (step: RunStep, files: readonly string[], origin: string): Promise<Stop | null> => {
    const what = `${stepSaid(step)} at ${origin} — ${files.join(', ')}: a file your words never named`;
    if (d.profile() === 'full-auto') return stop(`not put in: ${what}, and full-auto asks nobody — name it in your own line`);
    return (await carded(step, what, origin)) ? cleared() : stop(`you refused ${what}`);
  };
  /** A press that takes away what the person never asked to lose: one card, whatever the dial; refused, the goal stops. */
  const unaskedRemoval = async (step: RunStep, line: string, origin: string): Promise<Stop | null> => {
    const why = `${outcomeOf(step) || 'it removes something'}; ${unaskedSaid(ask)}`;
    return (await carded(step, `${stepSaid(step)} on ${line} at ${origin} — ${why}`, origin)) ? cleared() : stop(`not pressed: ${stepSaid(step)} — ${why}`);
  };
  /** A settle that ran out: said, the page read as it is, and the plan goes on past the wait — a wait this driver
   *  added to a batch is nobody's step, and the plan's next step is not skipped for it. */
  const ranOut = async ({ error, planned }: { readonly error: string; readonly planned: boolean }): Promise<Stop | null> => {
    d.log(`${d.words.hands}: ${error.replace(/^step \d+ /u, '')} — the page is read as it is`);
    if (planned) s.at += 1;
    return relookOrStop();
  };
  /** After a batch: the screen read again, the failure to the ladder, two unmoved screens to the ladder as stuck. */
  const afterRun = async (before: Look, done: readonly RunStep[], ran: Ran): Promise<Stop | null> => {
    const looked = await relook();
    if (!looked.ok) return stop(looked.error);
    // The runner counts steps from the batch's start; the plan's own numbering is what a reader follows. A wait
    // this driver put after the plan's last act is nobody's step: the acts ran, and the validator judges the screen.
    if (ran.error !== '' && s.at >= s.steps.length) {
      d.log(`${d.words.hands}: after the last step, ${ran.error.replace(/^step \d+ /u, '')}`);
      return null;
    }
    if (ran.error !== '') return obstacle(ran.error.replace(/^step \d+/u, `step ${String(s.at + 1)}`), before, { kind: ran.needsObservation === true ? 'changed' : failedKind(ran.error), needsObservation: ran.needsObservation });
    s.stuck = done.some(isWrite) && s.look.kept.fingerprint === before.kept.fingerprint ? s.stuck + 1 : 0;
    // Stuck is a loop's word (D8), and a plan that just ran its last step has nothing left to loop on: the
    // validator judges that screen, words and all — the tree alone never saw a "Saved" appear (T45).
    return s.stuck >= GOAL.stuckBatches && s.at < s.steps.length ? obstacle('stuck: the screen did not change', before, { kind: 'stuck' }) : null;
  };
  /** The one wait the eye costs (T6, `rare`): a batch about to act on an element the page left nameless takes
   *  the look that was started when the screen was read. Every other batch waits for nothing, and a screen with
   *  no nameless element never asks. */
  const eyed = async (steps: readonly RunStep[]): Promise<void> => {
    if (hands.named === undefined) return;
    const nameless = (ref: string | undefined): boolean => s.look.kept.refs.some((r) => r.ref === ref && r.name === '');
    if (!steps.some((x) => nameless(refOf(x)))) return;
    const written = s.written === s.look;
    s.look = await hands.named(s.look);
    if (written) s.written = s.look;
  };
  const batch = async (): Promise<Stop | null> => {
    const steps = batchFrom(s, stops);
    // Keep a batch whole: splitting it could separate a press from its native-box answer or closing wait.
    if (steps.length > GOAL.steps - s.executed) return stop(`the step budget (${String(GOAL.steps)}) cannot fit the next ${String(steps.length)} steps; ${String(GOAL.steps - s.executed)} remain`);
    const head = s.steps[s.at];
    if (head !== undefined && isRunnerStep(head) && stops(s.at) && !s.simulated.has(s.at)) return lookAhead(head);
    await eyed(steps);
    const before = s.look;
    const key = repeatKey(hands.where(), before.kept.fingerprint, steps);
    if (s.seen.has(key)) return obstacle('the same steps on the same screen were run already', before, { kind: 'stuck' });
    s.seen.add(key);
    const ran = await hands.run(steps, s.written);
    if (!ran.ok) return stop(ran.error);
    const done = steps.slice(0, ran.value.done).filter((x) => x !== IDLE);
    s.ran.push(...done);
    s.flow.push(...done.map((x) => keptStep(x, s.written, before)));
    s.findings.push(...done.filter((x) => x.step === 'expect').map((x) => ({ check: stepSaid(x), ok: true })));
    s.executed += ran.value.done;
    s.at += done.length;
    if (RAN_OUT.test(ran.value.error) && s.at < s.steps.length) return ranOut({ error: ran.value.error, planned: steps[ran.value.done] !== IDLE });
    return afterRun(before, done, ran.value);
  };
  const step = (): Promise<Stop | null> => {
    const head = s.steps[s.at];
    if (head === undefined) return Promise.resolve(null);
    if (head.step === 'navigate') return navigateStep(head);
    if (head.step === 'ask') return askStep(head);
    return batch();
  };
  const budgetSpent = (): string | null => (s.executed >= GOAL.steps ? `the step budget (${String(GOAL.steps)}) is spent` : elapsed() >= GOAL.ms ? `the time budget (${String(GOAL.ms / MS_PER_S)} s) is spent` : null);
  /** The screen given until it is quiet and read again, before it is judged (2026-09-24, Google Flights: the results
   *  URL had come and its list had not — the validator read the deals behind it and said "not done"). */
  const settled = async (): Promise<void> => {
    // Only a page the plan did not start on: one that stayed was read after its own last wait.
    if (s.look.where === s.written.where) return;
    if ((await hands.run([SETTLE])).ok) await relook();
  };
  return { s, elapsed, stop, plan, known, step, budgetSpent, look: relook, settled };
};
