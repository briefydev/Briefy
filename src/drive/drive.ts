// `do(goal)` (T5, D2 "callers see goals, not clicks"): a goal taken to `ready` on whichever hands it is given
// (T22: a tab in the paired Chrome, an app on a phone), by D3's rungs in order (T8). A goal this site ran to
// done before is kept (`flows.ts`): rung B replays the requests its page made and answers a read-type goal
// from the site's own answers, with no tab; rung C runs the kept steps — the site module's, once a worker
// wrote it and its test passed today — with no planner turn; only a goal nobody ran here pays the planner's
// one turn, rung D. The loop, the ladder and the budgets are `driver.ts`'s; before `ready` the validator
// judges the evidence (D16) — a kept flow whose own checks all held needs none — and a failed check is a
// finding, never a failure (D9). The answer is one line and the findings, never the steps (D12); what a done
// goal leaves for the next time is `keep.ts`'s.
import { withAbort } from '../core/abort.js';
import { err, ok, type Result } from '../core/result.js';
import { plural } from '../core/words.js';
import type { DriveOnce } from './worker.js';
import type { CardSaid } from './cards.js';
import type { Profile } from '../harness/modes.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { clockSaid, goalClock, type Clock } from './clock.js';
import { progressed, type Allowance } from './allowance.js';
import { actedIn, type Acted } from './acted.js';
import { driver, type Driver, type Stop } from './driver.js';
import { repeatKey } from './heal.js';
import type { Flows, Kept } from './flows.js';
import { told, type Hands } from './hands.js';
import type { Ended } from './loop.js';
import { keepFlow, type Sites, type Workflows } from './keep.js';
import { lateStart, personWait } from './person-wait.js';
import { stepSaid, type PlanStep, type Words } from './plan.js';
import { siteOf } from './scope.js';
import type { Took } from './took.js';
import { validate, verificationHandoff } from './validate.js';
import { refusedByBox } from '../browser/dialogs.js';
import { routineByWords, routineFor, type Filled } from './routines.js';

export type Finding = { readonly check: string; readonly ok: boolean; readonly why?: string };
type Judged = Finding & { readonly humanVerification?: true };
/** What a goal answers (D12): one line, a table at most, the findings, what it cost, how long it thought — and
 *  the clock on that (T49): the model's share, the hands', and the wire calls. */
/** `said`: the screen's words where the goal ended, `SAID_LINES` at most — what a goal that reads ("read the top 3
 *  posts") answers from. A goal had acted and brought back nothing of the page (2026-09-24). */
/** `at`: the URL the goal ended on — "report the exact URL of this page" came back done with none (2026-09-24). */
export type Outcome = Clock & { readonly done: boolean; readonly line: string; readonly table?: readonly (readonly string[])[]; readonly findings: readonly Finding[]; readonly cost: { readonly usd: number; readonly turns: number }; readonly thoughtMs: number; readonly why: string; readonly said?: readonly string[]; readonly at?: string; /** The file of each picture the goal took of its page, absent when it took none. */ readonly pictures?: readonly string[]; /** The files the page saved, where its hands report them: said even where there is none, or its caller looks for one. */ readonly files?: string; /** What the planner had to say of its last plan, in its own words. */ readonly note?: string; /** How a goal held as one conversation ended, and what it may have done to the site. */ readonly ended?: Pick<Ended, 'by' | 'said' | 'took'> };

/** The screen's words a goal brings back, at most: a page, not a transcript — about a thousand tokens. */
const SAID_LINES = 40;
export const saidOf = (text: string): readonly string[] => {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  return lines.length <= SAID_LINES ? lines : [...lines.slice(0, SAID_LINES - 1), `… ${String(lines.length - (SAID_LINES - 1))} more lines`];
};

/** What rung B says of a kept flow: it held — every request answered as before, every check's words in the
 *  answers — or it fell, and why; `why` null when the flow is not one a replay can answer (it acts). */
export type Replayed = { readonly held: true; /** The site's answers' words, for a routine's validator (`routines.ts`). */ readonly words?: string } | { readonly held: false; readonly why: string | null };

