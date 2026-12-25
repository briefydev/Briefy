// Rooms (rooms P1b, task row 4; the reference's "phases, revised"): you drive your own agent CLI on its real terminal,
// in a worktree of its own inside the jail — and done means checked and reviewed. This holds every room this repo has
// open: it opens one (a task row, a checkout, the CLI on a session the room owns), says on the row what the room is
// doing (`room-signals.ts`), keeps it running while you come and go — `^Q` leaves it, `^A a` comes back to the screen
// as it stands — and brings it back on its session when its program dies under it or the daemon restarts:
// "resuming", then the room, or "failed to resume" with `^A a` to try again (Superset's pattern, the reference's
// B10). A program you closed yourself is not a death: the room is `closed` — every surface says so — and waits for
// your `^A a`, your words, or `/done`; a daemon restart keeps it closed (the owner, 2026-10-01).
import { cleanupHold } from '../workers/cleanup.js'; import { randomUUID } from 'node:crypto'; import { err, ok, tryCatch, type Result } from '../core/result.js'; import { joined, type AskedRun } from '../core/serialize.js';
import { taskIn, type TaskRow } from '../memory/store.js';
import { asAdapterId, type AdapterId, type RoomCli, type RoomDoor, type RoomNews, type WorkerAdapter } from '../workers/adapter.js'; import { roomPermit } from './room-permit.js'; import { onceCopied, opensOn } from '../workers/own-chats.js'; import { homeOf } from '../workers/room-homes.js';
import type { Leased, Pool } from '../workers/pool.js';
import { followHead } from '../workers/head.js'; import { roomScreen } from '../workers/room-screen.js';
import { readingLine, type RoomState } from '../workers/room-signals.js';
import { CLOSED_ROW, RESUMING_ROW, roomHead } from '../core/words.js';
import { fileRoomTask, type Checked, type DoneDeps } from './room-done.js';
import { roomVerdicts } from './room-verdict.js';
import { createRoomRace, repoHead } from './room-race.js';
import { sweepLedgers, turnLedger, type TurnLedger } from './room-ledger.js';
import { briefOf, cameBack, tellRoom } from './room-away.js';
import { roomQuiet, type Quiet } from './room-checks.js';
import { roomKey, roomLogins, roomPays, roomRefused } from './room-login.js';
import { createRoomMarks } from './room-study.js';
import { roomRefusals, type RefusalDeps } from './room-quota.js';
import { leasedCredit } from './credit.js';
import { identify } from './identity.js';
import { dropEmpty, named, namesRoom, roomCut, titleOf } from './room-branch.js';
import { carriedLanding, sayLanding, toldOf } from './lands-on.js';
import { askReady, atWork, chosen, metered, ownNews, reviveAll, firstClaim, firstSpawn, ledgerOf, offerOf, restRoom, roomStarted, roomOpened, rowLineOf, sessionWritten, unavailableRoom, type Carried, type OwnNews, type RoomCliOffer, type RoomOpen, type Rooms } from './rooms-api.js';
import { carriedOn, carriedTo, firstOf, retuneOf, saying, sayUnread, setAside, targetFor, tunedTo, withWords, type Reopening, type Target } from './room-carry.js';
import { board, moveTask, rowSaved } from './task-row.js'; import { roomsHeld } from './held-work.js';

// The rooms' own API (`Rooms`, `Ledgered`, `RoomOpen`) is in `rooms-api.ts`: split out when this file reached its three
// hundred lines (2026-10-01).
export type { Ledgered, Rooms } from './rooms-api.js';

export type RoomsOptions = Omit<DoneDeps, 'say'> & { readonly pool: Pool; readonly adapters: readonly WorkerAdapter[]; /** Whether a room is the user's own work (`memory/work-origin.ts`). */ readonly traced: (taskId: string) => boolean; /** What a room out of quota reads and records (task row 52, `room-quota.ts`). */ readonly quota: RefusalDeps['quota'] };

