// What a tab in the sandbox takes of the user's own OpenCode and Kilo setup, and what its row says it leaves out.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from './fixture.js';
import { roomOnlyAdapters } from './index.js';
import { unjailed, type Jail } from './jail.js';
import { needs } from './jail-fixture.js';
import { kiloHome } from './kilo-room.js';
import { opencodeHome } from './opencode-room.js';
import { objectIn } from './room-home.js';

// `HOME` of the test's own is the home: the runtime may have read the real one already.
vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => process.env['HOME'] ?? os.homedir() }; });
const HOMES = { opencode: opencodeHome, kilo: kiloHome } as const;
type Tab = { readonly reads?: (path: string) => boolean; readonly version?: string; readonly backend?: Jail['backend'] };
/** What the row says of the texts a start of `cli` lays in the tab's home. */
const laidAgain = async (cli: keyof typeof HOMES, { home, cwd, reads = () => true, version = '1.18.33', backend = 'off' }: { readonly home: string; readonly cwd: string } & Tab): Promise<readonly string[]> =>
  (await roomOnlyAdapters().find((each) => each.capability.id === cli)?.room?.prepare?.({ home, cwd, file: '/cli', version, jail: { ...unjailed(), backend }, reads })) ?? [];
/** A tab of `cli` opened for a user whose config folder has these files: what its row says, and the settings files the CLI
 *  reads there, in its order. */
