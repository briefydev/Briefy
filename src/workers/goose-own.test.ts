// What a Goose tab with no sandbox starts with, puts in the checkout, and leaves of it.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../memory/db.js';
import type { RoomNews, RoomSpawn, Worker } from './adapter.js';
import { commitFiles, rawSpawn, tempDir, tempRepo } from './fixture.js';
import { checkoutHooks, withoutPlugin } from './goose-own.js';
import { onHost } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { cutCheckout, OWN, tabDoor, written } from './own-fixture.js';
import { PLUGINS } from './own-files.js';
import * as terminal from './room-terminal.js';
import { TerminalEnvironment } from './terminal-env.js';

const PLUGIN = '/work/shop/.agents/plugins/briefy-1';
const OURS = `  ${PLUGIN}:\n    enabled: true\n`;
const THEIRS = '  /home/me/.agents/plugins/lint:\n    enabled: false\n';
const LATE = '  /home/me/.agents/plugins/notes:\n    enabled: true\n';
const without = (config: string, before = ''): string | null => withoutPlugin(config, { before, plugin: PLUGIN });

describe('the user’s Goose config after a tab', () => {
  it('keeps their choices, and a plugin and a setting that came in the tab, and nothing of Briefy’s', () => {
    expect(without(`GOOSE_MODE: approve\nplugins:\n${THEIRS}${OURS}${LATE}extensions: {}\n`)).toBe(`GOOSE_MODE: approve\nplugins:\n${THEIRS}${LATE}extensions: {}\n`);
    expect(without(`plugins:\n${THEIRS}${OURS}`)).toBe(`plugins:\n${THEIRS}`);
  });

  it('has no record of plugins where the user has none', () => {
    expect(without(`GOOSE_MODE: approve\nplugins:\n${OURS}`)).toBe('GOOSE_MODE: approve\n');
  });

  it('is the text from before the tab, comments too, where the tab changed nothing in it', () => {
    const before = `# mine\nGOOSE_MODE: auto\nplugins: # chosen\n${THEIRS}`;
    expect(without(`GOOSE_MODE: auto\nplugins:\n${THEIRS}${OURS}`, before)).toBe(before);
  });

  it('takes out an entry whose path is long', () => {
    const plugin = `/work/${'shop'.repeat(40)}/briefy-1`;
    expect(withoutPlugin(`plugins:\n  ? ${plugin}\n  : enabled: true\n${THEIRS}`, { before: '', plugin })).toBe(`plugins:\n${THEIRS}`);
  });

  it('is left alone where it has nothing of Briefy’s, and where the entry cannot be taken out alone', () => {
    expect(without(`plugins:\n${THEIRS}`)).toBe(`plugins:\n${THEIRS}`);
    expect(without(`{"plugins":{"${PLUGIN}":{"enabled":true}},"GOOSE_MODE":"auto"}`)).toBeNull();
  });
});

const CONFIG = 'GOOSE_PROVIDER: anthropic # mine\n';
type Tab = { readonly root: string; readonly cwd: string; readonly home: string; readonly config: string; readonly env: Readonly<Record<string, string>> };
/** A tab in `cwd`, for a user whose Goose has this config, in folders of their own. */
const tabIn = async (cwd: string, { config = CONFIG, env = {} }: { readonly config?: string; readonly env?: Readonly<Record<string, string>> } = {}): Promise<Tab> => {
  const root = realpathSync(await tempDir()), home = join(root, 'home');
  written(root, { 'goose/config/config.yaml': config });
  mkdirSync(home);
  return { root, cwd: realpathSync(cwd), home, config: join(root, 'goose', 'config', 'config.yaml'), env: { PATH: process.env['PATH'] ?? '', GOOSE_PATH_ROOT: join(root, 'goose'), ...env } };
};
const prepared = ({ cwd, home, env }: Tab, { own = OWN, opening = { session: 'room-1', resume: false } }: { readonly own?: typeof OWN | null; readonly opening?: Pick<RoomSpawn, 'session' | 'resume'> } = {}): Promise<readonly string[]> =>
  tabDoor('goose').prepare?.({ home, cwd, file: '/goose', jail: unjailed(), reads: () => true, environment: TerminalEnvironment.from(env), opening: { ...opening, token: null }, ...(own === null ? {} : { own }) }) ?? Promise.resolve([]);
