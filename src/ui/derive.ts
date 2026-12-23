// What the client derives from its state (R25: pure, testable, no React): focus lines per task, notices,
// the popup, the footer, the placeholder — app.tsx stays the wiring.
import { addressedCard, blankDraft, cardTakes, takesWords } from './card-model.js';
import { DEFAULT_WIDTH } from './screens/layout.js';
import { DOCK_DEFAULT } from './screens/cockpit-dock.js';
import { pausedLine } from '../core/words.js';
import { featureWord } from '../core/features.js';
import type { Stamped } from '../core/events.js';
import type { Profile } from '../harness/modes.js';
import type { Editor } from './editor.js';
import type { Focus, Ui } from './keymap.js';
import type { CommandChoice } from '../core/command-options.js';
import { historyItems, mentionAt, slashItems, type MenuItem, type Popup } from './menu.js';
import { rankFiles, rankMenu, type Complete } from './complete.js';
import { boardLocalTo, DIFF_PANE, focusPane, openingCockpit, selectBoardTab, selectedIn, type Cockpit, type DiffPin } from './cockpit-tree.js';
import { withWayBack } from './board-tab-state.js';
import { emojiAt, emojiItems } from './emoji.js';
import type { Notifier } from './notify.js';
import { argumentItems, deckItems, type DeckInput, type DeckItem } from './deck.js';
import type { Login, Question } from './state.js';
import type { FolderWire, FrontListResult } from '../core/rpc.js';
import { roleAt, type Role } from '../core/roles.js';
import type { Tree } from './tree.js';
import { activitiesOf } from './screens/live-fact.js';
import { currentOf } from './screens/model-words.js';
import type { PlanningGoals } from './screens/planning-goals.js';
import { reading } from './screens/opened.js';
import { askOf } from './surfaces.js';
import { unpickable } from './modal-stack.js';
import { statusOf } from './status.js';
import { SETTINGS_OPEN } from './settings-keys.js';
import { tabNamed } from './settings-rows.js';
import { namedTask } from '../core/task-name.js';
import type { Known } from '../core/commands.js';
import { misfit } from '../core/router.js';
import { isUnknown } from '../core/schema.js';

/** Nothing on screen moves by itself: the clock can stop (2.1d iv). Nothing is in progress — the one list of what is
 *  (`live-fact.ts activitiesOf`); finished things do not tick. */
export const idleOf = (o: { readonly busy: boolean; readonly tree: Tree; readonly goals?: PlanningGoals | undefined }): boolean => activitiesOf(o, 1).length === 0;


const MENTION_LIMIT = 8;
const NOTICE_CHARS = 60;

/** Away from the terminal: a bell and a desktop notice when a session needs you or ends. */
const noticeText = (e: Stamped): string | null => {
  if (e.type === 'question.asked') return `briefy needs you: ${e.text.slice(0, NOTICE_CHARS)}`;
  if (e.type === 'task.done') return `briefy: task #${e.taskId} done`;
  if (e.type === 'task.paused') return `briefy: task #${e.taskId} ${pausedLine(e.why, e.lift)}`;
  return e.type === 'task.failed' ? `briefy: task #${e.taskId} failed` : null;
};

export const noticeOf = (e: Stamped, bell: Notifier): void => {
  const text = noticeText(e);
  if (text === null) return;
  bell.bell();
  bell.desktop(text);
};

/** **What a daemon event moves on this client's own state** (§4, and part E item 3 split 3 for the second half): the
 *  dial and the shadow line, which were fetched once at attach and never moved again, so the bar read a word the
 *  daemon had stopped meaning the moment any other client — or a plan card, or a card answered in shadow — changed
 *  it; and what a room did while you were away (rooms task row 6), drawn only while its keys are yours. One reader,
 *  because `session.ts` is a router, not a place for a table. */
