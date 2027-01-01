// A room's `/done` and the verdict it waits on (rooms P1b and P4, task rows 4 and 6): its checks run, another model
// reads its work, and one ready card comes — or, for a room in a race, the verdict is held for the race to judge
// (`room-race.ts`), and only the winner's card comes. Split from `rooms.ts` at the 300-line rule (R6).
import { isUnknown, rawOf, type EventBus, type Unknown } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { TaskRow } from '../memory/store.js';
import type { Leased } from '../workers/pool.js';
import type { RoomState } from '../workers/room-signals.js'; import type { Asked, Off } from '../core/cut-off.js';
import { roomDone, roomReady, type Checked, type DoneDeps, type Read } from './room-done.js';
import { findingsOf, reviewerOf, reviewStands } from './findings.js';
import { notReviewed, NOTHING_TO_READ, type Unread } from './review-size.js'; import { blockingIn, blockingOf } from './severity.js';

/** What a verdict needs of a room: its lease, whether it is open and at rest, what its CLI last claimed, and its
 *  checked `/done` that waits on the review. */
type VerdictRoom = { readonly lease: Leased | null; readonly phase: string; readonly state: RoomState; readonly claimed: string; checked: Checked | null } & Asked;

/** A room's work as a race judges it: checked and read, or stopped at its checks. */
export type Verdict = ({ readonly checked: Checked; readonly read: Read } & Readonly<Asked>) | { readonly failed: string };

export type Verdicts = {
  /** `/done`: the room's work checked; passed, another model reads it, then its card. No id is the one room open. */
  readonly done: (taskId: string, off?: Off) => Promise<Result<string, string>>;
  /** A room's ready card, raised: the race's winner's. */
  readonly card: (taskId: string, v: Extract<Verdict, { readonly checked: Checked }>) => void;
  readonly close: () => void;
};

/** Why no model read a room's work, as its card says it. */
const unread = (why: Unread | Unknown, brief: string): string => {
  if (isUnknown(why)) return `nothing read this: ${rawOf(why)}`;
  if (why === 'waived') return `${notReviewed(brief)} — /review <task> again buys one`;
  return why === 'off' ? 'the review dial is off — /review on turns it on' : NOTHING_TO_READ[why];
};
/** Whether a review was wanted and did not come whole, by why none came: the rest are decisions that none was needed. */ const WANTED: Readonly<Record<Unread, boolean>> = { waived: false, off: false, unchanged: false, quiet: false, kind: false, unread: true };
const RETURN = '^A a';
// Reached only where git could not say what the branch holds, so it is not known clean and always asks.
const NO_CHANGE_READ = 'nothing read this: its review found no change, and git could not say what its branch holds';

export type VerdictDeps = {
  readonly d: DoneDeps;
  readonly bus: EventBus;
  readonly rooms: ReadonlyMap<string, VerdictRoom>;
  readonly rowOf: (taskId: string) => TaskRow | undefined;
  /** The room let go once its work has landed. */
  readonly letGo: (taskId: string) => Promise<void>;
  /** A verdict a race holds: true, and no card is raised for it here. */
  readonly raced: (taskId: string, v: Verdict) => boolean;
};

export const roomVerdicts = (o: VerdictDeps): Verdicts => {
  const card = (taskId: string, v: Extract<Verdict, { readonly checked: Checked }>): void => {
    const row = o.rowOf(taskId);
    if (row !== undefined) void roomReady(o.d, row, v, () => o.letGo(taskId));
  };
  /** The card, once: a verdict, or why none came — held instead where a race is judging it. */
  const carded = (taskId: string, read: Read): void => {
    const h = o.rooms.get(taskId);
    if (h?.checked === undefined || h.checked === null) return;
    const { checked, off } = h;
    h.checked = null;
    if (!o.raced(taskId, { checked, read, off })) card(taskId, { checked, read, off });
  };
  /** A review that still covers this commit is not made again, so its verdict is the card's. */
  const standing = async (id: string): Promise<void> => {
    const row = o.rowOf(id);
    if (row !== undefined && (await reviewStands(o.d.store, o.d.repo, row))) carded(id, ((findings) => ({ by: reviewerOf(o.d.store, id), findings, blocking: blockingIn(findings).length, found: findings.length }))(findingsOf(o.d.store, id)));
  };
  /** The room `/done` names: the one given, or the one open. */
  const named = (taskId: string): string => (taskId !== '' || o.rooms.size !== 1 ? taskId : ([...o.rooms.keys()][0] ?? ''));
  /** Why this room's work cannot be checked now, or null. */
  const notNow = (id: string, h: VerdictRoom): string | null => {
    // A closed room that still holds its checkout is checked as it stands — no reopening its CLI to check its work
    // (the review, 2026-10-01); one a restart brought back holds none, and opens first.
    if (h.lease === null || (h.phase !== 'open' && h.phase !== 'ended')) return `agent #${id} is not open — ${RETURN} opens it again`;
    return h.state === 'working' || h.state === 'needs you' ? `#${id} is ${h.state} — /done checks the work once its turn has ended` : null;
  };
  const done = async (taskId: string, off?: Off): Promise<Result<string, string>> => {
    const id = named(taskId);
    const h = o.rooms.get(id);
    const row = o.rowOf(id);
    if (h === undefined || row === undefined) return err(id === '' ? `which agent? /done <task> — ${String(o.rooms.size)} are open` : `#${id} is not an agent here`);
    const why = notNow(id, h);
    if (why !== null || h.lease === null) return err(why ?? '');
    const checked = await roomDone(o.d, h.lease, row, { claimed: () => h.claimed, passed: (c) => { Object.assign(h, { checked: c, off }); } });
    if (!checked.ok) o.raced(id, { failed: checked.error });
    else await standing(id);
    return checked.ok ? ok(`#${id}: checks passed · another model reads it, then the ready card`) : checked;
  };
  // The review of a room's `/done` lands as it does for any task's — a verdict, a review that could not finish, or
  // no review at all — and a room answers each with its card, never a fix of Briefy's.
  const close = o.bus.subscribe((e) => {
    if (e.type === 'task.reviewed') carded(e.taskId, { by: e.adapter, findings: e.findings, blocking: blockingOf(e), found: e.found, unread: e.unread });
    else if (e.type === 'task.unreviewed') carded(e.taskId, { none: unread(e.why, o.rowOf(e.taskId)?.brief ?? ''), wanted: isUnknown(e.why) || WANTED[e.why] });
    // A word on the reviewed task came first and carded it; this cards only a room that got none.
    else if (e.type === 'task.failed') carded(o.rowOf(e.taskId)?.reviewOf ?? '', e.noChanges === true ? { none: NO_CHANGE_READ, wanted: true } : { none: `the review did not finish: ${e.message}`, wanted: true });
  });
  return { done, card, close };
};
