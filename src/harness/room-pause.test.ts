// A session the user pauses stays closed until the user opens it: whatever start was under way or asked for before the pause is
// given up, and the row goes on saying so.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import { CUT_OFF, type Off } from '../core/cut-off.js';
import { err, type Result } from '../core/result.js';
import { commitAll, looked, until } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { byPhone } from '../memory/work-origin.js';
import type { RoomDoor, RoomSpawn, Worker } from '../workers/adapter.js';
import * as environment from '../workers/env.js';
import * as roomFixture from '../workers/room-fixture.js';
import * as roomHomes from '../workers/room-homes.js';
import * as landing from './lands-on.js';
import type { RoomOpen } from './rooms-api.js';
import { CLI, handingOver, helloed, typed, WAIT_MS, type Held } from './rooms-fixture.js';

const CLOSED = 'closed · its CLI was closed by you — ^A a opens it again on its session';
const LOST = 'closed · its CLI was closed by you — the text sent to it was not delivered: use pnpm — ^A a opens it again on its session';
const UNREAD = 'closed · its CLI was closed by you — the text sent to it may not have been read: use pnpm — ^A a opens it again on its session';

afterEach(() => { vi.restoreAllMocks(); });

type Session = {
  readonly h: Held; readonly id: string;
  /** The CLI of each program started, in order. */
  readonly opens: readonly string[];
  /** Holds each check of a CLI from here on, and says how to let them go once one is held. */
  readonly held: () => { readonly asked: () => Promise<boolean>; readonly go: () => void };
  /** Has the next check of a CLI fail. */
  readonly fails: (why: string) => void;
  readonly line: () => string;
  /** All its row said, in order. */
  readonly rows: readonly string[];
  /** Runs once, as the next program starts. */
  readonly asOneStarts: (then: (program: Worker) => void) => void;
  /** Nothing is heard of a prompt or a turn of the next program. */
  readonly unheard: () => void;
};
/** The stand-in's door with `over` in place of what it has, for each CLI. */
const onDoor = (over: (door: RoomDoor, cli: string) => Partial<RoomDoor>): void => {
  const { standInDoor } = roomFixture;
  vi.spyOn(roomFixture, 'standInDoor').mockImplementation((dir, capability) => {
    const door = standInDoor(dir, capability);
    return { ...door, ...over(door, capability.id) };
  });
};
/** A session asked one thing, so that opening it again takes it up. */
const asked = async (then: (s: Session) => Promise<void>): Promise<void> => {
  const opens: string[] = [], rows: string[] = [];
  let starting: (program: Worker) => void = () => undefined, mute = false, checks = 0, gate: PromiseWithResolvers<undefined> | null = null, broken: string | null = null;
  onDoor((door, cli) => ({ ready: async () => { checks += 1; await gate?.promise; const why = broken; broken = null; return why === null ? door.ready() : err(why); }, open: (o, r) => { 
    opens.push(cli);
    const told: typeof r.told = (news) => (news.kind === 'asked' || news.kind === 'reading' ? undefined : r.told(news));
    const now = starting, program = door.open(o, mute ? { ...r, told } : r);
    starting = () => undefined;
    mute = false;
    now(program);
    return program;
  } }));
  const h = await handingOver();
  try {
    const id = await helloed(h);
    h.bus.subscribe((e) => { if (e.type === 'task.alert') rows.push(e.detail); });
    const held: Session['held'] = () => {
      const before = checks, now = Promise.withResolvers<undefined>();
      gate = now;
      return { asked: () => until(() => checks > before, WAIT_MS), go: () => { gate = null; now.resolve(undefined); } };
    };
    await then({ h, id, opens, held, fails: (why) => { broken = why; }, rows, line: () => h.row(id).lastAction, asOneStarts: (now) => { starting = now; }, unheard: () => { mute = true; } });
  } finally { await h.close(); }
};
/** Paused, and then `go` lets on what the pause gave up: its end says the close on the row once more, and no program started. */
const restsAs = async (s: Session, line: string, go: () => void, rooms = s.h.rooms): Promise<void> => {
  const closes = (): number => s.rows.filter((said) => said.startsWith('closed · its CLI was closed by you')).length;
  expect((await rooms.rest(s.id)).ok).toBe(true);
  const before = closes();
  go();
  expect([await until(() => closes() > before, WAIT_MS), s.line(), s.opens]).toEqual([true, line, [CLI]]);
};
/** `^A a`: one program, on the session and the CLI it had. */
const opensOnce = async ({ h, id, opens, line }: Session, session: string, rooms = h.rooms): Promise<void> => {
  const before = opens.length;
  expect(rooms.attach(id).ok).toBe(true);
  expect(await until(() => line().includes('resumed'), WAIT_MS)).toBe(true);
  expect([opens.slice(before), h.row(id).room]).toEqual([[CLI], session]);
};

