// Everything the cockpit opens as a dialog (§0 "Modal (settings, pickers larger than 2 items, cards)"), as
// models: which kind of the reference CLI's dialogs each is, what it says about itself, what rows it holds,
// which one it is on, and what keys it answers. `cockpit-dialog.ts` places them; `dialog.ts` is the grammar.
//
// **Why this file exists at all.** The cockpit drew exactly one kind of dialog — a popup with more items than
// the composer's line could hold — and nothing else. So `/model` ran, opened the front picker, and the cockpit
// drew no picker: the command "did nothing" (§4.10). The same was true of the mode dial and of a permission
// card. Four things could be waiting for an answer with nothing on screen asking for one.
//
// **One component, only the content changes** (row 10, the owner, 2026-09-16). Every builder here fills the same
// `Modal`; none draws a shape of its own. The models come from `card-model.ts`, `roles.ts` and `modes.ts` exactly
// as the floor's did (R7), and the keys, the answers, the events and the routing are untouched — this file
// decides what a dialog says, never what a key does.
import { workLabel } from '../../core/goal.js';
import { usageModal } from './usage-card.js';
import { runsNoWorker } from '../../workers/adapter.js';
import { spawns } from '../../harness/roles.js';
import { DIAL_SAID, PROFILES } from '../../harness/modes.js';
import { commandDialog } from './command-dialog.js';
import { searchedPicker } from '../picker-search.js';
import { MENU_COMMANDS } from '../../core/commands.js';
import { c, widthOf, type Cell } from '../paint/model.js';
import { ROLE_LABEL, SHOWN_ROLES, type Role } from '../../core/roles.js';
import { keyOffers, LOCAL_OFFER, localOffered, pickerBar, pickTarget } from '../derive.js';
import { addressedCard, barAt, blankDraft, choicesFor, walkable } from '../card-model.js';
import { secretCard } from './secret-card.js';
import type { MenuItem } from '../menu.js';
import type { FrontListResult } from '../../core/rpc.js';
import { apiHeadingOf, groupedRows, offerLabel, offerSaid, WELCOME, type Paid } from './picker-rows.js';
import { OPTION_DIGITS } from '../keys.js';
import { riskOf } from '../forms.js';
import type { Question } from '../state.js';
import { browseRows, type Browse } from '../browse.js';
import { cardShown, menuShown, openModals, pickerShown, viewShown } from '../modal-stack.js';
import { about, ABOUT_INDENT, BLANK, indented, legend, menuRows, options, quiet, sentence, type Key, type Kind, type MenuRow, type Option } from './dialog.js';
import { wideIn } from './cockpit-dialog.js';
import { changeIn, diffLineRows, EDIT_ROWS, longEdit, type DiffLine } from './edit-diff.js';
import { eventModal } from './cockpit-event.js';
import { timelineDialog, turnLines } from './overlay.js';
import { currentOf, groupOf, rideOf, rowName } from './model-words.js';
import { settingsDialog, settingsIn } from './settings-dialog.js';
import type { FrameInput } from './frame.js';
import type { Modal, ModalId } from './cockpit.js';
import { newTaskModal } from './new-form-modal.js';
import { taskModelPicker } from '../task-setup.js';
import { confirmModal } from './confirm-modal.js';

/** `↑↓ select` and `esc close` — every dialog answers its own keys on its own legend (§6 "no dead ends"). */
/** The heading the offered model on this machine is drawn under. */
const LOCAL_PAID: readonly Paid[] = ['local'];
const WALK: Key = { key: '↑↓', word: 'select' };
const CLOSE: Key = { key: 'esc', word: 'close' };

/** What `menuRows` measures its name column off: the widest line the menu could ever list, so the column never
 *  jumps as typing narrows the list (§12 decision 5, and the reference's own fixed column). */
const MENU_WIDEST = Math.max(...MENU_COMMANDS.map((cmd) => widthOf(`${cmd.name} ${cmd.args}`.trim())));
const MODEL_LABELS = new Map(SHOWN_ROLES.map((role) => [`Model · ${ROLE_LABEL[role]}`, ROLE_LABEL[role]]));