export const uiMoved = (e: Stamped, asProfile: (word: string) => Profile | null): Partial<Ui> | null => {
  // A word this build does not know is not a dial position: the client keeps the one it has rather than
  // clearing it, which is what a daemon newer than the client looks like (R17).
  const moved = e.type === 'profile.changed' ? asProfile(e.profile) : null;
  if (moved !== null) return { profile: moved };
  if (e.type === 'room.away') return { away: { taskId: e.taskId, lines: e.lines } };
  return e.type === 'shadow.changed' ? { shadow: { state: isUnknown(e.state) ? 'off' : e.state, line: e.line, mayConfirm: e.mayConfirm } } : null;
};

/** A repo nobody has said is in shadow. */
const NOT_SHADOWED: Ui['shadow'] = { state: 'off', line: '', mayConfirm: false };

export const initialUi = (props: { readonly profile: Profile; readonly fronts: FrontListResult | null; readonly mouse: boolean; readonly shadow?: Ui['shadow'] | undefined; readonly leave?: string | undefined }): Ui => ({ ...(props.leave === undefined ? {} : { leave: props.leave }), crewFilter: 'working', welcome: null, tour: null, focus: 'input', hover: null, dragging: null, grip: null, callFolds: {}, selecting: null, selection: null, timeline: null, motion: true, details: false, diffFolds: {}, repoAt: null, adding: false, tabs: [], pane: 'live', panes: { live: 0, owned: 0, rail: 0, repos: 0 }, answering: null, search: null, files: null, repoIndex: 0, replay: null, mouse: props.mouse, deck: false, dial: false, screen: null, surface: null, prefix: false, diffPin: 'auto', newTask: null, browse: null, modalScroll: 0, cardHidden: null, cockpitAt: { width: DEFAULT_WIDTH, repos: 0, workers: 0, dock: DOCK_DEFAULT, diff: null }, cockpit: openingCockpit, settings: null, marks: 'dots', rowMenu: null, scroll: 0, detail: false, selected: null, boardAt: null, tabBefore: null, attached: null, menuIndex: 0, profile: props.profile, shadow: props.shadow ?? NOT_SHADOWED, picking: props.fronts !== null && !props.fronts.chosen && props.fronts.fronts.length > 0, pick: -1, pickFor: 0, choice: 0, lastCtrlC: 0, ctrlCTurn: null, lastCtrlD: 0, lastEsc: 0, focused: true });

const filesPopup = (editor: Editor, menuIndex: number, files: readonly string[], complete: Complete): Popup => {
  const m = mentionAt(editor.text, editor.cursor);
  const found = m ? rankFiles(m.query, files, { touched: complete.touched, recent: complete.recent, now: complete.now, limit: MENTION_LIMIT }) : [];
  return found.length > 0 ? { kind: 'files', items: found, index: Math.min(menuIndex, found.length - 1) } : null;
};

/** A Deck entry drawn like a menu entry: the label, the key hint, and what it inserts. */
const deckMenu = (items: readonly DeckItem[]): readonly MenuItem[] => items.map((d) => ({ label: d.label, hint: d.kind === 'goal' ? 'planned work' : d.kind, help: d.hint, insert: d.insert, ...(d.commands === undefined ? {} : { commands: d.commands }) }));

export type PopupInput = {
  readonly focus: Focus;
  readonly editor: Editor;
  readonly menuIndex: number;
  readonly files: readonly string[];
  /** The commands of the chat's own CLI, after Briefy's in the `/` menu. */
  readonly commands: readonly CommandChoice[];
  readonly deck: Omit<DeckInput, 'files' | 'limit'> & { readonly open: boolean };
  readonly folders: readonly FolderWire[];
  /** A card has the line (`engine/card-line.ts`). */
  readonly inCard?: boolean;
  readonly search: Ui['search'];
  /** What `/` and `@` rank and preview by (T19 row 3): the record of use, the clock, this worker's touched
   *  files, and the state a command's preview reads. */
  readonly complete: Complete;
};

