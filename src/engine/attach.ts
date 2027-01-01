import { keptCommandReads } from './command-read.js';
// What a client fetches when it attaches to a repo — at boot, and again when it moves to another repo from the
// same session (M17 17.1 "spaces"). One place, so the launcher and the switch cannot restore different things.
import type { Client } from '../ui/client.js'; import type { CliTask } from '../core/chat-work.js';
import { attachedResult, frontListResult, reposResult, statusResult, tourOffered, type BoardRow, type FrontListResult, type RepoSummaryWire, type StatusResult } from '../core/rpc.js';
import { readStamped, type Stamped } from '../core/read-stamped.js';
import { err, ok, type Result } from '../core/result.js';
import type { Profile } from '../harness/modes.js';
import type { Question, Screen } from '../ui/state.js';
import type { Ui } from '../ui/keymap.js';
import type { Editor } from '../ui/editor.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import { closePending, treeKept, workerOfTab } from '../ui/cockpit-tree.js';
import { agentTabsKept } from '../ui/agent-tabs.js';
import type { Tree } from '../ui/tree.js';
import type { Watched } from '../ui/screens/live-worker.js';
import { keepSignedIn } from './picks.js';
import { readBoard } from './board-read.js';
import type { Theme } from '../core/theme.js';
import type { Asked } from './attached-reads.js';
import type { Session } from './session.js';
import { yourDraft } from './card-line.js';
import { peeksKept } from './peek-fetch.js';
import { boardOf, litRow } from '../ui/screens/board-model.js';
import type { FrameInput } from '../ui/screens/frame.js';
import { waitingTasks } from '../ui/derive.js';
import { cardHere } from '../ui/card-home.js';

/** How much of the transcript comes back on attach: enough for yesterday's room, never the whole store. */
const TAIL_EVENTS = 400;

/** Everything the session is rebuilt from when it attaches to a repo. */
export type Attachment = {
  readonly repo: string;
  /** The folder this attachment stands for — the repo where there is one, and the folder itself where git has
   *  never seen it (§4b). `repo === ''` still means "tasks are off here"; this is what the sidebar row, the
   *  pane's title and `+` are about, because you are standing in a folder either way. */
  readonly folder?: string;
  /** One line for the corner about what joining this folder meant (§4b): born a repo, or in the room with no
   *  git yet. Empty where nothing happened worth saying. */
  readonly note?: string;
  readonly candidate: string;
  readonly adapters: readonly string[];
  /** The adapters whose workers run on a real terminal (M17 17.2); absent where a fixture did not say. */
  readonly terminals?: readonly string[];
  /** The daemon's relay answers when this client attached: the strip's `phone ✓` until `relay.changed` says otherwise. */
  readonly relay?: boolean;
  /** …and whether a phone watches through it. */
  readonly phone?: boolean;
  /** The chat CLI's background work when this client attached, until `chat.work` says otherwise. */
  readonly work?: readonly CliTask[];
  readonly pending: readonly Question[];
  /** The lines waiting for the conversation's turn, as `status` said them (front-door E2); absent where a fixture did not say. */
  readonly waiting?: StatusResult['waiting'];
  /** The last 24 hours' money as `status` said it, for the bar; absent where the daemon did not say. */
  readonly day?: StatusResult['day'];
  /** `status` did not answer: why, and when — the room says so and reads it again (`status-again.ts`). */
  readonly statusLost?: { readonly error: string; readonly at: number };
  readonly fronts: FrontListResult | null;
  readonly board: readonly BoardRow[];
  readonly profile: Profile;
  /** Where this repo stands with full-auto, as `status` said it; absent where a fixture did not say. */
  readonly shadow?: StatusResult['shadow'];
  /** The cockpit's edges as this folder last kept them (T20), as `status` said it; absent where nothing was
   *  ever dragged here — then the client keeps the sizes it has, so a switch never jumps the layout. */
  readonly sizes?: StatusResult['sizes'];
  /** The paired Chrome as `status` said it (T3): the sidebar's `browser` row; absent where the daemon has no link. */
  readonly browser?: StatusResult['browser'];
  /** Where this copy's update stands, as `status` said it: the status line's pill. */
  readonly update?: StatusResult['update'];
  /** The goals done and waiting on your merge, as `status` said them; absent where a fixture did not say. */
  readonly ready?: StatusResult['ready'];
  /** Every goal's ask, as `status` said them (`goalAsks`): the chat's names, past the tail's reach. Absent, none. */
  readonly asks?: StatusResult['asks'];
  readonly tail: readonly Stamped[];
  /** The tail was cut: earlier events of the conversation stand before it (`Tail`). */
  readonly older?: boolean;
  /** A read the room is built from — `status`, `board.list`, `transcript.tail` or `profile.get` — did not answer,
   *  and its stand-in is empty (S17). A first visit has nothing better and lands it; a room already on screen is
   *  kept rather than wiped by it, and the next refresh is the one that recovers. */
  readonly missed?: true;
  /** Every event that arrived while the reads were out and is newer than the tail the daemon sent (S17): the tail
   *  cannot hold what came after it was read, and landing the answer without them took back what the screen had
   *  already drawn. */
  readonly heard?: readonly Stamped[];
};