export type DriveDeps = {
  /** The hands on where the goal starts: a tab on the URL, an app in front. */
  readonly open: (start: string) => Promise<Result<Hands, string>>;
  /** What the planner is told about the hands. */
  readonly words: Words;
  /** The flows kept from goals that ran to done. */
  readonly flows: Flows;
  /** Rung B (T8): a kept flow's requests made again, as the user, with no tab — null on hands that have none. */
  readonly replay: ((kept: Kept) => Promise<Replayed>) | null;
  /** Rung C's module (T8): written by a worker, run once its test passes — null on a daemon with no workers. */
  readonly sites: Sites | null;
  /** The workflows (T9): learned from a goal done on two sites, offered to the planner on a third — null on a
   *  process with no memory to keep one in. */
  readonly workflows: Workflows | null;
  /** The planner's turn and the look ahead: the supervisor's model, tool-less (`front.ts sealed`). */
  readonly once: DriveOnce;
  /** The validator: the cheapest rung that can answer. */
  readonly cheap: DriveOnce;
  /** A plan the planner answered, for the decisions kept when the person turned that on (`browser/learn.ts`). */
  readonly decided?: (d: { readonly goal: string; readonly where: string; readonly tree: string; readonly text: string; readonly steps: readonly PlanStep[] }) => void;
  readonly profile: () => Profile;
  /** What the store remembers of an origin, as lines for the planner. */
  readonly memory: (origin: string) => readonly string[];
  /** A lasting fact the planner learned about an origin (site memory, task row 10): kept for its next goals there,
   *  as `memory` reads them back. Absent on a process with no memory to keep one in. */
  readonly learn?: (origin: string, fact: string) => void;
  /** A card, and what came of it. `signal`: the goal stopped waiting, so the card comes down. */
  readonly card: (req: PermissionRequest, signal?: AbortSignal) => Promise<CardSaid>;
  /** The planner's `ask`: the user's answer, or '' when nobody answered. */
  readonly question: (what: string, signal?: AbortSignal) => Promise<string>;
  /** Whether a login is kept for the site (T43): the planner is told so, and an `ask` for one is answered by
   *  the daemon — "type it as a secret" — with no card. Absent on a process with no store. */
  readonly login?: (origin: string) => boolean;
  /** What the model calls have cost so far, in dollars: the delta is the goal's. */
  readonly spent: () => number;
  /** Told each batch of the plan's steps — an address gone to, or the steps run together — as it starts: a
   *  chat's row says them (`plan.ts captionOf`). The plan's steps, never the wire's: a kept secret is named, not
   *  filled. */
  readonly stepping?: (steps: readonly PlanStep[]) => void;
  /** What the goal's presses are kept in, for a caller that says them itself when it cuts the goal off. */
  readonly acted?: Acted;
  /** Told once as the goal ends, however it ends, what it may have done to the site. */
  readonly took?: (took: readonly Took[]) => void;
  readonly log: (line: string) => void;
  /** When the call that asked for the goal came in, in ms: the CLI behind it waits only so long (`GOAL.callMs`). */
  readonly calledAt?: number | undefined;
};

/** `said`: the line the person typed, when one was (2026-09-24) — the goal is a model's reading of it, and what
 *  they asked rules: the planner reads it, the validator judges by it, a removal must be in it (`removal.ts`). */
export type Ask = { readonly goal: string; readonly start: string; readonly kind: 'do' | 'check'; readonly mode: string; readonly said?: string; /** The goal only reads: no press that changes, removes or pays is made. */ readonly reads?: true; /** What earlier goals for the same line of the user already did. */ readonly earlier?: readonly Took[] };

export const outcomeOf = (o: { readonly done: boolean; readonly line: string; readonly findings: readonly Finding[]; readonly turns: number; readonly usd: number; readonly ms: number; readonly why: string; readonly table?: readonly (readonly string[])[]; readonly clock: Clock }): Outcome => ({ done: o.done, line: o.line, ...(o.table === undefined ? {} : { table: o.table }), findings: o.findings, cost: { usd: o.usd, turns: o.turns }, thoughtMs: o.ms, ...o.clock, why: o.why });

