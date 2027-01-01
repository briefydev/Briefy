import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUT_OFF, whyCut } from '../core/cut-off.js';
import { err, ok } from '../core/result.js';
import type { SwitchTo } from '../core/rpc.js';
import { capabilityNamed } from '../evals/kit.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import type { RoomWay } from './room-login.js';
import type { RoomCliOffer } from './rooms-api.js';
import { offersOf, switchDoor, switchSaid } from './switch-door.js';

const OFFERS: readonly RoomCliOffer[] = [
  { id: 'raw-openai', paid: 'your API key', models: [{ model: 'gpt-5.5', efforts: ['low', 'high', 'max'] }, { model: 'gpt-5-nano', efforts: [] }] },
  { id: 'codex', paid: 'your ChatGPT plan', models: [{ model: 'gpt-5.6-sol', efforts: ['low', 'high', 'ultra'] }] },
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

/** A task on a CLI that offers none of these. */
const elsewhere = (): string => '';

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

  it('moves none for a phone cut off while the gate was asked', async () => {
    const { door, ran } = agentDoor(null), phone = new AbortController();
    const switching = door.switch('3', { adapter: 'codex' }, whyCut(phone.signal));
    phone.abort();
    expect([await switching, ran]).toEqual([err(CUT_OFF), []]);
  });

  it('moves it where the CLI can take it now, and offers its CLIs with where each stands', async () => {
    const ready = agentDoor(null);
    expect(await ready.door.switch('3', { adapter: 'codex', model: 'gpt-5.6-sol' })).toEqual(ok('switched'));
    expect(ready.ran).toEqual([{ adapter: 'codex', model: 'gpt-5.6-sol' }]);
    const waiting = agentDoor({ login: 'key', asks: 'a key' });
    expect((await waiting.door.switchWays('3')).map((o) => [o.id, o.login])).toEqual([['raw-openai', 'key'], ['codex', 'key']]);
  });
});

describe('what pays, on the answer of a switch', () => {
  it('is said whichever way the CLI was named, on every door, and not for a plan', async () => {
    const { door, ran } = agentDoor(null);
    for (const word of ['raw-openai', 'raw-openai:gpt-5.5', 'gpt-5.5']) expect(await switchSaid(door, ['3', word], elsewhere), word).toEqual(ok('switched · paid by your API key'));
    expect(await door.switch('3', { adapter: 'raw-openai' })).toEqual(ok('switched · paid by your API key'));
    expect(await door.switch('3', { adapter: 'codex' })).toEqual(ok('switched'));
    expect(ran).toHaveLength(5);
  });

  it('is on each offer of a worker’s adapters', () => {
    const adapters = (['raw-openai', 'raw-ollama', 'codex-native'] as const).map((id) => ({ capability: capabilityNamed(id, 'plan'), spawn: vi.fn() }));
    expect(offersOf(adapters).map((o) => o.paid)).toEqual(['your API key', 'this machine', 'your ChatGPT plan']);
  });
});

describe('/switch (task row 50)', () => {
  it('finds the provider from a model alone, and reads an effort word and the line after it', async () => {
    const t = tasks();
    expect(await switchSaid(t, ['#4', 'gpt-5.6-sol', 'ultra', 'keep', 'the', 'tests'], elsewhere)).toEqual(ok('#4 moved'));
    expect(t.asked).toEqual([{ taskId: '4', to: { adapter: 'codex', model: 'gpt-5.6-sol', effort: 'ultra', note: 'keep the tests' } }]);
  });

  it('takes a CLI alone, a cli:model, and `default` for the dial again', async () => {
    const t = tasks();
    await switchSaid(t, ['4', 'codex'], elsewhere);
    await switchSaid(t, ['4', 'raw-openai:gpt-5.5', 'default'], elsewhere);
    expect(t.asked.map((a) => a.to)).toEqual([{ adapter: 'codex' }, { adapter: 'raw-openai', model: 'gpt-5.5', effort: '' }]);
  });

  it('lists the CLIs that offer one model where one may bill you, moves nothing, and keeps the effort and the line to send', async () => {
    const native = { id: 'codex-native', paid: 'your ChatGPT plan', models: [{ model: 'gpt-5.5-2026-04-23', efforts: [] }] } as const;
    const t = tasks([...OFFERS, native]);
    const said = '2 models are called gpt-5.5: raw-openai:gpt-5.5 (your API key), codex-native:gpt-5.5-2026-04-23 (your ChatGPT plan) · `/switch 4 <id> high keep going` picks one';
    expect(await switchSaid(t, ['#4', 'gpt-5.5', 'high', 'keep', 'going'], elsewhere)).toEqual(ok(said));
    const unknown = tasks([native, { id: 'gemini', models: [{ model: 'gpt-5.5', efforts: [] }] }]);
    expect(await switchSaid(unknown, ['4', 'gpt-5.5'], elsewhere)).toEqual(ok('2 models are called gpt-5.5: codex-native:gpt-5.5-2026-04-23 (your ChatGPT plan), gemini:gpt-5.5 (what pays is not known here) · `/switch 4 <id>` picks one'));
    expect([t.asked, unknown.asked]).toEqual([[], []]);
    await switchSaid(t, ['4', 'codex-native:gpt-5.5-2026-04-23'], elsewhere);
    await switchSaid(t, ['4', 'gpt-5-nano'], elsewhere);
    expect(t.asked.map((a) => a.to)).toEqual([{ adapter: 'codex-native', model: 'gpt-5.5-2026-04-23' }, { adapter: 'raw-openai', model: 'gpt-5-nano' }]);
  });

  it('asks nothing where the task’s own CLI offers the model, or where no CLI that does bills a key', async () => {
    const luna = (id: 'codex' | 'codex-native' | 'raw-openai' | 'raw-ollama', paid: string): RoomCliOffer => ({ id, paid, models: [{ model: 'gpt-5.6-luna', efforts: [] }] });
    const billed = tasks([luna('raw-openai', 'your API key'), luna('codex', 'your ChatGPT plan')]);
    await switchSaid(billed, ['4', 'gpt-5.6-luna', 'high'], () => 'codex');
    expect(billed.asked.map((a) => a.to)).toEqual([{ adapter: 'codex', model: 'gpt-5.6-luna', effort: 'high' }]);
    const free = tasks([luna('codex-native', 'your ChatGPT plan'), luna('raw-ollama', 'this machine')]);
    await switchSaid(free, ['4', 'gpt-5.6-luna'], elsewhere);
    expect(free.asked.map((a) => a.to)).toEqual([{ adapter: 'codex-native', model: 'gpt-5.6-luna' }]);
  });

  it('lists where a task can go when it names none or one that is not here', async () => {
    const t = tasks();
    const listed = await switchSaid(t, ['4'], elsewhere);
    expect(listed.ok && listed.value).toContain('codex: ');
    expect(listed.ok && listed.value).toContain('/switch #4 <model|cli>');
    // A name nothing offers is a refusal, with the list in the same words; the usage line is an answer.
    const unknown = await switchSaid(t, ['4', 'gpt-9'], elsewhere);
    expect(!unknown.ok && unknown.error).toMatch(/^no model or CLI called gpt-9 — \/switch #4 <model\|cli>/u);
    const bare = await switchSaid(t, [], elsewhere);
    expect(bare.ok && bare.value).toMatch(/^\/switch <task>/u);
    expect(t.asked).toEqual([]);
  });
});
