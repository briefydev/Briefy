// The loop (UITodo WP-B5): bytes in from the terminal, frames out to it, and between them the same pure models
// the client always had — the decoder feeds the keymap, the keymap's commands are applied, the daemon's events
// reduce the state, the planner plans, the grid composes, the emitter writes what changed. No framework: a
// change marks the frame dirty, and the frame is painted at most once per FRAME_MS, immediately when idle.
import { reloadCall, restoreClient, takeUpdate, updateCard } from './reload.js';
import { showUpdate, updateSeen } from './update-shown.js';
import { secretTakes } from '../ui/card-model.js';
import { openRooms, partingLine } from '../ui/parting.js';
import { coalesce, FRAME_MS } from '../ui/coalesce.js';
import { answerCardIn, createSwitch, restored } from './switch.js';
import { burst } from '../ui/chords.js';
import { createApply, createSubmit } from '../ui/commands.js';
import { commandAction } from './command-flow.js';
import { closesCards, keepsRefusedCards, sendsHeldAnswers } from './card-close.js';
import { dropElsewhere, dropFrom, dropInserter, keepDropped, keepLarge } from '../ui/drop.js';
import { paths } from '../core/paths.js';
import { startsProject } from '../core/refuse-init.js';
import { createLive } from '../ui/live.js';
import { notify } from '../ui/notify.js';
import { NO_KEYS, routeKey } from '../ui/keymap.js';
import { KEY } from '../ui/keys.js';
import { attachKey, detach, prefixCommands } from '../ui/keymap-cockpit.js';
import { leaveToggle } from '../ui/leave-toggle.js';
import { LEAVE } from '../ui/keymap-config.js';
import { createMenus } from './menus.js';
import { litMenu } from './menu-open.js';
import { openLink, openPicture } from './open-in.js';
import { createPointing, crewOf, regionUnder } from './pointing.js';
import { boardRestInput } from './board-pointing.js';
import { copyText, sendCopy } from './select.js';
import { createPicks } from './picks.js';
import { backToTask, taskModelPicker } from '../ui/task-setup.js';
import { createReviewer } from '../ui/review-actions.js';
import { closesScreen, screenFromEvent } from '../ui/screens/from-events.js';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { repoEvents } from './repo-events.js';
import type { Stamped } from '../core/events.js';
import { createLines } from './lines.js';
import { createAddRepo } from './add-repo.js';
import { DOCK_PANE, focusPane, gotoTab } from '../ui/cockpit-tree.js';
import { createAnchor } from './anchor.js';
import { createFileTask, tellsSent, type FileTask } from './file-task.js';
import { landFronts, agentLeft, newTask } from './room-open.js';
import { createExit } from './exit.js';
import { createTour } from './tour.js';
import { cornerNamed, cornerSaid, createCall, createSay, type Say } from './say.js';
import { modalScroller } from './modal.js';
import { decodeStream } from './decode-stream.js'; import type { Input } from './input.js';
import { paste } from './pty-input.js';
import { createEffects } from './effects.js';
import { clientStallWatch, inputWord, LAG_SAMPLE_MS, timedClient } from './stalls.js';
import { alone, applied, survive } from './survive.js';
import { inputTrace } from './trace.js';
import { dialogPointer } from './dialog-pointer.js';

import { viewActions } from './views.js';
import { createPainter, type Painter } from './paint.js';
import { createSession, nowOf, type ClientProps, type Session } from './session.js';
import { createReconnect, holderOf } from './reconnect.js';
import { chatTail, cockpitKept, repos as listRepos, sizedAt } from './attach.js';
import type { Term } from './terminal.js';
import { createAway } from '../ui/away.js';
import { advance, inFlight, moved } from './motion.js';
import { turnsAt } from './motion-settle.js';
import { release } from './wheel.js';
import { takesKeys } from '../ui/breakpoint.js';
import type { Painted } from '../ui/screens/frame.js';
import { STEP_MS } from '../ui/paint/living.js';
import { createPace } from './clock-pace.js';

