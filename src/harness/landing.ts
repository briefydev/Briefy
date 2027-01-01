// What of a goal is on its branch, and what to do about a conflict (A2). Pure bookkeeping over the board and git:
// the policy — who waits, what the goal reports — stays in goals.ts, and the git itself in integrate.ts.
import type { EventBus } from '../core/events.js';
import { parseBriefLine, type Mode } from '../core/intent.js';
import { err, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { Worktree } from '../workers/worktree.js';
import { daemonGit } from '../workers/daemon-git.js';
import { fixBrief, isLanded, landBranch } from './integrate.js';
import { isFrom } from '../memory/work-origin.js';
import { droppedLine, messageFor, type Worded } from './merge-way.js';
import { inCheckout } from './results.js';

/** The states a goal reasons about, in one place: a task is finished, or it is still in play (R7). */
export const DONE_STATES: ReadonlySet<string> = new Set(['done', 'merged']);
export const FAILED_STATES: ReadonlySet<string> = new Set(['failed', 'blocked']);
export const TERMINAL: ReadonlySet<string> = new Set([...DONE_STATES, ...FAILED_STATES]);

export const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)}…`);

/** Text as one line a row has room for: its whitespace folded to single spaces, then clipped. */
export const lineOf = (text: string, max: number): string => clip(text.replace(/\s+/gu, ' ').trim(), max);

/** What the task was asked for, constraints included: a fix task that inherits the branch must inherit the
 *  limits it was built under, or the fix is free to break what the original was forbidden to touch (A4).
 *  `landingMessage` stays above it — a commit subject is a headline, and rightly one line. */
const askedOf = (row: TaskRow): string => {
  const { task, constraints } = parseBriefLine(row.brief);
  return constraints.length === 0 ? task : `${task} (${constraints.join(' · ')})`;
};

/** **Whether a task is the repair its goal filed for a conflict**: the landing's own record says so (`fixed`, below), kept
 *  under the work it lands, which the repair waits on. Never its words: a request that quotes them (#3545, #4102) is
 *  ordinary work, and so is one no record names. */
export const recordedRepair = (store: Pick<Store, 'events'>, row: Pick<TaskRow, 'id' | 'goalId' | 'dependsOn'>): boolean =>
  row.goalId !== null && idsOf(row.dependsOn).some((work) => {
    const said = store.events(work, Number.MAX_SAFE_INTEGER, ['goal.landed']);
    return said.ok && said.value.some((e) => e.type === 'goal.landed' && e.goalId === row.goalId && e.fixTaskId === row.id);
  });

export type LandingOptions = {
  readonly bus: EventBus;
  readonly rowsOf: (goalId: string) => readonly TaskRow[];
  /** The task's state as the goal sees it: the board row, or what the bus already said about it. */
  readonly stateOf: (row: TaskRow) => string;
  readonly fileTask: (goalId: string, brief: string, mode: Mode, fixes: { readonly of: string; readonly files: readonly string[] }) => Result<string, string>;
  /** A landing's message as it goes in, Briefy's co-author line too where it may (`credit.ts creditedWhereTaken`), and
   *  why that line was left out — '' where it was not. */
  readonly credit: (message: string) => Promise<{ readonly message: string; readonly omitted: string }>;
  /** What a landing of several commits is titled (`ui/work-title.ts landingTitleOf`). */
  readonly titleOf: (row: TaskRow) => string;
  /** That message as the repo's commit-msg hook takes it, in short where it refuses the whole (`merge-way.ts worded`, a
   *  task merge's own): the goal's merge runs no hook of the repo's (`landBranch`), so a brief's words went in unasked
   *  (task #319's landing quoted a vendor's name). `from..branch` are the commits read for the IDs a short form cites. */
  readonly worded: (message: string, at: { readonly from: string; readonly branch: string }) => Promise<Result<Worded, { readonly said: string }>>;
  /** The branch a goal lands on (`lands-on.ts landingNow`): what its "update from" fix merges in is no task's work, so it
   *  never titles a landing (`merge-way.ts messageFor`, its `beyond`). It is where the goal would land now, not
   *  necessarily the branch the fix merged in; '' — a checkout on no branch — leaves nothing more out. */
  readonly landsOn?: () => Promise<string>;
  /** Nobody is asked here (`never.ts nobodyAskedFor`): a fix that conflicts in turn is fixed once more before it is anyone's. */
  readonly alone?: () => boolean;
  /** The user let this task go (`memory/removed.ts letGoOf`), or that could not be read: nothing lands it, nor its fix. */
  readonly letGo: (taskId: string) => boolean;
};

export type Landing = {
  /** Land every finished branch that is not in the goal branch yet; a conflict becomes one fix task. */
  readonly land: (goalId: string, goal: Worktree) => Promise<void>;
  /** Whether `land` has a branch to try, read at `at`: any checkout of the repo, whose refs say what is on the goal's
   *  branch — the goal's own folder may be gone (`goal-folder.ts`). */
  readonly due: (goalId: string, at: Worktree) => Promise<boolean>;
  /** Which tasks are on the goal branch — directly, or carried in by the fix task that owns their conflict. */
  readonly integratedIds: (goalId: string, goal: Worktree | null) => Promise<ReadonlySet<string>>;
  /** Finished work that never made it in: what the developer has to land by hand. */
  readonly notIntegrated: (goalId: string, goal: Worktree) => Promise<readonly string[]>;
  /** The fixes still working that this task's work reaches the goal branch by: its own conflict's, or the one on its
   *  files that its landing waits its turn behind. */
  readonly openFixes: (rows: readonly TaskRow[], taskId: string) => readonly TaskRow[];
  /** Its work will never arrive on its own: the landing was concluded and no fix is coming (R20 review: this must
   *  be answerable from the board, not only from memory, or a restart leaves dependents waiting for ever). */
  readonly stuck: (rows: readonly TaskRow[], dep: TaskRow) => boolean;
};

export const createLanding = (o: LandingOptions): Landing => {
  const eligible = (row: TaskRow): boolean =>
    row.mode !== 'review' && DONE_STATES.has(o.stateOf(row)) && !o.letGo(row.id) && !(isFrom(row, 'merge-fix') && o.letGo(row.origin?.ref ?? ''));
  // Branches this process has tried to land: until a landing is concluded, "not on the branch" means "wait".
  const attempted = new Set<string>();
  // Goals whose landings already said Briefy's co-author line was left out of them.
  const uncredited = new Set<string>();

  // A conflict that waits for an open fix on its files, said once for each such fix.
  const waitingOn = new Set<string>();
  /** Each landing that waits its turn behind a fix, until it is tried again: not concluded (g228, 2026-10-30). */
  const behindFix = new Map<string, string>();
  /** A fix still open on the goal whose conflicting paths, kept as it was filed, meet `files`. */
  const openFixOn = (rows: readonly TaskRow[], files: readonly string[]): TaskRow | undefined =>
    rows.find((r) => isFrom(r, 'merge-fix') && !TERMINAL.has(o.stateOf(r)) && r.origin?.facts?.files?.some((p) => files.includes(p)) === true);
  const fixesFor = (rows: readonly TaskRow[], taskId: string): readonly TaskRow[] => rows.filter((r) => isFrom(r, 'merge-fix') && idsOf(r.dependsOn).includes(taskId));
  const openFixes = (rows: readonly TaskRow[], taskId: string): readonly TaskRow[] =>
    [...fixesFor(rows, taskId), ...rows.filter((r) => r.id === behindFix.get(taskId))].filter((r) => !TERMINAL.has(o.stateOf(r)));
  const fixPending = (rows: readonly TaskRow[], taskId: string): boolean => fixesFor(rows, taskId).some((r) => !TERMINAL.has(o.stateOf(r)));
  /** A conflict already has an owner: whether that fix task is working, done or failed, this branch is its job. */
  const fixOwned = (rows: readonly TaskRow[], taskId: string): boolean => fixesFor(rows, taskId).length > 0;
  const fixDone = (rows: readonly TaskRow[], taskId: string): boolean => fixesFor(rows, taskId).some((r) => TERMINAL.has(o.stateOf(r)));

  /** **A fix carries a row's work only up to the tip it brought in** (#2859, g217, 2026-10-29): resumed after the fix of its
   *  first conflict had landed, its next commits sat on its branch all day, counted integrated through that fix and
   *  never tried — the goal checked old code five times. True where `fixBranch` holds `branch`'s tip. */
  const carries = async (goal: Worktree, fixBranch: string, branch: string): Promise<boolean> => branch === '' || (await inCheckout(goal.path, ['merge-base', '--is-ancestor', branch, fixBranch])).ok;
  const integrated = async (goal: Worktree, rows: readonly TaskRow[], row: TaskRow): Promise<boolean> => {
    const branch = row.branch ?? '';
    if (branch !== '' && (await isLanded(goal, branch))) return true;
    for (const fix of fixesFor(rows, row.id)) {
      const fixBranch = fix.branch ?? '';
      if (DONE_STATES.has(o.stateOf(fix)) && fixBranch !== '' && (await isLanded(goal, fixBranch)) && (await carries(goal, fixBranch, branch))) return true;
    }
    return false;
  };
  /** A fix owns a row's landing while it works, or while its branch carries the row's tip; commits past it are the row's. */
  const fixHolds = async (goal: Worktree, rows: readonly TaskRow[], row: TaskRow): Promise<boolean> => {
    if (fixPending(rows, row.id)) return true;
    for (const fix of fixesFor(rows, row.id)) if ((fix.branch ?? '') !== '' && (await carries(goal, fix.branch ?? '', row.branch ?? ''))) return true;
    return false;
  };

  /** Once a goal has said Briefy's co-author line was left out, its other landings go in without it, unasked about it: the
   *  goal's card says it once (the review of task #269), not once a task. Each landing's message still meets the hook
   *  (`worded`). */
  const said = async (goalId: string, message: string): Promise<{ readonly message: string; readonly omitted: string }> => {
    if (uncredited.has(goalId)) return { message, omitted: '' };
    return o.credit(message);
  };

  const landOne = async (goalId: string, goal: Worktree, row: TaskRow & { readonly branch: string }): Promise<void> => {
    attempted.add(row.id);
    behindFix.delete(row.id);
    const credited = await said(goalId, await messageFor((args) => daemonGit(goal.path, args), row, goal.branch, { beyond: await o.landsOn?.(), merging: true, title: () => o.titleOf(row) }));
    const asked = await o.worded(credited.message, { from: goal.branch, branch: row.branch });
    const landed = asked.ok ? await landBranch(goal, row.branch, asked.value.message) : err(asked.error.said);
    if (!landed.ok) {
      o.bus.emit({ type: 'goal.landed', goalId, taskId: row.id, outcome: 'conflict', detail: landed.error, fixTaskId: '' });
      return;
    }
    if (landed.value.kind === 'landed') {
      if (!(await isLanded(goal, row.branch))) {
        o.bus.emit({ type: 'goal.landed', goalId, taskId: row.id, outcome: 'conflict', detail: `the goal branch ${goal.branch} does not hold ${row.branch}; landing was not recorded`, fixTaskId: '' });
        return;
      }
      // Remembered only once it is said: a landing that conflicted said nothing of it, so the next one still asks.
      if (credited.omitted !== '') uncredited.add(goalId);
      const detail = [goal.branch, credited.omitted, asked.ok ? droppedLine(asked.value) : ''].filter((part) => part !== '').join(', ');
      o.bus.emit({ type: 'goal.landed', goalId, taskId: row.id, outcome: 'landed', detail, fixTaskId: '' });
      return;
    }
    if (!waitedFor(goalId, row, landed.value.files)) fixed(goalId, row, landed.value.files);
  };

  /** One fix loop, never a chain: a conflict that a fix task already owns, or a fix task that conflicts in turn, is the
   *  developer's to resolve (R21, E29 caught the duplicate) — with nobody to ask, after one more fix of that fix. */
  const owns = (goalId: string, row: TaskRow): boolean => isFrom(row, 'merge-fix') || fixOwned(o.rowsOf(goalId), row.id);
  const fixAgain = (goalId: string, row: TaskRow): boolean => o.alone?.() === true && isFrom(row, 'merge-fix') && !fixOwned(o.rowsOf(goalId), row.id) && !o.rowsOf(goalId).some((r) => idsOf(row.dependsOn).includes(r.id) && isFrom(r, 'merge-fix'));
  /** …and never two at once on the same files: each would start from the tip the other moves (g166, 2026-10-28: three
   *  fixes of soak.ts from one tip, and the first to land left the others conflicting for good). This one waits, said
   *  once, and the next landing tries it again on the tip that fix leaves. True where it waits. */
  const waitedFor = (goalId: string, row: TaskRow, files: readonly string[]): boolean => {
    const busy = owns(goalId, row) ? undefined : openFixOn(o.rowsOf(goalId), files);
    if (busy === undefined) return false;
    if (!waitingOn.has(`${row.id}:${busy.id}`)) o.bus.emit({ type: 'goal.landed', goalId, taskId: row.id, outcome: 'conflict', detail: `${files.join(', ')} — waits for fix #${busy.id} on the same files, then lands on the tip it leaves`, fixTaskId: '' });
    waitingOn.add(`${row.id}:${busy.id}`);
    behindFix.set(row.id, busy.id);
    return true;
  };
  const fixed = (goalId: string, row: TaskRow & { readonly branch: string }, files: readonly string[]): void => {
    const again = fixAgain(goalId, row), intent = again ? `${askedOf(row)} (that fix conflicted in turn with the goal branch; this is its one retry)` : askedOf(row);
    const filed = owns(goalId, row) && !again ? null : o.fileTask(goalId, fixBrief({ goalId, taskId: row.id, branch: row.branch, files, intent, was: row.brief }), 'implement', { of: row.id, files });
    // A fix refused (a goal dropped mid-landing, `goals.ts fileTask`) says why no fix is coming.
    o.bus.emit({ type: 'goal.landed', goalId, taskId: row.id, outcome: 'conflict', detail: filed?.ok === false ? `${files.join(', ')} — no fix filed: ${filed.error}` : files.join(', '), fixTaskId: filed?.ok === true ? filed.value : '' });
  };

  /** Whether a finished row's branch is to be tried. Already in is silent; a branch whose conflict a fix task owns is
   *  that task's business while the fix carries its tip — trying it again would only conflict again (E29 caught that) —
   *  but commits made after it are tried. */
  const toTry = async (goalId: string, goal: Worktree, row: TaskRow): Promise<boolean> => {
    const branch = row.branch ?? '';
    return branch !== '' && !(await isLanded(goal, branch)) && !(await fixHolds(goal, o.rowsOf(goalId), row));
  };

  const land = async (goalId: string, goal: Worktree): Promise<void> => {
    // A review changes nothing by contract, so its branch is not work to land — and landing it would conflict
    // with the branch it was cut from and file a fix task for nothing (R20 review).
    for (const row of o.rowsOf(goalId).filter(eligible)) {
      if (await toTry(goalId, goal, row)) await landOne(goalId, goal, { ...row, branch: row.branch ?? '' });
    }
  };

  const due = async (goalId: string, at: Worktree): Promise<boolean> => {
    for (const row of o.rowsOf(goalId).filter(eligible)) if (await toTry(goalId, at, row)) return true;
    return false;
  };

  const integratedIds = async (goalId: string, goal: Worktree | null): Promise<ReadonlySet<string>> => {
    const rows = o.rowsOf(goalId);
    if (goal === null) return new Set(rows.map((r) => r.id));
    const out = new Set<string>();
    for (const row of rows) if (await integrated(goal, rows, row)) out.add(row.id);
    return out;
  };

  return {
    land,
    due,
    integratedIds,
    notIntegrated: async (goalId, goal) => {
      const rows = o.rowsOf(goalId);
      const out: string[] = [];
      // A review's branch is the checkout it read, never work to land (`land`): it is no unlanded work of the goal's.
      for (const row of rows.filter(eligible)) {
        if (!(await integrated(goal, rows, row))) out.push(`#${row.id} (${row.branch ?? 'no branch'})`);
      }
      return out;
    },
    openFixes,
    stuck: (rows, dep) => !behindFix.has(dep.id) && (attempted.has(dep.id) || fixDone(rows, dep.id)) && !fixPending(rows, dep.id),
  };
};

/** Task ids a row waits for, as stored (a JSON array). */
export const idsOf = (json: string | null): readonly string[] => {
  if (json === null) return [];
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed.map(String) : [];
};
