import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type Config } from '../core/config.js';
import type { UpdateShown } from '../core/update-check.js';
import { UPDATE_SAID } from '../harness/safe-update.js';
import { startUpdatePill, updatePill, type PillDeps } from './update-pill.js';

const HOW = 'curl -fsSL https://briefy.sh/install | sh';

/** A pill on a config held here: `set` moves its update block as a check would, `said` is every word it emitted. */
const pill = (o: { readonly version?: string | null; readonly update?: Partial<Config['update']>; readonly miss?: string; readonly check?: PillDeps['check']; readonly agents?: NonNullable<PillDeps['agents']>; readonly say?: (text: string) => void } = {}) => {
  const held = { config: DEFAULT_CONFIG, checks: 0 };
  const set = (u: Partial<Config['update']>): void => { held.config = { ...held.config, update: { ...held.config.update, ...u } }; };
  set(o.update ?? {});
  const said: (UpdateShown | null)[] = [];
  const p = startUpdatePill({
    how: () => HOW,
    ...(o.agents === undefined ? {} : { agents: o.agents }),
    ...(o.say === undefined ? {} : { say: o.say }),
    version: () => (o.version === undefined ? '0.2.0' : o.version),
    config: () => held.config,
    save: (patch) => Promise.resolve(void (held.config = { ...held.config, ...patch })),
    emit: (shown) => said.push(shown),
    check: o.check ?? (() => Promise.resolve(o.miss ?? '').finally(() => { held.checks += 1; })),
  });
  return { p, said, set, checks: () => held.checks, cfg: () => held.config };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the agents’ updates on the pill (2026-12-13)', () => {
  it('shows them where Briefy has no news of its own, lists them on /update, and installs them only on /update agents', async () => {
    let words: string | null = '2 agent updates', updates = 2;
    const told = vi.fn(() => { words = null; updates = 0; return Promise.resolve('Alpha 2.0.0 is out'); }), updateAll = vi.fn(() => Promise.resolve('Alpha updated')), say = vi.fn();
    const { p, said, set } = pill({ agents: { words: () => words, updates: () => updates, look: () => Promise.resolve(), told, updateAll }, say });
    expect(p.shown()).toEqual({ kind: 'agents', version: '2 agent updates', how: '/update agents' });
    set({ latest: '0.3.0' });
    expect(p.shown()?.kind).toBe('out');
    set({ latest: '' });
    expect((await p.answer()).split('\n').at(-1)).toBe('Alpha 2.0.0 is out');
    expect([p.shown(), updateAll.mock.calls.length]).toEqual([null, 0]);
    expect(await p.choose('agents')).toMatchObject({ ok: true });
    expect(said.at(-1)).toMatchObject({ kind: 'agents', version: 'Updating agents', how: '/update agents' });
    expect([await p.choose('agents'), updateAll.mock.calls.length]).toEqual([{ ok: true, value: 'the agents are updating already' }, 1]);
    await vi.waitFor(() => { expect(say).toHaveBeenCalledWith('Alpha updated'); });
    expect(p.shown()).toBeNull();
  });

  it('updates the agents first where new models are counted too, and keeps the models for the next press', async () => {
    let words = '1 agent update · 1 new model', updates = 1;
    const told = vi.fn(() => Promise.resolve('')), say = vi.fn();
    const updateAll = (): Promise<string> => { words = '1 new model'; updates = 0; return Promise.resolve('Alpha updated'); };
    const { p } = pill({ agents: { words: () => words, updates: () => updates, look: () => Promise.resolve(), told, updateAll }, say });
    expect(p.shown()?.how).toBe('/update agents');
    await p.choose('agents');
    await vi.waitFor(() => { expect(say).toHaveBeenCalledWith('Alpha updated'); });
    expect([p.shown(), told.mock.calls.length]).toEqual([{ kind: 'agents', version: '1 new model', how: '/update' }, 0]);
  });
});