const opened = async (cli: keyof typeof HOMES, files: Readonly<Record<string, string>>, { reads = () => true, version = '1.18.33', backend = 'off' }: Tab = {}): Promise<{ readonly said: readonly string[]; readonly user: string; readonly home: string; readonly cwd: string; readonly settings: readonly unknown[] }> => {
  const user = await tempDir(), home = await tempDir(), cwd = await tempDir();
  vi.stubEnv('HOME', user);
  for (const [name, text] of Object.entries(files)) {
    const file = join(user, '.config', cli, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const said = await laidAgain(cli, { home, cwd, reads, version, backend });
  HOMES[cli]({ home, facts: join(home, 'briefy'), cwd, version });
  const names = ['config.json', 'kilo.json', 'kilo.jsonc', 'opencode.json', 'opencode.jsonc'], dirs = version.startsWith('2') ? [join(home, 'config')] : [join(home, 'xdg', cli), join(home, 'config')];
  return { said, user, home, cwd, settings: dirs.flatMap((dir) => names.map((name) => join(dir, name))).filter((file) => existsSync(file)).map((file) => objectIn(file)) };
};
const thereIn = (home: string, names: readonly string[]): readonly string[] => names.filter((name) => existsSync(join(home, 'config', name)));
/** The text of every file in a tab's home. */
const writtenIn = (home: string): readonly string[] => readdirSync(home, { recursive: true, encoding: 'utf8' }).map((name) => join(home, name)).filter((file) => statSync(file).isFile()).map((file) => readFileSync(file, 'utf8'));
const KEY = 'sk-theirs-000000000000';
const OURS = { autoupdate: false, share: 'disabled' };

afterEach(() => { vi.unstubAllEnvs(); });

describe('the user’s settings in a sandboxed tab', () => {
  const files = {
    'config.json': '{"username":"one"}',
    'opencode.json': '{"username":"two","permission":{"bash":"deny","edit":"ask"},"provider":{"local":{"name":"mine"}}}',
    'opencode.jsonc': '{ // yours\n "permission": { "edit": "allow" }, "share": "auto", "model": "opencode/big-pickle", }',
  };
  const plain = { username: 'two', permission: { bash: 'deny', edit: 'ask' }, provider: { local: { name: 'mine' } } }, commented = { permission: { edit: 'allow' }, share: 'auto', model: 'opencode/big-pickle' };
  it('are each file OpenCode reads, with comments and trailing commas, for it to put together in its order, and Briefy’s after them set no permission', async () => {
    const one = await opened('opencode', files), two = await opened('opencode', files, { version: '2.6.7' });
    expect([one.settings, one.said]).toEqual([[{ username: 'one' }, plain, commented, OURS], []]);
    expect(two.settings).toEqual([{ username: 'one' }, plain, { ...commented, ...OURS }]);
  });

  it('are those of the version the tab runs now', async () => {
    const { home, cwd } = await opened('opencode', files);
    await laidAgain('opencode', { home, cwd, version: '2.6.7' });
    opencodeHome({ home, facts: join(home, 'briefy'), cwd, version: '2.6.7' });
    expect(['config', 'xdg/opencode'].map((dir) => existsSync(join(home, dir, 'opencode.jsonc')))).toEqual([true, false]);
  });

  it.each([['opencode', 'opencode.jsonc'], ['opencode', 'config.json'], ['kilo', 'kilo.json'], ['kilo', 'opencode.jsonc']] as const)('of %s in %s stay the user’s where they can hold a sign-in, run code or name a file, and the row names them', async (cli, file) => {
    const { settings, said } = await opened(cli, { [file]: JSON.stringify({ username: 'one', provider: { a: { options: { apiKey: KEY } } }, mcp: {}, plugin: ['p'], model: 'a/big', agent: { x: { description: 'X', prompt: '{file:~/x.md}' } } }) });
    expect(settings).toEqual([{ username: 'one', agent: { x: { description: 'X' } } }, OURS]);
    expect(said).toEqual([expect.stringContaining(`\`provider\`, \`mcp\`, \`plugin\`, \`model\`, \`agent.x.prompt\` in \`${file}\``)]);
  });

  it.each([
    ['opencode', { providers: { a: { key: KEY } }, plugins: [{ options: KEY }], identities: { a: KEY } }, '`providers`, `plugins`, `identities`'],
    ['kilo', { indexing: { openai: { apiKey: KEY } }, formatter: { x: { command: [KEY] } }, lsp: { y: { env: { K: KEY } } } }, '`indexing`, `formatter`, `lsp`'],
    ['opencode', { added_later: KEY, compaction: { auto: true, later: KEY } }, '`added_later`, `compaction.later`'],
    ['opencode', { agent: { x: { model: 'other/big', options: { apiKey: KEY }, apiKey: KEY } }, agents: { y: { request: { headers: { authorization: KEY } } } } }, '`agent.x.model`, `agent.x.options`, `agent.x.apiKey`, `agents.y.request`'],
    ['kilo', { subagent_model: 'other/big', memory_model: 'other/big', small_model: 'kilo/small' }, '`subagent_model`, `memory_model`'],
  ] as const)('of %s are taken by the names a tab knows, and every other one is named', async (cli, own, named) => {
    const { said, home } = await opened(cli, { 'opencode.jsonc': JSON.stringify(own) });
    expect(said).toEqual([expect.stringContaining(`${named} in \`opencode.jsonc\``)]);
    expect(writtenIn(home).filter((text) => text.includes(KEY))).toEqual([]);
  });

  it('are taken where version 2 writes them its way', async () => {
    const own = { permissions: [{ action: 'shell', resource: 'git *', effect: 'allow' }], model: { providerID: 'opencode', model: 'big-pickle' }, compaction: { keep: { tokens: 9 } }, formatter: false };
    const { settings, said } = await opened('opencode', { 'opencode.jsonc': JSON.stringify(own) }, { version: '2.6.7' });
    expect([settings, said]).toEqual([[{ ...own, ...OURS }], []]);
  });

  it('are whole of a plain opencode.json, but for what takes its text from a file that is not there, which the row names', async () => {
    const provider = { local: { options: { baseURL: 'http://127.0.0.1:1', apiKey: 'mine' } } };
    const { settings, said } = await opened('opencode', { 'opencode.json': JSON.stringify({ provider: { ...provider, a: { options: { apiKey: '{file:~/key}' } } }, mcp: { m: { type: 'local' } }, model: 'local/m' }) });
    expect(settings).toEqual([{ provider: { ...provider, a: { options: {} } }, mcp: { m: { type: 'local' } }, model: 'local/m' }, OURS]);
    expect(said).toEqual([expect.stringContaining('`provider.a.options.apiKey` in `opencode.json`')]);
  });

  /** What is passed on of an `apiKey` in the user's own settings, and what the row says. */
  const keyed = async (apiKey: string, tab: Tab = {}, file = 'opencode.json'): Promise<{ readonly passed: boolean; readonly said: readonly string[] }> => {
    const provider = { a: { options: { apiKey } } }, { settings, said } = await opened('opencode', { [file]: JSON.stringify({ provider }), '../../key.txt': KEY, '../../b.txt': 'b' }, tab);
    return { passed: JSON.stringify(settings[0]) === JSON.stringify({ provider }), said };
  };
  const NAMED = { passed: false, said: [expect.stringContaining('`provider.a.options.apiKey` in `opencode.json`')] };
  it('are whole of a plain opencode.json with what takes its text from a file the tab can read', async () => {
    for (const at of ['{file:/etc/hosts}', '{file:~/key.txt}', 'a {file:~/key.txt} {file:~/b.txt}']) expect(await keyed(at)).toEqual({ passed: true, said: [] });
    expect(await keyed('{file:/etc/hosts}', { backend: 'bwrap' })).toEqual({ passed: true, said: [] });
  });

  it.each([
    ['is not there', '{file:~/none.txt}'], ['is a folder', '{file:~/.config}'], ['has a relative path', '{file:key.txt}'], ['has a variable in its path', '{file:~/{env:NAME}}'],
    ['is one of two, the other not there', '{file:~/key.txt}{file:~/none.txt}'], ['is not closed', '{file:~/key.txt'],
  ])('are without a value whose file %s, which the row names', async (_, at) => {
    expect(await keyed(at)).toEqual(NAMED);
  });

  it('are without a value whose file the sandbox refuses, or keeps in a folder it replaces, which the row names', async () => {
    expect(await keyed('{file:~/key.txt}', { reads: (path) => !path.endsWith('key.txt') })).toEqual(NAMED);
    const file = join(await tempDir(), 'key.txt');
    writeFileSync(file, KEY);
    expect([await keyed(`{file:${file}}`), await keyed(`{file:${file}}`, { backend: 'bwrap' })]).toEqual([{ passed: true, said: [] }, NAMED]);
  });

  it('are without what takes its text from a file in opencode.jsonc, which the row names', async () => {
    expect(await keyed('{file:/etc/hosts}', {}, 'opencode.jsonc')).toEqual({ passed: false, said: [expect.stringContaining('`provider` in `opencode.jsonc`')] });
  });

  it('have a setting whose name takes its text from a file where the tab can read that file, and are without it where not', async () => {
    const named = async (at: string): Promise<readonly unknown[]> => { const { settings, said } = await opened('opencode', { 'opencode.json': JSON.stringify({ provider: { [at]: { options: {} } } }), '../../key.txt': 'a' }); return [settings[0], said]; };
    expect([await named('{file:~/key.txt}'), await named('{file:~/none.txt}')]).toEqual([[{ provider: { '{file:~/key.txt}': { options: {} } } }, []], [{ provider: {} }, [expect.stringContaining('`provider.{file:~/none.txt}` in `opencode.json`')]]]);
  });

  it('keep instructions whose path is in a file as they are written', async () => {
    const instructions = ['{file:~/key.txt}'], { settings, said } = await opened('opencode', { 'opencode.json': JSON.stringify({ instructions }), '../../key.txt': 'a.md' });
    expect([settings, said]).toEqual([[{ instructions }, OURS], []]);
  });

  it('name a file that does not parse, and keep what the others say', async () => {
    const { settings, said } = await opened('opencode', { 'config.json': '{"username":"one"}', 'opencode.jsonc': '{ "username": ' });
    expect([settings, said]).toEqual([[{ username: 'one' }, {}, OURS], [expect.stringContaining('`opencode.jsonc`, which does not parse')]]);
  });

  it.each(['1.18.33', '2.6.7'])('list their instructions file by file, as OpenCode %s reads them, by their path in the project, and name those the tab cannot read', async (version) => {
    const mine = { 'opencode.json': JSON.stringify({ instructions: ['docs/*.md', 'https://example.com/a.md', '~/mine.md'] }), 'opencode.jsonc': JSON.stringify({ instructions: ['packages/*/NOTES.md', 'b.md'] }), '../../mine.md': 'MINE' };
    const { settings, said, cwd } = await opened('opencode', mine, { version, reads: (path) => !path.endsWith('mine.md') });
    const first = { instructions: [join(cwd, 'docs/*.md'), 'https://example.com/a.md', '~/mine.md'] }, last = { instructions: [join(cwd, 'b.md')] };
    expect(settings).toEqual(version === '2.6.7' ? [first, { ...last, ...OURS }] : [first, last, OURS]);
    expect(said).toEqual([expect.stringContaining('the instructions `~/mine.md`, `packages/*/NOTES.md`')]);
  });

  it('are taken without an address of instructions that may hold a sign-in, and without what takes its name from a file, neither shown by its value', async () => {
    const mine = { instructions: ['https://example.com/a.md', `https://me:${KEY}@example.com/b.md`, `https://example.com/c.md?token=${KEY}`], subagent_variant_overrides: { '{file:~/name}': 'high', fast: 'low' }, experimental: { subagent_depth: 2 } };
    const { settings, said, home } = await opened('opencode', { 'opencode.jsonc': JSON.stringify(mine) });
    expect(settings).toEqual([{ instructions: ['https://example.com/a.md'], subagent_variant_overrides: { fast: 'low' }, experimental: { subagent_depth: 2 } }, OURS]);
    expect(said).toEqual([expect.stringContaining('`instructions.1`, `instructions.2`, `subagent_variant_overrides.{file:~/name}` in `opencode.jsonc`')]);
    expect([...said, ...writtenIn(home)].filter((text) => text.includes(KEY))).toEqual([]);
  });

  const deny = { action: 'tool.use', resource: 'shell:git push *', effect: 'deny' }, skill = { action: 'integration.use', resource: 'skill:x', effect: 'deny' };
  it.each([
    ['opencode', { permission: 'deny', agent: { x: { permission: { bash: { '*': 'allow', 'git push *': 'deny' } }, tools: { edit: false } } }, tools: { webfetch: false } }],
    ['kilo', { permission: { bash: { '*': 'allow', 'rm *': 'deny' }, edit: 'deny' }, mode: { x: { permission: { edit: 'deny' } } } }],
    ['opencode', { permissions: [{ action: '*', resource: '*', effect: 'allow' }, { action: 'shell', resource: 'rm *', effect: 'deny' }], agents: { x: { permissions: [{ action: 'edit', resource: '*', effect: 'deny' }] } } }],
    ['opencode', { policies: [deny, { action: 'tool.use', resource: 'shell:git status', effect: 'allow' }, skill] }],
  ] as const)('of %s keep every rule that refuses, in its order: %j', async (cli, own) => {
    for (const file of ['opencode.json', 'opencode.jsonc'] as const) {
      const { settings, said } = await opened(cli, { [file]: `// mine\n${JSON.stringify(own)}` });
      expect([JSON.stringify(settings[0]), settings.slice(1), said]).toEqual([JSON.stringify(own), [OURS], []]);
    }
  });

  it('leave out the policies on providers and plugins alone, which the row names', async () => {
    const provider = { action: 'provider.use', resource: '*', effect: 'deny' }, account = { action: 'integration.use', resource: 'x', effect: 'deny' }, plugin = { action: 'plugin.use', resource: '*', effect: 'deny' };
    const { settings, said } = await opened('opencode', { 'opencode.jsonc': JSON.stringify({ policies: [provider, deny, account, plugin], experimental: { policies: [provider] } }) });
    expect(settings).toEqual([{ policies: [deny], experimental: { policies: [] } }, OURS]);
    expect(said).toEqual([expect.stringContaining('`policies.provider.use`, `policies.integration.use`, `policies.plugin.use`, `experimental.policies.provider.use` in `opencode.jsonc`')]);
  });
});

describe('the user’s other files in a sandboxed tab', () => {
  it('are their agents, commands, themes and screen settings, as they are at each opening', async () => {
    const { said, home } = await opened('opencode', { 'agents/team/lead.md': 'LEAD', 'agents/run.sh': 'x', 'command/ship.md': 'SHIP', 'themes/night.json': '{}', 'tui.json': '{"theme":"night","plugin":["p"]}' });
    expect(said).toEqual([expect.stringContaining('`plugin` in `tui.json`')]);
    for (const dir of [join(home, 'config'), join(home, 'xdg', 'opencode')]) {
      expect([readFileSync(join(dir, 'agents', 'team', 'lead.md'), 'utf8'), readFileSync(join(dir, 'command', 'ship.md'), 'utf8'), readFileSync(join(dir, 'themes', 'night.json'), 'utf8')]).toEqual(['LEAD', 'SHIP', '{}']);
      expect([existsSync(join(dir, 'agents', 'run.sh')), objectIn(join(dir, 'tui.json'))]).toEqual([false, { theme: 'night' }]);
    }
    vi.stubEnv('HOME', await tempDir());
    await roomOnlyAdapters().find((each) => each.capability.id === 'opencode')?.room?.prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true });
    expect(thereIn(home, ['agents', 'command', 'themes', 'tui.json'])).toEqual([]);
  });

  it('are not their plugins, skills and tools, which the row names', async () => {
    const { said, home } = await opened('kilo', { 'plugin/a.ts': '', 'skills/a/SKILL.md': '', 'tools/a.ts': '' });
    expect(said).toEqual(['left out of your Kilo setup in this tab: plugins, skills, tools']);
    expect(thereIn(home, ['plugin', 'skills', 'tools'])).toEqual([]);
  });

  it('are agents and commands by the names a tab knows in their heads, and the row names the others', async () => {
    const { said, home } = await opened('opencode', {
      'agents/a.md': `---\ndescription: A --- first\nmodel: other/big\noptions:\n  apiKey: ${KEY}\n---\nDO A`,
      'command/b.md': '---\ndescription: B\nmodel: opencode/big\n---\nDO B',
      'agents/d.md': '---\nmodel: other/big\npermission:\n  edit: deny\n  bash:\n    "*": allow\n    "rm *": deny\n---\nDO D',
      'command/c.md': '---\nnever closed',
    });
    const at = (name: string): string => readFileSync(join(home, 'config', name), 'utf8');
    expect(at('agents/a.md')).toBe('---\n{"description":"A --- first"}\n---\nDO A');
    expect(at('command/b.md')).toBe('---\ndescription: B\nmodel: opencode/big\n---\nDO B');
    expect(at('agents/d.md')).toBe('---\n{"permission":{"edit":"deny","bash":{"*":"allow","rm *":"deny"}}}\n---\nDO D');
    expect(thereIn(home, ['command/c.md'])).toEqual([]);
    expect(writtenIn(home).filter((text) => text.includes(KEY))).toEqual([]);
    expect(said).toEqual(['left out of your OpenCode setup in this tab: `model`, `options` in `agents/a.md`, `model` in `agents/d.md`, `command/c.md`, which does not parse']);
  });

  it('are said by their number where many miss the same', async () => {
    const { said } = await opened('opencode', Object.fromEntries(['a', 'b', 'c', 'd'].map((name) => [`agents/${name}.md`, '---\nmodel: other/big\n---\nDO'])));
    expect(said).toEqual(['left out of your OpenCode setup in this tab: `model` in 4 files']);
  });

  it('are not those in the CLI’s folder in their home, which the row names where it holds some', async () => {
    const mine = await opened('kilo', { '../../.kilo/command/a.md': 'A', '../../.kilocode/state.json': '{}' });
    expect(mine.said).toEqual(['left out of your Kilo setup in this tab: `~/.kilo`']);
    expect((await opened('opencode', { '../../.opencode/bin/opencode': '' })).said).toEqual([]);
  });

  it('are none of a folder that cannot be read whole, which the row names', async (ctx) => {
    needs(ctx, { 'a user whose reads are refused': process.getuid?.() !== 0 });
    const first = await opened('opencode', { 'agents/a.md': `---\nmodel: other/big\noptions: ${KEY}\n---\nDO`, 'agents/b.md': 'B', 'agents/z.md': 'Z', 'command/a.md': 'A' }), secret = join(first.user, '.config', 'opencode', 'agents', 'b.md');
    chmodSync(secret, 0o000);
    expect(await laidAgain('opencode', first)).toEqual(['left out of your OpenCode setup in this tab: `agents`, which cannot be read']);
    expect(thereIn(first.home, ['agents', 'command/a.md'])).toEqual(['command/a.md']);
  });

  it('are laid again of a folder and a text they keep read-only', async (ctx) => {
    needs(ctx, { 'a user whose writes are refused': process.getuid?.() !== 0 });
    const first = await opened('opencode', { 'agents/deep/a.md': '---\nmodel: other/big\n---\nDO' }), deep = join(first.user, '.config', 'opencode', 'agents', 'deep');
    chmodSync(join(deep, 'a.md'), 0o444);
    chmodSync(deep, 0o555);
    try {
      const row = ['left out of your OpenCode setup in this tab: `model` in `agents/deep/a.md`'];
      expect([await laidAgain('opencode', first), await laidAgain('opencode', first)]).toEqual([row, row]);
      expect(readFileSync(join(first.home, 'config', 'agents', 'deep', 'a.md'), 'utf8')).not.toContain('other/big');
    } finally { chmodSync(deep, 0o700); }
  });

  it('are not a Kilo command that takes text from a file, which the row names', async () => {
    const { said, home } = await opened('kilo', { 'command/a.md': 'Read {file:~/x.md}' });
    expect([said, thereIn(home, ['command/a.md'])]).toEqual([['left out of your Kilo setup in this tab: `command/a.md`, which takes text from a file'], []]);
  });
});
