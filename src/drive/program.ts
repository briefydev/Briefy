// The steps of one move, sent to the page: together as far as they go, a held one alone once it is cleared. It ends
// where a step did not do what the ones after it count on, and what was not sent is said.
import { isLoopbackUrl } from '../core/hosts.js';
import type { Result } from '../core/result.js';
import type { Allowance } from './allowance.js';
import { answered } from './ask.js';
import type { DriveDeps } from './drive.js';
import type { ActingHands, ActStep, FullLook, Receipt } from './hands.js';
import { leavesAll, mayChangeNothing } from './gate.js';
import { byWords } from './heal.js';
import type { Holds } from './holds.js';
import type { MoveStep } from './move.js';
import { stepSaid, type PlanStep } from './plan.js';
import type { Proof } from './proof.js';
import { mayChange } from './simulate.js';
import { receiptSaid, type Notes } from './tells.js';

/** `refused`: the user said no. `lost`: the hands or the conversation went. `unconfirmed`: the acts ran, and the page
 *  did not prove the result. */
type EndedBy = 'done' | 'limit' | 'stuck' | 'refused' | 'needs user' | 'stopped' | 'lost' | 'unconfirmed' | 'planned';
/** `said`: what the user is told of a goal that is done, else what is missing. `proof`: a picture where the page is
 *  drawn and holds no text to check. */
export type End = { readonly by: EndedBy; readonly said: string; readonly proof?: 'page' | 'picture' | undefined };

/** An act as it went out, by the words the page had for it, and whether it may have left something changed. */
type Made = { readonly r: Receipt; readonly named: PlanStep; readonly changes: boolean; readonly before: FullLook };
/** What the goal has done so far. */
export type Tally = { look: FullLook; readonly ran: PlanStep[]; executed: number; readonly made: Made[]; /** Sent and not answered yet. */ flying: readonly PlanStep[]; /** What was sent last may have changed something. */ changing: boolean; /** A picture was taken since the last act. */ pictured: boolean; /** The user answered something: what they said is kept nowhere. */ asked: boolean; /** Acts that are not made the next time they come, once each, and what the model is told instead. */ readonly settled: Map<string, string> };

/** The same act this often with no effect, and the goal is going nowhere. */
const SAME_ACT = 3;
const LOOKS: ReadonlySet<PlanStep['step']> = new Set(['wait', 'expect', 'find', 'picture', 'ask']);
const NO_EFFECT: ReadonlySet<Receipt['outcome']> = new Set(['failed', 'held', 'nothing changed', 'not as expected']);
export const noEffect = (r: Receipt): boolean => NO_EFFECT.has(r.outcome);

/** Whether an act did something: a wait and a look never do. */
export const hadEffect = (r: Receipt): boolean => !LOOKS.has(r.step.step) && !noEffect(r);
/** A press cleared to pay changes something, whatever it was declared to do; this machine's own app is cleared as a whole. */
const changesOn = (look: FullLook) => (s: ActStep): boolean => mayChange(s) || (s.mayPay === true && !isLoopbackUrl(look.where));

/** An act by all that it does, such as the whole of its code: `stepSaid` shortens it. What the model says about it is left out. */
const actOf = (s: object): string => JSON.stringify({ ...s, does: undefined, outcome: undefined, expect: undefined, gone: undefined });

/** The act by its words where the page had some: a control drawn anew has another ref. */
const sameAct = (s: PlanStep): string => actOf({ ...s, ...('name' in s && s.name !== undefined ? { ref: undefined } : {}), mayPay: undefined });
/** What the goal changed so far is not made again by itself where only its answer was at fault. Whether there was any. */
export const settle = ({ made, settled }: Pick<Tally, 'made' | 'settled'>): boolean => {
  const did = made.filter(({ r, changes }) => changes && hadEffect(r));
  for (const { r, named } of did) {
    const meant = 'outcome' in r.step && typeof r.step.outcome === 'string' ? ` (${r.step.outcome})` : '';
    settled.set(sameAct(named), `${stepSaid(r.step)} was not made again: it ran before the answer was checked and ${r.outcome === 'unknown' ? 'may have happened' : 'took effect'}${meant}. If only the answer was wrong, correct the answer. Send it once more only where the goal needs it twice`);
  }
  return did.length > 0;
};

