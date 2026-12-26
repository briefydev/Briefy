// A Kimi tab with no sandbox: Briefy's plugin in the user's own list while a tab needs it, and what its row says.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readConfig, writeConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { RoomPermit } from './adapter.js';
import { tempDir } from './fixture.js';
import { roomHookCommand, UNTAKEN } from './hooks.js';
import { unjailed } from './jail.js';
import { boxesUnder, KIMI_OWN, KIMI_READS, leftInKimi, onOwnHome } from './kimi-own.js';
import { OWN, tabDoor, written } from './own-fixture.js';
import { NeedsSandbox } from './own-start.js';
import { TerminalEnvironment } from './terminal-env.js';

const LIST = join('plugins', 'installed.json');
const plugin = (id: string, more: object = {}): object => ({ id, root: `/plugins/${id}`, source: 'local-path', enabled: true, installedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', originalSource: `/plugins/${id}`, ...more });
/** A list as Kimi writes it. */
const listOf = (...plugins: readonly object[]): string => JSON.stringify({ version: 1, plugins }, null, 2);
const says = (hookIn: Readonly<Record<string, string>>): Promise<unknown> => writeConfig(paths.config, { hookIn });

/** The user's own Kimi home with this list, null for none, and tabs on it. */
const theirs = async (list: string | null) => {
  const kimi = await tempDir(), file = join(kimi, LIST), env = { KIMI_CODE_HOME: kimi };
  if (list !== null) written(kimi, { [LIST]: list });
  const now = (): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  const opens = async (opening = { session: '', resume: false, token: null }) => {
    const home = await tempDir(), said = await tabDoor('kimi').prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, environment: TerminalEnvironment.from(env), opening });
    return { home, said, row: (heard: readonly string[] = [], session = '') => KIMI_OWN.hookOff({ env, home, heard: new Set(heard), session: () => session }), ends: () => KIMI_OWN.ended({ home }) };
  };
  return { kimi, file, env, now, opens, has: () => now()?.includes('briefy-tab') === true };
};
/** A tab of a user who said yes and has a plugin of their own. */
const besideMine = async () => {
  await says({ kimi: 'yes' });
  const t = await theirs(listOf(plugin('mine')));
  return { t, tab: await t.opens() };
};

afterEach(async () => { vi.unstubAllEnvs(); await says({}); });

describe('the user’s list of plugins', () => {
  it.each([['no list', null], ['an empty one', listOf()], ['one with plugins of theirs', listOf(plugin('mine'), plugin('off', { enabled: false }))], ['one in another spacing', '{"plugins":[ ], "version":1}\n']])('has Briefy’s while a tab is open, and is byte for byte as it was after the last: %s', async (_what, list) => {
    await says({ kimi: 'yes' });
    const t = await theirs(list), one = await t.opens(), two = await t.opens();
    expect([one.said, t.has(), t.now()?.split('briefy-tab').length]).toEqual([['Kimi runs on your own settings and sign-in, as in your terminal'], true, 2]);
    expect([await one.ends(), t.has()]).toEqual([[], true]);
    expect([await two.ends(), t.now()]).toEqual([[], list]);
  });

  it('keeps what another Kimi wrote there meanwhile, and gets Briefy’s back beside it', async () => {
    const { t, tab } = await besideMine();
    written(t.kimi, { [LIST]: listOf(plugin('mine'), plugin('newer')) });
    expect([await tab.row(), t.has(), t.now()?.includes('newer')]).toEqual([null, true, true]);
    await tab.ends();
    expect(t.now()).toBe(listOf(plugin('mine'), plugin('newer')));
    // A tab that ended puts nothing back.
    expect([await tab.row(), t.now()]).toEqual([null, listOf(plugin('mine'), plugin('newer'))]);
  });

  it('is left as it is where it cannot take the plugin, and the row says so', async () => {
    await says({ kimi: 'yes' });
    for (const list of ['not a list', '{"version":2,"plugins":[]}', '{"version":1,"plugins":{}}']) {
      const t = await theirs(list);
      await expect(t.opens()).rejects.toThrow(NeedsSandbox);
      expect(t.now()).toBe(list);
    }
  });

  it('is left alone at a start of Briefy’s while a tab is open', async () => {
    await says({ kimi: 'yes' });
    const t = await theirs(listOf(plugin('mine'))), tab = await t.opens();
    vi.stubEnv('KIMI_CODE_HOME', t.kimi);
    expect([await leftInKimi(), t.has()]).toEqual([null, true]);
    await tab.ends();
    expect([await leftInKimi(), t.now()]).toEqual([null, listOf(plugin('mine'))]);
  });
});

