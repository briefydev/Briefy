// **The front wakes when something lands.** Every landing on this repo's bus becomes a turn nobody typed: the daemon hands
// the front one line of news, and the front reports first and unasked. A landing while a turn is running waits, and lands
// with whatever else landed.
//
// **One voice for what happens.** This line is the chat's voice for a landing; `ui/screens/news-said.ts` hides any row it
// repeats. Three rules keep it so:
//   1. A part that decides sends a typed event, never a sentence that says again what another event said.
//   2. A command's later answer says nothing where the work's own event already spoke.
//   3. The chips (`ui/offer.ts`) and the news read the same typed fields and the same word builders (`core/words.ts`).
import { NOT_STARTED } from '../core/board.js';
import { BY_YOU } from '../tools/types.js';
import { FRONT } from '../core/budgets.js';
import { PICTURE_ENDS } from '../core/files.js';
import { goalDropState, goalOutcome, goalTally, type EventBus, type NewsAbout, type Stamped } from '../core/events.js';
import { pausedLine, FRONT_ONLY, heldMerge, liftSaid, plural, endedEmpty, notesSaid, OWN_SESSION, redAsBefore, STOPPED_BY_BRIEFY, stoppedBy, stoppedByYou, stopResumes, unaskedSaid } from '../core/words.js'; import { submodulesNote } from '../core/submodules.js';
export { shownNews } from '../core/words.js';
import { UNGATED_HERE } from '../core/prefer.js';
import { waitShort } from './goal-block.js';
import { isGoalId } from '../core/goal.js';
import { saysUngated, verdictGate } from './nothing-ran.js';
import { timedOutOnly } from './verify-scope.js';
import { EVENT_PREFIX, type Act } from './front-state.js';
import { clip } from './landing.js';
import { blockingOf, mustFixLine } from './severity.js';
import { couldNotRead } from './reviewed.js';
import { STARTUP_HOLD } from './silence.js';
import { onRow } from './stuck.js';

const SUMMARY_CHARS = 200;
/** A failure's reason, said whole up to here, then `… /report N has the rest` (`wholeWhy`). */
const WHY_CHARS = 1500;
/** The user's own words for a goal, as the news carries them: a goal line and its feedback rounds, not a document. */
const WORDS_CHARS = 1200;
/** A goal's open review findings, as the front is told them (`leftOpen`): ten long ones whole, then cut. */
const NOTES_CHARS = 4000;
/** One event by its name. Read here, never written: the runner alone says a task is done (`grading.test.ts`). */
type Of<K extends Stamped['type']> = Extract<Stamped, { readonly type: K }>;
/** What each task's newest verdict says beside `done`, by task id. */
type Gate = { readonly said: string; readonly holds: boolean };
type Gates = ReadonlyMap<string, Gate>;
/** Where a piece of work stands as a line of it is said: the goal it lands with, or null, and whose its landing is:
 *  yours, Briefy's or, once merged or gone on, nobody's. `resumes`: it ended short and `/resume` takes it up. */
type Stands = (id: string) => { readonly goal: string | null; readonly landing: 'yours' | 'briefy' | 'none'; readonly resumes: boolean };
/** The next step finished work has, off where it stands: never a merge of what is merged, or is being merged. */
const landsNext = (id: string, stands: Stands, yours: string, lead = ''): string => (yours === '' ? '' : { yours, briefy: `${lead}Briefy lands it next, or says why not`, none: '' }[stands(id).landing]);
/** Work its verdict holds is the person's to land, never Briefy's next, and `/merge` checks it again (`disposition.ts gateHold`). */
const heldStands = (stands: Stands, gate: Gate | undefined): Stands => (gate?.holds === true ? (id) => ({ ...stands(id), landing: stands(id).landing === 'none' ? 'none' : 'yours' }) : stands);
const heldNext = (id: string, gate: Gate | undefined, plain: string): string => (plain === '' || gate?.holds !== true ? plain : ` · ${heldMerge(id)}`);
/** **A picture the line carried is said as a picture** (the phone, 2026-11-25): a sent one is named by its Mac path
 *  (`sent-pictures.ts`), which the goal's news quoted as the user's words; a file of the repo, by its own path, stays. */
