import { popupKey } from './keymap-popup.js';
// Key routing as a pure function (R11, E31): a keypress plus a snapshot of the screen → the commands the app
// runs. One small router per focus; nothing here touches React or the socket.
import type { Ask, Viewed } from './screens/opened.js';
import type { KeysAt, KeysOf } from './screens/keys.js';
import type { FrontListResult, SettingsKeep, SettingsView } from '../core/rpc.js';
import type { Role } from '../core/roles.js';
import type { Marks } from '../core/theme.js';
import type { SettingsInput, WheelSet } from './settings-model.js';
import { nextProfile, type Profile } from '../harness/modes.js';
import type { CommandAction, CommandUi } from './command-form.js';
import { keyToAction, type Editor, type EditorAction } from './editor.js';
import { metaKey, metaLetterOf, searchKey } from './chords.js';
import { attachKey, detach, emptyDraftKey, emptyEnter, prefixCommands, tabKey } from './keymap-cockpit.js';
import { ctrlC, quitAsked } from './keymap-quit.js';
import { LEAVE } from './keymap-config.js';
import { leaveToggle, nowhere } from './leave-toggle.js';
import { boardHasKeys, boardKey, toChat, TYPED, type BoardKey } from './keymap-board.js';
import { diffKey } from './keymap-diff.js';
import { modeKey, scrollKey } from './keymap-dialogs.js';
import { dialogKey, firstKeys, redraw } from './keymap-stack.js';
import { call, patch, quitArmed } from './keymap-cmd.js';
import { chordName } from './keymap-chord.js';
import type { Cockpit, DiffPin, PaneRoom } from './cockpit-tree.js';
import type { Arrow, Edge, Grabbed } from './edges.js';
import type { Browse, BrowseAsk } from './browse.js';
import { escapeKey } from './keymap-escape.js';
import { agentsKey, filesKey, keysSheetKey, reposKey, siblingKey, workerKey } from './keymap-screens.js';
import type { Popup } from './menu.js';
import type { RowHit } from './paint/model.js';
import type { Spot } from './screens/cockpit-hit.js';
import type { CrewFilter } from './screens/sidebar-crew.js';
import type { Watched } from './screens/live-worker.js';
import { FOCUS_IN, FOCUS_OUT, focusReport, KITTY_REPLY } from './notify.js';
import type { CardHeld, Login, Question } from './state.js';
import { cardFocusKey, onCard, ownRowKey } from './card-keys.js';
import type { Program } from './handover.js';
import { transcriptKey, type TranscriptKey } from './transcript.js';
import type { Chip } from './offer.js';
import type { LineBox, NewPick, SwitchAsk } from './new-form.js';
import type { Confirm, MenuCommand, RowMenuAt } from './screens/row-menu.js';
import { deckTaken } from './deck.js';

/** Where the keys go: the composer, an open card, the tasks screen, a worker's own screen (S7), the worker attached
 *  (S8), the keys sheet, the transcript, a review (S9). */
export type Focus = 'input' | 'card' | 'agents' | 'worker' | 'pty' | 'help' | 'transcript' | 'review' | 'files' | 'graph' | 'repos';

export { NO_KEYS, type KeyFlags } from './key-flags.js';
import type { KeyFlags } from './key-flags.js';

/** What the daemon answered a line typed into a settings row: the row's id, its words, and whether it refused. */
type SettingsSaid = { readonly row: string; readonly text: string; readonly bad: boolean };