/** `10 steps · 1 turn · 6.2 s (model 4.1 · browser 2.1) · 38 calls`: what a done line counts. */
export const counted = (o: { readonly steps: number; readonly turns: number; readonly ms: number; readonly clock: Clock; readonly hands: string }): string => `${plural(o.steps, 'step')} · ${plural(o.turns, 'turn')} · ${clockSaid(o.ms, o.clock, o.hands)}`;

/** The first word of the line: what a goal is when it is done, and when it is not; a claim holds or does not. */
export const HEAD: Readonly<Record<Ask['kind'], { readonly done: string; readonly not: string }>> = { do: { done: 'done', not: 'not done' }, check: { done: 'holds', not: 'does not hold' } };

/** Step by step to the plan's end, or to the stop — the budget read before each. */
const runPlan = async (r: Driver): Promise<Stop | null> => {
  let stopped: Stop | null = null;
  while (stopped === null && r.s.at < r.s.steps.length) {
    const over = r.allowed.spent();
    stopped = over === null ? await r.step() : r.stop(over);
  }
  return stopped;
};

/** Ordinary continuations; more require an executed action and an observed page change. */
const ONWARD = 2;
/** Whether a plan ran out short: it acted — a planner that answered no steps said this page cannot give the goal
 *  (E102) — and the validator judged it not met; one that could not answer is no evidence either way. */
const ranShort = (r: Driver, j: Judged | null): boolean => j?.ok === false && (j.humanVerification === true || r.s.steps.length > 0) && !(j.why ?? '').startsWith('could not verify');
const planKey = (r: Driver): string => repeatKey(r.s.written.where, r.s.written.kept.fingerprint, r.s.steps);

/** A kept flow whose checks all held and include closing content proof needs no validator turn. */
/** A routine filled with new values (`routines.ts`) is proven steps on unproven values: judged every time. */
const ownChecksHeld = (r: Driver, o: { readonly filled: boolean }): boolean => !o.filled && r.s.known && r.s.findings.length > 0 && r.s.findings.every((f) => f.ok) && closingChecksHeld(r);

const unjudged = (r: Driver, o: { readonly filled: boolean; readonly refused: boolean }): boolean => !o.refused && ownChecksHeld(r, o);

/** **The plan's closing checks held** (browser speed, 2026-10-05; jev-ra checks a goal deterministically, never with a
 *  model): the plan ran to its end, and every check after its last act ran and held — on the screen
 *  the goal ends on — one of them on the page's content (a text, a selector, a count), not only a route. That is
 *  the proof the planner was told to end with, read by the runner itself, and the validator's 4–5 s are not paid
 *  for it. A plan with no closing check, or one that only checked where it landed, is still the validator's. */
const CONTENT: ReadonlySet<string> = new Set(['text', 'selector', 'count']);
const closingChecksHeld = (r: Driver): boolean => {
  if (r.s.at < r.s.steps.length || r.s.findings.some((f) => !f.ok)) return false;
  const last = r.s.steps.findLastIndex((x) => x.step !== 'expect' && x.step !== 'wait');
  const closing = r.s.steps.slice(last + 1).filter((x) => x.step === 'expect');
  // A check written blind that missed is dropped with a log line, never a finding (`driver.ts obstacle`): every
  // closing check must have run, not only the ones that are left.
  const ran = new Set(r.s.ran);
  return closing.every((x) => ran.has(x)) && closing.some((x) => 'fact' in x && CONTENT.has(x.fact) && x.value.trim() !== '');
};

/** A dialog the plan's last batch opened — a picker, a sign-in box, a "choose one": the plan ran out in front of it,
 *  so it plans on from there with no validator turn, whose "not met" was all it could say (2026-09-24: Google
 *  Flights' Search opened its date picker, and the goal paid 2.2 s to be told so). A dialog open now that was not
 *  on the screen the plan was written against — opened by any of its batches, not only the last. The validator
 *  still judges wherever the goal ends. */
