// Rooms: you drive your own agent CLI on its real terminal, in a worktree of its own inside the jail, and done means checked
// and reviewed. This holds every room this repo has open: it opens one, says on the row what it is doing (`room-signals.ts`),
// keeps it running while you come and go, and brings it back on its session when its program dies or the daemon restarts
// (`room-start.ts`). A program you closed yourself is not a death: the room is `closed` and waits for your `^A a`, your words,
// or `/done`, whatever was starting as you closed it; a daemon restart keeps it closed.
import { cleanupHold } from '../workers/cleanup.js'; import { randomUUID } from 'node:crypto'; import { err, ok, tryCatch, type Result } from '../core/result.js';
import { taskIn, type TaskRow } from '../memory/store.js';
import { asAdapterId, type AdapterId, type RoomDoor, type RoomNews, type WorkerAdapter } from '../workers/adapter.js'; import { roomPermit } from './room-permit.js'; import { onceCopied, opensOn } from '../workers/own-chats.js'; import { homeOf } from '../workers/room-homes.js';
import type { Leased, Pool } from '../workers/pool.js';
import { loginAsks, runsOpen } from '../workers/own-login.js';
import { roomScreen } from '../workers/room-screen.js';
import { readingLine, type RoomState } from '../workers/room-signals.js';
import { CLOSED_ROW, roomHead } from '../core/words.js'; import { tabOf, type TabNote } from '../core/board-row.js';
import { fileRoomTask, type Checked, type DoneDeps } from './room-done.js';
import { roomVerdicts } from './room-verdict.js';
import { createRoomRace, repoHead } from './room-race.js';
import { sweepLedgers, turnLedger, type TurnLedger } from './room-ledger.js';
import { cameBack, tellRoom } from './room-away.js';
import { roomQuiet, type Quiet } from './room-checks.js';
import { roomKey, roomLogins, roomPays, roomRefused } from './room-login.js';
import { createRoomMarks } from './room-study.js';
import { roomRefusals, type RefusalDeps } from './room-quota.js';
import { leasedCredit } from './credit.js';
import { identify } from './identity.js';
import { followed, dropEmpty, named, namesRoom, roomCut, titleOf } from './room-branch.js';
import { carriedLanding, sayLanding, toldOf } from './lands-on.js';
import { keptBase } from './diff-base.js';
import { askReady, atWork, chosen, metered, ownNews, reviveAll, firstClaim, firstSpawn, ledgerOf, offerOf, roomStarted, roomOpened, rowLineOf, unavailableRoom, type OwnNews, type RoomCliOffer, type RoomOpen, type Rooms } from './rooms-api.js';
import { closedMeanwhile, firstOf, targetFor, type Reopening } from './room-carry.js';
import { lostPart, RETURN, roomStarts, undeliver, wordsLeft } from './room-start.js';
import { board, moveTask, rowSaved } from './task-row.js'; import { roomsHeld } from './held-work.js';

export type { Ledgered, Rooms } from './rooms-api.js';

export type RoomsOptions = Omit<DoneDeps, 'say'> & { readonly pool: Pool; readonly adapters: readonly WorkerAdapter[]; /** Whether a room is the user's own work (`memory/work-origin.ts`). */ readonly traced: (taskId: string) => boolean; /** What a room out of quota reads and records (task row 52, `room-quota.ts`). */ readonly quota: RefusalDeps['quota'] };

/** Where a room is between its program and the pane. */
type Phase = 'open' | 'resuming' | 'ended' | 'closing';
type Exit = Extract<RoomNews, { kind: 'exit' }>;
const isShut = (h: Pick<Held, 'phase' | 'state'>): boolean => h.phase === 'ended' && h.state === 'closed';
/** The row of an end that no start follows by itself, with the text that it cost. One that waits for a login names that text itself. */
const endLine = (h: Held, exit: Exit): string => (exit.waits === true ? `${exit.said} · ${RETURN} opens it then` : `failed to resume: ${exit.said === '' ? `exit ${String(exit.code)}` : exit.said} — ${lostPart(h)}${RETURN} tries again`);
/** Whether its program's end is asked for: by a pause, one that waits for the opening too, or by a start that follows it. */
const ending = (h: Held): boolean => h.phase === 'closing' || h.due !== h.rests;
/** Whether a program's end is dealt with already. One that waits for a login, or that a start under way got no answer from, is not. */
const heeded = (h: Held, { fate, waits }: Exit): boolean => (ending(h) && waits !== true && (fate === undefined || h.under !== true)) || h.moves === true || isShut(h);
/** `state`: the room's last reading; `checked`: its `/done` that waits on a review; `follow`: its branch kept on its
 *  commits, as a worker's is (`head.ts`); `ledger`: its checkout kept at every prompt and every turn's end; `seenAt`:
 *  when you last came to it or left it, 0 before either; `line`: its reading as its row says it; `quiet`: its checks
 *  after each turn (`room-checks.ts`). */
