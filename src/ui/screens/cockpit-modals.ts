// Everything the cockpit opens as a dialog, as models: which kind of the reference CLI's dialogs each is, what it says
// about itself, what rows it holds, which one it is on, and what keys it answers. `cockpit-dialog.ts` places them;
// `dialog.ts` is the grammar.
//
// **Why this file exists at all.** Whatever waits for an answer — the front picker `/model` opens, the mode dial, a
// permission card — has a dialog on screen that asks for it, or the command seems to do nothing.
//
// **One component, only the content changes**. Every builder here fills the same `Modal`; none draws a shape of its
// own. The models come from `card-model.ts`, `roles.ts` and `modes.ts` exactly as the floor's did, and the keys,
// the answers, the events and the routing are untouched — this file decides what a dialog says, never what a key does.
import { workLabel } from '../../core/goal.js';
import { seenText } from '../../core/seen-text.js';
import { usageModal } from './usage-card.js';
import { CLI_OWN_ASKS } from '../../core/words.js';
import { runsNoWorker } from '../../workers/adapter.js';
import { spawns } from '../../harness/roles.js';
import { DIAL_SAID, PROFILES } from '../../harness/modes.js';
import { commandDialog } from './command-dialog.js';
import { chatOnlySaid, searchedPicker } from '../picker-search.js';
import { MENU_COMMANDS } from '../../core/commands.js';
import { c, widthOf, type Cell } from '../paint/model.js';
import { repoCalled } from '../repo-name.js';
import { ROLE_LABEL, SHOWN_ROLES, type Role } from '../../core/roles.js';
import { keyOffers, LOCAL_OFFER, localOffered, pickerBar, pickTarget } from '../derive.js';
import { addressedCard, enterOff, tickedOn } from '../card-model.js';
import { secretCard } from './secret-card.js';
import type { MenuItem } from '../menu.js';
import type { FrontListResult } from '../../core/rpc.js';
import { apiHeadingOf, groupedRows, offerLabel, offerSaid, WELCOME, type Paid } from './picker-rows.js';
import { RISK, riskOf } from '../forms.js';
import type { Question } from '../state.js';
import { browseRows, type Browse } from '../browse.js';
import { cardShown, menuShown, openModals, pickerShown, viewShown } from '../modal-stack.js';
import { about, ABOUT_INDENT, BLANK, indented, menuRows, options, quiet, sentence, type Key, type Kind, type MenuRow, type Option } from './dialog.js';
import { wideIn } from './cockpit-dialog.js';
import { changeIn, diffLineRows, EDIT_ROWS, longEdit, type DiffLine } from './edit-diff.js';
import { eventModal } from './cockpit-event.js';
import { timelineDialog, turnLines } from './overlay.js';
import { currentOf, groupOf, rideOf, rowName } from './model-words.js';
import { settingsDialog, settingsIn } from './settings-dialog.js';
import type { FrameInput } from './frame.js';
import { GUTTER } from './card-gutter.js';
import type { Modal, ModalId } from './cockpit.js';
import { answersUnder, type OwnWords } from './card-answers.js';
import { newTaskModal } from './new-form-modal.js';
import { taskModelPicker } from '../task-setup.js';
import { confirmModal } from './confirm-modal.js';
import { basename } from 'node:path';
import { chatsDialog } from '../chats-box.js';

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