export type Ui = WheelSet & CommandUi & CardHeld & {

  /** The first run (task row 54): the welcome card while it stands — what the machine already has ready — or null. */
  readonly welcome: { readonly found: readonly string[]; readonly review?: string } | null;
  /** The dry run while this session is in it: where Esc takes it back to, as `/repo` would name it. */
  readonly tour: { readonly back: string; /** The lines typed in the run, for your project's composer. */ readonly kept?: string } | null;
  readonly focus: Focus;
  /** The surface `?` was pressed on, whose keys the overlay lists while `focus` is `help` (`screens/keys.ts`, slice 6a). */
  readonly keysOn?: KeysOf;
  /** Where that sheet stands: the places opened or shut, and how far it is scrolled (`screens/keys.ts KeysAt`). */
  readonly keysAt?: KeysAt;
  /** Where the pointer is: the screen row, and the column in that row's own columns. The row lights up there —
   *  on the floor only the region the pointer is in — so the mouse always has a visible target. In the cockpit
   *  (T18 row 4) it is set only over a row of a headless pane that stands for something — `pane` and `hit` say
   *  which — and patched only when that row changes, so an idle move still costs no frame. */
  readonly hover: { readonly row: number; readonly column: number; readonly pane?: string; readonly hit?: RowHit } | null;
  /** A resting pointer temporarily reads a board row without moving the keyboard selection. */
  readonly boardRest?: { readonly key: string; readonly due: number } | undefined;
  readonly detail: boolean;
  readonly selected: string | null;
  /** The board's lit row (the Briefy tab, 2026-09-24): a task's id or a pull request's `#<n>`. Its own, never the
   *  selection — walking the board moves its detail and tab counts, never a worker tab's pane (`showIn`);
   *  only ⏎ opens the row. */
  readonly boardAt: string | null;
  /** The tab in front before this one, by its id (task row 80): where `^A ;` goes back to. Kept by `ui-patch.ts`. */
  readonly tabBefore: string | null;
  readonly attached: string | null;
  /** What the pointer picked up and has not let go of: a handle it is moving — one of the four edges, with the
   *  offset the press had from its line (T20) — or the draft it is selecting (1.38). A press captures, so every
   *  report until the release belongs to it whatever it is over. */
  readonly dragging: Grabbed | 'composer' | null;
  /** The handle under the pointer (T20): the grip lights and the pointer wears a resize shape while it is there.
   *  Patched only when the handle under the hand changes, so an idle mouse move costs no frame. */
  readonly grip: Edge | null;
  /** The folds a press set on a worker's calls, keyed `task:call` (slice #2). One map for every surface that draws the calls; unset means the default — the latest edit open, the rest folded. */
  readonly callFolds: Readonly<Record<string, boolean>>;
  /** A press on a pane's own content that may become a drag (T18 row 7): where it started, and the cell it was
   *  at — the click it would have been is run on release, if the hand never moved. */
  readonly selecting: { readonly anchor: Spot; readonly at: { readonly row: number; readonly column: number } } | null;
  /** The text selected in a pane (T18 row 7), from the anchor to where the drag reached, in the pane's own
   *  lines and columns: drawn on the focus ground, copied by `y`, gone on Esc. */
  readonly selection: { readonly pane: string; readonly from: Spot; readonly to: Spot } | null;
  /** The timeline overlay (T18 row 6, `^A t`): which worker's turns it lists, and the turn the bar is on. */
  readonly timeline: { readonly taskId: string; readonly at: number; /** `f` was pressed: ↵ forks from the turn, where it jumped to it. */ readonly fork?: true } | null;
  /** Motion on this client (T18 row 1): `/motion` turns the shimmer, the star and every flash off and on again
   *  without leaving the room. The environment's own switch (`BRIEFY_MOTION=off`) is read once at start. */
  readonly motion: boolean;
  /** Every fold on a worker's pane open (the design, 2026-10-22): `ctrl+o` and `/details` toggle it, and a press on
   *  one fold overrides it for that fold (`callFolds`). Off, a run of looking is one line and a cut says its count. */
  readonly details: boolean;
  /** The files a press unfolded in the diff pane, keyed `task:file` (`diff.ts foldKey`). Unset is folded: the
   *  pane opens as a list of files with their counts, and a change is read only where you asked for it. */
  readonly diffFolds: Readonly<Record<string, boolean>>;
  /** The rail's cursor is on `+ add a folder` — the last stop in the repos half (31.2a). Never set with
   *  `repoAt`: one cursor, one place. */
  readonly adding: boolean;
  /** The workers pinned as tabs on the floor's strip, in the order drawn (31.4). The attached repo's, so a
   *  switch replaces the set (31.11). */
  readonly tabs: readonly string[];
  /** Which pane your keys reach: its rule and its legend are the accent, and a click moves it (31.4). */
  readonly pane: 'live' | 'owned';
  /** How far back from the live end each pane is scrolled; 0 is the end, the way a terminal opens (31.5). */
  readonly panes: { readonly live: number; readonly owned: number; /** The rail's halves count *down* from their tops, where a needs-you-first list reads from; a pane counts back from its live end. */ readonly rail: number; readonly repos: number };
  /** The rail's cursor is on this repo (its path) rather than on the selected worker; ⏎ moves the session there. */
  readonly repoAt: string | null;
  /** The card your next line answers: set by Space on a card that takes words, cleared when it is answered or
   *  dismissed. Until then a typed line is new work, whatever waits (17.3). */
  readonly answering: string | null;
  readonly menuIndex: number;
  readonly profile: Profile;
  /** **What the daemon says about full-auto here** (part E item 3, split 3), never computed on this side: the
   *  state, the one sentence about the run, and whether the switch may be taken yet. A client that worked the
   *  rate out for itself would be a second reading of the number the digest prints (R7). */
  readonly shadow: { readonly state: 'off' | 'shadow' | 'live'; readonly line: string; readonly mayConfirm: boolean; /** The position was last moved from another client. */ readonly elsewhere?: true | undefined };
  readonly picking: boolean;
  /** The row the picker's bar is on; −1 follows whichever row is chosen for the target. */
  readonly pick: number;
  /** Who the pick is for (16.5): an index into the tabs (`SHOWN_ROLES`) — Briefy, the worker, the reviewer. */
  readonly pickFor: number;
  /** The choice the card's bar is on — arrows move it, Enter takes it (§4a S5). */
  readonly choice: number;
  readonly lastCtrlC: number;
  /** The turn the last `^C` stopped and asked over, null where none ran: only a press on that same turn, or with none
   *  running, quits (`keymap-quit.ts ctrlC`). */
  readonly ctrlCTurn: string | null;
  readonly lastCtrlD: number;
  readonly lastEsc: number; /** The last Enter pressed, or line queued: what `sendNow` waits past. Absent before any. */ readonly lastEnter?: number;
  readonly focused: boolean;
  /** Mouse reporting on: rows and the board answer a click. Off frees the terminal's own text selection. */
  readonly mouse: boolean;
  /** The letter whose ctrl chord gives an attached terminal's keys back (`keys.json`); absent is `q`. */
  readonly leave?: string;
  /** The CLI you last left with the leave chord (task row 64, `leave-toggle.ts`): on the Briefy tab the chord goes back
   *  to it while it is still open. Absent until you leave one. */
  readonly leftRoom?: string;
  /** The card `ctrl+q` opened here, off its own tab (`card-home.ts summon`), and the CLI whose keys came off for it and
   *  go back once it is answered or put away. Absent or null is none. */
  readonly summoned?: string | null; readonly keysBack?: string | null; /** Briefy's line is open over a room (`room-keys.ts openLine`). */ readonly prompting?: boolean; /** When a ^C into a room at rest was held (`room-keys.ts closeGuard`); 0 or absent is none. */ readonly roomCtrlC?: number; /** The box an act that cannot be undone asks first (task row 74, `confirm.ts`); absent or null is none. */ readonly confirm?: Confirm | null;
  /** When you last typed into the terminal you hold, kept at most once a second: the breakpoint inbox reads it
   *  (`breakpoint.ts`). Absent is never. */
  readonly typedAt?: number;
  /** What a room did while you were away, said when you came back to it (`room.away`): above the composer until your
   *  first key. */
  readonly away?: { readonly taskId: string; readonly lines: readonly string[] } | null;
  /** The Deck is open: one fuzzy list over commands, tasks and files, and then over legal arguments. */
  readonly deck: boolean;
  /** The mode dial is open. ⇧⇥ opens it and moves through it; Esc or Enter closes it (§4a P4). A dial that
   *  changes the mode without showing what the other three do is a keystroke, not a control. */
  readonly dial: boolean;
  readonly chats?: import('./chats-box.js').ChatsBox | null; /** `/chats`: the folder's chats to go on with one (`chats-box.ts`). */
  /** The card of what an agent has left — its context and its plan's windows (task row 115): a click on the bar's gauge
   *  opens it on the task the bar was about (null: the chat's own model), Esc closes it. Absent or null is closed. */
  readonly usage?: { readonly taskId: string | null; /** The page it is on; absent, the card itself. */ readonly page?: 'details' | 'workers' | 'chat'; /** This chat's every call is counted, once, not its newest at each turn. */ readonly all?: true; /** `s` was pressed: ↵ asks for the full status. */ readonly status?: true } | null;
  /** What is open over the panes: a view an **event** built — `/why` (S3), a gate that refused (S2), a plan card
   *  (S6) — or one a **command** asked for (pass 4 §2: `/report`, `/memory`, `/checks`). Esc closes it. */
  readonly screen: Viewed | null;
  /** The ask behind a command's view, held from the moment the line is typed so the modal opens at once and
   *  fills in when the socket answers — `ui.files` + `extra.files`, the same two parts (`screens/opened.ts`). */
  readonly surface: Ask | null;
  /** The prefix has been pressed and the next key is a suffix. */
  readonly prefix: boolean;
  /** Whether `^A d` is holding the diff pane open or closed, or leaving it to the selection (§B8). */
  readonly diffPin: DiffPin;
  /** `+`'s dialog: the line being typed into it, or null when it is not open (§B10). */
  readonly newTask: string | null;
  /** The form's caret, undo and pasted text, retained while its worker choices change. */
  readonly newDraft?: Editor | null;
  /** What `+`'s form will open (`new-form.ts`): a task, or a room on a CLI, with its model and effort. Absent is a task. */
  readonly newPick?: NewPick;
  /** The in-TUI folder browser, when it is open (§C11). It is the fallback for a machine with no folder dialog
   *  of its own, or `--tui`; everywhere else adding a repo opens the operating system's picker. */
  readonly browse: Browse | null;
  /** The operating system's folder picker is out (§C11). The picker is modal: a dialog says so, and nothing but
   *  Esc reaches the cockpit until it answers (`add-repo.ts holds`). Unset is not out. */
  readonly osPicker?: boolean;
  /** What the pointer moves in the cockpit: the sidebar's width, how far back each of its halves is, how many
   *  rows the dock has been dragged to (P6), and the diff pane's columns — `null` until it is dragged, which is
   *  its share of the surface (T20). A pane's own place is the pane's (`cockpit.tabs[].panes[]`), because there
   *  is more than one of them. The three sizes are kept per repo in the daemon's config (`cockpit.sizes`). */
  readonly cockpitAt: { readonly width: number; readonly repos: number; readonly workers: number; readonly dock: number; readonly diff: number | null };
  /** The count on the workers header this client picked (`sidebar-crew.ts`): the crew shows its rows alone until a
   *  dropdown selection or Esc on the crew. Each client starts on Working; null shows All. */
  readonly crewFilter?: CrewFilter | null;
  /** Whether this client opened the crew's fold of settled rows. Unset is shut. */
  readonly settledOpen?: boolean;
  /** The reply whose offer Esc put away (`Not now`, the decision card's), by its line's `seq` (`offer.ts latestOffer`).
   *  Unset is none: a later reply offers again. */
  readonly offerShut?: number;
  /** The option the offer's `→` stands on — stepped onto with `↓`, walked with ↑/↓ — on the reply whose offer it is
   *  (`at`, its line's `seq`). Unset, another reply's, or under zero: not on it, and the line is yours (`offer.ts offerOnOf`). */
  readonly offerOn?: { readonly at: number; readonly index: number };
  /** The tabs, their panes, which pane has the keys, and what mode the arrows are in (`cockpit-tree.ts`). */
  readonly cockpit: Cockpit;
  /** How far down the top dialog's own content is scrolled (§1, §6). One number for every dialog that scrolls,
   *  because only one of them is ever drawn: the card and the plan are as long as what a worker asked, and a
   *  question you cannot read to the end of is a question nobody can answer. */
  readonly modalScroll: number;
  /** The card put away with Esc, by its own id (§6). It is **hidden, not declined**: it stays pending, its row
   *  stays blocked and its pane's title says so, and ⏎ or Space on an empty composer brings it back. */
  readonly cardHidden: string | null;
  /** The settings dialog — `^A s`, `/settings`, ≡ settings at the foot of the sidebar — and where it is: the tab, the row
   *  the bar is on, what `/` has typed into its search (null when it is not searching), what is being typed into a row
   *  (null when nothing is) and the daemon's answer to the last one kept, on the row it was typed in (task row 127).
   *  Null when it is closed (§0's modal, §3's `s`). */
  readonly settings: { readonly tab: number; readonly row: number; readonly search: string | null; readonly input: string | null; readonly said?: SettingsSaid; /** Each choice changed while the dialog is open, by row name — what it was and is: said once, as it closes. */ readonly set?: Readonly<Record<string, { readonly from: string; readonly to: string; /** It is this project's own (`ChoiceRow.here`). */ readonly here?: boolean }>> } | null;
  /** The menu a right click opened on a sidebar row (§3) or a board row (task row 74): where the pointer was, which
   *  row it was on, and what that row is. Nothing else on screen changes while it is up — a box where you clicked. */
  readonly rowMenu: RowMenuAt | null;
  /** Which glyph a state mark wears in the sidebar: herdr's dots, or a glyph per state for a terminal whose
   *  colours you do not trust. The daemon keeps it (`/marks`, the settings dialog's look tab) and this is the
   *  client's copy of it, read on connect and on every `settings.changed` — as `profile` is the dial's. */
  readonly marks: Marks;
  /** Where a rule said with no place holds (task row 93, `new rules apply to this project`): the client's copy of your
   *  rule, read on connect and on every rule kept or forgotten, as `marks` is — what ⇥ on a rule line walks from. */
  readonly rulesFresh?: SettingsView['rules']['fresh'];
  /** `^R`: the history searched backwards as you type; `^R` again is the next older match, Tab takes it, Enter runs it. */
  readonly search: { readonly query: string; readonly index: number } | null;
  /** The files screen (F1): what you typed to filter, the cursor, how far the preview is scrolled, and the
   *  screen it was opened from — Esc goes back there, not always to the composer. */
  readonly files: { readonly query: string; readonly index: number; readonly top: number; readonly from: Focus } | null;
  /** The cursor on the repos screen (R1). */
  readonly repoIndex: number;
  /** A finished task's stored events, replayed to `at` (−1 is the end) on its own screen (S7). */
  readonly replay: { readonly taskId: string; readonly at: number } | null;
};