/** A lone escape is the Esc key once the terminal has had this long to finish a sequence. */
const ESCAPE_MS = 50;
/** How long a bracketed paste may stay open before it is read as ordinary keys instead. Long enough for a
 *  large paste to arrive in pieces, short enough that a client which has gone deaf comes back on its own. */
const PASTE_MS = 2000;
/** Four ticks a second for the ages while work runs and nothing animates; ten while anything is in progress (C5,
 *  `living.ts STEP_MS`), its moving cells drawn alone; thirty while a value is mid-flight (C0); none while nothing moves. */
const CLOCK_MS = 250;
/** More frames than any tween needs to arrive: a flush never spins. */
const SETTLE_FRAMES = 120;
const READER_ON = 'screen reader mode on: linear text, no meters, the bell when something needs you. ? lists every key.';

export type Client = {
  /** The last frame, one string per row: what a test reads instead of parsing bytes. */
  readonly frame: () => readonly string[];
  /** The last frame's plan, every cell with its ink: what a test reads where the text alone cannot tell a
   *  flash from rest (UITodo C3). */
  readonly plan: () => readonly Painted[];
  /** The scrolling region under a cell, as the wheel would read it (T21's replay): its rectangle and how far
   *  back it stands, or null where the wheel has nothing to move. */
  readonly regionAt: (col: number, row: number) => ReturnType<typeof regionUnder>;
  /** Apply everything queued (events, keys) and paint now: a test's clock. */
  readonly flush: () => void;
  readonly quit: () => void;
  /** Resolves when the client has quit. */
  readonly done: Promise<void>;
  /** What Briefy leaves on your terminal as it quits: the rooms that run on (`parting.ts`), or empty. */
  readonly parting: () => string;
};