const DIALOG = /^(?:alert)?dialog\b/u;
const OPENED = 'the plan opened ';
const OBSERVE = 'the plan requested a new observation after making progress';
const needsObservation = (why: string): boolean => why.startsWith(OPENED) || why === OBSERVE;
const openedBy = (r: Driver, ask: Ask): Finding | null => {
  const dialogs = (lines: readonly string[]): readonly string[] => lines.map((l) => l.trim()).filter((l) => DIALOG.test(l));
  const before = new Set(dialogs(r.s.written.kept.lines));
  const line = dialogs(r.s.look.kept.lines).find((l) => !before.has(l));
  return line === undefined || r.s.steps.length === 0 ? null : { check: ask.goal, ok: false, why: `${OPENED}${line}` };
};

/** An explicit observation boundary is useful only after this plan actually advanced the page. Older
 *  actions, idle-only plans and failed checks cannot turn the flag into a free continuation. */
const observedBy = (r: Driver, ask: Ask): Finding | null => {
  if (!r.s.observe || r.s.at < r.s.steps.length || r.s.findings.some((finding) => !finding.ok)) return null;
  const completed = r.s.steps.filter((step) => r.s.ran.includes(step));
  return progressed(r.s, completed) ? { check: ask.goal, ok: false, why: OBSERVE } : null;
};

/** What stopped the plan, and what remains of this goal's shared allowance. */
const onwardFrom = (why: string, steps: number, after: number): string => {
  const stopped = needsObservation(why) ? `your plan ran to its end, and ${why}: go on from it — or answer no steps if the goal is already met` : `your plan ran to its end but the goal is not met: ${why}`;
  return `${stopped}\nRemaining goal budget: ${String(steps)} steps including waits and checks. After this plan, ${String(Math.max(0, after))} more ordinary continuations for an unfinished plan remain. Further continuations require a completed action and an observed page change, and each such change starts the step and time limits again. Plan through completion in one program using controls shown by the page or a verified workflow. Stop for a new observation only when the next required choice is unknown; never invent a control or option label.`;
};

/** An observation boundary is no verdict: where no plan went on, the validator judges the screen after all. */
const lastWord = async ({ d, r, ask, hands }: Run, judged: Finding | null): Promise<Finding | null> => (judged !== null && needsObservation(judged.why ?? '') ? verdict(d, r, ask, hands) : judged);

/** A goal not met, and not planned on because a limit was spent: its ending says which. */
const limitSaid = (r: Driver, judged: Finding | null): Finding | null => {
  const over = judged?.ok === false ? r.allowed.spent() : null;
  return judged === null || over === null ? judged : { ...judged, why: [judged.why, over].filter(Boolean).join(' — ') };
};

const verdict = async (d: DriveDeps, r: Driver, ask: Ask, hands: Hands): Promise<Judged> => {
  await r.settled();
  r.s.turns += 1;
  const v = await validate(d.cheap, { goal: ask.goal, ...(ask.said === undefined ? {} : { said: ask.said }), kind: ask.kind, facts: hands.facts(), where: hands.where(), tree: r.s.look.kept.lines.join('\n'), text: r.s.look.text, steps: r.s.ran.map(stepSaid), ...(d.words.hands === 'browser' && ask.kind === 'do' ? { humanVerification: true } : {}) });
  if (v.verdict === 'human-verification') return { check: ask.goal, ok: false, why: v.reason, humanVerification: true };
  return v.verdict === 'pass' ? { check: ask.goal, ok: true } : { check: ask.goal, ok: false, why: v.verdict === 'fail' ? v.reason : `could not verify: ${v.reason}` };
};


type Run = { readonly d: DriveDeps; readonly r: Driver; readonly ask: Ask; readonly hands: Hands; /** The steps are a routine filled for this goal. */ readonly filled: boolean };

