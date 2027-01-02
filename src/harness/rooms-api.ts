// The rooms' own API: what `rooms.ts` answers to the task controls, `/turns`, `/undo` and `/again`, and how a room's first
// launch is read from how it was asked to open.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { StopBy } from '../core/undo.js';
import { cleanupHold } from '../workers/cleanup.js';
import { factsOf } from '../providers/catalog.js';
import { cliFace } from '../providers/index.js';
import { filesNamed } from '../core/changes.js';
import { UNTITLED } from '../core/task-name.js';
import { SIGNED_OUT_ROW } from '../core/words.js';
import { retiredAdapterNotice, type AdapterId, type RoomChat, type RoomCli, type RoomNews, type WorkerAdapter, type WorkerScreen } from '../workers/adapter.js';
import { copyIncluded } from '../workers/worktree-include.js';
import type { Leased } from '../workers/pool.js';
import type { RoomState } from '../workers/room-signals.js';
import { turnLedger, type Room, type TurnLedger } from './room-ledger.js';
import type { Opens } from './room-device-login.js';
import type { RoomWay } from './room-login.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { AsPerson, ByPhone } from '../memory/work-origin.js';
import type { EventBus } from '../core/events.js';
import type { Meter } from '../core/meter.js'; import type { tabOf } from '../core/board-row.js';
import type { HeldHere } from './held-work.js';
import { board } from './task-row.js'; import type { Off } from '../core/cut-off.js';

/** How a room opens: `/again`'s — the commit its branch starts at, where that turn began, and the prompt its CLI starts
 *  on — or the `+` form's pick (2026-10-01): the prompt, and the model and effort it runs at, each absent for the CLI's
 *  own default. */
export type RoomOpen = { /** A conversation of yours it opens on a copy of (`workers/own-chats.ts`). */ readonly chat?: string; readonly from?: string; readonly first?: string; readonly model?: string; readonly effort?: string; /** The room it carries on (a hand-over): its title, and the branch that names, are this one's (task row 92). */ readonly of?: string; /** The room whose turn it tries again (`/again`): its turns before that one land with this room, so what it lands begins where that room's did, and lands where that one does. */ readonly again?: string; /** The person opens it: its row says so (`room-done.ts fileRoomTask`). */ readonly asPerson?: AsPerson | undefined; /** …or a phone does. */ readonly byPhone?: ByPhone | undefined; /** Why it does not open, asked once its sign-in and its checks are over. */ readonly off?: Off | undefined };

/** A switch, in place (task row 113): the CLI the room goes on in — absent, its own — the model and effort it starts on,
 *  each absent for the CLI's own, the words it starts with — your line — what another CLI is handed (task row 122), and
 *  what its row says while it opens. */
export type Carry = { readonly adapter?: AdapterId; readonly model?: string; readonly effort?: string; readonly first?: string; readonly handed?: Handed; readonly line?: string; /** The pauses the room had as the switch was asked for (`Ledgered`): one since then gives it up. */ readonly rests?: number | undefined; /** Why its CLI is not opened, asked just before it is. */ readonly off?: Off | undefined };

/** What a switch to another CLI hands it (task row 122), each way a CLI takes it: the chat itself, with where the work
 *  stands (`word`) in the room's word (`RoomDoor` `chat`); the whole hand-over unseen in the room's word (`unseen`); or
 *  typed as its first words with your line in it (`typed`), where the room has no word of its own (`RoomDoor` `ownWord`). */
export type Handed = { readonly chat: RoomChat; readonly word: string; readonly unseen: string; readonly typed: string };

/** How a switch's words reached the CLI it opened: on its command line (`said`), put in its prompt for you to send
 *  (`drafted`: a CLI that takes no first words there), or nowhere (`unsaid`: one that takes no paste either) — or the
 *  chat itself is its session (`chat`, task row 122). */
export type Carried = 'said' | 'drafted' | 'unsaid' | 'chat';

/** A room's first launch, as `/again` or the `+` form asked: the commit its branch starts at, and the model it runs on
 *  (the pool's own path, as a worker's role names one). The model rides the first launch only: a CLI that resumes its
 *  session keeps its own, and one you chose inside with its `/model` must not be put back. */
export const firstClaim = (how: RoomOpen | undefined): { readonly from?: string; readonly model?: string } => ({ ...(how?.from === undefined ? {} : { from: how.from }), ...(how?.model === undefined ? {} : { model: how.model }) });

