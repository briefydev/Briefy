// One model of a card's choices (R7): the keys that answer it, the row that draws it and the reader's list all
// read this, so a key the card shows is a key that works — and each kind asks the way it means (§4a S5, S6).
import { PLAN_ANSWERS } from '../core/goal.js';
import { GRANT_LASTS } from '../core/budgets.js';
import { forWord } from '../core/schema.js';
import { ANSWER_LABELS } from '../core/card-words.js';
import { PERMISSION_KEYS } from '../core/words.js';
import { holdingKeys } from './breakpoint.js';
import type { Ui } from './keymap.js';
import type { Login, Question } from './state.js';
import { changeIn, longEdit } from './screens/edit-diff.js';

export type CardChoice = {
  /** The key that answers it directly; '' for a purely informational entry. */
  readonly key: string;
  /** What `question.answer` sends when this choice is taken; '' when the choice only shows something. */
  readonly answer: string;
  /** What the row reads as where there is room for a sentence — the floor's card, one answer to a line. */
  readonly label: string;
  /** The same answer in a word or two, for the one surface that puts every choice on one line: the dialog's
   *  key row (`cockpit-modals.ts cardKeys`). Two forms because the two have different room, not because they
   *  disagree — the key row reads this for **every** choice, the words row included, so the legend can never
   *  promise words a row does not say (D6, the owner, 2026-09-16). */
  readonly short: string;
  /** Drawn one step quieter: the entries that only show you something. */
  readonly quiet?: boolean;
  /** What this answer costs, where the card said so itself. Empty for a card that names no consequence; the
   *  dock falls back to its own table for the three permission answers. */
  readonly cost?: string;
  /** Taking this one answers nothing by itself: it puts the caret in the composer and your *next line* is the
   *  answer. Every card that takes words has offered this since M9 — as `space`, named only in the key row —
   *  and the owner asked for it as a row you can land on (2026-09-04): "there should always be an option for
   *  'Type something with input field'". A choice you can see is a choice; a chord in a footer is trivia. */
  readonly words?: true;
  /** Taking this one sends every option ticked on the card. */
  readonly send?: true;
};

/** The one-word form of each permission answer, for the surfaces that have one line for all of them. */
const PERMISSION_SHORT: Readonly<Record<string, string>> = { allow: 'once', session: 'session', project: 'project', always: 'always', deny: 'no' };
const LETTER_SHORT: Readonly<Record<string, string>> = { y: 'yes', n: 'no', R: 'reload' };
/** The verifier's card (fix 5, `harness/recourse.ts`): its three answers by their own letter — `r` retry · `a`
 *  accept · `k` kill — the way a permission's are `y a n`. A digit still takes the row by its place. */
const VERB_KEYS: Readonly<Record<string, string>> = { retry: 'r', accept: 'a', kill: 'k', merge: 'm', 'keep local': 'l' };

/** A card that will accept a typed answer: one with a kind of its own, or one that offers no options at all. */
export const takesWords = (q: Question | null): q is Question => q !== null && (q.kind !== undefined || q.options.length === 0);

/** **A draft of only blanks is no draft**, to a card (2026-10-08). A stray space is invisible in the composer, and
 *  while it counted as a line the card above it took no key: Enter sent the blank line, the arrows moved the caret,
 *  and the owner's remove card stood four minutes looking frozen. Every "is the composer empty" a card asks is this. */
export const blankDraft = (text: string): boolean => text.trim() === '';

/** `v` and `e`: the pair that shows you what a card is about and edits it before it happens. Quiet, so the
 *  arrows never land on them — they settle nothing — and they live in the key row.
 *
 *  Permission cards only, and deliberately: a question card has no call to edit, so offering the pair there
 *  advertises keys that do nothing (found by driving the init card, R27). `v` for the same reason only where the card
 *  cut the change short (`cockpit-modals.ts changeOf`): on a command, or an edit drawn whole, it had nothing to open. */