export type Command =
  | { readonly type: 'command-ui'; readonly action: CommandAction }
  | { readonly type: 'patch'; readonly patch: Partial<Ui> }
  | { readonly type: 'edit'; readonly action: EditorAction }
  /** `said`: the corner's line once the daemon answered ok — never before, so a refusal reads as the refusal alone. */
  | { readonly type: 'call'; readonly method: string; readonly params?: unknown; readonly said?: string }
  | { readonly type: 'submit' }
  /** The first run (task row 54): ⏎ on the welcome card watches the dry run, Esc there skips it, Esc in the run leaves. */
  | { readonly type: 'tour'; readonly action: 'start' | 'skip' | 'leave' }
  /** Tab: take what the popup offers into the draft without sending it. */
  | { readonly type: 'complete' }
  | { readonly type: 'open-new-task' }
  | { readonly type: 'clearDraft' }
  | { readonly type: 'quit' }
  /** ↑ on an empty composer while lines are queued: the last one comes back into the draft (C3 `↑ to take back`). */
  | { readonly type: 'unqueue' | 'send-now' }
  /** Enter on the row the pointer rests on (T18): what a click there does, keyed from the keyboard. */
  | { readonly type: 'press-hovered' }
  /** `y`: the pane's selection to the clipboard (T18 row 7). */
  | { readonly type: 'copy-selection' }
  /** ↵ on the timeline overlay (T18 row 6): the pane on that worker scrolls to the turn and opens it. */
  | { readonly type: 'jump-turn'; readonly taskId: string; readonly turn: number }
  | { readonly type: 'say'; readonly text: string; readonly note?: 'hint' }
  /** Enter on the repos screen: this session moves to that repo (17.1). */
  | { readonly type: 'attachRepo'; readonly index: number }
  | { readonly type: 'transcript'; readonly key: TranscriptKey }
  | { readonly type: 'pick'; readonly index: number; readonly role: Role }
  /** Hand the terminal to your editor on the plan document and take it back (§12 phase 3). */
  | { readonly type: 'edit-plan' }
  /** `^E`: the draft in your editor, and back into the composer as you saved it (T19 row 3). */
  /** …and `^V`: the clipboard's picture into it (`engine/draft-files.ts`). */
  | { readonly type: 'edit-draft' | 'paste-picture' }
  /** `^A o`: the worker's checkout in your editor (plan step 2b, `engine/open-in.ts`). */
  | { readonly type: 'open-checkout'; readonly taskId: string }
  /** `l` on the login card: hand the terminal to the vendor's login, then reopen the front on that login. `room-sign-in`:
   *  `ctrl+q l` over a room whose CLI shows its login screen — its CLI's own login, then the room again on it. */
  | { readonly type: 'sign-in'; readonly candidate: string; readonly program: Program }
  | { readonly type: 'dismiss-login' } | { readonly type: 'room-sign-in'; readonly taskId: string }
  /** Tab on the floor's chip: the next waiting card (M17 17.3). */
  | { readonly type: 'defer-card'; readonly back?: true }
  /** Step through a task's change one hunk at a time (§12 phase 4). */
  | { readonly type: 'review'; readonly taskId: string }
  | { readonly type: 'review-key'; readonly input: string; readonly key: KeyFlags }
  /** An item of a row's menu was taken — with the keys, or with a second click (§3) — the board's lit row's menu was
   *  opened from the keys, or the box an item asked was said yes to (task row 74). */
  | MenuCommand
  /** The in-TUI folder browser asked for something the filesystem has to answer (§C11): walk into a folder, go
   *  up, go home, or take the one it is on. The keymap decides *what*; only the engine can read a directory. */
  | { readonly type: 'browse'; readonly ask: BrowseAsk }
  /** `+`'s dialog (§5): file this line as a task, whatever the router would have guessed it was, and open the
   *  tab for it now — the engine sends the turn and binds the tab when `task.created` names it. */
  | { readonly type: 'file-task'; readonly text: string }
  /** `+`'s form on a room (2026-10-01): open it on this CLI, starting on `prompt`, at the model and effort chosen — and
   *  the key its rooms run on, typed in the form's hidden field. */
  | { readonly type: 'open-room'; readonly cli: string; readonly prompt: string; readonly model?: string; readonly effort?: string; readonly key?: string }
  /** `s` on a row (task row 50): the form, moving that task to another model and effort — and `go-room`, the agents
   *  form's Enter on an agent open here (2026-10-05): back into it, on its own tab. */
  | { readonly type: 'open-switch' | 'go-room'; readonly taskId: string }
  /** The form's Enter on a switch: the task, where it goes, and the line it is told with it. */
  | { readonly type: 'switch-task'; readonly ask: SwitchAsk } | { readonly type: 'chats'; readonly ask: import('./chats-box.js').ChatsAsk } /** …and `/chats`: older chats read, or another chat gone on with. */
  /** The rename box and the tell box on a task (task row 113): `+`'s box, one line about it — and its Enter. */
  | { readonly type: 'open-line'; readonly box: LineBox }
  | { readonly type: 'line-box'; readonly box: LineBox; readonly text: string }
  /** ↵ on what was typed into a settings row (task row 127): its line kept quietly, the answer said on that row. */
  | { readonly type: 'settings-keep'; readonly row: string; readonly keep: SettingsKeep }
  /** The open dialog's own content moves by `by` rows (§1). The **engine** applies it, because the clamp is the
   *  room the dialog was drawn in and only the frame knows that — an unclamped `back` is rows of wheel that
   *  move nothing, which is §8's defect in the one region that is not a pane. */
  | { readonly type: 'scroll-modal'; readonly by: number; readonly unit: 'rows' | 'pages' }
  /** Run a line exactly as if it had been typed: what a key on a surface does when the thing it stands for is
   *  already a command (pass 4 §2). `d` in the report modal is `/diff <id>`, which is a client act; `w` in the
   *  checks modal is `/checks write`, which is a turn. The key knows *which line*; only the engine knows what a
   *  line does, and it already does — this is the row menu's own path without the row (R7). */
  | { readonly type: 'line'; readonly text: string };