const PICTURE_PATH = new RegExp(String.raw`(^|\s)@\/\S+${PICTURE_ENDS}(?=\s|$)`, 'giu');
const ownWords = (words: string): string => clip(oneLine(words).replace(PICTURE_PATH, '$1(a picture)'), WORDS_CHARS);
/** A task's row as the wake reads it: its goal, its mode and what it last said; null where it has none. */
type TaskOf = (taskId: string) => { readonly goalId: string | null; readonly mode: string; readonly lastAction?: string } | null;
type Standing = { readonly state: string; readonly goalId?: string | null; readonly room?: string; readonly dismissedAt?: number; readonly summary?: string };
/** A review Briefy ended on a change with nothing to read left nothing to take up. */
const resumes = (row: Standing | undefined): boolean => row?.state === 'failed' && (row.room ?? '') === '' && (row.dismissedAt ?? 0) === 0 && !endedEmpty(row.summary ?? '');
/** Off a row, the dial and whether its goal is `shut` to work: only finished work lands, on full-auto by Briefy but for a room's, and no resume takes up a closed room or a removed row. */
export const standsOf = (row: Standing | undefined, { takes, shut }: { readonly takes: boolean; readonly shut?: boolean }): ReturnType<Stands> =>
  ({ goal: row?.goalId ?? null, landing: row !== undefined && row.state !== 'done' ? 'none' : takes && (row?.room ?? '') === '' ? 'briefy' : 'yours', resumes: shut !== true && resumes(row) });
const firstLine = (text: string): string => text.split('\n')[0] ?? '';
const head = (text: string): string => clip(firstLine(text), SUMMARY_CHARS);
/** Words of several lines on one: the front's own line of the news holds them whole (`FRONT_ONLY`). */
const oneLine = (text: string): string => text.split('\n').map((l) => l.trim()).filter((l) => l !== '').join(' · ');
/** **Why it failed, whole**: the chat wraps a notice to its pane (`news-said.ts noticeRows`), so the reason's first
 *  line goes whole and the screen's width decides where it breaks, never a count of characters ending in `…` on every
 *  screen. */
const wholeWhy = (text: string, id: string): string => {
  const line = firstLine(text).trim();
  return line.length <= WHY_CHARS ? line : `${line.slice(0, WHY_CHARS)}… /report ${id} has the rest`;
};

/** **A finish no check ran is not news of a pass**: its row said `ungated`, and the front, told only "done", reported done.
 *  Nor is one taken over red checks. `gates`: what each task's newest verdict says beside `done` (`createWake` keeps them,
 *  `nothing-ran.ts verdictGate`), and whether it holds the work; a run past its time alone is Briefy's to land, or its hold says why. */
const doneLine = (e: Of<'task.done'>, gates: Gates, stands: Stands): string | null => {
  // A review speaks through `task.reviewed`; its own done line would be the same news twice.
  if (e.reviewOf !== null) return null;
  const said = gates.get(e.taskId);
  const gate = said === undefined ? '' : ` · ${said.said}`;
  // A goal's task lands with its goal, never by itself (2026-10-27: "/merge 2188" offered one piece of g176). The news says
  // the title, the result and the next command (walk 3, 2026-11-28: "show only whats needed"); the branch, and the goal it
  // lands with, go on the front's own line, never drawn (`words.ts FRONT_ONLY`).
  const goal = stands(e.taskId).goal;
  const lands = e.branch === '' || goal !== null || e.changed === 0 ? '' : ` · /merge ${e.taskId} lands it, /drop ${e.taskId} discards it`;
  const known = e.branch === '' ? '' : `\n${FRONT_ONLY}its branch is ${e.branch}${goal === null ? '' : `; it lands with goal ${goal}`}`;
  return `task #${e.taskId} done — ${head(e.summary)}${gate}${landsNext(e.taskId, heldStands(stands, said), heldNext(e.taskId, said, lands), ' · ')} · /report ${e.taskId} has the details${known === '' || e.changed === 0 ? known : `${known}; the branch goes once it lands`}`;
};