describe('the update pill (2026-12-11)', () => {
  it('says the version the daemon came up on for a minute after an upgrade, never on a first run', () => {
    vi.useFakeTimers();
    const up = pill({ update: { ran: '0.1.0' } });
    expect([up.p.shown(), up.cfg().update.ran, updatePill()]).toEqual([{ kind: 'updated', version: '0.2.0', how: '' }, '0.2.0', up.p]);
    vi.advanceTimersByTime(59_000);
    expect(up.p.shown()?.kind).toBe('updated');
    vi.advanceTimersByTime(1_000);
    expect([up.p.shown(), up.said.at(-1)]).toEqual([null, null]);
    for (const ran of ['', '0.2.0', '0.3.0']) {
      const r = pill({ update: { ran } });
      expect([r.p.shown(), r.cfg().update.ran]).toEqual([null, '0.2.0']);
    }
  });

  it('says a release out once the config holds one, each change once, and an update under way over it', () => {
    const r = pill();
    r.p.settle();
    expect(r.said).toEqual([]);
    r.set({ latest: '0.3.0' });
    r.p.settle();
    r.p.settle();
    const out = { kind: 'out', version: '0.3.0', how: HOW };
    expect(r.said).toEqual([out]);
    r.p.phase({ kind: 'getting', version: '0.3.0', how: '' });
    r.p.phase(null);
    expect(r.said).toEqual([out, { kind: 'getting', version: '0.3.0', how: '' }, out]);
    r.set({ check: false });
    r.p.settle();
    expect(r.said.at(-1)).toBeNull();
  });

  it('answers `/update` with where it stands, asking the release now only where no update is under way', async () => {
    const r = pill();
    expect([await r.p.answer(), r.checks()]).toEqual(['briefy 0.2.0 is the latest · what\'s new: https://github.com/briefydev/Briefy/releases/tag/v0.2.0', 1]);
    r.set({ latest: '0.3.0' });
    expect(await r.p.answer()).toBe(`Briefy 0.3.0 is available · you have 0.2.0 · update with ${HOW} · what’s new: https://github.com/briefydev/Briefy/releases/tag/v0.3.0`);
    r.p.phase({ kind: 'restart', version: '0.3.0', how: '' });
    expect([await r.p.answer(), r.checks()]).toEqual([`Briefy 0.3.0 is installed · ${UPDATE_SAID} · what’s new: https://github.com/briefydev/Briefy/releases/tag/v0.3.0`, 2]);
    r.p.phase({ kind: 'failed', version: '0.3.0', how: 'the binary did not download' });
    expect(await r.p.answer()).toBe('Updating to 0.3.0 failed: the binary did not download · /update tries again');
    expect(r.checks()).toBe(3);
    expect(await pill({ miss: 'no answer from https://briefy.sh/latest.json' }).p.answer()).toBe('briefy 0.2.0 · the release did not answer: no answer from https://briefy.sh/latest.json');
    const doubt = 'briefy.sh names 0.2.0, and a newer release may be out';
    expect(await pill({ check: (doubted) => { doubted(doubt); return Promise.resolve(''); } }).p.answer()).toBe(`briefy 0.2.0: no newer version found · ${doubt}`);
    const off = pill({ update: { check: false } });
    expect([await off.p.answer(), off.checks()]).toEqual(['briefy 0.2.0 · update checks are off (update.check in the config)', 0]);
    expect(await pill({ version: null }).p.answer()).toBe(`this copy has no version to compare: it updates with ${HOW}`);
  });

  it('answers as the download begins, not as it ends, and says in the chat why it failed after', async () => {
    const say = vi.fn();
    const r = pill({ say, check: () => { r.p.phase({ kind: 'getting', version: '0.3.0', how: '' }); return new Promise(() => undefined); } });
    expect(await r.p.answer()).toBe(`Downloading Briefy 0.3.0 · ${UPDATE_SAID}`);
    r.p.phase({ kind: 'getting', version: '0.3.0', how: '42%' });
    expect(await r.p.answer()).toBe(`Downloading Briefy 0.3.0 · 42% · ${UPDATE_SAID}`);
    const failed = { kind: 'failed', version: '0.3.0', how: 'the binary did not download' } as const;
    r.p.phase(failed);
    r.p.phase(failed);
    expect(say.mock.calls).toEqual([['Updating to 0.3.0 failed: the binary did not download · /update tries again']]);
  });

  // 2026-12-12: the settings dialog's Updates row — one word for the check and the install, kept in the live config.
  it('keeps what a new version does: automatic, notify only, or off — and refuses any other word', async () => {
    const r = pill();
    const kept = async (word: string) => { const said = await r.p.choose(word); return [said.ok, r.cfg().update.check, r.cfg().update.auto]; };
    expect(await kept('notify')).toEqual([true, true, false]);
    expect(await kept('off')).toEqual([true, false, false]);
    expect(await kept('automatic')).toEqual([true, true, true]);
    expect(await r.p.choose('sometimes')).toEqual({ ok: false, error: 'usage: /update automatic|notify|off|agents' });
  });
});
