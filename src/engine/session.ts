// The client's state, without a framework (UITodo WP-B5): everything the old component held in hooks, as one
// object with reducers over it and one derived frame. Nothing here draws or reads a socket — the loop does —
// and nothing here decides what a key means: the keymap and the planner are the same pure functions as before.
//
// One frame is planned per change, whole. The old client planned the body and the composer separately because
// a React reconcile of the whole tree was the expensive part; the planner alone is cheap, and the grid differ
// writes only the cells that moved, so a keystroke costs a plan and a one-row write.
import type { ReloadHooks } from './reload.js'; import type { Wake } from '../revive.js';
import { basename } from 'node:path';
import { asksOf, checkoutNews, completeOf, estimateOf, keptDeckRows, keptRows, liveInputOf, questionOf, statusLineOf } from './readings.js';
import { asProfile } from '../harness/modes.js';
import { daySaid, type Attachment, type Place } from './attach.js';
import { movesOf } from './move.js';
import { besideLine, lineApart, rowOf, type Aside } from './card-line.js';
import type { Stamped } from '../core/events.js';
import type { Caps, Look } from '../ui/caps.js';
import type { Client, connect, There, ReadClipboard } from '../ui/client.js';
import { elsewhereOf, isYouLine, liveKeyOf, liveRowsOf, reviewingOf, transcriptLines, transcriptRows } from '../ui/conversation.js';
import { welcomeOver, welcomeShown } from '../ui/screens/welcome.js';
import { outKeyOf } from '../ui/screens/call-rows.js';
import { uiMoved, focusOf, idleOf, initialUi, knownIn, placeholderOf, popupOf, waitingTasks } from '../ui/derive.js';
import { usageSwitchAllowed } from '../ui/screens/usage-card.js';
import type { StatusLine } from '../ui/status.js';
import { emptyEditor, type Editor } from '../ui/editor.js';
import { guessOf, latestOffer, type Chip } from '../ui/offer.js';
import { offerShown } from '../ui/keymap-offer.js';
import { boardOf, litRow } from '../ui/screens/board-model.js';
import { boardSetter } from './board-state.js';
import type { Focus, KeyContext, Ui } from '../ui/keymap.js';
import { emptyExtra, hereRepo, type Extra } from '../ui/live.js';
import type { PaneRoom } from '../ui/cockpit-tree.js';
import { patchedLit } from './scroll-light.js';
import type { Line } from '../ui/markdown.js';
import type { Popup } from '../ui/menu.js';
import { mouseEnabled } from '../ui/mouse.js';
import { askingWhy, type Review } from '../ui/review.js';
import { planFrame, type FrameInput, type Painted } from '../ui/screens/frame.js';
import { boardRegionOf, composerField, wordField, dialogColsAt, dockFieldOf, dockRowsIn, dockRowsOf, paneRoomsOf } from '../ui/screens/cockpit-live.js';
import { talkCols, talkRowsAt } from '../ui/screens/cockpit-dock.js';
import { rewrapped, type Talk } from '../ui/screens/cockpit-talk.js';
import { titleOf } from '../ui/work-title.js';
import { filesView } from '../ui/screens/live-extra.js';
import { openedWatched, reduceWatched, type Watched } from '../ui/screens/live-worker.js';
import type { Row } from '../ui/paint/model.js';
import type { LiveInput } from '../ui/screens/live.js';
import { initial, reduceClient, type ClientAction, type Question, type Screen } from '../ui/state.js'; import { heldWork } from '../ui/cli-work.js';
import { unfolding } from './unfold.js';
import { emptyTranscript, type TranscriptState } from '../ui/transcript.js';
import { lastWorkerOf, reduceTree, restoreTree, type Tree, openRoom } from '../ui/tree.js';
import { GUTTERS, type Size } from './grid.js';
import { drawnMotion, drawsAlike, motionAllowed, panelOf, SETTLED, targetsOf, trayUp, type Motion, type Targets } from './motion.js';
import { sameFields } from '../core/json.js';
import { clockDue, clockKeyed, steady, withDue } from '../ui/paint/living.js';
import type { ImageProtocol } from '../ui/paint/image.js';
import { themeOf, type Theme } from '../core/theme.js';

/** What the client boots with: the repo it attached to (an `Attachment`, the same shape a switch rebuilds from) and
 *  what never changes for the process — the socket, the terminal's caps, the launcher's hooks, the leave key. */