const shows = (q: Question): readonly CardChoice[] => {
  const change = changeIn(q.input);
  const see: readonly CardChoice[] = change !== null && longEdit(change) ? [{ key: 'v', answer: '', label: 'diff', short: 'diff', quiet: true }] : [];
  return [...see, { key: 'e', answer: '', label: 'edit', short: 'edit', quiet: true }];
};

/** The row that stands for "let me type it": its key, and what it says it will do. */
const SAY: CardChoice = { key: 's', answer: '', label: 'Tell it what to do instead', short: 'answer in words', words: true };

/** The same row on a permission, in the reference CLI's own words (the owner, 2026-09-16): a line typed at a
 *  permission **refuses** it and hands the worker your words (`typedHint`), so the row says the no it is. */
const REFUSE: CardChoice = { ...SAY, label: 'No, and tell it what to do differently' };

/** The same row on a card whose words are its **only** answer — the one a task raises before it starts. With no
 *  row at all the bar was on nothing, so the dialog's own `↵ take it` took nothing and the task waited behind a
 *  card nobody could answer (#62, the owner, 2026-09-14). */
const ANSWER: CardChoice = { ...SAY, label: 'Type your answer' };

/** On a card that takes several: the row that sends the ticked options, and the words row, whose line goes with them. */
const SEND: CardChoice = { key: '', answer: '', label: 'Send the ticked answers', short: 'send', send: true };
const ADD: CardChoice = { ...SAY, label: 'Add your own words, and send them with the ticked answers' };

/** The plan's own words row: a sentence typed at a plan is not an instruction to a worker, it is feedback the
 *  planner answers with another plan (`harness/plan-card.ts feedbackOn`), and the row says so. Its `short` is
 *  what the key row reads — the legend used to promise `3 say what to change` while `3` dropped the plan. */
const CHANGE: CardChoice = { ...SAY, label: 'Say what to change — it plans again', short: 'say what to change' };
/** `e` on a plan opens the file it is a document in (`card-keys.ts`), the same thing `^G` does. Quiet: it settles
 *  nothing, so the arrows never land on it and it lives in the key row, as `v` and `e` do on a permission. */
const EDIT_PLAN: CardChoice = { key: 'e', answer: '', label: 'edit the plan file', short: 'edit', quiet: true };

/** A row reads as the sentence it is, not as a word beside a key: "Yes, once" rather than `y once`. The number
 *  is the key, and the consequence is a line under the row you are on — never a column beside every row. */
const PERMISSION_LABELS: Readonly<Record<string, string>> = { allow: 'Yes, once', session: 'Yes, for the rest of its session', project: 'Yes, always in this project', always: 'Yes, and remember this', deny: 'No, nothing runs' };
/** What `always` does, as the line under its row: a grant, scoped the way `harness/permissions.ts` scopes it —
 *  one repo, one exact target, `GRANT.ttlMs` — then the card comes back. The other two say what they do in
 *  their own label. Said here rather than by the daemon because the daemon's card names no consequence and the
 *  row that changes what happens tomorrow is the one that must (R29). */
const PERMISSION_COST: Readonly<Record<string, string>> = { always: `this repo, this exact line, ${GRANT_LASTS}` };
const LETTER_LABELS: Readonly<Record<string, string>> = { ...Object.fromEntries(ANSWER_LABELS), R: 'Reload this window' };
/** The one-word form of each plan answer, from the table the daemon offers the answers from (R7): the key row
 *  has room for `1 auto  2 with cards  3 drop`, not for three sentences. */
const PLAN_SHORT: Readonly<Record<string, string>> = Object.fromEntries(PLAN_ANSWERS.map((a) => [a.answer, a.short]));

/** The card the daemon raises for a goal's plan: `kind: 'plan'` with the three answers of `PLAN_ANSWERS`, in
 *  their order. The other card of that kind — the one plan mode raises before a task with open questions starts
 *  (`harness/front.ts`) — has its own two answers and keeps the plain shape. */
