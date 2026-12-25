// The agents' calls (task row 113): a switch gated as an opening is — a client with a terminal is answered the login the
// CLI waits on, one without is told why, a key typed in the form is kept first — and your name for a task from its box.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { CUT_OFF, type Off } from '../core/cut-off.js';
import { err, ok, type Result } from '../core/result.js';
import type { SwitchTo } from '../core/rpc.js';
import { RELAY_METHODS } from '../core/relay.js';
import { TERMINAL_CLIENT, WIRE } from '../core/hello.js';
import { asItIs, type Origin } from '../memory/work-origin.js';
import { TerminalEnvironment } from '../workers/terminal-env.js';
import { askedOn } from './hello.js';
import type { TaskControls } from '../tools/types.js';
import { freshStore, noTasks } from './fixture.js';
import type { RoomWay } from './room-login.js';
import { roomHandlers } from './room-handlers.js';

const heardFrom = () => Promise.resolve(asItIs);
const PLAN: RoomWay = { login: 'signs-in', signIn: { command: 'briefy', args: ['login', 'chatgpt'], plan: 'your ChatGPT plan' } };

/** The handlers on task controls whose gate answers `way` until a key is given, keeping what each switch was asked. */
const handlersOn = (way: RoomWay | null): { readonly call: (name: string, params: unknown) => Promise<Result<unknown, string>>; readonly switched: SwitchTo[]; readonly keys: (string | undefined)[] } => {
  const switched: SwitchTo[] = [];
  const keys: (string | undefined)[] = [];
  const tasks: TaskControls = {
    ...noTasks,
    switchGate: (_taskId, _cli, key) => {
      keys.push(key);
      return Promise.resolve(ok(key === undefined ? way : null));
    },
    switch: (_taskId, to) => {
      switched.push(to);
      return Promise.resolve(way === null ? ok('#3 now on Codex · context kept') : err('Codex runs here on your ChatGPT plan, not on its own login — + in Briefy on a terminal asks your OK, once, for every agent'));
    },
  };
  const all = new Map(roomHandlers({ tasks, store: freshStore(), bus: createBus() }, heardFrom));
  return { switched, keys, call: (name, params) => all.get(name)?.(params) ?? Promise.resolve(err(`no ${name}`)) };
};

describe('task.switch, gated as an opening is (task row 113)', () => {
  it('answers a client with a terminal the login the CLI waits on, and moves nothing', async () => {
    const h = handlersOn(PLAN);
    expect(await h.call('task.switch', { taskId: '3', adapter: 'codex', hands: true })).toEqual(ok({ ...PLAN, id: 'codex', name: 'Codex' }));
    expect(h.switched).toEqual([]);
  });

  it('tells a client with none why — the switch itself refuses a CLI with no login to run on', async () => {
    const h = handlersOn(PLAN);
    const r = await h.call('task.switch', { taskId: '3', adapter: 'codex' });
    expect(r.ok ? '' : r.error).toMatch(/^Codex runs here on your ChatGPT plan/u);
    expect(h.keys).toEqual([]);
  });

  it('keeps a key typed in the form first, then switches on it', async () => {
    const h = handlersOn({ login: 'key', asks: 'a key' });
    expect(await h.call('task.switch', { taskId: '3', adapter: 'gemini', hands: true, key: 'k-1' })).toEqual(err('Codex runs here on your ChatGPT plan, not on its own login — + in Briefy on a terminal asks your OK, once, for every agent'));
    expect([h.keys, h.switched]).toEqual([['k-1'], [{ adapter: 'gemini' }]]);
  });

  it('switches at once where the CLI can take the agent now', async () => {
    const h = handlersOn(null);
    expect(await h.call('task.switch', { taskId: '3', adapter: 'codex', model: 'gpt-6-luna', hands: true })).toEqual(ok('#3 now on Codex · context kept'));
    expect(h.switched).toEqual([{ adapter: 'codex', model: 'gpt-6-luna' }]);
  });
});