/** Keep role names whole in the existing name column; search labels and actions remain the Deck's. */
const deckRow = (item: MenuItem): MenuRow => {
  const role = item.hint === 'action' ? MODEL_LABELS.get(item.label) : undefined;
  return { typed: role ?? item.label, help: role === undefined ? item.help : `model · ${item.help}` };
};

/** The `/` command menu: the dock's rows above the composer (`dock-above.ts`), never a box over the panes —
 *  §4.10 said "the menu is a modal"; that was herdr's shape, and the owner's word today replaces it. Each row is
 *  what you would type and what it does; a row that is only the name repeats what you have already typed, so
 *  the arguments and the help are what make the menu worth opening. Type-to-filter is the composer's own. */
const menuModal = (f: FrameInput, o: Widths): Modal | null => {
  const popup = menuShown(f);
  if (popup === null) return null;
  const items = popup.items.map((item) => (typeof item === 'string' ? { typed: item, help: '' } : popup.kind === 'deck' ? deckRow(item) : { typed: item.hint === '' ? item.label : `${item.label} ${item.hint}`, help: item.help }));
  const help = popup.kind === 'menu' ? quiet('↵ open · ? full help · esc back', { room: o.dock, kind: 'menu' }) : [];
  const drawn = menuRows(items.length === 0 ? [{ typed: 'No matches', help: 'Try another word' }] : items, { bar: popup.index, room: o.dock, widest: MENU_WIDEST, shown: Math.max(1, o.menuRoom - help.length), ...(popup.kind === 'menu' ? { cut: 'clauses' as const } : {}) });
  return { id: 'menu', kind: 'menu', title: popup.kind, cells: [...drawn.rows, ...help], picks: [...drawn.picks, ...help.map(() => null)] };
};

/** The front picker, which is what `/model` opens: every candidate, and who the choice is for. Without this the
 *  command opened a picker onto a surface that drew none.
 *
 *  The title and the target are one reading (`pickTarget`): until a front has been chosen at all the picker is
 *  for **you** alone, and the title used to say `worker` while every key was answering for the front. The roles
 *  are its chips — which role the choice is for is the picker's own question, and a chip is how you move it —
 *  and every row is the reference's: the model, `✔` in the green on the current one, and where it comes from in
 *  a quiet column after the widest name. */
const pickerModal = (f: FrameInput, o: Widths): Modal | null => {
  const original = pickerShown(f);
  if (original === null) return null;
  const nested = taskModelPicker(f.ui);
  const role = nested ? 'worker' : pickTarget(original, f.ui.pickFor);
  const one = pickerFor(f, o, { original, nested, role });
  // **One width from tab to tab**: the same picker on its other role tabs goes with it, and the box is as wide as the
  // widest (`cockpit-dialog.ts modalBox`). Measured on one tab, the worker's came out wider than the reviewer's and Tab
  // left the chat showing at its sides (the third walk).
  return nested || !original.chosen ? one : { ...one, alike: SHOWN_ROLES.filter((r) => r !== role).map((r) => pickerFor(f, o, { original, nested, role: r })) };
};

