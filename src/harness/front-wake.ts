// **The front wakes when something lands** (tasks 2026-09-17 row 1). Nothing fed `task.done`, `task.failed` or a
// report into the front session, so it said "#76 hasn't reported back" eighty seconds after #76 was done and never
// said #77 failed at all. Every landing on this repo's bus becomes a turn nobody typed: the daemon hands the
// front one line of news, and the front reports first and unasked — "#76 done: 6 local branches, no remotes —
// say `drop both` and I'll do it". A landing while a turn is running waits, and lands with whatever else landed.
//
// **One voice for what happens** (the sixth walk, 2026-11-29: ten chat lines said one thing twice, or disagreed).
// This line is the chat's voice for a landing; `ui/screens/news-said.ts` hides any row it repeats. Three rules keep it so:
//   1. A part that decides sends a typed event, never a sentence that says again what another event said.
//   2. A command's later answer says nothing where the work's own event already spoke.
//   3. The chips (`ui/offer.ts`) and the news read the same typed fields and the same word builders (`core/words.ts`).
// `ui/conversation.test.ts` replays the walk's events: each decision is exactly one drawn line, with one command.
import { NOT_STARTED } from '../core/board.js';
import { BY_YOU } from '../tools/types.js';
import { FRONT } from '../core/budgets.js';
import { goalDropState, goalTally, type EventBus, type Stamped } from '../core/events.js';
import { FRONT_ONLY, liftSaid, OWN_SESSION, passedApartFromBase, pausedLine, plural, stoppedBy, stoppedByYou } from '../core/words.js';
export { shownNews } from '../core/words.js';
import { waitShort } from './goal-block.js';
import { isGoalId } from '../core/goal.js';
import { verdictGate } from './nothing-ran.js';
import { EVENT_PREFIX } from './front-state.js';
import { clip } from './landing.js';
import { blockingOf, mustFixLine } from './severity.js';
import { STARTUP_HOLD } from './silence.js';
import { onRow } from './stuck.js';
import { CAP_HANDOFF } from './watch.js';
import { NOT_PUBLISHED, PUBLISHED_AS_ASKED } from './pr-asked.js';

const SUMMARY_CHARS = 200;
/** A failure's reason, said whole up to here, then `… /report N has the rest` (`wholeWhy`). */
const WHY_CHARS = 1500;
/** The user's own words for a goal, as the news carries them: a goal line and its feedback rounds, not a document. */
const WORDS_CHARS = 1200;
/** One event by its name. Read here, never written: the runner alone says a task is done (`grading.test.ts`). */
type Of<K extends Stamped['type']> = Extract<Stamped, { readonly type: K }>;
/** What each task's newest verdict says beside `done`, by task id. */
type Gates = ReadonlyMap<string, string>;
/** The goal a task belongs to, read off its row (`goal_id`); null for a task of its own. */
type GoalOf = (taskId: string) => string | null;
const NO_GOAL: GoalOf = () => null;
/** **A picture the line carried is said as a picture** (the phone, 2026-11-25): a sent one is kept on the Mac and named
 *  in the line by its path (`sent-pictures.ts`), and the goal's news quoted "@/…/drops/1795589755422-sent-1.jpg" as
 *  the user's own words. A file of the repo, named by its own path inside it, stays as typed. */
const PICTURE_PATH = /(^|\s)@\/\S+\.(?:png|jpe?g)(?=\s|$)/giu;
const ownWords = (words: string): string => clip(oneLine(words).replace(PICTURE_PATH, '$1(a picture)'), WORDS_CHARS);
/** What the resume door would name to carry a stopped task on, where it refuses a plain resume (`retry-limits.ts
 *  resumeLiftOf`); null where one may start. */
type LiftOf = (taskId: string) => string | null;
const NO_LIFT: LiftOf = () => null;
/** A task's row as the wake reads it: its goal, its mode and what it last said; null where it has none. */
type TaskOf = (taskId: string) => { readonly goalId: string | null; readonly mode: string; readonly lastAction?: string } | null;
/** A line's first row, whole. */
const firstLine = (text: string): string => text.split('\n')[0] ?? '';
const head = (text: string): string => clip(firstLine(text), SUMMARY_CHARS);
/** Words of several lines on one: the front's own line of the news holds them whole (`FRONT_ONLY`). */
const oneLine = (text: string): string => text.split('\n').map((l) => l.trim()).filter((l) => l !== '').join(' · ');
/** **Why it failed, whole** (the owner, 2026-10-29: "it should show proper reason, its showing trimmed and not adapting
 *  with screen resize"): a reason cut at a count of characters ends in `…` at the same word on every screen, and the chat
 *  is told no more than that cut. The chat wraps a notice to the pane it is drawn in (`news-said.ts noticeRows`), so the
 *  reason's first line goes whole and the width the screen has decides where it breaks. */
