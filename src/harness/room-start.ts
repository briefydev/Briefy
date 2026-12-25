// **How the program of a session starts again**: after a crash, on text, for a sign-in or a switch, in the checkout and on
// the conversation the session had. Starts run one at a time (`core/serialize.ts joined`). A pause is counted as it is asked
// for, each start keeps the count it was asked on, and one asked for before the last pause is given up wherever it stands.
import { RESUMING_ROW, textBeforeRow, textRow, type TextFate } from '../core/words.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { joined, type AskedRun } from '../core/serialize.js';
import type { TaskRow } from '../memory/store.js';
import type { AdapterId, RoomCli, RoomNews, RoomSpawn } from '../workers/adapter.js';
import { cleanupHold, WorkerCleanupError } from '../workers/cleanup.js';
import type { Leased } from '../workers/pool.js';
import { briefOf } from './room-away.js';
import { carriedBack, carriedOn, carriedTo, closedMeanwhile, retuneOf, saying, sayUnread, setAside, tunedTo, withWords, type Reopening, type Swapping, type Target } from './room-carry.js';
import { roomPermit } from './room-permit.js';
import { restRoom, sessionWritten, STILL_OPENING, type Carried, type RoomOpen } from './rooms-api.js';
import type { Held, RoomsOptions } from './rooms.js';

export const RETURN = '^A a';
const GIVEN_UP = err('its start was given up');

type Holder = {
  readonly o: RoomsOptions;
  readonly held: ReadonlyMap<string, Held>;
  readonly rowOf: (taskId: string) => TaskRow | undefined;
  readonly tokenOf: (cli: AdapterId) => string | null;
  readonly say: (taskId: string, line: string) => void;
  readonly closed: (taskId: string, h: Held, why: string) => void;
  readonly heard: (taskId: string, spawn: number) => (news: RoomNews) => Promise<string | undefined> | undefined;
  /** The session on its new program. False where the start was `over` by then: the program is closed. */
  readonly leased: (taskId: string, h: Held, l: Leased, over: () => boolean) => Promise<boolean>;
};
type Start = { readonly row: TaskRow; readonly asked: AskedRun<Reopening>; /** Whether a pause gave it up. */ readonly gone: () => boolean };
type Relaunch = Start & { readonly cli: RoomCli; readonly to: Target | undefined };
/** `refused`: why a switch's program was not started at all (`Carry.off`). */
type Begun<T> = Result<T, string> & { readonly refused?: string };
type RoomStarts = {
  readonly reopen: (taskId: string, r?: Reopening) => Promise<Result<Carried, string>>;
  readonly told: (taskId: string, h: Held, words: string) => Promise<void>;
  readonly rest: (taskId: string) => Promise<Result<string, string>>;
};

/** The words a first opening was to start on, where a pause came before it ended: its program may have had them. */
export const wordsLeft = (h: Held, how: Pick<RoomOpen, 'first'> | undefined): void => { if (h.rests > 0 && how?.first !== undefined) h.lost = 'unread'; };
const lostPart = (h: Held): string => (h.lost === undefined ? '' : `${textRow(h.lost)} — `);
const restedRow = (h: Held): string => `its CLI was closed by you — ${lostPart(h)}${RETURN} opens it again on its session`;