/** The picker on one role's tab. */
const pickerFor = (f: FrameInput, o: Widths, at: { readonly original: FrontListResult; readonly nested: boolean; readonly role: Role }): Modal => {
  const { original, nested, role } = at;
  const narrowed = searchedPicker(original, f.ui.pickQuery, role);
  const fronts = narrowed.list;
  const bar = pickerBar(fronts, narrowed.indexes.indexOf(f.ui.pick), role);
  const row = fronts.roles.find((r) => r.role === role);
  const rows: readonly Option[] = [
    ...fronts.fronts.map((x) => {
      const is = currentOf(x, role, row);
      const description = rideOf(x, { said: true, why: is.why });
      return { label: `${rowName(x)}${spawns(role) && runsNoWorker(x.id) ? ' · chat only' : ''}`, ...(description === '' ? {} : { description }), ...(is.current ? { current: true } : {}) };
    }),
    // Your own API keys (task row 109): one to paste where a vendor has none, one to turn on where it is off.
    ...keyOffers(fronts).map((k) => ({ label: offerLabel(k), description: offerSaid(k) })),
    // A model on this machine, where none is listed (outside first-run test, 2026-12-11).
    ...(localOffered(fronts) ? [{ label: LOCAL_OFFER.label }] : []),
  ];
  const paid: readonly Paid[] = [...fronts.fronts.map((x) => x.quota), ...keyOffers(fronts).map((): Paid => 'api'), ...(localOffered(fronts) ? LOCAL_PAID : [])];
  // Headed off the whole list: a CLI row this role does not list (`picker-search.ts unfit`) still names its models' group.
  const drawn = groupedRows({ items: rows, paid, bar, room: o.wide, identities: fronts.fronts, planHeadings: fronts.fronts.map((x) => groupOf(x, original.fronts)), apiHeading: apiHeadingOf(original.keys) });
  const notice = fronts.notice ? [...quiet(fronts.notice, { room: o.wide, kind: 'opened' }), BLANK] : [];
  return {
    id: 'picker',
    kind: 'opened',
    ...pickerChrome(fronts, role, { nested }),
    cells: [...notice, ...drawn.cells, ...(narrowed.indexes.length === 0 ? quiet('No matching models. Change the search or press Esc to clear it.', { room: o.wide, kind: 'opened' }) : [])],
    picks: [...notice.map(() => null), ...drawn.picks.map((pick) => pick === null ? null : narrowed.indexes[pick] ?? null)],
    at: notice.length + Math.max(0, drawn.picks.indexOf(bar)),
    ...(f.ui.pickQuery === undefined || f.ui.pickQuery === null ? {} : { input: f.ui.pickQuery, placeholder: 'Search models and payment routes', inputMark: '⌕' }),
  };
};

const pickerChrome = (fronts: FrontListResult, role: Role, o: { readonly nested: boolean }): Pick<Modal, 'title' | 'description' | 'sections' | 'section' | 'keys'> => {
  const keys: readonly Key[] = [{ key: '↵', word: 'choose' }, { key: '/', word: 'search' }, { key: 'pgup/pgdn', word: 'page' }];
  if (o.nested) return { title: 'worker for new tasks', description: 'Choose a model on your plan or API key. This sets the worker for new tasks.', keys: [...keys, { key: 'esc', word: 'back' }] };
  if (!fronts.chosen) return { title: 'welcome to briefy', description: WELCOME, keys: [...keys, keepOf(fronts)] };
  return { title: `model for ${ROLE_LABEL[role]}`, sections: SHOWN_ROLES.map((r) => ROLE_LABEL[r]), section: SHOWN_ROLES.indexOf(role), keys: [...keys, { key: 'tab', word: 'role' }, CLOSE] };
};

/** Esc on the first start keeps the model already ticked (`keymap-screens.ts pickerEscape`): the legend names it. */
const keepOf = (fronts: FrontListResult): Key => {
  const ticked = fronts.fronts.find((x) => x.selected);
  return ticked === undefined ? CLOSE : { key: 'esc', word: `keep ${rowName(ticked)}` };
};

/** The mode dial (⇧⇥): the four positions, with the one you are on marked. Arrows preview each choice; Enter applies it, so the
 *  dialog is showing you what the others do, which is the whole reason it is drawn rather than silently cycled. */
const dialModal = (f: FrameInput, o: Widths): Modal | null => {
  if (!f.ui.dial) return null;
  // **Shadow's own row** (part E item 3, split 3). Full-auto asked for on a repo that has not confirmed it is not
  // full-auto in force, and this dialog is the one place the owner is told so — with the agreement rate the
  // daemon computed, because the item's whole promise is that the switch is taken *with the rate on screen*.
  // It is the thing this dialog is about, so it stands where the grammar puts that: over the options, quiet.
  const shade = f.ui.shadow;
  const shadowed = shade.state === 'shadow' ? [...quiet(shade.line, { room: o.wide, kind: 'opened' }), BLANK] : [];
  const bar = PROFILES.indexOf(f.ui.dialPick ?? f.ui.profile);
  const rows = options(PROFILES.map((profile) => ({ label: profile, description: DIAL_SAID[profile], current: profile === f.ui.profile })), { bar, room: o.wide, kind: 'opened' });
  return {
    id: 'dial',
    kind: 'opened',
    title: 'how much a worker may do before it asks',
    cells: [...shadowed, ...rows.flat()],
    at: shadowed.length + rows.slice(0, bar).reduce((n, lines) => n + lines.length, 0),
    picks: [...shadowed.map(() => null), ...rows.flatMap((r, i) => r.map(() => i))],
    keys: [{ key: '↵', word: shade.mayConfirm && (f.ui.dialPick ?? f.ui.profile) === 'full-auto' ? 'switch full-auto on' : 'apply mode' }, WALK, { key: 'esc', word: 'keep current mode' }],
  };
};

