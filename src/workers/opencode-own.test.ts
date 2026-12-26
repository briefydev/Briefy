// What a session of OpenCode or Kilo with no sandbox starts with, on the user's own setup.
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { rawSpawn, tempDir } from './fixture.js';
import { roomOnlyAdapters } from './index.js';
import { onHost } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { kiloHome } from './kilo-room.js';
import { CUT_OFF, INSTALLS, LOCKED } from './opencode-install.js';
import { opencodeUnheld } from './opencode-own.js';
import { opencodeHome } from './opencode-room.js';
import { OWN } from './own-fixture.js';
import { variablesOf } from './pty.js';
import { roomHome } from './room-home.js';
import * as terminal from './room-terminal.js';
import { callsAt } from './session-calls.js';
import { pastSandbox, type Way } from './worker-git.js';

const doorOf = (cli: 'opencode' | 'kilo') => {
  const door = roomOnlyAdapters().find((each) => each.capability.id === cli)?.room;
  if (door === undefined) throw new Error(`${cli} has no sessions`);
  return door;
};
const NO_READS = { callsIn: () => { throw new Error('its calls are not read'); } };
/** A call of `cli` as its door reads it. */
const readOf = (cli: 'opencode' | 'kilo', tool: string, input: unknown): unknown => callsAt(doorOf(cli).reads ?? NO_READS, { tool, input, id: '', log: '', cwd: '/w' });
const content = z.object({ plugin: z.array(z.string()), instructions: z.array(z.string()), provider: z.unknown().optional() });

