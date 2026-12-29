// One goal as one conversation: the model sends steps, each act answers with what it did, and the model goes on from
// what changed. There is no plan to fall back to and no second try of the whole: what ran is told and never sent again
// by the loop, and the goal ends when the page shows it, when it needs the user, or at the whole goal's limits.
import { err, ok, type Result } from '../core/result.js';
import { GOAL } from '../core/budgets.js';
import type { Image } from '../providers/types.js';
import { wholeLimits, type Allowance } from './allowance.js';
import type { Ask, DriveDeps } from './drive.js';
import type { ActingHands, FullLook } from './hands.js';
import { holdsOf } from './holds.js';
import type { Move } from './move.js';
import type { GoalSaid, GoalTalk } from './talk.js';
import type { PersonWait } from './person-wait.js';
import { stepSaid, type PlanStep } from './plan.js';
import { noEffect, programOf, type End, type Tally } from './program.js';
import { proofOf } from './proof.js';
import { siteOf } from './scope.js';
import { goalSaid, notesOf } from './tells.js';
import { tookOf, triedOf, type Took } from './took.js';

/** `holds`: of a claim to check, what the page showed. `text`: the page's words where the goal ended. */
export type Ended = End & { readonly holds?: boolean | undefined; readonly text: string; readonly turns: number; readonly took: readonly Took[]; readonly at: string; readonly steps: readonly PlanStep[] };

export type LoopDeps = Pick<DriveDeps, 'words' | 'profile' | 'memory' | 'workflows' | 'learn' | 'login' | 'log' | 'card' | 'question' | 'took'> & {
  readonly talk: GoalTalk<Move>;
  /** A kept picture as the model is shown it. */
  readonly image: (path: string) => Promise<Image | null>;
};
export type LoopOn = { readonly first: FullLook; readonly person: Pick<PersonWait, 'ms' | 'ends' | 'long'> };

/** The model hears what is left only when little is: what one stretch without progress may take. */
const leftSaid = (allowed: Allowance): string | null => {
  const steps = allowed.steps().left, ms = allowed.time().by - Date.now();
  return steps > GOAL.steps && ms > GOAL.ms ? null : `little is left for this goal: ${String(Math.max(0, steps))} steps and ${String(Math.max(0, Math.round(ms / MS_PER_S)))} seconds`;
};

const MS_PER_S = 1000;
const NO_VERDICT = 'the goal is a claim to check, and "holds" does not say whether it holds';
const NO_MOVE = 'the model sent no steps and did not say the goal is reached';

export const runLoop = async (d: LoopDeps, ask: Ask, hands: ActingHands, o: LoopOn): Promise<Ended> => {
  const s: Tally = { look: o.first, ran: [], executed: 0, made: [], flying: [], pictured: false };
  const been = new Set([ask.start, hands.where()]), allowed = wholeLimits(s, o.person), proof = proofOf(o.first), notes = notesOf();
  const saw = (look: FullLook): void => { s.look = look; been.add(hands.where()); proof.saw(look); };
  const relook = async (): Promise<Result<FullLook, string>> => {
    const now = await hands.look();
    if (now.ok) saw(now.value);
    return now;
  };
  const held = holdsOf(d, { ask, person: o.person, been, downloaded: () => hands.downloaded?.() ?? [], relook });
  const run = programOf({ d, hands, s, holds: held, proof, notes, allowed, saw, relook });

  /** The goal's end where the page proves it. A claim not proven is told once; made again with nothing done since, the
   *  goal ends saying so. */
  let doubted = false, holds: boolean | undefined, turns = 0;
  const proven = (done: NonNullable<Move['done']>): End | null => {
    const last = s.made.findLast(({ changes }) => changes)?.r;
    const judged = ask.kind === 'check' && done.holds === undefined ? { ok: false as const, why: NO_VERDICT } : proof.judge(done, { pictured: s.pictured, open: last !== undefined && (noEffect(last) || last.outcome === 'unknown') });
    if (judged.ok) {
      holds = ask.kind === 'check' ? done.holds : undefined;
      return { by: 'done', said: done.answer, proof: judged.by };
    }
    if (doubted) return { by: 'unconfirmed', said: judged.why };
    doubted = true;
    notes.say(`not taken as done: ${judged.why}. Read the page, finish what is missing, or name another text that proves it`);
    return null;
  };

  const acted = async (move: Move): Promise<End | null> => {
    if (move.steps.length > 0) {
      const ran = await run(move.steps);
      if (ran.end !== null) return ran.end;
      doubted = false;
      if (!ran.whole) return null;
    }
    if (move.done !== undefined) return proven(move.done);
    return move.steps.length > 0 ? null : { by: 'stuck', said: move.stuck ?? NO_MOVE };
  };
  const learned = (fact: string): void => { if (fact !== '') d.learn?.(siteOf(hands.where()), fact); };
  const taken = async (move: Move): Promise<End | null> => {
    learned(move.learned?.trim() ?? '');
    if (d.profile() === 'plan') return { by: 'planned', said: move.steps.map(stepSaid).join(' · ') };
    const money = move.pays === true ? await held.money(hands.where()) : null;
    return money?.as === 'ended' ? { by: money.by, said: money.why } : acted(move);
  };

  /** The model's next move. An answer that was only late, or had no shape, is asked for again while there is time. */
  const next = async (said: GoalSaid): Promise<Result<Move, End>> => {
    for (;;) {
      const spent = allowed.spent();
      if (spent !== null) return err({ by: 'limit', said: spent });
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
  const message = async (): Promise<GoalSaid> => {
    const left = leftSaid(allowed);
    if (left !== null) notes.say(left);
    const { text, pictures } = notes.take(hands.where());
    return { text, pictures: (await Promise.all(pictures.map(d.image))).filter((x) => x !== null) };
  };

  const site = siteOf(hands.where());
  let say: GoalSaid = { text: goalSaid({ ask, memory: d.memory(site), workflows: d.workflows?.offered(d.words.hands, ask.goal) ?? [], where: hands.where(), lines: o.first.kept.lines, hands: d.words.where }) };
  let reached = false;
  const took = (): readonly Took[] => tookOf(s.made.filter(({ changes }) => changes), s.flying);
  try {
    for (;;) {
      const move = await next(say), end = move.ok ? await taken(move.value) : move.error;
      reached = end?.by === 'done';
      if (end !== null) return { ...end, holds, text: s.look.text, turns, took: took(), at: hands.where(), steps: s.ran };
      say = await message();
    }
  } finally {
    d.took?.([...took(), ...(reached ? [] : triedOf(s.made))]);
  }
};