/** The client's verbs — what a key or a line ends up doing — bound to one session and one terminal. */
const createActions = (s: Session, term: Term, painter: Painter, o: { readonly finish: () => void; /** What a switch runs when it lands: the effects that a keystroke would have run (the checkout's state, the title). */ readonly after: () => void }): { readonly apply: (input: string, key: Input & { kind: 'key' }) => void; readonly runLine: (text: string) => void; /** One line into the conversation and the corner, with what `^Z` would take back where there is one (§B7). */ readonly say: Say; readonly call: (method: string, params?: unknown, said?: string) => void; readonly onMouse: (report: string) => boolean; readonly insertDrop: (text: string) => boolean; readonly switchRepo: (path: string) => Promise<void>; /** A daemon event, read for a turn's end (`file-task.ts afterTurn`). */ readonly turnHeard: (e: Stamped) => void; /** Whether a line, hashed, is one this window sent (`file-task.ts sentHere`). */ readonly sentHere: FileTask['sentHere']; readonly afterTurn: FileTask['afterTurn']; /** A dialog that scrolls opens at its top when it becomes a different dialog (§1). */ readonly settleModal: () => void; /** A sign-in answered what it offers: the picker's list is the daemon's again (R29). */ readonly frontsChanged: () => Promise<void>; /** The machine's folder picker is out and holds this input back (§C11): Esc takes it down. */ readonly pickerHolds: (i: Input) => boolean; /** `✕ exit` stopped the daemon as Briefy quit: the parting says so. */ readonly stopped: () => boolean } => {
  const { client, there } = s.props;
  const say = createSay(s, painter);
  const { pick, refetch: frontsChanged } = createPicks({ client, say, changed: painter.schedule,
    picked: () => { if (taskModelPicker(s.state().ui)) { s.patch(backToTask(s.state().ui)); painter.schedule(); } void tour.ready().then((moved) => { if (moved) painter.schedule(); }); }, fronts: () => s.state().extra.fronts, setFronts: (fronts) => { landFronts(s, fronts); } });
  // A card answered from here closes here (row 10): one wrapper over the `call` the keys, a typed line and a
  // click all share, so no card is ever answered twice and the line typed next is the work it says it is.
  const call = reloadCall(s, closesCards(s, createCall(tellsSent(s, client, painter.schedule), say, keepsRefusedCards(s, say))), o.finish);
  const quit = (): void => { client.close(); o.finish(); };
  // `✕ exit` (2026-10-05): Briefy stopped whole, the daemon and every agent in it, then this screen (`exit.ts`).
  const exited = createExit({ client, say, quit });
  const answerCard = answerCardIn(s, call);
  // The folder you just added opens on the Briefy tab, with the keys on the composer (§C11): somewhere to type at once.
  // It opened an empty tab of its own, a number on the strip with nothing in it (the owner, 2026-10-04).
  const switchRepo = createSwitch({ client, session: s, say, after: o.after, adopted: () => { s.patch({ cockpit: focusPane(gotoTab(s.state().ui.cockpit, 0), DOCK_PANE), focus: 'input', selected: null }); } });
  const tour = createTour({ client, session: s, switchRepo, say });
  // `addRepo` is defined below and reaches back through a box: the picker runs a line, and the line router calls
  // the picker. One of the two has to be late, and a box is more honest than reordering the file around it.
  const adds: { current: () => void } = { current: () => undefined };
  const tasks = createFileTask(s, { client, say });
  // The terminal is handed to another program through the engine, which takes the screen back and repaints.
  const io = { handOver: (p: Parameters<Term['handOver']>[0]): ReturnType<Term['handOver']> => term.handOver(p).then((code) => {
      // A resize while another program had the terminal went to that program: the size is read again here.
      s.set({ size: term.size() });
      return painter.repaint(code);
    }) };
  const reviewer = createReviewer({
    client,
    say,
    io,
    env: process.env, ...(there === undefined ? {} : { there }),
    get: () => s.state().review,
    set: (r) => {
      s.set({ review: r });
    },
    focus: (where) => { s.patch({ focus: where }); },
  });
  const openReview = (id: string): void => { void reviewer.open(id).finally(painter.schedule); };
  const { runLine, openRoom, switchTask } = createLines(s, { call, quit, answerCard, switchRepo, takes: tour.takes, say, echo: (text) => { s.dispatch({ type: 'local.echo', text }); }, changed: painter.schedule, sent: tasks.sent, dismiss: (why) => void reviewer.dismiss(why), review: openReview, addRepo: () => { adds.current(); }, io, ...(there === undefined ? {} : { there }) });
  // Built per drop, so a path is resolved against the repo this session is in *now* (17.1), not the one it opened in.
  // With the daemon on another machine a dropped file is said, never mentioned: the file is here (`briefy --host`).
  // A folder where work starts a project spells every drop from home (`dropFrom`), so its files are found to copy in.
  const insertDrop = (text: string): boolean => (there === undefined ? dropInserter({ update: s.updateEditor, repo: dropFrom(s.state().attached, (folder) => startsProject(folder, homedir())), exists: existsSync, keep: keepDropped(paths.home), large: keepLarge(paths.home) })(text) : dropElsewhere(text, { exists: existsSync, say, target: there.target }));
  const { addRepo, browsed, holds } = createAddRepo(s, painter, { runLine });
  adds.current = addRepo;

  /** An item of a row's menu, taken with the pointer or with ⏎ (`menus.ts`): the box first for what cannot be undone,
   *  else the line, the call or the client's own act it stands for — a call's sentence lands in the corner and leaves
   *  the pane you opened the menu on exactly where it was (§7). */
  const clip = (text: string): void => { copyText(text, { write: term.write, platform: process.platform }); };
  const menus = createMenus(s, { call, runLine, apply: (c) => { applier()(c); }, attach: () => { attachWord(); }, clip, link: (url) => { openLink(url, { say, platform: process.platform, env: process.env }); }, say, crew: () => crewOf(s) });
  const openLit = (): void => { const menu = litMenu(s); if (menu !== null) s.patch(menu); };
  const modal = modalScroller(s);
  const dialog = dialogPointer(s, () => applier());
  const onMouse = createPointing(s, painter, { say, call, copy: (text) => { copyText(text, { write: term.write, platform: process.platform }); }, picture: (png) => { openPicture(png, { home: paths.home, say, platform: process.platform, env: process.env }); }, attachRepo: (path) => void switchRepo(path), addFolder: addRepo, runMenu: menus.run, runLine, attach: () => { attachWord(); }, leave: () => { leaveWord(); }, foldDiff: () => { foldDiff(); }, scrollModal: modal.scroll, modal: dialog.modal, composer: dialog.composer, exit: exited.exit });
  /** One `Command`, applied. Built per act because the editor it writes through is read back between commands —
   *  and built **once**, so a click that stands for a chord runs exactly what the chord runs (R7). */
  const applier = (): ((c: Parameters<ReturnType<typeof createApply>>[0]) => void) => {
    const editor = { ref: { get current() { return s.state().editor; }, set current(value) { s.set({ editor: value }); } }, update: s.updateEditor };
    const submit = createSubmit({ editor, popup: s.derived().popup, run: runLine, secret: () => secretTakes(s.state().ui, s.derived().question) });
    return createApply({
      commandAction: (action) => { commandAction(s, { changed: painter.schedule, runLine, review: openReview }, action); },
      newTask: () => { newTask(s, painter.schedule, addRepo); },
      session: { patch: s.patch, say, call, quit, defer: (back) => { s.dispatch({ type: 'local.card.defer', ...(back ? { back: true } : {}) }); } },
      editor: { update: editor.update, submit, cols: s.draftCols },
      ...(s.props.caps.reader ? { announce: (text: string) => { if (!secretTakes(s.state().ui, s.derived().question)) say(text); } } : {}),
      view: viewActions({ session: s, client, io, write: term.write, say, pick, reviewer, update: editor.update, switchRepo, rowMenu: menus.run, boardMenu: openLit, menuAct: menus.act, browse: browsed, fileTask: tasks.file, openRoom, switchTask, attach: () => { attachWord(); }, changed: painter.schedule, scrollModal: modal.scroll, runLine, tour: (action) => void tour.act(action), ...(there === undefined ? {} : { there }) }),
    });
  };
  /** The action bar's attach word, clicked (§1): the detach ^Q does while a worker holds the keys, and `^A a`'s
   *  own commands — sentences and all — while they are yours. */
  const attachWord = (): void => {
    const run = applier();
    const attached = s.state().ui.attached;
    // Detaching closes the vendor's terminal as well as giving the keys back (P1), so it goes through the same
    // commands the key does rather than patching the client's own state and leaving a CLI running behind it.
    for (const c of attached === null ? (attachKey(s.keyContext('a', NO_KEYS)) ?? []) : detach(attached)) run(c);
  };
  /** The bar's `ctrl+q briefy` or `ctrl+q ↩ ✳ #57`, clicked (task row 64): the leave chord's own commands. */
  const leaveWord = (): void => {
    const run = applier();
    for (const c of leaveToggle(s.keyContext(s.state().ui.leave ?? LEAVE, { ...NO_KEYS, ctrl: true })) ?? []) run(c);
  };
  /** The diff's `»` or its rail's `«`, clicked (T15): the `^A d` chord's own commands — the pin and its
   *  sentence — run exactly as the chord runs them, so the glyph and the key cannot come to mean two things. */
  const foldDiff = (): void => {
    const run = applier();
    for (const c of prefixCommands({ input: KEY.diff, ctrl: false }, s.keyContext(KEY.diff, NO_KEYS))) run(c);
  };
  const apply = (input: string, key: Input & { kind: 'key' }): void => {
    // ^L is the whole screen again from the terminal's own size: a frame that ever drifted from the window is
    // put right here (readline's redraw, R27: a gap on the right the owner could not close).
    if (key.key.ctrl && input === 'l') {
      s.set({ size: term.size() });
      painter.resized();
    }
    const applyOne = applier();
    // A named key — an F-key, a shifted arrow — is never part of a burst, so its name travels only when the
    // burst is the one key itself; that is the whole of what the passthrough needs it for.
    const keys = burst(input, key.key);
    const named = keys.length === 1 ? key.named : '';
    for (const b of keys) for (const c of routeKey(s.keyContext(b.input, b.key, named))) applyOne(c);
  };
  return { apply, runLine, say, call, onMouse, insertDrop, switchRepo, turnHeard: tasks.heard, sentHere: tasks.sentHere, afterTurn: tasks.afterTurn, settleModal: modal.settle, frontsChanged, pickerHolds: holds, stopped: exited.stopped };
};