/** The cockpit's edges as the folder kept them (T20), over what this client has: a size the folder never kept
 *  stays as it is, so a switch to a repo nobody sized there never moves the layout under you (31.1a) — only
 *  one that was deliberately sized comes back the way it was left. The same reading at boot and on a switch. */
export const sizedAt = (at: Ui['cockpitAt'], kept: Attachment['sizes']): Ui['cockpitAt'] =>
  kept === undefined ? at : { ...at, ...(kept.sidebar === undefined ? {} : { width: kept.sidebar }), ...(kept.dock === undefined ? {} : { dock: kept.dock }), ...(kept.diff === undefined ? {} : { diff: kept.diff }) };

/** The cockpit's own layout as the folder kept it (T20): the first tab's splits back where they were, and the tabs on
 *  your agents still open here (task row 65). */
export const cockpitKept = (c: Ui['cockpit'], kept: Attachment['sizes'], tree: Tree): Ui['cockpit'] => agentTabsKept(treeKept(c, kept?.tree), kept?.agents, tree);

/** **A project you left, as you left it, for this session**: your draft, its tabs and what was selected. A room stays
 *  with its project: with the ui rebuilt on a switch and nothing kept, coming back would open on the default layout
 *  with nothing selected — no tab showing the room and nothing for `^A a` to take. */
export type Place = { readonly commandReads?: NonNullable<Ui['commandReads']>; readonly attached_seq: number; readonly editor: Editor; readonly cockpit: Ui['cockpit']; readonly selected: string | null; readonly boardAt: string | null; readonly room: Room; /** What it had fetched (`cacheOf`), drawn again the moment you come back, until the fresh answers land over it. */ readonly cache: Cached; /** Its checkout, as `repo.state` last described it. */ readonly repo: readonly string[] };

/** The identity of a board-pane tab's retained reading. Visibility is deliberately not part of the key. */
export type TabKey = {
  readonly subject: string;
  readonly revision: string | number;
  readonly cols: number;
  readonly rows: number;
  readonly theme: Theme;
};

/** A hidden pane keeps these together: the frame that can be drawn now, its data, and its own cursor/window. */
export type HeldTab<F, D, L> = { readonly frame: F | null; readonly data: D; readonly local: L };

/** What a project you left keeps of what it had fetched: the reads a switch back asks again, each drawn from here
 *  until its own answer lands — never an empty pane between the two. A late answer for it lands here too. */