/** A card, as a dialog — **always in the tray** (the owner, 2026-10-14, replacing 2026-09-25's "one centred dialog"):
 *  whatever it asks — a permission, a worker's question, a plan, the git card, a key — it grows up out of the composer,
 *  as wide as the composer, and the composer's glass is its foot (`glass-box.ts drawTray`). One home, always: it used to
 *  stand in the dock's rows where they held it and float where they did not, so the same card came up in two places.
 *  Never as rows inside the diff pane either (§6): a card drawn *above the change it is asking about* is a pane that
 *  has stopped showing the change. Only the place and the glass changed: the rows — numbered options, `❯`, the legend,
 *  the keys and the mouse — are the reference CLI's, as they were.
 *
 *  Esc **hides** it (`ui.cardHidden`): it stays pending, its row stays blocked, its pane's title says how to get
 *  it back, and ⏎ or Space on an empty composer brings it back. `n` is what declines.
 *
 *  A permission is the reference's **card** — `#58 is asking`, the risk row bold in the warn ink, the command three
 *  in; any other question is its **question** — `#62 asks`, its text bold. What is asked scrolls; the sentence, the
 *  numbered answers and the legend are pinned. */
const cardModal = (f: FrameInput, o: Widths): Modal | null => {
  // A plan card is drawn by the plan dialog, which carries the same answers and the estimate they are about
  // (§1, `planAnswered`). Where the plan screen is not open the plain card is still the card — a plan nobody
  // can answer is worse than one answered without its graph. `cardShown` is that reading, shared with the keys.
  const q = cardShown(f);
  return q === null ? null : { ...cardAt(f, q, o.dock), tray: q.kind === 'plan' ? 'plan' : 'ask' };
};

/** The card for this question, laid out to `room` columns: the composer's own, which the tray is as wide as. */
const cardAt = (f: FrameInput, q: Question, room: number): Modal => {
  const kind: Kind = q.kind === 'permission' ? 'card' : 'question';
  const who = q.taskId === undefined ? 'briefy' : workLabel(q.taskId);
  if (q.secret === true) return secretCard(q, { typed: addressedCard(f.ui, q) ? f.editor.text : '', title: `${who} asks${fromElsewhere(f, q)}${moreOf(f)}`, room, scroll: f.ui.modalScroll });
  const asked = keptAbout(f, q, room);
  return {
    ...answersUnder(q, { choice: f.ui.choice, room, kind, above: asked.about, under: asked.under, sentence: sentenceOf(q), waiting: f.cards ?? 1, held: heldBy(f, q) }),
    title: `${who} ${kind === 'card' ? 'is asking' : 'asks'}${fromElsewhere(f, q)}${moreOf(f)}`,
    ...(q.detail === undefined ? {} : { risk: `${q.detail.reach} · ${riskOf(q.detail.reach, { reversible: q.detail.reversible })}` }),
    cells: asked.about,
    scroll: f.ui.modalScroll,
  };
};

/** What a card is about, and on a plan card the words kept on its own goal under it (`keptRows`). */
const keptAbout = (f: FrameInput, q: Question, room: number): ReturnType<typeof aboutOf> => {
  const shown = aboutOf(q, room, { whole: f.ui.detail });
  return q.kind === 'plan' && q.goalId !== undefined ? { ...shown, about: [...shown.about, ...keptRows(f, q.goalId, room)] } : shown;
};

/** The one sentence a permission and a plan ask with, directly over their options — the reference CLI's own. */
const PROCEED = 'Do you want to proceed?';

/** What the words row says while the bar stands on it: the composer has the caret, and the line you type is the
 *  answer (`addressedCard`). Off the bar it says what typing there does — refuse with your words, say what to
 *  change — so the row reads as a choice among the others and as an instruction once it is yours. */
const TYPE_HERE = 'Type your answer, then Enter';

