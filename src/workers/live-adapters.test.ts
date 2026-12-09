// Workers on your API key, live (task row 109): a key given while the daemon runs is a worker for the next task, one switched
// off takes none, and the worker offers every model the key lists, strongest first — it ran Haiku 4.5 alone. Claude Code's
// whole harness runs on your Claude key too, beside Briefy's own light worker (task row 126).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootFront } from '../harness/boot.js';
import { NOTHING_SIGNED_IN, type AuthStatus } from '../providers/auth.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { cliInstallation, planInstallation } from '../providers/cli-bins.js';
import { useKeyRing, type KeyVendor } from '../providers/keys.js';
import { tempDir } from './fixture.js';
import * as workers from './index.js';
import { adaptersFor } from './index.js';

const CLAUDE_KEY = 'sk-ant-api03-kept-in-briefy-0123456789';
const LIVE: AuthStatus = { ...NOTHING_SIGNED_IN, live: true };
const sealed = new Map<string, string>();
let off: readonly KeyVendor[] = [];
useKeyRing(null);
const ringOn = (): void => {
  useKeyRing({ sealed: (door) => sealed.get(door) ?? null, off: (vendor) => off.includes(vendor), plan: () => false });
};
const ids = (auth: AuthStatus): readonly string[] => adaptersFor(auth).map((a) => a.capability.id);

afterEach(() => {
  vi.restoreAllMocks();
  sealed.clear();
  off = [];
  useKeyRing(null);
  setCatalog(EMPTY_CATALOG);
});

describe('the worker on your API key', () => {
  it('awaits the plan CLI lookup when own-calls turns on after boot, making it available to roles without restarting', async () => {
    const found = Promise.withResolvers<string | null>();
    const lookup = vi.fn(() => found.promise);
    const installation = cliInstallation('claude', lookup);
    const ready = vi.spyOn(planInstallation, 'ready').mockImplementation(installation.ready);
    vi.spyOn(planInstallation, 'binary').mockImplementation(installation.binary);
    vi.spyOn(workers, 'loginMasksReady').mockResolvedValue(undefined);
    // Off at boot, said: own calls are on by default since the owner's decision 1 (2026-11-16), and this case turns them on.
    const booted = await bootFront({ cwd: await tempDir(), db: ':memory:', auth: NOTHING_SIGNED_IN, workers: 'none', preferred: null, ownCalls: 'off' });
    if (!booted.ok) throw new Error(booted.error);
    const b = booted.value;
    const model = 'claude-code:claude-opus-5-5';
    try {
      expect(b.tasks.ownCalls()).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
      const enabling = b.tasks.setOwnCalls('on');
      let returned = false;
      void enabling.then(() => { returned = true; });
      await vi.waitFor(() => { expect(lookup).toHaveBeenCalledExactlyOnceWith('claude'); });
      expect(returned).toBe(false);
      found.resolve('/installed/claude');
      await enabling;
      expect((await b.front.settings.line(`/role worker ${model}`)).ok).toBe(true);
      expect(b.tasks.roles().find((r) => r.role === 'worker')).toMatchObject({ model, by: 'chosen for this role' });
      ready.mockRejectedValueOnce(new Error('installation lookup failed'));
      await expect(b.tasks.setOwnCalls('on')).rejects.toThrow('installation lookup failed');
    } finally {
      found.resolve(null);
      await b.stop();
    }
  });

  it('offers the installed plan CLI only in on mode without consulting an SDK login, preserving off and key choices', () => {
    const routes = ({ sessionLogin, ownCalls, planInstalled }: { readonly sessionLogin: boolean; readonly ownCalls: boolean; readonly planInstalled: boolean }): readonly string[] =>
      adaptersFor({ ...NOTHING_SIGNED_IN, sessionLogin, messagesKey: CLAUDE_KEY }, { ownCalls, planInstalled }).map((a) => a.capability.id);
    expect(routes({ sessionLogin: false, ownCalls: true, planInstalled: true })).toEqual(['claude-code', 'claude-code-key', 'raw-anthropic']);
    expect(routes({ sessionLogin: true, ownCalls: true, planInstalled: false })).toEqual(['claude-code-key', 'raw-anthropic']);
    expect(routes({ sessionLogin: false, ownCalls: false, planInstalled: true })).toEqual(['claude-code-key', 'raw-anthropic']);
    expect(routes({ sessionLogin: true, ownCalls: false, planInstalled: false })).toEqual(['claude-code', 'claude-code-key', 'raw-anthropic']);
  });
  it('comes with a key kept while the daemon runs, and goes when it is switched off', () => {
    ringOn();
    expect(ids(LIVE)).toEqual([]);
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(ids(LIVE)).toEqual(['claude-code-key', 'raw-anthropic']);
    off = ['anthropic'];
    ringOn();
    expect(ids(LIVE)).toEqual([]);
  });

  it('is not the ring\'s on a boot that names its logins: an eval, a test, the dry run', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(ids(NOTHING_SIGNED_IN)).toEqual([]);
    expect(ids({ ...NOTHING_SIGNED_IN, messagesKey: CLAUDE_KEY })).toEqual(['claude-code-key', 'raw-anthropic']);
  });

  it('offers every model its key lists, strongest first, and starts on the strongest — Claude Code on it too, billed to it', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    setCatalog({ at: '2026-10-09T00:00:00.000Z', families: { 'anthropic-api': ['claude-haiku-4-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5'] } });
    for (const id of ['raw-anthropic', 'claude-code-key']) {
      const worker = adaptersFor(LIVE).find((a) => a.capability.id === id);
      expect([worker?.capability.models, worker?.capability.quota]).toEqual([['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-haiku-4-5'], 'api']);
    }
    // Your own CLI's room is on your plan's sign-in alone.
    expect(adaptersFor(LIVE).find((a) => a.capability.id === 'claude-code-key')?.room).toBeUndefined();
  });

  it('names the dated slots before its key has listed anything', () => {
    sealed.set('api-key:anthropic', CLAUDE_KEY);
    ringOn();
    expect(adaptersFor(LIVE)[0]?.capability.models[0]).toBe('claude-opus-5-5');
  });
});