/** `!` is a shell line, and the lines you have run before complete it; `:sm` at two characters is an emoji. */
const sigilPopup = (editor: Editor, menuIndex: number): Popup => {
  if (editor.text.startsWith('!') && editor.text.length > 1) {
    // The line you type is the first row: Enter ran an older, longer line that only contained it — `!git push --force` for
    // `!git push` — and what was typed could not be sent at all (2026-11-24).
    const older = historyItems(editor.history.filter((h) => h.startsWith('!') && h !== editor.text), editor.text, MENTION_LIMIT);
    const items = [editor.text, ...older];
    return older.length === 0 ? null : { kind: 'history', items, index: Math.min(menuIndex, items.length - 1), query: editor.text, typed: true };
  }
  return emojiPopup(editor, menuIndex);
};
const emojiPopup = (editor: Editor, menuIndex: number): Popup => {
  const m = emojiAt(editor.text, editor.cursor);
  const found = m === null ? [] : emojiItems(m.query, MENTION_LIMIT);
  return found.length === 0 ? null : { kind: 'emoji', items: found, index: Math.min(menuIndex, found.length - 1) };
};

/** `+ add a folder` (31.2a): the same completion popup the composer already draws, with folders as its items —
 *  no name prompt and no picker screen, because the repo is named after the folder. Git repos first; one you
 *  already have says so before you press anything, and one that is not a repo offers to `git init` there. */
const ADD_FOLDER = '/repo add ';
const folderHint = (f: FolderWire): string => (f.added ? 'already added' : f.repo ? 'a repo' : 'git init here?');
const foldersPopup = (editor: Editor, menuIndex: number, folders: readonly FolderWire[]): Popup => {
  if (!editor.text.startsWith(ADD_FOLDER)) return null;
  const typed = editor.text.slice(ADD_FOLDER.length).trim();
  const items = folders
    .filter((f) => typed === '' || f.path.toLowerCase().includes(typed.toLowerCase()))
    .map((f): MenuItem => ({ label: f.name, help: f.path, hint: folderHint(f), insert: `${ADD_FOLDER}${f.path}` }))
    .slice(0, MENTION_LIMIT);
  return items.length === 0 ? null : { kind: 'folders', items, index: Math.min(menuIndex, items.length - 1) };
};

