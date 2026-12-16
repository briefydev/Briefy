// The first time each of three moments happens for real (task row 54), one line says what it is and which key
// answers it — then never again, on any repo: a worker asking before it acts, a check coming back red, and a task
// ready to take. The dry run shows all three on a repo of its own; these are for the day it happens to yours.
import type { Config } from '../core/config.js';
import { taskOfEvent, type EventBus, type Stamped } from '../core/events.js';
import type { ConfigPatch } from './choices.js';
import { checksLine } from './merge-after.js';

type Tip = { readonly name: string; readonly when: (e: Stamped, d: Pick<TipsDeps, 'own'>) => boolean; readonly text: (e: Stamped) => string; /** The task the tip is about, which its line goes with (`news-said.ts`). */ readonly task?: (e: Stamped) => string };

/** The endings a review leaves a task's own merge offer at (`ui/offer.ts`): a verdict that blocks nothing and files no
 *  fix, or no review to come — waived, off, only files no review reads. */
const UNREAD_OFFERED: ReadonlySet<string> = new Set(['waived', 'off', 'quiet']);
const offered = (e: Stamped): string | null => {
  if (e.type === 'task.reviewed') return e.blocking === 0 && e.fixTaskId === '' ? e.taskId : null;
  return e.type === 'task.unreviewed' && UNREAD_OFFERED.has(e.why) ? e.taskId : null;
};

/** **Said when the offer is there, one row, and gone once it is used** (walk 3, 2026-11-28: the tip was printed at
 *  `task.done` while the review still ran and `m` was not offered yet, three rows long, and stayed after the merge).
 *  A task of planned work has no offer of its own — its goal's offer comes later. */
const READY = 'ready to take: ↓ onto its offer · d shows the diff · m merges it';

/** **A red tip names its check and what it said** (the first-time walk, 2026-11-28: "a check came back red, so the task is
 *  not done" — which check, and why, was said nowhere near it). The verdict's own words for its red checks
 *  (`merge-after.ts checksLine`), as a goal's wait names them (`goal-block.ts refusedBy`). */
const redText = (e: Stamped): string => {
  const red = e.type === 'task.verified' ? checksLine(e.checks.filter((c) => !c.ok && c.warning !== true).map((c) => ({ name: c.name, ok: c.ok, evidence: c.evidence }))) : '';
  return `${red === '' ? 'a check came back red' : red}, so task #${e.type === 'task.verified' ? e.taskId : ''} is not done — nothing reaches your branch until your own checks pass`;
};

const TIPS: readonly Tip[] = [
  { name: 'card', when: (e) => e.type === 'question.asked' && e.kind === 'permission', text: () => 'a worker asks before it acts outside its rules: y once · a always (kept as a rule) · n no — Esc puts the card away for later' },
  { name: 'red', when: (e) => e.type === 'task.verified' && !e.passed, text: redText },
  { name: 'ready', when: (e, d) => { const id = offered(e); return id !== null && (d.own?.(id) ?? true); }, text: () => READY, task: (e) => offered(e) ?? '' },
];

export type TipsDeps = {
  readonly bus: EventBus;
  readonly config: () => Config;
  readonly save: (patch: ConfigPatch) => Promise<void>;
  /** A repo the tips stay out of: the dry run's, which says all of this in its own captions. */
  readonly skip: (repo: string) => boolean;
  /** A task of its own, with its own merge offer — not a task of planned work. Absent, every task is. */
  readonly own?: (taskId: string) => boolean;
};

/** Listen for the three moments; each is said once, in the repo it happened in, and remembered in the config. */
/** **A red verdict is said once its refusal stands** (the third 17-job matrix, 2026-11-30): the starting commit is asked
 *  after the verdict, and where every red was already red on the base the work is taken as passed apart from it
 *  (`recourse.ts answered`). It waits for the task's own next step: done, or the take that the red was the base's
 *  (`onBase`), drops it; failing, pausing or going round again says it. Any other event waits: a row update said "not
 *  done" 20 s before "passed apart from 1 test already failing on main" (developer drive, 2026-12-10). */
const STANDS: ReadonlySet<string> = new Set(['task.failed', 'task.paused', 'task.verifying', 'task.verified', 'task.told', 'task.resumed', 'task.started']);
const settling = (e: Stamped): 'wait' | 'drop' | 'say' =>
  e.type === 'task.done' || (e.type === 'task.alert' && e.onBase !== undefined) ? 'drop' : STANDS.has(e.type) ? 'say' : 'wait';

export const startTips = (d: TipsDeps): (() => void) => {
  // The config learns a tip only once its write lands: two events in that window would each say it (review finding).
  const said = new Set<string>();
  /** Each task's red verdict not said yet, while its refusal is settled. */
  const reds = new Map<string, Stamped>();
  const sayTip = (tip: Tip, e: Stamped): void => {
    said.add(tip.name);
    // Built from the durable config inside the save queue, so a second tip in flight cannot overwrite the first.
    void d.save((now) => ({ onboarding: { ...now.onboarding, tips: [...new Set([...now.onboarding.tips, tip.name])] } }))
      .catch((error: unknown) => { process.stderr.write(`could not remember the ${tip.name} tip: ${error instanceof Error ? error.message : String(error)}\n`); });
    const task = tip.task?.(e) ?? '';
    d.bus.forRepo(e.repo ?? '').emit({ type: 'tour.step', n: 0, of: 0, text: tip.text(e), fail: false, ...(task === '' ? {} : { taskId: task }) });
  };
  const RED = TIPS.find((t) => t.name === 'red');
  /** A task's red verdict waiting on its probe, said or dropped once the refusal settles. */
  const settle = (e: Stamped): void => {
    const red = reds.get(taskOfEvent(e));
    if (red === undefined) return;
    const next = settling(e);
    if (next !== 'wait') reds.delete(taskOfEvent(e));
    if (next === 'say' && RED !== undefined && !said.has(RED.name) && !d.config().onboarding.tips.includes(RED.name)) sayTip(RED, red);
  };
  return d.bus.subscribe((e) => {
    if (d.skip(e.repo ?? '')) return;
    settle(e);
    const seen = d.config().onboarding.tips;
    const tip = TIPS.find((t) => !said.has(t.name) && !seen.includes(t.name) && t.when(e, d));
    if (tip === undefined) return;
    if (tip === RED) { reds.set(taskOfEvent(e), e); return; }
    sayTip(tip, e);
  });
};