const opened = (r: Receipt, kinds: readonly string[]): boolean => r.events.some((e) => kinds.includes(e.kind));
/** Whether the steps after these acts were written for a page that is not there. */
const halts = (acts: readonly Receipt[]): boolean => {
  const last = acts.at(-1);
  if (last === undefined || last.outcome === 'unknown' || acts.some((r) => opened(r, ['page', 'tab'])) || opened(last, ['dialog'])) return true;
  return noEffect(last) && (last.outcome !== 'nothing changed' || !mayChangeNothing(last.step));
};

export type ProgramOf = {
  readonly d: Pick<DriveDeps, 'login' | 'profile' | 'question' | 'log' | 'words'>;
  readonly hands: ActingHands;
  readonly s: Tally;
  readonly holds: Holds;
  readonly proof: Pick<Proof, 'changing' | 'acted'>;
  readonly notes: Notes;
  readonly allowed: Pick<Allowance, 'steps' | 'spent'>;
  /** The screen as an answer brought it. */
  readonly saw: (look: FullLook) => void;
  readonly relook: () => Promise<Result<FullLook, string>>;
};
/** `made`: how many of the move's steps this was. `acts`: none where the model has to be told before
 *  anything else. */
type Sent = { readonly end: End } | { readonly end: null; readonly acts: readonly Receipt[]; readonly made: number };
/** `whole`: every step went out. */
type Ran = { readonly end: End } | { readonly end: null; readonly whole: boolean };

const lost = (said: string): { readonly end: End } => ({ end: { by: 'lost', said } });
const told = (made: number): Sent => ({ end: null, acts: [], made });