/** What the first launch is told beyond its session: the words it starts on, and the effort the form chose. */
export const firstSpawn = (how: RoomOpen | undefined): { readonly first?: string; readonly effort?: string } => ({ ...(how?.first === undefined ? {} : { first: how.first }), ...(how?.effort === undefined ? {} : { effort: how.effort }) });

/** A CLI the `+` form offers a room on: its adapter, and the models it can be started on — each with the efforts it
 *  takes — where its room passes them; none is its own default only. Its name and mark are how the form shows it
 *  (task row 64, `providers cliFace`); `unavailable` says why it cannot open here — a folder with no git — and is
 *  absent where it can. Where its rooms stand on a login rides with it (`room-login.ts RoomWay`, `ways`). */
export type RoomCliOffer = { readonly id: AdapterId; readonly models: readonly { readonly model: string; readonly efforts: readonly string[] }[]; readonly name?: string; readonly mark?: string; readonly warm?: true; readonly unavailable?: string; /** What pays for its work, as `paysFor` says it; '' or absent where it is not known. */ readonly paid?: string } & RoomWay;

/** What a room is called on the board before a prompt names it: its CLI's name, yours to drive (`core/task-name.ts`). */
export const titled = (cli: AdapterId): string => `${cliFace(cli).name}${UNTITLED}`;
export const unavailableRoom = (row: TaskRow): string => retiredAdapterNotice(row.adapter ?? '') ?? `its CLI cannot open on this machine now — /kill ${row.id} closes it, its checkout stays`;

/** Each CLI's own check (on the path, new enough), asked in the background: each answer lands when it comes. */
export const askReady = (adapters: readonly WorkerAdapter[]): Map<string, boolean> => {
  const ready = new Map<string, boolean>();
  for (const a of adapters) void a.room?.ready().then((r) => ready.set(a.capability.id, r.ok));
  return ready;
};

/** A CLI as the form offers it: a door that takes a model offers its adapter's, each with the efforts its provider said
 *  it takes (`catalog.ts factsOf`); one that does not offers none, since a choice it would not pass does nothing. */
export const offerOf = (a: WorkerAdapter): RoomCliOffer => ({ id: a.capability.id, ...cliFace(a.capability.id), models: a.room?.takesModel === true ? a.capability.models.map((model) => ({ model, efforts: [...(factsOf(model)?.efforts ?? [])] })) : [] });

/** What `/turns`, `/undo` and `/again` need of a room (`room-turns.ts`): its task, its turn ledger, what it is doing
 *  now, and its checkout. */
export type Ledgered = { readonly id: string; readonly ledger: TurnLedger; readonly state: RoomState; readonly room: Room; /** Its CLI (row 50: a hand-over goes to another). */ readonly adapter: AdapterId; /** Its pauses so far. */ readonly rests?: number };

/** A room's row line: its reading, where its checkout is while its branch stays (`room-branch.ts followed`), the word its
 *  quiet checks last said (`room-checks.ts`), what its home was made ready without, and text that did not reach it — or that
 *  it is not signed in, until it is opened again or asked anything. */
export const rowLineOf = (h: { readonly out?: boolean; readonly line: string; readonly away?: string | null; readonly quiet: { readonly word: () => string } | null; readonly setup?: string | undefined; readonly undelivered?: string | undefined }): string =>
  (h.out === true ? SIGNED_OUT_ROW : [h.line, h.away ?? '', h.quiet?.word() ?? '', h.setup ?? '', h.undelivered ?? ''].filter((w) => w !== '').join(' · '));

/** A room's row is a room at work — said to the bus the way any task's start is: at its opening, at work again after
 *  its `/done`, and carried on in another CLI (task row 113), whose tab and row then wear that CLI. */
export const roomStarted = (bus: Pick<EventBus, 'emit'>, at: { readonly taskId: string; readonly lease: Leased; readonly row: Pick<TaskRow, 'rulesHash' | 'cardHash'> }, reason = ''): void => {
  const l = at.lease;
  bus.emit({ type: 'task.started', taskId: at.taskId, workerId: l.worker.id, adapter: l.adapter, cwd: l.worktree.path, rulesHash: at.row.rulesHash, cardHash: at.row.cardHash, reason, light: false, room: true });
};