/** A card's answers as the rows **pinned under the window** — a blank, the sentence, then the options — what
 *  each row stands for, and the legend: one builder for the card and for the plan dialog (R7), because the plan's
 *  answers *are* its card's. A consequence's rows are the choice's too, so a press on the line under the row you
 *  are on takes that row (M1); what is asked scrolls, what you can press never leaves the dialog (2026-09-16).
 *  The bar stands where Enter reads it (`barAt`), never past the last row. */
const answersUnder = (q: Question, o: { readonly choice: number; readonly room: number; readonly kind: Kind; readonly above: readonly (readonly Cell[])[]; readonly under: readonly (readonly Cell[])[]; readonly sentence: string | null; readonly waiting: number; readonly held: string | null }): Pick<Modal, 'id' | 'kind' | 'pinned' | 'bar' | 'waits' | 'picks' | 'keys'> => {
  const bar = barAt(q, o.choice);
  const rows = options(
    walkable(q).map((choice, i) => ({ label: choice.words === true && i === bar && o.held === null ? TYPE_HERE : choice.label, ...(choice.words === true ? { words: true } : {}), ...(choice.cost === undefined ? {} : { cost: choice.cost }) })),
    { bar, room: o.room, kind: o.kind },
  );
  const lead = [...o.under, ...(o.above.length === 0 && o.under.length === 0 ? [] : [BLANK]), ...(o.sentence === null ? [] : sentence(o.sentence, { room: o.room, kind: o.kind }))];
  return {
    id: 'card',
    kind: o.kind,
    pinned: [...lead, ...rows.flat()],
    bar,
    picks: [...o.above.map(() => null), ...lead.map(() => null), ...rows.flatMap((r, i) => r.map(() => i))],
    ...(o.held === null ? {} : { waits: o.held }),
    keys: o.held === null ? cardKeys(q, o.waiting) : inPlaceOf(cardKeys(q, o.waiting), o.held, o.room),
  };
};

/** The plan dialog with its card's answers under it (D6, the owner, 2026-09-16). The dialog drew the plan and a
 *  legend of its own and **no answer rows at all**: no bar, nothing to click, and words the card never sent. The
 *  rows, the bar, the picks and the legend are the card's, from the one card model, so what the legend says is
 *  what the row says is what the daemon receives. A plan view with no card up draws as the plan alone. */
const planAnswered = (f: FrameInput, m: Modal, o: Widths): Modal => {
  const q = f.question;
  if (q?.kind !== 'plan' || f.ui.screen?.kind !== 'plan') return m;
  // The id is the card's too: a press on one of these rows is the card's own `↑↓` then `↵` (`pointer-dialog.ts`). It is
  // the plan's card, so it stands in the tray, lilac, laid out to the composer's width (`viewModal`).
  return { ...m, title: `${m.title}${moreOf(f)}`, ...answersUnder(q, { choice: f.ui.choice, room: o.dock, kind: 'opened', above: m.cells, under: [], sentence: PROCEED, waiting: f.cards ?? 1, held: heldBy(f, q) }), tray: 'plan' };
};

/** **Which repo a card is from, only when it is not the one you are in** (the owner, 2026-09-14). A card follows
 *  you across repos, and `#62 asks` standing over another project reads as that project's #62. Never on a card
 *  from your own repo: a name there is noise on the one card that needs none. */
const fromElsewhere = (f: FrameInput, q: Question): string => {
  if (q.repo === undefined || q.repo === f.repoPath) return '';
  return ` · ${f.extra.repos.find((r) => r.repo === q.repo)?.name ?? q.repo.split('/').filter((part) => part !== '').at(-1) ?? q.repo}`;
};

/** The words on as many rows as the keys will take, so no answer moves under the pointer when the keys come back. */
const inPlaceOf = (keys: readonly Key[], words: string, room: number): readonly Key[] =>
  legend(keys, room).map((_, line) => ({ key: line === 0 ? words : ' '.repeat(room), word: '' }));

/** What a card says in place of its keys while they are still your line's (`engine/card-ready.ts`), else null. */
const heldBy = (f: FrameInput, q: Question): string | null => {
  if (f.ui.cardKeys?.held !== true || f.ui.cardKeys.id !== q.questionId || q.secret === true) return null;
  return blankDraft(f.editor.text) ? 'takes your keys once you pause typing' : 'your line goes to Briefy first';
};