const pluginsIn = (cwd: string): readonly string[] => (existsSync(join(cwd, PLUGINS)) ? readdirSync(join(cwd, PLUGINS)) : []);
/** What Goose does to the user's config with a plugin it finds: it writes the file anew, with no comment of theirs. */
const recorded = ({ config, cwd }: Tab): void => { writeFileSync(config, `GOOSE_PROVIDER: anthropic\nplugins:\n${pluginsIn(cwd).map((name) => `  ${join(cwd, PLUGINS, name)}:\n    enabled: true\n`).join('')}`); };
/** The tab's program, as the door starts it. */
const opened = ({ cwd, home, env }: Tab, room: Partial<RoomSpawn> = {}) => {
  const told: RoomNews[] = [], started = vi.spyOn(terminal, 'roomTerminal').mockImplementation((o): Worker => ({ id: o.workerId, capability: o.capability, send: () => terminal.saying(''), interrupt: () => Promise.resolve(), close: () => Promise.resolve() }));
  try {
    const worker = tabDoor('goose').open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId: 'room-1', vendorHome: home, environment: TerminalEnvironment.from(env) }, { session: 'room-1', resume: false, cli: { file: '/goose', version: '1.64.0', note: '' }, token: null, own: OWN, ...room, told: (news) => { told.push(news); return undefined; } });
    const given = started.mock.lastCall?.[0];
    if (given === undefined) throw new Error('nothing was started');
    return { worker, given, told };
  } finally { started.mockRestore(); }
};

