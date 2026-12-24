// Workers on your API key, live (task row 109): a key given while the daemon runs is a worker for the next task, one switched
// off takes none, and the worker offers every model the key lists, strongest first — it ran Haiku 4.5 alone. Claude Code's
// whole harness runs on your Claude key too, beside Briefy's own light worker (task row 126).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { NOTHING_SIGNED_IN, type AuthStatus } from '../providers/auth.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { useKeyRing, type KeyVendor } from '../providers/keys.js';
import { adaptersFor, signedOutWorkers } from './index.js';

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
  it('offers the installed plan CLI where it is installed, without consulting an SDK login, beside the key’s choices', () => {
    const routes = ({ sessionLogin, planInstalled }: { readonly sessionLogin: boolean; readonly planInstalled: boolean }): readonly string[] =>
      adaptersFor({ ...NOTHING_SIGNED_IN, sessionLogin, messagesKey: CLAUDE_KEY }, { planInstalled }).map((a) => a.capability.id);
    expect(routes({ sessionLogin: false, planInstalled: true })).toEqual(['claude-code', 'claude-code-key', 'raw-anthropic']);
    expect(routes({ sessionLogin: true, planInstalled: false })).toEqual(['claude-code-key', 'raw-anthropic']);
  });
  // The role table says why a chosen Codex worker is absent: it waits on Briefy's own ChatGPT sign-in.
  it('names Codex as waiting on a sign-in exactly while it is not among the workers', () => {
    const said = (o: { readonly codexLogin: boolean }) => [ids({ ...NOTHING_SIGNED_IN, ...o }).includes('codex'), signedOutWorkers({ ...NOTHING_SIGNED_IN, ...o }).map((w) => w.id)];
    expect([said({ codexLogin: false }), said({ codexLogin: true })]).toEqual([[false, ['codex']], [true, []]]);
  });
  it('lets no worker start open yet', () => {
    const all = adaptersFor({ ...NOTHING_SIGNED_IN, messagesKey: CLAUDE_KEY, responsesKey: 'sk-kept-in-briefy', codexLogin: true, ollama: true, ollamaModels: ['local'], nativeCodex: ok({ command: '/installed/codex', args: [] }) }, { planInstalled: true });
    expect(all.map((a) => a.capability.id)).toEqual(expect.arrayContaining(['claude-code', 'claude-code-key', 'codex', 'codex-native', 'raw-ollama', 'raw-openai', 'raw-anthropic']));
    expect(all.filter((a) => a.capability.mayOpen !== undefined).map((a) => a.capability.id)).toEqual([]);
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