/** Paused while a start with text for it is held at the check of its CLI, which `go` lets on. */
const pausedAsTold = async (s: Session): Promise<{ readonly session: string; readonly go: () => void }> => {
  const session = s.h.row(s.id).room, check = s.held();
  s.h.rooms.tell(s.id, 'use pnpm');
  expect(await check.asked()).toBe(true);
  await s.h.rooms.rest(s.id);
  return { session, go: check.go };
};

onHost.each([
  ['text it was told', (s: Session) => { s.h.rooms.tell(s.id, 'use pnpm'); }, LOST],
  ['the end of its program', (s: Session) => { typed(s.h, s.id, 'crash\r'); }, CLOSED],
  ['a brief of Briefy’s own', (s: Session) => { s.h.rooms.tell(s.id, ''); }, CLOSED],
  ['a sign-in', (s: Session) => { void s.h.rooms.signedIn(s.id); }, CLOSED],
] as const)('starts no program for %s once it is paused, and one when it is opened again', (_what, begin, line) => asked(async (s) => {
  const session = s.h.row(s.id).room, check = s.held();
  begin(s);
  expect(await check.asked()).toBe(true);
  await restsAs(s, line, check.go);
  await opensOnce(s, session);
  expect(s.opens).toEqual([CLI, CLI]);
}));

onHost('has the text it was told on its row where the check of its CLI fails, and starts no program', () => asked(async (s) => {
  s.fails('its CLI is gone');
  s.h.rooms.tell(s.id, 'use pnpm');
  expect(await until(() => s.line() === 'closed · failed to resume: its CLI is gone — the text sent to it was not delivered: use pnpm — ^A a tries again', WAIT_MS)).toBe(true);
  expect(s.opens).toEqual([CLI]);
}));

onHost('starts no program for a session that has had none since its daemon restarted, once it is paused', () => asked(async (s) => {
  const { h, id, opens } = s, session = h.row(id).room;
  await h.rooms.rest(id);
  const after = h.again();
  await after.revive();
  const check = s.held();
  expect([after.attach(id).ok, await check.asked()]).toEqual([true, true]);
  await restsAs(s, CLOSED, check.go, after);
  await opensOnce(s, session, after);
  expect(opens).toEqual([CLI, CLI]);
}));

onHost('makes no switch asked for before a pause, says so, and makes one asked for after it', () => asked(async (s) => {
  const { h, id, opens } = s, unmade: Result<never, string> = err(`#${id} was closed by you before the switch was made — open it, then switch it again`);
  const check = s.held(), switched = h.rooms.carry(id, { adapter: 'raw-ollama' }), ledger = h.rooms.ledger(id);
  expect(await check.asked()).toBe(true);
  await h.rooms.rest(id);
  check.go();
  expect([await switched, s.line(), opens]).toEqual([unmade, CLOSED, [CLI]]);
  // One whose hand-over was still being read as the pause came.
  expect(await h.rooms.carry(id, { model: 'm-2', rests: ledger.ok ? ledger.value.rests : undefined })).toEqual(unmade);
  expect([s.line(), opens]).toEqual([CLOSED, [CLI]]);
  expect(await h.rooms.carry(id, { model: 'm-2' })).toEqual({ ok: true, value: 'said' });
  expect(opens).toEqual([CLI, CLI]);
}));

type Pausing = (s: Session, rest: () => void) => Off | undefined;
const asItStarts: Pausing = (s, rest) => {
  s.h.bus.subscribe((e) => { if (e.type === 'task.alert' && e.detail.includes('starting ')) rest(); });
  return undefined;
};
/** Paused, as `begin` says, in a switch that may carry a line. */
const pausedAsSwitched = async (s: Session, begin: Pausing, first?: string): Promise<number> => {
  const { h, id } = s, rested: Promise<unknown>[] = [];
  const off = begin(s, () => { if (rested.length === 0) rested.push(h.rooms.rest(id)); });
  expect((await h.rooms.carry(id, { adapter: 'raw-ollama', off, ...(first === undefined ? {} : { first }) })).ok).toBe(false);
  await Promise.all(rested);
  return rested.length;
};

