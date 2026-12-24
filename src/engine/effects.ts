// What the client fetches and when (UITodo WP-B5): the old hooks, as one function run after every change.
// Each effect remembers what it last asked for and asks again only when the thing it depends on moved — the
// checkout on attachment, completed turns and merges, the file under the cursor, every repo when that screen opens, a
// task's stored events when you replay it, the whole transcript when `^O` opens. Pure bookkeeping around calls.
import { menuCommands } from './menu-commands.js';
import { z } from 'zod';
import { type Stamped, readStamped } from '../core/events.js';
import { foldersResult, keysCall, previewResult, reposResult } from '../core/rpc.js';
import { screenFetch } from './screen-fetch.js';
import { focusReports } from './pty-input.js';
import { surfaceEffect } from './surface-effect.js';
import { resizeEffect } from './resize-effect.js';
import { boardEffect, boardReadAhead } from './board-fetch.js';
import { prsEffect } from './prs-fetch.js';
import { landedKeys, newestWins, retainedReads, sharedCalls } from './attached-reads.js';
import { attachmentReads } from './attach.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import { settingsEffect } from './settings-fetch.js';
import { usageEffect } from './day-fetch.js';
import { timelineEffect } from './timeline-fetch.js';
import { checksEffect } from './checks-fetch.js';
import { peekEffect } from './peek-fetch.js';
import { ADD_FOLDER } from '../ui/keymap-cockpit.js';
import { treeToKeep } from '../ui/cockpit-tree.js';
import { agentTabsToKeep } from '../ui/agent-tabs.js';
import { closedRoom, openRoom } from '../ui/tree.js';
import { KEY } from '../ui/keys.js';
import { transcriptLines } from '../ui/conversation.js';
import { welcomeShown } from '../ui/screens/welcome.js';
import { paneRoomsOf } from '../ui/screens/cockpit-live.js';
import type { Notifier } from '../ui/notify.js';
import { repoLines, repoStateSchema } from '../ui/repo-wire.js';
import { initial, reduce } from '../ui/state.js';
import { GUTTERS } from './grid.js';
import type { Session } from './session.js';
import { cardEffects } from './card-effects.js';
import { onTasks } from './readings.js';
import { tabMarks } from './tab-marks.js';

/** The daemon's transcript cap — its last one drawn as the line that says older ones are left out — and the space
 *  beside the text. */
/** One more event than is drawn is asked for, up to the most the daemon sends: it says whether there are older ones. */
const TRANSCRIPT = { limit: 1999, margin: 2 };

const eventsOf = (raw: unknown): readonly Stamped[] =>
  Array.isArray(raw) ? raw.flatMap(readStamped) : [];

type Effects = {
  /** Run after every change: whatever moved is asked for. */
  readonly run: () => void;
  /** The one fetch that happens once, at the start. */
  readonly start: () => void;
  /** The repos the daemon knows changed under us — a project left briefy from here, from another terminal or
   *  from the phone (E7). The list is fetched on a change and this is the change: without it the row you just
   *  removed stayed on screen until something unrelated moved. */
  readonly reposChanged: () => void;
};

/** The worker a pass of `select` moves you onto on a worker tab, if any.
 *
 *  **The cockpit opens once** on the first worker the tree knows, in the order the sidebar draws them — read from
 *  the tree rather than from a built frame, so an effect never pays for a second one (E36). A *running* worker, or
 *  none at all: a finished task has no terminal left for the daemon to answer with, so opening on one would open
 *  on a pane that could only say it was waiting for a screen that is never coming.
 *
 *  **After that, a worker that *starts* takes a pane that shows nobody, never one you are looking at** (the owner,
 *  2026-11-27). It took the selection from any worker ("a task line that starts a worker moves you onto that worker",
 *  §7): you opened a finished task to read its result, its review started, and the pane went to the review under
 *  your eyes. The Briefy tab has stayed put since 2026-09-25 for the same reason; the crew list beside the pane shows
 *  the worker that started, and a click on its row goes to it. Nothing else moves a selection you made (R20 review). */