describe('the question about it', () => {
  const asks = (said: Awaited<ReturnType<RoomPermit>>) => vi.fn<RoomPermit>(() => Promise.resolve(said));
  it.each([['a yes', 'allow', null, { kimi: 'yes' }], ['a no', 'deny', /you chose to leave/u, { kimi: 'no' }]] as const)('is asked once at this machine, with %s', async (_what, said, why, kept) => {
    const t = await theirs(null), ask = asks(said), boxes = boxesUnder('/none'), wanted: unknown = why === null ? null : expect.stringMatching(why);
    expect([await boxes({ repo: '/w', env: t.env, ask }), await boxes({ repo: '/w', env: t.env, ask })]).toEqual([wanted, wanted]);
    expect(ask.mock.calls.map(([req, , how]) => [req.what.includes(t.file), how])).toEqual([[true, { here: true, answers: { allow: 'add it', deny: 'leave my Kimi as it is' } }]]);
    expect((await readConfig(paths.config)).hookIn).toEqual(kept);
    expect(t.now()).toBe(null);
  });

  it('is asked again with the next tab where nobody answered, and this one has the sandbox', async () => {
    const t = await theirs(null), ask = asks(null), boxes = boxesUnder('/none');
    for (let n = 0; n < 2; n += 1) expect(await boxes({ repo: '/w', env: t.env, ask })).toMatch(/no answer from you yet/u);
    expect(ask).toHaveBeenCalledTimes(2);
    await expect(t.opens()).rejects.toThrow(NeedsSandbox);
    expect(t.now()).toBe(null);
  });

  it('is one for tabs opened together, and the next of them asks where nobody answered the first', async () => {
    const t = await theirs(null), boxes = boxesUnder('/none'), says: ((said: 'allow' | null) => void)[] = [];
    const ask = vi.fn<RoomPermit>(() => new Promise((resolve) => { says.push(resolve); }));
    const both = Promise.all([boxes({ repo: '/w', env: t.env, ask }), boxes({ repo: '/w', env: t.env, ask })]);
    await vi.waitFor(() => { expect(says).toHaveLength(1); });
    says[0]?.(null);
    await vi.waitFor(() => { expect(says).toHaveLength(2); });
    const third = boxes({ repo: '/w', env: t.env, ask });
    says[1]?.('allow');
    expect([await both, await third]).toEqual([[expect.stringMatching(/no answer from you yet/u), null], null]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['no sign-in and no provider', {}, {}, true], ['a sign-out behind it', { 'config.toml': 'telemetry = false\n[providers]\n' }, {}, true],
    ['a provider', { 'config.toml': '[providers."managed:kimi-code"]\ntype = "kimi"\n' }, {}, false], ['a model in the terminal’s variables', {}, { KIMI_MODEL_NAME: 'm' }, false],
  ])('is not asked for a tab that runs on Briefy’s key, as the user’s Kimi has %s', async (_what, files, env, onKey) => {
    const t = await theirs(null), ask = asks('allow'), at = { repo: '/w', env: { ...t.env, ...env }, ask };
    written(t.kimi, files);
    expect(await boxesUnder('/none')({ ...at, keyed: true })).toEqual(onKey ? expect.stringMatching(/key you gave Briefy/u) : null);
    expect([ask.mock.calls.length, KIMI_OWN.paysOwn(at.env)]).toEqual([onKey ? 0 : 1, !onKey]);
    // With no key at Briefy the tab opens all the same, and the user signs in there.
    expect(await boxesUnder('/none')({ ...at, keyed: false })).toBe(null);
  });

  it('is left to the start itself where nobody can be asked', async () => {
    const t = await theirs(null);
    expect(await boxesUnder('/none')({ repo: '/w', env: t.env })).toBe(null);
    await expect(t.opens()).rejects.toThrow(/no answer from you yet/u);
  });

  it.each([['[hooks]\nallow_managed_only = true\n', /organization/u], ['[plugins]\nallow_managed_only = true\n', /organization/u], ['[hooks]\ndisabled = ["PreToolUse"]\n', /organization/u], ['[hooks]\ndisabled = ["Stop"]\n', null]])('is not asked where an organization keeps the hook from running: %s', async (policy, why) => {
    await says({ kimi: 'yes' });
    const managed = await tempDir(), t = await theirs(null), ask = asks('allow');
    written(managed, { 'policy.toml': policy });
    expect(await boxesUnder(managed)({ repo: '/w', env: t.env, ask })).toEqual(why === null ? null : expect.stringMatching(why));
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('its row', () => {
  const ran = (id: string, { at = Date.now() + 1000, failed = false } = {}): string => JSON.stringify({ type: 'context.append_loop_event', agentId: 'main', event: { type: 'tool.result', toolCallId: id, result: { output: 'x', ...(failed ? { isError: true } : {}) } }, time: at });
  const recordIn = (kimi: string, lines: readonly string[], agent = 'main'): void => { written(kimi, { [join('sessions', 'wd_w_1', 's-1', 'agents', agent, 'wire.jsonl')]: lines.map((line) => `${line}\n`).join('') }); };

  it('says that a call ran which the hook did not tell of, until the next that it did', async () => {
    await says({ kimi: 'yes' });
    const t = await theirs(listOf()), tab = await t.opens(), lines = [ran('before', { at: 1 }), ran('a')];
    recordIn(t.kimi, lines);
    expect(await tab.row(['a'], 's-1')).toBe(null);
    lines.push(ran('b'));
    recordIn(t.kimi, lines);
    expect(await tab.row(['a'], 's-1')).toMatch(/reload/u);
    lines.push(ran('c'));
    recordIn(t.kimi, lines);
    expect(await tab.row(['a', 'c'], 's-1')).toBe(null);
    await tab.ends();
  });

  it('counts a subagent’s calls, and none that ran before the tab or failed', async () => {
    await says({ kimi: 'yes' });
    const t = await theirs(listOf()), tab = await t.opens();
    recordIn(t.kimi, [ran('before', { at: 1 }), ran('refused', { failed: true })]);
    expect(await tab.row([], 's-1')).toBe(null);
    recordIn(t.kimi, [ran('inner')], 'agent-1');
    expect([await tab.row(['inner'], 's-1'), await tab.row([], 's-1')]).toEqual([null, expect.stringMatching(/reload/u)]);
    await tab.ends();
  });

  it('says that the user switched the plugin off, and a tab opened meanwhile has the sandbox', async () => {
    const { t, tab } = await besideMine();
    written(t.kimi, { [LIST]: t.now()?.replace('"enabled":true', '"enabled":false') ?? '' });
    expect(await tab.row()).toMatch(/switched off/u);
    await expect(t.opens()).rejects.toThrow(/switched off/u);
    expect(t.has()).toBe(true);
    await tab.ends();
    expect(t.now()).toBe(listOf(plugin('mine')));
  });
});

describe('its start', () => {
  it('asks about trust where the user’s Kimi keeps no yes for the folder', async () => {
    const t = await theirs(null), cwd = await tempDir(), at = { home: '/tab', cwd, own: OWN, env: t.env };
    expect(KIMI_OWN.trust(at)).toBe('asks');
    written(t.kimi, { [join('workspace-trust', `wd_${basename(cwd).toLowerCase()}_${createHash('sha256').update(cwd).digest('hex').slice(0, 12)}`)]: '{}' });
    expect(KIMI_OWN.trust(at)).toBe('trusted');
    rmSync(join(t.kimi, 'workspace-trust'), { recursive: true });
    written(t.kimi, { 'config.toml': '[workspace]\nrequire_trust = false\n' });
    expect(KIMI_OWN.trust(at)).toBe('trusted');
  });

  it('gives Kimi its variables alone, and a hook of a call that ends before Kimi would end it', async () => {
    const home = await tempDir(), env = onOwnHome({ home, facts: '/f' });
    expect(Object.keys(env)).toEqual(['BRIEFY_KIMI_HOOKS', 'KIMI_CODE_NO_AUTO_UPDATE']);
    const command = readFileSync(join(home, 'kimi-hooks', 'PreToolUse'), 'utf8');
    expect(command).toBe(`${roomHookCommand('/f', 'PreToolUse', { reads: KIMI_READS })}\n`);
    expect([command.includes('l=$((d+590))'), command.includes('l=$((d+655))')]).toEqual([true, false]);
    expect(UNTAKEN.unanswered).toContain('has not answered');
  });

  it('says where a conversation from the sandbox stays, and starts a new one', async () => {
    await says({ kimi: 'yes' });
    const t = await theirs(null), tab = await t.opens({ session: 'k-1', resume: true, token: null });
    expect(tab.said).toEqual(['this is a new conversation: the one before stays in the sandbox and cannot be opened here', 'Kimi runs on your own settings and sign-in, as in your terminal']);
    await tab.ends();
  });
});

it.each([
  ['Bash', { command: 'git push', cwd: '/x' }, [{ kind: 'shell', command: 'git push', asYou: true, from: '/x' }]], ['Read', { path: '.env' }, [{ kind: 'read', path: '.env' }]], ['Write', { path: 'a' }, [{ kind: 'edit', path: 'a' }]],
  ['Edit', { path: 'a' }, [{ kind: 'edit', path: 'a' }]], ['Grep', { pattern: 'x', path: '.env' }, [{ kind: 'read', path: '.env' }]], ['Grep', { pattern: 'x' }, []], ['WebSearch', { query: 'x' }, []], ['mcp__mine__do', { path: 'a' }, []],
])('reads Kimi’s calls by their own fields: %s %j', (tool, input, calls) => { expect(KIMI_READS.callsIn(tool, input, '')).toEqual(calls); });
