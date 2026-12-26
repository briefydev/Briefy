// The keys that answer a card (§4a S5): arrows walk the choices, a letter goes to its own, Enter takes the one
// you are on, a digit answers directly, and what you type instead becomes the answer in your own words. The login card's
// keys live here too, because the two cards stand in the same place.
import { addressedCard, answerable, barAt, blankDraft, cardHolds, choicesFor, enterOff, movedOver, tickedOn, toggled, walkable, type CardChoice } from './card-model.js';
import { takesWords } from './derive.js';
import { NO_WRAP, placeOf, wrapDraft } from './draft.js';
import type { Command, KeyContext, Ui } from './keymap.js';
import { OPTION_DIGITS } from './keys.js';
import { pickedSaid } from '../core/card-words.js';
import { MASKED } from '../core/events.js';
import { forWord } from '../core/schema.js';
import type { Login, Question } from './state.js';

const p = (patch: Partial<Ui>): Command => ({ type: 'patch', patch });
const rpc = (method: string, params: unknown, said?: string): Command => ({ type: 'call', method, params, ...(said === undefined ? {} : { said }) });

/** What the corner says once a card is answered (§6). A dialog that closes with nothing said leaves you asking
 *  whether the key landed — and the card is the one thing on the screen that arrived unasked. It rides the call
 *  and is said when the daemon has answered ok: said on the key, it stood over `rejected: no such question`. */
const SAID: Readonly<Record<string, string>> = { allow: 'allowed once', session: 'allowed for the rest of its session', project: 'allowed in this project from now on', always: 'allowed, and remembered', deny: 'denied', y: 'yes', n: 'no' };

/** What `question.answer` is sent for an answer: the answer goes to the repo that asked (17.1) — a card from another
 *  repo is drawn here with its name, and its asker is that repo's. The click path (`engine/switch.ts answerCardIn`)
 *  said so from the start, the keys never did, and every `y` at such a card was refused (#79, 2026-09-20). The
 *  shell's card (`clients/say-answer.ts`) sends the same. `picked`: each answer to a card that takes several. */
export const answerParams = (q: Question, answer: string, picked?: readonly string[]): Readonly<Record<string, string | readonly string[]>> => ({ questionId: q.questionId, answer, ...(picked === undefined ? {} : { picked }), ...(q.repo === undefined || q.repo === '' ? {} : { repo: q.repo }) });

/** The words for an answer taken, in the corner and in the shell alike: what it makes true, else what it is. A
 *  secret card's words are said as dots (T43). */
export const saidFor = (q: Question, answer: string): string => `${q.taskId === undefined ? 'briefy' : `#${q.taskId}`} · ${q.secret === true ? MASKED : forWord(q.outcomes ?? {}, answer, forWord(SAID, answer, answer))}`;

export const answerWith = (q: Question, answer: string): Command[] => [rpc('question.answer', answerParams(q, answer), saidFor(q, answer)), p({ choice: 0, answering: null, cardHidden: null, modalScroll: 0 })];

/** Every option ticked on the card, sent as its answer; with none ticked nothing goes, and that is said. */
const sendTicked = (c: KeyContext, q: Question): Command[] => {
  const picked = tickedOn(c.ui, q);
  if (picked.length === 0) return [{ type: 'say', text: 'nothing is ticked yet: a number ticks its answer', note: 'hint' }];
  const answer = pickedSaid(picked);
  return [rpc('question.answer', answerParams(q, answer, picked), saidFor(q, answer)), p({ choice: 0, answering: null, cardHidden: null, modalScroll: 0 })];
};

/** An option of a card that takes several, ticked or unticked, with the bar on it. */
export const tick = (ui: Ui, q: Question, option: string): Command => {
  const choice = walkable(q).findIndex((ch) => ch.answer === option);
  return p({ ticks: { ...ui.ticks, [q.questionId]: toggled(tickedOn(ui, q), option) }, choice, answering: null, ...movedOver(ui, q.questionId, choice) });
};

/** A key that names a choice: its own letter, or the digit of its place in the walkable list. */
const hotAnswer = (q: Question, input: string): string | null => {
  const hot = choicesFor(q).find((c) => c.key === input && c.answer !== '');
  if (hot !== undefined) return hot.answer;
  const index = OPTION_DIGITS.indexOf(input);
  return index >= 0 ? (answerable(q)[index]?.answer ?? null) : null;
};