export const programOf = ({ d, hands, s, holds, proof, notes, allowed, saw, relook }: ProgramOf): ((steps: readonly MoveStep[]) => Promise<Ran>) => {
  const idle = new Map<string, { readonly times: number; readonly said: string | undefined }>();
  /** How often the same act did nothing here and answered nothing new; the goal's end at the third. */
  const fruitless = (r: Receipt, same: string): End | null => {
    if (LOOKS.has(r.step.step) || r.outcome === 'held' || (r.outcome === 'nothing changed' && leavesAll(r.step))) return null;
    if (!noEffect(r)) { idle.delete(same); return null; }
    const was = idle.get(same), times = was !== undefined && was.said === r.said ? was.times + 1 : 1;
    idle.set(same, { times, said: r.said });
    return times < SAME_ACT ? null : { by: 'stuck', said: `the same act had no effect ${String(SAME_ACT)} times: ${stepSaid(r.step)}` };
  };
  const counted = (r: Receipt, before: FullLook): End | null => {
    const named = byWords(r.step, before) ?? r.step;
    s.made.push({ r, named, changes: changesOn(before)(r.step), before });
    s.executed += 1;
    if (r.outcome !== 'failed' && r.outcome !== 'held') s.ran.push(r.step);
    s.pictured = r.step.step === 'picture' || (s.pictured && LOOKS.has(r.step.step));
    notes.say(receiptSaid(r));
    if (r.slow !== undefined) d.log(`${d.words.hands}: ${r.step.step}${'ref' in r.step && r.step.ref !== undefined ? ` ${r.step.ref}` : ''}: ${r.outcome} after ${r.slow}`);
    if (r.step.step === 'navigate') d.log(`${d.words.hands}: ${stepSaid(r.step)}: ${r.outcome}, now at ${s.look.where}`);
    return fruitless(r, `${before.where} ${actOf(named)}`);
  };
  /** An act whose effect nobody knows is looked for before the model hears of it. */
  const lookedFor = async (): Promise<Sent | null> => {
    const now = await relook();
    if (!now.ok) return lost(now.error);
    notes.page({ full: false, lines: now.value.diff });
    return null;
  };
  /** On the user's own app on this machine nothing is held. */
  const own = (step: ActStep): ActStep => (isLoopbackUrl(s.look.where) ? { ...step, mayPay: true } : step);

  const send = async (steps: readonly ActStep[]): Promise<Sent> => {
    // A yes can come after the goal's own time.
    const over = allowed.spent();
    if (over !== null) return { end: { by: 'limit', said: over } };
    if (steps.some((x) => mayChange(x) || x.mayPay === true)) proof.changing();
    const before = s.look, from = s.made.length, out = steps.map(own);
    s.flying = out.filter(changesOn(before)).map((x) => byWords(x, before) ?? x);
    s.changing = s.flying.length > 0;
    const got = await hands.act(out, before);
    s.flying = [];
    if (!got.ok) return lost(got.error);
    const { receipts, look, page, pictures, lost: gone } = got.value;
    saw(look);
    notes.page(page);
    notes.pictures(pictures);
    const ends = receipts.map((r) => counted(r, before)).find((e) => e !== null);
    proof.acted(s.made.slice(from), before, look);
    if (gone !== undefined) return lost(gone);
    if (ends !== undefined) return { end: ends };
    return (receipts.at(-1)?.outcome === 'unknown' ? await lookedFor() : null) ?? { end: null, acts: receipts, made: receipts.length };
  };

  const asked = async (step: Extract<PlanStep, { step: 'ask' }>): Promise<Sent> => {
    const answer = await answered(d, step, hands.where());
    if (answer === null) return { end: { by: 'needs user', said: step.what } };
    s.asked ||= answer.byUser;
    notes.say(`you asked: ${step.what}; ${answer.told}`);
    const now = await relook();
    if (!now.ok) return lost(now.error);
    notes.page({ full: true, lines: now.value.kept.lines });
    return told(1);
  };
  const ranBefore = (step: MoveStep | undefined): { readonly act: string; readonly said: string } | null => {
    if (step === undefined || step.step === 'ask' || !changesOn(s.look)(own(step))) return null;
    const act = sameAct(byWords(step, s.look) ?? step), said = s.settled.get(act);
    return said === undefined ? null : { act, said };
  };
  /** A step held for the user, sent once cleared. `pays`: the page was found to take a payment as it was made. */
  const alone = async (steps: readonly MoveStep[], at: number, found: { readonly pays: boolean }): Promise<Sent> => {
    const step = steps[at], was = s.look, c = await holds.clear({ steps, at, look: s.look }, found);
    if (c.as === 'ended') return { end: { by: c.by, said: c.why } };
    if (c.as === 'told') {
      notes.say(c.why);
      if (s.look !== was) notes.page({ full: true, lines: s.look.kept.lines });
    }
    if (c.as === 'told' || step === undefined || step.step === 'ask') return told(0);
    // The answer to a box goes out with the press that opens it.
    const next = steps[at + 1];
    return send([c.mayPay ? { ...step, mayPay: true } : step, ...(next?.step === 'dialog' ? [next] : [])]);
  };

  /** The steps from here that go out together: up to an ask, and up to one read before it goes out. */
  const together = (steps: readonly MoveStep[], from: number): readonly ActStep[] => {
    const out: ActStep[] = [];
    for (const [at, step] of steps.entries()) {
      if (at < from) continue;
      if (step.step === 'ask' || ranBefore(step) !== null || holds.stops({ steps, at, look: s.look })) break;
      out.push(step);
    }
    return out;
  };
  const stretch = async (steps: readonly MoveStep[], at: number): Promise<Sent> => {
    const head = steps[at], batch = together(steps, at);
    if (head?.step === 'ask') return asked(head);
    const ran = ranBefore(head);
    if (ran !== null) {
      s.settled.delete(ran.act);
      notes.say(ran.said);
      return told(0);
    }
    const sent = await (batch.length === 0 ? alone(steps, at, { pays: false }) : send(batch));
    if (sent.end !== null || sent.acts.at(-1)?.outcome !== 'held') return sent;
    // Nothing of the held one was sent: it is asked about as the payment it is.
    const before = sent.made - 1, again = await alone(steps, at + before, { pays: true });
    return again.end === null ? { ...again, made: before + again.made } : again;
  };

  return async (steps) => {
    const { left, said } = allowed.steps();
    if (steps.length > left) {
      notes.say(`none of your steps were made: ${String(steps.length)} do not fit, ${String(left)} remain of ${said}`);
      return { end: null, whole: false };
    }
    let at = 0;
    while (at < steps.length) {
      const sent = await stretch(steps, at);
      if (sent.end !== null) return sent;
      at += sent.made;
      if (at >= steps.length) return { end: null, whole: sent.acts.length > 0 };
      if (!halts(sent.acts)) continue;
      notes.say(`stopped here: ${String(steps.length - at)} of your steps were not made`);
      return { end: null, whole: false };
    }
    return { end: null, whole: true };
  };
};