/** A stop you made is said as yours, never as a failure. How it is taken up again is the front's own line, never drawn. */
const failedLine = (e: Of<'task.failed'>, stands: Stands): string | null => {
  const by = stoppedBy(e.message);
  if (by !== null) return e.message.startsWith(STOPPED_BY_BRIEFY) ? null : `task #${e.taskId} stopped ${head(by)}${stands(e.taskId).resumes ? `\n${FRONT_ONLY}${stopResumes(e.taskId)} from where it stopped, when the user asks for it` : ''}`;
  const message = e.message.replace(`; ${STARTUP_HOLD}`, '');
  const hold = message === e.message ? '' : `${STARTUP_HOLD}; `;
  return `task #${e.taskId} failed — ${wholeWhy(`${hold}${message}`, e.taskId)}${e.message.startsWith('killed') ? '' : ` · /resume ${e.taskId} tries again from its checkpoint`}`;
};

/** It names the command that reads what landed: named none, the front made one up — "check it out … via act diff 1",
 *  its own tool's name, on the first run (2026-09-30). A merge that lists no files says nothing of them (task row 62,
 *  2026-10-04): GitHub's merge of a PR is one (`pr-watch.ts landed` has no checkout to list), and "nothing to list"
 *  sent the model off to explain it — "merged into main via PR #4". The PR's own words are on its row (`sayPr`). */
const mergedLine = (e: Of<'task.merged'>): string => `${mergedSaid(e)}${e.branch === '' ? '' : `\n${FRONT_ONLY}its branch ${e.branch} goes with the merge: read the work on ${e.into ?? 'the branch it landed on'}, or with /diff ${e.taskId}`}`;
const mergedSaid = (e: Of<'task.merged'>): string => `task #${e.taskId} merged${e.auto ? ' by Briefy' : ''}${e.files.length === 0 ? '' : ` — ${String(e.files.length)} file${e.files.length === 1 ? '' : 's'} landed ${e.into === undefined ? 'in the checkout' : `on ${e.into}`}`}${e.note === undefined ? '' : ` · note: ${e.note}`}${submodulesNote(e.submodules)} · /report ${e.taskId} has the details`;

/** What a goal ended with open: the count drawn, its reviews' findings whole on the front's own line for it to judge (`routine`). */
const leftOpen = (e: Of<'goal.done'>): string => (e.open === undefined || e.open.length === 0 ? '' : ` · its reviews left ${plural(e.open.length, 'finding')} open\n${FRONT_ONLY}those findings, each in full at /report <task>: ${clip(e.open.join(' · '), NOTES_CHARS)}`);
/** The checkout is named only where Briefy made the merge commit there: a PR GitHub merged landed nothing in it. */
const goalMergedLine = (e: Of<'goal.merged'>): string => `goal ${e.goalId} merged${e.into === undefined ? '' : ` into ${e.into}`}${e.sha === undefined || e.sha === '' ? '' : ' — it landed in the checkout'}${e.note === undefined ? '' : ` · note: ${e.note}`}${submodulesNote(e.submodules)}`;

/** **Never "clean" while one stands**: the count in the one vocabulary every screen uses, and the command that reads them,
 *  so the front's next sentence can offer that. Never "no must-fix" of a change its reviewer could not read. */
const reviewedLine = (e: Of<'task.reviewed'>): string => {
  const blocking = blockingOf(e), notes = notesSaid(e, blocking), first = unaskedSaid(e.findings, e.taskId), lead = first === '' ? '' : `${first} · `;
  const unread = e.unread === undefined ? '' : `#${e.taskId} is ${couldNotRead(e.unread)}`, of = `${unread === '' ? '' : `${unread} · `}review of #${e.taskId}`;
  return blocking === 0
    ? `${unread === '' ? `${of}: ${lead}no must-fix` : `${unread}${first === '' ? '' : ` · ${first}`}`}${notes} — /report ${e.taskId} has the details`
    : `${of}: ${lead}${mustFixLine(blocking)} — /review ${e.taskId} reads them${e.inSession === true ? ` · ${OWN_SESSION}` : e.fixTaskId === '' ? '' : ` · fix task #${e.fixTaskId} filed`}`;
};