/** y → allow, n → deny, a → always even on a card that lost its kind (a reconnect, an older daemon). */
const SYNONYMS: Readonly<Record<string, string>> = { y: 'allow', n: 'deny', a: 'always' };

/** The label the keymap answers with for one typed key, or null when the key is not an answer — the room's keys,
 *  and the shell's too: a key at `briefy say --wait`'s card, and a bare `briefy say y` (`clients/say-card.ts`). */
export const answerFor = (q: Question, input: string): string | null => {
  if (q.options.includes(input)) return input;
  if (q.options.length === 0) return input === 'y' || input === 'n' ? input : null;
  const synonym = SYNONYMS[input];
  if (synonym !== undefined && q.options.includes(synonym)) return synonym;
  return hotAnswer(q, input);
};

/** Landing on the field addresses the card, so the line typed into it is that card's answer; stepping off it
 *  un-addresses the card, so a line typed anywhere else is new work again. The field lights and takes the caret
 *  exactly when the arrows are on it - there is one cursor on the floor and it is where you are looking. */
const BACK = -1;
const FORTH = 1;
const STILL = 0;

/** Which way the bar moves: back on `↑` `←` and Shift-Tab, forth on `↓` `→` and Tab, nowhere on anything else. */
const stepOf = (c: KeyContext): number => {
  if (c.key.upArrow || c.key.leftArrow || (c.key.tab && c.key.shift)) return BACK;
  return c.key.downArrow || c.key.rightArrow || c.key.tab ? FORTH : STILL;
};

const moved = (c: KeyContext, o: { readonly walk: readonly CardChoice[]; readonly at: number; readonly id: string }): Command[] | null => {
  const step = stepOf(c);
  if (step === STILL) return null;
  const choice = (o.at + step + o.walk.length) % o.walk.length;
  return [p({ choice, answering: o.walk[choice]?.words === true ? o.id : null, ...movedOver(c.ui, o.id, choice) })];
};

/** Out of the own-words row, its words kept (`engine/card-line.ts`): to a neighbour, or with no step (Esc) onto the row
 *  itself, so the bar is never on an answer you did not go to. Null where the row is the card's only
 *  one, or no card has the line: there is nowhere to go. */
export const leaveRow = (c: KeyContext, step: number): Command[] | null => {
  const q = c.question;
  if (!addressedCard(c.ui, q) || q.secret === true) return null;
  const walk = walkable(q);
  const choice = (barAt(q, c.ui.choice) + step + walk.length) % walk.length;
  return walk.length <= 1 ? null : [p({ choice, answering: null, ...(step === STILL ? { rowLeft: q.questionId } : movedOver(c.ui, q.questionId, choice)) })];
};

/** A bare ↑ on the first line of what is typed, or ↓ on the last: there is no line further that way. */
const atEdge = (c: KeyContext): boolean => {
  const { key, editor } = c;
  if (key.shift || key.meta || key.ctrl || (!key.upArrow && !key.downArrow)) return false;
  const rows = wrapDraft(editor.text, c.wordCols ?? NO_WRAP);
  return placeOf(rows, editor.cursor).row === (key.upArrow ? 0 : rows.length - 1);
};

/** The arrows in a row with words in it: they move the caret as in the composer, and at its first or last line they
 *  leave the row. Tab leaves it from anywhere. */
export const ownRowKey = (c: KeyContext): Command[] | null => {
  if (c.popup !== null || !addressedCard(c.ui, c.question)) return null;
  if (c.key.tab) return leaveRow(c, stepOf(c));
  return atEdge(c) ? leaveRow(c, stepOf(c)) : null;
};

/** ⇧↑ and ⇧↓ move what is asked a row, where it is longer than the card shows: the bare arrows walk the answers. */
const scrolled = (c: KeyContext): Command[] | null => {
  const by = c.key.upArrow ? BACK : c.key.downArrow ? FORTH : STILL;
  return c.question !== null && c.key.shift && by !== STILL ? [{ type: 'scroll-modal', by, unit: 'rows' }] : null;
};