/** The legend the card actually offers, read off the model that decides it (R7): a card with no `input` has no
 *  `v` and no `e`, and one that takes no words has no `space` — a legend that advertises what the card does not
 *  answer is the same defect as a card nobody can see. The primary first and the rarest last, because a narrow
 *  dialog cuts it from the right (`dialog.ts legendSpans`): Enter, the arrows, Esc, then Space, then the
 *  **letters** that still answer, `y a n`, and last the pair that only shows something. */
const cardKeys = (q: Question, waiting: number): readonly Key[] => {
  const all = choicesFor(q);
  const words = all.filter((choice) => choice.words === true).map((choice) => ({ key: 'space', word: choice.short }));
  const letters = all.filter((choice) => choice.answer !== '' && choice.key !== '' && !OPTION_DIGITS.includes(choice.key)).map((choice) => ({ key: choice.key, word: choice.short }));
  const shows = all.filter((choice) => choice.quiet === true).map((choice) => ({ key: choice.key, word: choice.short }));
  // The arrows only walk where there is more than one row to walk: a card of one choice said `↑↓ select` (walk 2).
  return [TAKE, ...(walkable(q).length > 1 ? [WALK] : []), ...(waiting > 1 ? [NEXT] : []), HIDE, ...words, ...letters, ...shows];
};
const TAKE: Key = { key: '↵', word: 'take it' };
const HIDE: Key = { key: 'esc', word: 'hide' };
/** `←→` walk the queue of cards (`card-keys.ts`), offered only while more than one waits. */
const NEXT: Key = { key: '←→', word: 'next card' };

/** **The queue, said** (2026-09-25): one card is drawn at a time, and the others wait behind it — oldest first,
 *  the way they arrived (`state.ts questions`). The title says how many more, so a second worker blocked behind
 *  the first is never a worker nobody knows is waiting; `←→` bring the next one to the front. */
const moreOf = (f: FrameInput): string => {
  const more = (f.cards ?? 1) - 1;
  return more > 0 ? ` · ${String(more)} more waiting` : '';
};

/** **The thing asked about**, three in, wrapped and as long as it needs to be — the dialog scrolls it — and
 *  **what stands under it, pinned**. A permission's thing is the tool and its argument (`detail.run`): the
 *  worker is the title and the reach and the reversibility are the risk row under it. Any other card's is its
 *  own text, when that runs past one sentence: the pre-start card's numbered questions, the leave card's
 *  `goes:` and `kept:`. Under either, what the supervisor would have answered on a repo in shadow (part E
 *  item 3): a second opinion, quiet, and the answer that happens is still the one the owner is about to give.
 *  The shadow is pinned rather than scrolled (E77 `card-risk`): under the command at every scroll. */
const aboutOf = (q: Question, room: number, o: { readonly whole: boolean }): { readonly about: readonly (readonly Cell[])[]; readonly under: readonly (readonly Cell[])[] } => {
  const shadow = q.shadow === undefined ? [] : about(q.shadow, { room, ink: 'overlay1' }), change = changeOf(q.input, room, o);
  if (q.detail !== undefined) return { about: [...about(q.detail.run, { room }), ...change], under: shadow };
  return { about: [...(oneSentence(q.text) ? [] : about(q.text, { room })), ...change], under: shadow };
};

/** **The change itself, on the card that asks leave for it** (the walk, 2026-12-08: manual mode asked "change
 *  public/index.html?" with no lines, and `v diff` on a worker's Edit card showed nothing — the key set `ui.detail`,
 *  which no screen read). The call carries the old text and the new (`edit-diff.ts editOf`; the chat's own through
 *  `tools/types.ts shown`), so its lines are drawn under what is asked, as every diff here draws them: the first
 *  `EDIT_ROWS` at once, as a plain agent CLI shows a change in its prompt, and all of it on `v`. The dialog scrolls
 *  them. A call that changes no file (a command) has none. */