/** A park says why and waits on a person; the gate's own waits (a queue position) are not news.
 *
 *  **A hold is news** (2026-09-22 drive, row 5): the disposition decided not to land your work, or the loop ran
 *  out under full-auto, and the front — the only channel — was never told, so it could offer none of the commands
 *  the line already names. The id leads and the detail never repeats it (`disposition.ts`); a goal's hold rides the
 *  same field (`dispose-goal.ts`) and is said as a goal's other news is, `goal g1 not taken — …` — it read `#g1:` (the
 *  repeat walk, 2026-11-28), and the room hides its own row of the hold under it (`ui/screens/news-said.ts`). Its
 *  commands close the line, so it goes whole like a failure's reason: cut at a summary's length, a waived review's word
 *  lost `/merge N` in mid-word. */
const alertLine = (e: Of<'task.alert'>): string | null => {
  if (e.kind === 'no-take') return e.taskId === '' ? e.detail : `${isGoalId(e.taskId) ? `goal ${e.taskId}` : `#${e.taskId}:`} ${wholeWhy(e.detail, e.taskId)}`;
  return e.kind === 'no-start' && e.why !== undefined ? `task #${e.taskId} is ${NOT_STARTED}${parkedWhy(e.why)}` : null;
};

/** Why a park waits, said once (row 41): a park's own words open with `NOT_STARTED`, and the event turn read "task #N
 *  is not started — not started — .briefy.json doesn't read…". */
const parkedWhy = (why: string): string => head(why.startsWith(NOT_STARTED) ? why.slice(NOT_STARTED.length) : why);

/** The task landings, each the line the front is woken with. An event not read here is not news. A pause's lift ends
 *  in "carries on" only where it is a resume. Your own pause is no news (walk 8): its row says it, and news outlives it. */
const taskLine = (e: Stamped, gates: Gates, stands: Stands): string | null => {
  if (e.type === 'task.done') return doneLine(e, gates, stands);
  if (e.type === 'task.failed') return failedLine(e, stands);
  if (e.type === 'task.paused') return e.why === BY_YOU ? null : `task #${e.taskId} ${pausedLine(e.why, liftSaid(e.lift))}`;
  if (e.type === 'task.merged') return mergedLine(e);
  if (e.type === 'task.reviewed') return reviewedLine(e);
  if (e.type === 'task.review-accepted') return e.noted === undefined ? `owner accepted ${mustFixLine(e.findings.length)} on #${e.taskId}; follow-up tasks ${e.followups} — the review findings remain open there` : `#${e.taskId}: ${e.noted}`;
  return e.type === 'task.alert' ? alertLine(e) : null;
};

const interruption = (e: Extract<Stamped, { type: 'goal.dropped' }>): string => { const state = goalDropState(e); return `goal ${e.goalId} ${state === 'awaiting' ? 'waits' : state} — ${head(e.reason)}`; };

/** A question nobody but Briefy's safe line answered: a chat not asked it yet may still say better. */
const answeredLine = (e: Extract<Stamped, { type: 'task.answered' }>): string | null => (e.from === 'supervisor' && e.taskId !== '' && e.chatAsked !== true ? `#${e.taskId} asked “${e.question}” and got Briefy's safe line, with nobody to ask — /tell ${e.taskId} <answer> answers it from what you know` : null);

/** What one event says, in the words the front is woken with — or nothing, for an event that is not a landing.
 *  Each line names the next step in the product's own commands, so the front can offer it in the same breath. */