describe('room.bring, a conversation of yours picked at your own keyboard', () => {
  it('opens the room on it, which task.room — a phone’s call too — cannot be asked to', async () => {
    const picks: unknown[] = [];
    const room: TaskControls['room'] = (_cli, pick) => { picks.push(pick?.chat); return Promise.resolve(ok('9')); };
    const all = new Map(roomHandlers({ tasks: { ...noTasks, room }, store: freshStore(), bus: createBus() }, heardFrom));
    for (const method of ['room.bring', 'task.room']) expect(await all.get(method)?.({ cli: 'codex', chat: 'c-1' })).toMatchObject({ ok: true, value: { taskId: '9' } });
    expect(picks).toEqual(['c-1', undefined]);
    expect((await all.get('room.bring')?.({ cli: 'codex' }))?.ok).toBe(false);
    expect(['room.bring', 'command.options'].filter((m) => RELAY_METHODS.has(m))).toEqual([]);
  });
});

describe('the environment an agent is opened in', () => {
  it.each(['task.room', 'room.bring'])('goes with the user’s own %s, and with nobody else’s', async (method) => {
    const environment = TerminalEnvironment.from({ PATH: '/theirs' }), opened: (Origin | undefined)[] = [];
    const room: TaskControls['room'] = (_cli, _pick, asPerson) => { opened.push(asPerson?.({ kind: 'room', ref: '' })); return Promise.resolve(ok('9')); };
    const open = new Map(roomHandlers({ tasks: { ...noTasks, room }, store: freshStore(), bus: createBus() }, heardFrom)).get(method);
    for (const peer of ['here', 'child', 'unknown'] as const) {
      // The connection's own check decides (`hello.ts askedOn`): each of these sent the same environment.
      const on = askedOn({ hello: { wire: WIRE, client: TERMINAL_CLIENT, capabilities: [] }, terminal: environment, peer: () => Promise.resolve(peer) });
      await open?.({ cli: 'codex', chat: 'c-1' }, undefined, on.who, on.terminal);
    }
    expect(opened.map((origin) => origin?.terminal)).toEqual([environment, undefined, undefined]);
    expect(opened.map((origin) => origin?.facts?.ranAsPerson)).toEqual([true, undefined, undefined]);
  });
});

describe('an agent a phone opens or moves to another CLI', () => {
  it('is opened with the phone’s mark, never with the user’s, and one of the user’s own the other way round', async () => {
    const given: (readonly [boolean, boolean])[] = [];
    const room: TaskControls['room'] = (_cli, _pick, asPerson, call) => { given.push([asPerson !== undefined, call?.byPhone !== undefined]); return Promise.resolve(ok('9')); };
    const open = new Map(roomHandlers({ tasks: { ...noTasks, room }, store: freshStore(), bus: createBus() }, heardFrom)).get('task.room');
    await open?.({ cli: 'codex' });
    await open?.({ cli: 'codex' }, undefined, () => Promise.resolve('here'));
    expect(given).toEqual([[false, true], [true, false]]);
  });

  it.each([['task.room', { cli: 'codex' }], ['task.switch', { taskId: '3', adapter: 'codex' }]] as const)('is left as it was once the phone is cut off, and one of the user’s own is not: %s', async (method, params) => {
    const why: (string | null | undefined)[] = [], phone = new AbortController();
    const heard = (off: Off | undefined): Promise<Result<string, string>> => { phone.abort(); why.push(off?.()); return Promise.resolve(ok('9')); };
    const tasks: TaskControls = { ...noTasks, room: (_cli, _pick, _asPerson, call) => heard(call?.off), switch: (_id, _to, off) => heard(off) };
    const call = new Map(roomHandlers({ tasks, store: freshStore(), bus: createBus() }, heardFrom)).get(method);
    await call?.(params, phone.signal);
    await call?.(params, phone.signal, () => Promise.resolve('window'));
    expect(why).toEqual([CUT_OFF, null]);
  });
});

describe('task.rename, the rename box’s Enter (task row 113)', () => {
  it('names a task, refuses a name it cannot take with why, and gives its number back on an empty name', async () => {
    const store = freshStore();
    const t = store.addTask('fix the flaky timer test', 'implement');
    if (!t.ok) throw t.error;
    const all = new Map(roomHandlers({ tasks: noTasks, store, bus: createBus() }, heardFrom));
    const rename = (name: string): Promise<Result<unknown, string>> => all.get('task.rename')?.({ taskId: t.value, name }) ?? Promise.resolve(err('no task.rename'));
    expect(await rename('timer fix')).toEqual(ok(`#${t.value} is now timer-fix`));
    expect(await rename('42')).toEqual(err('42 reads as a task\'s or a goal\'s number — a name needs a word'));
    expect(await rename('')).toEqual(ok(`#${t.value} is #${t.value} again`));
  });
});