/** What a run leaves: the flow kept when done, a kept flow retired when it stopped (`keep.ts` says which). */
const settled = ({ d, r, ask, hands }: Run, o: { readonly done: boolean; readonly stopped: Stop | null }): void => {
  const key = { hands: d.words.hands, origin: siteOf(ask.start), goal: ask.goal };
  if (o.done) keepFlow({ flows: d.flows, sites: d.sites, workflows: d.workflows, hands: d.words.hands, log: d.log }, key, r.s, { kept: r.s.kept, start: ask.start, requests: hands.requests?.() ?? [], ended: hands.where() });
  else if (r.s.kept !== null && o.stopped !== null) {
    d.flows.drop(r.s.kept.id);
    d.log(`${d.words.hands}: the kept flow for “${ask.goal}” is retired — it stopped: ${o.stopped.why}`);
  }
};

/** How a goal's plans ended: at a stop, or judged. */
type PlansEnded = { readonly stopped: Stop | null; readonly judged: Finding | null };
/** The plan run and judged. Beyond the ordinary continuations, an action and a changed observation can
 *  admit another plan, within the goal's limits (`allowance.ts`) and its repeated-action rule. */
const onward = async ({ d, r, ask, hands, filled }: Run): Promise<PlansEnded> => {
  let ranAt = r.s.ran.length;
  const stopped = await runPlan(r);
  // A box answered no (`refusedByBox`): the page's words after it prove nothing, on a kept flow or a fresh plan (task row 116).
  const refused = (): boolean => hands.facts().some(refusedByBox);
  const judge = async (): Promise<Judged | null> => {
    const observed = !refused() && !closingChecksHeld(r) ? observedBy(r, ask) : null;
    if (observed !== null) return observed;
    const opened = openedBy(r, ask);
    if (opened !== null) return opened;
    // A routine filled with new words is judged every time (`ownChecksHeld`): its checks were written for the old ones.
    if (filled || refused() || !closingChecksHeld(r)) return verdict(d, r, ask, hands);
    d.log(`${d.words.hands}: the plan's own closing checks held on the screen it ended on — no validator turn`);
    return null;
  };
  let judged = stopped === null && !unjudged(r, { filled, refused: refused() }) ? await judge() : null;
  const human = verificationHandoff(r, d.question);
  const continueFrom = async (j: Judged | null, n: number): Promise<PlansEnded | null> => {
    const why = j?.why ?? '';
    if (j?.humanVerification === true) {
      d.log(`${d.words.hands}: the page requires human verification`);
      const next = await human();
      return next.ok ? null : { stopped: null, judged: { check: ask.goal, ok: false, why: [next.error, why].filter(Boolean).join(' ') } };
    }
    d.log(`${d.words.hands}: the plan ran out short — ${why}; planned on from here`);
    const next = await r.plan({ ran: r.s.ran, failed: onwardFrom(why, r.allowed.steps().left, ONWARD - n - 1), diff: r.s.look.diff });
    return next.ok ? null : { stopped: r.stop(next.error), judged: null };
  };
  const short = (j: Judged | null, n: number): boolean => ranShort(r, j) && r.allowed.spent() === null && (n < ONWARD || progressed(r.s, r.s.ran.slice(ranAt)));
  for (let n = 0; stopped === null && short(judged, n); n += 1) {
    const was = planKey(r);
    const ended = await continueFrom(judged, n);
    // The same acts on the same observed page are not new. Identical controls on a changed screen can
    // still advance a form; the driver keeps its existing per-batch repeated-action guard.
    if (ended !== null) return ended;
    if (planKey(r) === was) break;
    ranAt = r.s.ran.length;
    const again = await runPlan(r);
    // A stopped continuation is still stopped. A later validator must not erase its refusal or budget limit
    // and let an unfinished flow be reported as done and kept for another goal.
    if (again !== null) {
      d.log(`${d.words.hands}: planned on, and stopped — ${again.why}`);
      return { stopped: again, judged: null };
    }
    judged = await judge();
  }
  return { stopped, judged: limitSaid(r, await lastWord({ d, r, ask, hands, filled }, judged)) };
};

/** What the goal took of its page and what its planner said, each only where there is one. */
const handedOver = (hands: Hands, note: string): Pick<Outcome, 'pictures' | 'note'> => {
  const pictures = hands.pictures?.() ?? [];
  return { ...(pictures.length === 0 ? {} : { pictures }), ...(note === '' ? {} : { note }) };
};