/** An Enter that answers nothing says so, and what does. */
const enterIsOff = (q: Question): Command => ({ type: 'say', text: `Enter answers after ↑ or ↓ moves to an answer. A number ${q.several === true ? 'ticks its answer' : 'answers at once'}.`, note: 'hint' });

/** The row Enter is pressed on, taken: the field opened, the ticked sent, an option ticked, or the answer given. */
const taken = (c: KeyContext, q: Question, at: number): Command[] | null => {
  const chosen = walkable(q)[at];
  if (chosen === undefined) return null;
  // Enter on the field opens it, which is what landing on it with the arrows does — a card whose field is its
  // only row is never landed on, so Enter was the one way in and it did nothing (#62). Once open, Enter on the
  // empty field does nothing: it is already waiting to be typed into.
  if (chosen.words === true) return c.ui.answering === q.questionId ? null : [p({ answering: q.questionId, choice: at })];
  if (chosen.send === true) return sendTicked(c, q);
  return q.several === true ? [tick(c.ui, q, chosen.answer)] : answerWith(q, chosen.answer);
};

/** ↑↓ ←→ and Tab walk the choices you can land on; Enter takes the one the bar is on. Taking the `words` row
 *  answers nothing — it puts the caret in the row, and the line typed there is the answer. Null: not a movement key. */
const cardNav = (c: KeyContext): Command[] | null => {
  const q = c.question;
  if (!q) return c.key.return ? loginKey(c, '') : null;
  const walk = walkable(q);
  if (walk.length === 0) return null;
  const at = barAt(q, c.ui.choice);
  if (c.key.return && blankDraft(c.editor.text)) return enterOff(c.ui, q) ? [enterIsOff(q)] : taken(c, q, at);
  return moved(c, { walk, at, id: q.questionId });
};

/** Space on a card that takes words: your next line is its answer, and the composer's hint says so. The key
 *  table has always documented this gesture ("or space, then your words"); until now nothing implemented it and
 *  *every* typed line was eaten by the card instead (the owner, 2026-09-03). **The words row's own digit does the
 *  same** (2026-09-16): every row of a card reads `N. label` now, and a `4.` that a `4` did not reach would be
 *  the one number on the card that is not a key. The shell's card opens its words on the same keys. */
export const opensWords = (q: Question, input: string): boolean => takesWords(q) && (input === ' ' || input === 's' || input === OPTION_DIGITS[walkable(q).findIndex((ch) => ch.words === true)]);

export const addressCard = (c: KeyContext): Command[] | null => {
  const q = c.question;
  if (q === null || !opensWords(q, c.input)) return null;
  // The key does what the arrows do: it lands on the field, so the caret is visibly in it.
  return [p(inRow(q))];
};

/** The keys in a card's own-words row. */
export const inRow = (q: Question): Partial<Ui> => {
  const at = walkable(q).findIndex((ch) => ch.words === true);
  return { answering: q.questionId, ...(at < 0 ? {} : { choice: at }) };
};

/** A question that only shows its change (the chat's own edit) has nothing to rewrite: `e` is a plan's or a permission's. */
const edits = (q: Question): boolean => q.kind === 'plan' || (q.kind === 'permission' && q.input !== undefined);

/** The number of the row that sends the ticked options. */
export const sendsTicked = (q: Question, input: string): boolean => q.several === true && input !== '' && input === OPTION_DIGITS[walkable(q).findIndex((ch) => ch.send === true)];

/** A key the card itself reads, or the one that lists every key. */
const cardReads = (q: Question, input: string): boolean =>
  answerFor(q, input) !== null || opensWords(q, input) || sendsTicked(q, input) || input === '?' || (input === 'v' && q.input !== undefined) || (input === 'e' && edits(q));

/** Words at a card's set answers: they are your line's. Several characters at once are never its keys, so text sent in
 *  one piece cannot answer it. */
export const wordsAt = (q: Question | null, input: string): q is Question => q !== null && input.trim() !== '' && (input.length > 1 || !cardReads(q, input));

/** What writes in a line, or reads one to write in. */
const WRITES: ReadonlySet<Command['type']> = new Set(['edit', 'edit-draft', 'paste-picture', 'unqueue', 'complete', 'submit']);
const opens = (cmd: Command, id: string): boolean => cmd.type === 'patch' && cmd.patch.answering === id;
const writes = (cmd: Command): boolean => WRITES.has(cmd.type) || (cmd.type === 'patch' && (cmd.patch.search ?? null) !== null);