type Cached = Pick<Extra, 'files' | 'prs' | 'settings' | 'diff' | 'peeks' | 'boardReads'>;
const readSubjects = (x: Pick<Extra, 'boardReads'>, frame: FrameInput): ReadonlyMap<string, string | null> => {
  const { cockpit } = frame.ui;
  const subjects = new Map(cockpit.tabs.map((tab, at) => [tab.id, workerOfTab({ ...cockpit, front: false, at })]));
  const held = x.boardReads?.[cockpit.briefy.id]?.taskId ?? null;
  const lit = litRow(boardOf(frame, { focused: false }));
  // Only a read for the board's current subject gives the Briefy tab ownership of a diff. A merge landing can
  // leave no lit row for a frame: that is no new subject, so the held read stays until another row lights.
  const project = lit === undefined ? held : lit.opens;
  subjects.set(cockpit.briefy.id, held === project ? project : null);
  return subjects;
};
/** Tab payloads belong only to open tabs; subject readers have their own invalidation lifecycle. */
export const boardReadsKept = <X extends Pick<Extra, 'diff' | 'boardReads'>>(x: X, frame: FrameInput): X => {
  const { tree } = frame.live;
  const valid = (diff: Extra['diff']): diff is NonNullable<Extra['diff']> => diff !== null && tree.tasks[diff.taskId] !== undefined && tree.tasks[diff.taskId]?.state !== 'queued';
  const subjects = readSubjects(x, frame);
  const entries = Object.entries(x.boardReads ?? {});
  const kept = entries.filter(([id, diff]) => valid(diff) && subjects.get(id) === diff.taskId);
  const diff = valid(x.diff) && [...subjects.values()].includes(x.diff.taskId) ? x.diff : null;
  if (kept.length === entries.length && diff === x.diff) return x;
  return { ...x, diff, ...(x.boardReads === undefined ? {} : { boardReads: Object.fromEntries(kept) }) };
};
export const cacheOf = (x: Cached, room: Pick<Room, 'screen' | 'attached'>, frame: FrameInput): Cached => {
  const held = boardReadsKept(x, frame);
  return { files: held.files, prs: held.prs, settings: held.settings, diff: held.diff, peeks: peeksKept(held.peeks, room.screen, room.attached.repo), ...(held.boardReads === undefined ? {} : { boardReads: held.boardReads }) };
};

/** Resolve a saved project's board from its own selection, rows and latest cache, without retaining a frame. */
export const placeFrame = (frame: FrameInput, place: Place): FrameInput => {
  const { room, cockpit, selected, boardAt } = place;
  const ui = { ...frame.ui, commandReads: place.commandReads ?? {}, cockpit, selected, boardAt, profile: room.profile };
  return {
    ...frame, ui, editor: place.editor, repo: place.repo, repoPath: room.attached.folder,
    live: { ...frame.live, tree: room.tree, waiting: waitingTasks(room.screen.questions), stopping: room.watched.stopping, selected, adapters: room.attached.adapters },
    conversation: { ...frame.conversation, screen: room.screen },
    watched: room.watched, question: cardHere(room.screen.questions, ui),
    extra: { ...frame.extra, ...place.cache },
  };
};

/** Route a read to its original attachment, including a project since left, until that project attaches again. */
export const attachmentReads = (s: Pick<Session, 'state' | 'set' | 'setExtra' | 'dispatch' | 'frame'>, changed: () => void): {
  readonly asked: () => Asked<Extra>;
  readonly left: (folder: string, seq: number, f: (p: Place) => Place) => void;
  readonly failed: (text: string) => void;
} => {
  const left = (folder: string, seq: number, f: (p: Place) => Place): void => {
    const st = s.state();
    const place = st.places[folder];
    if (st.attached.folder !== folder && place?.attached_seq === seq) s.set({ places: { ...st.places, [folder]: f(place) } });
  };
  return {
    left,
    failed: (text) => {
      s.dispatch({ type: 'local.note', text, failed: true });
      changed();
    },
    asked: () => {
      const st = s.state();
      const seq = st.attached_seq;
      const from = st.attached.folder;
      const here = (): boolean => s.state().attached_seq === seq;
      return {
        folder: from,
        here,
        put: (f) => {
          if (here()) {
            s.setExtra(f);
            return true;
          }
          left(from, seq, (place) => {
            const cache = f({ ...emptyExtra, ...place.cache });
            return { ...place, cache: cacheOf(cache, place.room, placeFrame(s.frame(), { ...place, cache })) };
          });
          return false;
        },
      };
    },
  };
};

/** **What a project last held** (S17): its board, its crew, its chat and its dial, and what it runs on. Coming back
 *  drew nothing of it until the daemon had answered five reads; it is drawn the moment you click now, and the
 *  daemon's fresh answer lands over it after (`switch.ts`). */
export type Room = {
  readonly attached: { readonly repo: string; readonly folder: string; readonly candidate: string; readonly adapters: readonly string[]; readonly terminals: readonly string[] };
  readonly screen: Screen;
  readonly tree: Tree;
  readonly watched: Watched;
  readonly profile: Profile;
  readonly shadow: Ui['shadow'] | undefined;
};