/** **A goal ended by the never-repeat rule is judged on its screen**: that its acts had run already does not say they
 *  failed. Met, it is done; not met, the line says what is missing before it says what stopped. */
const judgedOnScreen = async ({ d, r, ask, hands }: Run, ended: PlansEnded): Promise<PlansEnded> => {
  if (ended.stopped?.looped !== true) return ended;
  const judged = await verdict(d, r, ask, hands);
  return judged.ok ? { stopped: null, judged } : { stopped: { why: [judged.why, ended.stopped.why].filter(Boolean).join(' — ') }, judged: null };
};

/** The plan run to its end or its stop, then the validator's word — none for a kept flow whose every check
 *  held — and what the run leaves; the line says which (D12). */
const carried = async (run: Run, usd: () => number, clock: () => Clock): Promise<Outcome> => {
  const { r, ask, hands } = run;
  const ended = await onward(run), { stopped, judged } = await judgedOnScreen(run, ended);
  const { findings, aside } = r.checks.counted(judged), failed = findings.find((f) => !f.ok);
  const done = stopped === null && failed === undefined;
  // A flow that ran into its own repeat is no flow to keep, though its goal was met.
  settled(run, { done: done && ended.stopped === null, stopped: ended.stopped });
  const why = stopped?.why ?? failed?.why ?? '';
  // A miss that no longer counts is still said: the reader is told what did not hold on the way.
  const note = [r.s.note, aside.length === 0 ? '' : `missed on the way, in a plan since replaced: ${aside.map((f) => f.check).join(', ')}`].filter(Boolean).map((x) => ` · ${x}`).join('');
  const line = done ? `${HEAD[ask.kind].done}: ${ask.goal} · ${counted({ steps: r.s.executed, turns: r.s.turns, ms: r.elapsed(), clock: clock(), hands: run.d.words.hands })}${note}` : `${HEAD[ask.kind].not}: ${why}${note}`;
  return { ...outcomeOf({ done, line, findings, turns: r.s.turns, usd: usd(), ms: r.elapsed(), why, clock: clock() }), said: saidOf(r.s.look.text), at: hands.where(), ...handedOver(hands, r.s.noted) };
};

/** A replay is one call on the wire (`browser/record-net.ts replayOn`), and every millisecond of it is the browser's. */
const REPLAY_CALLS = 1;

/** Rung B: the kept flow answered from the site's own answers — done, or null to open the page. Not on `plan`,
 *  which runs nothing and returns the plan (D7). */
const replayed = async (d: DriveDeps, ask: Ask, kept: Kept, began: number): Promise<Outcome | null> => {
  if (d.replay === null || d.profile() === 'plan') return null;
  const r = await d.replay(kept);
  // An answer hands back what the site said; answers with no words are none, and the page is read instead.
  const said = r.held ? saidOf(r.words ?? '') : [];
  if (r.held && said.length > 0) {
    d.flows.ran(kept.id);
    d.log(`${d.words.hands}: a known flow, replayed — ${String(kept.requests.length)} requests answered as before, no tab`);
    const ms = Date.now() - began;
    const clock: Clock = { modelMs: 0, handsMs: ms, calls: REPLAY_CALLS };
    return { ...outcomeOf({ done: true, line: `${HEAD[ask.kind].done}: ${ask.goal} · ${counted({ steps: 0, turns: 0, ms, clock, hands: d.words.hands })} · replayed`, findings: kept.steps.filter((x) => x.step === 'expect').map((x) => ({ check: stepSaid(x), ok: true })), turns: 0, usd: 0, ms, why: '', clock }), said };
  }
  const why = r.held ? 'the site\'s answers had no words' : r.why;
  if (why !== null) d.log(`${d.words.hands}: the replay fell — ${why}; the page instead`);
  return null;
};

/** A routine that only read, answered from the site's own API with the new words (`routines.ts` reads): its requests
 *  made again as the user, its checks found in the answers, the validator reading the answers — no tab. Null to open
 *  the page: no replay here, a request that fell, a check missing, or a validator not satisfied. */
