// A goal's ceiling (§12 phase 2, P12): the one place that decides whether a goal may spend on.
//
// **Money is the one ceiling** (the owner, 2026-12-05: a time guess never stops work). With `never ask me` kept there
// is nobody to ask, so a goal past the **money** floor parks with a default, a deadline and the standing rule that
// lifts it. Two paths, one reading of "how much has this cost" (R7).
//
// A goal's **tokens** are not asked here any more: a goal is one request, and its request's allowance holds every task,
// review, fix and call of it before each leg, on every dial (`request-room.ts`; the architecture plan, "Budget and
// context"; decisions 18-20, 2026-11-16). That retired the goal's own token ceiling and its token pause (2026-10-29).
import { BUDGET } from '../core/budgets.js';
import type { EventBus } from '../core/events.js';
import type { Store, TaskRow } from '../memory/store.js';
import { UNASKED, type Asker } from './ask.js';
import { goalCeiling, liftsIn, moneyFloor, PARK_MS, type Floor } from './floors.js';
import type { OwnerPause } from './goal-pause.js';
import type { Profile } from './modes.js';
import { nobodyAskedFor } from './never.js';
import { workNamed } from './review-name.js';
import { pausedByParks } from './park.js';
import { rowSaved } from './row-news.js';

/** What a goal's question is asked through, or decided by where nobody is asked: the ceiling's, and where its branch is
 *  cut (`goal-base.ts`). */
export type Dialled = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly repo: string;
  /** The dial as asked for: full-auto asks nobody about a ceiling, in shadow as much as live (the owner, 2026-09-14). */
  readonly dial: () => Profile;
};

const USD_DECIMALS = 2;

const usd = (n: number): string => `$${n.toFixed(USD_DECIMALS)}`;

/** The **money floor** this goal has reached, or null. A goal spending under a ceiling a standing rule raised goes
 *  through and is **listed**, because an allowance spent invisibly is an allowance nobody can review. */
const spending = (deps: Dialled, goalId: string, rows: readonly TaskRow[], listed: Set<string>): Reached | null => {
  const spentUsd = rows.reduce((n, r) => n + r.costUsd, 0);
  const lifts = liftsIn(deps.store, deps.repo);
  const floor = moneyFloor(spentUsd, lifts);
  const ceiling = goalCeiling(lifts);
  if (floor !== null) return { floor, over: `${usd(spentUsd)} of a ${usd(ceiling)} ceiling` };
  if (spentUsd > BUDGET.perGoalUsd && !listed.has(goalId)) {
    listed.add(goalId);
    deps.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: `paid ${usd(spentUsd)} against a ${usd(ceiling)} budget`, outcome: 'allowed', rule: `your rule raised the ceiling to ${usd(ceiling)} a goal`, lift: '', until: 0, routine: false });
  }
  // Its tokens are its request's allowance, held before each leg (`request-room.ts`). **The day is not asked here** —
  // it is the daemon's rather than this goal's, and P14 moved it to the one place every worker passes through,
  // which is before the spawn (`harness/gate.ts`, R7). **No window share** (task row 75), and **no time estimate**
  // (walk 8 item 62: it counted the owner's own waiting as work, and held a goal over a guess).
  return null;
};

/** **A goal its parked tasks paused keeps that reason** (R20 pass 7 review). The card below is a question, and the
 *  goal runs on while it is up: two parks in that time pause it, and a no written over the pause's row made any
 *  task starting carry the goal on with both still parked. The pause is the stricter of the two — the resume that
 *  lifts it is also the resume a ceiling waits for, and the ceiling is asked again at the next step. */
const park = (deps: Dialled, goalId: string, reason: string): void => {
  const goals = deps.store.goals();
  const row = goals.ok ? goals.value.find((g) => g.id === goalId) : undefined;
  if (row?.state === 'awaiting' && pausedByParks(row.summary)) return;
  rowSaved(deps.bus, goalId, deps.store.writeRowEvent(
    { kind: 'goal', id: goalId, patch: { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: `parked: ${reason}` } },
    { type: 'goal.dropped', goalId, state: 'awaiting', reason, repo: row?.repo ?? deps.repo, at: Date.now() }, deps.bus.inject,
  ));
};

/** Who decided in the owner's stead — their rule, or `''` for the dial. */
type By = { readonly rule: string };
type Reached = { readonly floor: Floor; readonly over: string };

/** The floor reached where nobody is asked — `never ask me` kept, or the dial at full-auto: no card, ever. It
 *  **parks** — with the default (nothing more is spent), a deadline, and the digest line naming the rule that lifts
 *  it. `rule` is `''` where the dial is why. */
const unattended = (deps: Dialled, goalId: string, by: By, o: Reached): boolean => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: o.floor.would, outcome: 'parked', rule: by.rule, lift: o.floor.lift, until: Date.now() + PARK_MS, routine: false });
  park(deps, goalId, `${o.floor.would} — nobody was asked; “${o.floor.lift}” lets it through`);
  return false;
};

/** The work a card asks about, by its own words (`workNamed`); its id only where the store has none. */
const workSaid = (store: Store, goalId: string): string => {
  const row = store.goal(goalId);
  return workNamed(goalId, row.ok && row.value !== null ? row.value.line : '');
};

/** **The card, where somebody is asked.** The dial reaching full-auto never takes it: full-auto parks at a floor, a
 *  park is a refusal, and the owner at the dial can still say `y` to the card they can see. */
const carryOn = async (deps: Dialled, goalId: string, reached: Reached): Promise<boolean> => {
  const answer = await deps.asker.ask(`${workSaid(deps.store, goalId)} has spent ${reached.over}. Carry on?`, ['y', 'n'], { kind: 'question' });
  if (answer === UNASKED) return unattended(deps, goalId, { rule: '' }, reached);
  if (answer === 'y' || answer === 'allow') return true;
  park(deps, goalId, `${reached.over} — /resume a task to carry on`);
  return false;
};

/** What the goal runner remembers between steps: a goal asks — or decides — about its ceiling **once**, and
 *  says once that a rule of the owner's is paying for it. A card per step would be worse than no ceiling. */
export type Ceilings = { readonly asked: Set<string>; readonly listed: Set<string> };

/** The ceiling's deps, and the goal's own pause (`goal-pause.ts createOwnerPause`): one way to pause a goal, not a
 *  second. */
export type Ceiled = Dialled & { readonly goal: Pick<OwnerPause, 'pause' | 'unpause'> };

/** May this goal spend on? Its money alone; its tokens are its request's (`request-room.ts`). */
export const withinCeiling = async (deps: Ceiled, goalId: string, rows: readonly TaskRow[], seen: Ceilings): Promise<boolean> => {
  const reached = spending(deps, goalId, rows, seen.listed);
  if (reached === null || seen.asked.has(goalId)) return true;
  seen.asked.add(goalId);
  const nobody = nobodyAskedFor(deps.store, deps.repo, deps.dial());
  return nobody === null ? carryOn(deps, goalId, reached) : unattended(deps, goalId, { rule: nobody.rule }, reached);
};