/** The `/` command menu: the dock's rows above the composer (`dock-above.ts`), never a box over the panes, which is
 *  herdr's shape. Each row is what you would type and what it does; a row that is only the name repeats what you have
 *  already typed, so the arguments and the help are what make the menu worth opening. Type-to-filter is the composer's
 *  own. */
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
  const notice = [fronts.notice ?? '', chatOnlySaid(original, role)].filter((said) => said !== '').flatMap((said) => [...quiet(said, { room: o.wide, kind: 'opened' }), BLANK]);
  return {
    id: 'picker',
    kind: 'opened',
    ...pickerChrome(fronts, role, { nested }),
    cells: [...notice, ...drawn.cells, ...(narrowed.indexes.length === 0 ? quiet(nested ? 'No matching models. Change the search or press Esc to clear it.' : 'No matching models. Esc clears the search; Enter moves it to your line.', { room: o.wide, kind: 'opened' }) : [])],
    picks: [...notice.map(() => null), ...drawn.picks.map((pick) => pick === null ? null : narrowed.indexes[pick] ?? null)],
    at: notice.length + Math.max(0, drawn.picks.indexOf(bar)),
    ...(f.ui.pickQuery === undefined || f.ui.pickQuery === null ? {} : { input: f.ui.pickQuery, placeholder: 'Search models and payment routes', inputMark: '⌕' }),
  };
};

const pickerChrome = (fronts: FrontListResult, role: Role, o: { readonly nested: boolean }): Pick<Modal, 'title' | 'description' | 'sections' | 'section' | 'keys'> => {
  const keys: readonly Key[] = [{ key: '↵', word: 'choose' }, { key: '/', word: 'search' }, { key: 'pgup/pgdn', word: 'page' }];
  if (o.nested) return { title: 'worker for new tasks', description: 'Choose a model on your plan or API key. This sets the worker for new tasks.', keys: [...keys, { key: 'esc', word: 'back' }] };
  if (!fronts.chosen) return { title: 'welcome to briefy', description: WELCOME, keys: [...keys, CLOSE] };
  return { title: `model for ${ROLE_LABEL[role]}`, sections: SHOWN_ROLES.map((r) => ROLE_LABEL[r]), section: SHOWN_ROLES.indexOf(role), keys: [...keys, { key: 'tab', word: 'role' }, CLOSE] };
};

/** The mode dial (⇧⇥): the four positions, with the one you are on marked. Arrows preview each choice; Enter applies it, so the
 *  dialog is showing you what the others do, which is the whole reason it is drawn rather than silently cycled. */