/** **With a card up there is no line but its own row.** A chord that would write in one goes nowhere while the bar is on a
 *  set answer: it never begins a line you cannot see. Letters never come this far (`engine/card-ready.ts`: they are your
 *  line's). A picture opens the row, or with none is your line's (`engine/draft-files.ts`). */
export const onCard = (c: KeyContext, commands: Command[]): Command[] => {
  const q = c.question;
  if (!cardHolds(c.ui, q)) return commands;
  const row = takesWords(q) ? inRow(q) : null;
  const { questionId } = q;
  if (addressedCard(c.ui, q)) return commands;
  if (commands.some((cmd) => opens(cmd, questionId))) return commands;
  const picture = commands.filter((cmd) => cmd.type === 'paste-picture');
  return picture.length > 0 ? [...(row === null ? [] : [p(row)]), ...picture] : commands.filter((cmd) => !writes(cmd));
};

/** A card put away with Esc is **hidden, not answered** (§6): it is still pending, its row is still blocked, and
 *  the keys that would have answered it bring it back first — Enter, Space, and the digit or letter of one of its
 *  answers, which lands the bar on that row without taking it. Answering a card nobody can see is the one thing
 *  a hidden card must never allow; before the digits brought it back, `1` typed at a hidden plan card went to
 *  the daemon as a chat line and was answered "1 isn't something I can act on" (the owner, 2026-09-16). Every
 *  other key falls through to the composer.
 *
 *  **Only on an empty composer** (T36 row 3). A line being typed is the composer's: Enter sends it, Space and a
 *  digit are letters of it. Before, Enter on "open linkedin.com" brought the card back and the line stayed on
 *  the composer, unsent — a card put away with Esc must not swallow the next task (the owner, 2026-09-20). */
const hidden = (c: KeyContext): Command[] | null => {
  const q = c.question;
  if (c.ui.cardHidden === null || c.ui.cardHidden !== q?.questionId) return null;
  if (!blankDraft(c.editor.text)) return [];
  if (c.key.return || c.input === ' ') return [p({ cardHidden: null })];
  // An answer's own letter, or the digit any row carries: both are the row's keys once the card is back.
  const row = walkable(q).findIndex((ch, i) => c.input !== '' && ((ch.answer !== '' && ch.key === c.input) || OPTION_DIGITS[i] === c.input));
  return row < 0 ? [] : [p({ cardHidden: null, choice: row, ...movedOver(c.ui, q.questionId, row) })];
};

/** Addressed by the bar alone, the legend still says `space answer in words`: Space on the empty field takes the
 *  field the way the arrows do (`answering`), and is never the first blank of the answer. Every other key is a
 *  letter of it. */
const spaceOnField = (c: KeyContext, q: Question): Command[] | null => (c.input === ' ' && blankDraft(c.editor.text) && c.ui.answering !== q.questionId ? addressCard(c) : null);

/** **The queue** (2026-09-25): `→` brings the next waiting card to the front and `←` the one before, while more
 *  than one waits — the title says how many (`cockpit-modals.ts moreOf`). The next card opens at its top with the
 *  bar on its first row: a bar carried over from another card's rows stands on an answer nobody chose. With one
 *  card, the two walk its rows as they always did. */
const queued = (c: KeyContext): Command[] | null => {
  if (c.cards <= 1 || !blankDraft(c.editor.text) || (!c.key.leftArrow && !c.key.rightArrow)) return null;
  return [{ type: 'defer-card', ...(c.key.leftArrow ? { back: true as const } : {}) }, p({ choice: 0, answering: null, modalScroll: 0 })];
};

/** What is asked scrolled, the queue, then the answers walked. */
const walked = (c: KeyContext): Command[] | null => scrolled(c) ?? queued(c) ?? cardNav(c);

/** Every key an open card takes, in order: bringing a hidden one back, the queue, movement, the address, then a
 *  digit that answers or a letter that picks, then the composer. The page keys never reach here — they read the dialog itself, and
 *  `scrollKey` answers them before anything else does (§1). */