const movedOnto = (o: { readonly first: boolean; readonly selected: string | null; readonly running: ReadonlySet<string>; readonly fresh: readonly string[] }): string | undefined => {
  if (o.selected !== null) return undefined;
  return o.first ? o.running.values().next().value : o.fresh[0];
};

export const createEffects = (s: Session, o: { readonly bell: Notifier; readonly changed: () => void; readonly setMouse: (on: boolean) => void; /** A pane program's copy, on to your terminal (`select.ts sendCopy`). */ readonly copy: (text: string) => void; /** One line into the conversation and the corner: what changed under you without your asking. */ readonly say: (text: string) => void; /** The model list read again (`picks.ts refetch`). */ readonly fronts?: () => void }): Effects => {
  const { client } = s.props;
  const repoAt = landedKeys();
  let underAsked: string | null = null;
  let reposFor: string | null = null;
  let replayAsked: string | null = null;
  /** The last requested open and the attachment that owns its answer. */
  let transcriptAsked: { readonly seq: number; readonly here: () => boolean } | null = null;
  let screenAsked = '';
  let mouse: boolean | null = null;
  let runningSeen: ReadonlySet<string> = new Set();
  const runningRows = onTasks((t) => new Set(t.order.filter((id) => t.tasks[id]?.state === 'running')), (a, b) => a?.state === b?.state);
  const statesKey = onTasks((t) => t.order.map((id) => t.tasks[id]?.state ?? '').join(','), (a, b) => a?.state === b?.state);
  const roomRows = onTasks((t) => t.order.filter((id) => openRoom(t.tasks[id])), (a, b) => openRoom(a) === openRoom(b));
  /** The floor has been opened once for this session: after that Esc keeps the room until a worker starts. */
  let opened = false;
  /** The repo attached when the floor last opened; `''` until the first attach, which is the only one that
   *  opens on a crew row of its own accord. */
  let attachedTo = '';
  let sizeKept: string | null = null;
  let attachedKept: object | null = null;
  let filesFor = -1;

  const { asked: attachment, left, failed } = attachmentReads(s, o.changed);
  const prKeys = landedKeys();
  let prRevision = 0;
  const readings = retainedReads<Extra>({
    seq: () => s.state().attached_seq,
    key: () => {
      const st = s.state();
      if (prKeys.news(st, `${String(st.attached_seq)}:${String(st.tree.prNews)}`)) prRevision += 1;
      return { subject: 'prs', revision: prRevision, ...st.size, theme: st.theme };
    },
    initial: () => emptyExtra,
    extra: () => s.state().extra,
    asked: attachment,
    field: () => 'prs',
    showing: () => true,
    failed,
  });
  const asked = readings.asked;

  const repoOrder = newestWins();
  const repoState = (): void => {
    const st = s.state();
    // Turns and merges can change git without adding a task or a conversation line. Their revision lands in
    // session.event, so event settlement refreshes it and the next board key has no checkout work left to do.
    if (!repoAt.news(st, `${String(st.attached_seq)}:${String(st.checkoutNews)}`)) return;
    const to = asked();
    const ticket = repoOrder.ask(to.folder);
    void client.call('repo.state').then((r) => {
      const shaped = r.ok ? repoStateSchema.safeParse(r.value) : null;
      if (shaped?.success !== true) {
        if (to.here()) repoAt.forget();
        return;
      }
      if (!repoOrder.lands(ticket, to.folder)) return;
      const repo = repoLines(shaped.data);
      if (to.here()) {
        s.set({ repo });
        o.changed();
        return;
      }
      left(to.folder, st.attached_seq, (place) => ({ ...place, repo }));
    }).finally(() => { repoOrder.done(ticket, to.folder); });
  };

  const preview = (): void => {
    if (s.state().ui.files === null) return;
    const { under } = s.derived();
    if (under === null || under === underAsked) return;
    underAsked = under;
    void client.call('repo.read', { path: under }).then((r) => {
      const shaped = previewResult.safeParse(r.ok ? r.value : null);
      if (shaped.success) {
        s.setExtra((x) => ({ ...x, preview: shaped.data, previewFailed: null }));
        o.changed();
        return;
      }
      // A read that failed said why — a named pipe, a file it may not open, one that is no longer there — and
      // throwing that sentence away is what left every one of them drawing the same `nothing under the cursor`
      // (bugs.md, 2026-09-05). Three tries, as every other fetch here gets, and then the reason stands: asking
      // again on every pass for a file that will never be readable is a spin, not a retry.
      if (retry(`read:${under}`)) underAsked = null;
      s.setExtra((x) => ({ ...x, previewFailed: { path: under, says: r.ok ? 'answered something this client could not read' : r.error } }));
      o.changed();
    });
  };

  /** A fetch that failed is asked again — a daemon that had just restarted answered nothing, and the rail's
   *  `repos` heading then stood over nothing for the rest of the session (25.23 #35). But a key that keeps
   *  failing must stop: the floor is the shape at every width now, so a key that is stable and unanswerable
   *  asked on every pass, forever, which is a spin and not a retry. Three tries, then it waits for a change. */
  const RETRIES = 3;
  const tried = new Map<string, number>();
  const retry = (key: string): boolean => {
    const n = (tried.get(key) ?? 0) + 1;
    tried.set(key, n);
    return n < RETRIES;
  };

  /** The repos screen asks once when it opens; the floor's rail asks again whenever this repo's crew moves. */
  const repos = (): void => {
    const st = s.state();
    // Every attach empties what was fetched (17.1) — including an attach to the repo already open, which is what
    // left the rail's `repos` heading standing over nothing (the owner, 2026-09-03), so the attach counts in the
    // key. One key, not one per screen: the cockpit shows the repos all the time, so opening the repos screen
    // needs no fetch of its own — what it reads is already fresh.
    const key = `${String(st.attached_seq)}:${st.attached.folder}:${statesKey(st.tree, undefined)}:${String(st.screen.questions.length + st.screen.elsewhere.length)}`;
    if (key === reposFor) return;
    reposFor = key;
    void client.call('repos.list').then((r) => {
      const shaped = reposResult.safeParse(r.ok ? r.value : null);
      // An answer that never came is not an answer given: a call that failed is asked again on the next change,
      // or the rail's `repos` heading stands over nothing for the rest of the session (the owner, 2026-09-03).
      if (!shaped.success) {
        if (retry(key)) reposFor = null;
        return;
      }
      s.setExtra((x) => ({ ...x, repos: shaped.data }));
      o.changed();
    });
  };

  /** The folders `+ add a folder` offers (31.2a): asked once, while the line that adopts one is being typed —
   *  the seeds are a directory read a repo, so they are not asked for until they are wanted. */
  let foldersFor = '';
  const folders = (): void => {
    const st = s.state();
    const key = st.editor.text.startsWith(ADD_FOLDER) ? String(st.attached_seq) : '';
    if (key === foldersFor) return;
    foldersFor = key;
    if (key === '') return;
    void client.call('folders.list').then((r) => {
      const shaped = foldersResult.safeParse(r.ok ? r.value : null);
      if (!shaped.success) {
        if (retry(`folders:${key}`)) foldersFor = '';
        return;
      }
      s.setExtra((x) => ({ ...x, folders: shaped.data }));
      o.changed();
    });
  };

  const replay = (): void => {
    const replaying = s.state().ui.replay?.taskId ?? null;
    if (replaying === replayAsked) return;
    replayAsked = replaying;
    if (replaying === null) return;
    void client.call('task.events', { taskId: replaying }).then((r) => {
      s.setExtra((x) => ({ ...x, replay: { taskId: replaying, events: eventsOf(r.ok ? r.value : null) } }));
      o.changed();
    });
  };

  /** What `^O` shows: the conversation on disk, owned by its attachment and open generation. */
  const transcript = (): void => {
    const seq = s.state().ui.focus === 'transcript' ? s.state().transcript_seq : null;
    if (seq === (transcriptAsked?.seq ?? null) && (transcriptAsked?.here() ?? true)) return;
    const generation = transcriptAsked = seq === null ? null : { seq, here: attachment().here };
    if (generation === null) {
      s.set({ paged: null });
      return;
    }
    void client.call('transcript.tail', { limit: TRANSCRIPT.limit + 1 }).then((r) => {
      const st = s.state();
      if (generation.seq !== st.transcript_seq || !generation.here() || st.ui.focus !== 'transcript') return;
      if (!r.ok) { failed(`transcript did not load — ${r.error}`); return; }
      const events = eventsOf(r.value);
      if (events.length === 0) return;
      const older = Array.isArray(r.value) && r.value.length > TRANSCRIPT.limit;
      s.set({ paged: transcriptLines({ ...events.slice(older ? 1 : 0).reduce(reduce, initial(s.props.candidate)), ...(older ? { older } : {}) }, Math.max(1, st.size.cols - GUTTERS - TRANSCRIPT.margin), welcomeShown(null, { question: null, popup: null, ui: st.ui, fronts: null }).lines, { look: { depth: s.props.caps.depth, theme: st.theme }, verbose: true }) });
      o.changed();
    });
  };

  /** The vendor's own terminal, while one is open (P1): **only the worker you attached to has one**, because a
   *  worker runs headless and Briefy draws every other pane from the stream it already has. Asked for on attach
   *  and again after each `worker.screen` its own terminal sends — the daemon holds the grid, the client only draws it.
   *
   *  It used to ask for each subject on the current tab, when every worker had a terminal of its own. Now a
   *  pane that is not attached has no screen to fetch, and asking for one is a round trip per pane per event
   *  whose only possible answer is "this worker runs headless". */
  const screen = (): void => {
    const st = s.state();
    const attached = st.ui.focus === 'pty' ? st.ui.attached : null;
    // …and every open room's (rooms P1b): a room is its own terminal, not a stream Briefy draws, so its pane shows
    // its screen whether or not you have its keys — left with ^Q, it is still the room you come back to.
    const wanted = [...(attached === null ? [] : [attached]), ...roomRows(st.tree, undefined).filter((taskId) => taskId !== attached)];
    // Only this pane's own terminal's ticks: its task's workers, whose terminal the daemon answers `task.frame` from.
    const ticks = wanted.flatMap((taskId) => (st.tree.tasks[taskId]?.workers ?? []).map((id) => st.extra.screenTicks[id] ?? 0));
    const key = `${wanted.join(',')}:${ticks.join('.')}:${String(st.attached_seq)}`;
    if (key === screenAsked) return;
    screenAsked = key;
    const stale = Object.keys(st.extra.screens).filter((id) => !wanted.includes(id));
    if (stale.length > 0) s.setExtra((x) => ({ ...x, screens: Object.fromEntries(Object.entries(x.screens).filter(([id]) => wanted.includes(id))) }));
    for (const taskId of wanted) askScreen(taskId);
  };

  // A program's copy (OSC 52) is passed on only from the pane you are typing into; every one is said, passed on or not.
  const resize = resizeEffect(s, client);
  const askScreen = screenFetch({ extra: () => s.state().extra, setExtra: s.setExtra }, { client, changed: () => { o.changed(); resize(); }, copy: o.copy, say: o.say, typing: (taskId) => s.state().ui.focus === 'pty' && s.state().ui.attached === taskId, wanted: (taskId) => screenAsked.split(':')[0]?.split(',').includes(taskId) === true });

  /** The three surfaces a command opens (pass 4 §2): its own module, because this file is at the 300-line rule
   *  and a file at its cap is split rather than squeezed. */
  const surface = surfaceEffect({ client, state: s.state, patch: s.patch, changed: o.changed });
  // The readers of a change — the pane with its open files, the cards' peeks — wait on one call per attachment.
  const hunks = sharedCalls(client, () => `${String(s.state().attached_seq)}:${s.state().attached.folder}`);
  const diff = boardEffect(s, { client: hunks('pane'), changed: o.changed, asked });
  const prs = prsEffect({ client, state: s.state, setExtra: s.setExtra, changed: o.changed, asked });
  const settings = settingsEffect({ client, state: s.state, setExtra: s.setExtra, patch: s.patch, changed: o.changed, asked });
  const timeline = timelineEffect({ client, state: s.state, setTree: (tree) => { s.set({ tree }); }, setWatched: (watched) => { s.set({ watched }); }, say: o.say, changed: o.changed, patch: s.patch, rooms: (watched) => (watched === s.state().watched ? s.rooms() : paneRoomsOf({ ...s.frame(), watched })) });
  const checks = checksEffect({ client, state: s.state, setWatched: (watched) => { s.set({ watched }); }, changed: o.changed, wanted: diff.wanted });
  const [ahead, boardBoot, boardAhead] = boardReadAhead(s, { tabs: (taskId) => { diff.ahead(taskId); checks(); }, timeline: timeline.ahead });
  const peeks = peekEffect({ client: hunks('peek'), state: s.state, setExtra: s.setExtra, changed: o.changed, asked });

  /** The floor is the shape at 140 columns and up (7.8 D4), so a wide terminal opens on it: the crew's first row —
   *  what needs you, else what is working, else what is ready — is selected once, at the start. After that only a
   *  worker that *starts* brings the floor back, so Esc keeps the room until there is news (17.3). */
  const select = (): void => {
    const st = s.state();
    const running = runningRows(st.tree, undefined);
    // You land on the front, never on a crew you have not looked at (31.11): a switch clears the selection, and
    // this used to put it straight back on the new repo's first row — so one click read as none and the second,
    // which had nothing left to re-open, was the one that worked (the owner, 2026-09-04: "i have to click on
    // projects twice"). Its rows were already running when you arrived, so none of them is news either.
    if (attachedTo !== '' && st.attached.folder !== attachedTo) {
      attachedTo = st.attached.folder;
      runningSeen = running;
      // The floor is open — arriving is not opening. Left false, a repo whose crew was empty at boot let the very
      // next pass take the boot branch and jump to the new repo's first row one tick later (R20 review).
      opened = true;
      return;
    }
    attachedTo = st.attached.folder;
    // A room is yours to go into (`room-open.ts`): one opened from the phone or another window is not news that moves you.
    const fresh = running === runningSeen ? [] : [...running].filter((id) => !runningSeen.has(id) && st.tree.tasks[id]?.room !== true);
    runningSeen = running;
    if (st.ui.focus !== 'input' || st.ui.prompting === true || s.props.caps.reader) return;
    const first = !opened;
    opened = true;
    // **The Briefy tab stays put** (the owner, 2026-09-25): neither the boot nor a worker that starts moves you off
    // it. A worker opening its tab under you pulled you out of the conversation with every task you filed there;
    // the board beside it shows the worker instead, and Enter on its row, a click or `^A 1-9` goes to it.
    if (st.ui.cockpit.front) return;
    const to = movedOnto({ first, selected: st.ui.selected, running, fresh });
    if (to === undefined) return;
    s.patch({ selected: to });
    o.changed();
  };

  /** The three dragged edges, the first tab's splits and your agents' tabs (task row 65), kept by the daemon for this
   *  folder once a change settles — never mid-drag; one call (P6, T20). Read afresh on every land: the first
   *  reading after a boot or a switch is what came back from the daemon, and is never sent straight out again. */
  const remember = (): void => {
    const st = s.state();
    const at = st.ui.cockpitAt;
    const tree = treeToKeep(st.ui.cockpit);
    const agents = agentTabsToKeep(st.ui.cockpit, st.tree);
    const kept = { sidebar: at.width, dock: at.dock, ...(at.diff === null ? {} : { diff: at.diff }), ...(tree === null ? {} : { tree }), ...(agents.length === 0 ? {} : { agents }) };
    const key = `${String(kept.sidebar)}x${String(kept.dock)}x${String(at.diff)}:${JSON.stringify(tree)}:${JSON.stringify(agents)}`;
    // Every land is a first reading, the one on the folder already drawn too — its seq stays (`move.ts asked`).
    if (st.attached !== attachedKept) sizeKept = null;
    attachedKept = st.attached;
    if (st.ui.dragging !== null || sizeKept === key) return;
    if (sizeKept !== null) void client.call('cockpit.sizes', kept);
    sizeKept = key;
  };

  /** The repo's files, for `@path` and the files screen: fetched at the start and again after every attach — a
   *  switch emptied them and nothing asked again, so completion went quiet in the new repo (17.1). */
  const files = (): void => {
    const seq = s.state().attached_seq;
    if (seq === filesFor) return;
    filesFor = seq;
    const to = asked();
    void client.call('repo.files').then((r) => {
      const shaped = z.array(z.string()).safeParse(r.ok ? r.value : null);
      if (!shaped.success) {
        if (to.here() && retry(`files:${String(seq)}`)) filesFor = -1;
        return;
      }
      if (to.put((x) => ({ ...x, files: shaped.data }))) o.changed();
    });
  };

  /** An address does not outlive its worker: `t` on a task that then finishes would otherwise leave ⏎ pointed at
   *  a daemon that refuses it, and the line lost from the composer (R20 review, blocker). */
  const addressed = (): void => {
    const st = s.state();
    if (st.ui.attached !== null && st.ui.focus === 'pty' && closedRoom(st.tree.tasks[st.ui.attached])) {
      closedUnder(st.ui.attached);
      return;
    }
    if (st.ui.attached === null || st.tree.tasks[st.ui.attached]?.state === 'running' || openRoom(st.tree.tasks[st.ui.attached])) return;
    const held = st.ui.focus === 'pty';
    s.patch({ attached: null, ...(held ? { focus: 'input' } : {}) });
    // Taking the keys back without a word is a keyboard that changed under you, and an address dropped unsaid sends your
    // next line elsewhere: say which worker stopped.
    o.say(held ? `#${st.ui.attached} finished — the keys are yours again` : `#${st.ui.attached} is not running — your next line goes to Briefy`);
    o.changed();
  };

  /** **A room whose CLI closed under your keys** keeps its address and gives the keys back, once (the owner, 2026-10-01:
   *  "when someone exited the room … what should happen after that"): the composer reads `Message #N`, your words
   *  and Enter open it again on them (`/tell`), `^A a` opens it and takes the keys, Esc lets it go — and nothing more
   *  goes into a program that is gone. */
  const closedUnder = (taskId: string): void => {
    s.patch({ focus: 'input' });
    o.say(`#${taskId}'s CLI is closed — type to open it again on your words · ${KEY.attach} opens it · esc lets it go`);
    o.changed();
  };

  /** The picker opening reads the list again (task row 58): its ticks are the daemon's now, and a read of a catalog
   *  over an hour old has the daemon ask the sign-ins again behind it, so a vendor's new model lands in the open picker. */
  let picking = false;
  const picker = (): void => {
    const open = s.state().ui.picking;
    if (open && !picking) o.fronts?.();
    picking = open;
  };

  const pointer = (): void => {
    const on = s.state().ui.mouse;
    if (on === mouse) return;
    mouse = on;
    o.setMouse(on);
  };

  /** Everything asked once a change has settled, in order. Each keys on what it watches and returns at once when
   *  that has not moved, so running the whole list every pass costs one comparison apiece. A **list**, because a
   *  file at the 300-line rule cannot grow by a line per fetch — and because the order is then a thing you can
   *  read rather than a shape you have to scan. */
  // Focus reports go before the screen fetch lets a detached pane's screen go: the program hears it lost the keys.
  const focus = focusReports({ state: s.state, send: (keys) => void client.call('task.keys', keysCall(keys.taskId, keys.bytes)) });
  const EVERY: readonly (() => void)[] = [repoState, preview, repos, prs, settings, usageEffect({ client, state: s.state, setExtra: s.setExtra, changed: o.changed, asked }), folders, replay, transcript, files, menuCommands(s, { asked, changed: o.changed }), addressed, select, focus, screen, timeline.run, checks, ahead, boardBoot, boardAhead, peeks, diff, surface, resize, remember, ...cardEffects(s, o), pointer, picker, tabMarks(s)];
  return {
    reposChanged: () => { reposFor = null; },
    run: () => {
      readings.sync();
      for (const ask of EVERY) ask();
    },
    start: files,
  };
};
