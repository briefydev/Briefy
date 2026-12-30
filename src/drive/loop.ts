// One goal as one conversation: the model sends steps, each act answers with what it did, and the model goes on from
// what changed. There is no plan to fall back to and no second try of the whole: what ran is told and never sent again
// by the loop, and the goal ends when the page shows it, when it needs the user, or at the whole goal's limits.
import { err, ok, type Result } from '../core/result.js';
import { GOAL } from '../core/budgets.js';
import type { Image } from '../providers/types.js';
import { wholeLimits, type Allowance } from './allowance.js';
import { answerAsked, answerCheck } from './answer-check.js';
import type { Ask, DriveDeps } from './drive.js';
import type { ActingHands, FullLook } from './hands.js';
import { holdsOf } from './holds.js';
import type { Kept } from './flows.js';
import type { Done, Move } from './move.js';
import { keepable, replay } from './replay.js';
import type { GoalSaid, GoalTalk } from './talk.js';
import type { PersonWait } from './person-wait.js';
import { stepSaid, type PlanStep } from './plan.js';
import { hadEffect, noEffect, programOf, settle, type End, type Tally } from './program.js';
import { proofOf } from './proof.js';
import { siteOf } from './scope.js';
import { goalSaid, notesOf } from './tells.js';
import { tookOf, triedOf, type Took } from './took.js';

/** What the goal leaves for the next time it is asked for. `flow`: null where it was not reached, or an act went wrong on
 *  the way. `differed`: the acts kept for it did not lead there any more. */
type Left = { readonly flow: ReturnType<typeof keepable>; readonly askedFor: boolean; readonly pays: boolean; readonly differed: boolean };
/** `holds`: of a claim to check, what the page showed. `text`: the page's words where the goal ended. */
export type Ended = End & { readonly holds?: boolean | undefined; readonly text: string; readonly turns: number; readonly took: readonly Took[]; readonly at: string; readonly steps: readonly PlanStep[]; /** A file was saved that the model had not been told of. */ readonly untold: boolean; readonly left: Left };

export type LoopDeps = Pick<DriveDeps, 'words' | 'profile' | 'memory' | 'workflows' | 'learn' | 'login' | 'log' | 'card' | 'question' | 'took'> & {
  readonly talk: GoalTalk<Move>;
  /** Asked before each message: null to go on, else how the goal ends. */
  readonly may?: () => Promise<End | null>;
  /** A kept picture as the model is shown it. */
  readonly image: (path: string) => Promise<Image | null>;
  /** The answer of a reached goal is held against what the conversation was shown before it is given. */
  readonly checksAnswer?: true | undefined;
};
export type LoopOn = { readonly first: FullLook; readonly person: Pick<PersonWait, 'ms' | 'ends' | 'long'>; /** The acts that reached this goal before: made again first. */ readonly kept?: Kept | null };

/** The model hears what is left only when little is: what one stretch without progress may take. */
const leftSaid = (allowed: Allowance): string | null => {
  const steps = allowed.steps().left, ms = allowed.time().by - Date.now();
  return steps > GOAL.steps && ms > GOAL.ms ? null : `little is left for this goal: ${String(Math.max(0, steps))} steps and ${String(Math.max(0, Math.round(ms / MS_PER_S)))} seconds`;
};

const MS_PER_S = 1000;
const NO_VERDICT = 'the goal is a claim to check, and "holds" does not say whether it holds';
const UNREAD_VERDICT = 'the answer was to be checked once more against the page, and no verdict came';
const NO_MOVE = 'the model sent no steps and did not say the goal is reached';