export type KeyContext = {
  /** The usage modal's visible switch action, derived from the current frame. */
  readonly usageSwitch?: boolean; readonly input: string;
  readonly key: KeyFlags;
  readonly ui: Ui;
  readonly focus: Focus;
  readonly editor: Editor;
  readonly popup: Popup;
  readonly question: Question | null;
  /** All pending cards: a selected Board row can answer a different card from the one at the front. */
  readonly questions?: readonly Question[];
  /** The card that waits for you and is not drawn (`card-home.ts cardAsks`): `ctrl+q` opens it here. Absent is none. */
  readonly asks?: Question | null;
  /** The login card, when a login has lapsed and nothing has been chosen yet. */
  readonly login: Login | null;
  readonly busy: boolean;
  /** The turn on show (`open-turns.ts`): what a stop is for. A stop that names none the daemon refuses (front-door E2). */
  readonly turn?: string | null;
  /** The tasks in the order the screen draws them, with the model and the state on each — what `↑↓` and `s`
   *  move over, and whether `a` has a running program to hand the keys to. */
  readonly rows: readonly { readonly taskId: string; readonly adapter: string; readonly state: string; /** Your name for it, and what was asked of it (task row 66): what `^A ,` fills its line from. */ readonly name?: string; readonly brief?: string; /** A room (rooms P1b): `^A a` reaches it while its terminal is open (`tree.ts openRoom`). */ readonly room?: boolean; /** Its CLI is closed (`tree.ts closedRoom`): Enter on nothing opens it again. */ readonly closed?: boolean; /** Its CLI shows its own login screen (`tree.ts signedOutRoom`): `l` on Briefy's line over it signs in. */ readonly signedOut?: boolean; /** Its CLI is open and at rest (`tree.ts restingRoom`): a ^C there is held once (`room-keys.ts closeGuard`). */ readonly resting?: boolean }[];
  readonly adapters: readonly string[];
  readonly now: number;
  readonly searching: boolean;
  /** How many lines wait behind the running turn — what `↑` on an empty composer takes back. */
  readonly queued: number;
  readonly fronts: FrontListResult | null;
  /** The paths the files screen shows for the current query, so Enter knows what is under the cursor. */
  readonly files: readonly string[];
  /** The attached worker has a real terminal (M17 17.2): keys go to it as bytes, not to the composer. */
  readonly attachedScreen: boolean;
  /** The keyboard flags that terminal's program pushed (rooms task row 2, `core/vt-keys.ts`): what its keys are
   *  encoded by. Absent is none — xterm's own bytes. */
  readonly attachedKeys?: number;
  /** The decoder's own name for this key, where it had one. Only the passthrough reads it, and only because an
   *  F-key and a shifted arrow have no character left to send. */
  readonly named?: string;
  /** The floor is up (M17 17.3): 140 columns and a worker selected. `↑↓` walk the rail, `a` takes the keys, Esc
   *  is the room. */
  /** The adapters whose workers run on a real terminal: the only ones `a` has keys for. */
  readonly terminals: readonly string[];
  /** How many cards wait: Tab on the floor's chip walks them when there is more than one. */
  readonly cards: number;
  /** The columns the frame plans in: what the floor's widths are clamped to before a nudge. */
  readonly columns: number;
  /** The columns the frame lays a dialog out to (`cockpit-dialog.ts dialogCols`): the chat's beside an open side pane.
   *  What a press on a dialog's row and a form's field are read at. Absent: `columns`. */
  readonly dialogCols?: number; /** The columns a card's own row wraps its words to (`card-answers.ts fieldCols`). */ readonly wordCols?: number;
  /** The terminal's own row count. `rows` above is the task rows and was named first; the cockpit's chords need
   *  the *screen*, because `h j k l` are answered against the rectangle the panes were actually laid into. */
  readonly screenRows: number;
  /** What the settings dialog's rows read (`settings-model.ts`): the daemon's answer and what this client holds.
   *  Absent where nobody built one — an eval's context — and then a settings key does nothing it cannot read. */
  readonly settings?: SettingsInput;
  /** How many rows the dock has taken off the work area (P6), from the frame's own reading of it: `h j k l`,
   *  the page keys and `^A r` are all answered against the rectangle the panes were actually laid into. */
  readonly dock: number;
  /** What each region on screen holds and how much of it is shown (§8). The page keys and copy mode write a
   *  pane's `back`, and a write that is not clamped is notches of key that move nothing — but only the frame
   *  knows the rectangles, so it hands them here rather than the keymap guessing at them. */
  readonly panes: PaneRoom;
  /** Every worker's timeline (T18 row 6): what the timeline overlay walks and forks from. */
  readonly watched: Watched;
  /** The latest reply's chips (T19 row 2): a letter on an empty composer runs the line its chip stands for. */
  readonly chips: readonly Chip[];
  /** The guess at your next line, where the composer draws one (task row 96, `offer.ts guessOf`): Tab takes it into the line. */
  readonly guess?: string | null;
  /** The board's rows beside the Briefy tab, as the frame draws them (2026-09-24): what its keys walk and act on.
   *  Absent where a caller has no board to hand — a key context built for a test, a screen with no cockpit. */
  readonly board?: readonly BoardKey[];
  /** Batch marks can remain outside the current filter. */
  readonly boardAll?: readonly BoardKey[] | undefined;
  readonly boardPane?: import('./screens/board-model.js').Board;
};


