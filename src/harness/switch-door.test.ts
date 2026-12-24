import { afterEach, describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { SwitchTo } from '../core/rpc.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import type { RoomWay } from './room-login.js';
import type { RoomCliOffer } from './rooms-api.js';
import { switchDoor, switchSaid } from './switch-door.js';

const OFFERS: readonly RoomCliOffer[] = [
  { id: 'raw-openai', models: [{ model: 'gpt-5.5', efforts: ['low', 'high', 'max'] }, { model: 'gpt-5-nano', efforts: [] }] },
  { id: 'codex', models: [{ model: 'gpt-5.6-sol', efforts: ['low', 'high', 'ultra'] }] },
];

/** The controls `/switch` reaches, keeping what it was asked. */
const tasks = (offers = OFFERS) => {
  const asked: { taskId: string; to: SwitchTo }[] = [];
  return {
    asked,
    switchOffers: () => offers,
    switch: (taskId: string, to: SwitchTo) => {
      asked.push({ taskId, to });
      return Promise.resolve(to.adapter === 'nope' ? err('refused') : ok(`#${taskId} moved`));
    },
  };
};

afterEach(() => {
  setCatalog(EMPTY_CATALOG);
});

/** The door on one agent whose CLIs' gate answers `way`, keeping each switch the runner was asked. */
const agentDoor = (way: RoomWay | null): { readonly door: ReturnType<typeof switchDoor>; readonly ran: SwitchTo[] } => {
  const ran: SwitchTo[] = [];
  const rooms = { has: () => true, clis: () => OFFERS, ways: () => Promise.resolve(OFFERS.map((o) => ({ ...o, ...(way ?? {}) }))), gate: () => Promise.resolve(ok(way)) };
  const runner = {
    switch: (_taskId: string, to: SwitchTo) => {
      ran.push(to);
      return Promise.resolve(ok('switched'));
    },
  };
  return { ran, door: switchDoor({ rooms, runner, offers: () => [] }, 'no pool') };
};

describe('a switch on an agent, gated on its CLI’s login (task row 113)', () => {
  it('never moves an agent onto a CLI with no login to run on — it says how to give one, per way', async () => {
    const plan = agentDoor({ login: 'signs-in', signIn: { command: 'briefy', args: [], plan: 'your ChatGPT plan' } });
    expect(await plan.door.switch('3', { adapter: 'codex' })).toEqual(err('Codex runs here on your ChatGPT plan, not on its own login — + in Briefy on a terminal asks your OK, once, for every agent'));
    const own = agentDoor({ login: 'signs-in', signIn: { command: 'x', args: [] } });
    expect(await own.door.switch('3', { adapter: 'codex' })).toEqual(err('Codex isn\'t signed in on this machine — the switch form on the agent\'s row signs it in first'));
    const keyed = agentDoor({ login: 'key', asks: 'a key' });
    expect(await keyed.door.switch('3', { adapter: 'raw-openai' })).toEqual(err('raw-openai runs on a key here — /drive login raw-openai gives its agents one, or the switch form on the agent\'s row takes it'));
    expect([plan.ran, own.ran, keyed.ran]).toEqual([[], [], []]);
  });

  it('moves it where the CLI can take it now, and offers its CLIs with where each stands', async () => {
    const ready = agentDoor(null);
    expect(await ready.door.switch('3', { adapter: 'codex', model: 'gpt-5.6-sol' })).toEqual(ok('switched'));
    expect(ready.ran).toEqual([{ adapter: 'codex', model: 'gpt-5.6-sol' }]);
    const waiting = agentDoor({ login: 'key', asks: 'a key' });
    expect((await waiting.door.switchWays('3')).map((o) => [o.id, o.login])).toEqual([['raw-openai', 'key'], ['codex', 'key']]);
  });
});

describe('/switch (task row 50)', () => {
  it('finds the provider from a model alone, and reads an effort word and the line after it', async () => {
    const t = tasks();
    expect(await switchSaid(t, ['#4', 'gpt-5.6-sol', 'ultra', 'keep', 'the', 'tests'])).toBe('#4 moved');
    expect(t.asked).toEqual([{ taskId: '4', to: { adapter: 'codex', model: 'gpt-5.6-sol', effort: 'ultra', note: 'keep the tests' } }]);
  });

  it('takes a CLI alone, a cli:model, and `default` for the dial again', async () => {
    const t = tasks();
    await switchSaid(t, ['4', 'codex']);
    await switchSaid(t, ['4', 'raw-openai:gpt-5.5', 'default']);
    expect(t.asked.map((a) => a.to)).toEqual([{ adapter: 'codex' }, { adapter: 'raw-openai', model: 'gpt-5.5', effort: '' }]);
  });

  it('moves nothing onto a model several CLIs offer: it lists each with what pays, and the id picks one', async () => {
    const t = tasks([...OFFERS, { id: 'codex-native', models: [{ model: 'gpt-5.5-2026-04-23', efforts: [] }] }]);
    const several = '2 models are called gpt-5.5: raw-openai:gpt-5.5 (your API key), codex-native:gpt-5.5-2026-04-23 (your ChatGPT plan) · /switch 4 <id> picks one';
    expect(await switchSaid(t, ['#4', 'gpt-5.5', 'high', 'keep', 'going'])).toBe(several);
    expect(t.asked).toEqual([]);
    await switchSaid(t, ['4', 'codex-native:gpt-5.5-2026-04-23']);
    await switchSaid(t, ['4', 'gpt-5-nano']);
    expect(t.asked.map((a) => a.to)).toEqual([{ adapter: 'codex-native', model: 'gpt-5.5-2026-04-23' }, { adapter: 'raw-openai', model: 'gpt-5-nano' }]);
  });

  it('lists where a task can go when it names none or one that is not here', async () => {
    const t = tasks();
    const listed = await switchSaid(t, ['4']);
    expect(listed).toContain('codex: ');
    expect(listed).toContain('/switch #4 <model|cli>');
    expect(await switchSaid(t, ['4', 'gpt-9'])).toMatch(/^no model or CLI called gpt-9/u);
    expect(await switchSaid(t, [])).toMatch(/^\/switch <task>/u);
    expect(t.asked).toEqual([]);
  });
});