/** The most files left out of a checkout that its room's row names. */
const LEFT_NAMED = 3;
/** Publish a fresh room's assignment and included files before its first prompt is released. */
export const roomOpened = async (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: Pick<EventBus, 'emit'>; readonly repo: string }, at: { readonly taskId: string; readonly lease: Leased; readonly row: Pick<TaskRow, 'rulesHash' | 'cardHash'>; readonly cli: RoomCli; /** Where what it lands begins (`diff-base.ts keptBase`): its checkout's start, or the room it tries again's. */ readonly base?: string }): Promise<void> => {
  const { taskId, lease: l, row, cli } = at;
  if (!board(o, taskId, { state: 'running', fromStates: ['queued'], workerId: l.worker.id, adapter: l.adapter, model: l.model, worktree: l.worktree.path, branch: l.worktree.branch, base: at.base ?? l.worktree.base, rulesHash: row.rulesHash, cardHash: row.cardHash, dismissedAt: 0 }).ok) return;
  const { copied, left } = await copyIncluded(o.repo, l.worktree.path);
  const said = [`your own ${l.adapter} ${cli.version}`, cli.note, `PORT ${String(l.port)}`, copied.length === 0 ? '' : `${copied.join(', ')} copied in`, left.length === 0 ? '' : `not copied in: ${filesNamed(left, LEFT_NAMED)}`];
  roomStarted(o.bus, at, said.filter((w) => w !== '').join(' · '));
};

/** **The model you chose inside a room's CLI** (`/model` there, `workers/room-chosen.ts`): its row says it — the board,
 *  a reconnecting client and the review all read the row — and the client is told the way a live switch tells it
 *  (`task-switch.ts`), so the bar under the room says the model the CLI is on, never the one it was opened on. */
export const chosen = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: Pick<EventBus, 'emit'> }, at: { readonly taskId: string; readonly workerId: string | undefined }, news: { readonly model: string; readonly effort?: string }): void => {
  o.store.updateTask(at.taskId, { model: news.model });
  if (at.workerId !== undefined) o.bus.emit({ type: 'worker.retargeted', taskId: at.taskId, workerId: at.workerId, model: news.model, effort: news.effort ?? '' });
};

/** What a room's CLI says of itself (`rooms.ts ownWord`): what it did, that it is signed out, the model it is on, what it has left. */
export type OwnNews = Extract<RoomNews, { kind: 'claimed' | 'signed-out' | 'model' | 'meter' }>;
const OWN_WORDS: ReadonlySet<RoomNews['kind']> = new Set(['claimed', 'signed-out', 'model', 'meter']);
export const ownNews = (news: RoomNews): news is OwnNews => OWN_WORDS.has(news.kind);

/** **What a room's CLI says it has left** (task row 115, `workers/room-meter.ts`): the count on its row, as a worker's is
 *  — the board and a reconnecting client read it there — the whole reading to the clients watching now, and kept on the
 *  room, `held`, for a client that connects later (`Rooms.meter`). */
export const metered = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: Pick<EventBus, 'emit'> }, at: { readonly taskId: string; readonly workerId: string | undefined }, meter: Meter, held?: { meter?: Meter | undefined }): void => {
  if (held !== undefined) held.meter = meter;
  const used = meter.context?.used;
  if (used !== undefined) o.store.updateTask(at.taskId, { contextTokens: used });
  if (at.workerId !== undefined) o.bus.emit({ type: 'worker.meter', taskId: at.taskId, workerId: at.workerId, meter });
};

/** The boot: every room this repo's board names — open, or past `/done` and still standing — that is not held yet,
 *  brought back by `revived`, one after another; and every one ended with its checkout still there, to `ended`. */
export const reviveAll = async (store: Pick<Store, 'tasks'>, held: ReadonlyMap<string, unknown>, revived: (row: TaskRow) => Promise<void>, ended: (row: TaskRow) => Promise<unknown>): Promise<void> => {
  for (const row of taskRows(store)) {
    if (reopens(row) && !held.has(row.id)) await revived(row);
    else if (endedRoom(row)) await ended(row);
  }
};
const reopens = (row: TaskRow): boolean => row.room !== '' && (row.state === 'running' || row.state === 'done');
/** A room ended with its checkout still there: one with nothing of its own gives it back, with its branch, here as at its
 *  close (task row 92) — so the ones ended before that heal too. */
const endedRoom = (row: TaskRow): boolean => row.room !== '' && row.state === 'failed' && (row.worktree ?? '') !== '';