onHost.each([
  ['the CLI of a switch is about to start', asItStarts],
  ['the switch is refused', (_s: Session, rest: () => void): Off | undefined => () => { rest(); return CUT_OFF; }],
] as const)('goes back to the CLI and the session it was on where the pause comes as %s', (_what, begin) => asked(async (s) => {
  const { h, id } = s, session = h.row(id).room;
  expect([await pausedAsSwitched(s, begin), s.opens, s.line(), h.row(id).room]).toEqual([1, [CLI], CLOSED, session]);
  await opensOnce(s, session);
}));

onHost('keeps the CLI and the session it was on where a switch is refused as its CLI is about to start', () => asked(async (s) => {
  const { h, id } = s, session = h.row(id).room;
  expect(await h.rooms.carry(id, { adapter: 'raw-ollama', off: () => CUT_OFF })).toEqual(err(CUT_OFF));
  expect([s.opens, h.row(id).room, s.line()]).toEqual([[CLI], session, `closed · failed to resume: ${CUT_OFF} — ^A a tries again`]);
  await opensOnce(s, session);
}));

/** Its CLI is up once more, on a second program. */
const opensAgain = (h: Held, given: readonly unknown[]): Promise<boolean> => until(() => given.length === 2 && h.rooms.holding().length === 1, WAIT_MS);
/** What comes while a session first opens: before its program starts, and as it has started. */
type Meanwhile = { readonly before?: (h: Held, id: string) => void; readonly started?: (h: Held, id: string, spawn: RoomSpawn) => void };
type FirstOpened = Pick<Session, 'h' | 'id' | 'line' | 'rows'> & {
  /** The first words of each program started, in order. */
  readonly given: readonly unknown[];
  readonly made: Result<string, string>;
  /** How many of the programs started were closed. */
  readonly closed: () => number;
};
/** A session opened as `how` says, and what comes meanwhile. */
const openedOn = async (how: RoomOpen, meanwhile: Meanwhile, then: (s: FirstOpened) => Promise<void>): Promise<void> => {
  const { freePort } = environment, given: unknown[] = [], rows: string[] = [], closes: (() => boolean)[] = [];
  let id = '', starting: (spawn: RoomSpawn) => void = () => undefined;
  onDoor((door) => ({ open: (o, r) => {
    const program = door.open(o, r), close = vi.spyOn(program, 'close'), now = starting;
    given.push(r.first);
    closes.push(() => close.mock.calls.length > 0);
    starting = () => undefined;
    now(r);
    return program;
  } }));
  const h = await handingOver();
  starting = (spawn) => { meanwhile.started?.(h, id, spawn); };
  h.bus.subscribe((e) => {
    if (e.type === 'task.created') id = e.taskId;
    if (e.type === 'task.alert') rows.push(e.detail);
  });
  vi.spyOn(environment, 'freePort').mockImplementationOnce(() => { meanwhile.before?.(h, id); return freePort(); });
  try {
    const made = await h.rooms.open(CLI, how);
    await then({ h, id, given, made, rows, closed: () => closes.filter((was) => was()).length, line: () => h.row(id).lastAction });
  } finally { await h.close(); }
};

onHost('closes a phone’s session paused while it first opens, runs none of its first words, and keeps the session', async () => {
  const rested: Promise<Result<string, string>>[] = [];
  await openedOn({ first: 'use pnpm', byPhone }, { before: (h, id) => { rested.push(h.rooms.rest(id)); } }, async ({ h, id, given, line }) => {
    expect((await Promise.all(rested)).map((r) => r.ok)).toEqual([true]);
    expect([given, line(), h.rooms.holding(), h.rooms.said(id)?.asked]).toEqual([[undefined], UNREAD, [], []]);
    expect(h.rooms.attach(id).ok).toBe(true);
    expect(await opensAgain(h, given)).toBe(true);
  });
});

onHost('closes the user’s own session paused while it first opens, once its program has had its first words', async () => {
  const rested: Promise<Result<string, string>>[] = [];
  await openedOn({ first: 'use pnpm' }, { before: (h, id) => { rested.push(h.rooms.rest(id)); } }, async ({ h, given, rows }) => {
    expect((await Promise.all(rested)).map((r) => r.ok)).toEqual([true]);
    expect([given, h.rooms.holding()]).toEqual([['use pnpm'], []]);
    expect(rows).toContain(UNREAD);
  });
});

onHost.each([
  ['ends with an error', { kind: 'exit', code: 1, said: 'it would not start' }],
  ['asks for a new one', { kind: 'move' }],
] as const)('starts no second program where it is paused while it first opens and its program then %s', async (_what, news) => {
  const rested: Promise<Result<string, string>>[] = [];
  await openedOn({ first: 'use pnpm', byPhone }, {
    before: (h, id) => { rested.push(h.rooms.rest(id)); },
    started: (_h, _id, spawn) => { void spawn.told(news); },
  }, async ({ h, given, line }) => {
    await Promise.all(rested);
    await looked();
    expect([given.length, h.rooms.holding(), line()]).toEqual([1, [], UNREAD]);
  });
});