/** The project being left, kept. */
export const leftPlace = (st: Parameters<typeof yourDraft>[0] & Pick<Room, 'attached' | 'screen' | 'tree' | 'watched'> & { readonly attached_seq: number; readonly ui: Pick<Ui, 'cockpit' | 'selected' | 'boardAt' | 'profile' | 'shadow' | 'commandReads'>; readonly extra: Cached; readonly repo: readonly string[]; readonly now?: number }, frame: FrameInput): Place => ({
  attached_seq: st.attached_seq,
  commandReads: keptCommandReads(st.ui.commandReads),
  editor: yourDraft(st),
  cockpit: closePending(st.ui.cockpit.front && st.now !== undefined ? { ...st.ui.cockpit, boardSeen: st.now } : st.ui.cockpit),
  selected: st.ui.selected,
  boardAt: st.ui.boardAt,
  room: { attached: st.attached, screen: st.screen, tree: st.tree, watched: st.watched, profile: st.ui.profile, shadow: st.ui.shadow },
  cache: cacheOf(st.extra, st, { ...frame, ui: { ...frame.ui, cockpit: closePending(st.ui.cockpit) } }),
  repo: st.repo,
});

/** The cockpit a project opens on: as you left it this session, else its kept layout (T20) with nothing selected. */
export const placeUi = (opening: Ui['cockpit'], place: Place | undefined, kept: Attachment['sizes'], tree: Tree): Pick<Ui, 'cockpit' | 'selected' | 'boardAt' | 'commandReads'> =>
  place === undefined ? { cockpit: cockpitKept(opening, kept, tree), selected: null, boardAt: null, commandReads: {} } : { cockpit: place.cockpit, selected: place.selected, boardAt: place.boardAt, commandReads: place.commandReads ?? {} };

/** Whose a pending card is: the task it belongs to, and the goal a plan card is of. */
const cardOwner = (q: StatusResult['pending'][number]): Pick<Question, 'taskId' | 'goalId' | 'callId' | 'turnId' | 'cliOwn' | 'cardWords'> => ({
  ...(q.taskId === undefined || q.taskId === '' ? {} : { taskId: q.taskId }),
  ...(q.goalId === undefined || q.goalId === '' ? {} : { goalId: q.goalId }),
  ...(q.callId === undefined ? {} : { callId: q.callId }),
  ...(q.turnId === undefined ? {} : { turnId: q.turnId }),
  ...(q.cliOwn === true ? { cliOwn: true } : {}),
  ...(q.cardWords === undefined ? {} : { cardWords: q.cardWords }),
});

/** A pending card as the room keeps it, under the repo the daemon says it is for: `status` lists every repo's cards. */
export const questionOf = (q: StatusResult['pending'][number]): Question => ({
  questionId: q.questionId,
  ...(q.repo === undefined || q.repo === '' ? {} : { repo: q.repo }),
  text: q.text,
  options: q.options,
  ...(q.several === true ? { several: true } : {}),
  ...(q.input === undefined ? {} : { input: q.input }),
  ...cardOwner(q),
  ...(q.kind === undefined ? {} : { kind: q.kind }),
  ...(q.secret === true ? { secret: true } : {}),
  ...(q.consequences === undefined ? {} : { consequences: q.consequences }),
  ...(q.outcomes === undefined ? {} : { outcomes: q.outcomes }),
  ...(q.detail === undefined ? {} : { detail: q.detail }),
});

const status = async (client: Client): Promise<Result<StatusResult, string>> => {
  const r = await client.call('status');
  if (!r.ok) return r;
  const parsed = statusResult.safeParse(r.value);
  return parsed.success ? ok(parsed.data) : err('status: unexpected shape');
};

const fronts = async (client: Client): Promise<FrontListResult | null> => {
  const r = await client.call('front.list');
  const parsed = r.ok ? frontListResult.safeParse(r.value) : null;
  return parsed?.success ? parsed.data : null;
};

/** The conversation's tail, and whether earlier events stand before it: one more is asked for than is kept, so a tail
 *  cut short says so (`Screen.older`) and one that holds it all never does. Null where it did not answer. */
export type Tail = { readonly events: readonly Stamped[]; readonly older: boolean };
const tailOf = async (client: Pick<Client, 'call'>): Promise<Tail | null> => {
  const r = await client.call('transcript.tail', { limit: TAIL_EVENTS + 1 });
  if (!r.ok || !Array.isArray(r.value)) return null;
  const events = r.value.flatMap(readStamped);
  return { events: events.slice(-TAIL_EVENTS), older: r.value.length > TAIL_EVENTS };
};