/** Where a room is between its program and the pane. */
type Phase = 'open' | 'resuming' | 'ended' | 'closing';
/** `state`: the room's last reading; `checked`: its `/done` that waits on a review; `follow`: its branch kept on its
 *  commits, as a worker's is (`head.ts`); `ledger`: its checkout kept at every prompt and every turn's end; `seenAt`:
 *  when you last came to it or left it, 0 before either; `line`: its reading as its row says it; `quiet`: its checks
 *  after each turn (`room-checks.ts`). */
type Held = { lease: Leased | null; adapter: AdapterId; door: RoomDoor; phase: Phase; resumes: number; since: number; readonly asked: string[]; claimed: string; /** What its CLI said at this turn's end, '' until it says it: the turn ledger keeps it (task row 113). */ said: string; /** The programs started for it so far: the last is the one it holds (task row 113). */ spawns: number; state: RoomState; checked: Checked | null; follow: { readonly stop: () => Promise<void> } | null; ledger: TurnLedger | null; seenAt: number; line: string; quiet: Quiet | null; /** Text for its next program went with a start that was given up. */ lost?: boolean; /** Its CLI showed its own login screen since it last opened or was asked anything (`room-signed-out.ts`). */ out?: boolean; /** What its CLI last said it has left (task row 115) — what the board hands a client that connects later. */ meter?: Extract<RoomNews, { kind: 'meter' }>['meter'] | undefined; /** What its program was last told of where its work lands (task row 123): its next prompt tells it again where that changed. */ told?: string | undefined; /** What its home was made ready without (`RoomNews` `setup`): kept on its row while its program runs. */ setup?: string | undefined; /** Its first opening, until that is over. */ opening?: Promise<unknown> | undefined; /** Its program is to start again once it is open. */ moves?: boolean; again?: (asked: Reopening) => Promise<Result<Carried, string>> };

const RETURN = '^A a', LOST = 'the text sent to it was not delivered', restedRow = (h: Held): string => `its CLI was closed by you — ${h.lost === true ? `${LOST} — ` : ''}${RETURN} opens it again on its session`;