export type Held = { lease: Leased | null; adapter: AdapterId; door: RoomDoor; phase: Phase; resumes: number; since: number; readonly asked: string[]; claimed: string; /** What its CLI said at this turn's end, '' until it says it: the turn ledger keeps it (task row 113). */ said: string; /** The programs started for it so far: the last is the one it holds (task row 113). */ spawns: number; state: RoomState; checked: Checked | null; follow: { readonly stop: () => Promise<void> } | null; ledger: TurnLedger | null; seenAt: number; line: string; away?: string | null; /** What its tab waits for or lacks (`core/board-row.ts`). */ tab?: TabNote | undefined; quiet: Quiet | null; /** The pauses of it so far, and the count the last start was asked on: one asked for before the last pause is given up (`room-start.ts`). */ rests: number; due: number; /** A program of a start may be up that the room does not hold yet. */ under?: boolean; /** It is being closed for good (`letGo`). */ leaves?: boolean; /** Its next prompt is the one its start gave it. */ given?: boolean; /** The user's or another sender's text that went with its last start. */ gave?: string | undefined; /** That text, where no program answered the start: on its row until its next prompt. */ undelivered?: string | undefined; /** Its CLI showed its own login screen since it last opened or was asked anything (`room-signed-out.ts`). */ out?: boolean; /** What its CLI last said it has left (task row 115) — what the board hands a client that connects later. */ meter?: Extract<RoomNews, { kind: 'meter' }>['meter'] | undefined; /** What its program was last told of where its work lands (task row 123): its next prompt tells it again where that changed. */ told?: string | undefined; /** What its home was made ready without (`RoomNews` `setup`): kept on its row while its program runs. */ setup?: string | undefined; /** Its first opening, until that is over. */ opening?: Promise<unknown> | undefined; /** Its program is to start again once it is open. */ moves?: boolean; again?: (asked: Reopening) => ReturnType<Rooms['carry']> };