describe('its start', () => {
  const start = async ({ key, cli = 'opencode' }: { readonly key: boolean; readonly cli?: 'opencode' | 'kilo' }) => {
    const home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    const given = (cli === 'kilo' ? kiloHome : opencodeHome)({ home, facts, cwd: await tempDir(), own: OWN, masked: key ? { url: 'https://127.0.0.1:1', placeholder: 'sk-placeholder', ca: 'CA', forget: () => undefined } : null });
    return { home, given, config: content.parse(JSON.parse(given[`${cli.toUpperCase()}_CONFIG_CONTENT`] ?? '')) };
  };

  it.each([
    ['opencode', ['OPENCODE_CONFIG_CONTENT', 'OPENCODE_DISABLE_AUTOUPDATE']],
    // In a process of its own, so that Briefy's plugin runs in it.
    ['kilo', ['KILO_CONFIG_CONTENT', 'KILO_DISABLE_AUTOUPDATE', 'KILO_NO_DAEMON']],
  ] as const)('of %s is on the user’s own folders and database, with Briefy’s plugin and instructions beside their config', async (cli, names) => {
    const { home, given, config } = await start({ key: false, cli });
    expect(Object.keys(given).sort()).toEqual(names);
    expect(config.plugin.map((url) => fileURLToPath(url))).toEqual([join(home, 'config', 'plugins', 'briefy-room.js')]);
    expect(readFileSync(config.instructions[0] ?? '', 'utf8')).not.toBe('');
    expect([config.provider, ['opencode.json', 'kilo.json'].some((name) => existsSync(join(home, 'config', name)))]).toEqual([undefined, false]);
  });

  it('runs OpenCode Zen on the key given to Briefy, and names no other provider', async () => {
    const { given, config } = await start({ key: true });
    expect([given['OPENCODE_API_KEY'], config.provider]).toEqual(['sk-placeholder', { opencode: { options: { apiKey: 'sk-placeholder' } } }]);
  });

  it('gives Kilo the key given to Briefy and names no provider', async () => {
    const { given, config } = await start({ key: true, cli: 'kilo' });
    expect([given['KILO_API_KEY'], config.provider]).toEqual(['sk-placeholder', undefined]);
  });

  it('is in Briefy’s sandbox for Kilo alone where git asks from Briefy’s hooks folder, and for neither where git needs none', async () => {
    const asks = async (cli: 'opencode' | 'kilo', way: Way): Promise<boolean> => {
      const own = await doorOf(cli).own?.('/w', {});
      return pastSandbox(ok(way), own?.hooksClosed ?? undefined).ok;
    };
    expect(await Promise.all([asks('opencode', 'folder'), asks('kilo', 'folder'), asks('opencode', 'config'), asks('kilo', 'config')])).toEqual([true, false, true, true]);
  });

  onHost('opens Kilo from 7.8.43 on with no key where one was given to Briefy, and an older one on a stand-in for it', async () => {
    const door = doorOf('kilo'), vendorHome = await tempDir(), jail = unjailed(), started = vi.spyOn(terminal, 'roomTerminal').mockImplementation(() => { throw new Error('nothing is started here'); });
    await door.prepare?.({ home: vendorHome, cwd: vendorHome, file: '/kilo', jail, reads: () => true, own: OWN });
    const keyOf = (version: string, own?: typeof OWN): string | undefined => {
      expect(() => door.open({ ...rawSpawn({ cwd: vendorHome, onPermission: () => Promise.resolve('deny') }), workerId: 'room-1', vendorHome }, { session: '', resume: false, cli: { file: '/kilo', version, note: '' }, token: 'the-key-given', told: () => undefined, ...(own === undefined ? {} : { own }) })).toThrow('nothing is started');
      return variablesOf(started.mock.lastCall?.[0].env ?? {})['KILO_API_KEY'];
    };
    try {
      for (const own of [OWN, undefined]) {
        expect([keyOf('7.8.43', own), keyOf('7.11.3', own)]).toEqual([undefined, undefined]);
        for (const version of ['7.8.3', '7.8.42']) expect(keyOf(version, own)).toMatch(/^(?!the-key-given$).+/u);
      }
    } finally { started.mockRestore(); }
  });

  onHost('goes by the Kilo that was read for whether a key is asked for, and by none before it was read', async () => {
    const bin = await tempDir(), door = doorOf('kilo'), reads = [door.readsKey?.()];
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    try {
      for (const version of ['7.8.43', '7.8.42']) {
        writeFileSync(join(bin, 'kilo'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
        expect((await door.ready()).ok).toBe(true);
        reads.push(door.readsKey?.());
      }
    } finally { vi.unstubAllEnvs(); }
    expect(reads).toEqual([true, false, true]);
  });
});

describe('OpenCode’s install of its plugin package', () => {
  const PACKAGE = '@opencode-ai/plugin';
  /** A config folder as OpenCode leaves it once the package is installed. */
  const installed = (dir: string, { declared = [], locked = [PACKAGE] }: { readonly declared?: readonly string[]; readonly locked?: readonly string[] } = {}): string => {
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    const named = (names: readonly string[]): object => Object.fromEntries(names.map((name) => [name, '1.0.0']));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: named([PACKAGE]), devDependencies: named(declared) }));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ packages: { '': { dependencies: named(locked) } } }));
    return dir;
  };
  /** A user whose own config folder has the package, and a checkout with a folder in it that a tab is opened in. */
  const setUp = async () => {
    const home = realpathSync(await tempDir()), above = realpathSync(await tempDir()), checkout = join(above, 'repo'), cwd = join(checkout, 'sub'), own = installed(join(home, '.config', 'opencode'));
    mkdirSync(cwd, { recursive: true });
    mkdirSync(join(checkout, '.git'));
    const said = async (env: NodeJS.ProcessEnv = {}): Promise<unknown> => doorOf('opencode').slowStart?.({ cwd, env: { HOME: home, ...env } });
    return { home, above, checkout, cwd, own, said };
  };
  const LONG = { waitMs: PTY.installMs, said: INSTALLS, cut: CUT_OFF };

  it('gives a start the usual limit where each folder has the package, or one above the checkout lacks it', async () => {
    const { home, above, checkout, cwd, said } = await setUp();
    for (const dir of [home, checkout, cwd]) installed(join(dir, '.opencode'));
    mkdirSync(join(above, '.opencode'));
    expect(await said()).toBe(null);
  });

  it('gives it the long one, and the row its words, where one folder that is read lacks it', async () => {
    const { home, checkout, cwd, own, said } = await setUp(), named = join(home, 'named');
    for (const dir of [home, checkout, cwd]) {
      mkdirSync(join(dir, '.opencode'));
      expect(await said()).toEqual(LONG);
      rmSync(join(dir, '.opencode'), { recursive: true });
    }
    expect([await said({ OPENCODE_CONFIG_DIR: named }), await said({ XDG_CONFIG_HOME: named }), await said()]).toEqual([LONG, LONG, null]);
    rmSync(own, { recursive: true });
    expect(await said()).toEqual(LONG);
  });

  it('reads no folder of the project where the terminal leaves the project’s config out', async () => {
    const { checkout, said } = await setUp();
    mkdirSync(join(checkout, '.opencode'));
    expect([await said({ OPENCODE_DISABLE_PROJECT_CONFIG: 'true' }), await said({ OPENCODE_DISABLE_PROJECT_CONFIG: '0' })]).toEqual([null, LONG]);
  });

  it.each([['another package it names', { declared: ['left-pad'] }, true], ['the plugin package', { locked: [] }, true], ['none', { declared: ['left-pad'], locked: [PACKAGE, 'left-pad'] }, false]] as const)('goes by the folder’s lock file, which lacks %s', async (_what, files, installs) => {
    const { own, said } = await setUp();
    installed(own, files);
    expect(await said()).toEqual(installs ? LONG : null);
  });

  it('that a start before this one holds or left has the row say that it is waited for, until OpenCode takes its lock over', async () => {
    const { home, own, said } = await setUp(), state = join(home, 'state'), lockIn = (locks: string): string => join(locks, 'opencode', 'locks', `${createHash('sha1').update(`npm-install:${own}`).digest('hex')}.lock`);
    const [usual, moved] = [lockIn(join(home, '.local', 'state')), lockIn(state)];
    mkdirSync(usual, { recursive: true });
    writeFileSync(join(usual, 'heartbeat'), '');
    expect(await said()).toBe(null);
    rmSync(join(own, 'package-lock.json'));
    const waits = { ...LONG, said: `${INSTALLS} · ${LOCKED}` };
    expect([await said(), await said({ XDG_STATE_HOME: state })]).toEqual([waits, LONG]);
    mkdirSync(moved, { recursive: true });
    expect(await said({ XDG_STATE_HOME: state })).toEqual(waits);
    utimesSync(join(usual, 'heartbeat'), new Date(0), new Date(0));
    expect(await said()).toEqual(LONG);
  });

  it('is not looked for before a start of Kilo, which installs only for a plugin file of the user’s', () => {
    expect(doorOf('kilo').slowStart).toBe(undefined);
  });
});