onHost('closes the program of a session that is closed for good while it first opens', async () => {
  const stopped: Promise<Result<string, string>>[] = [];
  await openedOn({}, { started: (h, id) => { stopped.push(h.rooms.close(id, 'by a test', 'user')); } }, async ({ h, id, given, made, closed }) => {
    expect((await Promise.all(stopped)).map((r) => r.ok)).toEqual([true]);
    expect(made).toEqual(err(`#${id} was closed while it opened`));
    expect([given.length, closed(), h.rooms.holding(), h.row(id).state]).toEqual([1, 1, [], 'failed']);
  });
});

onHost('is open where the user opens it again before its first opening, paused meanwhile, has ended', async () => {
  const rested: Promise<Result<string, string>>[] = [];
  await openedOn({ first: 'use pnpm' }, { before: (h, id) => { rested.push(h.rooms.rest(id)); h.rooms.attach(id); } }, async ({ h, given }) => {
    await Promise.all(rested);
    expect(await opensAgain(h, given)).toBe(true);
  });
});

onHost('says why it did not open where it is paused meanwhile, and nothing of the pause', async () => {
  const rested: Promise<Result<string, string>>[] = [];
  await openedOn({ first: 'use pnpm' }, { before: (h, id) => { rested.push(h.rooms.rest(id)); throw new Error('no port is free'); } }, async ({ h, id, given, made }) => {
    await Promise.all(rested);
    expect([made.ok, given, h.row(id).state, h.row(id).summary]).toEqual([false, [], 'failed', expect.stringContaining('no port is free')]);
    for (const words of ['was closed', 'is not an agent here', 'still opening']) expect(h.row(id).lastAction).not.toContain(words);
  });
});

onHost('has the line of a paused switch on its row where the switch cannot be undone', () => asked(async (s) => {
  vi.spyOn(roomHomes, 'homeBack').mockRejectedValueOnce(new Error('the disk is full'));
  expect([await pausedAsSwitched(s, asItStarts, 'use pnpm'), s.opens]).toEqual([1, [CLI]]);
  expect(s.rows).toContain('closed · failed to resume: the switch could not be undone: the disk is full — the text sent to it was not delivered: use pnpm — ^A a tries again');
}));

onHost('starts one program where it is opened again before the start the pause gave up has ended', () => asked(async (s) => {
  const { session, go } = await pausedAsTold(s);
  const again = opensOnce(s, session);
  go();
  await again;
  expect(s.opens).toEqual([CLI, CLI]);
  expect(s.rows).toContain(LOST);
  expect(s.rows).toContain('resuming · the text sent to it was not delivered: use pnpm');
}));

onHost('starts no program where it is paused, opened and paused again before the start given up first has ended', () => asked(async (s) => {
  const { session, go } = await pausedAsTold(s);
  expect([s.h.rooms.attach(s.id).ok, (await s.h.rooms.rest(s.id)).ok]).toEqual([true, true]);
  go();
  expect(await until(() => s.line() === LOST, WAIT_MS)).toBe(true);
  await looked();
  expect([s.opens, s.line()]).toEqual([[CLI], LOST]);
  await opensOnce(s, session);
}));

onHost('closes a program that started as the pause came, and says that it may not have read its text', () => asked(async (s) => {
  const session = s.h.row(s.id).room, rested: Promise<Result<string, string>>[] = [];
  s.asOneStarts(() => { rested.push(s.h.rooms.rest(s.id)); });
  s.h.rooms.tell(s.id, 'use pnpm');
  expect(await until(() => s.line() === UNREAD, WAIT_MS)).toBe(true);
  expect([rested.length, s.opens]).toEqual([1, [CLI, CLI]]);
  expect(s.rows.filter((line) => line.includes('not delivered'))).toEqual([]);
  await opensOnce(s, session);
}));

onHost('starts no program where it is paused while Briefy still puts its own brief for it together, and speaks of no text', () => asked(async (s) => {
  const l = s.h.rooms.ledger(s.id), read = Promise.withResolvers<undefined>();
  if (!l.ok) throw new Error(l.error);
  const turns = await l.value.ledger.turns();
  vi.spyOn(l.value.ledger, 'turns').mockImplementation(() => read.promise.then(() => turns));
  s.h.rooms.tell(s.id, '');
  await restsAs(s, CLOSED, () => { read.resolve(undefined); });
  expect(s.rows.filter((line) => line.includes('the text sent'))).toEqual([]);
}));