/** What a client replays of this folder's conversation, from where it starts (task row 104): on connect, and again
 *  when `^Z` puts it back. */
export const chatTail = async (client: Pick<Client, 'call'>): Promise<Tail> => (await tailOf(client)) ?? { events: [], older: false };

/** What the room says about a turn the daemon never got to finish: the store keeps a turn's start before the
 *  turn runs and its end only after, so a daemon killed or restarted mid-turn leaves a `turn.started` that
 *  nothing will ever close (bugs.md #4, 2026-09-05). */
const STOPPED = 'the daemon stopped while this turn was answering — nothing came back; send the line again';

/** The turns the transcript left open. Not "the last event is a `turn.started`": on the drive that found this, the repo
 *  scan's `memory.written` rows sat behind the dangling one, and the turn is open across them — and across another turn
 *  that began and ended beside it. */
const unclosed = (tail: readonly Stamped[]): readonly Begun[] =>
  tail.reduce<readonly Begun[]>((open, e) => (e.type === 'turn.started' ? [...open, { id: e.turnId, at: e.at }] : e.type === 'turn.done' || e.type === 'turn.error' ? open.filter((t) => t.id !== e.turnId) : open), []);
type Begun = { readonly id: string; readonly at: number };

/** History cannot say what is running *now*, and folding it as if it could is what poisoned every later client:
 *  the room read the open turn as a turn in flight, drew "the front is answering" before a key was pressed, and
 *  sent every line you typed to the queue that only a `turn.done` drains — the composer cleared and nothing was
 *  ever sent. The daemon is the only authority on what is in flight, and it already said so in `status.busy`,
 *  which no caller read (R29 — a field nobody feeds or reads is a defect, not a half-feature). Where it says
 *  nothing is running, the open turn ended when the process did, and the replay is completed with the event the
 *  daemon would have emitted had it lived. Nothing is written back: the transcript records what happened, and
 *  it was the reading of it that was wrong. A daemon that did not answer `status` at all is assumed busy —
 *  an ending is only invented where it is certain. */
/** **A turn begun since this daemon started was not cut short by a stop**: when the folder becomes a repo mid-turn and
 *  the client re-attaches, the old attachment's turn is still finishing, its line already sent again on the new one,
 *  and nothing has stopped. Such a turn ends quietly here; only one begun before the daemon's own start (`bootAt`, 0
 *  from an older daemon) is said to have been stopped. */
export const endings = (open: readonly Begun[], s: Pick<StatusResult, 'busy' | 'bootAt'>, last: { readonly seq: number; readonly at: number; readonly repo?: string | undefined }): readonly Stamped[] => {
  const before = (t: Begun): boolean => s.bootAt > 0 && t.at < s.bootAt;
  // A turn from before the daemon's own start is over whatever it answers now.
  return open.filter((t) => !s.busy || before(t)).map((t, i): Stamped => {
    const stamp = { turnId: t.id, seq: last.seq + 1 + i, at: last.at, ...(last.repo === undefined ? {} : { repo: last.repo }) };
    return s.bootAt === 0 || before(t) ? { type: 'turn.error', message: STOPPED, ...stamp } : { type: 'turn.done', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 0, totalMs: 0, ...stamp };
  });
};
const completed = (tail: readonly Stamped[], s: Result<StatusResult, string>): readonly Stamped[] => {
  const last = tail.at(-1);
  return last === undefined || !s.ok ? tail : [...tail, ...endings(unclosed(tail), s.value, last)];
};

/** The dial, or null where it did not answer. */
const profile = async (client: Client): Promise<Profile | null> => {
  const r = await client.call('profile.get');
  if (!r.ok) return null;
  return r.value === 'manual' || r.value === 'full-auto' || r.value === 'plan' ? r.value : 'auto-edits';
};

/** Every repo the daemon knows, needs-you first (the daemon sorts). */
export const repos = async (client: Client): Promise<readonly RepoSummaryWire[]> => {
  const r = await client.call('repos.list');
  const parsed = r.ok ? reposResult.safeParse(r.value) : null;
  return parsed?.success ? parsed.data : [];
};