const GLOBAL_CTRL: Readonly<Record<string, (c: KeyContext) => Command[]>> = {
  // `^A` is the one prefix and it always arms — never one thing here and another there. `^A ^A` is the cockpit,
  // `^A a` gives the editor its start-of-line back, and every other suffix is herdr's. The composer yields it
  // because this table is read before `inputKey` in `routed()`.
  a: () => [patch({ prefix: true })],
  l: redraw,
  // `^T`, `^B` and `^O` were the floor's — the tasks screen, the board, the transcript, each a full screen over
  // the room. **The cockpit is the only screen** (§3), so they are gone rather than left half-working: a chord
  // that opens a surface the design no longer has is a chord that loses the one you were on. `/board` still
  // prints the board, and every worker is a row in the sidebar and a tab on the strip. An unbound chord is not
  // swallowed — `routed()` says "not bound", which is the whole reason removing them is safe (§4.7).
  // ^Q is the toggle between Briefy and the CLI you drive (task row 64, `leave-toggle.ts`, read first in `ctrlKey`).
  // Where that has nowhere to go it gives back what you addressed — the keys, or a worker your lines were going to.
  q: (c) => (c.focus === 'pty' ? [...detach(c.ui.attached)] : c.ui.attached === null ? [nowhere()] : [patch({ attached: null })]),
  // ^O opens every fold, in the chat and on the worker panes — a card's folded facts, runs of looking, cut output — and shuts them again:
  // the reference CLIs' one detail switch (the design, 2026-10-22). It is `/details`, on a key; a terminal you hold
  // keeps its own ^O, which never reaches this table (`keymap-stack.ts heldKeys`).
  o: (c) => [patch({ details: !c.ui.details })],
  // ^R searches the history backwards — where there is a composer to put the line into.
  r: (c) => (c.ui.search !== null ? [patch({ search: { ...c.ui.search, index: c.ui.search.index + 1 } })] : c.focus === 'input' || c.focus === 'card' || c.focus === 'pty' ? [patch({ search: { query: '', index: 0 } })] : []),
  c: (c) => ctrlC(c),
  // ^G means two things, and the precedence table says which: a selected row is a review of that row, and with
  // nothing selected it is the plan waiting for you (ui/keymap-config.ts).
  // A selected task is reviewed; with nothing selected it is the plan waiting for you (ui/keymap-config.ts).
  // It used to ask for `focus === 'agents'` as well — the tasks screen, which the cockpit does not have (§3) —
  // so `^G` could never reach a review at all and quietly opened the plan every time.
  g: (c) => c.focus === 'review' ? reviewKeys({ ...c, input: 'j' }) : c.ui.selected === null ? [{ type: 'edit-plan' }] : [{ type: 'review', taskId: c.ui.selected }],
  z: () => [call('undo')],
  // ^Space is NUL on the wire, and a terminal reports NUL as `@` or a backtick depending on how it decodes the
  // control range. All three are the same key, and binding only the space left the Deck unreachable (R27).
  ' ': (c) => deckKey(c), '`': (c) => deckKey(c), '@': (c) => deckKey(c),
  // The screens spec makes `^K` the Deck's primary binding, precisely because a terminal may swallow ^Space —
  // and readline makes it kill-to-end-of-line. Both are true: with text in the draft it kills, and on an empty
  // line, where there is nothing to kill, it opens the Deck.
  k: (c) => (c.editor.text === '' ? deckKey(c) : killToEnd(c)),
  // The terminal's own selection and a mouse-reporting client cannot both have the pointer: this is the switch,
  // so copying a line out never means restarting without the mouse (§12 phase 0).
  f: (c) => [patch({ mouse: !c.ui.mouse }), { type: 'say', text: c.ui.mouse ? 'mouse off — your terminal selects text again (^F)' : 'mouse on — rows and the board answer a click (^F)' }],
};