export const wakeLine = (e: Stamped, gates: Gates = new Map(), stands: Stands = () => standsOf(undefined, { takes: false })): string | null => {
  // A goal done says its tally and two commands, never its summary: every task's own, said as each landed, read as noise
  // glued in one paragraph (the first-time walk, 2026-11-28). Failed, its why first (task row 102: cut off, the chat named
  // a cause of its own). Merged, it is said once: the `/merge` that asked for it says nothing more (`endedNews`).
  if (e.type === 'goal.done') return goalOutcome(e) === 'done' ? goalDoneLine(e, stands) : goalMissedLine(e);
  if (e.type === 'goal.merged') return goalMergedLine(e);
  if (e.type === 'goal.dropped') return interruption(e);
  if (e.type === 'goal.waiting') return waitingLine(e);
  if (e.type === 'task.answered') return answeredLine(e);
  return taskLine(e, gates, stands);
};
/** Not met with nothing failed (completion's parts check, every part let go) is said so, never as a failure. */
const goalMissedLine = (e: Of<'goal.done'>): string =>
  `goal ${e.goalId} ${e.failed === 0 ? `not met — ${wholeWhy(e.summary, e.goalId)} · ${goalTally(e)} — /report ${e.goalId}` : `failed — ${wholeWhy(e.summary, e.goalId)} · ${goalTally(e)}`}${leftOpen(e)}`;
const goalDoneLine = (e: Of<'goal.done'>, stands: Stands): string => `goal ${e.goalId} done · ${goalTally(e)} — ${[landsNext(e.goalId, stands, `/merge ${e.goalId} lands it`), `/diff ${e.goalId} reads it`].filter((part) => part !== '').join(', ')}${leftOpen(e)}`;
/** A goal's wait. The user's own words ride along for the front (plan step 3): a side of a conflict they never wrote is
 *  Briefy's to settle. On a line of the front's own, never drawn (`words.ts FRONT_ONLY`). */
const waitingLine = (e: Of<'goal.waiting'>): string =>
  `goal ${e.goalId} ${waitShort(e.reason) ?? `waits${e.taskId === '' ? '' : ` on #${e.taskId}`} — ${head(e.reason)}`}\n${FRONT_ONLY}${e.words === '' ? 'nobody typed this goal: every line of it is Briefy’s' : `the user's own words for it: “${ownWords(e.words)}”`}`;

/** **Routine news needs no model** (measured over a real week: 69 event turns went to a model for ~78
 *  output tokens each, p50 3.6 s, a third of the front's turns, and 12 of the 14 read only re-worded the line). News of a
 *  landing that went as meant — done, merged, paused, reviewed with no must-fix, a goal done with nothing failed — is
 *  said as it landed, free, and the model reads it beside its next call's answer or in the next typed turn. What wants judgment — a failure, a
 *  hold, a park, a must-fix, a goal dropped, failed or with review findings left open, a race — goes to the model. Read
 *  off the event, never off the words: the line is for a reader, the event is the fact. */
const SAID_AS_IS: ReadonlySet<string> = new Set(['task.done', 'task.merged', 'goal.merged', 'task.paused', 'task.review-accepted']);
const routine = (e: Stamped): boolean => {
  if (e.type === 'task.reviewed') return blockingOf(e) === 0;
  // A stop you made is news you made: said as it landed, no model on it (task row 113).
  if (e.type === 'task.failed') return stoppedByYou(e.message);
  return e.type === 'goal.done' ? goalOutcome(e) === 'done' && (e.open ?? []).length === 0 : SAID_AS_IS.has(e.type);
};

/** One line of the front's news, made as it is said — work moves on while its line waits — and whether it is routine (`routine`). */
type News = { readonly line: () => string; readonly routine: boolean; readonly about: readonly NewsAbout[]; /** The chat's own call that did it. */ readonly by?: Act | undefined };
/** …and as it was said. */
export type SaidNews = Omit<News, 'line'> & { readonly line: string };

/** What a line of news is about, off its event: the task or the goal it names, and whether the work failed. */
const aboutOf = (e: Stamped): NewsAbout => ({ ...(e.type.startsWith('task.') && 'taskId' in e && typeof e.taskId === 'string' ? { taskId: e.taskId } : {}), ...(e.type.startsWith('goal.') && 'goalId' in e && typeof e.goalId === 'string' ? { goalId: e.goalId } : {}), ...(e.type === 'task.failed' || (e.type === 'goal.done' && goalOutcome(e) === 'failed') ? { failed: true as const } : {}) });