/** Whether the room's session was ever written: a CLI writes it at the first prompt, and `--resume` of one never
 *  written ends at once. Never prompted, it begins the same session instead. A room revived after a restart has no
 *  ledger yet: its checkout's own is read. */
export const sessionWritten = async (held: TurnLedger | null, row: TaskRow, repo: string): Promise<boolean> => {
  const ledger = held ?? (row.worktree === null ? null : turnLedger({ path: row.worktree, branch: row.branch ?? '', repo }));
  return ledger === null || (await ledger.turns()).length > 0;
};

/** What `restRoom` moves of a room `rooms.ts` holds: where it is between its program and the pane, and its program. */
type Resting = { phase: 'open' | 'resuming' | 'ended' | 'closing'; readonly lease: { readonly worker: { readonly close: () => Promise<void> } } | null; /** Its pauses, and the count its last start was asked on. */ readonly rests?: number; readonly due?: number };

/** `/pause` on a room, the row menu's `close its CLI · resume later` (2026-10-05): its CLI ends and the room is closed,
 *  said by `said` — its session kept, so opening it again takes it up where it was. The end is heard while `closing`,
 *  or once the room is closed: either way it is yours, never a death to come back from (`rooms.ts ended`). A start asked for
 *  since then has the room: its row and its phase are that start's. */
export const restRoom = async <H extends Resting>(h: H | undefined, taskId: string, said: (h: H) => void, close?: (h: H) => Promise<void>): Promise<Result<string, string>> => {
  if (h === undefined) return err(`#${taskId} is not an agent here`);
  if (h.phase === 'ended') return err(`#${taskId}'s CLI is not open`);
  h.phase = 'closing';
  const ended = await tryCatch(() => close === undefined ? h.lease?.worker.close() ?? Promise.resolve() : close(h));
  if (!ended.ok) return err(cleanupHold(ended.error));
  if (h.rests !== undefined && h.due === h.rests) return ok(`#${taskId}'s CLI was closed, and is starting again as you asked since`);
  h.phase = 'ended';
  said(h);
  return ok(`#${taskId}'s CLI is closed — opening the room again takes it up where it was`);
};

/** Said of a room paused in its first opening. */
export const STILL_OPENING = 'still opening — its CLI is closed as soon as it is open';

/** What `ledgerOf` reads of a room `rooms.ts` holds. */
type Holding = { readonly ledger: TurnLedger | null; readonly lease: { readonly worktree: Room } | null; readonly state: RoomState; readonly adapter: AdapterId; readonly rests: number };

/** A room's turn ledger, with what the commands on it need — the room named, or, named by '', the one room open — or why
 *  there is none. */
export const ledgerOf = (held: ReadonlyMap<string, Holding>, taskId: string, reopens: string): Result<Ledgered, string> => {
  const id = taskId !== '' || held.size !== 1 ? taskId : ([...held.keys()][0] ?? '');
  const h = held.get(id);
  if (h === undefined) return err(id === '' ? `which agent? — ${String(held.size)} are open` : `#${id} is not an agent here`);
  if (h.ledger === null || h.lease === null) return err(`agent #${id} is not open — ${reopens} opens it again`);
  return ok({ id, ledger: h.ledger, state: h.state, room: h.lease.worktree, adapter: h.adapter, rests: h.rests });
};

/** The states a room is mid-turn in — starting its program, working, or waiting on you inside its turn: an update waits
 *  for each to end before the daemon restarts (task row 128). */
const AT_WORK: ReadonlySet<RoomState> = new Set<RoomState>(['starting', 'working', 'needs you']);
export const atWork = (rooms: ReadonlyMap<string, { readonly state: RoomState }>): boolean => [...rooms.values()].some((h) => AT_WORK.has(h.state));