export const cardFocusKey = (c: KeyContext): Command[] | null => {
  const first = hidden(c);
  if (first !== null) return first.length > 0 ? first : null;
  const nav = walked(c);
  if (nav !== null) return nav;
  // Once the card is addressed every letter is a letter of your answer — `y` is not "yes" in the middle of a
  // word, and `s` is not "say" when you are already saying something. The editor takes them. Addressed is read
  // off the bar as much as off `answering` (`addressedCard`): a words-only card's only row is the field and the
  // bar stands on it from the start, so the first letter typed at it is the first letter of the answer — not a
  // brief for a second worker, which is what it became (D2, the owner, 2026-09-16). On a mixed card with the
  // bar on `Yes, once` nothing here changes: `y` picks and any other letter is new work (2026-09-03).
  if (addressedCard(c.ui, c.question)) return spaceOnField(c, c.question);
  const addressed = addressCard(c);
  if (addressed !== null) return addressed;
  const plain = !c.key.ctrl && !c.key.meta && c.input !== '';
  return plain ? cardAnswer(c, c.input) : null;
};

/** **A letter picks, and Enter answers**: it may be the first of a word (`engine/inputs.ts`), so it sends nothing. */
const picked = (c: KeyContext, q: Question, answer: string): Command[] | null => {
  const choice = walkable(q).findIndex((ch) => ch.answer === answer);
  return choice < 0 ? null : [p({ choice, ...movedOver(c.ui, q.questionId, choice) })];
};

/** A digit takes its option, or ticks it where the card takes several; a letter only moves to it. */
const optionKey = (c: KeyContext, q: Question, input: string): Command[] | null => {
  const chosen = answerFor(q, input);
  if (chosen === null) return null;
  if (!OPTION_DIGITS.includes(input)) return picked(c, q, chosen);
  return q.several === true ? [tick(c.ui, q, chosen)] : answerWith(q, chosen);
};

const cardKey = (c: KeyContext, input: string): Command[] | null => {
  const q = c.question;
  if (!q) return null;
  if (input === 'v' && q.input !== undefined) return [p({ detail: !c.ui.detail })];
  // A plan is a **document on disk**, so `e` opens it in your editor — the same thing `^G` does — and the card
  // re-reads the file before it runs anything. Dumping the plan's own JSON into the composer, which is what the
  // generic `e` does for every other card's input, would be editing a copy nothing reads (§1).
  if (input === 'e' && q.kind === 'plan') return [{ type: 'edit-plan' }];
  if (input === 'e' && edits(q)) return [p(inRow(q)), { type: 'edit', action: { type: 'set', text: `edit:${JSON.stringify(q.input)}` } }];
  return sendsTicked(q, input) ? sendTicked(c, q) : optionKey(c, q, input);
};

/** `l` signs in — or, for a key refused, runs `/key` for a new one — `u` switches to the login that still works, `n` puts the
 *  card away. */
const loginAct = (l: Login, input: string): Command[] | null => {
  if (input === 'l' && l.key !== undefined) return [{ type: 'dismiss-login' }, { type: 'edit', action: { type: 'set', text: `/key ${l.key.word}` } }, { type: 'submit' }];
  if (input === 'l') return l.signIn === null ? [{ type: 'say', text: `sign in with ${l.model}'s own CLI, then /use it again` }] : [{ type: 'sign-in', candidate: l.candidate, program: { command: l.signIn.command, args: l.signIn.args } }];
  if (input === 'u' && l.alternative !== null) return [{ type: 'dismiss-login' }, rpc('front.select', { id: l.alternative.id })];
  return input === 'n' ? [{ type: 'dismiss-login' }] : null;
};

/** The login card's keys: a letter lights its row, and Enter does what the lit one says. A question and a lapsed login
 *  can be up together; the frame draws the question, so the keys are its. */
const loginKey = (c: KeyContext, input: string): Command[] | null => {
  const l = c.login;
  if (!l || c.question) return null;
  if (!c.key.return) return loginAct(l, input) === null ? null : [p({ loginPick: { id: l.candidate, key: input } })];
  const act = c.ui.loginPick?.id === l.candidate ? loginAct(l, c.ui.loginPick.key) : null;
  return act === null ? null : [p({ loginPick: undefined }), ...act];
};

const cardAnswer = (c: KeyContext, input: string): Command[] | null => loginKey(c, input) ?? cardKey(c, input);