export type ClientProps = Attachment & Pick<Ui, 'leave'> & ReloadHooks & {
  readonly client: Client; readonly rememberFrame?: true;
  /** The local launcher keeps pictures for its next open; embedded clients leave no disk cache. */
  /** What this terminal can show, read once before the first frame (§12). */
  readonly caps: Caps;
  /** Called on the first frame: the launcher's watchdog uses it to tell a blank screen from a slow one. */
  readonly onReady?: () => void;
  /** One line the launcher wants said in the conversation before anything else (R27). */
  readonly notice?: string;
  /** The first run's welcome card, as the launcher fetched it (task row 54); absent or null past a first run. */
  readonly welcome?: Ui['welcome'];
  /** How to open the daemon's socket again once it is gone (T36): the launcher's own `connect`; absent on a stand.
   *  `there`: the daemon's machine where it is another (`briefy --host`) — a path the daemon names is a path there, so
   *  nothing on this machine is opened, linked or picked for it (`ui/handover.ts`). `clipboard`: the picture on this
   *  machine's clipboard, when `^V` asks; absent on a stand, so only a person's own client reads what they copied. */
  readonly again?: (o?: Wake) => ReturnType<typeof connect>; readonly there?: There; readonly clipboard?: ReadClipboard;
  /** The clock every `now` the frame reads comes from — a running call's clock, a task's span, a toast's age. The
   *  wall's by default; injected so a stand can plan the same frame on the same clock (E52 S8: a call stamped at 0
   *  ran `497807h57m` against `Date.now()` where the plan, at 0, said `0s`). */
  readonly now?: () => number;
};

/** What time it is for this client: its injected clock, or the wall's. */
export const nowOf = (props: Pick<ClientProps, 'now'>): number => (props.now === undefined ? Date.now() : props.now());

/** The repo this session is attached to right now (17.1): what the frame names, what every call is about. */
type Attached = { readonly repo: string; /** The folder this session is standing in — the repo where there is one (§4b). `repo === ''` means tasks are off; the folder is still where you are. */ readonly folder: string; readonly candidate: string; readonly adapters: readonly string[]; /** The adapters whose workers run on a real terminal (M17 17.2). */ readonly terminals: readonly string[] };



// …and **after** it has answered, the daemon's list is the whole truth. Every attached folder is a row in the daemon's
// answer (`repo-rows.ts`), and the one folder the daemon leaves out on purpose is a repo you removed: putting it back
// would keep a removed row on screen for as long as a pane stands in it.

export type State = {
  readonly attached: Attached;
  /** Every repo this session left, as it was left (17.1; 2026-10-01): the draft, the tabs, what was selected. */
  readonly places: Readonly<Record<string, Place>>;
  readonly screen: Screen;
  readonly tree: Tree;
  readonly watched: Watched;
  readonly editor: Editor; readonly aside: Aside | null; /** What you left typed in the rows of the cards still up (`card-line.ts`). */ readonly cardWords?: Readonly<Record<string, Editor>>;
  readonly transcript: TranscriptState;
  readonly ui: Ui;
  readonly extra: Extra;
  readonly review: Review | null;
  /** Your own checkout, as `repo.state` last described it. */
  readonly repo: readonly string[];
  /** Live turns and merges that may have changed this checkout; display-only conversation never advances it. */
  readonly checkoutNews: number;
  /** The whole conversation from the store, wrapped, while `^O` is open. */
  readonly paged: readonly Line[] | null;
  /** Transcript focus transitions, recorded before the next effects pass. */
  readonly transcript_seq: number;
  readonly now: number;
  readonly size: Size;
  /** Where every moving thing is (UITodo WP-C); settled unless motion is on and something is mid-flight. */
  readonly motion: Motion;
  /** The theme the daemon last said (M17 17.0): `theme.changed` moves it, every frame paints through it. */
  readonly theme: Theme;
  /** How this terminal draws a picture (T18 row 9): the environment's guess at start, and what the terminal's
   *  own reply to the probe said once it answered (`ui/images.ts`). The pane's rows are laid out to it. */
  readonly images: ImageProtocol;
  /** How many times this session has attached (17.1): every attach empties what was fetched, so every fetch is
   *  keyed on this — a switch back to the same repo clears the state too, and left the rail empty (17.3). */
  readonly attached_seq: number;
};