/** A ctrl chord: `ctrl+q`'s toggle where it has somewhere to go (`leave-toggle.ts`), else the table's. Outside a
 *  terminal you hold it is `ctrl+q` itself: a leave chord `keys.json` moved — for a CLI that needs its ^Q — is the way
 *  out of the terminal only (`keymap-stack.ts heldKeys`), and keeps its own meaning everywhere else (the review). */
const ctrlKey = (c: KeyContext): Command[] | null => {
  const toggled = c.input === LEAVE ? leaveToggle(c) : null;
  return toggled === null ? (GLOBAL_CTRL[c.input]?.(c) ?? null) : [...toggled];
};

const deckKey = (c: KeyContext): Command[] => [patch({ deck: !c.ui.deck, menuIndex: 0, focus: 'input' })];

/** What `^K` still does when there is something to kill: readline's kill-to-end-of-line. */
const killToEnd = (c: KeyContext): Command[] => {
  const action = keyToAction('k', c.key);
  return action === null ? [] : [{ type: 'edit', action }];
};

/** PgUp, PgDn and `^End` in **the pane that has the keys** (§6: "Home, End, PageUp, PageDown work in every
 *  scrolling region"). */
const globalKey = (c: KeyContext): Command[] | null => {
  // The prefix is armed: this key is its suffix, whoever else wanted it.
  if (c.ui.prefix) return armed(c);
  if (KITTY_REPLY.test(c.input)) return [];
  if (focusReport(c.input, FOCUS_IN)) return [patch({ focused: true })];
  if (focusReport(c.input, FOCUS_OUT)) return [patch({ focused: false })];
  const ctrl = c.key.ctrl ? ctrlKey(c) : null;
  if (ctrl !== null) return ctrl;
  if (c.key.shift && c.key.tab) {
    // ⇧⇥ moves the dial — manual → accept edits → plan → auto — and the dial is drawn while it moves, so what the
    // other positions do is visible as you pass them; Esc or Enter closes it (§4a P4, the Screens page's own
    // chord table: "⇧⇥ manual → accept edits → plan → auto"). The first press moved nothing (e31, R20 review).
    const profile = nextProfile(c.ui.dialPick ?? c.ui.profile);
    return [patch({ dial: true, dialPick: profile })];
  }
  return scrollKey(c);
};

