import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { INSTALLED_PROGRAMS } from '../core/budgets.js';
import { seePrograms, withPrograms } from './agent-homes.js';
import { installedPrograms, lookForInstalled, unreachedSaid } from './installed-programs.js';
import { seeInstalled } from './jail-home.js';
import { preparedFor, seeYours } from './pool-shared.js';
import { hostBackend, onHost, plainSpec, shellIn } from './jail-fixture.js';
import { bwrapArgs, jailFor, jailRules, seatbeltProfile } from './jail.js';
import { tempDir } from './fixture.js';
import { unopenedSaid } from './unreached.js';

const DATA = process.platform === 'darwin' ? 'Library/Application Support' : '.local/share';
const yours = vi.hoisted(() => ({ at: '' }));
vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => (yours.at === '' ? os.homedir() : yours.at) }; });

/** A folder that does not answer until it is let go, and how often it was asked. */
const stuck = vi.hoisted(() => ({ at: '', asked: 0, letGo: (): void => undefined }));
vi.mock('node:fs/promises', async (real) => {
  const fs = await real<typeof import('node:fs/promises')>();
  const readdir = async (...args: Parameters<typeof fs.readdir>): Promise<unknown> => {
    if (args[0] === stuck.at) { stuck.asked += 1; await new Promise<void>((resolve) => { stuck.letGo = resolve; }); }
    return fs.readdir(...args);
  };
  return { ...fs, readdir };
});

const PROGRAM = '#!/bin/sh\necho it runs\n';

const put = (path: string, mode: number, text = PROGRAM): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
};
/** A home whose data folder holds a tool with a program, files that are none beside it, and an app with data alone. */
const homeWith = async (at?: string): Promise<{ readonly home: string; readonly data: string }> => {
  const home = realpathSync(at ?? await tempDir()), data = join(home, DATA);
  put(join(data, 'tool', '1.0', 'run'), 0o755);
  put(join(data, 'tool', '1.0', 'notes'), 0o644, 'data');
  put(join(data, 'tool', '1.0', 'login'), 0o600, 'secret');
  put(join(data, 'app', 'profile', 'cookies'), 0o600, 'secret');
  return { home, data };
};

/** Such a home as your own, and the log's lines that hold some words. */
const livedIn = async () => {
  vi.stubEnv('XDG_DATA_HOME', undefined);
  const made = await homeWith(), written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  yours.at = made.home;
  return { ...made, logged: (words: string) => written.mock.calls.filter(([line]) => String(line).includes(words)) };
};

/** A `find` that waits as one does on a folder that never answers, until `finds.go` is there. */
const finds = { go: '' };
const findHangs = async (): Promise<void> => {
  const bin = realpathSync(await tempDir());
  finds.go = join(bin, 'go');
  put(join(bin, 'find'), 0o755, `#!/bin/sh\nwhile [ -d '${bin}' ] && [ ! -e '${finds.go}' ]; do sleep 0.05; done\nexec /usr/bin/find "$@"\n`);
  vi.stubEnv('PATH', [bin, process.env['PATH'] ?? ''].join(delimiter));
};
const findAnswers = (): void => { if (finds.go !== '' && existsSync(dirname(finds.go))) writeFileSync(finds.go, ''); };

/** Four workers begun while the folder `at` does not answer, the last after the others; and the folder answering again. */
const fourStartOn = async (at: string): Promise<void> => {
  await findHangs();
  stuck.at = at;
  const scratch = await tempDir();
  await Promise.all([1, 2, 3].map(() => preparedFor(scratch, {})));
  await preparedFor(scratch, {});
};
const answers = (): void => { stuck.at = ''; findAnswers(); stuck.letGo(); };

afterEach(() => { vi.unstubAllEnvs(); yours.at = ''; answers(); stuck.asked = 0; vi.restoreAllMocks(); });