export const runLoop = async (d: LoopDeps, ask: Ask, hands: ActingHands, o: LoopOn): Promise<Ended> => {
  const s: Tally = { look: o.first, ran: [], executed: 0, made: [], flying: [], changing: false, pictured: false, asked: false, settled: new Map() };
  const been = new Set([ask.start, hands.where()]), allowed = wholeLimits(s, o.person), proof = proofOf(o.first), notes = notesOf(d.words.rest), check = answerCheck();
  const saw = (look: FullLook): void => {
    const where = hands.where();
    if (s.changing && !been.has(where)) held.led(where);
    s.look = look; been.add(where); proof.saw(look);
  };
  const relook = async (): Promise<Result<FullLook, string>> => {
    const now = await hands.look();
    if (now.ok) saw(now.value);
    return now;
  };
  const held = holdsOf(d, { ask, where: hands.where, person: o.person, been, downloaded: () => hands.downloaded?.() ?? [], relook });
  const run = programOf({ d, hands, s, holds: held, proof, notes, allowed, saw, relook });

  /** The claims the page did not prove, by the texts they rest on, since an act last had an effect. */
  const doubted = new Set<string>();
  let judgedAt = 0, holds: boolean | undefined, turns = 0, pays = false, differed = false;
  const proved: Done[] = [];
  const judge = (done: Done): ReturnType<typeof proof.judge> => {
    const last = s.made.findLast(({ changes }) => changes)?.r;
    const judged = proof.judge(done, { pictured: s.pictured, open: last !== undefined && (noEffect(last) || last.outcome === 'unknown') });
    if (judged.ok) proved.push(done);
    return judged;
  };
  /** The goal's end where the page proves it. A claim not proven is told once; made again with nothing done since, the goal
   *  ends saying so. */
  const proven = (done: Done): End | null => {
    const judged = ask.kind === 'check' && done.holds === undefined ? { ok: false as const, why: NO_VERDICT } : judge(done);
    if (judged.ok) {
      holds = ask.kind === 'check' ? done.holds : undefined;
      return { by: 'done', said: done.answer, proof: judged.by };
    }
    const claim = JSON.stringify([done.shows, done.gone, done.picture, done.holds]);
    if (s.made.slice(judgedAt).some(({ r }) => hadEffect(r))) doubted.clear();
    judgedAt = s.made.length;
    if (doubted.has(claim)) return { by: 'unconfirmed', said: judged.why };
    doubted.add(claim);
    notes.say(`not taken as done: ${judged.why}. Read the page, finish what is missing, or name another text that proves it`);
    return null;
  };

  let objected = false;
  /** The end the page proved, once the answer is checked as well. One the page contradicts is told once; contradicted again,
   *  the goal ends unconfirmed, as it does where no verdict came. */
  const checked = async (done: Done, end: End): Promise<End | null> => {
    // An answer sent beside the last steps is judged with what they did in view.
    const now = await gathered();
    const got = await d.talk.say({ ...now, text: [now.text, answerAsked(ask, done)].filter((x) => x !== '').join('\n\n') }, GOAL.plannerMs);
    if (!got.ok && d.talk.signal().aborted) return { by: 'stopped', said: got.error.why };
    if (got.ok) turns += 1;
    const found = got.ok ? check.read(got.value.move.stuck ?? '', s.made.map(({ r }) => r)) : null;
    if (found === null) return { by: 'unconfirmed', said: UNREAD_VERDICT };
    if (found.wrong === '') return { ...end, said: [end.said, ...found.notes].join('\n') };
    if (objected) return { by: 'unconfirmed', said: found.wrong };
    objected = true;
    notes.say(`not taken as done: ${found.wrong}. ${settle(s) ? 'What you did stays done, so do not make it again. Correct the answer, or do only what was never done' : 'Look again, and answer with what the page shows'}`);
    return null;
  };
  const closing = async (done: Done): Promise<End | null> => {
    const end = proven(done);
    return end?.by === 'done' && d.checksAnswer === true ? checked(done, end) : end;
  };

  const acted = async (move: Move): Promise<End | null> => {
    if (move.steps.length > 0) {
      const ran = await run(move.steps);
      if (ran.end !== null) return ran.end;
      if (!ran.whole) return null;
    }
    if (move.done !== undefined) return closing(move.done);
    return move.steps.length > 0 ? null : { by: 'stuck', said: move.stuck ?? NO_MOVE };
  };
  const learned = (fact: string): void => { if (fact !== '') d.learn?.(siteOf(hands.where()), fact); };
  const paying = async (): Promise<End | null> => {
    pays = true;
    const money = await held.money(hands.where());
    return money?.as === 'ended' ? { by: money.by, said: money.why } : null;
  };
  const taken = async (move: Move): Promise<End | null> => {
    learned(move.learned?.trim() ?? '');
    if (d.profile() === 'plan') return { by: 'planned', said: move.steps.map(stepSaid).join(' · ') };
    return (move.pays === true ? await paying() : null) ?? acted(move);
  };
  /** The acts kept for this goal made again: its end where they reached it, else null, and the model goes on. A goal that
   *  only read is answered by the model from what the page shows now. */
  const again = async (kept: Kept): Promise<End | null> => {
    const refused = kept.pays === true ? await paying() : null;
    if (refused !== null) return refused;
    notes.say('These acts reached this goal before, and were made again just now:');
    const { end, shows } = await replay<End>(kept, { look: () => s.look, relook, made: s.made, run });
    differed = shows === null;
    if (end !== null) return end;
    const judged = shows !== null && s.made.some(({ changes }) => changes) ? judge({ answer: '', shows: [...shows], gone: [] }) : null;
    if (judged?.ok === true) return { by: 'done', said: '', proof: judged.by };
    notes.say(differed ? 'There the page differed from that time, so the rest was not made. Go on from what it shows.' : 'All of them were made. Read the page: finish what is missing, or say that the goal is reached.');
    notes.page({ full: true, lines: s.look.kept.lines });
    return null;
  };

  /** Why nothing more may be asked. */
  const barred = async (): Promise<End | null> => {
    const spent = allowed.spent();
    if (spent !== null) return { by: 'limit', said: spent };
    const over = await d.may?.() ?? null;
    return over !== null && d.talk.signal().aborted ? { ...over, by: 'stopped' } : over;
  };
  /** The model's next move. An answer that was only late, or had no shape, is asked for again while there is time. */
  const next = async (said: GoalSaid): Promise<Result<Move, End>> => {
    for (;;) {
      const over = await barred();
      if (over !== null) return err(over);
      const got = await d.talk.say(said, Math.min(GOAL.plannerMs, allowed.time().by - Date.now()));
      if (got.ok) {
        turns += 1;
        if (got.value.history === 'shortened') notes.page({ full: true, lines: s.look.kept.lines });
        return ok(got.value.move);
      }
      if (got.error.over) return err({ by: d.talk.signal().aborted ? 'stopped' : 'lost', said: got.error.why });
      d.log(`${d.words.hands}: ${got.error.why}`);
    }
  };
  /** Files that came since, which no act's receipt says: a download ends in its own time. */
  const known = new Set<string>();
  const unknown = (): readonly string[] => (hands.downloaded?.() ?? []).filter((path) => !known.has(path));
  /** The model was told that it hears of each file, and nothing broke that so far. */
  let hearsFiles = false;
  const arrived = (): void => {
    if (hearsFiles && hands.reportsFiles?.() !== true) {
      hearsFiles = false;
      notes.say('The browser was away for a time. A file saved meanwhile was not reported, so do not answer that none was saved.');
    }
    const receipts = new Set(s.made.flatMap(({ r }) => r.events.flatMap((e) => (e.kind === 'download' ? [e.path] : []))));
    for (const path of new Set(unknown())) {
      known.add(path);
      if (!receipts.has(path)) notes.say(`a file was saved since: ${path}`);
    }
  };
  /** All that is still to be said, which is shown from here on. */
  const gathered = async (): Promise<GoalSaid> => {
    arrived();
    const { text, rows, pictures } = notes.take(hands.where());
    check.showed(rows);
    return { text, pictures: (await Promise.all(pictures.map(d.image))).filter((x) => x !== null) };
  };
  const message = async (): Promise<GoalSaid> => {
    const left = leftSaid(allowed);
    if (left !== null) notes.say(left);
    return gathered();
  };

  const site = siteOf(hands.where());
  const firstSaid = (): GoalSaid => {
    arrived();
    const { text: made, rows } = notes.take(hands.where());
    check.showed(s.made.length === 0 ? s.look.kept.lines : rows);
    hearsFiles = hands.reportsFiles?.() === true;
    return { text: goalSaid({ ask, rest: d.words.rest, reportsFiles: hearsFiles, memory: d.memory(site), workflows: d.workflows?.offered(d.words.hands, ask.goal) ?? [], where: hands.where(), lines: s.look.kept.lines, hands: d.words.where, left: hands.left, ...(s.made.length === 0 ? {} : { made }) }) };
  };
  const goal = { reached: false };
  const took = (): readonly Took[] => [...tookOf(s.made.filter(({ changes }) => changes), s.flying), ...(goal.reached ? [] : triedOf(s.made))];
  const ended = (end: End): Ended => {
    goal.reached = end.by === 'done';
    const by = proved.at(-1), flow = goal.reached && by !== undefined ? keepable(s.made, by) : null;
    return { ...end, holds, text: s.look.text, turns, took: took(), at: hands.where(), steps: s.ran, untold: unknown().length > 0, left: { flow, askedFor: s.asked, pays, differed } };
  };
  try {
    // Code an earlier goal left here may have made these very acts: the model goes by the page instead.
    const kept = hands.left === undefined ? o.kept ?? null : null, repeated = kept === null ? null : await again(kept);
    if (repeated !== null) return ended(repeated);
    let say = firstSaid();
    for (;;) {
      const move = await next(say), end = move.ok ? await taken(move.value) : move.error;
      if (end !== null) return ended(end);
      say = await message();
    }
  } finally {
    d.took?.(took());
  }
};
