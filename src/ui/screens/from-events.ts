// The full screens the client draws from the daemon's own events (§4a S3, S6; R25 — no second opinion in the client):
// `/why` puts its record on the bus and the S3 screen draws it; a plan card is the S6 plan with its estimate. Each is
// a pure map from an event to the view model the screens layer already draws — the same functions the recorded
// screens prove. A failed check opens no screen: a rule is told text, so no check names one, and a check stored with
// one from before is read like any other.
import { goalDropState, type Stamped } from '../../core/events.js';
import { seenText } from '../../core/seen-text.js';
import { localDate } from '../../core/time.js';
import { memoryRef } from '../../memory/rules.js';
import type { Why } from './gate.js';
import { estimateParts, PLAN_ANSWERS, planShape } from '../../core/goal.js';
import { WORKER } from '../../core/budgets.js';
import type { Plan } from './plan.js';
import { c } from '../paint/model.js';
import { nameOf } from './live.js';
import { kOf } from '../paint/units.js';

export type ScreenView = { readonly kind: 'why'; readonly why: Why } | { readonly kind: 'plan'; readonly plan: Plan };

type WhyEvent = Extract<Stamped, { type: 'memory.why' }>;
type PlannedEvent = Extract<Stamped, { type: 'goal.planned' }>;

/** S3 — `/why`: what was kept, when, from where, and where it holds. */
const whyModel = (e: WhyEvent): Why => ({
  name: nameOf(e.text),
  count: memoryRef(e.id),
  statement: e.text,
  born: { date: localDate(e.bornAt), note: `${e.source} (${e.provenance})${e.why === '' ? '' : ` — ${e.why}`}` },
  enforcement: [{ label: e.kind, text: 'a line in every brief, byte-identical' }],
  scope: [c('t2', e.scope ?? 'every repo')],
  keys: [
    { key: 'esc', label: 'back' },
    { key: '/forget', label: 'retire' },
  ],
});

/** **The plan's estimate in the card's own words** (`core/goal.ts estimateParts`), against the one window an estimate's
 *  share is measured by (`WORKER.estimateWindowTokens`): the dialog read a 1M window and its own words, and said "2% of
 *  a window" beside the card's "~10% of your window" for the same plan (the first-time walk, 2026-11-28). */
const planEstimate = (est: NonNullable<PlannedEvent['estimate']>): Plan['estimate'] => {
  const { time, price, basis } = estimateParts(est, WORKER.estimateWindowTokens);
  return { fraction: Math.min(1, est.tokens / WORKER.estimateWindowTokens), tokens: kOf(est.tokens), spend: `${time} · ${price}`, note: basis };
};

/** S6 — plan mode: the graph, the steps, and what it will cost before a single token is spent. */
const planModel = (e: PlannedEvent): Plan => {
  const est = e.estimate;
  return {
    id: e.goalId,
    // The file the daemon wrote, not a guess at it: `~/.briefy/plans/<id>.md` named neither the slug nor a
    // `BRIEFY_HOME` that is not `~/.briefy` (§25.87 row 6).
    file: e.file,
    goal: seenText(e.line),
    why: seenText(e.note),
    lanes: e.tasks.map((t, i) => ({ indent: t.dependsOn.length === 0 ? 0 : 1, parts: [['node', `${String(i + 1)} ${seenText(t.line)}`] as const, ...t.dependsOn.map((d): readonly ['edge', string] => ['edge', `← ${String(d + 1)}`])] })),
    shape: planShape(e.tasks.map((t) => ({ depends_on: t.dependsOn, shares: t.shares, shares_on: t.sharesOn }))),
    steps: e.tasks.map((t, i) => ({ n: String(i + 1), text: seenText(t.line), ref: t.mode, cost: '' })),
    estimate: est === null ? { fraction: 0, tokens: '—', spend: '—', note: 'no history yet to estimate from' } : planEstimate(est),
    applies: [],
    rulesKey: '',
    variance: 'a guide from past work here: running past it never stops the goal',
    keys: PLAN_KEYS,
  };
};

/** The plan's keys as S6 and the screen reader say them: the three answers by their own words, from the table
 *  the daemon offers them from (R7, D6) — the reader used to hear `run it · run with cards · say what to change`
 *  over a card whose rows and answers said something else. The cockpit's dialog draws its key row from the card
 *  model instead (`cockpit-modals.ts`), which reads the same table. */
const PLAN_KEYS: readonly Plan['keys'][number][] = [
  ...PLAN_ANSWERS.map((a, i) => ({ key: String(i + 1), label: a.answer })),
  { key: 'space', label: 'say what to change' },
  { key: 'e', label: 'edit the plan file' },
  { key: 'esc', label: 'hide' },
];

/** Which screen, if any, an event opens. */
export const screenFromEvent = (e: Stamped): ScreenView | null => {
  if (e.type === 'memory.why') return { kind: 'why', why: whyModel(e) };
  if (e.type === 'goal.planned') return { kind: 'plan', plan: planModel(e) };
  return null;
};

/** Whether an event **closes** the open screen: the plan dialog is its goal's while the goal is being planned,
 *  and the daemon settling that goal — approving it on the answer, or dropping it — is what takes it down (R29:
 *  the event is the fact, whichever client answered). It stayed up after `2`, a box with `esc back` and nothing
 *  else in it, over the very screen the approved tasks were about to appear on (D6, 2026-09-16). A plan made
 *  again arrives as another `goal.planned`, which replaces the view rather than closing it. */
export const closesScreen = (e: Stamped, view: { readonly kind: string; readonly plan?: Plan } | null): boolean => view?.kind === 'plan' && view.plan !== undefined && (e.type === 'goal.approved' || e.type === 'goal.dropped' && goalDropState(e) !== 'awaiting') && e.goalId === view.plan.id;