const wholeWhy = (text: string, id: string): string => {
  const line = firstLine(text).trim();
  return line.length <= WHY_CHARS ? line : `${line.slice(0, WHY_CHARS)}… /report ${id} has the rest`;
};

/** **A finish no check ran is not news of a pass** (row 41, 2026-10-01): its row said `ungated`, and the front — told
 *  only "done" — reported done. Nor is one the judge took over red checks (step 4, #179). `gates`: what each task's
 *  newest verdict says beside `done` (`createWake` keeps them, `nothing-ran.ts verdictGate`). */
const doneLine = (e: Of<'task.done'>, gates: Gates, goalOf: GoalOf): string | null => {
  // A review speaks through `task.reviewed`; its own done line would be the same news twice.
  if (e.reviewOf !== null) return null;
  const said = gates.get(e.taskId);
  const gate = said === undefined ? '' : ` · ${said}`;
  // **A goal's task lands with its goal** (the owner's screenshot, 2026-10-27 21:24): "/merge 2188 lands it" under g176's own
  // audit task offered to land one piece of a goal by itself, and the chat drew a Merge chip from it.
  // **The news says the title, the result and the next command; the branch is the chat's to know** (walk 3, 2026-11-28,
  // the owner: "show only whats needed"): "· on branch feat/search-command-2: it lands with <goal>" rode every done line.
  // The branch and the goal it lands with go on the front's own line, never drawn (`words.ts FRONT_ONLY`).
  const goal = goalOf(e.taskId);
  const lands = e.branch === '' || goal !== null ? '' : ` · /merge ${e.taskId} lands it, /drop ${e.taskId} discards it`;
  const known = e.branch === '' ? '' : `\n${FRONT_ONLY}its branch is ${e.branch}${goal === null ? '' : `; it lands with goal ${goal}`}`;
  return `task #${e.taskId} done — ${head(e.summary)}${gate}${lands} · /report ${e.taskId} has the details${known}`;
};

/** A stop you made is said as yours (task row 113, T66's rule): "failed — killed by you" woke the model, which once told
 *  the owner a stopped agent had "nothing built" over 287 lines it wrote. A task handed on near its cap is offered no
 *  resume: none is taken (`spend.ts overBudget`), and its rest is a fresh task. **Nor one the door refuses** (the fourth
 *  walk, 2026-11-29: "/resume 36 tries again" under an ending a bare resume never carries on): the step the door names. */
const failedLine = (e: Of<'task.failed'>, liftOf: LiftOf): string => {
  // Said in the row's own words (`words.ts stoppedBy`, `ui/forms.ts`), with no next step (`stoppedByYou`).
  const by = stoppedBy(e.message);
  if (by !== null) return `task #${e.taskId} stopped ${head(by)}`;
  const message = e.message.replace(`; ${STARTUP_HOLD}`, '');
  const hold = message === e.message ? '' : `${STARTUP_HOLD}; `;
  return `task #${e.taskId} failed — ${wholeWhy(`${hold}${message}`, e.taskId)}${nextAfter(e, liftOf)}`;
};
const nextAfter = (e: Of<'task.failed'>, liftOf: LiftOf): string => {
  if (e.message.startsWith('killed') || e.message.startsWith(CAP_HANDOFF)) return '';
  const lift = liftOf(e.taskId);
  return lift === null ? ` · /resume ${e.taskId} tries again from its checkpoint` : ` · ${lift}`;
};

/** It names the command that reads what landed: named none, the front made one up — "check it out … via act diff 1",
 *  its own tool's name, on the first run (2026-09-30). A merge that lists no files says nothing of them (task row 62,
 *  2026-10-04): GitHub's merge of a PR is one (`pr-watch.ts landed` has no checkout to list), and "nothing to list"
 *  sent the model off to explain it — "merged into main via PR #4". The PR's own words are on its row (`sayPr`). */