export type Rooms = {
  /** A room on this CLI: its task id, or why none opened (the CLI missing or too old, no checkout). */
  readonly open: (cli: AdapterId, how?: RoomOpen) => Promise<Result<string, string>>;
  /** The CLIs a room can open on here, as their own checks last said (`rooms.ts`), for the `+` form. */
  readonly clis: () => readonly RoomCliOffer[];
  /** Whether a room is the user's own work: `/again` on another sender's opens no room of the user's. */
  readonly traced: (taskId: string) => boolean;
  /** A room's turn ledger, with what the commands on it need; '' is the one room open. */
  readonly ledger: (taskId: string) => Result<Ledgered, string>;
  readonly has: (taskId: string) => boolean;
  /** Whether a room is in its first opening, which a pause waits for. */
  readonly opening: (taskId: string) => boolean;
  /** What a room's CLI last said it has left (task row 115), for the board; undefined where it has said nothing. */
  readonly meter: (taskId: string) => Meter | undefined; readonly tab: (taskId: string) => ReturnType<typeof tabOf>;
  /** Whether a room is mid-turn (`atWork`): what an update waits on. */
  readonly atWork: () => boolean;
  /** Its rooms whose program runs or is opening: what a stop would close (`held-work.ts`). */
  readonly holding: () => readonly HeldHere[];
  readonly screen: (taskId: string) => Result<WorkerScreen, string>;
  /** `^A a`: a room whose program runs is there already; one whose program ended opens again on its session. Back
   *  after `AWAY_MS`, what happened while you were away is said (`room.away`). */
  readonly attach: (taskId: string) => Result<string, string>;
  /** `^Q`: you left the room; it runs on. */
  readonly left: (taskId: string) => Result<string, string>;
  /** `/tell <room> [words]` (the baton): a room at rest takes your words — or Briefy's brief, with none — as its next
   *  prompt, its CLI reopened on its session; one driver at a time, so a room at work is refused. */
  readonly tell: (taskId: string, words: string) => Result<string, string>;
  /** What the room last heard you ask, every time, and what its CLI said it did last. */
  readonly said: (taskId: string) => { readonly asked: readonly string[]; readonly claimed: string } | null;
  /** `/pause`, the row menu's `close its CLI · resume later`: the room's CLI ends and the room is `closed`, its session
   *  kept — opening it again takes it up where it was. The gentle close; `/kill` is the one for good. */
  readonly rest: (taskId: string) => Promise<Result<string, string>>;
  /** A switch, in place (task row 113): the room's program again in its own checkout, under its own number and tab — on
   *  another CLI, which begins a session of its own on the hand-over, or on its own CLI's session taken up on another
   *  model. A CLI that cannot open here leaves the room as it was. */
  readonly carry: (taskId: string, to: Carry) => Promise<Result<Carried, string>>;
  /** `/kill`: the room's program ends; its checkout and branch stay for `/diff`, `/merge` and `/pr`. */
  readonly close: (taskId: string, why: string, by: StopBy) => Promise<Result<string, string>>;
  /** The boot: every room this repo's board names comes back on its session. */
  readonly revive: () => Promise<void>;
  /** The daemon is going: its rooms' programs go with it and come back at the next boot, not now. */
  readonly shut: () => void;
  /** `/done`: the room's work checked and read by another model, then the ready card (`room-done.ts`). No id is the
   *  one room open. */
  readonly done: (taskId: string, off?: Off) => Promise<Result<string, string>>;
  /** `/room race <cli> <cli> <prompt>`: two rooms on one prompt, the evidence picks the winner (`room-race.ts`). */
  readonly race: (clis: readonly AdapterId[], prompt: string, asPerson?: AsPerson) => Promise<Result<string, string>>;
  /** `/room login <cli>`: a long-lived login for that CLI's rooms, kept sealed. */
  readonly login: (cli: AdapterId) => Promise<Result<string, string>>;
  /** The `+` form's offers, each with where its rooms stand on a login (sign in on the fly, `room-login.ts roomWay`). */
  readonly ways: (/** As at `gate`. */ by?: AsPerson | string) => Promise<readonly RoomCliOffer[]>;
  /** A room's opening, gated: a key the form typed kept, then null where it opens, or the way it waits on. */
  readonly gate: (cli: AdapterId, key: string | undefined, /** The person who opens it, or the tab it is to take. */ by?: AsPerson | string) => Promise<Result<RoomWay | null, string>>;
  /** An opening from a client with no terminal to hand a login to: its CLI signs in from a card where it can, the room
   *  opening on its own once it has (`then`) — always a refusal now, saying how (`room-login.ts`). */
  readonly device: (cli: AdapterId, way: RoomWay, then: Opens) => Promise<Result<string, string>>;
  /** You signed in for a room whose CLI showed its login screen: its program again on its session, on the login. */
  readonly signedIn: (taskId: string) => Promise<Result<string, string>>;
  /** What a room of this CLI says as it opens where it will ask you to sign in, or nothing (`room-login.ts`). */
  readonly signIn: (cli: AdapterId, /** As at `gate`. */ by?: AsPerson | string) => Promise<string>;
};