/** The words a routine's answers came with — or null, and why said: they fell, or held with no words, which answer
 *  nothing, so the page is read instead, as it is for a replayed flow. */
const answeredWords = (d: DriveDeps, r: Replayed): string | null => {
  const words = r.held ? r.words ?? '' : '';
  if (saidOf(words).length > 0) return words;
  const why = r.held ? 'the answers had no words' : r.why;
  if (why !== null) d.log(`${d.words.hands}: the site's own answers fell for a routine — ${why}; the page instead`);
  return null;
};

const readByApi = async (d: DriveDeps, ask: Ask, f: Filled, began: number): Promise<Outcome | null> => {
  if (d.replay === null || f.reads === null || d.profile() === 'plan') return null;
  const checks = f.steps.filter((s) => s.step === 'expect');
  const words = answeredWords(d, await d.replay({ id: 0, steps: checks, prints: [], requests: f.reads, module: null, okRuns: 0, ended: '' }));
  if (words === null) return null;
  const asked = Date.now();
  const v = await validate(d.cheap, { goal: ask.goal, ...(ask.said === undefined ? {} : { said: ask.said }), kind: ask.kind, facts: [], where: ask.start, tree: '', text: words, steps: [] });
  const modelMs = Date.now() - asked;
  if (v.verdict !== 'pass') {
    d.log(`${d.words.hands}: the site's own answers did not show the goal — ${v.reason}; the page instead`);
    return null;
  }
  d.log(`${d.words.hands}: a routine of “${f.from}”, read from the site's own answers — ${String(f.reads.length)} requests, no tab`);
  const ms = Date.now() - began;
  const clock: Clock = { modelMs, handsMs: ms - modelMs, calls: REPLAY_CALLS };
  const line = `${HEAD[ask.kind].done}: ${ask.goal} · ${counted({ steps: 0, turns: 1, ms, clock, hands: d.words.hands })} · a routine of “${f.from}”, from the site's own answers`;
  return { ...outcomeOf({ done: true, line, findings: [...checks.map((x) => ({ check: stepSaid(x), ok: true })), { check: ask.goal, ok: true }], turns: 1, usd: 0, ms, why: '', clock }), said: saidOf(words) };
};

/** What answers with no tab: the kept flow replayed, else a routine matched by its words and read from the site's API. */
const withNoTab = async (d: DriveDeps, ask: Ask, kept: Kept | null, began: number): Promise<Outcome | null> => {
  if (kept !== null) return replayed(d, ask, kept, began);
  const worded = routineByWords(ask.goal, d.flows.onSite(d.words.hands, siteOf(ask.start)));
  return worded === null ? null : readByApi(d, ask, worded, began);
};

/** Rung C or D: the kept steps — the module's when it has them and its test passed — or the planner's turn. */
const planned = async (d: DriveDeps, r: Driver, ask: Ask, kept: Kept | null): Promise<Result<null, string>> => {
  if (kept === null) return r.plan();
  const from = d.sites === null ? { steps: null, note: '' } : await d.sites.steps(kept, { origin: siteOf(ask.start), goal: ask.goal, tree: r.s.look.kept.lines.join('\n') });
  if (from.note !== '') d.log(`${d.words.hands}: ${from.note}`);
  r.s.note = from.note;
  return r.known(from.steps ?? kept.steps, { pays: kept.pays === true });
};

/** A routine of the site, filled for this goal: its steps run as a known flow's, and the line says whose they were. */
const ran = async (d: DriveDeps, r: Driver, f: Filled): Promise<Result<null, string>> => {
  const known = await r.known(f.steps, { pays: f.pays === true });
  if (!known.ok) return known;
  r.s.note = `a routine of “${f.from}” — ${f.values.join(' · ')}`;
  d.log(`${d.words.hands}: ${r.s.note} (${f.how === 'words' ? 'matched by its words' : 'chosen by a small call'}${f.direct ? ', straight to its address' : ''}${f.proven ? ', proven — its own checks are proof' : ''})`);
  return ok(null);
};