describe('the sandbox it has', () => {
  it.each([['opencode', 'OPENCODE'], ['kilo', 'KILO']] as const)('of %s is what its terminal needs, and the row says why', async (cli, name) => {
    const boxed = (env: NodeJS.ProcessEnv): Promise<string | null> | undefined => doorOf(cli).boxes?.({ repo: '/w', env });
    expect([await boxed({}), await boxed({ [`${name}_PURE`]: '0' })]).toEqual([null, null]);
    expect(await boxed({ [`${name}_PURE`]: '1' })).toMatch(/leaves out all plugins/u);
    expect(await boxed({ [`${name}_CONFIG_CONTENT`]: '{}' })).toMatch(/would take its place/u);
  });

  it('is Briefy’s from OpenCode 2 on', async () => {
    expect(await Promise.all(['1.18.33', '1.19.6'].map((version) => opencodeUnheld({ version })))).toEqual([null, null]);
    for (const version of ['2.0.0', '2.6.7']) expect(await opencodeUnheld({ version })).toMatch(/A tab of OpenCode 1 runs with no sandbox/u);
  });
});

describe('its sign-in', () => {
  it('in the sandbox is said on the row where that Kilo reads no key, and not without the sandbox', async () => {
    const said = async (version: string, own?: typeof OWN): Promise<unknown> => { const home = await tempDir(); return doorOf('kilo').prepare?.({ home, cwd: home, file: '/kilo', version, jail: unjailed(), reads: () => true, own }); };
    const account: unknown = expect.stringMatching(/signs in with a Kilo account and does not use a key given to Briefy; a tab without the sandbox uses that account/u);
    const rows = process.platform === 'darwin' ? [account, expect.stringMatching(/cannot reach its account folder, so the models of Kilo’s own service are not there/u)] : [account];
    vi.stubEnv('HOME', await tempDir());
    try {
      expect([await said('7.8.42'), await said('7.8.43'), await said('7.8.43', OWN)]).toEqual([[], rows, []]);
    } finally { vi.unstubAllEnvs(); }
  });
});

