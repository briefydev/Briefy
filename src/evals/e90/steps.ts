// E90's two journeys, where they are one. The first run is driven twice — on the dial a new folder starts on, where
// nobody is asked (`run.ts`), and on a dial that asks, where four cards go up and are answered (`cards.ts`) — and what
// holds on either dial is said here once: what both read off the frame and the wire, the boot, the first line sent,
// the folder born and the line filed once, the report, a goal sent and approved once. Each journey keeps its own
// claims around these: the cards, or their absence.
import type { Stamped } from '../../core/events.js';
import type { Asked } from '../daemon-fixture.js';
import type { Note } from '../journey.js';
import { count, DONE, KEY, LINE, PLAN_LINES, screen, type, until, type Stand } from './stand.js';

/** The first task line, typed with the composer's `delegate:` prefix — the `+` dialog spelled out — so it reaches no
 *  model: since fix 2 a bare line is the front's model's to read, and this journey runs on CI with no login
 *  (2026-09-16). The goal's line is the chat's to split (wave 7): the stand files its two pieces (`Stand.fileGoal`). */
const GOAL = `${PLAN_LINES[0]}, then ${PLAN_LINES[1]}`;
const typedAsTask = (line: string): string => `delegate: ${line}`;

/** What the screen says at each moment — the composer's own words (`ui/derive.ts`), the dialogs' titles. */
const INVITE = 'Ask Briefy, or / for commands';
/** The last words of the git card's question for an empty folder (`offer-init.ts cardFor`, row 12), as the frame
 *  shows them where the dialog wraps the sentence at a word on the narrow shape: on the frame on a dial that asks,
 *  and never where nobody is asked. */
export const MAKE_IT_ONE_SHOWN = 'Make it one?';
const PICKER = 'model for briefy';
/** The line a kept plan default says at boot (`engine/picks.ts keepSignedIn`). */
const KEPT = '/model to change';
/** A worker's permission card says `is asking` in its title (`dialog.ts`): drawn for the push on a dial that asks,
 *  and not where the push is parked. */
export const ASKING = '#1 is asking';

export const has = (st: Stand, text: string): boolean => screen(st).includes(text);
/** The words on screen as one run of text, the dialog's edges and its row breaks read as spaces: a sentence the
 *  dialog wrapped onto a second row — `… Make it` then `one?` at 80 columns — is still the sentence it says. */
export const reads = (st: Stand, text: string): boolean => screen(st).replace(/[│╭╮╰╯]/gu, ' ').replace(/\s+/gu, ' ').includes(text);
/** Every card the wire raised. */
export const asked = (st: Stand): readonly Asked[] => st.heard.filter((e): e is Asked => e.type === 'question.asked');
type Created = Extract<Stamped, { type: 'task.created' }>;
export const created = (st: Stand): readonly Created[] => st.heard.filter((e): e is Created => e.type === 'task.created');

/** A second tab is drawn by its ordinal — `2` on the strip's row (`cockpit-live.ts tabsOf`); the task's tab is `#1`. */
const secondTab = (st: Stand): boolean => /(^|\s)2(\s|$)/u.test(st.app.frame()[0] ?? '');

/** Boot: the stand's default rides a plan sign-in, so no picker is asked (owner, 2026-10-01) — the room
 *  says what answers and how to change it, over the composer's invitation. */
export const booted = async (st: Stand, note: Note<'boot'>): Promise<boolean> => {
  const up = await until(st, () => has(st, KEPT) && has(st, INVITE));
  note('boot', "the composer's invitation is on screen and the kept model is named with /model", up);
  note('boot', 'no first-run picker over a plan sign-in', !has(st, PICKER));
  return up;
};

/** The first line: typed, it shows in the composer, and Enter sends it. */
export const sendLine = async (st: Stand, note: Note<'line'>): Promise<void> => {
  await type(st, typedAsTask(LINE));
  note('line', 'the typed line shows in the composer', has(st, LINE));
  await type(st, KEY.enter);
};

/** The folder born a repo, once — on the git card's `y`, or unasked — and the line filed as #1 on the re-attached
 *  session, nothing else opened. Waits for the filing. */
export const filedOnce = async (st: Stand, note: Note<'git'>): Promise<boolean> => {
  const filed = await until(st, () => created(st).length > 0);
  note('git', 'the folder is born a repo — repo.initialised on the wire, once', count(st, (e) => e.type === 'repo.initialised') === 1);
  note('git', 'the line is kept and filed as task #1, with that line', filed && created(st)[0]?.taskId === '1' && (created(st)[0]?.brief.includes(LINE) ?? false));
  note('git', 'no second tab opens on the re-attach', filed && !secondTab(st));
  note('git', 'the first-run picker does not come back after the re-attach (D1)', !has(st, PICKER));
  return filed;
};

/** The report: verified, done, and said so where the eye is. */
export const reported = async (st: Stand, note: Note<'report'>): Promise<boolean> => {
  const ended = await until(st, () => count(st, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === '1') > 0);
  note('report', 'task.verified passed for #1', st.heard.some((e) => e.type === 'task.verified' && e.taskId === '1' && e.passed));
  note('report', 'the report lands — task.done #1', ended && count(st, (e) => e.type === 'task.done' && e.taskId === '1') === 1);
  // Said by its title, never `#1` (the owner, 2026-10-29). Read at once: the news that follows scrolls it off 24 rows.
  const said = await until(st, () => has(st, DONE));
  note('report', 'the bar says #1 is done, by its title', said);
  return ended;
};

/** The goal's two pieces, filed as the chat's `delegate` files them. */
export const sendGoal = (st: Stand): Promise<void> => {
  st.fileGoal(GOAL);
  return Promise.resolve();
};

/** The goal's approval, waited for on the wire: `heard`, and `whole` where it carries the plan's tasks. */
export const approval = async (st: Stand): Promise<{ readonly heard: boolean; readonly whole: boolean }> => {
  const heard = await until(st, () => count(st, (e) => e.type === 'goal.approved') > 0);
  const tasks = st.heard.find((e) => e.type === 'goal.approved');
  return { heard, whole: heard && tasks?.type === 'goal.approved' && tasks.taskIds.length === PLAN_LINES.length };
};

/** D6: `2` on the plan dialog planned again for ever on the build the owner drove (2026-09-16); on no dial is a
 *  goal planned a second time. */
export const plannedOnce = (st: Stand, note: Note<'plan'>): void => {
  note('plan', 'the daemon planned once — no second goal.planned (D6)', count(st, (e) => e.type === 'goal.planned') === 1);
};