const mergedLine = (e: Of<'task.merged'>): string => `task #${e.taskId} merged${e.auto ? ' by Briefy' : ''}${e.files.length === 0 ? '' : ` — ${String(e.files.length)} file${e.files.length === 1 ? '' : 's'} landed in the checkout`}${e.note === undefined ? '' : ` · note: ${e.note}`} · /report ${e.taskId} has the details`;

/** A goal merged, and where: the branch it went into where the event knows it, and the checkout only where Briefy made
 *  the merge commit there — a PR GitHub merged landed nothing in it. */
const goalMergedLine = (e: Of<'goal.merged'>): string => `goal ${e.goalId} merged${e.into === undefined ? '' : ` into ${e.into}`}${e.sha === undefined || e.sha === '' ? '' : ' — it landed in the checkout'}${e.note === undefined ? '' : ` · note: ${e.note}`}`;

/** **Never "clean" while one stands** (T57 row 3). This line read the verdict's `blockers`, which counted
 *  `severity === 'blocker'` alone — so a review that found four `must-fix` woke the front with "0 blockers" and
 *  the front, reasonably, said *"merge 1 to land it"*. It says the count in the one vocabulary every screen uses
 *  and names the command that reads them, so the front's next sentence can offer that instead. */
const reviewedLine = (e: Of<'task.reviewed'>): string => {
  const blocking = blockingOf(e);
  const notes = e.findings.length === 0 ? '' : ` · ${plural(e.findings.length, 'note')}`;
  return blocking === 0
    ? `review of #${e.taskId}: no must-fix${notes} — /report ${e.taskId} has the details`
    : `review of #${e.taskId}: ${mustFixLine(blocking)} — /review ${e.taskId} reads them${e.inSession === true ? ` · ${OWN_SESSION}` : e.fixTaskId === '' ? '' : ` · fix task #${e.fixTaskId} filed`}`;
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
  if (e.kind === 'no-take') return `${isGoalId(e.taskId) ? `goal ${e.taskId}` : `#${e.taskId}:`} ${wholeWhy(e.detail, e.taskId)}`;
  // The pull request asked for, pushed by Briefy as the work finished (`pr-asked.ts`), or why not: news, the job's last line.
  if (e.kind === 'pr' && (e.detail.startsWith(PUBLISHED_AS_ASKED) || e.detail.startsWith(NOT_PUBLISHED))) return `#${e.taskId}: ${wholeWhy(e.detail, e.taskId)}`;
  return e.kind === 'no-start' && e.why !== undefined ? `task #${e.taskId} is ${NOT_STARTED}${parkedWhy(e.why)}` : null;
};

/** Why a park waits, said once (row 41): a park's own words open with `NOT_STARTED`, and the event turn read "task #N
 *  is not started — not started — .briefy.json doesn't read…". */
const parkedWhy = (why: string): string => head(why.startsWith(NOT_STARTED) ? why.slice(NOT_STARTED.length) : why);

/** The task landings, each the line the front is woken with. An event not read here is not news. A pause's lift ends
 *  in "carries on" only where it is a resume. Your own pause is no news (walk 8): its row says it, and news outlives it. */
const taskLine = (e: Stamped, gates: Gates, goalOf: GoalOf, liftOf: LiftOf): string | null => {
  if (e.type === 'task.done') return doneLine(e, gates, goalOf);
  if (e.type === 'task.failed') return failedLine(e, liftOf);
  if (e.type === 'task.paused') return e.why === BY_YOU ? null : `task #${e.taskId} ${pausedLine(e.why, liftSaid(e.lift))}`;
  if (e.type === 'task.merged') return mergedLine(e);
  if (e.type === 'task.reviewed') return reviewedLine(e);
  if (e.type === 'task.review-accepted') return `owner accepted ${mustFixLine(e.findings.length)} on #${e.taskId}; follow-up tasks ${e.followups} — the review findings remain open there`;
  return e.type === 'task.alert' ? alertLine(e) : null;
};

const interruption = (e: Extract<Stamped, { type: 'goal.dropped' }>): string => { const state = goalDropState(e); return `goal ${e.goalId} ${state === 'awaiting' ? 'waits' : state} — ${head(e.reason)}`; };