const dialModal = (f: FrameInput, o: Widths): Modal | null => {
  if (!f.ui.dial) return null;
  // **Shadow's own row**. Full-auto asked for on a repo that has not confirmed it is not full-auto in force, and this
  // dialog is the one place the user is told so — with the agreement rate the daemon computed, because the item's
  // whole promise is that the switch is taken *with the rate on screen*. It is the thing this dialog is about, so it
  // stands where the grammar puts that: over the options, quiet.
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

/** A card, as a dialog — **always in the tray**: whatever it asks — a permission, a worker's question, a plan, the git
 *  card, a key — it grows up out of the composer, as wide as the composer, and the composer's glass is its foot
 *  (`glass-box.ts drawTray`). One home, always, so the same card never comes up in two places. Never as rows inside the
 *  diff pane either: a card drawn *above the change it is asking about* is a pane that has stopped showing the change.
 *  The rows — numbered options, `❯`, the legend, the keys and the mouse — are the reference CLI's.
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
  return q === null ? null : { ...cardAt(f, q, o.dock), tray: true };
};

/** The card for this question, laid out to `room` columns: the composer's own, which the tray is as wide as. */
const cardAt = (f: FrameInput, q: Question, room: number): Modal => {
  const { kind, mark, asks } = lookOf(q);
  const who = q.taskId === undefined ? 'briefy' : workLabel(q.taskId);
  if (q.secret === true) return secretCard(q, { typed: addressedCard(f.ui, q) ? f.editor.text : '', title: `${who} asks${forRepo(f, q)}${moreOf(f)}`, room, scroll: f.ui.modalScroll });
  const asked = keptAbout(f, q, room);
  return {
    ...answersUnder(q, { choice: f.ui.choice, room, kind, above: asked.about, under: asked.under, sentence: sentenceOf(q, room), waiting: f.cards ?? 1, own: ownOf(f, q), ticked: tickedOn(f.ui, q) }),
    title: `${who} ${asks}${forRepo(f, q)}${moreOf(f)}`,
    ...reachOf(q),
    mark,
    cells: asked.about,
    scroll: f.ui.modalScroll,
  };
};

/** A card's kind, the ink of its mark and the word its title asks with. */
const lookOf = (q: Question): { readonly kind: Kind; readonly mark: 'warn' | 'plan' | 'accent'; readonly asks: string } =>
  q.kind === 'permission' ? { kind: 'card', mark: 'warn', asks: 'is asking' } : { kind: 'question', mark: q.kind === 'plan' ? 'plan' : 'accent', asks: 'asks' };

/** **What stands pinned under the title**: a permission's reach and whether it cannot be undone, or, where the card has a
 *  plain line (`card-effects.ts cardWords`), that line in the reach's place, and the reach goes under the call
 *  (`aboutOf`). A card with no reach, as the chat's own are, pins its plain line with no risk word. */
const reachOf = (q: Question): Pick<Modal, 'risk' | 'risky'> => {
  const plain = q.cardWords?.plain;
  if (q.detail === undefined) return plain === undefined ? {} : { risk: plain };
  const said = riskOf(q.detail.reach, { reversible: q.detail.reversible });
  return { risk: `${plain ?? q.detail.reach} · ${said}`, ...(said === RISK ? { risky: true } : {}) };
};

/** The words of the card's own row: the line while the card has it, else what you left there. */
const ownOf = (f: FrameInput, q: Question): OwnWords => {
  const left = f.cardWords?.[q.questionId] ?? null, off = { lettersOff: f.ui.draftHeld === true, enterOff: enterOff(f.ui, q) };
  return addressedCard(f.ui, q) ? { editor: f.editor, typing: true, popup: f.popup, ...off } : { editor: left, typing: false, popup: null, ...off };
};

/** What a card is about, and on a plan card the words kept on its own goal under it (`keptRows`). */
const keptAbout = (f: FrameInput, q: Question, room: number): ReturnType<typeof aboutOf> => {
  const shown = aboutOf(q, room, { whole: f.ui.detail });
  return q.kind === 'plan' && q.goalId !== undefined ? { ...shown, about: [...shown.about, ...keptRows(f, q.goalId, room)] } : shown;
};

/** The one sentence a permission and a plan ask with, directly over their options — the reference CLI's own. */
const PROCEED = 'Do you want to proceed?';

/** The plan dialog with its card's answers under it, never a legend of its own over **no answer rows at all**: no bar,
 *  nothing to click, and words the card never sent. The rows, the bar, the picks and the legend are the card's, from
 *  the one card model, so what the legend says is what the row says is what the daemon receives. A plan view with no
 *  card up draws as the plan alone. */
const planAnswered = (f: FrameInput, m: Modal, o: Widths): Modal => {
  const q = f.question;
  if (q?.kind !== 'plan' || f.ui.screen?.kind !== 'plan') return m;
  // The id is the card's too: a press on one of these rows is the card's own `↑↓` then `↵` (`pointer-dialog.ts`). It is
  // the plan's card, so it stands in the tray, laid out to the composer's width (`viewModal`).
  return { ...m, title: `${m.title}${moreOf(f)}`, ...answersUnder(q, { choice: f.ui.choice, room: o.dock, kind: 'opened', above: m.cells, under: [], sentence: PROCEED, waiting: f.cards ?? 1, own: ownOf(f, q) }), mark: 'plan', tray: true };
};

/** **Which repo a card is for, on every card**: windows on several repos stand side by side, and a task's number does
 *  not say whose it is. The machine's own card names none. */
const forRepo = (f: FrameInput, q: Question): string => {
  const name = repoCalled(q.repo, f.extra.repos);
  return name === '' ? '' : ` · ${name}`;
};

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
 *  `goes:` and `kept:`. Under either, what the supervisor would have answered on a repo in shadow: a second opinion,
 *  quiet, and the answer that happens is still the one the user is about to give. The shadow is pinned rather than
 *  scrolled: under the command at every scroll. */
/** **What follows the call** (`card-effects.ts cardWords`): the CLI's own words, quoted and named as the CLI's, then the
 *  reach where the plain line took its pinned place. Both come after the command and the change, so no description pushes
 *  what runs out of sight; a card the daemon sent neither draws as it did. */
const afterRows = ({ cardWords: w, detail: d }: Question, room: number): readonly (readonly Cell[])[] => [
  ...(w?.said === undefined ? [] : about(`${w.said.by} says: “${w.said.text}”`, { room, ink: 'overlay1' })),
  ...(w?.plain === undefined || d === undefined ? [] : about(`Reaches: ${d.reach}`, { room, ink: 'overlay1' })),
];

const aboutOf = (q: Question, room: number, o: { readonly whole: boolean }): { readonly about: readonly (readonly Cell[])[]; readonly under: readonly (readonly Cell[])[] } => {
  const shadow = q.shadow === undefined ? [] : about(q.shadow, { room, ink: 'overlay1' }), change = changeOf(q.input, room, o);
  // Who asks, above what is asked, where a line of yours waits that the card is not from.
  const asker = q.cliOwn === true ? about(CLI_OWN_ASKS, { room, ink: 'overlay1' }) : [];
  if (q.detail !== undefined) return { about: [...asker, ...about(q.detail.run, { room }), ...change, ...afterRows(q, room)], under: [...(q.detail.why === undefined ? [] : about(q.detail.why, { room, ink: 'overlay1' })), ...shadow] };
  return { about: [...asker, ...(pinned(q, room) ? [] : about(q.text, { room })), ...change, ...afterRows(q, room)], under: shadow };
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
  const drawn = (lines: readonly DiffLine[]): readonly (readonly Cell[])[] => lines.flatMap((l) => diffLineRows({ ...l, text: seenLine(l.text) }, { lang: edit.lang, to: room, look: 'flat' }));
  return o.whole || !longEdit(edit) ? drawn(edit.lines) : [...drawn(edit.lines.slice(0, EDIT_ROWS)), [c('t3', `  … +${String(edit.lines.length - EDIT_ROWS)} lines · v`)]];
};

/** A line of the change, read with the line break that ended it. */
const seenLine = (text: string): string => seenText(`${text}\n`).slice(0, -1);

/** The sentence over a card's options: the reference CLI's for a permission, the card's own text when that is one
 *  sentence, and none when the text is the thing asked about — a question drawn twice is a question asked twice. */
const sentenceOf = (q: Question, room: number): string | null => (q.detail !== undefined ? PROCEED : pinned(q, room) ? q.text : null);
/** A question short enough to stand pinned over its answers; one the CLI describes is not, so its call stands before the
 *  CLI's words (`afterRows`). */
const pinned = (q: Question, room: number): boolean => q.cardWords?.said === undefined && oneSentence(q.text, room);
const oneSentence = (text: string, room: number): boolean => !text.includes('\n') && sentence(text, { room: room - GUTTER, kind: 'question' }).length <= SENTENCE_ROWS;
/** The most rows a question stands on pinned over its answers; a longer one is read as a plan is, scrolled. */
const SENTENCE_ROWS = 3;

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
  return t === null ? null : timelineDialog({ taskId: t.taskId, turns: turnLines(f.watched.calls[t.taskId] ?? []), at: t.at, wide: o.wide, fork: t.fork === true });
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
  chats: (f, o) => (f.ui.chats === undefined || f.ui.chats === null ? null : chatsDialog(f.ui.chats, { wide: o.wide, folder: basename(f.repoPath), running: f.conversation.screen.busy, now: f.conversation.now })),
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
