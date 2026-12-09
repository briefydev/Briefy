// E90's card journey — the first run on a dial that asks (16Sept_Problems.md §B: "none of the gates drives it").
// `briefy` in a folder git has never seen → the first line → the git card (row 12) → `y` → the folder born → the
// pre-start card → its answer → the worker's card → the report → a goal-shaped line → the plan dialog → approval,
// through the real client on a real daemon over a real socket, at the owner's window and the smallest one the
// captures gate. Every claim is read off the frame the terminal would show and off the events the wire carried, and
// a red check quotes the frame's last rows.
//
// On fb53388 — the build the owner drove on 2026-09-16 — three of these steps are red: the first-run picker came
// back under the card and ate every key (D1), the answer typed at the card became task #2 (D2), and `2` on the
// plan dialog planned again for ever (D6). The fixes landed one by one, each with its unit test; this is the
// gate that reads them together, the way a person meets them.
//
// Until 2026-12-04 this was the whole of E90: a new folder started on auto-edits, and met these cards. It starts on
// full-auto now (`run.ts`, the journey beside this one), so this one says its dial — and its disk: since 2026-11-30 a
// fresh folder on this machine's own disk is made a repo with no card on any dial (`offer-init.ts ownSetup`), and the
// git card is what a disk that asks draws, as a USB stick does. The claims are the ones it always made.
import { PLAN_ANSWERS } from '../../core/goal.js';
import { walkable } from '../../ui/card-model.js';
import { RIGHT } from '../../ui/screens/glass.js';
import type { Asked } from '../daemon-fixture.js';
import { journey, type Note as JourneyNote, type Steps } from '../journey.js';
import { approval, asked, ASKING, booted, created, filedOnce, has, MAKE_IT_ONE_SHOWN, plannedOnce, reads, reported, sendGoal, sendLine } from './steps.js';
import { ANSWER, ASKED, CORNER_CLEAR_MS, count, KEY, PLAN_LINES, standOn, type, until, type Stand } from './stand.js';

/** The steps, in the order the journey meets them — and the case ids, one per step per size. */
const STEPS = ['boot', 'line', 'git', 'card', 'way-out', 'permission', 'report', 'plan'] as const;
type Step = (typeof STEPS)[number];
type Note = JourneyNote<Step>;
/** A step: it notes its claims, and says whether the journey can go on to the next. */
type Met = Steps<Step, Stand>[number][1];

/** The git card's question for an empty folder (`offer-init.ts cardFor`, row 12) — the whole of it on the wire,
 *  its last words on the frame (`steps.ts MAKE_IT_ONE_SHOWN`) — and the key that says yes. */
const MAKE_IT_ONE = 'is an empty folder with no git project. Make it one?';
const YES = 'y';
/** The pre-start question wears the reference's chip, `#1 asks` (`dialog.ts`, row 10, 2026-09-16). */
const ASKS = '#1 asks';
/** The card's own legend: on screen exactly while the card is drawn. `#1 asks` alone is also the toast that names
 *  the card in the corner (T18 row 5, `#1 asks a question`), which stands for `UI.toastMs` after the card is
 *  hidden — so a hidden card was read as still up on every run since (found under T19, 2026-09-18). */
const CARD_UP = 'esc hide';
const TYPE_ANSWER = 'Type your answer, then Enter';
const WAY_BACK = 'A card is waiting — Enter brings it back';
const ANSWER_OR_TYPE = 'Answer the card, or type';
/** The plan dialog's second answer, pressed by its digit. */
const WITH_CARDS = '2';
const APPROVED_AS = PLAN_ANSWERS[1]?.answer ?? '';

const answers = (st: Stand): readonly string[] => st.heard.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []));
/** The cards by what they are, not by their place: the git card comes first now (row 12), the pre-start card
 *  after the folder is born, the worker's permission after that. */