const planApproval = (q: Question): boolean => q.kind === 'plan' && q.options.length === PLAN_ANSWERS.length && PLAN_ANSWERS.every((a, i) => q.options[i] === a.answer);

/** The rows after the answers: how a card takes words, and what it shows. The plan's are its own — feedback
 *  that plans again, and the file `e` opens; the rest offer the generic `say` row when they take words at all. */
const tail = (q: Question): readonly CardChoice[] => (planApproval(q) ? [CHANGE, EDIT_PLAN] : q.several === true ? [SEND, ...(takesWords(q) ? [ADD] : [])] : takesWords(q) ? [SAY] : []);

/** What the card says an option does. */
const costOf = (q: Question, o: string): string | undefined => forWord<string | undefined>(q.consequences ?? {}, o, undefined);
/** An option's word or two for the key row: its letter's word, its plan answer's, or — for a letter with neither —
 *  what its card says it does. */
const shortOf = (q: Question, o: string): string => forWord({ ...PLAN_SHORT, ...LETTER_SHORT }, o, (o.length === 1 ? costOf(q, o) : undefined) ?? o);
/** An option's row: its sentence, and what it costs on the line under it. A letter with no sentence of its own reads as
 *  the key and what its card says it does, on the one row — `S starts Briefy again here` — where it read `1. S`, its
 *  words on the line under it (walk 2, 2026-11-28). */
const rowOf = (q: Question, o: string): Pick<CardChoice, 'label' | 'cost'> => {
  const cost = costOf(q, o);
  if (!Object.hasOwn(LETTER_LABELS, o) && o.length === 1 && cost !== undefined) return { label: `${o} ${cost}` };
  return { label: forWord(LETTER_LABELS, o, o), ...(cost === undefined ? {} : { cost }) };
};

/** The choices a card offers, in the order the arrows walk them. A free-text card offers the one row that opens
 *  its field — words answer it. */
export const choicesFor = (q: Question): readonly CardChoice[] => {
  if (q.options.length === 0) return [ANSWER];
  if (q.kind === 'permission') {
    // The wire says allow · deny · always; the card reads allow · always · no (§4a S5) — one canonical order.
    const order = ['allow', 'session', 'project', 'always', 'deny'].filter((o) => q.options.includes(o));
    const costs = { ...PERMISSION_COST, ...q.consequences };
    const named = [...order, ...q.options.filter((o) => !order.includes(o))].map((o) => ({ key: PERMISSION_KEYS[o] ?? '', answer: o, label: PERMISSION_LABELS[o] ?? forWord(LETTER_LABELS, o, o), short: PERMISSION_SHORT[o] ?? forWord(LETTER_SHORT, o, o), ...(costs[o] === undefined ? {} : { cost: costs[o] }) }));
    return [...named, ...(takesWords(q) ? [REFUSE] : []), ...(q.input === undefined ? [] : shows(q))];
  }
  // A one-letter option is its own key (`y`/`n` confirmations) and reads as the word it stands for — `y yes
  // n no`, never `y y  n n` (the owner's screenshot); longer ones take their place's digit. A letter with no word of
  // its own here reads as what its card says it does: the stopped card's footer read `S S` (walk 2, 2026-11-28).
  const named = q.options.map((o, i) => ({ key: o.length === 1 ? o : forWord(VERB_KEYS, o, String(i + 1)), answer: o, short: shortOf(q, o), ...rowOf(q, o) }));
  // The `v` and `e` rows are a permission's. A question that carries its call's change (the chat's own edit,
  // `tools/types.ts shown`) draws it, and names `v` on the cut line only where there is more of it to show.
  return [...named, ...tail(q)];
};

/** The choices that send an answer straight to the daemon — what a digit picks by its place. */
export const answerable = (q: Question): readonly CardChoice[] => choicesFor(q).filter((c) => c.answer !== '');

/** An answer in the words its card shows; one of a card that is not here, in the words such an answer has anywhere. */
export const wordOf = (q: Question | undefined, answer: string): string =>
  (q === undefined ? undefined : answerable(q).find((c) => c.answer === answer)?.label) ?? forWord({ ...LETTER_LABELS, ...PERMISSION_LABELS }, answer, answer);