const deckQuery = (text: string, input: DeckInput): readonly DeckItem[] => text.startsWith('/') && /\s/u.test(text)
  ? argumentItems(text, input) : deckItems(text.replace(/^\//u, ''), input);

/** An answer names files; it is never a command or a shell line, whatever it starts with. */
const answerPopup = (o: Pick<PopupInput, 'editor' | 'menuIndex' | 'files' | 'complete'>): Popup => filesPopup(o.editor, o.menuIndex, o.files, o.complete) ?? emojiPopup(o.editor, o.menuIndex);

/** What a line of your own opens as you type it. */
const linePopup = ({ editor, menuIndex, files, commands, folders, complete }: Pick<PopupInput, 'editor' | 'menuIndex' | 'files' | 'commands' | 'folders' | 'complete'>): Popup =>
  foldersPopup(editor, menuIndex, folders) ?? menuPopup({ editor, menuIndex, commands, complete }) ?? filesPopup(editor, menuIndex, files, complete) ?? sigilPopup(editor, menuIndex);

export const popupOf = ({ focus, editor, menuIndex, files, commands, deck, folders, inCard, search, complete }: PopupInput): Popup => {
  if (focus !== 'input' && focus !== 'pty') return null;
  // `^R`: the history, searched backwards as you type; the index wraps so `^R` again keeps cycling.
  if (search !== null) {
    const items = historyItems(editor.history, search.query, MENTION_LIMIT);
    return { kind: 'history', items, index: items.length === 0 ? 0 : search.index % items.length, query: search.query };
  }
  // The Deck reaches everything; `/` and `@` stay the fast paths and open their own, narrower lists.
  if (deck.open) {
    // The existing menu windows the full browse list; only typed matches use the completion cap.
    const input = { ...deck, files, limit: editor.text.replace(/^\//u, '') === '' ? Infinity : MENTION_LIMIT };
    const items = deckMenu(deckQuery(editor.text, input));
    return { kind: 'deck', items, index: Math.min(menuIndex, Math.max(0, items.length - 1)) };
  }
  return inCard === true ? answerPopup({ editor, menuIndex, files, complete }) : linePopup({ editor, menuIndex, files, commands, folders, complete });
};

/** The `/` menu: the names ranked and previewed (T19 row 3); a command's own arguments keep the registry's order. */
const menuPopup = ({ editor, menuIndex, commands, complete }: Pick<PopupInput, 'editor' | 'menuIndex' | 'commands' | 'complete'>): Popup => {
  const listed = slashItems(editor.text, commands);
  const items = editor.text.includes(' ') ? listed : rankMenu(listed, complete);
  return items.length > 0 ? { kind: 'menu', items, index: Math.min(menuIndex, items.length - 1) } : null;
};

/** Who the pick is for: the walked target — or you, until a front has been chosen at all (the first-run picker
 *  exists to choose the front; a role pick there closed it with none, R20 review). */
export const pickTarget = (fronts: FrontListResult, pickFor: number): Role => (fronts.chosen ? roleAt(pickFor) : 'front');

/** **Your own API keys the picker offers** (task row 109): a vendor with no key, or one switched off, is a row under the models —
 *  Enter on it pastes one, or turns it on — so the place you pick a model is the place you get one. A key that is on is
 *  its models' rows already. */
export const keyOffers = (fronts: FrontListResult): NonNullable<FrontListResult['keys']> => (fronts.keys ?? []).filter((k) => k.state !== 'on' || k.refused === true);

/** **A model on this machine, offered** (outside first-run test, 2026-12-11: no local row showed unless Ollama already ran
 *  a pulled model): while no Ollama model is listed, one row under the keys says how to get one; once one is pulled, its
 *  models are the rows. `local` is a search's word on it (`picker-search.ts`), which reads the whole list. */
export type PickerList = FrontListResult & { readonly local?: boolean };
export const LOCAL_OFFER = { label: 'Ollama · get a model on this machine', steps: 'install Ollama from ollama.com and `ollama pull` a model; it shows in /model once pulled · /model add <name> <url> adds another server' } satisfies { readonly label: string; readonly steps: string };
export const localOffered = (fronts: PickerList): boolean => fronts.local ?? !fronts.fronts.some((f) => f.id.startsWith('ollama:'));

/** Every row the picker walks: the models, then the keys it offers, then a model on this machine where none is listed. */
export const pickerRows = (fronts: PickerList): number => fronts.fronts.length + keyOffers(fronts).length + (localOffered(fronts) ? 1 : 0);

/** Where the picker's bar is: the walked position when the arrows have moved, else the row with the tick (`currentOf`)
 *  (frame, reader and keymap all read this one — a bar the reader cannot see broke screen-reader parity, R20 review). */
export const pickerBar = (fronts: FrontListResult, pick: number, role: Role = 'front'): number =>
  pick >= 0 ? Math.min(pick, pickerRows(fronts) - 1) : Math.max(0, fronts.fronts.findIndex((x) => currentOf(x, role, fronts.roles.find((r) => r.role === role)).current));

/** The action bar's whole line — the dial, the selected worker's state, the context gauge (P2). It outgrew this
 *  file's one-line derivations and owns a module of its own now; it is re-exported here, the way `takesWords`
 *  is, so every caller keeps reading the client's derivations from one place. */
export { statusOf };

/** The quiet line on an empty composer: an **invitation**, not a warning. The composer's own strip only draws
 *  it — in `overlay0`, cut at `PLACEHOLDER_MAX` — so every word it can say is written here (P3). One short
 *  line a state, no dash and no "not": a placeholder that argues with you is a sentence, not a prompt. */
export const placeholderOf = (ui: Ui, o: { readonly busy: boolean; /** What has the keys: `card` is the one that says a card is pending *and* the draft is empty (`focusOf`). */ readonly focus: Focus; /** The review pane pressed `x` and is waiting for a reason (pass 4 §1): its own words, or `''`. */ readonly asking?: string; /** The card on top — the whole card, because whether it is addressed is read off its rows as much as off its id (`addressedCard`). */ readonly card?: Question | null }): string => {
  // A question the review pane asked wins everything: `x` put the caret here on purpose, and `runLine` sends the
  // next line to that finding rather than filing it, so the prompt has to say so before it is typed.
  if (o.asking !== undefined && o.asking !== '') return o.asking;
  const card = o.focus === 'card' ? cardPlaceholder(ui, o.card) : null;
  if (card !== null && card !== ANSWER_IT) return card;
  // Attached, Enter really does reach the worker — `routeLine` gives `tell` only here — so it is the worker
  // that is addressed, whatever else is waiting.
  if (ui.attached !== null) return ui.prompting === true ? `Ask briefy · esc ↩ #${ui.attached}` : `Message #${ui.attached}`;
  return card ?? IDLE[o.busy ? 'busy' : 'free'];
};

// The design, 2026-10-22: the reference CLIs' own invitations — a line typed while it works is a follow-up, and `/` is
// the way to every command.
const IDLE = { busy: 'Add a follow-up, or / for commands', free: 'Ask Briefy, or / for commands' } as const;

/** Whether the line says only the invitation: nothing it asks, no card, no worker addressed (`breakpoint.ts barAlone`). */
export const inviting = (said: string): boolean => said === IDLE.busy || said === IDLE.free;

/** A card holds the keys until you type past it, so it is the thing to say — even mid-turn. Its own keys are on
 *  the card; the composer only says the other way out. */
const ANSWER_IT = 'Answer the card, or type';
/** What the composer says while a key card's own field has the line (task row 125). */
export const IN_THE_CARD = 'Type in the card above';

/** What the composer says under a pending card, by the card itself — as the keys and the router read it
 *  (`addressedCard`): an opening outlives a card answered from another client, and a bar on the field is an
 *  opening whether or not a key put it there. */
const cardPlaceholder = (ui: Ui, card: Question | null | undefined): string => {
  // An addressed card takes your next line, and outranks a worker attached earlier as `routeLine` does. On a
  // words-only card the bar is on the field from the start, so this line says so from the start: the owner read
  // "Answer the card, or type" over a card whose only row was the field, typed, and watched the answer become
  // task #2 (D2, 2026-09-16). It is also the only thing on screen that moves when ⏎ opens the field on such a
  // card, since the dialog has nowhere else to put the bar (#62, the owner, 2026-09-14).
  if (addressedCard(ui, card ?? null)) return IN_THE_CARD;
  // Put away with Esc, still pending: the one way back is the thing to say, or a `1` typed here is a chat line
  // the daemon cannot act on (the owner, 2026-09-16).
  if (ui.cardHidden !== null && ui.cardHidden === card?.questionId) return 'A card is waiting — Enter brings it back';
  return ANSWER_IT;
};

/** A pending card takes the keys until you type something else or press Esc. */
/** Which rows in the tree are blocked on you: the task each open card names. A card that names no task (a plan
 *  card, a front question) marks no row — the id has to come from the event, never from parsing a card id, whose
 *  digits are a timestamp (R20 review). */
export const waitingTasks = (questions: readonly Question[]): ReadonlySet<string> => new Set(questions.flatMap((q) => (q.taskId === undefined || q.taskId === '' ? [] : [q.taskId])));

export type LineContext = ScreenContext & {
  readonly question: Question | null;
  readonly attached: string | null;
  readonly busy: boolean;
  /** The card you addressed with Space, `s` or ⏎ on its field (17.3), and where its bar stands and whether it is
   *  put away — the three facts `addressedCard` reads. The router takes the facts, never the verdict, so what
   *  Enter does here is decided by the same reading that decides what the composer says it will do (R7). */
  readonly answering: string | null;
  readonly choice: number;
  readonly cardHidden: string | null;
  readonly cardKeys?: Ui['cardKeys'];
};
/** `said`: the sentence a `say` route puts in the dock — a line the client answers in words, sending nothing. */
export type LineRoute = { readonly go: 'quit' | 'clear' | 'menu' | 'open' | 'tell' | 'told' | 'answer' | 'queue' | 'turn' | 'repo' | 'say'; readonly id: string; readonly opens?: Partial<Ui>; readonly said?: string };

/** Where one submitted line goes (R25: decided here, applied in the App): a screen command opens its screen,
 *  the open card takes words — allow, deny, or type something else (R27) — an attached worker takes a tell,
 *  a busy turn queues it, else it runs. */
/** Only a card that states it takes words: a kind-less y/n confirmation must not eat a chat line (R20 review).
 *  The reading lives in `card-model.ts` with the choices it decides, and is re-exported here for its callers. */
export { takesWords };

/** The worker a line reaches: the one you addressed, while it is still running. One reading, used by the router
 *  and by the dock's hint, so what Enter says and what Enter does cannot drift (R20 review). */
const addressed = (c: Pick<LineContext, 'attached' | 'rows'>): string | null =>
  c.attached !== null && c.rows.find((r) => r.taskId === c.attached)?.state === 'running' ? c.attached : null;

/** This line is that card's answer: the card takes words *and* it is addressed — Space, as the key table has
 *  always said ("or space, then your words"), or the bar standing on its field, which is where a words-only card
 *  begins (D2, 2026-09-16). With the bar on a choice a typed line is new work, because a card that quietly eats
 *  a brief is how three task lines became one worker (the owner, 2026-09-03). A hidden card takes nothing. */
const answersCard = (c: LineContext): c is LineContext & { readonly question: Question } =>
  addressedCard(c, c.question);

/** The lines the client answers itself: leaving, a new conversation (the record keeps every turn, task row 104), and
 *  moving to another repo (17.1): `/repo <name>` re-attaches this session, `/repo add <path>` adopts a folder;
 *  `/repo` alone is the daemon's, the checkout's state. The attachment is the client's, so only the client can
 *  move it — and `/repo archive <name>` and `/repo remove <name>` are the daemon's for the same reason turned
 *  round (§P4, E7): they write the config, read every repo's tasks and touch briefy's own home, none of which a
 *  client has, and they must reach the phone too.
 *
 *  The word has to end at a space or at the end of the line, not at a word boundary: `\b` matches before the
 *  hyphen too, so a repo actually named `archive-tool` was read as the archive word with `-tool` after it and
 *  never opened. */
const MOVING = /^\/repo\s+(\S.*)$/u;
const LEAVING = /^(archive|remove)(?:\s|$)/u;
const ownLine = (text: string): LineRoute | null => {
  // `/quit` is gone (pass 4 §1); `/exit` stays and the menu still completes the one to the other.
  if (text === '/exit') return { go: 'quit', id: '' };
  if (text === '/clear') return { go: 'clear', id: '' };
  // **The menu is the help** (pass 4 §1). `/help` used to print the whole registry into the conversation — a
  // list you read and then have to retype, which is the same shape as answering a question with a list of
  // commands to try. On a client with a menu it opens the menu; the relay still gets `helpText()`, because it
  // has no menu to open and nothing else to read.
  if (text === '/help') return { go: 'menu', id: '' };
  const moving = MOVING.exec(text);
  const target = (moving?.[1] ?? '').trim();
  return moving === null || LEAVING.test(target) ? null : { go: 'repo', id: target };
};

/** `tell #60 do it again` — the one way to reach a worker without attaching (P6). The dock is the only composer
 *  on the screen and every line you type goes to Briefy, so the address has to be *in the line*: the id is named
 *  outright, which is the shape the router already reads as an instruction to a running worker rather than as a
 *  question ("tell" is the only verb that carries both senses, `core/router.ts`).
 *
 *  Only a worker that is running: a tell to one that has finished is refused by the daemon and the line is lost
 *  from the composer, so it is a turn here and Briefy answers it in words (R20 review, the same rule the
 *  attached address follows). */
const TELL = /^tell\s+#(\d+)\s+(\S.*)$/u;

const told = (text: string, c: LineContext): LineRoute | null => {
  const at = TELL.exec(text);
  const id = at?.[1];
  if (id === undefined) return null;
  const row = c.rows.find((r) => r.taskId === id);
  if (row === undefined) return null;
  // **A task that has stopped is answered, never re-filed.** The router reads `tell #<id>` as an instruction
  // rather than a question (`core/router.ts`), so a tell to a worker that has finished fell through to a turn
  // and came back as a *new task* with a worktree and a worker of its own — the owner typed one and watched #3
  // open (found by driving it, R27). A line that names a task this repo knows is about that task.
  return row.state === 'running' ? { go: 'tell', id } : { go: 'told', id };
};

/** A line with no slash and no bang: the only kind that can answer a card or reach a worker you addressed. */
const plainRoute = (text: string, c: LineContext): LineRoute | null => {
  if (text.startsWith('/') || text.startsWith('!')) return null;
  // The card you just addressed wins: Space said these words are its answer, and an address to a worker made
  // earlier is the older intent (the owner's drive, 2026-09-03 — a stale tell ate an answer).
  if (answersCard(c)) return { go: 'answer', id: c.question.questionId };
  // The address outlives the worker: a line to one that has finished is refused by the daemon and lost from the
  // composer (R20 review, blocker), so it is new work here — the same state the dock's hint reads.
  return addressed(c) === null ? null : { go: 'tell', id: c.attached ?? '' };
};

/** The names the board's workers go by: what stands where a command takes a task (`core/commands.ts Known`). */
const knownIn = (c: Pick<ScreenContext, 'rows'>): Known => ({ workers: () => c.rows.flatMap((r) => (r.name === undefined || r.name === '' ? [] : [r.name])) });

/** A line for Briefy: a turn now, or queued behind the one in flight. */
const sent = (c: Pick<LineContext, 'busy'>): LineRoute => (c.busy ? { go: 'queue', id: '' } : { go: 'turn', id: '' });

export const routeLine = (text: string, c: LineContext): LineRoute => {
  // A sentence that starts with a command's name opens no screen and moves nowhere: it is a turn, as the daemon reads it.
  if (misfit(text, knownIn(c))) return sent(c);
  const own = ownLine(text);
  if (own !== null) return own;
  const named = told(text, c);
  if (named !== null) return named;
  const opens = screenCommand(text, c);
  if (opens !== null) return { go: 'open', id: '', opens };
  const unpicked = text.trim() === '/model' ? unpickable(c.fronts) : null;
  if (unpicked !== null) return { go: 'say', id: '', said: unpicked };
  return plainRoute(text, c) ?? sent(c);
};

/** A command whose answer is a screen opens the screen (R27: the owner ran /model, read a line of text, and
 *  rightly asked where the picker was): /model is the picker, /board is the board. The daemon still answers
 *  both with words, for the clients that have no screens (the relay, a phone). */
type ScreenContext = { readonly fronts: FrontListResult | null; readonly selected: string | null; readonly rows: readonly { readonly taskId: string; readonly state?: string; /** Your name for it (task row 66): `/diff <name>` opens it. */ readonly name?: string }[]; readonly cockpit: Cockpit; readonly diffPin: DiffPin; /** The two switches the client keeps for itself (T18): motion, and every fold on a worker pane open (ctrl+o). Read as on and off where a caller has no client state to hand. */ readonly motion?: boolean; readonly details?: boolean };

/** `/diff <id>` is a **client act**,
 *  not a turn (§7). It used to go to the daemon, which answered with the whole change as text into the
 *  conversation; the turn then stepped the selection aside, the contextual diff pane closed, and the focused
 *  pane flipped to a transcript full of raw git output. The pane that exists to show a change shows it.
 *
 *  The daemon still answers `/diff` with words — for a client with no screens, which is what the relay is. */
const DIFF_LINE = /^\/diff\s+(\S+)$/u;

/** The task a typed word names: a worker's name (task row 66), or its number with or without the `#`. */
const taskWord = (rows: ScreenContext['rows'], word: string): string => namedTask(rows.map((r) => ({ id: r.taskId, name: r.name ?? '' })), word) ?? word.replace(/^#/u, '');

/** Rows open worker Changes; commands open its whole document, marked with the way one Esc goes back (`withWayBack`,
 *  walk 6). Both replace the retained Changes scope. */
export const openDiff = (c: Pick<ScreenContext, 'cockpit' | 'diffPin'>, taskId: string, whole = true): Partial<Ui> => {
  const shown = boardLocalTo(selectBoardTab(selectedIn(c.cockpit, taskId), 'changes'), { whole, top: 0 });
  const cockpit = whole ? withWayBack(c.cockpit, shown, taskId) : shown;
  return {
    selected: taskId,
    // A pane pinned shut is given back to the selection: asking for a diff and being shown nothing is worse than
    // a pin that quietly ends. A pin held *open* already shows it, and is left alone.
    ...(c.diffPin === 'off' ? { diffPin: 'auto' } : {}),
    // Looking at a worker keeps its terminal's keys; a command puts the keys on the whole document.
    cockpit: whole ? focusPane(cockpit, DIFF_PANE) : cockpit,
  };
};

/** The three a command asks the daemon for (pass 4 §2). The ask goes on `ui.surface` and an **empty view** goes
 *  up with it, so the modal is on screen the moment you press Enter rather than one round trip later — a line
 *  that appears to do nothing for 80 ms is a line you type twice. `effects.ts` replaces the view when the
 *  socket answers; `screens/opened.ts` holds both halves. */
const opening = (text: string): Partial<Ui> | null => {
  const ask = askOf(text);
  return ask === null ? null : { surface: { ...ask, at: 0 }, screen: reading(ask.kind, ask.arg), modalScroll: 0 };
};

/** The surfaces the client already holds the state for: the picker, the dial, the board. `/diff` and the three
 *  asks are read separately because each carries an argument. */
const HELD: Readonly<Record<string, (c: ScreenContext) => Partial<Ui> | null>> = {
  // Only with a row to pick: an empty picker is drawn nowhere and holds Esc, so `routeLine` says why instead. Sent on to
  // the daemon, the line's answer was kept out of the conversation as a modal's would be — and nothing said anything.
  '/model': (c) => (unpickable(c.fronts) === null ? { picking: true, pick: -1, pickFor: 0 } : null),
  '/mode': () => ({ dial: true }),
  // The client's own two switches (T18 rows 1 and 3): nothing crosses the socket for either.
  '/motion': (c) => ({ motion: !(c.motion ?? true) }),
  '/details': (c) => ({ details: !(c.details ?? false) }),
};

/** `/settings`, `/settings models`, `/settings effort`: the dialog on the tab named — or searching for any other word,
 *  which is what a word typed after the name almost always is: the setting you came for. The word starts past the
 *  blanks (row 41): from inside a pasted run of them, before a break, it cost the square of the run. */
const SETTINGS_LINE = /^\/settings(?:\s+(?!\s)(.+))?$/u;
const settingsOpened = (text: string): Partial<Ui> | null => {
  const word = SETTINGS_LINE.exec(text.trim())?.[1]?.trim();
  if (word === undefined) return SETTINGS_LINE.test(text.trim()) ? { settings: SETTINGS_OPEN } : null;
  // The daemon's own words, said and never searched for: the plan-chat switch, the keep-or-move answer and a feature
  // turned on or off (`harness/settings-said.ts`, `core/features.ts`). A bare `chat` or `phone` is still a search.
  if (word.startsWith('plan-chat ') || /^chat\s+(?:keep|move)$/u.test(word) || featureWord(word)) return null;
  const tab = tabNamed(word);
  return { settings: tab < 0 ? { ...SETTINGS_OPEN, search: word } : { ...SETTINGS_OPEN, tab } };
};

const screenCommand = (text: string, c: ScreenContext): Partial<Ui> | null => {
  const diff = DIFF_LINE.exec(text);
  if (diff !== null) return openDiff(c, taskWord(c.rows, diff[1] ?? ''));
  return opening(text) ?? settingsOpened(text) ?? HELD[text.trim()]?.(c) ?? null;
};

/** A card — a question, or a lapsed login — takes the keys while the draft is empty (blanks count, `blankDraft`), and
 *  gives them back the moment you type: `y n a` and `l u n` are answers, not letters, only when there is nothing else
 *  they could be. */
export const focusOf = (ui: Ui, card: { readonly question: Question | null; readonly login: Login | null }, editor: Editor): Focus => (ui.focus === 'input' && (card.question || card.login) && blankDraft(editor.text) && cardTakes(ui, card) ? 'card' : ui.focus);

