// A goal held as one conversation, from the page it starts on to the answer its caller reads: the page is opened, the
// model is spoken to until the goal ends (`loop.ts`), and its ending becomes the one line and what goes with it.
import { err, ok, type Result } from '../core/result.js';
import { actedIn } from './acted.js';
import { clockSaid, goalClock, type Clock } from './clock.js';
import { counted, HEAD, outcomeOf, saidOf, type Ask, type DriveDeps, type Outcome } from './drive.js';
import { talkedBy, type FlowKey, type Kept } from './flows.js';
import { keepFlow } from './keep.js';
import { siteOf } from './scope.js';
import type { ActingHands } from './hands.js';
import { runLoop, type Ended, type LoopDeps } from './loop.js';
import type { Move } from './move.js';
import { lateStart, personWait } from './person-wait.js';
import type { End } from './program.js';
import type { GoalTalk } from './talk.js';
import { filesSaid } from './unfinished.js';

/** `on`: the CLI, the model and the effort it was asked for, for the log. */
type Talked = GoalTalk<Move> & { readonly close: () => Promise<void>; readonly on?: string; /** Asked before each message: null to go on, else how the goal ends. */ readonly may?: (card: DriveDeps['card']) => Promise<End | null>; /** What it cost so far, where a key pays. */ readonly cost?: () => string };
export type Conversing = {
  /** The hands on where the goal starts. */
  readonly open: (start: string) => Promise<Result<ActingHands, string>>;
  /** The conversation this goal is held in, opened as its page is there. */
  readonly converse: () => Promise<Result<Talked, string>>;
  readonly image: LoopDeps['image'];
};
export type TalkDeps = Conversing & Omit<LoopDeps, 'talk' | 'image'> & Pick<DriveDeps, 'flows' | 'spent' | 'acted' | 'calledAt'>;

const lineOf = (e: Ended, ask: Ask, o: { readonly ms: number; readonly clock: Clock; readonly hands: string; readonly cost: string }): string => {
  const done = e.by === 'done' && e.holds !== false;
  const cost = counted({ steps: e.steps.length, turns: e.turns, ms: o.ms, clock: o.clock, hands: o.hands });
  if (e.by === 'planned') return `plan: nothing run, the dial is on plan — ${e.said}`;
  if (e.by !== 'done') return `${HEAD.do.not}: ${e.said}${o.cost}`;
  return `${done ? HEAD[ask.kind].done : HEAD[ask.kind].not}: ${ask.goal} · ${cost}${o.cost}${e.proof === 'picture' ? ' · judged from a picture, the page lists no text for it' : ''}`;
};

/** The ending as the goal's caller reads it. */
const answerOf = (d: TalkDeps, ask: Ask, e: Ended, o: { readonly ms: number; readonly usd: number; readonly cost: string; readonly clock: Clock; readonly pictures: readonly string[] }): Outcome => {
  const done = e.by === 'done' && e.holds !== false, why = done ? '' : e.said, hands = d.words.hands;
  d.log(`${hands}: the goal ended as ${e.by} · ${clockSaid(o.ms, o.clock, hands)}`);
  return {
    ...outcomeOf({ done, line: lineOf(e, ask, { ms: o.ms, clock: o.clock, hands, cost: o.cost }), findings: [{ check: ask.goal, ok: done, ...(done ? {} : { why }) }], turns: e.turns, usd: o.usd, ms: o.ms, why, clock: o.clock }),
    said: saidOf(e.text), at: e.at, ended: { by: e.by, said: e.said, took: e.took, paid: o.cost },
    ...(e.by === 'done' && e.said !== '' ? { note: e.said } : {}), ...(o.pictures.length === 0 ? {} : { pictures: o.pictures }),
  };
};

/** Whether acts kept for this goal may be made again: never where an earlier goal of the same request may have done them. */
const mayRepeat = (d: TalkDeps, ask: Ask): boolean => ask.kind === 'do' && d.profile() !== 'plan' && !(ask.earlier ?? []).some((t) => t.seen !== 'tried');
const NOT_ITS_FAULT: ReadonlySet<Ended['by']> = new Set(['refused', 'needs user', 'stopped', 'lost']);
/** The acts of a reached goal kept for the next time; those that led there no more are let go. */
const keeping = (d: TalkDeps, ask: Ask, e: Ended, o: { readonly key: FlowKey; readonly kept: Kept | null }): void => {
  const { flow, ...left } = e.left;
  if (ask.kind === 'do' && flow !== null) keepFlow({ flows: d.flows, sites: null, workflows: d.workflows, hands: d.words.hands, log: d.log }, o.key, { flow, ...left }, { kept: o.kept, start: ask.start, requests: [], ended: e.at });
  else if (o.kept !== null && e.left.differed && !NOT_ITS_FAULT.has(e.by)) d.flows.drop(o.kept.id);
};

const held = async (d: TalkDeps, ask: Ask, opened: ActingHands, talked: Talked): Promise<Result<Outcome, string>> => {
  const began = Date.now(), spentBefore = d.spent(), first = await opened.look();
  if (!first.ok) return first;
  const clock = goalClock(), asked = personWait(d), person = { ...asked, ms: () => asked.ms() + (opened.awayMs?.() ?? 0) }, acted = actedIn(d.acted);
  const hands = acted.acting(clock.acting(opened));
  const key = { hands: talkedBy(d.words.hands), origin: siteOf(ask.start), goal: ask.goal }, kept = mayRepeat(d, ask) ? d.flows.get(key) : null;
  const { may, cost } = talked;
  const e = await runLoop({ ...d, card: person.card, question: person.question, talk: clock.talk(talked), ...(may === undefined ? {} : { may: () => may(person.card) }) }, ask, hands, { first: first.value, person, kept });
  keeping(d, ask, e, { key, kept });
  // A request that was stopped is booked as the conversation closes.
  if (cost !== undefined) await talked.close();
  return ok(acted.ending({ ...answerOf(d, ask, e, { ms: Date.now() - began, usd: d.spent() - spentBefore, cost: cost === undefined ? '' : ` · ${cost()}`, clock: clock.read(), pictures: hands.pictures?.() ?? [] }), ...filesSaid({ ...opened, untold: e.untold }) }));
};

export const talkGoal = async (d: TalkDeps, ask: Ask): Promise<Result<Outcome, string>> => {
  const late = lateStart(d);
  if (late !== null) return err(late);
  const [opened, talked] = await Promise.all([d.open(ask.start), d.converse()]);
  if (talked.ok && talked.value.on !== undefined) d.log(`${d.words.hands}: held on ${talked.value.on}`);
  try {
    if (!opened.ok) return opened;
    return talked.ok ? await held(d, ask, opened.value, talked.value) : talked;
  } finally {
    if (opened.ok) opened.value.close();
    if (talked.ok) await talked.value.close();
  }
};