const ctrlD = (c: KeyContext): Command[] => {
  if (c.editor.text !== '') return [{ type: 'edit', action: { type: 'delete' } }];
  if (quitArmed(c, c.ui.lastCtrlD)) return [{ type: 'quit' }];
  return [patch({ lastCtrlD: c.now }), quitAsked(c, '^D')];
};



/** Enter: a newline with ⇧ or ⌥ where the terminal reports them (`\↵` and ^J always are); otherwise it sends — and
 *  with nothing typed, what the empty composer offers (`emptyEnter`). An open dial never reaches this — `routed()`
 *  gives it to `dialKey` first. */
const enterKey = (c: KeyContext): Command[] => (c.key.shift || c.key.meta ? [{ type: 'edit', action: { type: 'newline' } }] : (deckTaken(c) ?? emptyEnter(c) ?? [{ type: 'submit' }]));

/** `^E` opens the draft in your editor (T19 row 3) — readline's end-of-line is `End` and `⌥→` here, the way
 *  `^A` is the prefix and its start-of-line is `^A ^A`. Whether the terminal sent the letter with its flag or
 *  the raw control byte, it is the same key. */
const RAW_CTRL_E = '\u0005';
const editorKey = (c: KeyContext): boolean => (c.key.ctrl && c.input === 'e') || c.input === RAW_CTRL_E;

const inputKey = (c: KeyContext): Command[] => {
  if (c.ui.search !== null) return searchKey(c, c.ui.search);
  if (c.key.return) return enterKey(c);
  if (editorKey(c)) return [{ type: 'edit-draft' }];
  if (c.key.ctrl && c.input === 'v') return [{ type: 'paste-picture' }];
  const meta = metaLetterOf(c);
  if (meta !== null) return [...metaKey(c, meta), patch({ lastEsc: 0, menuIndex: 0 })];
  if (c.key.ctrl && c.input === 'd') return ctrlD(c);
  return inputRest(c);
};