/** The five things a session is built from, fetched together: what the launcher reads at boot, what a switch reads again. */
/** `first` is the launcher's opening (`cli.ts open`): `briefy pick` asks for the model again, anything else keeps
 *  a plan sign-in's default without the picker and says so in `kept` (`picks.ts keepSignedIn`). A switch passes
 *  none — the list is the daemon's, as it is. */
/** `missed`: one of the reads the room is built from did not answer, and stands in empty (`Attachment.missed`).
 *  `read`: the newest seq the daemon's tail held, -1 for none — never the ending `completed` invents at the seq after
 *  it, which the daemon's next real event takes (task #420 review). */
export const fetchAll = async (client: Client, first?: { readonly forced: boolean }): Promise<{ readonly s: Result<StatusResult, string>; readonly list: FrontListResult | null; readonly rows: readonly BoardRow[]; readonly replay: readonly Stamped[]; /** The tail was cut short (`Tail.older`). */ readonly older: boolean; readonly read: number; readonly dial: Profile; readonly kept: string | null; readonly welcome: Welcomed; readonly missed: boolean }> => {
  const [{ s, rows, replay, dial, missed }, listed] = await Promise.all([roomReads(client), fronts(client)]);
  const opened = first === undefined ? { list: listed, note: null } : first.forced ? { list: listed === null ? null : { ...listed, chosen: false }, note: null } : await keepSignedIn(client, listed);
  const welcome = first === undefined ? null : await welcomed(client);
  // The card says which model answers, so the line that would say it again under the card is not written.
  return { s, list: opened.list, rows, replay: completed(replay.events, s), older: replay.older, read: replay.events.reduce((top, e) => Math.max(top, e.seq), -1), dial, kept: welcome === null ? opened.note : null, welcome, missed };
};

/** The four reads the room is built from, each that did not answer standing in empty, and whether one did not. */
const roomReads = async (client: Client): Promise<{ readonly s: Result<StatusResult, string>; readonly rows: readonly BoardRow[]; readonly replay: Tail; readonly dial: Profile; readonly missed: boolean }> => {
  const [s, rows, replay, dial] = await Promise.all([status(client), readBoard(client), tailOf(client), profile(client)]);
  return { s, rows: rows ?? [], replay: replay ?? { events: [], older: false }, dial: dial ?? 'auto-edits', missed: !s.ok || rows === null || replay === null || dial === null };
};

/** The first run's welcome card (task row 54): what this machine already has ready — or null, past a first run. */
export type Welcomed = { readonly found: readonly string[]; readonly review?: string } | null;
export const welcomed = async (client: Pick<Client, 'call'>): Promise<Welcomed> => {
  const r = await client.call('tour.offer');
  const offered = r.ok ? tourOffered.safeParse(r.value) : null;
  return offered?.success === true && offered.data.offer ? { found: offered.data.found, ...(offered.data.review === '' ? {} : { review: offered.data.review }) } : null;
};

/** The first call a client makes: which folder it is in. The daemon attaches it, and every later call is about
 *  it — **by the attachment's folder**, not by its repo (§4b). A folder git has never seen answers `repo: ''`
 *  and a `folder` of its own; stamping only on a non-empty repo left every later call falling through to
 *  `repos.of('')` — the daemon's *first* attachment, a different folder — while the event stream was already
 *  this one's. Events from here, calls to there (R20 review, blocker).
 *
 *  The wire's own shape (`attachedResult`), so the launcher and the switch read one answer the same way — and the
 *  three fields the launcher acts on, so a daemon whose answer has grown or shrunk still opens (`freshen` handles
 *  an older one after this). `note` is what the daemon had to say about the folder: born a repo, no git yet, or
 *  a row you removed earlier and how it comes back. The launcher parsed `repo` and `folder` alone and dropped it,
 *  so `briefy` started in a removed folder drew the seeded row for one frame and then nothing about why it went
 *  (R20 review of repo-identity, row 6). */
const launched = attachedResult.pick({ repo: true, folder: true, note: true });

type Launched = { readonly repo: string; readonly folder: string; readonly note: string };