export const createRooms = (o: RoomsOptions): Rooms => {
  const held = new Map<string, Held>();
  const marks = createRoomMarks(o.bus);
  let shutting = false;
  const rowOf = (taskId: string): TaskRow | undefined => taskIn(o.store, taskId);
  /** The rows a room opens from: the one it carries on (a hand-over), and the one whose turn it tries again. */
  const roomsOf = (how: RoomOpen | undefined): { readonly carried?: TaskRow | undefined; readonly tried?: TaskRow | undefined } => ({ carried: rowOf(how?.of ?? ''), tried: rowOf(how?.again ?? '') });
  /** One line on the row, said to both readers: the board seeds the next client, the bus reaches the open one. A
   *  closed room's lines all start `closed`, whoever says them — its checks, `/done`, a draft's answer. */
  const say = (taskId: string, line: string): void => {
    const h = held.get(taskId), said = h?.state === 'closed' && roomHead(line) !== CLOSED_ROW ? `${CLOSED_ROW} · ${line}` : line;
    o.store.updateTask(taskId, { lastAction: said });
    o.bus.emit({ type: 'task.alert', taskId, kind: 'room', detail: said, ...tabOf(h) });
  };
  const doorOf = (cli: string): RoomDoor | undefined => o.adapters.find((a) => a.capability.id === cli)?.room;
  /** Which CLIs can open a room here, as their own check last said (on the path, new enough): asked once, in the background at
   *  the first offer, never at boot, and again at every open. Not asked yet is offered; its open says why if it cannot. */
  let ready: Map<string, boolean> | null = null;
  const readyOf = (): Map<string, boolean> => (ready ??= askReady(o.adapters));
  /** The key this CLI's rooms open on (`room-login.ts roomKey`): yours for its agents, else your own API key Briefy holds. */
  const tokenOf = (cli: AdapterId): string | null => roomKey(o.store, doorOf(cli), cli);

  /** A room's news. A prompt is answered once its checkout is kept; a turn's end — a stop, a failure, the interrupt
   *  only the title shows, the program's own end — keeps the checkout as the turn left it. Only the program it holds
   *  speaks for it: one let go for a switch or a reopen says its last words after, and they are not the room's. */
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
    else if (news.kind === 'setup') setUp(taskId, h, news);
    else if (news.kind === 'exit') {
      keptAfter(taskId);
      void ended(taskId, news);
    }
    return undefined;
  };

  /** Idle on a holder of an older protocol (scale step 3, `workers/keeper-move.ts`): closed there and opened again on its
   *  session in this daemon's holder — its end there is ours, not a death. One whose task goes on in the sandbox moves the same way, once it is open. A paused one starts nothing. */
  const moved = (taskId: string, h: Held | undefined): void => { if (h === undefined || h.phase === 'ended' || h.due !== h.rests) return; h.moves = true; if (h.phase === 'open') void reopen(taskId, { ours: true }); };

  /** The room's reading on its row, and at a turn's end its checkout kept as the turn left it. Between programs no key
   *  reaches it (`workers/room-screen.ts`), so what its new program says waits for the room to open (`leased`). */
  const reading = (taskId: string, h: Held | undefined, news: Extract<RoomNews, { kind: 'reading' }>): void => {
    // A hook that lands late, or the stillness clock of a program that is gone, says nothing about a room that ended.
    if (h?.phase === 'ended') return;
    if (h !== undefined) Object.assign(h, { state: news.state, line: readingLine(news), ...(news.state === 'working' ? { gave: undefined } : {}) });
    if (news.state === 'idle') keptAfter(taskId);
    if (h === undefined || h.phase === 'open') shown(taskId, news.state, h === undefined ? readingLine(news) : rowLineOf(h));
  };

  /** What its home was made ready without, kept on its row while its program runs (`rowLineOf`). */
  const setUp = (taskId: string, h: Held | undefined, { said, tab }: Extract<RoomNews, { kind: 'setup' }>): void => { say(taskId, h === undefined ? said : rowLineOf(Object.assign(h, { setup: said, tab }))); };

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
   *  "room" — and not a `hi`. A prompt after
   *  `/done` is the work going on: the room runs again, and a ready card still up is about work that has moved. */
  const asked = (taskId: string, prompt: string): Promise<void> | undefined => {
    const h = held.get(taskId);
    if (h !== undefined) {
      h.out = false;
      // The prompt its start gave it leaves the text of the one before on the row.
      Object.assign(h, { gave: undefined, undelivered: h.given === true ? h.undelivered : undefined, given: false });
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
    return row !== undefined && namesRoom(row.brief, first) ? named({ ...o, told: () => { if (h !== undefined) say(taskId, rowLineOf(h)); }, still: () => held.get(taskId) === h }, taskId, h, first).catch((e: unknown) => { say(taskId, `its branch was not renamed: ${e instanceof Error ? e.message : String(e)}`); }) : undefined;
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
   *  dies a while after every start cannot loop. */
  const ended = async (taskId: string, exit: Exit): Promise<void> => {
    const h = held.get(taskId);
    if (h === undefined) return;
    const cut = exit.fate === undefined ? undefined : undeliver(h, exit.fate);
    if (shutting && cut !== undefined) say(taskId, cut);
    // A close of yours (`rest`) is said already: the end it asked for is no death.
    if (shutting || heeded(h, exit)) return;
    h.phase = 'ended';
    if (exit.code === 0) closed(taskId, h, `its CLI was closed — ${lostPart(h)}${RETURN} opens it again on its session`);
    else if (h.resumes > 0 || exit.waits === true) closed(taskId, h, endLine(h, exit));
    else await reopen(taskId);
  };

  /** The room is closed: said on its row, heard by a race it is in (a closed room is at rest), kept by a restart. */
  const closed = (taskId: string, h: Held, why: string): void => {
    h.state = 'closed';
    h.line = CLOSED_ROW;
    marks.state(taskId, 'closed');
    say(taskId, why);
  };

  /** A lease the room now holds: its branch follows its commits from here, as a worker's does. False where its start is
   *  `over` by then: the program is closed again. */
  const leased = async (taskId: string, h: Held, l: Leased, over: () => boolean): Promise<boolean> => {
    h.lease = l;
    // A program started now has been told nothing; its branch, and where it lands, said where it reads them.
    h.told = undefined;
    if (!over()) {
      await h.follow?.stop();
      await sayLanding(o, taskId, l.worktree);
    }
    if (over()) {
      await o.pool.park(l);
      return false;
    }
    h.follow = followed(h, l.worktree, () => { say(taskId, rowLineOf(h)); });
    h.ledger ??= turnLedger(l.worktree);
    h.quiet ??= roomQuiet({
      taskId,
      asker: o.asker,
      lease: () => h.lease,
      base: () => rowOf(taskId)?.base ?? l.worktree.base,
      resting: () => h.state === 'idle' && h.phase === 'open',
      closed: () => h.state === 'closed',
      told: () => { say(taskId, rowLineOf(h)); },
      say: (line) => { say(taskId, line); },
    });
    // Its start may have failed, or its program ended, while this was made ready.
    Object.assign(h, { under: false, out: false, ...(isShut(h) ? {} : { phase: 'open' }) });
    // What its program said while it opened, said now that it takes your keys (`reading`).
    if (h.state !== 'starting' && h.state !== 'closed') shown(taskId, h.state, rowLineOf(h));
    if (h.moves === true) moved(taskId, h);
    return true;
  };

  /** The room let go: its program, the follow of its branch, and its hold. The checkout and the branch stay. */
  const letGo = async (taskId: string, h: Held): Promise<void> => {
    h.phase = 'closing';
    // A start under way is given up, also where the program cannot be stopped, and one that comes up for it does not speak
    // for the session.
    h.rests += 1;
    if (h.under === true) h.spawns += 1;
    h.leaves = true;
    try {
      await h.follow?.stop();
      if (h.lease !== null) await o.pool.park(h.lease);
      held.delete(taskId); o.pool.left.letBe(taskId);
    } finally {
      // Where its program cannot be stopped the session stays, and can be opened again.
      h.leaves = false;
    }
  };

  const { reopen, told, rest } = roomStarts({ o, held, rowOf, tokenOf, say, closed, heard, leased });

  /** A room the daemon's restart cut short, back on its session — or its row says why it cannot be. */
  const revived = async (row: TaskRow): Promise<void> => {
    const adapter = asAdapterId(row.adapter ?? '');
    const door = adapter === null ? undefined : doorOf(adapter);
    if (adapter === null || door === undefined) {
      say(row.id, unavailableRoom(row));
      return;
    }
    const shut = roomHead(row.lastAction) === CLOSED_ROW;
    held.set(row.id, { lease: null, adapter, door, phase: 'ended', resumes: 0, since: Date.now(), asked: [], claimed: '', said: '', spawns: 0, rests: 0, due: 0, state: shut ? 'closed' : 'starting', checked: null, follow: null, ledger: null, seenAt: 0, line: shut ? CLOSED_ROW : '', quiet: null });
    // A room you closed stays closed across the restart, and one past `/done` stays as `/done` left it. Both are rooms
    // still — `^A a`, your words, `/done` and `/kill` reach them — and only an open one comes back by itself.
    if (!shut && row.state === 'running') await reopen(row.id);
  };

  /** An opening that failed, said on its row. */
  const notOpened = (taskId: string, cli: AdapterId, why: string): Result<never, string> => {
    const message = `${cli} did not open: ${why}`;
    return rowSaved(o.bus, taskId, moveTask(o, taskId, { state: 'failed', fromStates: ['queued'], summary: message, lastAction: '' }, { type: 'task.failed', message })) ? err(why) : err('could not save work state');
  };

  const open = async (cli: AdapterId, how?: RoomOpen): Promise<Result<string, string>> => {
    const door = doorOf(cli);
    if (door === undefined) return err(`${cli} cannot be driven here yet — Briefy cannot open it on this machine`);
    const refused = await roomRefused(loginAsks(o, () => how?.asPerson !== undefined), door, cli);
    if (refused !== null) return err(refused);
    void sweepLedgers(o.repo);
    const checked = await door.ready();
    ready?.set(cli, checked.ok);
    const on = await opensOn(checked, { take: door.take, repo: o.repo, how });
    if (!on.ok) return on;
    const { carried, tried } = roomsOf(how);
    const brief = titleOf(cli, carried);
    const filed = fileRoomTask(o, brief, carried, how);
    if (!filed.ok) return filed;
    const taskId = filed.value;
    const session = randomUUID();
    o.store.updateTask(taskId, { room: session, ...carriedLanding(carried ?? tried) });
    const h: Held = { lease: null, adapter: cli, door, phase: 'resuming', resumes: 0, since: Date.now(), asked: [], claimed: '', said: '', spawns: 0, rests: 0, due: 0, state: 'starting', checked: null, follow: null, ledger: null, seenAt: 0, line: '', quiet: null, gave: firstSpawn(how).first, given: 'first' in firstSpawn(how) };
    held.set(taskId, h);
    const id = identify({ store: o.store, repo: o.repo }, { taskId, line: brief, mode: 'implement' }, undefined);
    // A fast CLI can send its opening prompt before acquire returns. Its hook must wait for the lease, ledger and
    // row below, or that first turn edits without a snapshot. Other startup news still reaches the room immediately.
    const started = Promise.withResolvers<undefined>(); h.opening = started.promise;
    try {
      const got = await onceCopied(on.value.chat, { home: homeOf(taskId), session }, async () => o.pool.acquire({ adapter: cli, taskId, mode: 'implement', ...roomCut(taskId, brief), brief, fresh: true, ...firstClaim(how), commit: { brief: id.brief, ...(await leasedCredit(o, taskId)) }, room: { door, unsaid: () => how?.byPhone !== undefined && h.rests > 0, spawn: { session, resume: false, cli: on.value.cli, told: (news) => news.kind === 'asked' ? started.promise.then(() => held.get(taskId) === h ? heard(taskId)(news) : undefined) : heard(taskId)(news), cut: (branch) => o.store.updateTask(taskId, { branch }).ok, permit: roomPermit(o, taskId, () => h.lease?.worker.id ?? `#${taskId}`), token: tokenOf(cli), ...firstSpawn(how) } } }));
      if (!got.ok) {
        held.delete(taskId);
        return notOpened(taskId, cli, got.error);
      }
      wordsLeft(h);
      if (!(await leased(taskId, h, got.value, () => held.get(taskId) !== h))) return closedMeanwhile(taskId);
      await roomOpened(o, { taskId, lease: got.value, row: id, cli: on.value.cli, base: await keptBase(got.value, tried) });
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
    opening: (taskId) => held.get(taskId)?.opening !== undefined,
    meter: (taskId) => held.get(taskId)?.meter, tab: (taskId) => tabOf(held.get(taskId)),
    atWork: () => atWork(held), holding: () => roomsHeld(held),
    ledger: (taskId) => ledgerOf(held, taskId, RETURN),
    screen: (taskId) => roomScreen(held.get(taskId), taskId, () => { marks.typed(taskId); }),
    attach: (taskId) => {
      const h = held.get(taskId);
      if (h === undefined) return err(`#${taskId} is not an agent`);
      if (h.phase === 'ended') void reopen(taskId);
      // Asked for while a pause still closes its CLI: what is asked last has the room, and the end of that CLI is no death.
      else if ((h.phase === 'closing' || h.opening !== undefined) && h.due !== h.rests) void reopen(taskId, { ours: true });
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
      const rests = to.rests ?? held.get(taskId)?.rests;
      const target = await targetFor({ ...o, doorOf }, { taskId, h: held.get(taskId) }, to);
      if (!target.ok) return target;
      const h = held.get(taskId);
      if (h !== undefined && h.rests === rests && rowOf(taskId)?.state === 'done') {
        h.checked = null;
        o.asker.withdraw(taskId);
      }
      return reopen(taskId, { first: firstOf(target.value), sent: to.first === undefined ? undefined : true, ours: true, to: target.value, rests });
    },
    rest,
    revive: () => { o.pool.left.all(); return reviveAll(o.store, held, revived, (row) => dropEmpty(o, row)); },
    shut: () => {
      shutting = true;
      verdicts.close();
      race.close();
    },
    done: verdicts.done,
    race: race.start,
    ...roomLogins(o, doorOf, clis, (taskId) => runsOpen(held.get(taskId))),
    // Signed in for it (the bar's `ctrl+q l`): its program again on its session, its home given the login anew.
    signedIn: (taskId) => reopen(taskId, { ours: true }),
  };
  return self;
};