/** A verdict, kept for the finish it lets through: one that ran no check, or the judge took over red, is said done. */
const heardVerdict = (gates: Map<string, Gate>, e: Of<'task.verified'>): void => {
  const gate = verdictGate(e);
  if (gate === null) gates.delete(e.taskId);
  else gates.set(e.taskId, { said: e.firstUngated === true ? `${gate} · ${UNGATED_HERE}` : gate, holds: !saysUngated(gate) && !timedOutOnly(e.checks) });
};
/** **What the take and the publication said after the verdict**: a red already red on the base is still red, as before
 *  (`recourse.ts answered`), and Briefy's word on the pull request (`lands-on.ts sayPublished`) rides the done line. */
const heardAfter = (gates: Map<string, Gate>, e: Stamped): void => {
  if (e.type === 'task.alert' && e.onBase !== undefined) gates.set(e.taskId, { said: redAsBefore(e.onBase), holds: true });
  if (e.type === 'task.landing' && e.published !== undefined) gates.set(e.taskId, { said: [gates.get(e.taskId)?.said, e.published].filter((part) => part !== undefined).join(' · '), holds: gates.get(e.taskId)?.holds === true });
};

export type Wake = { readonly stop: () => void };

/** `push` runs one turn on the front with the lines as its input and resolves when it is over; the wake never
 *  runs two at once, and lines that land during one wait for it. `routine`: every line of the batch is, so the front
 *  says it without its model (`routine`); one line that is not sends the whole batch to the model. */
export type WakeOptions = { readonly bus: EventBus; readonly push: (input: string, routine: boolean, news: readonly NewsAbout[], /** The same, line by line. */ each: readonly SaidNews[]) => Promise<void>; readonly taskOf?: TaskOf; readonly stands?: Stands; /** The chat's call an event says the doing of (`front-told.ts`). */ readonly by?: (e: Stamped) => Act | undefined };

/** A race's news: while it runs its rooms' checks and reviews are not news and no merge is offered (2026-09-30: "merge it
 *  with /merge 5" over a room still racing); as it settles, the winner. */
const racing = (): { readonly heard: (e: Stamped) => string | null | undefined } => {
  const held = new Set<string>();
  return {
    heard: (e) => {
      if (e.type === 'room.race') {
        // A race settles inside the dispatch of its last room's review, which reaches this after the settling: its
        // rooms are let go once that dispatch is over (live, 2026-09-30: the loser's review came with the result).
        for (const taskId of e.taskIds) if (e.line === '') held.add(taskId);
        else setImmediate(() => held.delete(taskId));
        return e.line === '' ? null : `race ${e.race}: ${e.line}`;
      }
      return (e.type === 'task.reviewed' || e.type === 'task.done') && held.has(e.taskId) ? null : undefined;
    },
  };
};

/** A task's done news waits for its review, and the two land as one report. Every road a review takes ends in a verdict, a
 *  review waived or off, or a word on the row that there is none (`review.ts routeDone`) — or a hold on the row, as a leg
 *  that changed nothing ends with what its review found still standing (`review-size.ts standsUnchanged`). One that never
 *  ends lets the news go after `FRONT.reviewHoldMs`. **Only work a review reads waits, and never past its goal**: a goal's
 *  final check is a review itself, and a review's own done is not held; a goal that ends lets its steps' held news go just
 *  before its own line, and one merged drops what is still held: news of a step is never said after its goal landed. */