/** What the frame and the keymap read off the state, derived once per change. */
type Derived = {
  readonly question: Question | null;
  readonly waiting: ReadonlySet<string>;
  readonly focus: Focus;
  readonly popup: Popup;
  readonly rows: readonly { readonly taskId: string; readonly adapter: string; readonly state: string; readonly room?: boolean }[];
  readonly files: readonly string[];
  readonly under: string | null;
  readonly replaying: string | null;
  readonly wrapped: readonly Line[];
  readonly prompts: readonly number[];
  readonly idle: boolean;
};

/** The gutter the screens keep on both sides of the terminal, so a surface never touches the edge. */
const MARGIN = 2;
const MS_PER_SECOND = 1000;

export type Session = {
  readonly props: ClientProps;
  /** Motion is allowed here: not reduced, not a screen reader, not an ASCII locale. */
  readonly alive: boolean;
  readonly state: () => State;
  readonly derived: () => Derived;
  readonly targets: () => Targets;
  /** Something is on screen that moves by itself: the front working, a worker turning, a row breathing. `wakeAt`: when a client whose clock has stopped must draw again, for the next words a clock on screen reads (`living.ts clockKeyed next`). */
  readonly living: () => boolean; readonly wakeAt: () => number;
  readonly frame: () => FrameInput;
  /** What each region holds and how much of it is shown (§8): what every write to a pane's `back` is clamped
   *  against. Built once per state, because the wheel and the anchor ask for it as often as the keymap does. */
  readonly rooms: () => PaneRoom;
  readonly plan: () => readonly Painted[];
  /** The repos the frame draws, in the frame's own order: what a hit's index means. */
  readonly repos: () => Extra['repos'];
  readonly keyContext: (input: string, key: KeyContext['key'], named?: string) => KeyContext;
  /** One daemon event through every reducer that reads it. `replayed`: the transcript's tail read back on
   *  connect — history, which never opens a folded chat (`unfold.ts`). */
  readonly event: (e: Stamped, o?: { readonly replayed?: boolean }) => void;
  readonly dispatch: (a: ClientAction) => void;
  readonly patch: (p: Partial<Ui>) => void;
  readonly set: (p: Partial<State>) => void;
  /** Move this session to another repo (17.1): the room, the tree, the cards and the dial are that repo's; the
   *  composer's draft is kept per repo; nothing else about the process changes. The caller replays the tail.
   *  `asked`: the answer to a move `restore` already drew (`move.ts`). */
  readonly reattach: (a: Attachment, o?: { readonly asked?: boolean }) => void;
  /** Move this session back to a folder it left (S17): its room as it was left, drawn at once, with the cards other
   *  repos still have open. False, and nothing moved, where this session never stood there. */
  readonly restore: (folder: string) => boolean;
  readonly updateEditor: (f: (e: Editor) => Editor) => void;
  /** The cells **one row of the draft** is drawn in, from the one reading that decides it (R7): what `↑` and `↓`
   *  walk now that the draft soft-wraps (1.37). Asked per key rather than held, because a terminal can be
   *  resized between two of them. */
  readonly draftCols: () => number;
  readonly setExtra: (f: (x: Extra) => Extra) => void;
};

