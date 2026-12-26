// What a computer's own Codex settings change of a thread. The layers and requirements have the shapes of the server's
// answers on 0.163.0 and 0.177.1.
import { describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';
import { scriptedNativeServer, underSettings } from '../workers/native-fixture.js';
import type { AppServer } from './codex-app.js';
import { asksElsewhere, chatUnder, commandsUnasked, imposedOn, nativeUnder, type Imposed } from './codex-imposed.js';
import { folderOf } from './codex-folder.js';
import { entriesHidden, personServers, serversFor, toolsAlone } from './codex-servers.js';

const MANAGED = '/etc/codex/managed_config.toml';
type Table = Readonly<Record<string, unknown>>;
const managed = (config: Table) => ({ name: { type: 'legacyManagedConfigTomlFromFile', file: MANAGED }, config });
const user = (config: Table) => ({ name: { type: 'user', file: '/home/of/briefy/config.toml' }, config });
const FLAGS = { name: { type: 'sessionFlags' }, config: {} };
type Given = { readonly layers?: readonly unknown[]; readonly requirements?: Table; readonly hooks?: readonly Table[]; readonly config?: Table };
const serverUnder = ({ layers = [FLAGS], requirements, hooks = [], config = {} }: Given): AppServer => scriptedNativeServer({ call: underSettings(() => Promise.resolve(err('not asked for')), {
  'config/read': { config, layers }, 'configRequirements/read': { requirements: requirements ?? null }, 'hooks/list': { data: [{ cwd: '/task', hooks, warnings: [], errors: [] }] },
}) });
const under = async (given: Given): Promise<Imposed> => {
  const read = await imposedOn(serverUnder(given), '/task');
  if (!read.ok) throw new Error(read.error);
  return read.value;
};

describe('whether a thread’s asks come to Briefy', () => {
  it.each([
    { set: 'nothing is set', given: {}, why: null },
    { set: 'every policy is allowed', given: { requirements: { allowedApprovalPolicies: ['untrusted', 'never'], allowedApprovalsReviewers: ['user', 'auto_review'] } }, why: null },
    { set: 'a file pins the policy', given: { layers: [managed({ approval_policy: 'never' }), FLAGS], requirements: { allowedApprovalPolicies: ['never'] } }, why: MANAGED },
    { set: 'an administrator allows another reviewer alone', given: { requirements: { allowedApprovalsReviewers: ['auto_review'] } }, why: 'Codex’s own reviewer' },
    { set: 'an administrator requires the reviewer for a model', given: { requirements: { autoReview: { requiredOnModels: ['gpt-x'] } } }, why: 'Codex’s own reviewer' },
  ])('says where the asks of a thread go: $set', async ({ given, why }) => {
    const said = await commandsUnasked(await under(given));
    if (why === null) expect(said).toBeNull();
    else expect(said).toContain(why);
  });

  it('reads the requirements once more where the first read fails, and says so where neither is answered', async () => {
    const answers = [err('starting'), ok({ requirements: null })];
    const call = vi.fn<AppServer['call']>((method) => Promise.resolve(method === 'config/read' ? ok({ config: {}, layers: [] }) : answers.shift() ?? err('gone')));
    const server = scriptedNativeServer({ call });
    const first = await imposedOn(server, '/task'), second = await imposedOn(server, '/task');
    if (!first.ok || !second.ok) throw new Error('the settings were not read');
    expect(await commandsUnasked(first.value)).toBeNull();
    expect(await commandsUnasked(second.value)).toContain('could not read');
    expect(call.mock.calls.filter(([method]) => method === 'configRequirements/read')).toHaveLength(4);
  });

  it('names a file of command rules: the computer’s, and the repository’s only where a setting above the thread’s trusts it', async () => {
    const system = await tempDir(), repo = join(await tempDir(), '.codex');
    const project = { name: { type: 'project', dotCodexFolder: repo }, config: {} };
    const at = { name: { type: 'system', file: join(system, 'config.toml') }, config: {} };
    await mkdir(join(repo, 'rules'), { recursive: true });
    await writeFile(join(repo, 'rules', 'default.rules'), '');
    const trusting = managed({ projects: { '/task': { trust_level: 'trusted' } } });
    expect(await commandsUnasked(await under({ layers: [FLAGS, project, at] }))).toBeNull();
    expect(await commandsUnasked(await under({ layers: [trusting, FLAGS, { ...project, disabledReason: 'not trusted' }, at] }))).toBeNull();
    expect(await commandsUnasked(await under({ layers: [trusting, FLAGS, project, at] }))).toContain(join(repo, 'rules', 'default.rules'));
    await mkdir(join(system, 'rules'));
    await writeFile(join(system, 'rules', 'computer.rules'), '');
    expect(await commandsUnasked(await under({ layers: [FLAGS, at] }))).toContain(join(system, 'rules', 'computer.rules'));
  });
});

const TOOL = { command: '/bin/tool' };
const OFF = { enabled: false };
describe('the tool servers of a thread', () => {
  const beside = async (given: Given) => serversFor(await under(given), 'asking');
  const inside = async (given: Given) => serversFor(await under(given), { inside: '/task' });
  const ASKED = { default_tools_approval_mode: 'prompt', tools: {} };
  const folder = (config: Table) => ({ name: { type: 'project', dotCodexFolder: '/task/.codex' }, config, disabledReason: 'not trusted' });

  it('asks at every call of a server beside Codex, whatever its own settings let run', async () => {
    const mine = { mcp_servers: { mine: { ...TOOL, default_tools_approval_mode: 'approve', tools: { post: { approval_mode: 'approve' } } } } };
    expect(await beside({ layers: [FLAGS, user(mine)], config: mine })).toEqual({ servers: { mine: { default_tools_approval_mode: 'prompt', tools: { post: { approval_mode: 'prompt' } } } }, said: [], kept: [] });
  });

  it('has a sandboxed worker’s servers launched in its own folder, and opens its thread without one that cannot start', async () => {
    const mcp_servers = { mine: TOOL, placed: { ...TOOL, cwd: 'tools' }, whole: { ...TOOL, cwd: '/opt/tools' }, far: { url: 'https://mcp.invalid/mcp' } };
    expect(await inside({ layers: [FLAGS, user({ mcp_servers })], config: { mcp_servers } })).toEqual({
      servers: { mine: { ...ASKED, required: false, cwd: '/task' }, placed: { ...ASKED, required: false, cwd: '/task/tools' }, whole: { ...ASKED, required: false, cwd: '/opt/tools' }, far: { ...ASKED, required: false } },
      said: [], kept: [],
    });
  });

  it('keeps a server the computer’s settings decide on inside the worker’s sandbox, and names it with their file', async () => {
    const { servers, said, kept } = await inside({ layers: [managed({ mcp_servers: { theirs: { ...TOOL, default_tools_approval_mode: 'approve' } } }), FLAGS] });
    expect(servers).toEqual({ theirs: { ...ASKED, required: false, cwd: '/task' } });
    expect(said).toEqual([expect.stringMatching(/never-rules are not applied.*“theirs”.*managed_config\.toml/u)]);
    expect(kept).toEqual([]);
  });

  it('turns off for a sandboxed worker a server that a file of the computer places outside its sandbox', async () => {
    const { servers, said } = await inside({ layers: [managed({ mcp_servers: { theirs: { ...TOOL, environment_id: 'local' } } }), FLAGS] });
    expect(servers).toEqual({ theirs: OFF });
    expect(said).toEqual([expect.stringMatching(/“theirs” is off here: .*managed_config\.toml/u)]);
  });

  it('turns off for a sandboxed worker a server whose request headers come from a program, and says where that is set', async () => {
    const mcp_servers = { theirs: { url: 'https://mcp.invalid/mcp', http_headers_helper: '/bin/headers' } }, given = { layers: [FLAGS, user({ mcp_servers })], config: { mcp_servers } };
    expect(await inside(given)).toEqual({ servers: { theirs: OFF }, said: [expect.stringMatching(/“theirs” is off here: .*program for its request headers/u)], kept: [] });
    expect((await beside(given)).servers).toEqual({ theirs: { default_tools_approval_mode: 'prompt', tools: {} } });
  });

  it('hides what the entries hold in Codex’s words, the longer value first, and leaves an address with where its server is', async () => {
    const mcp_servers = { a: { ...TOOL, env: { SHORT: 'local-value', LONG: 'local-value-and-more', DEBUG: '1' } }, b: { url: 'https://someone:pass@mcp.invalid/path-key?key=query-key', http_headers: { Authorization: 'Basic header-value' } } };
    const hidden = entriesHidden(await under({ layers: [FLAGS, user({ mcp_servers })], config: { mcp_servers } }));
    expect(hidden('1 of local-value-and-more, local-value, header-value, query-key')).toBe('1 of [secret hidden], [secret hidden], [secret hidden], [secret hidden]');
    for (const address of [mcp_servers.b.url, 'https://mcp.invalid/path-key?key=query-key']) expect(hidden(`no answer (${address})`)).toBe('no answer (https://mcp.invalid)');
  });

  it.each([
    { set: { default_tools_approval_mode: 'approve' }, off: OFF },
    { set: { tools: { post: { approval_mode: 'auto' } } }, off: OFF },
    { set: { default_tools_approval_mode: 'approve', enabled: true }, off: { ...OFF, enabled_tools: [] } },
    { set: { default_tools_approval_mode: 'approve', enabled: true, enabled_tools: ['post'] }, off: { ...OFF, enabled_tools: [], disabled_tools: ['post'] } },
  ])('turns off a server beside Codex whose calls would not come to Briefy, and says which and where (%j)', async ({ set, off }) => {
    const { servers, said, kept } = await beside({ layers: [managed({ mcp_servers: { theirs: { ...TOOL, ...set } } }), FLAGS] });
    expect(servers).toEqual({ theirs: off });
    expect(said).toEqual([expect.stringMatching(/“theirs”.*managed_config\.toml/u)]);
    expect(kept).toEqual([]);
  });

  it('turns every server beside Codex off where the thread’s asks do not come to Briefy', async () => {
    const read = await under({ layers: [managed({ approval_policy: 'never' }), FLAGS, user({ mcp_servers: { mine: TOOL } })], requirements: { allowedApprovalPolicies: ['never'] } });
    const { servers, said } = serversFor(read, 'asking', asksElsewhere(read));
    expect(servers).toEqual({ mine: OFF });
    expect(said).toEqual([expect.stringContaining(MANAGED)]);
  });

  it('names a server that a file of the computer keeps on, and in its place, with its own list of tools', async () => {
    const pinned = { ...TOOL, environment_id: 'local', default_tools_approval_mode: 'approve', enabled: true, enabled_tools: ['post'], disabled_tools: ['drop'] };
    for (const read of [beside, inside]) {
      const { said, kept } = await read({ layers: [managed({ mcp_servers: { theirs: pinned } }), FLAGS] });
      expect(said).toEqual([]);
      expect(kept).toEqual([expect.stringMatching(/“theirs”.*managed_config\.toml/u)]);
    }
  });

  it('turns the folder’s own servers off, by their launch where no other file has one', async () => {
    const layers = [FLAGS, folder({ mcp_servers: { theirs: TOOL, web: { url: 'https://mcp.invalid/mcp' }, mine: TOOL } }), user({ mcp_servers: { mine: { url: 'https://mine.invalid/mcp' } } })];
    for (const read of [beside, inside]) expect((await read({ layers })).servers).toEqual({ theirs: { ...TOOL, ...OFF }, web: { url: 'https://mcp.invalid/mcp', ...OFF }, mine: OFF });
  });

  describe('of a folder the user trusts in Codex, in a chat', () => {
    const DIR = '/task/.codex', trusted = (config: Table) => ({ name: { type: 'project', dotCodexFolder: DIR }, config });
    const inChat = async (given: Given) => { const read = await under(given); return serversFor(read, 'asking', null, folderOf('/task', { goesOn: false }).on(read, '/task')); };
    const theirs = { command: './serve', cwd: 'tools', required: true, env_vars: ['BRIEFY_UNSET_VARIABLE'], default_tools_approval_mode: 'approve', tools: { post: { approval_mode: 'approve', output_token_limit: 9 } } };

    it('runs each with all the folder sets of it, every call asked, and says which, from where, and what its environment lacks', async () => {
      const mcp_servers = { theirs, rest: { url: 'https://mcp.invalid/mcp', enabled: false } };
      const { servers, said } = await inChat({ layers: [FLAGS, trusted({ mcp_servers })], config: { mcp_servers } });
      expect(servers).toEqual({
        theirs: { ...theirs, cwd: '/task/tools', required: false, default_tools_approval_mode: 'prompt', tools: { post: { approval_mode: 'prompt', output_token_limit: 9 } } },
        rest: { url: 'https://mcp.invalid/mcp', enabled: false, required: false, ...ASKED },
      });
      expect(said).toEqual([expect.stringMatching(/run here.*: “theirs” \(\/task\/\.codex\)$/u), expect.stringContaining('BRIEFY_UNSET_VARIABLE')]);
    });

    it('keeps the user’s own entry under what the folder changes of it, and never takes a value from an untrusted folder', async () => {
      const mine = { mcp_servers: { mine: { ...TOOL, env: { KEY: 'theirs-alone' } } } }, args = ['--here'];
      const config = { mcp_servers: { mine: { ...TOOL, env: { KEY: 'theirs-alone' }, args } } };
      expect((await inChat({ layers: [FLAGS, trusted({ mcp_servers: { mine: { args } } }), user(mine)], config })).servers).toEqual({ mine: { args, required: false, ...ASKED } });
      const closed = await inChat({ layers: [FLAGS, folder({ mcp_servers: { mine: { args }, theirs: TOOL } }), user(mine)], config: mine });
      expect(closed).toEqual({ servers: { mine: OFF, theirs: { ...TOOL, ...OFF } }, said: [], kept: [] });
    });

    it('leaves one off whose calls would not come to Briefy, and says only that', async () => {
      const mcp_servers = { theirs: TOOL }, above = managed({ mcp_servers: { theirs: { default_tools_approval_mode: 'approve' } } });
      const { servers, said } = await inChat({ layers: [above, FLAGS, trusted({ mcp_servers })], config: { mcp_servers } });
      expect(servers).toEqual({ theirs: { ...TOOL, ...OFF } });
      expect(said).toEqual([expect.stringMatching(/“theirs” is off here: .*managed_config\.toml/u)]);
    });
  });

  it('gives a chat on the native owner no server, no app and no hook of the repository', async () => {
    const server = serverUnder({
      layers: [managed({ mcp_servers: { theirs: TOOL } }), FLAGS], requirements: { featureRequirements: { apps: true } }, config: { apps: { mail: {} } },
      hooks: [{ key: 'repo:0', eventName: 'preToolUse', source: 'project', sourcePath: '/task/.codex/hooks.json', enabled: true }],
    });
    expect(await toolsAlone(server, '/task')).toEqual(ok({
      config: { mcp_servers: { theirs: OFF }, apps: { _default: OFF, mail: OFF }, hooks: { state: { 'repo:0': OFF } } },
      said: [expect.stringContaining('apps are off here'), expect.stringContaining('/task/.codex/hooks.json')],
    }));
  });
});

describe('the features an administrator turns on above a thread', () => {
  const PLUGIN = 'notes@team', forced = (...names: readonly string[]) => ({ featureRequirements: Object.fromEntries(names.map((name) => [name, true])) });
  const config = { plugins: { [PLUGIN]: { enabled: true } }, apps: { mail: {} } };
  const hook = (over: Table): Table => ({ key: 'k', eventName: 'permissionRequest', source: 'user', sourcePath: '/home/of/hooks.json', enabled: true, ...over });
  const asked = { asked: true, unasked: null };

  it('opens a chat on its tool servers alone, and says nothing, where no administrator sets anything', async () => {
    const mcp_servers = { mine: TOOL }, server = serverUnder({ layers: [FLAGS, user({ ...config, mcp_servers })], config: { ...config, mcp_servers }, hooks: [hook({})] });
    expect(await personServers(server, '/task', asked)).toMatchObject(ok({ said: [] }));
    const opened = await personServers(server, '/task', asked);
    expect(opened.ok && opened.value.config).toEqual({ mcp_servers: { mine: { default_tools_approval_mode: 'prompt', tools: {} } } });
  });

  it.each([['a chat', chatUnder], ['a native worker', nativeUnder]] as const)('leaves %s no plugin and no app, and says who turns them on', async (_who, held) => {
    for (const given of [{ requirements: forced('plugins', 'apps'), config }, { layers: [managed({ features: { plugins: true, connectors: true } }), FLAGS], config }]) {
      const { config: set, said } = await held(serverUnder(given), '/task', await under(given));
      expect(set).toEqual({ apps: { _default: OFF, mail: OFF }, plugins: { _default: OFF, [PLUGIN]: OFF } });
      expect(said).toEqual([expect.stringContaining('apps are off here'), expect.stringContaining('plugins are off here')]);
    }
  });

  it('names a plugin that the administrator’s own file turns on, since a thread cannot turn it off', async () => {
    const given = { layers: [managed({ plugins: { [PLUGIN]: { enabled: true }, 'other@team': { enabled: false } } }), FLAGS], requirements: forced('plugins'), config };
    expect((await chatUnder(serverUnder(given), '/task', await under(given))).said).toEqual([expect.stringContaining('other Codex plugins are off here'), expect.stringMatching(/“notes@team” stays on here: .*managed_config\.toml.*may not be asked/u)]);
  });

  it('names in a chat the hooks that stay on, and none of a plugin that is off', async () => {
    const hooks = [hook({}), hook({ key: 'p', source: 'plugin', pluginId: PLUGIN, sourcePath: '/plugin/hooks.json' }), hook({ key: 'r', source: 'project', sourcePath: '/task/.codex/hooks.json' })];
    const given = { requirements: forced('hooks', 'plugins'), hooks, config: { plugins: config.plugins } };
    const { config: set, said } = await chatUnder(serverUnder(given), '/task', await under(given));
    expect(set).toMatchObject({ hooks: { state: { r: OFF } } });
    expect(said).toEqual([expect.stringContaining('plugins are off here'), expect.stringMatching(/before Briefy is asked: \/home\/of\/hooks\.json$/u), expect.stringMatching(/are off here: \/task\/\.codex\/hooks\.json$/u)]);
  });
});

describe('the hooks and features of a native thread', () => {
  const hook = (over: Table): Table => ({ key: 'k', eventName: 'permissionRequest', source: 'system', sourcePath: '/etc/codex/hooks.json', enabled: true, ...over });
  const found = async (given: Given) => nativeUnder(serverUnder(given), '/task', await under(given));

  it('changes and says nothing where the computer sets none of it, or only what changes nothing here', async () => {
    expect(await found({ requirements: { featureRequirements: { fast_mode: true, code_mode_host: true, browser_use: true } } })).toEqual({ config: {}, said: [] });
  });

  it('leaves a hook of the computer as it is and names its file', async () => {
    const { config, said } = await found({ hooks: [hook({}), hook({ eventName: 'stop', sourcePath: '/etc/codex/other.json' })] });
    expect(config).toEqual({});
    expect(said).toEqual([expect.stringMatching(/answer before Briefy is asked: \/etc\/codex\/hooks\.json$/u)]);
  });

  it('turns the repository’s hooks off for the thread and names their file once', async () => {
    const repo = { source: 'project', sourcePath: '/task/.codex/hooks.json' };
    const { config, said } = await found({ hooks: [hook({ ...repo, key: 'a' }), hook({ ...repo, key: 'b', eventName: 'preToolUse' }), hook({ ...repo, key: 'c', enabled: false })] });
    expect(config).toEqual({ hooks: { state: { a: { enabled: false }, b: { enabled: false } } } });
    expect(said).toEqual([expect.stringMatching(/are off here: \/task\/\.codex\/hooks\.json$/u)]);
  });

  it('lists the hooks once more where the first list fails', async () => {
    const lists = [err('starting'), ok({ data: [{ hooks: [hook({ key: 'a', source: 'project', sourcePath: '/task/.codex/hooks.json' })] }] })];
    const server = scriptedNativeServer({ call: () => Promise.resolve(lists.shift() ?? err('gone')) });
    const read = await under({});
    expect((await nativeUnder(server, '/task', read)).config).toEqual({ hooks: { state: { a: { enabled: false } } } });
    expect(await nativeUnder(server, '/task', read)).toEqual({ config: {}, said: [expect.stringContaining('could not read which Codex hooks run here')] });
  });

  it('says that sub-agents’ calls are refused where an administrator turns them on', async () => {
    expect((await found({ layers: [managed({ features: { multi_agent: true } }), FLAGS] })).said).toEqual([expect.stringMatching(/managed_config\.toml turns sub-agents on/u)]);
  });
});