/** Whether a site's routine may stand in for a goal nothing was kept for: never on `plan`, which runs nothing. */
const routinesMay = (d: DriveDeps, kept: Kept | null): boolean => kept === null && d.profile() !== 'plan';

/** Every model door shares the goal's deadline as it stands when the door is opened, including schema retries and the closing verdict. The door
 *  still receives its own allowance so cooperative callers can withdraw that decision; this wait also ends
 *  when a caller ignores it. A late answer cannot become another action or a successful verdict. */
const modelBefore = (once: DriveOnce, time: Allowance['time']): DriveOnce => async (prompt, tokens, requested, kind) => {
  const began = Date.now();
  const { by, said } = time(), remaining = by - began;
  if (remaining <= 0) return err(`no time left for a model answer: ${said} is spent`);
  const ms = Math.min(requested ?? remaining, remaining);
  const late = err(`the browser decision did not answer within ${String(ms)} ms${ms === requested ? '' : ` — ${said} is spent`}`);
  const cut = new AbortController();
  const timer = setTimeout(() => { cut.abort(); }, ms);
  try {
    const answer = await withAbort(once(prompt, tokens, ms, kind), cut.signal);
    return Date.now() >= began + ms ? late : answer;
  } catch (cause) {
    if (cut.signal.aborted) return late;
    throw cause;
  } finally {
    clearTimeout(timer);
  }
};

/** A goal, driven to `ready`: done or not, with the findings and the one line. */
export const driveGoal = async (d: DriveDeps, ask: Ask): Promise<Result<Outcome, string>> => {
  const began = Date.now();
  const spentBefore = d.spent();
  const usd = (): number => d.spent() - spentBefore;
  const kept = d.flows.get({ hands: d.words.hands, origin: siteOf(ask.start), goal: ask.goal });
  const early = await withNoTab(d, ask, kept, began);
  if (early !== null) return ok(early);
  const late = lateStart(d); if (late !== null) return err(late);
  const opened = await d.open(ask.start);
  if (!opened.ok) return opened;
  const raw = opened.value, acted = actedIn(d.acted), over = (): void => { d.took?.(acted.took()); raw.close(); };
  try {
    // The first look is not on the clock (T49): the driver's seconds start after it, at the first planner call.
    const first = await raw.look();
    if (!first.ok) return first;
    const clock = goalClock(), person = personWait(d);
    // The driver keeps the time, which progress moves, and its model doors are made before it is.
    const clocked: { time: Allowance['time'] } = { time: () => ({ by: 0, said: '' }) }, time: Allowance['time'] = () => clocked.time();
    const timed: DriveDeps = { ...d, card: person.card, question: person.question, once: clock.model(modelBefore(d.once, time)), cheap: clock.model(modelBefore(d.cheap, time)) };
    const hands = acted.on(told(clock.hands(raw), d.stepping));
    const r = driver(timed, ask, hands, { first: first.value, kept, person, pressed: acted.said });
    clocked.time = r.allowed.time;
    const filled = routinesMay(d, kept) ? await routineFor(ask.goal, d.flows.onSite(d.words.hands, siteOf(ask.start)), timed.cheap) : null;
    const ready = filled === null ? await planned(timed, r, ask, kept) : await ran(timed, r, filled);
    if (!ready.ok) return ok({ ...outcomeOf({ done: false, line: `not done: ${ready.error}`, findings: [], turns: r.s.turns, usd: usd(), ms: r.elapsed(), why: ready.error, clock: clock.read() }), said: saidOf(r.s.look.text), at: hands.where() });
    if (d.profile() === 'plan') return ok(outcomeOf({ done: false, line: `plan: ${String(r.s.steps.length)} steps for “${ask.goal}” — nothing run, the dial is on plan`, table: r.s.steps.map((x, i) => [String(i + 1), stepSaid(x)]), findings: [], turns: r.s.turns, usd: usd(), ms: r.elapsed(), why: '', clock: clock.read() }));
    return ok(acted.ending(await carried({ d: timed, r, ask, hands, filled: filled !== null && !filled.proven }, usd, clock.read)));
  } finally {
    over();
  }
};