export const createSession = (props: ClientProps, size: Size): Session => {
  const folder = props.folder ?? props.repo;
  let st: State = {
    attached: { repo: props.repo, folder, candidate: props.candidate, adapters: props.adapters, terminals: props.terminals ?? [] },
    places: {},
    screen: { ...initial(props.candidate, props.asks), folder, relay: props.relay ?? false, phone: props.phone ?? false, work: heldWork(props.work), browser: props.browser ?? null },
    tree: restoreTree(props.board),
    watched: openedWatched(props.ready),
    editor: emptyEditor(), aside: null,
    transcript: emptyTranscript(),
    ui: { ...initialUi({ profile: props.profile, fronts: props.fronts, mouse: props.caps.mouse && mouseEnabled(process.env), shadow: props.shadow, leave: props.leave }), welcome: props.welcome ?? null },
    extra: { ...emptyExtra, fronts: props.fronts, repos: hereRepo(folder), waiting: props.waiting ?? [], ...daySaid(props), ...(props.update === undefined ? {} : { update: props.update }) },
    review: null, repo: [], checkoutNews: 0, paged: null, transcript_seq: 0, attached_seq: 0,
    now: nowOf(props), size, motion: SETTLED, theme: props.caps.theme, images: props.caps.images,
  };
  /** What the frame paints through: the terminal's depth, the developer's theme. */
  const look = (): Look => ({ depth: props.caps.depth, theme: st.theme });
  const allowed = motionAllowed(process.env, { reader: props.caps.reader, ascii: props.caps.ascii });
  /** Whether anything moves: the environment's word once, and `/motion`'s live (T18 row 1). */
  const alive = (): boolean => allowed && st.ui.motion;
  /** The streaming reply's flow where motion is on; off, every reply is drawn whole the moment it lands (task row 81). */
  const flowOf = (): Motion['flow'] | null => (alive() ? st.motion.flow : null);
  // Wrapped once per transcript and width — never because a clock ticked (§13, complaint 1). The reveal (C1)
  // re-wraps for three frames after a delta, which is when the transcript is changing anyway.
  let wrappedFor: { readonly screen: Screen; readonly width: number; readonly reveal: number; readonly flow: Motion['flow'] | null; readonly theme: Theme; readonly welcome: string } | null = null;
  let wrapped: readonly Line[] = [];
  let prompts: readonly number[] = [];

  /** The columns the planner draws in: the terminal's, less the gutter the grid keeps on each side. */
  const planCols = (): number => Math.max(1, st.size.cols - GUTTERS);
  /** The floor's: the terminal's own, whole. Its rows are `bleed` — they start at column 0 and the floor spends
   *  every column to the right edge (2026-09-06) — so measuring it by the room's gutters left the pane's right
   *  rule two columns off the glass with nothing drawn past it. The room keeps its gutters, which is what holds
   *  prose off the edge. */
  // The cockpit bleeds to both edges, so the rows it plans are the terminal's own columns.
  const drawCols = (): number => st.size.cols;
  /** The rows of conversation the dock has: what a statement at its end fits itself to (`statement-fit.ts`). */
  const talkRoom = (): number => talkRowsAt(dockRowsOf({ columns: drawCols(), rows: st.size.rows, ui: st.ui }));
  const width = (): number => Math.max(1, planCols() - MARGIN);
  const dockRows = (): number => dockRowsIn(frame());

  /** The conversation wrapped to the floor's live pane, memoised the same way the room's rows are: it is the
   *  same four hundred lines, and re-wrapping them inside every frame is what E36 measures. */
  let paneFor: { readonly screen: Screen; readonly width: number; readonly reveal: number; readonly flow: Motion['flow'] | null; readonly theme: Theme; readonly alive: boolean; readonly room: number; readonly live: string; readonly folds: Ui['callFolds']; readonly peeks: Extra['peeks']; readonly images: State['images'] } | null = null;
  let paneTalk: Talk & { readonly asked: number } = { value: [], retired: 0, asked: Infinity };
  /** The dock's own field less the scrollbar's column (`talkCols`, task row 62): what the conversation is wrapped
   *  to (P6). It was the worker pane's width while the supervisor was a leaf of the tree, and that is a different
   *  rectangle. A row that ticks (C4) re-wraps it on the second its clock moves (`liveKeyOf`); nothing else does
   *  while nothing arrives. Handed back, it asks again for the time its clocks asked for (`living.ts withDue`). */
  /** The welcome as drawn now: its keys held while the first-run picker or a card above it takes them (`welcome.ts`). */
  const welcomeNow = (d: Pick<Derived, 'question' | 'popup'>): ReturnType<typeof welcomeShown> => welcomeShown(st.ui.welcome, { question: d.question, popup: d.popup, ui: st.ui, fronts: st.extra.fronts });
  const paneLines = (welcome: ReturnType<typeof welcomeShown>, d: Pick<Derived, 'focus' | 'popup'>): readonly Row[] => {
    // **One question on screen** (walk 7, 2026-11-29: the mode dial stood over the chat with "Resume #10?" still drawn under
    // it): while the dial or the picker is up, the reply's offer waits under it unseen, and comes back as it closes.
    const offer = st.ui.dial || (st.ui.picking && st.extra.fronts !== null) ? [] : offers();
    const shown = offerShown({ ui: st.ui, focus: d.focus, busy: st.screen.busy, popup: d.popup, chips: offer, editor: st.editor });
    // The chips are part of the key (T19 row 2): a task landing changes what the latest reply offers.
    const next = { screen: st.screen, width: talkCols(dockFieldOf({ columns: drawCols(), rows: st.size.rows, ui: st.ui })), reveal: st.motion.reveal, flow: flowOf(), theme: st.theme, alive: alive(), room: talkRoom(), open: st.ui.details, live: `${liveKeyOf({ lines: st.screen.lines, now: st.now, watched: st.watched, tree: st.tree })}|${outKeyOf(st.screen, st.now)}|${offer.map((chip) => chip.key + chip.line).join('|')}|${String(shown.on)}|${String(shown.letters)}|${String(shown.numbers)}|${welcome.key}`, folds: st.ui.callFolds, peeks: st.extra.peeks, images: st.images };
    if (!sameFields(paneFor, next)) {
      // A room just moved to has no wrap of its own to compare with.
      // A `path:line` links to the file only where the file is on this machine (`briefy --host`: it is not).
      paneTalk = rewrapped(paneFor === null ? { ...paneTalk, value: [] } : paneTalk, withDue(() => transcriptRows(st.screen, Math.max(1, next.width), welcome.lines, { look: look(), images: next.images, titled: (id) => titleOf(id, { tasks: st.tree.tasks, goals: st.screen.names }), reveal: st.motion.reveal, flow: next.flow, live: liveRowsOf({ ...st, questions: st.screen.questions }), ...(props.there === undefined ? { repoPath: st.attached.folder } : {}), offer, offerOn: shown.on, offerLetters: shown.letters, offerNumbers: shown.numbers, folds: st.ui.callFolds, peeks: st.extra.peeks, now: st.now, alive: next.alive, elsewhere: elsewhereOf(st.tree), reviewing: reviewingOf(st.tree), room: next.room, details: next.open })));
      paneFor = next;
    } else clockDue(paneTalk.asked);
    return paneTalk.value;
  };


  const wrappedLines = (welcome: ReturnType<typeof welcomeShown>): readonly Line[] => {
    // Wrapped lines are painted lines, so the theme is part of the key: a `/theme` re-wraps or the old palette stays.
    const next = { screen: st.screen, width: width(), reveal: st.motion.reveal, flow: flowOf(), theme: st.theme, welcome: welcome.key };
    if (!sameFields(wrappedFor, next)) {
      wrapped = transcriptLines(st.screen, next.width, welcome.lines, { look: look(), open: true, reveal: next.reveal, flow: next.flow, live: liveRowsOf({ ...st, questions: st.screen.questions }) });
      prompts = wrapped.map((l, i) => (isYouLine(l) ? i : -1)).filter((i) => i >= 0);
      wrappedFor = next;
    }
    return wrapped;
  };

  /** The three readings of the state the frame is built from (`readings.ts`), on this state and this clock. */
  const liveInput = (tick: number): LiveInput => liveInputOf(st, { alive: alive() }, tick);
  const statusLine = (tick: number): StatusLine => statusLineOf(st, liveInput(tick));

  const overlayOpen = (d: Derived): boolean => d.question !== null || st.ui.dial || (st.ui.picking && st.extra.fronts !== null) || d.popup !== null;

  /** The state the memos are keyed on (S167, `living.ts clockKeyed`): a state whose clock alone moved keeps the last
   *  one's readings until the picture can have changed — a living glyph's step, a toast's end, a clock's next words. */
  // A wheel report only owes rows (`wheel.ts`): a burst of them reads one picture, not one each.
  const keyed = clockKeyed(() => st, (was, now, field) => field === 'motion' && drawsAlike(was.motion, now.motion));
  // The tasks' rows, the deck's and whether any works, walked when the tree's tasks move — not per state (E171).
  const taskRows = keptRows();
  const deckRows = keptDeckRows();

  const derivedOf = (): Derived => {
    const question = questionOf(st);
    const focus = focusOf(st.ui, { question, login: st.screen.login }, st.editor);
    const rows = taskRows(st.tree);
    // The deck's rows are built only while it is open: nothing else reads them.
    const popup = popupOf({ focus, editor: st.editor, menuIndex: st.ui.menuIndex, files: st.extra.files, commands: st.extra.commands, deck: { open: st.ui.deck, rows: st.ui.deck ? deckRows(st.tree, st.screen.questions, st.screen.names) : [], repos: st.extra.repos, fronts: st.extra.fronts }, folders: st.extra.folders, inCard: st.aside !== null, search: st.ui.search, complete: completeOf(st, rows) });
    const view = st.ui.files === null ? null : filesView({ repo: '', files: st.extra.files, state: st.ui.files, preview: null, failed: null, size: { rows: st.size.rows, columns: planCols() } });
    return {
      question,
      waiting: waitingTasks(st.screen.questions),
      focus,
      popup,
      rows,
      files: view?.matches ?? [],
      under: view === null ? null : (view.matches[view.index] ?? null),
      replaying: st.ui.replay?.taskId ?? null,
      wrapped: wrappedLines(welcomeNow({ question, popup })),
      prompts,
      idle: idleOf({ busy: st.screen.busy || st.extra.sent.length > 0, tree: st.tree, goals: st.watched.goals }),
    };
  };

  /** Attached to a worker that has a real terminal: the daemon has already answered the screen, the worker is a room
   *  (whose terminal exists before `task.room` answers), or its adapter's workers always have one — so the first keys
   *  after `a` are the worker's, not a composer's the held dock no longer draws (R20 review; 2026-10-01). */
  const attachedScreen = (): boolean => {
    if (st.ui.focus !== 'pty' || st.ui.attached === null) return false;
    return st.extra.screens[st.ui.attached] !== undefined || openRoom(st.tree.tasks[st.ui.attached]) || st.attached.terminals.includes(lastWorkerOf(st.tree, st.ui.attached)?.adapter ?? '');
  };

  /** A reading built **once per state**, and handed back until the state moves: the frame input, the rows to
   *  paint, and what every region holds. Every effect that read the frame used to build it again — on the floor
   *  that was the rail, the panes and the dock rebuilt inside the keystroke budget E36 gates — and the rooms walk
   *  the rectangles and render the diff to count its rows, which three callers ask for on every keystroke, wheel
   *  report and settle. The plan joined them with the drag handles (T20): every input schedules a paint, and with
   *  any-motion mouse reporting on an idle move is an input, so a plan rebuilt for the same state was a full
   *  render per mouse pixel for a picture that did not change. The painter reads the identity: the same plan
   *  twice is nothing to compose, diff or write. */
  const perState = <T>(build: () => T): (() => T) => {
    let kept: { readonly st: State; readonly value: T } | null = null;
    return () => {
      const at = keyed();
      if (kept?.st === at) return kept.value;
      kept = { st: at, value: build() };
      return kept.value;
    };
  };
  /** What the whole client reads off one state: built once per state, because every effect and the router ask
   *  for it in the same pass and it walks the board and the conversation to answer (E36). */
  const derived = perState((): Derived => derivedOf());
  /** What the latest reply offers (T19 row 2): its chips, off the reply, the line that asked and the board. */
  const offers = perState((): readonly Chip[] => latestOffer({ known: knownIn({ rows: Object.values(st.tree.tasks), fronts: st.extra.fronts }), lines: st.screen.lines, tree: st.tree, selected: st.ui.selected, ...(st.ui.offerShut === undefined ? {} : { shut: st.ui.offerShut }), ...(st.watched.made === undefined ? {} : { made: st.watched.made }), ...(st.screen.heardFrom === undefined ? {} : { heardFrom: st.screen.heardFrom }) }));
  /** The guess at your next line (task row 96): what the composer draws dim, and what Tab takes and Enter sends. */
  const guess = perState((): string | null => ((d) => guessOf({ lines: st.screen.lines, guess: st.screen.guess, open: { draft: st.editor.text, focus: d.focus, attached: st.ui.attached, busy: st.screen.busy || st.extra.gone, popup: d.popup !== null, card: d.question !== null } }))(derived()));
  const frame = perState(() => frameOf());
  const rooms = perState((): PaneRoom => paneRoomsOf(frame()));
  /** The board the keymap reads, off the same frame: built once per state, not on every key (E171). */
  const board = perState(() => boardOf(frame(), { focused: false }));
  const plan = perState(steady((): readonly Painted[] => planFrame(frame())));
  // A card in the tray (`modal-stack.ts trayUp`) is where its glass is heading on the motion clock. Asked by the
  // clock on every tick, so it is kept per state like the rest.
  const targets = perState((): Targets => targetsOf(st.tree, { overlay: overlayOpen(derived()), lines: st.screen.lines, panel: panelOf(st.ui), tray: trayUp({ ...derived(), ui: st.ui, fronts: st.extra.fronts }) }));

  const frameOf = (): FrameInput => {
    const d = derived();
    // A row's age changes once a second; the living glyphs (C5) read the clock itself.
    const tick = alive() ? st.now : Math.floor(st.now / MS_PER_SECOND) * MS_PER_SECOND;
    const replay = st.extra.replay !== null && st.extra.replay.taskId === d.replaying ? st.extra.replay.events : null;
    return {
      size: { rows: st.size.rows, columns: drawCols() },
      look: look(),
      repo: st.repo,
      cwd: basename(st.attached.folder),
      repoPath: st.attached.folder, ...(props.there === undefined ? {} : { elsewhere: true }),
      live: liveInput(tick),
      conversation: { screen: st.screen, loginPick: st.ui.loginPick, width: width(), now: st.now, turnStartedAt: st.extra.turnStartedAt, queue: st.extra.queue.map((q) => q.text), waiting: st.extra.waiting, sent: st.extra.sent, welcome: welcomeNow(d).lines, look: look(), alive: alive(), estimate: estimateOf(st), cardHidden: st.ui.cardHidden, room: talkRoom() },
      wrapped: d.wrapped,
      talk: paneLines(welcomeNow(d), d), talkRetired: paneTalk.retired,
      ui: st.ui,
      editor: st.editor, ...besideLine(st),
      placeholder: placeholderOf(st.ui, { busy: st.screen.busy || st.extra.gone, focus: d.focus, asking: askingWhy(st.review), card: d.question }),
      guess: guess(),
      status: statusLine(tick),
      popup: d.popup,
      question: d.question, cards: st.screen.questions.length,
      review: d.focus === 'review' ? st.review : null,
      watched: st.watched,
      transcript: d.focus === 'transcript' ? { state: st.transcript, lines: st.paged ?? d.wrapped } : null,
      fronts: st.extra.fronts,
      terminals: st.attached.terminals,
      glyphs: { ascii: props.caps.ascii, reader: props.caps.reader },
      images: st.images,
      extra: { files: st.extra.files, preview: st.extra.preview, previewFailed: st.extra.previewFailed, repos: st.extra.repos, prs: st.extra.prs, day: st.extra.day, chat: st.extra.chat, replay, screens: st.extra.screens, diff: st.extra.diff, outcomes: st.extra.outcomes, settings: st.extra.settings, ...(st.extra.boardReads === undefined ? {} : { boardReads: st.extra.boardReads }) },
      motion: drawnMotion(st.motion, { alive: alive(), panel: panelOf(st.ui), tray: trayUp({ ...d, ui: st.ui, fronts: st.extra.fronts }) }),
    };
  };

  const set = boardSetter({ state: () => st, write: (next) => { st = welcomeOver(lineApart(next)); }, frame, subject: () => { const row = litRow(board()); return row === undefined ? undefined : JSON.stringify([row.key, row.opens]); } });

  /** The dock unfolded, where this answers a line you typed and it was folded (`unfold.ts`). */
  const unfolded = unfolding(() => st);

  /** A move lands a room whole (`move.ts`), and both panes' wrapped conversation goes with the room it was. */
  const moved = (next: State): void => {
    st = welcomeOver(lineApart(next));
    wrappedFor = null;
    paneFor = null;
  };

  return {
    props,
    get alive(): boolean { return alive(); },
    state: () => st,
    /** **The repos as the frame draws them**, this connection's own folder included. Every hit answers by index
     *  into the list that was *drawn* (E35's own rule): reading `extra.repos` instead meant that on any machine
     *  where the start folder is not in the daemon's answer, a click on the first row moved the session to the
     *  second (found reviewing the change that added the row). One owner, three callers. */
    repos: () => st.extra.repos,
    derived,
    targets,
    // Anything in progress (`live-fact.ts activitiesOf`): the one list, so a phase nobody wired still keeps the clock.
    living: () => alive() && !derived().idle, wakeAt: () => { plan(); return keyed.next(); },
    frame,
    rooms,
    plan,
    // `panes` and `board` are **read when a key asks** (2026-10-23): every pane's room and the board's rows were laid out
    // for every key, a letter typed into the composer too — a third of a keystroke's cost on a 200-row board. The wheel,
    // the page keys and the board's own keys read them; a spread of the context reads them as it is made.
    // **A key's clock is the moment it was pressed**, never the last frame's (walk 5): the frame clock stands still on a
    // quiet screen, so two presses a second apart could read the same old time — or, with a tick between them, a gap a
    // whole idle spell long — and `^C ^C` asked again where it should quit. Every double and chord reads `now` from here.
    keyContext: (input, key, named) => {
      const d = derived();
      return { input, key, get usageSwitch() { return usageSwitchAllowed(frame()); }, named: named ?? '', ui: st.ui, focus: d.focus, editor: st.editor, popup: d.popup, question: d.question, questions: st.screen.questions, asks: asksOf(st), login: st.screen.login, busy: st.screen.busy, turn: st.screen.turn, rows: d.rows, adapters: st.attached.adapters, now: nowOf(props), searching: st.transcript.searching, queued: st.extra.queue.length, fronts: st.extra.fronts, files: d.files, attachedScreen: attachedScreen(), attachedKeys: st.ui.attached === null ? 0 : (st.extra.screens[st.ui.attached]?.keys.flags ?? 0), terminals: st.attached.terminals, cards: st.screen.questions.length, columns: drawCols(), get dialogCols() { return dialogColsAt(frame()); }, get wordCols() { return wordField(frame()); }, screenRows: st.size.rows, dock: dockRows(), get panes() { return rooms(); }, watched: st.watched, chips: offers(), guess: guess(), get board() { return board().rows; }, get boardAll() { return board().all; }, get boardPane() { return boardRegionOf(frame()); }, settings: { view: st.extra.settings, theme: st.theme, ui: st.ui, fronts: st.extra.fronts, browser: st.screen.browser, relay: st.screen.relay, phone: st.screen.phone, folder: st.attached.folder, now: st.now } };
    },
    event: (e, o = {}) => {
      // An event from another repo (17.1) reaches only what it is for: a card or a login to the room, the shared
      // WIP count to the tree — never a worker's row in this repo's tree (R20 review: a foreign permission put a
      // phantom worker in the tree and its decision flipped every waiting worker here).
      const foreign = e.repo !== undefined && e.repo !== st.attached.folder;
      const toTree = !foreign || e.type === 'wip.changed';
      const toRoom = !foreign || e.type !== 'wip.changed';
      // `/theme` repaints every client in the same commit as the write (R29): the theme is state here, not a prop.
      // The dial is the same shape (§4): it was fetched once at attach and never moved again, so the action bar
      // read a word the daemon had stopped meaning the moment any other client — or a plan card — turned it.
      const moved = uiMoved(e, asProfile);
      set({
        ...unfolded(e, { room: toRoom, replayed: o.replayed === true }),
        screen: toRoom ? reduceClient(st.screen, e) : st.screen,
        tree: toTree ? reduceTree(st.tree, e) : st.tree,
        checkoutNews: checkoutNews(st, e, { foreign, ...o }),
        watched: foreign ? st.watched : reduceWatched(st.watched, e),
        ...(e.type === 'theme.changed' ? { theme: themeOf(e.theme) } : {}),
        ...(moved === null ? {} : { ui: { ...st.ui, ...moved } }),
      });
    },
    dispatch: (a) => {
      set({ screen: reduceClient(st.screen, a), ...unfolded(a) });
    },
    // The selection moves its pane, and a tab brought to the front remembers the one before (`ui-patch.ts`).
    // …and a region it scrolled wears its mark lit for a moment (`scroll-light.ts`) — where anything may move at all.
    patch: (p) => {
      set(patchedLit(st, p, { alive: alive() }));
    },
    set,
    ...movesOf(props, () => st, moved, frame),
    updateEditor: (f) => {
      const was = st.editor.text;
      set({ editor: f(st.editor) });
      // A line begun in an empty composer — typed, pasted or put there by a menu (task row 128): the daemon warms an agent
      // for the task it may file; warming one already up does nothing there.
      if (st.aside === null && was.trim() === '' && st.editor.text.trim() !== '') void props.client.call('draft.begun');
    },
    draftCols: () => (rowOf(st.aside) !== null ? wordField(frame()) : composerField({ columns: drawCols(), rows: st.size.rows, ui: st.ui })),
    setExtra: (f) => { set({ extra: f(st.extra) }); },
  };
};