const attached = async (client: Client, params: { readonly cwd: string; readonly here?: true }): Promise<Result<Launched, string>> => {
  const answer = await client.call('repo.attach', params);
  if (!answer.ok) return answer;
  const parsed = launched.safeParse(answer.value);
  if (!parsed.success) return err('repo.attach: unexpected shape');
  const folder = parsed.data.folder === '' ? parsed.data.repo : parsed.data.folder;
  if (folder !== '') client.attach(folder);
  return ok({ repo: parsed.data.repo, folder, note: parsed.data.note });
};

export const attachHere = async (client: Client, cwd: string): Promise<Launched> => {
  const at = await attached(client, { cwd });
  return at.ok ? at.value : { repo: '', folder: '', note: '' };
};

/** **A line from a shell, a program or a chat app means the folder it names** (2026-11-24): never the one the sidebar lists
 *  instead, nor the daemon's first where this one could not be attached — the line ran there, and its task was filed and
 *  paid for in another project. The daemon's own words where it was not attached. */
export const attachFolder = async (client: Client, cwd: string): Promise<Result<Launched, string>> => {
  const at = await attached(client, { cwd, here: true });
  return at.ok && at.value.folder === '' ? err(`cannot attach Briefy to ${cwd}`) : at;
};

/** Attach this connection to the repo at `cwd` and fetch what the session is rebuilt from. The daemon moves the
 *  connection's event stream on `repo.attach`; the client's own stamp moves here, so every later call is about
 *  the new repo. A folder that is not a git repo attaches as '' — the caller says so. */
export const fetchAttachment = async (client: Client, cwd: string, o: { readonly adopt?: boolean } = {}): Promise<Result<Attachment, string>> => {
  // `adopt` only from an explicit add (`/repo add`, the picker): it is what brings an archived row back (E7).
  const r = await client.call('repo.attach', { cwd, ...(o.adopt === true ? { adopt: true } : {}) });
  if (!r.ok) return r;
  const attached = attachedResult.safeParse(r.value);
  if (!attached.success) return err('repo.attach: unexpected shape');
  // Heard from the moment the stamp moves: what came before is the folder being left's, and the tail holds the rest.
  const heard: Stamped[] = [];
  const off = client.onEvent((e) => heard.push(e));
  // The connection routes by the **folder**: two bare folders from one client are two attachments (§4b).
  const folder = attached.data.folder === '' ? attached.data.repo : attached.data.folder;
  try {
    client.attach(folder);
    const { s, list, rows, replay, older, read, dial, missed } = await fetchAll(client);
    return ok({
      repo: attached.data.repo,
      folder,
      note: attached.data.note,
      ...statusOr(s, attached.data),
      fronts: list,
      board: rows,
      profile: dial,
      tail: replay,
      older,
      ...(missed ? { missed: true } : {}),
      heard: heard.filter((e) => e.seq > read),
    });
  } finally {
    off();
  }
};

/** The day's money as an attach's `status` said it; one that did not say leaves what is drawn. */
export const daySaid = (a: Pick<Attachment, 'day'>): Pick<Extra, 'day'> => (a.day === undefined ? {} : { day: a.day });

/** What `status` says of the repo just attached, or — where it did not answer — what the attach itself said, and
 *  nothing for what only `status` knows. */
export const statusOr = (s: Result<StatusResult, string>, attached: { readonly repo: string; readonly candidate: string; readonly adapters: readonly string[]; readonly terminals: readonly string[] }, now: number = Date.now()): Pick<Attachment, 'candidate' | 'adapters' | 'terminals' | 'relay' | 'phone' | 'work' | 'pending' | 'waiting' | 'day' | 'shadow' | 'sizes' | 'browser' | 'statusLost' | 'ready' | 'asks' | 'update'> =>
  s.ok
    ? { candidate: s.value.candidate, adapters: s.value.adapters, terminals: s.value.terminals, relay: s.value.relay, phone: s.value.phone, work: s.value.work, pending: s.value.pending.map((q) => questionOf(q)), waiting: s.value.waiting, day: s.value.day, shadow: s.value.shadow, ready: s.value.ready, asks: s.value.asks, ...(s.value.sizes === undefined ? {} : { sizes: s.value.sizes }), ...(s.value.browser === undefined ? {} : { browser: s.value.browser }), update: s.value.update }
    : { candidate: attached.candidate, adapters: attached.adapters, terminals: attached.terminals, relay: false, pending: [], statusLost: { error: s.error, at: now } };