/** The composer's keys once the chords are out of the way: the popup, the queue, the help, the line itself. */
const inputRest = (c: KeyContext): Command[] => {
  const inPopup = popupKey(c);
  if (inPopup) return inPopup;
  // Tab with nothing to complete moves the keys to the next region on screen (§6) — or, on a line that will be kept
  // as a rule, where that rule holds (task row 93, `keymap-cockpit.ts tabKey`).
  if (c.key.tab && !c.key.shift) return tabKey(c);
  if (c.key.upArrow && c.editor.text === '' && c.queued > 0) return [{ type: 'unqueue' }];
  const bare = emptyDraftKey(c);
  if (bare !== null) return bare;
  const action = homeEndAction(c) ?? keyToAction(c.input, c.key);
  return action ? [{ type: 'edit', action }, patch({ menuIndex: 0 })] : [];
};

/** `Home` and `End` are the line's two ends in the composer (T19 row 3): `^E` went to your editor, and the
 *  key every keyboard has for the end of a line is the one that reads it. `^End` stays the pane's. */
const homeEndAction = (c: KeyContext): EditorAction | null => (c.key.home ? (c.key.shift ? { type: 'extend', move: 'home' } : { type: 'home' }) : c.key.end && !c.key.ctrl ? (c.key.shift ? { type: 'extend', move: 'end' } : { type: 'end' }) : null);

const transcriptKeys = (c: KeyContext): Command[] => {
  // A chord is not the letter it carries: ^Q must not leave the transcript because `q` does (E31).
  if (c.input === 'q' && !c.searching && !c.key.ctrl && !c.key.meta) return [patch({ focus: 'input' })];
  const k = transcriptKey(c.input, c.key, { searching: c.searching });
  return k ? [{ type: 'transcript', key: k }] : [];
};

const reviewKeys = (c: KeyContext): Command[] => [{ type: 'review-key', input: c.input, key: c.key }];

/** Attached (S8) to a worker with no terminal, every key is the composer's: what you type goes to it on Enter. */
const PANES: Readonly<Partial<Record<Focus, (c: KeyContext) => Command[]>>> = { transcript: transcriptKeys, help: keysSheetKey, agents: (c) => siblingKey(c) ?? agentsKey(c), worker: workerKey, pty: inputKey, review: reviewKeys, files: filesKey, graph: (c) => siblingKey(c) ?? [], repos: reposKey };

/** Which arrow a key is, for the prefix's own resize chords (T20); null for any other key. */
const arrowOf = (k: KeyFlags): Arrow | null => (k.leftArrow ? 'left' : k.rightArrow ? 'right' : k.upArrow ? 'up' : k.downArrow ? 'down' : null);

/** The prefix is armed: the next key is a suffix, whatever it is, and the composer never sees it. `a` is the
 *  one suffix that needs the whole context — which worker is selected, and whether it has a terminal — so it is
 *  answered here rather than in the table. */
const armed = (c: KeyContext): Command[] => {
  const attach = attachKey(c);
  if (attach !== null) return [patch({ prefix: false }), ...attach];
  return [...prefixCommands({ input: c.input, ctrl: c.key.ctrl, shift: c.key.shift, arrow: arrowOf(c.key) }, { ui: c.ui, columns: c.columns, screenRows: c.screenRows, dock: c.dock, watched: c.watched, rows: c.rows, terminals: c.terminals })];
};

/** A hidden card keeps chat's reopening keys, but gives the focused Board its displayed actions. */
const cardHasKeys = (c: KeyContext): boolean => c.focus === 'card' && (!c.ui.cockpit.front || !boardHasKeys(c) || c.ui.cardHidden !== c.question?.questionId || c.login !== null);

const routed = (c: KeyContext): Command[] => {
  // A terminal whose keys you hold — or the dialog you opened over it — and the `+` box, before anything else
  // (`keymap-stack.ts firstKeys`).
  const first = firstKeys(c);
  if (first !== null) return [...first];
  // The strip's chords come before the global ones, and only on an empty floor composer: with text typed they
  // fall through to the editor, so `^W` still kills a word and `^N` still steps the history (31.4, E61).
  const global = globalKey(c);
  if (global) return global;
  if (c.key.escape) return escapeKey(c);
  const mode = modeKey(c);
  if (mode) return mode;
  // The dialog **on top** — the one drawn — and no other (`keymap-stack.ts`): what it declines is the composer's.
  const opened = dialogKey(c);
  if (opened) return opened;
  const pane = PANES[c.focus];
  if (pane) return pane(c);
  // A card holds the keys while the draft is empty (`focusOf`): the one drawn on top, a plan card under its own
  // dialog, a hidden one waiting to be brought back, the login card. A hidden card yields to the focused Board.
  if (cardHasKeys(c)) return cardFocusKey(c) ?? inputKey(c);
  return ownRowKey(c) ?? boardOrInput(c);
};

/** The board's keys, when it has them; a letter it has no use for goes back to the composer and is typed there;
 *  the diff's ← → while a line in it is cut (`keymap-diff.ts`) — the two never stand together; and the
 *  composer's keys whenever neither has them. */
const boardOrInput = (c: KeyContext): Command[] => {
  const board = boardKey(c);
  if (board === null) return diffKey(c) ?? inputKey(c);
  return board === TYPED ? [toChat(c), ...inputKey(c)] : board;
};

/** The commands for one keypress — and, when a chord reaches nothing anywhere, one line saying so. A key that
 *  silently does nothing is indistinguishable from a key that is broken, which is what "none of the keyboard
 *  controls are working" felt like from the outside (R27 session). */
export const routeKey = (c: KeyContext): Command[] => {
  const commands = onCard(c, routed(c));
  if (commands.length > 0) return commands;
  const chord = chordName(c);
  return chord === null ? [] : [{ type: 'say', text: `${chord} is not bound — press ? for every key` }];
};