const changeOf = (input: unknown, room: number, o: { readonly whole: boolean }): readonly (readonly Cell[])[] => {
  const edit = changeIn(input);
  if (edit === null) return [];
  const drawn = (lines: readonly DiffLine[]): readonly (readonly Cell[])[] => lines.flatMap((l) => diffLineRows(l, { lang: edit.lang, to: room, look: 'flat' }));
  return o.whole || !longEdit(edit) ? drawn(edit.lines) : [...drawn(edit.lines.slice(0, EDIT_ROWS)), [c('t3', `  … +${String(edit.lines.length - EDIT_ROWS)} lines · v`)]];
};

/** The sentence over a card's options: the reference CLI's for a permission, the card's own text when that is one
 *  sentence, and none when the text is the thing asked about — a question drawn twice is a question asked twice. */
const sentenceOf = (q: Question): string | null => (q.detail !== undefined ? PROCEED : oneSentence(q.text) ? q.text : null);
const oneSentence = (text: string): boolean => !text.includes('\n');

/** The settings dialog (`^A s`, `/settings`, ≡ settings at the foot of the sidebar): every setting, on six tabs
 *  (`settings-dialog.ts`). */
const settingsModal = (f: FrameInput, o: Widths): Modal | null => (f.ui.settings === null ? null : settingsDialog(settingsIn(f), f.ui.settings, o.wide));

/** The in-TUI folder browser (§C11): where you are on the first row, the folders and the files under it, and the
 *  keys it answers on the legend. It opens only where the machine has no folder dialog of its own, or when
 *  `--tui` asked for it. */
export const browseDialog = (b: Browse, wide: number): Modal => {
  const drawn = browseRows(b, wide - ABOUT_INDENT);
  return {
    id: 'browse',
    kind: 'opened',
    title: 'add repo',
    cells: indented(drawn.rows),
    picks: drawn.picks,
    // The path and its blank row are not choices; the row you are on is the first entry plus **the row of the
    // window**, which is what `browseRows` answers with — the index into the whole list is a different number
    // the moment a folder holds more than the dialog draws.
    at: PATH_ROWS + drawn.at,
    keys: [{ key: '↵', word: 'add' }, WALK, { key: '→', word: 'open' }, { key: '←', word: 'up' }, { key: '.', word: 'hidden' }, { key: '~', word: 'home' }, { key: '/', word: 'filter' }, { key: 'esc', word: 'cancel' }],
  };
};
const browseModal = (f: FrameInput, o: Widths): Modal | null => (f.ui.browse === null ? null : browseDialog(f.ui.browse, o.wide));
/** The path and the blank row under it, before the first entry. */
const PATH_ROWS = 2;

/** The machine's folder picker is out (§C11): the cockpit waits under it, and this is what it says while it
 *  waits — where to look, and the one key it still answers. */
const osPickerModal = (f: FrameInput, o: Widths): Modal | null =>
  f.ui.osPicker === true
    ? { id: 'osPicker', kind: 'opened', title: 'add repo', cells: [BLANK, ...sentence('Choose a folder in the picker window.', { room: o.wide, kind: 'opened' })], keys: [{ key: 'esc', word: 'cancel' }] }
    : null;

/** The dialog an event opened, with the plan's card answers under it when the plan is what is open — laid out then to
 *  the composer's width, since a plan with its answers is a card and stands in the tray. */
const viewModal = (f: FrameInput, o: Widths): Modal | null => {
  const carded = f.question?.kind === 'plan' && f.ui.screen?.kind === 'plan';
  const view = viewShown(f);
  const built = eventModal(view, { wide: carded ? o.dock : o.wide, scroll: f.ui.modalScroll });
  return finishView(f, view, built, o);
};

const finishView = (f: FrameInput, view: ReturnType<typeof viewShown>, built: Modal | null, o: Widths): Modal | null => {
  if (built !== null && view?.kind === 'memory') return memoryModal(f, built, view.memory.at);
  return built === null ? null : planAnswered(f, view?.kind === 'plan' ? withKept(built, keptRows(f, view.plan.id, f.question?.kind === 'plan' ? o.dock : o.wide)) : built, o);
};

const memoryInput = (f: FrameInput): Partial<Modal> => f.ui.surface?.searching === true || f.ui.surface?.filter ? { input: f.ui.surface.filter ?? '', placeholder: 'Find memories or grants', inputMark: '⌕' } : {};
const memoryModal = (f: FrameInput, built: Modal, at: number): Modal => {
    const { scroll, ...automatic } = built;
    return { ...automatic, ...(f.ui.surface?.scrolling === true ? { scroll: scroll ?? 0 } : {}), at: Math.max(0, built.picks?.indexOf(at) ?? 0), ...memoryInput(f), keys: [{ key: '/', word: 'search' }, ...(built.keys ?? [])] };
};