const NO_GATES: Gates = new Map();

/** What one event says, in the words the front is woken with — or nothing, for an event that is not a landing.
 *  Each line names the next step in the product's own commands, so the front can offer it in the same breath. */
export const wakeLine = (e: Stamped, gates: Gates = NO_GATES, goalOf: GoalOf = NO_GOAL, liftOf: LiftOf = NO_LIFT): string | null => {
  // A goal with failures is said failed, its why first (`goals.ts report`): "done" with the cause cut off, the chat named
  // one of its own (task row 102).
  // A goal merged is said as a task's merge is, once: the `/merge` that asked for it says nothing more (`endedNews`).
  // A goal done says its tally and its two commands: its summary is every task's own, said as each landed, and glued
  // into one paragraph it read as noise (the first-time walk, 2026-11-28). With failures, its why first (task row 102).
  if (e.type === 'goal.done') return e.failed === 0 ? `goal ${e.goalId} done · ${goalTally(e)} — /merge ${e.goalId} lands it, /diff ${e.goalId} reads it` : `goal ${e.goalId} failed — ${wholeWhy(e.summary, e.goalId)} · ${goalTally(e)}`;
  if (e.type === 'goal.merged') return goalMergedLine(e);
  if (e.type === 'goal.dropped') return interruption(e);
  if (e.type === 'goal.waiting') return waitingLine(e);
  return taskLine(e, gates, goalOf, liftOf);
};
/** A goal's wait. The user's own words ride along for the front (plan step 3): a side of a conflict they never wrote is
 *  Briefy's to settle. On a line of the front's own, never drawn (`words.ts FRONT_ONLY`). */
const waitingLine = (e: Of<'goal.waiting'>): string =>
  `goal ${e.goalId} ${waitShort(e.reason) ?? `waits${e.taskId === '' ? '' : ` on #${e.taskId}`} — ${head(e.reason)}`}\n${FRONT_ONLY}${e.words === '' ? 'nobody typed this goal: every line of it is Briefy’s' : `the user's own words for it: “${ownWords(e.words)}”`}`;

/** **Routine news needs no model** (task row 62, 2026-10-04). Every landing woke the front's model to say a line that
 *  already names its next command: on the owner's store (2026-09-26..10-04) 81 event turns called no tool, 69 went to a
 *  model for ~78 output tokens each — first token p50 2.3 s, the whole turn p50 3.6 s, a third of the week's front
 *  turns — and of the 14 newest read in full, 12 only re-worded the line. So news of a landing that went the way it was
 *  meant to — done, merged, paused, reviewed with no must-fix, a goal done with nothing failed — is said as it landed,
 *  at once and free, and the model still reads it in the next typed turn's news. What wants judgment — a failure, a
 *  hold, a park, a must-fix, a goal dropped or with failures, a race — still goes to the model. Read off the event,
 *  never off the words: the line is for a reader, the event is the fact. */
const SAID_AS_IS: ReadonlySet<string> = new Set(['task.done', 'task.merged', 'goal.merged', 'task.paused', 'task.review-accepted']);
const routine = (e: Stamped): boolean => {
  if (e.type === 'task.reviewed') return blockingOf(e) === 0;
  // A stop you made is news you made: said as it landed, no model on it (task row 113).
  if (e.type === 'task.failed') return stoppedByYou(e.message);
  return e.type === 'goal.done' ? e.failed === 0 : SAID_AS_IS.has(e.type);
};

/** One line of the front's news, and whether it is routine (`routine`). */
type News = { readonly line: string; readonly routine: boolean };

/** A verdict, kept for the finish it lets through: one that ran no check, or one the judge took over red, is said
 *  on the done line. */
const heardVerdict = (gates: Map<string, string>, e: Of<'task.verified'>): void => {
  const gate = verdictGate(e);
  if (gate === null) gates.delete(e.taskId);
  else gates.set(e.taskId, gate);
};
/** **What the take and the publication said after the verdict**: a red that was already red on the base is said as a pass
 *  apart from it (`recourse.ts unrelated`), and Briefy's own word on the pull request — no PR where origin is no GitHub,
 *  and whether origin holds the branch (`lands-on.ts sayPublished`) — rides the done line, whatever the worker said. */