export const createRooms = (o: RoomsOptions): Rooms => {
  const held = new Map<string, Held>();
  const marks = createRoomMarks(o.bus);
  let shutting = false;
  const rowOf = (taskId: string): TaskRow | undefined => taskIn(o.store, taskId);
  /** One line on the row, said to both readers: the board seeds the next client, the bus reaches the open one. A
   *  closed room's lines all start `closed`, whoever says them — its checks, `/done`, a draft's answer. */
  const say = (taskId: string, line: string): void => {
    const said = held.get(taskId)?.state === 'closed' && roomHead(line) !== CLOSED_ROW ? `${CLOSED_ROW} · ${line}` : line;
    o.store.updateTask(taskId, { lastAction: said });
    o.bus.emit({ type: 'task.alert', taskId, kind: 'room', detail: said });
  };
  const doorOf = (cli: string): RoomDoor | undefined => o.adapters.find((a) => a.capability.id === cli)?.room;
  /** Which CLIs can open a room here, as their own check last said (on the path, new enough): asked once, in the
   *  background, and again at every open — so the `+` form offers what will open without running every CLI's
   *  `--version` on each press (2026-10-01). Not asked yet is offered; its open says why if it cannot. Asked at the
   *  first offer, not at boot: every boot ran each CLI on the PATH, a test's too (Gemini's node, 8 GB heap, 2026-10-15). */
  let ready: Map<string, boolean> | null = null;
  const readyOf = (): Map<string, boolean> => (ready ??= askReady(o.adapters));
  /** The key this CLI's rooms open on (`room-login.ts roomKey`): yours for its agents, else your own API key Briefy holds. */
  const tokenOf = (cli: AdapterId): string | null => roomKey(o.store, doorOf(cli), cli);

  /** A room's news. A prompt is answered once its checkout is kept; a turn's end — a stop, a failure, the interrupt
   *  only the title shows, the program's own end — keeps the checkout as the turn left it. Only the program it holds
   *  speaks for it: one let go for a switch or a reopen says its last words after (its session ending), and they are
   *  not the room's — its row read `unknown · its session ended` mid-switch (task row 113). */
  const heard =
    (taskId: string, spawn = 0) =>
    (news: RoomNews): Promise<string | undefined> | undefined => {
      const h = held.get(taskId);
      return h !== undefined && spawn !== h.spawns ? undefined : roomNews(taskId, h, news);
    };
  const roomNews = (taskId: string, h: Held | undefined, news: RoomNews): Promise<string | undefined> | undefined => {
    for (const hear of hearers) hear(taskId, h?.adapter, news);
    // Its checkout kept and — where this prompt names it — its branch named, before the turn; then what it has yet to be
    // told of where its work lands goes with the prompt (task row 123).
    if (news.kind === 'asked') return Promise.all([asked(taskId, news.prompt), keptBefore(taskId, news.prompt)]).then(() => toldOf(h, rowOf(taskId)));
    if (news.kind === 'reading') reading(taskId, h, news);
    else if (news.kind === 'session') o.store.updateTask(taskId, { room: news.id });
    else if (ownNews(news)) ownWord(taskId, h, news);
    else if (news.kind === 'move') moved(taskId, h);
    else if (news.kind === 'setup') setUp(taskId, h, news.said);
    else if (news.kind === 'exit') {
      keptAfter(taskId);
      void ended(taskId, news);
    }
    return undefined;
  };

  /** Idle on a holder of an older protocol (scale step 3, `workers/keeper-move.ts`): closed there and opened again on its
   *  session in this daemon's holder — its end there is ours, not a death. One whose task goes on in the sandbox moves the same way, once it is open. */
  const moved = (taskId: string, h: Held | undefined): void => { if (h === undefined || h.phase === 'ended') return; h.moves = true; if (h.phase === 'open') void reopen(taskId, undefined, { ours: true }); };

  /** The room's reading on its row, and at a turn's end its checkout kept as the turn left it. Between programs no key
   *  reaches it (`workers/room-screen.ts`), so what its new program says waits for the room to open (`leased`): said at
   *  once, "resumed — your turn" came while Briefy still wrote where its work lands, and a key typed on it was lost
   *  (2026-10-13: 8 runs in 20 of its test, four at once). */
  const reading = (taskId: string, h: Held | undefined, news: Extract<RoomNews, { kind: 'reading' }>): void => {
    // A hook that lands late, or the stillness clock of a program that is gone, says nothing about a room that ended.
    if (h?.phase === 'ended') return;
    if (h !== undefined) Object.assign(h, { state: news.state, line: readingLine(news) });
    if (news.state === 'idle') keptAfter(taskId);
    if (h === undefined || h.phase === 'open') shown(taskId, news.state, h === undefined ? readingLine(news) : rowLineOf(h));
  };

  /** What its home was made ready without, kept on its row while its program runs (`rowLineOf`). */
  const setUp = (taskId: string, h: Held | undefined, said: string): void => { say(taskId, h === undefined ? said : rowLineOf(Object.assign(h, { setup: said }))); };

  /** A room's reading where you see it: its mark (the race, the study) and its row. */
  const shown = (taskId: string, state: RoomState, line: string): void => { marks.state(taskId, state); say(taskId, line); };

  /** What its CLI said of itself: what it did at a turn's end, the claim `/done` holds; that it is on its own login
   *  screen — the row says so, and the bar offers the sign-in every room uses (`ui/status.ts`); or the model you chose
   *  inside it, which its row and the bar follow (`rooms-api.ts chosen`); or what it has left (`rooms-api.ts metered`). */
  const ownWord = (taskId: string, h: Held | undefined, news: OwnNews): void => {
    if (news.kind === 'meter') metered(o, { taskId, workerId: h?.lease?.worker.id }, news.meter, h);
    else if (news.kind === 'model') chosen(o, { taskId, workerId: h?.lease?.worker.id }, news);
    else if (h === undefined) return;
    // Heard after its turn's end was kept, the word is kept with that end still (`room-ledger.ts` `said`).
    else if (news.kind === 'claimed') void Object.assign(h, { claimed: news.text, said: news.text }).ledger?.said(news.text);
    else {
      h.out = true;
      say(taskId, rowLineOf(h));
    }
  };

  /** The room's checkout kept before a prompt's turn touches it — what the prompt's hook waits on — or as a turn left
   *  it, and that turn checked. */
  const keptBefore = (taskId: string, prompt: string): Promise<void> | undefined => {
    const h = held.get(taskId);
    h?.quiet?.began();
    return h?.ledger?.asked(prompt);
  };
  const keptAfter = (taskId: string): void => {
    const h = held.get(taskId);
    void h?.ledger?.ended(() => h.said).then((t) => {
      if (t !== null) h.quiet?.after(t);
    });
  };

  /** Your first prompt that asks for something names the room: the board, the review and a PR read what you asked, not
   *  "room" — and not a `hi` (task row 66: six of the owner's sixteen rooms were titled by a greeting). A prompt after
   *  `/done` is the work going on: the room runs again, and a ready card still up is about work that has moved. */
  const asked = (taskId: string, prompt: string): Promise<void> | undefined => {
    const h = held.get(taskId);
    if (h !== undefined) {
      h.out = false;
      h.said = '';
      h.asked.push(prompt);
      // A prompt is the room at work: a death after it is a crash worth coming back from once more.
      h.resumes = 0;
    }
    race.asked(taskId);
    const row = rowOf(taskId);
    if (h !== undefined && row?.state === 'done') working(taskId, h, row);
    const first = prompt.split('\n')[0]?.trim() ?? '';
    // Its branch with it, named after the work (task row 92, `room-branch.ts`).
    // Waited on by the prompt's hook (task row 123), so a rename that fails is said on the row and never holds the turn.
    return row !== undefined && namesRoom(row.brief, first) ? named({ ...o, still: () => held.get(taskId) === h }, taskId, h, first).catch((e: unknown) => { say(taskId, `its branch was not renamed: ${e instanceof Error ? e.message : String(e)}`); }) : undefined;
  };

  /** The room at work again after its `/done`. */
  const working = (taskId: string, h: Held, row: TaskRow): void => {
    h.checked = null;
    o.asker.withdraw(taskId);
    if (!board(o, taskId, { state: 'running', fromStates: ['done'] }).ok) return;
    if (h.lease !== null) roomStarted(o.bus, { taskId, lease: h.lease, row });
  };

  /** The program is gone. Closed by you — `/exit`, ^C twice — the room is closed and waits for you. Died, it comes
   *  back once; dead again before you asked it anything, it is closed with why: a count, not a clock, so a CLI that
   *  dies a while after every start cannot loop (the review, 2026-10-01). */
  const ended = async (taskId: string, exit: Extract<RoomNews, { kind: 'exit' }>): Promise<void> => {
    const h = held.get(taskId);
    // A close of yours (`rest`) is said already: the end it asked for is no death.
    if (h === undefined || h.phase === 'closing' || h.moves === true || shutting || (h.phase === 'ended' && h.state === 'closed')) return;
    h.phase = 'ended';
    if (exit.code === 0) closed(taskId, h, `its CLI was closed — ${RETURN} opens it again on its session`);
    else if (h.resumes > 0) closed(taskId, h, `failed to resume: ${exit.said === '' ? `exit ${String(exit.code)}` : exit.said} — ${RETURN} tries again`);
    else await reopen(taskId);
  };

  /** The room is closed: said on its row, heard by a race it is in (a closed room is at rest), kept by a restart. */
  const closed = (taskId: string, h: Held, why: string): void => {
    h.state = 'closed';
    h.line = CLOSED_ROW;
    marks.state(taskId, 'closed');
    say(taskId, why);
  };

  /** A lease the room now holds: its branch follows its commits from here, as a worker's does. */
  const leased = async (taskId: string, h: Held, l: Leased): Promise<void> => {
    await h.follow?.stop();
    h.lease = l;
    // A program started now has been told nothing; its branch, and where it lands, said where it reads them.
    h.told = undefined;
    await sayLanding(o, taskId, l.worktree);
    h.follow = followHead(l.worktree);
    h.ledger ??= turnLedger(l.worktree);
    h.quiet ??= roomQuiet({ taskId, asker: o.asker, lease: () => h.lease, base: () => rowOf(taskId)?.base ?? l.worktree.base, resting: () => h.state === 'idle' && h.phase === 'open', closed: () => h.state === 'closed', told: () => { say(taskId, rowLineOf(h)); }, say: (line) => { say(taskId, line); } });
    h.phase = 'open';
    // What its program said while it opened, said now that it takes your keys (`reading`).
    if (h.state !== 'starting' && h.state !== 'closed') shown(taskId, h.state, rowLineOf(h)); if (h.moves === true) moved(taskId, h);
  };

  /** The room let go: its program, the follow of its branch, and its hold. The checkout and the branch stay. */
  const letGo = async (taskId: string, h: Held): Promise<void> => {
    h.phase = 'closing';
    await h.follow?.stop();
    if (h.lease !== null) await o.pool.park(h.lease);
    held.delete(taskId); o.pool.left.letBe(taskId);
  };

  /** Said on the row, and left to `^A a`. */
  const failed = (taskId: string, h: Held, why: string, text?: string): Result<never, string> => {
    Object.assign(h, { phase: 'ended', moves: false });
    closed(taskId, h, `failed to resume: ${why} — ${text === undefined ? '' : `${LOST} — `}${RETURN} tries again`);
    return err(why);
  };

  /** Text of a start that was given up, said on the row: not after a close, which says its own, and before or after the line of a pause. */
  const unsent = (taskId: string, h: Held, text: string | undefined): void => { if (text === undefined || held.get(taskId) !== h) return; h.lost = true; say(taskId, h.state === 'closed' ? restedRow(h) : LOST); };

  /** The room again, on the session it owns, in the checkout it had — its CLI checked again first, as at every open.
   *  `first`: words it takes as its next prompt (`/tell`); its program still running then goes first, and that end is
   *  no death — as it is no death where you signed in for it (`ours`). That end is heard while the room is still
   *  `closing`, never after it is open again: the pty says the end (`ended` reads the phase before any await) before its
   *  kill resolves (`workers/pty.ts kill`), so `relaunch` goes on only once the end has been heard and set aside. A switch
   *  (`to`, task row 113) comes with its CLI checked already. */
  const reopen = (taskId: string, first?: string, r: Omit<Reopening, 'first'> = {}): Promise<Result<Carried, string>> => {
    const h = held.get(taskId);
    if (h?.opening !== undefined) return h.opening.then(() => reopen(taskId, first, r));
    return h === undefined ? Promise.resolve(err(`#${taskId} is not an agent here`)) : (h.again ??= joined((asked) => o.pool.left.start(taskId, () => restart(taskId, h, asked)), withWords))({ ...r, first });
  };
  const restart = async (taskId: string, h: Held, asked: AskedRun<Reopening>): Promise<Result<Carried, string>> => {
    const row = rowOf(taskId), { first, ...r } = asked.now();
    if (held.get(taskId) !== h || row === undefined) return err(`#${taskId} is not an agent here`);
    restarting(taskId, h, { first, ours: r.ours === true || first !== undefined, line: r.to?.line });
    const checked = r.to === undefined ? await h.door.ready() : ok(r.to.cli);
    if (held.get(taskId) !== h) return err(`#${taskId} was closed while it opened`);
    if (!checked.ok) return failed(taskId, h, checked.error, asked.now().first); const before = h.lease, resumed = await tryCatch(() => relaunch(taskId, h, { row, cli: checked.value, asked, to: r.to })); return resumed.ok ? resumed.value : failed(taskId, h, cleanupHold(resumed.error), h.lease === before ? asked.now().first : undefined);
  };

  /** The room's program again, in the checkout it had, at the size its pane had — never a terminal's default 78×40 — on
   *  its own session, or on the CLI and model a switch chose (`room-carry.ts`). */
  const relaunch = async (taskId: string, h: Held, r: { readonly row: TaskRow; readonly cli: RoomCli; readonly asked: AskedRun<Reopening>; readonly to: Target | undefined }): Promise<Result<Carried, string>> => {
    const size = h.lease?.worker.screen?.size, spawn = (h.spawns += 1);
    // What the last program had left, or its home lacked, is not the next one's: a switch may hand the room on.
    Object.assign(h, { meter: undefined, setup: undefined, moves: false });
    // The ended worker is let go and its checkout kept: the claim below finds it (`pool.ts checkoutFor`).
    const aside = await setAside(o.pool, { taskId, lease: h.lease, held: () => held.get(taskId) === h, ready: async () => { const session = await carriedTo(o, { taskId, session: r.row.room }, h, r.to); return { session, resume: session === r.row.room && (await sessionWritten(h.ledger, r.row, o.repo)) }; } });
    if (!aside.ok) { unsent(taskId, h, r.asked.now().first); return aside; }
    // Taken here: words that come after wait for the reopening after this one.
    const got = await o.pool.acquire({ adapter: h.adapter, taskId, mode: 'implement', branch: r.row.branch ?? '', brief: r.row.brief, fresh: false, ...tunedTo(r.to), room: { door: h.door, spawn: { ...aside.value, cli: r.cli, told: heard(taskId, spawn), permit: roomPermit(o, taskId, () => h.lease?.worker.id ?? `#${taskId}`), token: tokenOf(h.adapter), ...saying(r.asked.takes().first), ...retuneOf(r.to) } } });
    if (!got.ok) return failed(taskId, h, got.error, r.asked.now().first);
    // `/kill` while it opened: the room is nobody's now, and a CLI started for it would run on unseen in its checkout.
    if (held.get(taskId) !== h) {
      await o.pool.park(got.value);
      return err(`#${taskId} was closed while it opened`);
    }
    h.out = false; await leased(taskId, h, got.value);
    if (size !== undefined) got.value.worker.screen?.resize(size);
    const { first } = r.asked.now(), carried = await carriedOn(o, got.value, { row: r.row, to: r.to, first }); sayUnread(got.value, first, (line) => { say(taskId, line); }); return ok(carried);
  };

  /** A room about to open again: after its program died, "Resuming…"; told words, the words — and its program's end,
   *  which is ours, as it is when you signed in for it (`signedIn`). */
  const restarting = (taskId: string, h: Held, r: { readonly first: string | undefined; readonly ours: boolean; readonly line?: string | undefined }): void => {
    const { first } = r;
    h.phase = r.ours ? 'closing' : 'resuming';
    if (!r.ours) h.resumes += 1;
    h.since = Date.now();
    h.state = 'starting'; h.lost = false;
    say(taskId, r.line ?? (first === undefined ? RESUMING_ROW : `told: ${first.split('\n')[0] ?? ''}`));
  };

  /** Told words — or, with none, Briefy's brief (`room-away.ts briefOf`) — the room's CLI takes up its session on them. */
  const told = async (taskId: string, h: Held, words: string): Promise<void> => {
    const brief = words !== '' ? words : briefOf((await h.ledger?.turns()) ?? [], h.quiet?.failing() ?? '');
    if (brief === '') say(taskId, 'nothing to tell it — no ask of yours yet and no check failing: /tell <agent> <words>');
    else await reopen(taskId, brief);
  };

  /** A room the daemon's restart cut short, back on its session — or its row says why it cannot be. */
  const revived = async (row: TaskRow): Promise<void> => {
    const adapter = asAdapterId(row.adapter ?? '');
    const door = adapter === null ? undefined : doorOf(adapter);
    if (adapter === null || door === undefined) {
      say(row.id, unavailableRoom(row));
      return;
    }
    const shut = roomHead(row.lastAction) === CLOSED_ROW;
    held.set(row.id, { lease: null, adapter, door, phase: 'ended', resumes: 0, since: Date.now(), asked: [], claimed: '', said: '', spawns: 0, state: shut ? 'closed' : 'starting', checked: null, follow: null, ledger: null, seenAt: 0, line: shut ? CLOSED_ROW : '', quiet: null });
    // A room you closed stays closed across the restart, and one past `/done` stays as `/done` left it. Both are rooms
    // still — `^A a`, your words, `/done` and `/kill` reach them — and only an open one comes back by itself.
    if (!shut && row.state === 'running') await reopen(row.id);
  };

  const open = async (cli: AdapterId, how?: RoomOpen): Promise<Result<string, string>> => {
    const door = doorOf(cli);
    if (door === undefined) return err(`${cli} cannot be driven here yet — Briefy cannot open it on this machine`);
    const refused = roomRefused(o, door, cli);
    if (refused !== null) return err(refused);
    void sweepLedgers(o.repo);
    const checked = await door.ready();
    ready?.set(cli, checked.ok);
    const on = await opensOn(checked, { take: door.take, repo: o.repo, how });
    if (!on.ok) return on;
    const carried = how?.of === undefined ? undefined : rowOf(how.of);
    const brief = titleOf(cli, carried);
    const filed = fileRoomTask(o, brief, carried, how);
    if (!filed.ok) return filed;
    const taskId = filed.value;
    const session = randomUUID();
    o.store.updateTask(taskId, { room: session, ...carriedLanding(carried) });
    const h: Held = { lease: null, adapter: cli, door, phase: 'resuming', resumes: 0, since: Date.now(), asked: [], claimed: '', said: '', spawns: 0, state: 'starting', checked: null, follow: null, ledger: null, seenAt: 0, line: '', quiet: null };
    held.set(taskId, h);
    const id = identify({ store: o.store, repo: o.repo }, { taskId, line: brief, mode: 'implement' }, undefined);
    // A fast CLI can send its opening prompt before acquire returns. Its hook must wait for the lease, ledger and
    // row below, or that first turn edits without a snapshot. Other startup news still reaches the room immediately.
    const started = Promise.withResolvers<undefined>(); h.opening = started.promise;
    try {
      const got = await onceCopied(on.value.chat, { home: homeOf(taskId), session }, async () => o.pool.acquire({ adapter: cli, taskId, mode: 'implement', ...roomCut(taskId, brief), brief, fresh: true, ...firstClaim(how), commit: { brief: id.brief, ...(await leasedCredit(o, taskId)) }, room: { door, spawn: { session, resume: false, cli: on.value.cli, told: (news) => news.kind === 'asked' ? started.promise.then(() => held.get(taskId) === h ? heard(taskId)(news) : undefined) : heard(taskId)(news), permit: roomPermit(o, taskId, () => h.lease?.worker.id ?? `#${taskId}`), token: tokenOf(cli), ...firstSpawn(how) } } }));
      if (!got.ok) {
        held.delete(taskId);
        const message = `${cli} did not open: ${got.error}`;
        return rowSaved(o.bus, taskId, moveTask(o, taskId, { state: 'failed', fromStates: ['queued'], summary: message }, { type: 'task.failed', message })) ? err(got.error) : err('could not save work state');
      }
      await leased(taskId, h, got.value);
      await roomOpened(o, { taskId, lease: got.value, row: id, cli: on.value.cli });
      return ok(taskId);
    } finally {
      h.opening = undefined; started.resolve(undefined);
    }
  };

  /** The CLIs a room opens on here, and what each can be started on (`rooms-api.ts offerOf`). */
  const clis = (): readonly RoomCliOffer[] => o.adapters.filter((a) => a.room !== undefined && readyOf().get(a.capability.id) !== false).map((a) => ({ ...offerOf(a), paid: roomPays(o.store, a.room, a.capability.id) }));

  const verdicts = roomVerdicts({ d: { ...o, say }, bus: o.bus, rooms: held, rowOf, letGo: (taskId) => { const h = held.get(taskId); return h === undefined ? Promise.resolve() : letGo(taskId, h); }, raced: (taskId, v) => race.judged(taskId, v) });
  const race = createRoomRace({ bus: o.bus, base: () => repoHead(o.repo), open, done: verdicts.done, card: verdicts.card, say, pick: (text, options) => o.asker.ask(text, options, { dialTakes: true }) });
  // A room out of quota is offered to another CLI through the hand-over `/switch` makes, on these same rooms.
  // A room's news, as its quota hears it.
  const hearers = [roomRefusals({ ...o, say, doorOf, rooms: () => self })];

  const self: Rooms = {
    open,
    clis,
    has: (taskId) => held.has(taskId), traced: o.traced,
    meter: (taskId) => held.get(taskId)?.meter,
    atWork: () => atWork(held), holding: () => roomsHeld(held),
    ledger: (taskId) => ledgerOf(held, taskId, RETURN),
    screen: (taskId) => roomScreen(held.get(taskId), taskId, () => { marks.typed(taskId); }),
    attach: (taskId) => {
      const h = held.get(taskId);
      if (h === undefined) return err(`#${taskId} is not an agent`);
      if (h.phase === 'ended') void reopen(taskId);
      cameBack(h, { reading: rowOf(taskId)?.lastAction ?? '', said: (lines) => { o.bus.emit({ type: 'room.away', taskId, lines: [...lines] }); } });
      return ok('');
    },
    left: (taskId) => {
      const h = held.get(taskId);
      if (h !== undefined) h.seenAt = Date.now();
      return ok('');
    },
    tell: (taskId, words) => tellRoom(held.get(taskId), taskId, words, (h) => void told(taskId, h, words.trim())),
    said: (taskId) => {
      const h = held.get(taskId);
      return h === undefined ? null : { asked: h.asked, claimed: h.claimed };
    },
    close: async (taskId, why) => {
      const h = held.get(taskId);
      if (h === undefined) return err(`#${taskId} is not an agent`);
      const ended = await tryCatch(() => letGo(taskId, h)); if (!ended.ok) { const reason = cleanupHold(ended.error); say(taskId, reason); return err(reason); }
      const said = `killed by you: ${why}`;
      if (!rowSaved(o.bus, taskId, moveTask(o, taskId, { state: 'failed', fromStates: ['queued', 'running', 'done'], summary: said, lastAction: '' }, { type: 'task.failed', message: said }))) return err('could not save closed room state');
      const row = rowOf(taskId);
      return ok(`agent #${taskId} is closed — ${row !== undefined && (await dropEmpty(o, row)) ? 'it changed nothing, so its checkout and branch are gone' : 'its checkout and branch stay'}`);
    },
    // A switch (task row 113): the CLI it goes to checked while the one before still runs — one that cannot open here
    // leaves the room as it was — and a ready card about work that moves on taken down.
    carry: async (taskId, to) => {
      const target = await targetFor({ ...o, doorOf }, { taskId, h: held.get(taskId) }, to);
      if (!target.ok) return target;
      const h = held.get(taskId);
      if (h !== undefined && rowOf(taskId)?.state === 'done') {
        h.checked = null;
        o.asker.withdraw(taskId);
      }
      return reopen(taskId, firstOf(target.value), { ours: true, to: target.value });
    },
    rest: async (taskId) => { const result = await restRoom(held.get(taskId), taskId, (h) => { closed(taskId, h, restedRow(h)); }, (h) => { o.pool.left.letBe(taskId); return h.lease === null ? Promise.resolve() : o.pool.park(h.lease); }); if (!result.ok) say(taskId, result.error); return result; },
    revive: () => { o.pool.left.all(); return reviveAll(o.store, held, revived, (row) => dropEmpty(o, row)); },
    shut: () => {
      shutting = true;
      verdicts.close();
      race.close();
    },
    done: verdicts.done,
    race: race.start,
    ...roomLogins(o, doorOf, clis),
    // Signed in for it (the bar's `ctrl+q l`): its program again on its session, its home given the login anew.
    signedIn: (taskId) => reopen(taskId, undefined, { ours: true }),
  };
  return self;
};