const answerLists = new WeakMap<Question, readonly string[]>();
/** Those answers alone, in the card's order: what any other list of them numbers. One list for one card, so a row that
 *  holds it is not read again each frame. */
export const answersOf = (q: Question): readonly string[] => {
  const kept = answerLists.get(q) ?? answerable(q).map((c) => c.answer);
  answerLists.set(q, kept);
  return kept;
};

/** The choices the arrows actually land on: the answers, and the row that opens the composer. Never the quiet
 *  ones — `v diff` and `e edit` show you something rather than settle anything, and live in the key row. */
export const walkable = (q: Question): readonly CardChoice[] => choicesFor(q).filter((c) => c.answer !== '' || c.words === true || c.send === true);

/** The options ticked on a card that takes several, in the card's order. */
export const tickedOn = (ui: Pick<Ui, 'ticks'>, q: Question): readonly string[] => q.options.filter((o) => ui.ticks?.[q.questionId]?.includes(o) === true);
/** The ticks with one option of this card ticked, or unticked where it was. */
export const toggled = (ticked: readonly string[], option: string): readonly string[] => (ticked.includes(option) ? ticked.filter((o) => o !== option) : [...ticked, option]);

/** Which walkable row the bar stands on: `ui.choice`, held to the last row. The number outlives a card answered
 *  from another client, and the next card may have fewer rows than the one it was walked on. */
export const barAt = (q: Question, choice: number): number => Math.min(choice, walkable(q).length - 1);

type Over = Pick<Ui, 'draftHeld' | 'wordsOver' | 'movedTo' | 'choice'>;
const wordsCame = (ui: Pick<Ui, 'wordsOver'>, id: string): boolean => ui.wordsOver?.includes(id) === true;
/** Words came over this card: whatever answer you had moved to is yours no more. */
export const wordsAtCard = (ui: Pick<Ui, 'wordsOver'>, id: string): Pick<Ui, 'wordsOver' | 'movedTo'> => ({ wordsOver: wordsCame(ui, id) ? ui.wordsOver : [...(ui.wordsOver ?? []), id], movedTo: undefined });
/** The bar moved to a row of a card that words came over: said only there, as Enter needs it nowhere else. */
export const movedOver = (ui: Over, id: string, choice: number): Pick<Ui, 'movedTo'> => (ui.draftHeld === true || wordsCame(ui, id) ? { movedTo: { id, choice } } : {});

/** **Enter after words is theirs**, a kept line's or ones that went nowhere, so it takes no answer until you move to one. On the row
 *  for your own words it only opens the row. */
export const enterOff = (ui: Over, q: Question): boolean => {
  const at = barAt(q, ui.choice);
  if ((ui.draftHeld !== true && !wordsCame(ui, q.questionId)) || walkable(q)[at]?.words === true) return false;
  return ui.movedTo?.id !== q.questionId || ui.movedTo.choice !== at;
};

type OnScreen = { readonly question: Question | null; readonly login: Login | null };
/** What the card on screen is known by; a lapsed login is a card too, under any question. */
export const cardIdOf = ({ question, login }: OnScreen): string => question?.questionId ?? (login === null ? '' : `login:${login.candidate}`);

/** **A card that came while you were typing waits for you to pause** (`engine/card-ready.ts`): it would take the line from
 *  under your hands, so it is not drawn yet. The corner and the bar say it is there. */
export const cardWaits = (ui: Pick<Ui, 'cardKeys'>, q: Question): boolean => ui.cardKeys?.held === true && ui.cardKeys.id === q.questionId;

type Up = Pick<Ui, 'cardKeys' | 'cardHidden' | 'focus' | 'attached'>;
/** A card is on the screen, whether or not it has your keys yet. */
export const cardUp = (ui: Up, q: Question | null): q is Question => q !== null && ui.cardHidden !== q.questionId && !holdingKeys(ui) && !cardWaits(ui, q);

