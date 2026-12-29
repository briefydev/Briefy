// The cards a goal raises, and why it stops at one: null to go on, else the words its caller reads. A card nobody
// answered is said as that — silence is nobody's refusal — and one that was refused keeps its own words.
import { describeGoalRetry, describeGoalWrite } from '../workers/describe.js';
import { UNANSWERED_CALL, type PermissionRequest } from '../workers/adapter.js';
import { stepSaid, type PlanStep, type RunStep } from './plan.js';
import { GOAL_PAYS, goalPaysCard } from './simulate.js';
import type { DriveDeps } from './drive.js';

/** What came of a card: allowed, refused, or `unanswered` — nobody was there for it. */
export type CardSaid = 'allowed' | 'refused' | 'unanswered';

type Navigate = Extract<PlanStep, { step: 'navigate' }>;

/** The words for a card not allowed: the refusal's own, or what was asked, before that nobody answered. */
type Words = { readonly refused: string; readonly asked: string };

type GoalCards = {
  readonly pays: (origin: string) => Promise<string | null>;
  /** Another way after `error`. */
  readonly retry: (error: string) => Promise<string | null>;
  /** A write off the goal's sites. */
  readonly write: (origin: string, steps: string) => Promise<string | null>;
  readonly press: (at: RunStep | Navigate, o: { /** What it lands on: null where the screen lists nothing there, as for code in the page. */ readonly line: string | null; readonly origin: string; readonly said: string; readonly reach: string }) => Promise<string | null>;
  /** Files the person's words never named. */
  readonly files: (at: RunStep, what: string, reach: string) => Promise<string | null>;
};

export const goalCards = ({ card, profile, words }: Pick<DriveDeps, 'card' | 'profile' | 'words'>, goal: string): GoalCards => {
  const heldAt = async (req: PermissionRequest, { refused, asked }: Words): Promise<string | null> => {
    const said = await card(req);
    return said === 'allowed' ? null : said === 'refused' ? refused : `${asked}: ${UNANSWERED_CALL}`;
  };
  /** The step at hand: its words and its reach, which names the origin. The request uses the worker's own tool identity,
   *  so the existing gate reads its world-change reach: a bare "browser" or "device" is unknown to that gate, and
   *  full-auto would allow it as local work. */
  const step = (at: RunStep | Navigate, o: Words & { readonly what: string; readonly reach: string }): Promise<string | null> =>
    heldAt({ tool: `mcp__briefy__${words.hands}`, input: { goal, step: stepSaid(at) }, what: `${words.hands}: ${o.what}`, blastRadius: o.reach, reversible: false }, o);
  return {
    pays: (origin) => {
      const unpaid = `not started: ${goal} — ${GOAL_PAYS}`;
      return heldAt(goalPaysCard(words.hands, goal, origin), { refused: unpaid, asked: unpaid });
    },
    retry: (error) => heldAt(describeGoalRetry(words, { goal, error }), { refused: `${error}; you said not to try another way`, asked: `${error}; trying another way` }),
    write: (origin, steps) => heldAt(describeGoalWrite(words, { goal, origin, steps }), { refused: `you refused a write on ${origin}`, asked: `a write on ${origin}` }),
    press: (at, o) => {
      const asked = `${stepSaid(at)}: ${o.said}`;
      return step(at, { what: `${stepSaid(at)}${o.line === null ? '' : ` on ${o.line}`} at ${o.origin} — ${o.said}`, reach: o.reach, asked, refused: `${profile() === 'full-auto' ? 'not pressed' : 'you refused'} ${asked}` });
    },
    files: (at, what, reach) => step(at, { what, reach, asked: what, refused: `you refused ${what}` }),
  };
};