export const roomStarts = ({ o, held, rowOf, tokenOf, say, closed, heard, leased }: Holder): RoomStarts => {
  /** Said on the row, and left to `^A a`. `asked`: what went with it, where no program had it. */
  const failed = (taskId: string, h: Held, why: string, asked?: Reopening): Result<never, string> => {
    Object.assign(h, { phase: 'ended', moves: false });
    closed(taskId, h, `failed to resume: ${why} — ${asked?.sent === true ? `${textRow('lost')} — ` : ''}${RETURN} tries again`);
    return err(why);
  };

  /** Whether a start counts no more: a pause gave it up, or the session was closed for good. */
  const isOver = (taskId: string, h: Held, gone: () => boolean): boolean => gone() || held.get(taskId) !== h;

  /** What became of text that went with a start. */
  const noted = (h: Held, asked: Reopening, fate: TextFate): void => { if (asked.sent === true) h.lost = h.lost === 'unread' ? 'unread' : fate; };

  /** That, said: a closed session says it on the row of its close. */
  const unsent = (taskId: string, h: Held, asked: Reopening, fate: TextFate): void => {
    if (held.get(taskId) !== h) return;
    noted(h, asked, fate);
    if (h.state === 'closed') say(taskId, restedRow(h));
    else if (asked.sent === true) say(taskId, textRow(fate));
  };

  /** A start a pause gave up. */
  const givenUp = (taskId: string, h: Held, asked: Reopening, fate: TextFate): Result<never, string> => {
    unsent(taskId, h, asked, fate);
    return asked.to === undefined ? GIVEN_UP : err(`#${taskId} was closed by you before the switch was made — open it, then switch it again`);
  };

  /** One whose program could not be stopped: it may still run, so the row says that beside the close. */
  const notStopped = (taskId: string, h: Held, asked: Reopening, { fate, why }: { readonly fate: TextFate; readonly why: string }): Result<never, string> => {
    noted(h, asked, fate);
    Object.assign(h, { phase: 'ended', moves: false });
    closed(taskId, h, `its CLI was closed by you, but a program of it could not be stopped: ${why} — ${lostPart(h)}${RETURN} tries again`);
    return err(why);
  };

  /** `r.rests`: the count of pauses where it was asked for earlier than here. */
  const reopen = (taskId: string, r: Reopening = {}): Promise<Result<Carried, string>> => {
    const h = held.get(taskId);
    if (h === undefined) return Promise.resolve(err(`#${taskId} is not an agent here`));
    const asked = { ...r, rests: r.rests ?? h.rests }, wanted = asked.rests === h.rests;
    if (wanted) h.due = h.rests;
    if (h.opening !== undefined) return h.opening.then(() => reopen(taskId, asked));
    // It may wait for a start given up before it: until then a pause takes it back too.
    if (wanted && h.phase === 'ended') h.phase = 'resuming';
    h.again ??= joined((now) => {
      if (now.now().rests !== h.rests) return Promise.resolve(givenUp(taskId, h, now.now(), 'lost'));
      return o.pool.left.start(taskId, () => restart(taskId, h, now));
    }, withWords);
    return h.again(asked);
  };

  const restart = async (taskId: string, h: Held, asked: AskedRun<Reopening>): Promise<Result<Carried, string>> => {
    const row = rowOf(taskId), { rests } = asked.now(), gone = (): boolean => h.rests !== rests;
    if (held.get(taskId) !== h || row === undefined) return err(`#${taskId} is not an agent here`);
    const before = h.lease, was = { adapter: h.adapter, door: h.door, claimed: h.claimed, said: h.said };
    restarting(taskId, h, asked.now());
    const resumed = await tryCatch(() => started(taskId, h, { row, asked, gone }));
    h.under = false;
    const refused = resumed.ok ? resumed.value.refused : undefined;
    if (resumed.ok && refused === undefined && (resumed.value.ok || !gone())) return resumed.value;
    return undone(taskId, h, { row, asked, gone }, { was, before, refused, thrown: resumed.ok ? undefined : resumed.error });
  };

  /** A start that threw, that was refused, or that a pause gave up: the session as it was before it, and its row saying why. */
  const undone = async (taskId: string, h: Held, { row, asked, gone }: Start, { was, before, refused, thrown }: { readonly was: Swapping; readonly before: Leased | null; readonly refused: string | undefined; readonly thrown: Error | undefined }): Promise<Result<never, string>> => {
    if (held.get(taskId) !== h) return closedMeanwhile(taskId);
    const fate = h.lease === before ? 'lost' : 'unread';
    if (thrown !== undefined && !gone()) return failed(taskId, h, cleanupHold(thrown), fate === 'lost' ? asked.now() : undefined);
    if (thrown instanceof WorkerCleanupError) return notStopped(taskId, h, asked.now(), { fate, why: thrown.message });
    const back = await tryCatch(() => carriedBack(o, { taskId, session: row.room }, h, was));
    if (!back.ok) return failed(taskId, h, `the switch could not be undone: ${back.error.message}`);
    return refused === undefined || isOver(taskId, h, gone) ? givenUp(taskId, h, asked.now(), fate) : failed(taskId, h, refused, asked.now());
  };

  /** Its CLI checked again first, as at every open: a switch's was as it was asked for. */
  const started = async (taskId: string, h: Held, s: Start): Promise<Begun<Carried>> => {
    const { to } = s.asked.now(), checked = to === undefined ? await h.door.ready() : ok(to.cli);
    if (held.get(taskId) !== h) return closedMeanwhile(taskId);
    if (s.gone()) return GIVEN_UP;
    return checked.ok ? relaunch(taskId, h, { ...s, to, cli: checked.value }) : failed(taskId, h, checked.error, s.asked.now());
  };

  /** The program started, unless the switch is refused by then; a start that failed is said here. */
  const claimed = async (taskId: string, h: Held, { row, asked, gone, cli, to }: Relaunch, program: Pick<RoomSpawn, 'session' | 'resume' | 'told'>): Promise<Begun<Leased>> => {
    const refused = to?.off?.() ?? null;
    if (refused !== null) return { ...err(refused), refused };
    // Taken here: words that come after wait for the start after this one.
    const { first } = asked.takes(), permit = roomPermit(o, taskId, () => h.lease?.worker.id ?? `#${taskId}`);
    const spawn = { ...program, cli, permit, token: tokenOf(h.adapter), ...saying(first), ...retuneOf(to) };
    const got = await o.pool.acquire({ adapter: h.adapter, taskId, mode: 'implement', branch: row.branch ?? '', brief: row.brief, fresh: false, ...tunedTo(to), room: { door: h.door, wanted: () => !gone(), spawn } });
    return got.ok || gone() ? got : failed(taskId, h, got.error, asked.now());
  };

  /** At the size its pane had, never a terminal's default. The end of the program before is heard while the session is still
   *  `closing`: the pty says it before its kill resolves (`workers/pty.ts kill`), so it is no death. */
  const relaunch = async (taskId: string, h: Held, s: Relaunch): Promise<Begun<Carried>> => {
    const { row, asked, gone, to } = s, size = h.lease?.worker.screen?.size, spawn = (h.spawns += 1);
    // What the last program had left, or its home lacked, is not the next one's.
    Object.assign(h, { meter: undefined, setup: undefined, moves: false, under: true });
    const over = (): boolean => isOver(taskId, h, gone);
    const ready = async (): Promise<{ readonly session: string; readonly resume: boolean }> => {
      const session = await carriedTo(o, { taskId, session: row.room }, h, to);
      return { session, resume: session === row.room && (await sessionWritten(h.ledger, row, o.repo)) };
    };
    // The ended worker is let go and its checkout kept: the claim below finds it (`pool.ts checkoutFor`).
    const aside = await setAside(o.pool, { taskId, lease: h.lease, over, ready });
    if (!aside.ok) {
      if (!gone()) unsent(taskId, h, asked.now(), 'lost');
      return aside;
    }
    const got = await claimed(taskId, h, s, { ...aside.value, told: heard(taskId, spawn) });
    if (!got.ok) return got;
    if (!(await leased(taskId, h, got.value, over))) return closedMeanwhile(taskId);
    if (size !== undefined) got.value.worker.screen?.resize(size);
    const { first } = asked.now(), carried = await carriedOn(o, got.value, { row, to, first });
    sayUnread(got.value, first, (line) => { say(taskId, line); });
    return ok(carried);
  };

  /** The row of a session about to start again. The end of its program is no death where the start was asked for (`ours`). */
  const restarting = (taskId: string, h: Held, { first, ours, to }: Reopening): void => {
    const before = h.lost === undefined ? undefined : textBeforeRow(h.lost), asked = ours === true || first !== undefined;
    h.phase = asked ? 'closing' : 'resuming';
    if (!asked) h.resumes += 1;
    h.since = Date.now();
    h.state = 'starting';
    h.lost = undefined;
    // Text lost before is said here too: this line takes the place of the one that said it.
    const lines = first === undefined ? [RESUMING_ROW, before] : [before, `told: ${first.split('\n')[0] ?? ''}`];
    say(taskId, to?.line ?? lines.filter((line) => line !== undefined).join(' · '));
  };

  /** Told words — or, with none, Briefy's brief (`room-away.ts briefOf`) — the CLI takes up its session on them. */
  const told = async (taskId: string, h: Held, words: string): Promise<void> => {
    const { rests } = h, brief = words !== '' ? words : briefOf((await h.ledger?.turns()) ?? [], h.quiet?.failing() ?? '');
    if (brief === '') say(taskId, 'nothing to tell it — no ask of yours yet and no check failing: /tell <agent> <words>');
    else await reopen(taskId, { first: brief, sent: words === '' ? undefined : true, rests });
  };

  const rest = async (taskId: string): Promise<Result<string, string>> => {
    const h = held.get(taskId), opening = h?.opening;
    // A first opening ends before it is closed, so that its session is there; the pause counts from here on.
    if (h !== undefined && opening !== undefined) {
      h.rests += 1;
      say(taskId, STILL_OPENING);
      await opening;
      if (held.get(taskId) !== h) return closedMeanwhile(taskId);
    }
    const result = await restRoom(held.get(taskId), taskId, (h) => { closed(taskId, h, restedRow(h)); }, (h) => {
      if (opening === undefined) h.rests += 1;
      // A program that comes up for the start this gives up does not speak for the session.
      if (h.under === true) h.spawns += 1;
      o.pool.left.letBe(taskId, 'the session stays closed until you open it');
      return h.lease === null ? Promise.resolve() : o.pool.park(h.lease);
    });
    if (!result.ok) say(taskId, result.error);
    return result;
  };

  return { reopen, told, rest };
};