const OWN_SIGN_INS = 'runs on OpenCode’s own sign-ins, as in your terminal';
const SAID: Readonly<Record<'opencode' | 'kilo', unknown>> = { opencode: OWN_SIGN_INS, kilo: expect.stringMatching(/^Kilo runs here on your own sign-ins/u) };
describe('its conversation', () => {
  it.each(['opencode', 'kilo'] as const)('stays in the user’s own %s as the tab goes on in the sandbox, which takes up its own from then on', async (cli) => {
    const home = await tempDir(), door = doorOf(cli);
    const starts = (session: string, own?: typeof OWN) => door.prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own, opening: { session, resume: session !== '', token: null } });
    expect([await starts('', OWN), await starts('ses_1', OWN)]).toEqual([[SAID[cli]], [SAID[cli]]]);
    expect(await starts('ses_1')).toEqual([expect.stringContaining(`\`${cli} --session ses_1\``)]);
    expect(await starts('ses_1')).toHaveLength(1);
    expect(await starts('ses_2')).toEqual([]);
  });

  it('that ran in the sandbox is not looked for in the user’s own', async () => {
    const home = await tempDir();
    expect(await doorOf('opencode').prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, opening: { session: 'ses_1', resume: true, token: null } })).toEqual([expect.stringMatching(/stays with the sandbox/u), OWN_SIGN_INS]);
  });
});

describe('its sign-ins', () => {
  it('are the user’s own, whose place a key given to Briefy takes for OpenCode Zen alone', async () => {
    const home = await tempDir();
    const said = (token: string | null) => doorOf('opencode').prepare?.({ home, cwd: home, file: '/cli', jail: unjailed(), reads: () => true, own: OWN, opening: { session: '', resume: false, token } });
    expect([await said(null), await said('zen-key')]).toEqual([[OWN_SIGN_INS], [expect.stringMatching(/^OpenCode Zen runs here on the key you gave Briefy/u)]]);
    expect([doorOf('opencode').ownLogin?.(), doorOf('kilo').ownLogin]).toEqual([true, undefined]);
  });
});

describe('its calls', () => {
  it.each([
    ['bash', { command: 'git push', workdir: '/w/sub' }, [{ kind: 'shell', command: 'git push', asYou: true, from: '/w/sub' }]], ['bash', null, []],
    ['read', { filePath: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['edit', { filePath: '/a' }, [{ kind: 'edit', path: '/a' }]], ['write', { filePath: '/a' }, [{ kind: 'edit', path: '/a' }]],
    ['apply_patch', { patchText: '*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n*** Delete File: b\n*** End Patch' }, [{ kind: 'edit', path: '/w/a' }, { kind: 'shell', command: 'rm -- \'b\'', asYou: true }]],
    ['grep', { pattern: 'a', path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['grep', { pattern: 'a', include: '.env*' }, [{ kind: 'read', path: '/w', files: ['/w/.env*'] }]],
    ['grep', { pattern: 'a', include: '{.env,a.ts}' }, [{ kind: 'read', path: '/w', files: ['/w/.env', '/w/a.ts'] }]], ['grep', { pattern: 'a', path: 'src', include: '*.ts .env' }, [{ kind: 'read', path: '/w/src', files: ['/w/src/*.ts', '/w/src/.env'] }]], ['grep', { pattern: 'a' }, []],
    ['grep', { pattern: 'a', path: 'src', include: '!*.ts' }, [{ kind: 'read', path: '/w/src' }]], ['glob', { pattern: '*' }, []],
  ])('by %s with %j are read as what they do', (tool, input, read) => {
    const placed = read.map((call) => ({ from: '/w', ...call }));
    expect([readOf('opencode', tool, input), readOf('kilo', tool, input)]).toEqual([placed, placed]);
  });

  it('of Kilo’s own tools are read as what they do', () => {
    const at = (tool: string, input: object): unknown => readOf('kilo', tool, input);
    expect(at('background_process', { action: 'start', command: 'git push', workdir: 'sub' })).toEqual([{ kind: 'shell', command: 'git push', asYou: true, from: '/w/sub' }]);
    expect(at('background_process', { action: 'list' })).toEqual([]);
    expect(at('send_file', { path: '.env' })).toEqual([{ kind: 'read', path: '/w/.env', from: '/w' }]);
    expect([at('generate_image', { path: 'b.png', image: 'a.png' }), at('generate_image', { path: 'b.png' })]).toEqual([[{ kind: 'read', path: '/w/a.png', from: '/w' }, { kind: 'edit', path: '/w/b.png', from: '/w' }], [{ kind: 'edit', path: '/w/b.png', from: '/w' }]]);
  });
});