describe('its start', () => {
  it('names the provider the user has chosen, and sets nothing of their Goose but where Briefy’s word is', async () => {
    const tab = await tabIn(await tempRepo());
    expect(await prepared(tab)).toEqual([expect.stringMatching(/your own settings and sign-ins/u)]);
    const { given } = opened(tab), env = typeof given.env === 'function' ? given.env() : given.env;
    expect(given.args).toEqual(['session', '--provider', 'anthropic', '--name', 'room-1']);
    expect([env['GOOSE_PATH_ROOT'], env['GOOSE_DISABLE_KEYRING'], env['ANTHROPIC_HOST'], existsSync(env['GOOSE_MOIM_MESSAGE_FILE'] ?? '')]).toEqual([tab.env['GOOSE_PATH_ROOT'], undefined, undefined, true]);
    expect(readFileSync(tab.config, 'utf8')).toBe(CONFIG);
  });

  it('keeps the copy of the user’s config for the user alone', async () => {
    const tab = await tabIn(await tempRepo());
    writeFileSync(join(tab.home, 'briefy-goose.json'), '', { mode: 0o644 });
    await prepared(tab);
    const holds = readdirSync(tab.home).map((name) => join(tab.home, name)).filter((file) => lstatSync(file).isFile() && readFileSync(file, 'utf8').includes('# mine'));
    expect(holds.map((file) => lstatSync(file).mode & 0o777)).toEqual([0o600]);
  });

  it('goes by the provider of a conversation taken up again, and has the sandbox for one that is not known to be a model API', async () => {
    const tab = await tabIn(await tempRepo()), folder = join(tab.root, 'goose', 'data', 'sessions'), again = { session: 'room-1', resume: true };
    await prepared(tab);
    mkdirSync(folder, { recursive: true });
    const db = openDb(join(folder, 'sessions.db'));
    db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, provider_name TEXT); INSERT INTO sessions VALUES ('1', 'room-1', 'openai')");
    await prepared(tab, { opening: again });
    expect(opened(tab, again).given.args).toEqual(['session', '--provider', 'openai', '--resume', '--name', 'room-1']);
    db.exec("UPDATE sessions SET provider_name = 'codex'");
    db.close();
    await expect(prepared(tab, { opening: again })).rejects.toThrow(/provider codex is not one Briefy knows/u);
    expect(pluginsIn(tab.cwd)).toEqual([]);
  });

  it('begins a new conversation where the one before is with the sandbox, or in the user’s own Goose', async () => {
    const tab = await tabIn(await tempRepo()), again = { session: 'room-1', resume: true };
    await prepared(tab, { own: null });
    expect(await prepared(tab, { opening: again })).toContainEqual(expect.stringMatching(/stays in the sandbox/u));
    expect(opened(tab, again).given.args).not.toContain('--resume');
    expect(await prepared(tab, { own: null, opening: { session: 'room-2', resume: true } })).toEqual([expect.stringContaining('`goose session --resume --name room-2`')]);
  });

  it.each([
    ['its provider runs another CLI', { env: { GOOSE_PROVIDER: 'claude-acp' } }, /provider claude-acp/u],
    ['no provider is set up', { config: 'GOOSE_MODE: auto\n' }, /has no provider yet/u],
    ['its config cannot be read', { config: '"a' }, /could not read/u],
  ])('has the sandbox where %s, with the reason', async (_, given, why) => {
    const tab = await tabIn(await tempRepo(), given);
    await expect(prepared(tab)).rejects.toThrow(why);
    expect(existsSync(join(tab.cwd, '.agents'))).toBe(false);
  });

  it.each([['.agents', '.agents'], [PLUGINS, 'plugins']])('has the sandbox where %s is a link, and writes nothing there', async (link, to) => {
    const tab = await tabIn(await tempRepo()), elsewhere = join(tab.root, to);
    mkdirSync(elsewhere);
    if (link === PLUGINS) mkdirSync(join(tab.cwd, '.agents'));
    symlinkSync(elsewhere, join(tab.cwd, link));
    await expect(prepared(tab)).rejects.toThrow(/is a link/u);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('has the sandbox where the plugin cannot be written, or the project has git keep what is there', async () => {
    const file = await tabIn(await tempRepo()), kept = await tabIn(await tempRepo());
    writeFileSync(join(file.cwd, '.agents'), '');
    await expect(prepared(file)).rejects.toThrow(/could not write its Goose plugin/u);
    await commitFiles(kept.cwd, { '.gitignore': '!.agents/plugins/*\n' }, 'kept');
    await expect(prepared(kept)).rejects.toThrow(/git includes \.agents\/plugins/u);
    expect(existsSync(join(kept.cwd, '.agents'))).toBe(false);
  });
});

describe('Briefy’s plugin', () => {
  it('is gone from the checkout and the user’s config as the tab closes, in a checkout of its own and in theirs', async () => {
    for (const cwd of [(await cutCheckout()).checkout, await tempRepo()]) {
      const tab = await tabIn(cwd);
      await prepared(tab);
      const { worker, told } = opened(tab);
      expect(pluginsIn(tab.cwd)).toHaveLength(1);
      recorded(tab);
      await worker.close();
      expect([existsSync(join(tab.cwd, '.agents')), readFileSync(tab.config, 'utf8'), told]).toEqual([false, CONFIG, []]);
    }
  });

  it('is gone as the program ends by itself, and at the next start after one that never closed, beside a plugin of the project’s', async () => {
    const tab = await tabIn(await tempRepo());
    written(tab.cwd, { [`${PLUGINS}/theirs/hooks/hooks.json`]: '{}' });
    await prepared(tab);
    recorded(tab);
    const [first] = pluginsIn(tab.cwd).filter((name) => name !== 'theirs');
    await prepared(tab);
    expect([pluginsIn(tab.cwd).length, pluginsIn(tab.cwd).includes(first ?? ''), readFileSync(tab.config, 'utf8').includes(first ?? '')]).toEqual([2, false, false]);
    const { given } = opened(tab);
    await given.told({ kind: 'exit', code: 0, said: '' });
    await vi.waitFor(() => { expect(pluginsIn(tab.cwd)).toEqual(['theirs']); });
  });

  it('leaves a config that is a link a link, and says on the row where its entry could not be taken out', async () => {
    const tab = await tabIn(await tempRepo()), real = join(tab.root, 'dotfiles.yaml');
    writeFileSync(real, CONFIG);
    rmSync(tab.config);
    symlinkSync(real, tab.config);
    await prepared(tab);
    recorded(tab);
    await opened(tab).worker.close();
    expect([lstatSync(tab.config).isSymbolicLink(), readFileSync(real, 'utf8')]).toEqual([true, CONFIG]);
    await prepared(tab);
    const { worker, told } = opened(tab), inOneLine = JSON.stringify({ plugins: { [join(tab.cwd, PLUGINS, pluginsIn(tab.cwd)[0] ?? '')]: { enabled: true } }, GOOSE_PROVIDER: 'anthropic', GOOSE_MODE: 'approve' }), where: unknown = expect.stringContaining(tab.config);
    writeFileSync(real, inOneLine);
    await worker.close();
    expect([readFileSync(real, 'utf8'), told]).toEqual([inOneLine, [{ kind: 'setup', said: where }]]);
  });

  onHost('says nothing in a Goose that is not the tab’s, and lets its call go', async () => {
    const facts = join(await tempDir(), 'it’s here'), shape = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ command: z.string() })) }))) });
    const command = shape.parse(JSON.parse(checkoutHooks(facts))).hooks['PreToolUse']?.[0]?.hooks[0]?.command ?? '';
    const ran = spawnSync('sh', ['-c', command], { env: { PATH: process.env['PATH'] ?? '' }, input: '{}', encoding: 'utf8' });
    expect([ran.status, ran.stdout, ran.stderr, existsSync(facts)]).toEqual([0, '', '', false]);
  });
});