export const runClient = (raw: ClientProps, term: Term): Client & Pick<Session, 'state'> => {
  // Every stall leaves a line (`stalls.ts`): the socket is wrapped once here so every call the session, the
  // effects and the switch make is timed, and the lag sampler ticks for as long as the client runs.
  const watch = clientStallWatch();
  // …and the socket is held, not handed over (T36, `reconnect.ts`): what the session, the effects and the switch
  // call is a box the reconnect swaps the socket inside of, so a daemon that comes back is the same client to all.
  const holder = holderOf(raw.client);
  const props: ClientProps = { ...raw, client: timedClient(holder, watch) };
  const lag = setInterval(watch.tick, LAG_SAMPLE_MS);
  // Sixty seconds of input bytes and frame times, when the environment asks for them (T21, `trace.ts`).
  const trace = inputTrace({ env: process.env, size: term.size(), sizes: props.sizes });
  const s = createSession(props, term.size());
  const pillWindow = { setExtra: s.setExtra, focused: () => s.state().ui.focused };
  showUpdate(pillWindow, props.update);
  // The cockpit comes back the way you left it (T20): the sidebar's width, the dock's height, the diff's width, the
  // first tab's splits and your agents' tabs, as the daemon kept them for this folder — the same reading a switch makes.
  s.patch({ cockpitAt: sizedAt(s.state().ui.cockpitAt, props.sizes), cockpit: cockpitKept(s.state().ui.cockpit, props.sizes, s.state().tree) });
  const bell = notify(term.write, props.caps);
  let finished: () => void = () => undefined;
  const done = new Promise<void>((resolve) => { finished = resolve; });
  // A region scrolled back stays on its row while rows arrive, in every frame that is painted (`anchor.ts`).
  const anchor = createAnchor(s);
  const painter = createPainter(s, term, bell, { before: anchor, painted: (f) => { watch.painted(f); trace?.painted(f); }, answered: watch.answered });
  const finish = (): void => { painter.stop(); term.close(); finished(); };
  // `say` is the actions' own, bound late: the effects are built first because the actions need them back.
  const effects = createEffects(s, { bell, changed: painter.schedule, setMouse: term.setMouse, copy: (text) => { sendCopy(text, term.write); }, say: (text) => { actions.say(text); }, fronts: () => { void actions.frontsChanged(); } });
  const actions = createActions(s, term, painter, { finish, after: () => { effects.run(); painter.schedule(); } });
  // A bug nothing caught is said on its card and survived, not a stack and an exit (task row 117, `survive.ts`) — and
  // one event's or one key's bug is that one's alone: the rest of its frame's events and its chunk's keys still land.
  term.onCrash(survive(actions.say));
  // What arrived while the window was not in front, said once when it is again (§12 phase 2).
  const away = createAway();
  // `session.event` runs all three reducers at once; the live wiring's other two slots are therefore empty
  // (E66 caught the screen reducer running twice: every compiled block and memo drawn double).
  const live = createLive({
    reduce: {
      screen: () => undefined,
      tree: (e) => {
        s.event(e);
      },
      watched: () => undefined,
    },
    setExtra: s.setExtra,
    focused: { get current() { return s.state().ui.focused; } },
    bell,
    away: away.saw,
    reader: props.caps.reader,
  });
  // `event` runs all three reducers; the live wiring's screen reducer is the same dispatch, so it is skipped.
  // A task acting outside the mode it was filed under is said once, where you are looking: the chip for thirty
  // seconds and a note in the conversation. The floor's rail row is mark · id · title and a crew row shows a
  // reason only once it has failed, so neither carries it while it matters — and a wall nobody sees is how #40
  // spent eight retries (2026-09-03). The conversation keeps it after the chip goes (`ui/forms.ts`).
  // `^Z` after leaving put this folder's conversation back (task row 104): its lines are read again, nothing else.
  const rechat = (): void => void chatTail(props.client).then((t) => { s.dispatch({ type: 'local.clear', events: t.events, older: t.older }); painter.schedule(); });
  const repoEvent = repoEvents(s, { say: actions.say, switchRepo: actions.switchRepo, sentHere: actions.sentHere, afterTurn: actions.afterTurn, reposChanged: effects.reposChanged, rechat, listed: () => listRepos(props.client) });
  const onEvent = (e: Stamped): void => {
    // An outcome command's answer, said in the corner rather than pushed into the conversation (pass 4 §2).
    // Before the reducers, and why, in `say.ts`.
    cornerSaid(s, e, { say: actions.say, reader: props.caps.reader });
    live(e);
    repoEvent(e);
    cornerNamed(e, actions.say);
    // A row removed from the crew lets the selection, the keys and its tabs go with it (`room-open.ts agentLeft`).
    // An agent of yours that was stopped, or never opened, has no terminal left to show: its tab goes the same way.
    agentLeft(s, e);
    // Where this copy's update stands (2026-12-11): the daemon's word — the status line's pill (`update-shown.ts`).
    if (e.type === 'update.changed') showUpdate(pillWindow, e.shown);
    if (e.type === 'models.discovered') void actions.frontsChanged();
    // A pick a vendor's retirement moved (task row 63): said once, where the conversation is.
    if (e.type === 'models.discovered' && e.moved !== undefined) s.dispatch({ type: 'local.note', text: e.moved });
    actions.turnHeard(e);
    if (takesKeys(e, s.state().ui)) s.patch({ attached: null, focus: 'input' });
    if (s.alive) s.set({ motion: moved(s.state().motion, e) });
    const view = screenFromEvent(e);
    if (view !== null) s.patch({ screen: view });
    else if (closesScreen(e, s.state().ui.screen)) s.patch({ screen: null, surface: null });
  };
  // Queued lines go out one by one when the turn ends, and held answers as soon as the daemon is back; the checkout
  // and the fetches follow every change.
  const settle = (): void => {
    anchor();
    actions.settleModal();
    sendsHeldAnswers(s, actions.call);
    const st = s.state();
    if (!st.screen.busy && !st.extra.gone && st.extra.queue.length > 0) {
      const [next, ...rest] = st.extra.queue;
      s.setExtra((x) => ({ ...x, queue: rest }));
      if (next !== undefined) actions.runLine(next);
    }
    turnsAt(s, nowOf(s.props));
    effects.run();
    painter.schedule();
    pace();
  };
  // The daemon gone is said, and the socket opened again until it is back (T36); a stand with no way to open one
  // (a fake, the evals' own wire) keeps the socket it was given.
  const reconnect = raw.again === undefined ? null : createReconnect(holder, { session: s, again: raw.again, say: actions.say, settle, tail: props.tail, reload: (build) => { takeUpdate(s, finish, build); }, quietFor: watch.quietFor, ...(raw.there === undefined ? {} : { tells: true }) });
  // One update per frame, not one per event (2.1d i) — and a worker's screen tick at once (rooms P1a).
  const batch = coalesce<Stamped>(FRAME_MS, (events) => {
    for (const e of events) applied(e, () => { onEvent(e); });
    alone(settle);
  }, (e) => e.type === 'worker.screen');
  const focusChanged = ({ focused }: { readonly focused: boolean }): void => {
    s.patch({ focused });
    // A window looked at again checks its crew against the daemon's board at once (S208), and an "updated" pill that came
    // while it was away starts its time (`update-shown.ts`).
    if (focused) { void reconnect?.check(); updateSeen(); }
    const line = away.changed(focused);
    if (line !== null) actions.say(line);
  };
  const handle = (i: Input): void => {
    watch.input(inputWord(i));
    boardRestInput(s, i.kind);
    // The machine's folder picker is modal: while it is out nothing you do reaches the cockpit but Esc (§C11).
    if (actions.pickerHolds(i)) return;
    if (i.kind === 'key') {
      if (i.input.length > 1 && actions.insertDrop(i.input)) return;
      actions.apply(i.input, i);
    } else if (i.kind === 'paste') paste(s, i.text, actions);
    else if (i.kind === 'mouse') actions.onMouse(i.report);
    else if (i.kind === 'focus') focusChanged({ focused: i.focused });
    else { painter.reply(i.text); trace?.reply(i.text); }
  };
  const keys = decodeStream({ onInput: (i) => { alone(() => { handle(i); }); }, onSettle: () => { alone(settle); }, escapeMs: ESCAPE_MS, pasteMs: PASTE_MS });
  // The clock runs at the pace the screen needs and stops when nothing moves (2.1d iv, `clock-pace.ts`): thirty a second
  // while a value is mid-flight, eight while a glyph lives, four while work runs; stopped, it wakes for a clock drawn.
  const cadence = (): number | null => {
    if (props.caps.reader) return null;
    if (s.alive && inFlight(s.state().motion, s.targets())) return FRAME_MS;
    if (s.living() || (s.state().ui.boardRest?.due ?? -Infinity) > s.state().now) return STEP_MS;
    return s.derived().idle ? null : CLOCK_MS;
  };
  // …and pays the wheel's debt a frame's worth at a time (T21, `wheel.ts`): what a burst owed beyond the notch.
  const tick = (): void => {
    const now = nowOf(s.props);
    s.set({ now, motion: s.alive ? advance(s.state().motion, s.targets(), now) : s.state().motion });
    release(s, now);
    painter.schedule();
    pace();
  };
  const { pace, stop: stopClock } = createPace({ tick, cadence, wakeAt: () => (props.caps.reader ? Infinity : s.wakeAt()), now: () => nowOf(s.props) });
  const offs = [term.onInput((bytes) => { trace?.input(bytes); keys.feed(bytes); }), term.onResize((size) => { s.set({ size }); trace?.resized(size); painter.resized(); }), props.client.onEvent(batch.push)];
  // Replay, then live: the conversation and the milestones come back on connect.
  for (const e of props.tail) s.event(e, { replayed: true });
  s.dispatch({ type: 'local.reopen', older: props.older === true });
  restored(s, props);
  if (props.caps.reader) s.dispatch({ type: 'local.note', text: READER_ON });
  if (props.notice !== undefined) s.dispatch({ type: 'local.note', text: props.notice });
  if (raw.resume !== undefined) restoreClient(s, raw.resume);
  if (raw.reloadProblem !== undefined) updateCard(s, raw.reloadProblem);
  bell.turn('prompt');
  effects.start();
  settle();
  painter.paintNow();
  props.onReady?.();
  void done.then(() => {
    reconnect?.stop();
    clearInterval(lag);
    trace?.stop();
    stopClock();
    keys.stop();
    for (const off of offs) off();
    batch.stop();
  });
  /** Everything mid-flight brought to rest: a test compares the settled frame, never a frame on its way. */
  const settleMotion = (): void => {
    release(s, nowOf(s.props), { whole: true });
    for (let i = 0; i < SETTLE_FRAMES && s.alive && inFlight(s.state().motion, s.targets()); i += 1) s.set({ motion: advance(s.state().motion, s.targets()) });
  };
  return {
    state: s.state, frame: painter.frame, plan: painter.lastPlan,
    regionAt: (col, row) => regionUnder(s, col, row),
    flush: () => {
      batch.stop();
      settle();
      settleMotion();
      painter.paintNow();
    },
    quit: finish,
    done,
    parting: () => partingLine(openRooms(s.state().tree.tasks), { stopped: actions.stopped(), remote: s.props.there !== undefined }),
  };
};