const gitCard = (st: Stand): Asked | undefined => asked(st).find((q) => q.text.includes(MAKE_IT_ONE));
const preStart = (st: Stand): Asked | undefined => asked(st).find((q) => q.text.includes(ASKED));
const pushCard = (st: Stand): Asked | undefined => asked(st).find((q) => q.kind === 'permission');

/** Item 7: every answer row of the open card is inside the frame — never scrolled off under the window. Read
 *  off the card the wire raised, through the one model the dialog draws its rows from (`card-model.ts`). */
const rowsInside = (st: Stand, note: Note, step: Step, card: Asked | undefined): void => {
  // The four fields the model walks a card by, as the client's own reducer lifts them off the event (`ui/state.ts`).
  const rows = card === undefined ? [] : walkable({ questionId: card.questionId, text: card.text, options: card.options, ...(card.kind === undefined ? {} : { kind: card.kind }), ...(card.input === undefined ? {} : { input: card.input }) }).map((c) => c.label);
  note(step, `every answer row of the card is inside the frame (${rows.join(' · ')})`, rows.length > 0 && rows.every((label) => has(st, label)));
};

/** What the composer's own row says: the text after the lowest `❯ ` on the frame — the echoed lines above it in
 *  the conversation open with the same mark — up to the dock's border, or the glass's right side the line stands
 *  inside (`composer-glass.ts`, 2026-10-14). */
const PROMPT = '❯ ';
const LINE_ENDS = new RegExp(`[│┌└${RIGHT}]`, 'u');
const composerSays = (st: Stand): string => {
  const row = st.app.frame().filter((r) => r.includes(PROMPT)).at(-1) ?? '';
  return (row.split(PROMPT).at(-1) ?? '').split(LINE_ENDS)[0]?.trim() ?? '';
};

/** The whole sentence, or — where the row has no room for it — its head cut at a word and marked so
 *  (`cockpit-strip.ts`, `clipWords`): what a person at eighty columns reads, and never a word cut in half. */
const namesTheWay = (shown: string, text: string): boolean => shown === text || (shown.endsWith('…') && shown.length > 1 && text.startsWith(shown.slice(0, -1)));

/** The composer names the way — to answer, or back to a hidden card — polled up to `CORNER_CLEAR_MS`. */
const saysTheWay = async (st: Stand, note: Note, step: Step, text: string): Promise<void> => {
  const said = await until(st, () => namesTheWay(composerSays(st), text), CORNER_CLEAR_MS);
  note(step, `the composer names the way: ${text}`, said);
};

/** 2. The first line: on a dial and a disk that ask, the git card goes up in the empty folder's own words (row 12:
 *  "it never asked for the git prompt though it's a new folder"), and nothing is made or filed until it is answered. */
const line: Met = async (st, note) => {
  await sendLine(st, note);
  const up = await until(st, () => gitCard(st) !== undefined && reads(st, MAKE_IT_ONE_SHOWN));
  note('line', 'the git card is drawn, in the empty folder\'s words', up);
  rowsInside(st, note, 'line', gitCard(st));
  note('line', 'nothing is made before the answer — no repo.initialised, no task', count(st, (e) => e.type === 'repo.initialised') === 0 && created(st).length === 0);
  return up;
};

/** 3. `y` on the git card: the folder is born, the line is filed as #1 on the re-attached session, nothing else opens. */
const git: Met = async (st, note) => {
  await type(st, YES);
  const filed = await filedOnce(st, note);
  note('git', '`y` answers the git card — question.answered y', answers(st)[0] === YES);
  return filed;
};

/** 8. The way out, and back: Esc hides the card and the composer says how to bring it back; Enter does. */
const wayOut = async (st: Stand, note: Note): Promise<void> => {
  await type(st, KEY.esc);
  // One answer so far: the git card's `y`; the pre-start card hidden is still pending, not answered.
  note('way-out', 'Esc hides the card, which stays pending', !has(st, CARD_UP) && answers(st).length === 1);
  await saysTheWay(st, note, 'way-out', WAY_BACK);
  await type(st, KEY.enter);
  note('way-out', 'Enter brings the card back, rows and all', has(st, ASKS) && has(st, CARD_UP));
  rowsInside(st, note, 'way-out', preStart(st));
};