const reviewing = (late: (news: News) => void, taskOf: TaskOf): { readonly heard: (e: Stamped, news: News | null) => News | null } => {
  const held = new Map<string, { readonly news: News; readonly timer: ReturnType<typeof setTimeout> }>();
  const letGo = (taskId: string): News | null => {
    const h = held.get(taskId);
    if (h === undefined) return null;
    clearTimeout(h.timer);
    held.delete(taskId);
    return h.news;
  };
  // A word said only to the room — the review's size as it starts — is no ending: only one its row carries (`stuck.ts`).
  const ended = (e: Stamped): e is Of<'task.reviewed' | 'task.unreviewed' | 'task.alert'> => e.type === 'task.reviewed' || e.type === 'task.unreviewed' || (e.type === 'task.alert' && (e.kind === 'no-take' || onRow(e, taskOf(e.taskId)?.lastAction)));
  const stepsOf = (goalId: string): readonly News[] => [...held.keys()].filter((id) => taskOf(id)?.goalId === goalId).flatMap((id) => letGo(id) ?? []);
  /** A done waits for its review where it says something, left work on a branch, and is no review itself. */
  const waits = (e: Of<'task.done'>, news: News | null): news is News => news !== null && e.branch !== '' && taskOf(e.taskId)?.mode !== 'review';
  /** A goal's end lets its steps' held news go: before its own line where it ended, dropped where it was merged. */
  const goalEnded = (e: Of<'goal.merged' | 'goal.done' | 'goal.dropped'>, news: News | null): News | null => {
    const steps = stepsOf(e.goalId);
    if (e.type === 'goal.merged') return news;
    return [...steps, ...(news === null ? [] : [news])].reduce<News | null>((all, n) => (all === null ? n : joined(all, n)), null);
  };
  return {
    heard: (e, news) => {
      if (e.type === 'task.done' && waits(e, news)) {
        const timer = setTimeout(() => {
          const lost = letGo(e.taskId);
          if (lost !== null) late(lost);
        }, FRONT.reviewHoldMs);
        timer.unref();
        held.set(e.taskId, { news, timer });
        return null;
      }
      if (e.type === 'goal.merged' || e.type === 'goal.done' || e.type === 'goal.dropped') return goalEnded(e, news);
      const done = ended(e) ? letGo(e.taskId) : null;
      return done === null ? news : joined(done, news);
    },
  };
};

/** A done line and what ended its wait for the review, as one report: routine only where both are. */
const joined = (done: News, news: News | null): News => (news === null ? done : { line: () => `${done.line()}\n${news.line()}`, routine: done.routine && news.routine, about: [...done.about, ...news.about] });

/** What one event says, and whether it is routine. A race's own word (`raced`) is never: it settles who won. */
const newsOf = (e: Stamped, raced: string | null | undefined, gates: Gates, stands: Stands): News | null => {
  if (raced !== undefined) return raced === null ? null : { line: () => raced, routine: false, about: [aboutOf(e)] };
  const said = new Map(gates), line = wakeLine(e, said, stands);
  return line === null ? null : { line: () => wakeLine(e, said, stands) ?? line, routine: routine(e), about: [aboutOf(e)] };
};

export const createWake = (o: WakeOptions): Wake => {
  const waiting: News[] = [];
  const races = racing();
  let running = false;
  let stopped = false;
  const drain = async (): Promise<void> => {
    if (running || stopped || waiting.length === 0) return;
    running = true;
    const batch = waiting.splice(0);
    try {
      const each = batch.map((n): SaidNews => ({ ...n, line: n.line() }));
      await o.push(`${EVENT_PREFIX}${each.map((n) => n.line).join('\n')}`, each.every((n) => n.routine), each.flatMap((n) => n.about), each);
    } finally {
      running = false;
    }
    // What landed while the front was reporting is the next report.
    void drain();
  };
  const land = (news: News): void => {
    waiting.push(news);
    // Off this dispatch: a turn started inside another event's delivery would put its own events on the bus
    // before this one has finished being delivered (E42's bus probe counts exactly that).
    setImmediate(() => void drain());
  };
  const taskOf: TaskOf = o.taskOf ?? (() => null);
  const stands: Stands = o.stands ?? ((id) => ({ goal: taskOf(id)?.goalId ?? null, landing: 'yours', resumes: false }));
  const reviews = reviewing(land, taskOf);
  // A task's newest verdict comes before its finish; the finish is said once, and lets it go.
  const gates = new Map<string, Gate>();
  const off = o.bus.subscribe((e) => {
    if (e.type === 'task.verified') heardVerdict(gates, e);
    heardAfter(gates, e);
    const said = newsOf(e, races.heard(e), gates, stands);
    const news = reviews.heard(e, said === null ? null : { ...said, by: o.by?.(e) });
    if (e.type === 'task.done') gates.delete(e.taskId);
    if (news !== null) land(news);
  });
  return {
    stop: () => {
      stopped = true;
      off();
    },
  };
};
