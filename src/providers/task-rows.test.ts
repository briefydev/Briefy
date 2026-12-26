// The rows a worker or a reviewer can be put on where the chat's own Codex row runs no task: what each sign-in gives, and
// that a key is never shown as a plan. Nothing here reads a login: the ring and the catalog are stood in.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTHING_SIGNED_IN, type AuthStatus } from './auth.js';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import { planWorkerOf, useKeyRing } from './keys.js';
import { withTaskRows } from './task-rows.js';

const LIVE: AuthStatus = { ...NOTHING_SIGNED_IN, live: true };
const KEY = 'sk-kept-in-briefy-0123456789';
const row = (id: string) => ({ id, quota: 'plan' as const });
const CHAT = [row('claude-binary:cli'), row('codex-native-thread:cli'), row('acp:cursor'), row('claude-binary:claude-opus-5-5')];

/** What Briefy holds for OpenAI: its ChatGPT plan, a sealed key, both or neither. */
const holding = (o: { readonly plan?: boolean; readonly key?: boolean }): void => {
  useKeyRing({ sealed: (door) => (o.key === true && door === 'api-key:openai' ? KEY : null), off: () => false, plan: () => o.plan === true });
};
const added = (chats: readonly { readonly id: string; readonly quota: 'plan' }[] = CHAT, auth = LIVE) =>
  withTaskRows(auth, chats, {}).flatMap((r) => ('taskOnly' in r ? [[r.id, r.taskOnly, r.quota, r.login?.billing]] : []));

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', '');
  setCatalog({ at: 'today', families: { 'codex-thread': ['gpt-a', 'gpt-b'] } });
});
afterEach(() => {
  useKeyRing(null);
  setCatalog(EMPTY_CATALOG);
  vi.unstubAllEnvs();
});

describe('the rows that run tasks', () => {
  it('are one Codex row that waits on its sign-in, where Codex is installed and nothing here runs it', () => {
    holding({});
    expect(added()).toEqual([['codex-thread:cli', 'sign-in', 'plan', 'plan']]);
    expect(added([row('claude-binary:cli')])).toEqual([]);
  });

  it('are Codex and its models on the plan, beside the CLIs and after the other models, from the next look on', () => {
    holding({ plan: true });
    expect(added()).toEqual([['codex-thread:cli', 'ready', 'plan', 'plan'], ['codex-thread:gpt-a', 'ready', 'plan', undefined], ['codex-thread:gpt-b', 'ready', 'plan', undefined]]);
    expect(withTaskRows(LIVE, CHAT, {}).map((r) => r.id)).toEqual(['claude-binary:cli', 'codex-native-thread:cli', 'codex-thread:cli', 'acp:cursor', 'claude-binary:claude-opus-5-5', 'codex-thread:gpt-a', 'codex-thread:gpt-b']);
  });

  it('are one row billed to the key where a key alone runs Codex', () => {
    holding({ key: true });
    expect(added()).toEqual([['codex-thread:cli', 'ready', 'api', 'api']]);
    holding({ key: true, plan: true });
    expect(added()[0]).toEqual(['codex-thread:cli', 'ready', 'plan', 'plan']);
  });

  it('are not added where the chat’s own list has the signed-in models, nor on a scripted login', () => {
    holding({ plan: true });
    const kept = [row('codex-thread:gpt-a')];
    expect(withTaskRows(LIVE, kept, {})).toBe(kept);
    expect(added(CHAT, { ...LIVE, scripted: true })).toEqual([]);
  });

  it('show an installed Codex a kept chat does not list, by its login as last read', () => {
    holding({});
    const rows = withTaskRows(LIVE, [row('claude-session:claude-opus-5-5')], { 'codex-native-thread:cli': { signedIn: true, billing: 'plan', plan: 'ChatGPT' } });
    expect(rows.map((r) => r.id)).toContain('codex-thread:cli');
  });
});

it('names a worker for the installed Codex chat on the plan alone, never on a key', () => {
  const named = (): readonly (string | null)[] => ['codex-native-thread:cli', 'codex-native-thread:gpt-a', 'claude-binary:cli', ''].map((chat) => planWorkerOf(chat));
  holding({ key: true });
  expect(named()).toEqual([null, null, null, null]);
  holding({ key: true, plan: true });
  expect(named()).toEqual(['codex', null, null, null]);
});