/** A card is up and has your keys: whatever is typed is its own, and your line is put aside until it goes. */
export const cardHolds = (ui: Up, q: Question | null): q is Question => cardUp(ui, q) && cardTakes(ui, { question: q, login: null });

/** Whether your keys are this card's yet (`Ui.cardKeys`). A key card has them as soon as it is up: a pasted key belongs in
 *  its field and nowhere else, and only Enter sends it. So has a hidden one, whose keys only bring it back. */
export const cardTakes = (ui: Pick<Ui, 'cardKeys' | 'cardHidden'>, card: OnScreen): boolean =>
  ui.cardKeys === undefined || (card.question?.secret === true && !cardWaits(ui, card.question)) || (card.question !== null && ui.cardHidden === card.question.questionId) || (ui.cardKeys.id === cardIdOf(card) && ui.cardKeys.drawn && !ui.cardKeys.held);

type Addressed = Pick<Ui, 'answering' | 'choice' | 'cardHidden' | 'cardKeys' | 'draftHeld' | 'rowLeft'>;

/** The card is **addressed**: the line typed next is its answer, and every letter is a letter of it. Two ways to
 *  be there, one reading, because the keys, the router and the composer's own line all have to agree on what
 *  Enter will do (R7): you took the field — Space, `s`, ⏎ on it, the arrows landing on it (`ui.answering`) — or
 *  the bar is already standing on it. The second is where every words-only card puts it before you press a key,
 *  and where "▸ Type your answer" said it was while the owner's answer was filed as task #2 and a second worker
 *  was spawned for a sentence (D2, 2026-09-16). The 2026-09-03 rule holds untouched where the bar stands on a
 *  choice: there a typed line is new work and `y` still allows, because a card that quietly eats a brief is how
 *  three task lines became one worker. Never while the card is hidden: a card nobody can see takes nothing, and
 *  the composer says how to bring it back rather than that it is listening. Over a line you had begun only the first way
 *  counts: the next letter is more of that line until you go to the field yourself. After an Esc out of the row (`rowLeft`), too. */
export const addressedCard = (ui: Addressed, q: Question | null): q is Question => {
  if (!takesWords(q) || ui.cardHidden === q.questionId || !cardTakes(ui, { question: q, login: null })) return false;
  return ui.answering === q.questionId || (ui.draftHeld !== true && ui.rowLeft !== q.questionId && walkable(q)[barAt(q, ui.choice)]?.words === true);
};

/** **A secret card has the line** (task row 85): what you type is its answer whatever it starts with. A password that
 *  began with `!` ran as a shell line and one that began with `/` went out as a command — both in the clear, on the
 *  screen and in the record — because the router reads those two first (`derive.ts plainRoute`). */
export const secretTakes = (ui: Addressed, q: Question | null): q is Question => q?.secret === true && addressedCard(ui, q);

/** **Shell mode** (task row 85; the owner, 2026-10-07: "so that people understand that they are running shell
 *  commands"): the line typed is a `!` line, which runs as you on this machine and reaches no model
 *  (`front.ts shellTurn`). The composer wears the `shell` ink for it and the bar's hint says it in words; never
 *  while a card has the line, whose words are its answer whatever they start with. */
export const typingShell = (text: string, ui: Addressed, q: Question | null): boolean =>
  text.startsWith('!') && !addressedCard(ui, q);

/** The one line that says a card also takes words (R27: "allow, deny, or type something else"). A words-only
 *  card is addressed from the start (`addressedCard`), so the reader is told to type, not to press Enter first. */
export const typedHint = (q: Question): string => {
  if (q.options.length === 0) return 'type your answer — Enter sends it';
  if (q.kind === 'permission') return 'space, then what to do instead — Enter refuses with your words';
  if (q.several === true) return 'more than one can be right: a number ticks or unticks its answer';
  return q.kind === 'plan' ? 'or type feedback — Enter plans again' : '';
};