describe('the programs your tools keep in your data folder', () => {
  it('are read by a worker, and nothing else there is, on both backends', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    const { home, data } = await homeWith();
    await seeInstalled(home);
    const rules = jailRules(plainSpec(home));
    expect(['run', 'notes', 'login'].map((f) => rules.reads(join(data, 'tool', '1.0', f)))).toEqual([true, false, false]);
    // A tool finds its versions by listing its own folder; the data folder and an app's stay unlisted.
    expect(['', 'tool', 'tool/1.0', 'app', 'app/profile'].map((d) => rules.reads(join(data, d)))).toEqual([false, true, true, false, false]);
    const args = bwrapArgs({ ...plainSpec(home), backend: 'bwrap' }).join(' ');
    expect(args).toContain(`--ro-bind-try ${join(data, 'tool', '1.0', 'run')} `);
    for (const closed of ['tool/1.0/notes', 'tool/1.0/login', 'app']) expect(args, closed).not.toContain(join(data, closed));
    expect(seatbeltProfile(plainSpec(home))).toContain(`(require-not (subpath "${join(data, 'tool', '1.0', 'run')}"))`);
  });

  it('stay closed in a secret place, which closes last', async () => {
    const { home, data } = await homeWith(), secret = join(data, 'cli');
    put(join(secret, 'bin', 'run'), 0o755);
    vi.stubEnv('XDG_DATA_HOME', undefined);
    vi.stubEnv('CODEX_HOME', secret);
    await seeInstalled(home);
    const rules = jailRules(plainSpec(home));
    expect([rules.reads(join(data, 'tool', '1.0', 'run')), rules.reads(join(secret, 'bin', 'run')), rules.reads(secret)]).toEqual([true, false, false]);
    // One a jail hides itself is closed over what the scan found in it.
    const denied = jailRules(plainSpec(home, { denied: [join(data, 'tool')] }));
    expect(denied.reads(join(data, 'tool', '1.0', 'run'))).toBe(false);
  });

  it('are never what a link names, to a file or a folder', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    const { home, data } = await homeWith(), elsewhere = join(home, 'Documents', 'tools');
    put(join(elsewhere, 'mine'), 0o755);
    symlinkSync(elsewhere, join(data, 'linked'));
    symlinkSync(join(elsewhere, 'mine'), join(data, 'tool', '1.0', 'linked'));
    await seeInstalled(home);
    const rules = jailRules(plainSpec(home));
    expect([join(data, 'tool', '1.0', 'run'), join(data, 'linked', 'mine'), join(data, 'tool', '1.0', 'linked'), join(elsewhere, 'mine')].map(rules.reads)).toEqual([true, false, false, false]);
  });

  it('leave a program your PATH links to there its whole package', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    const { home, data } = await homeWith(), bin = join(home, 'bin');
    mkdirSync(bin);
    symlinkSync(join(data, 'tool', '1.0', 'run'), join(bin, 'run'));
    // A PATH folder in an entry opened in part, whose links open the folder their program lies in.
    const shims = join(home, dirname(DATA), 'shims');
    mkdirSync(shims, { recursive: true });
    symlinkSync(join(data, 'tool', '1.0', 'run'), join(shims, 'run'));
    vi.stubEnv('PATH', [shims, process.env['PATH'] ?? ''].join(delimiter));
    await seeInstalled(home);
    expect(jailRules(plainSpec(home)).reads(join(data, 'tool', '1.0', 'notes'))).toBe(true);
  });

  it('follow XDG_DATA_HOME where the platform’s tools read it, and open no home named by it', async () => {
    const { home } = await homeWith(), moved = join(home, 'moved');
    const run = put(join(moved, 'tool', 'run'), 0o755);
    put(join(home, 'Documents', 'deploy'), 0o755);
    const linux = process.platform !== 'darwin';
    const found = async (env: NodeJS.ProcessEnv): Promise<readonly string[]> => { await lookForInstalled(home, [], env); return installedPrograms(home).programs; };
    expect((await found({ XDG_DATA_HOME: moved })).includes(run)).toBe(linux);
    if (linux) expect(await found({ XDG_DATA_HOME: home })).toEqual([]);
    expect(await found({})).toEqual([join(home, DATA, 'tool', '1.0', 'run')]);
  });

  it('are none you deleted: the trash the desktop keeps in XDG’s data folder is not looked at', async () => {
    const { home, data } = await homeWith(), thrown = put(join(data, 'Trash', 'files', 'old'), 0o755);
    await lookForInstalled(home, [], {});
    expect(installedPrograms(home).programs.includes(thrown)).toBe(process.platform === 'darwin');
    expect(installedPrograms(home).programs).toContain(join(data, 'tool', '1.0', 'run'));
  });

  it('are found before the first worker is, and looked for again before each', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    const { home, data } = await homeWith();
    yours.at = home;
    const opened = async (): Promise<number> => { await preparedFor(await tempDir(), {}); return installedPrograms(home).found; };
    expect(installedPrograms(home).found).toBe(0);
    expect(await opened()).toBe(1);
    const next = put(join(data, 'tool', '2.0', 'run'), 0o755);
    expect(installedPrograms(home).found).toBe(1);
    expect(await opened()).toBe(2);
    rmSync(next);
    expect(await opened()).toBe(1);
  });

  it('open nothing elsewhere where one, or a folder on its way, is replaced by a link once found', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    for (const replaced of ['tool/1.0/run', 'tool/1.0', 'tool']) {
      const { home, data } = await homeWith(), elsewhere = join(home, 'Documents', 'kept');
      for (const at of ['', '1.0', '1.0/run', 'run']) if (at.endsWith('run')) put(join(elsewhere, at), 0o755); else mkdirSync(join(elsewhere, at), { recursive: true });
      await seeInstalled(home);
      rmSync(join(data, replaced), { recursive: true });
      symlinkSync(replaced === 'tool/1.0/run' ? join(elsewhere, 'run') : elsewhere, join(data, replaced));
      const rules = jailRules(plainSpec(home));
      expect(['', 'run', '1.0/run'].map((f) => rules.reads(join(elsewhere, f))), replaced).toEqual([false, false, false]);
      expect(rules.reads(join(data, 'tool', '1.0', 'run')), replaced).toBe(false);
      const args = bwrapArgs({ ...plainSpec(home), backend: 'bwrap' }).join(' ');
      for (const bound of [join(data, 'tool', '1.0', 'run'), elsewhere]) for (const bind of ['--ro-bind', '--ro-bind-try']) expect(args, replaced).not.toContain(`${bind} ${bound}`);
    }
  });

  it('hold no worker up where the folder never answers: each starts on what was last found, and one look is left waiting', async () => {
    const { home, data, logged } = await livedIn();
    await seeInstalled(home);
    put(join(data, 'tool', '2.0', 'run'), 0o755);
    await fourStartOn(data);
    expect([stuck.asked, installedPrograms(home).found]).toEqual([1, 1]);
    expect(unreachedSaid(home)).toContain('did not answer');
    expect(unopenedSaid(home)).toContain(unreachedSaid(home));
    expect(logged('the 1 program last found in it')).toHaveLength(4);
    // Once it answers, the look left waiting is what the next worker starts on.
    answers();
    await vi.waitFor(() => { expect(installedPrograms(home).found).toBe(2); });
    expect([unreachedSaid(home), unopenedSaid(home).some((said) => said.includes('user data folder'))]).toEqual(['', false]);
  });

  it('are looked for again once the folder answers, though the look left waiting never ends', async () => {
    const { home, data } = await livedIn(), scratch = await tempDir();
    await fourStartOn(data);
    expect([stuck.asked, installedPrograms(home).found]).toEqual([1, 0]);
    // The folder is back; the first look stays lost.
    stuck.at = '';
    findAnswers();
    for (const [version, found] of [['2.0', 2], ['3.0', 3]] as const) {
      put(join(data, 'tool', version, 'run'), 0o755);
      await preparedFor(scratch, {});
      expect([installedPrograms(home).found, unreachedSaid(home)]).toEqual([found, '']);
    }
  });

  it('leave two looks waiting at most, where the folder answers and no look at it ends', async () => {
    const { home, data } = await livedIn(), scratch = await tempDir();
    stuck.at = data;
    for (const asked of [1, 2, 2, 2]) {
      await preparedFor(scratch, {});
      expect(stuck.asked).toBe(asked);
    }
    expect(unreachedSaid(home)).toContain('did not answer');
  });

  it('do not hold the daemon’s start where the folder never answers', async () => {
    const { home, data, logged } = await livedIn();
    stuck.at = data;
    // What `daemon.ts start` waits for before anything else.
    await seeYours();
    expect([stuck.asked, installedPrograms(home).found]).toEqual([1, 0]);
    expect(logged('start without the programs in it')).toHaveLength(1);
  });

  it('hold no worker up either where they are an agent CLI’s, in a folder you moved that never answers', async () => {
    const { home, logged } = await livedIn(), cli = realpathSync(await tempDir()), bin = await tempDir();
    const linked = (name: string): string => { symlinkSync(put(join(cli, 'bin', name), 0o755), join(bin, name)); return join(cli, 'bin', name); };
    const agent = linked('agent'), opens = (): readonly (string | undefined)[] => (withPrograms(plainSpec(home)).programs ?? []).map((p) => p.real);
    for (const [name, value] of [['PATH', [bin, process.env['PATH'] ?? ''].join(delimiter)], ['CODEX_HOME', cli]] as const) vi.stubEnv(name, value);
    await seePrograms(home);
    expect(new Set(opens())).toEqual(new Set([agent]));
    const added = linked('added');
    await fourStartOn(bin);
    expect([stuck.asked, new Set(opens())]).toEqual([1, new Set([agent])]);
    expect(logged('workers start with the programs last found in it until it does')).toHaveLength(4);
    expect(unopenedSaid(home)).toContain('A folder you moved an agent CLI to, or one on your PATH, did not answer when Briefy last looked there: a CLI that reads as missing may be installed.');
    answers();
    await vi.waitFor(() => { expect(new Set(opens())).toEqual(new Set([agent, added])); });
  });

  it('are found as deep as the budget says, and a worker is told where the rest was not looked at', async () => {
    const { home, data } = await homeWith(), run = join(data, 'tool', '1.0', 'run');
    put(join(data, 'tool', '1.0', 'deep', 'run'), 0o755);
    await lookForInstalled(home, [], {});
    expect(installedPrograms(home)).toMatchObject({ found: 1, programs: [run], cut: false });
    expect(unreachedSaid(home)).toBe('');
    for (let i = 0; i < INSTALLED_PROGRAMS.programs; i += 1) put(join(data, 'many', `run-${String(i)}`), 0o755);
    await lookForInstalled(home, [], {});
    expect(installedPrograms(home)).toMatchObject({ found: INSTALLED_PROGRAMS.programs, cut: true });
    expect(unreachedSaid(home)).toBe(`Your sandbox opens ${String(INSTALLED_PROGRAMS.programs)} programs from the user data folder, and Briefy stopped looking there at its limit: a tool that reads as missing may be installed.`);
  });

  onHost('run inside the jail, are never written, and lie beside nothing it can read', async () => {
    vi.stubEnv('XDG_DATA_HOME', undefined);
    const { home, data } = await homeWith(mkdtempSync(join(dirname(tmpdir()), 'programs-'))), worktree = await tempDir();
    try {
      await seeInstalled(home);
      const run = shellIn(jailFor(plainSpec(home, { backend: hostBackend(), worktree })), { cwd: worktree, home });
      const tool = join(data, 'tool', '1.0'), ran = run(`'${join(tool, 'run')}'`);
      expect(ran.stdout, ran.stderr).toBe('it runs\n');
      expect(run(`ls '${join(data, 'tool')}'`).stdout).toBe('1.0\n');
      for (const line of [`cat '${join(tool, 'notes')}'`, `cat '${join(tool, 'login')}'`, `ls '${join(data, 'app')}'`, `ls '${data}'`, `echo x >> '${join(tool, 'run')}'`]) expect(run(line).status, line).not.toBe(0);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