/** The heading over a goal's kept words on its plan dialog. */
const KEPT_HEAD = 'your word on this goal, kept for every task of it';

/** **A goal's kept owner words on its plan dialog** (one fact, every surface): its words, plan feedback, settled
 *  conflicts and `/tell gN`, whole, as `goal.owner` last said them (`live-worker.ts owners`) — read by the goal the
 *  dialog is of, never another's; shown, never an editable copy; none until a word was kept. */
const keptRows = (f: FrameInput, goalId: string, room: number): readonly (readonly Cell[])[] => {
  const words = f.watched.owners?.[goalId] ?? '';
  return words.trim() === '' ? [] : [BLANK, ...about(KEPT_HEAD, { room, ink: 'overlay1' }), ...about(words, { room })];
};

/** A dialog with rows under what it says: none of them a pick, so its choices and the bar stay where they were. */
const withKept = (m: Modal, rows: readonly (readonly Cell[])[]): Modal =>
  rows.length === 0 ? m : { ...m, cells: [...m.cells, ...rows], ...(m.picks === undefined ? {} : { picks: [...m.picks, ...rows.map(() => null)] }) };

/** What a builder lays its rows out to: a floating dialog's width, and for the menu the dock's inner columns and
 *  the most rows it may take — the dock's own, or the pane's above it lent (`cockpit-live.ts widthsOf`) — which
 *  is the window the menu is cut to (`dialog.ts menuRows`). */
type Widths = { readonly wide: number; readonly dock: number; readonly menuRoom: number };

/** The builder of each dialog, by the name the stack knows it by. Each still answers null for a dialog that is
 *  not open — the same reading the stack made (`modal-stack.ts`), so the two cannot come to disagree. */
/** The timeline overlay (T18 row 6): the turns of the worker it was opened on, off the same timeline its pane
 *  folds (R7), with the bar where the keys left it. */
const timelineModal = (f: FrameInput, o: Widths): Modal | null => {
  const t = f.ui.timeline;
  return t === null ? null : timelineDialog({ taskId: t.taskId, turns: turnLines(f.watched.calls[t.taskId] ?? []), at: t.at, wide: o.wide });
};

const BUILD: Readonly<Record<ModalId, (f: FrameInput, o: Widths) => Modal | null>> = {
  command: (f, o) => f.ui.commandForm === undefined || f.ui.commandForm === null ? null : { ...commandDialog(f.ui.commandForm, o.wide), ...(f.ui.commandForm.scrolling === true ? { scroll: f.ui.modalScroll } : {}) },
  timeline: timelineModal,
  settings: settingsModal,
  dial: dialModal,
  usage: (f, o) => usageModal(f, o),
  picker: pickerModal,
  menu: menuModal,
  newTask: (f, o) => newTaskModal(f, o.wide),
  browse: browseModal,
  view: viewModal,
  card: cardModal,
  osPicker: osPickerModal,
  confirm: (f, o) => confirmModal(f, o.wide),
};

/** Every dialog that is open, innermost last: only the top of the stack is drawn, so two never bleed through
 *  each other. **The order is the stack's** (`modal-stack.ts openModals`), and the keys read the same one — a
 *  dialog drawn on top is the dialog the keys reach, or a card over the picker is a card nobody can type at.
 *  `cols` is what a dialog is laid out to — the screen's, or the chat's beside an open side pane (`cockpit-dialog.ts
 *  dialogCols`) — and `dock` the composer's own
 *  inner columns, which the `/` menu and the card tray are laid out to. */
export const modalsOf = (f: FrameInput, o: { readonly cols: number; readonly dock: number; readonly menuRoom: number }): readonly Modal[] => {
  const widths: Widths = { wide: wideIn(o.cols), dock: o.dock, menuRoom: o.menuRoom };
  return openModals(f).flatMap((id) => {
    const built = BUILD[id](f, widths);
    return built === null ? [] : [built];
  });
};