onHost('says that it was closed by the user, and what may still run, where a program that started as the pause came could not be stopped', () => asked(async (s) => {
  s.asOneStarts((program) => {
    vi.spyOn(program, 'close').mockRejectedValueOnce(new Error('it would not stop'));
    void s.h.rooms.rest(s.id);
  });
  s.h.rooms.tell(s.id, 'use pnpm');
  expect(await until(() => s.line().includes('it would not stop'), WAIT_MS)).toBe(true);
  expect(s.line()).toMatch(/^closed · its CLI was closed by you, but a program of it could not be stopped: it would not stop.* — the text sent to it may not have been read: use pnpm — \^A a tries again$/u);
}));

/** Told a line, and closed for good once a program has it and its start is still under way: that program does not stop at once. */
const closedAsTold = async (s: Session, before: () => Promise<unknown>): Promise<void> => {
  const closes: Result<string, string>[] = [], programs: Worker[] = [], { sayLanding } = landing, given = Promise.withResolvers<undefined>();
  s.asOneStarts((program) => { programs.push(program); });
  vi.spyOn(landing, 'sayLanding').mockImplementationOnce(async (...of) => {
    await before();
    for (const program of programs) vi.spyOn(program, 'close').mockRejectedValueOnce(new Error('it would not stop'));
    closes.push(await s.h.rooms.close(s.id, 'by a test', 'user'));
    given.resolve(undefined);
    return sayLanding(...of);
  });
  s.h.rooms.tell(s.id, 'use pnpm');
  await given.promise;
  expect([closes.map((each) => each.ok), programs.length, s.opens]).toEqual([[false], 1, [CLI, CLI]]);
};

onHost('gives up a start that a close came to where its program could not be stopped at once, and opens again', () => asked(async (s) => {
  const session = s.h.row(s.id).room, text = 'the text sent to it may not have been read: use pnpm';
  s.unheard();
  await closedAsTold(s, () => Promise.resolve());
  await expect.poll(() => s.line(), { timeout: WAIT_MS }).toContain(text);
  expect(s.line().split(text)).toHaveLength(2);
  await opensOnce(s, session);
}));

onHost('says of no text that it was not read where its program was heard to have it before such a close', () => asked(async (s) => {
  const session = s.h.row(s.id).room;
  await closedAsTold(s, () => expect.poll(() => s.h.rooms.said(s.id)?.asked, { timeout: WAIT_MS }).toContain('use pnpm'));
  await opensOnce(s, session);
  expect(s.rows.filter((line) => line.includes('the text sent to it'))).toEqual([]);
}));

/** Work of its own in a session, so that a close leaves the checkout its next program starts in. It comes after the turn before
 *  is kept: in that turn it would be a change to check, and a check takes a port as a start does. */
const worked = async ({ h, id }: Session): Promise<void> => {
  const at = h.row(id).worktree ?? '', l = h.rooms.ledger(id);
  if (!l.ok) throw new Error(l.error);
  await expect.poll(async () => (await l.value.ledger.turns()).map((turn) => turn.after !== null), { timeout: WAIT_MS }).toEqual([true]);
  writeFileSync(join(at, 'kept.txt'), 'kept');
  commitAll(at, 'keep it');
};

onHost('answers a switch that its session was closed where it is closed for good before its program starts, and starts none', () => asked(async (s) => {
  const { h, id, opens } = s, { freePort } = environment;
  await worked(s);
  vi.spyOn(environment, 'freePort').mockImplementationOnce(async () => { await h.rooms.close(id, 'by a test', 'user'); return freePort(); });
  expect(await h.rooms.carry(id, { model: 'm-2' })).toEqual(err(`#${id} was closed while it opened`));
  expect(opens).toEqual([CLI]);
}));

onHost('answers a switch that its session was closed where it is closed for good as its program starts', () => asked(async (s) => {
  const { h, id, opens } = s, stopped: Promise<Result<string, string>>[] = [], closes: (() => number)[] = [];
  await worked(s);
  s.asOneStarts((program) => {
    const close = vi.spyOn(program, 'close');
    closes.push(() => close.mock.calls.length);
    stopped.push(h.rooms.close(id, 'by a test', 'user'));
  });
  expect(await h.rooms.carry(id, { model: 'm-2' })).toEqual(err(`#${id} was closed while it opened`));
  expect([(await Promise.all(stopped)).map((each) => each.ok), opens, closes.map((times) => times() > 0)]).toEqual([[true], [CLI, CLI], [true]]);
}));