/** 4. The pre-start card: drawn whole, addressed from its first frame, and the letters typed at it are its answer. */
const card: Met = async (st, note) => {
  // The pre-start card is not the first card any more — the git card was (row 12) — so it is found by its text.
  const up = await until(st, () => has(st, ASKED) && preStart(st) !== undefined);
  note('card', 'the pre-start card is drawn with its question', up && has(st, ASKS));
  rowsInside(st, note, 'card', preStart(st));
  await saysTheWay(st, note, 'card', TYPE_ANSWER);
  await wayOut(st, note);
  const before = answers(st).length;
  await type(st, ANSWER);
  note('card', 'the letters typed at the card show in the composer (D1)', has(st, `❯ ${ANSWER}`));
  await type(st, KEY.enter);
  const answered = await until(st, () => answers(st).length > before);
  note('card', 'Enter answers the card with the typed text — question.answered on the wire', answered && answers(st).at(-1) === ANSWER);
  note('card', 'the answer files no new task (D2)', created(st).length === 1);
  return answered;
};

/** 5. The worker's card: a push asks on a dial that asks; `y` answers it allow. */
const permission: Met = async (st, note) => {
  const up = await until(st, () => count(st, (e) => e.type === 'permission.request') > 0 && pushCard(st) !== undefined && has(st, ASKING));
  note('permission', "the worker's permission card is drawn, naming the push", up && has(st, 'git push'));
  rowsInside(st, note, 'permission', pushCard(st));
  await saysTheWay(st, note, 'permission', ANSWER_OR_TYPE);
  const before = answers(st).length;
  await type(st, YES);
  const allowed = await until(st, () => answers(st).length > before);
  note('permission', '`y` answers it — question.answered allow', allowed && answers(st).at(-1) === 'allow');
  return up && allowed;
};

/** 7. A goal: the plan dialog with its four rows; `2` approves it once, and the daemon plans no second time. */
const plan: Met = async (st, note) => {
  await sendGoal(st);
  const planned = await until(st, () => count(st, (e) => e.type === 'goal.planned') > 0 && has(st, APPROVED_AS));
  const planCard = asked(st).find((q) => q.kind === 'plan');
  note('plan', "the plan dialog is on screen with the goal's tasks", planned && PLAN_LINES.every((l) => has(st, l)));
  rowsInside(st, note, 'plan', planCard);
  await saysTheWay(st, note, 'plan', ANSWER_OR_TYPE);
  await type(st, WITH_CARDS);
  const approved = await approval(st);
  note('plan', "`2` approves the plan — goal.approved with the plan's tasks", approved.whole);
  plannedOnce(st, note);
  return approved.heard;
};

/** Boot (1) and the report (6) are the ones both journeys make (`steps.ts`); `way-out` is noted inside `card`. */
const JOURNEY: Steps<Step, Stand> = [
  ['boot', booted],
  ['line', line],
  ['git', git],
  ['card', card],
  ['permission', permission],
  ['report', reported],
  ['plan', plan],
];

/** The journey as E90 holds it beside the one with no card (`run.ts`), its cases apart by the word in their ids:
 *  a dial that asks, a disk that asks, and a worker whose report restates the answer the pre-start card took. */
export const CARDS = journey({
  id: 'e90',
  as: 'cards',
  stand: standOn({ dial: 'auto-edits', disk: () => Promise.resolve('ask'), restates: `answered: ${ANSWER}` }),
  steps: JOURNEY,
  kinds: STEPS,
  candidate: 'first-run-cards',
  title: 'the first-run journey on a dial that asks',
});