const heardAfter = (gates: Map<string, string>, e: Stamped): void => {
  if (e.type === 'task.alert' && e.onBase !== undefined) gates.set(e.taskId, passedApartFromBase(e.onBase));
  if (e.type === 'task.landing' && e.published !== undefined) gates.set(e.taskId, [gates.get(e.taskId), e.published].filter((part) => part !== undefined).join(' · '));
};

/** **What an answer to the news is** (T67 row 1). On one family the front answered *"review of #3: 0 blockers"*
 *  with the bare text `merge 3`, the kill with `drop 6` — seven tokens, and not a sentence a person can read as
 *  the front's. The ask rides the model's copy of the turn only; the transcript keeps the news as it landed. */
export const EVENT_ASK = 'Tell the developer this news in one plain sentence: what happened, with its count, and the next command they can type for it. Never answer with the command alone.';

const WORD = /\S+/gu;
/** An answer still too short to be a sentence is a command, and it is **Briefy's** to show, marked as one:
 *  `→ merge 2` under the news, never the front's own words. Anything longer is the front's, as written. */
export const spokenAnswer = (text: string): string => {
  const said = text.trim();
  return said !== '' && (said.match(WORD)?.length ?? 0) <= FRONT.bareWords ? `→ ${said}` : text;
};

export type Wake = { readonly stop: () => void };

/** `push` runs one turn on the front with the lines as its input and resolves when it is over; the wake never
 *  runs two at once, and lines that land during one wait for it. `routine`: every line of the batch is, so the front
 *  says it without its model (`routine`); one line that is not sends the whole batch to the model. */
export type WakeOptions = { readonly bus: EventBus; readonly push: (input: string, routine: boolean) => Promise<void>; readonly taskOf?: TaskOf; readonly liftOf?: LiftOf };

/** A race's news: its rooms are its to judge while it runs — the checks or the review of one are not news, and a merge
 *  is offered for no one's (seen live 2026-09-30: "merge it with /merge 5" over a room still racing, from its review
 *  and then from its done line) — and as it settles, the winner. */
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

/** A task's done news waits for its review, and the two land as one report (the first run, 2026-09-30: "type /merge 1
 *  to land it", and a breath later "the review found 1 must-fix"). Every road a review takes ends in a verdict, a
 *  review waived or off, or a word on the row that there is none (`review.ts routeDone`) — or a hold on the row, as a leg
 *  that changed nothing ends with what its review found still standing (the fifth walk, `review-size.ts standsUnchanged`):
 *  its done waited the whole hold for a verdict nothing would give. One that never ends lets the
 *  news go after `FRONT.reviewHoldMs`. **Only work a review reads waits, and never past its goal** (the third walk,
 *  2026-11-28): a goal's final check is a review itself — no review of it ever comes — so its done line waited the whole
 *  hold and was said ten minutes after the goal was merged, under an unrelated pause. A review's own done is not held;
 *  a goal that ends lets its steps' held news go just before its own line, and one merged drops what is still held:
 *  news of a step is never said after its goal landed. */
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
const joined = (done: News, news: News | null): News => (news === null ? done : { line: `${done.line}\n${news.line}`, routine: done.routine && news.routine });

/** What one event says, and whether it is routine. A race's own word (`raced`) is never: it settles who won. */
const newsOf = (e: Stamped, raced: string | null | undefined, gates: Gates, reads: { readonly goalOf: GoalOf; readonly liftOf: LiftOf }): News | null => {
  if (raced !== undefined) return raced === null ? null : { line: raced, routine: false };
  const line = wakeLine(e, gates, reads.goalOf, reads.liftOf);
  return line === null ? null : { line, routine: routine(e) };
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
      await o.push(`${EVENT_PREFIX}${batch.map((n) => n.line).join('\n')}`, batch.every((n) => n.routine));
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
  const reads = { goalOf: (id: string) => taskOf(id)?.goalId ?? null, liftOf: o.liftOf ?? NO_LIFT };
  const reviews = reviewing(land, taskOf);
  // A task's newest verdict comes before its finish; the finish is said once, and lets it go.
  const gates = new Map<string, string>();
  const off = o.bus.subscribe((e) => {
    if (e.type === 'task.verified') heardVerdict(gates, e);
    heardAfter(gates, e);
    const news = reviews.heard(e, newsOf(e, races.heard(e), gates, reads));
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
