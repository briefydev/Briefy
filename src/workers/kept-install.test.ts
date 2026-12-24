// Each checkout gets the install its own lockfile names (`kept-install.ts`; the owner, 2026-11-28). The first-run walk:
// a project's main checkout had no packages, every new checkout was told they were installed, and a room's checks said
// `tsc: command not found`.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err } from '../core/result.js';
import { installedIn, installInto, MADE_FROM, sharedRule, withShared, type Git, type Installed } from './deps.js';
import { rulesEditedIn, writeRulesFiles } from './rules-files.js';
import { diskClones } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { ONE_RULE as compiled } from '../memory/fixture.js';
import { freshenedFor, installsWith, providedFor } from './kept-install.js';
import { readOnlyInside } from './unremovable-fixture.js';

const CLONES = diskClones();
const LOCK = 'package-lock.json';
const MARK = '.package-lock.json';
const ignoresAll = (): Promise<boolean> => Promise.resolve(true);
/** No sibling checkout is listed: the route a daemon with no installer falls back to finds nothing. */
const noGit: Git = () => Promise.resolve(err(new Error('no git here')));
const dir = (name: string): Promise<string> => mkdtemp(join(tmpdir(), `briefy-kept-${name}-`));

/** A stand-in for the clean install: the packages the lockfile names, and the manager's own mark, written last. */
const installing = (): { readonly run: (at: string) => Promise<boolean>; readonly ran: string[] } => {
  const ran: string[] = [];
  return { ran, run: async (at) => {
    ran.push(at);
    await mkdir(join(at, 'node_modules', 'typescript'), { recursive: true });
    await writeFile(join(at, 'node_modules', 'typescript', 'index.js'), `// from ${await readFile(join(at, LOCK), 'utf8')}`);
    await writeFile(join(at, 'node_modules', MARK), '{}');
    return true;
  } };
};

/** A main checkout and a new checkout of it, each holding the lockfile `lock`; `kept` is where its installs are kept. */
const cut = async (lock: string): Promise<{ readonly repo: string; readonly worktree: string; readonly kept: string }> => {
  const [repo, worktree, home] = await Promise.all([dir('repo'), dir('wt'), dir('home')]);
  await Promise.all([writeFile(join(repo, LOCK), lock), writeFile(join(worktree, LOCK), lock)]);
  return { repo, worktree, kept: join(home, 'installs') };
};
/** The main checkout's own install, finished `secondsAfter` its lockfile was written (before it, where negative). */
const mainInstalled = async (repo: string, secondsAfter: number): Promise<void> => {
  await mkdir(join(repo, 'node_modules', 'left-pad'), { recursive: true });
  await writeFile(join(repo, 'node_modules', MARK), '{}');
  const at = Date.now() / 1000;
  await utimes(join(repo, LOCK), at, at);
  await utimes(join(repo, 'node_modules', MARK), at + secondsAfter, at + secondsAfter);
};
const provide = async (c: { readonly repo: string; readonly worktree: string; readonly kept: string }): Promise<Installed> =>
  providedFor(noGit, { ...c, ignored: ignoresAll }, await installInto(c.repo, c.worktree, ignoresAll, {}));

afterEach(() => { installsWith(null); });

describe('the packages a new checkout is given', () => {
  it('are the main checkout’s own, linked, while its install is the one the lockfile names', async () => {
    const c = await cut('lock 1'), install = installing();
    installsWith(install.run);
    await mainInstalled(c.repo, 5);
    expect(await provide(c)).toEqual({ linked: ['node_modules'], cloned: [] });
    expect(install.ran).toEqual([]);
  });

  it.skipIf(!CLONES)('are installed by Briefy where the main checkout has none, kept, and cloned into the next checkout', async () => {
    const c = await cut('lock 1'), install = installing();
    installsWith(install.run);
    const first = await provide(c);
    expect(first).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(sharedRule(first)).toContain("this checkout's own copy, already installed from its lockfile");
    expect(install.ran).toEqual([c.worktree]);
    // The next checkout on the same lockfile takes the kept one: no second install, and a folder of its own.
    const next = { ...c, worktree: await dir('wt') };
    await writeFile(join(next.worktree, LOCK), 'lock 1');
    expect(await provide(next)).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(install.ran).toEqual([c.worktree]);
    expect(await readFile(join(next.worktree, 'node_modules', 'typescript', 'index.js'), 'utf8')).toBe('// from lock 1');
    await writeFile(join(next.worktree, 'node_modules', 'typescript', 'index.js'), 'patched');
    expect(await readFile(join(c.worktree, 'node_modules', 'typescript', 'index.js'), 'utf8')).toBe('// from lock 1');
  });

  it.skipIf(!CLONES)('replace the main checkout’s install where its lockfile was written after it, or is another one', async () => {
    const stale = await cut('lock 2'), install = installing();
    installsWith(install.run);
    await mainInstalled(stale.repo, -60);
    expect(await provide(stale)).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(existsSync(join(stale.worktree, 'node_modules', 'left-pad'))).toBe(false);
    // A checkout on another lockfile than the main one's: a task's own, or its goal's.
    const other = await cut('lock 1');
    await mainInstalled(other.repo, 5);
    await writeFile(join(other.worktree, LOCK), 'lock 3');
    expect(await provide(other)).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(await readFile(join(other.worktree, 'node_modules', 'typescript', 'index.js'), 'utf8')).toBe('// from lock 3');
    expect(install.ran).toEqual([stale.worktree, other.worktree]);
  });

  it.skipIf(!CLONES)('keep a repo’s three newest installs, one per lockfile', async () => {
    const c = await cut('lock 1'), install = installing();
    installsWith(install.run);
    for (const lock of ['lock 1', 'lock 2', 'lock 3', 'lock 4']) {
      const worktree = await dir('wt');
      await writeFile(join(worktree, LOCK), lock);
      await provide({ ...c, worktree });
    }
    expect(await readdir(c.kept)).toHaveLength(3);
  });

  it('leave nothing behind where the install fails, so no rule calls half of one installed', async () => {
    const c = await cut('lock 1');
    installsWith(async (at) => { await mkdir(join(at, 'node_modules', '.tmp'), { recursive: true }); return false; });
    const given = await provide(c);
    expect(given).toEqual({ linked: [], cloned: [] });
    expect(existsSync(join(c.worktree, 'node_modules'))).toBe(false);
    expect(sharedRule(given)).toBe('');
  });

  // An independent read, 2026-11-28: the main checkout's packages were moved out before the install was tried, so a
  // failed one — no jail, no package manager, no network — left the checkout with none, and the next one waited again.
  it('give back what the checkout held where the right install cannot be made, and ask no second checkout at once', async () => {
    const c = await cut('lock 2');
    await mainInstalled(c.repo, -60);
    let ran = 0;
    installsWith(async (at) => { ran += 1; await mkdir(join(at, 'node_modules', '.tmp'), { recursive: true }); return false; });
    expect(await provide(c)).toEqual({ linked: ['node_modules'], cloned: [] });
    expect(existsSync(join(c.worktree, 'node_modules', 'left-pad'))).toBe(true);
    const second = await dir('wt-second');
    await writeFile(join(second, LOCK), 'lock 2');
    expect([await provide({ ...c, worktree: second }), ran]).toEqual([{ linked: ['node_modules'], cloned: [] }, 1]);
  });

  it.each(['says it failed', 'throws'])('give back what the checkout held where an install that %s left a folder nothing can remove', async (ends) => {
    const c = await cut('lock 2'), left = await dir('left');
    await mainInstalled(c.repo, -60);
    installsWith(async (at) => {
      await rename(left, join(at, 'node_modules'));
      if (ends === 'throws') throw new Error('the installer went');
      return false;
    });
    let given: Installed | undefined;
    expect(await readOnlyInside(left, async () => { given = await provide(c); })).toEqual({ said: 1, unhandled: 0 });
    expect([given, existsSync(join(c.worktree, 'node_modules', 'left-pad')), existsSync(join(c.worktree, 'node_modules', 'read-only'))]).toEqual([{ linked: ['node_modules'], cloned: [] }, true, false]);
  });

  it('give back what the checkout held where a failed install left its own folder read-only', async () => {
    const c = await cut('lock 2');
    await mainInstalled(c.repo, -60);
    installsWith(async (at) => {
      await mkdir(join(at, 'node_modules', 'half'), { recursive: true });
      await chmod(join(at, 'node_modules'), 0o555);
      return false;
    });
    expect(await provide(c)).toEqual({ linked: ['node_modules'], cloned: [] });
    expect(['left-pad', 'half'].map((name) => existsSync(join(c.worktree, 'node_modules', name)))).toEqual([true, false]);
  });

  // An install runs the project's own scripts: what stands in its folder afterwards is not taken on trust.
  it.each(['the folder', 'the mark'])('are marked and kept only inside their own checkout, where %s is a link', async (linked) => {
    const c = await cut('lock 1'), elsewhere = await dir('elsewhere'), install = installing();
    await writeFile(join(elsewhere, 'mine'), 'mine');
    installsWith(async (at) => {
      if (linked === 'the folder') await symlink(elsewhere, join(at, 'node_modules'));
      else await install.run(at).then(() => symlink(join(elsewhere, 'mine'), join(at, 'node_modules', MADE_FROM)));
      return true;
    });
    await provide(c);
    expect([await readdir(elsewhere), await readFile(join(elsewhere, 'mine'), 'utf8')]).toEqual([['mine'], 'mine']);
    // The mark takes its own place over a link; a folder that is one is not kept.
    if (linked === 'the folder') expect(existsSync(c.kept)).toBe(false);
    else expect((await lstat(join(c.worktree, 'node_modules', MADE_FROM))).isFile()).toBe(true);
  });

  it.skipIf(!CLONES)('keep a whole install over the half copy a daemon died on, never one copied inside it', async () => {
    const install = installing();
    installsWith(install.run);
    // The name an install of this lockfile is kept under, read off one kept elsewhere.
    const elsewhere = await cut('lock 1');
    await provide(elsewhere);
    const [key] = await readdir(elsewhere.kept);
    const c = await cut('lock 1');
    await mkdir(join(c.kept, `${key ?? ''}.coming`, 'half'), { recursive: true });
    await provide(c);
    expect([existsSync(join(c.kept, key ?? '', 'typescript', 'index.js')), existsSync(join(c.kept, key ?? '', 'node_modules'))]).toEqual([true, false]);
  });

  it('are what they were before where the checkout has no such lockfile, the repo tracks its packages, or no installer is set', async () => {
    const install = installing();
    // No installer: a test's or an eval's daemon installs nothing, and a stale main install is still linked.
    const unset = await cut('lock 1');
    await mainInstalled(unset.repo, -60);
    expect(await provide(unset)).toEqual({ linked: ['node_modules'], cloned: [] });
    installsWith(install.run);
    const bare = { repo: await dir('repo'), worktree: await dir('wt'), kept: await dir('home') };
    expect(await provide(bare)).toEqual({ linked: [], cloned: [] });
    const tracked = await cut('lock 1');
    expect(await providedFor(noGit, { ...tracked, ignored: () => Promise.resolve(false) }, { linked: [], cloned: [] })).toEqual({ linked: [], cloned: [] });
    expect(install.ran).toEqual([]);
  });
});

// 2026-11-30: a task's worker added a package, the lockfile changed under the packages its checkout was cut with, and
// the task's own checks ran on the old install; only the merge's checkout installed afresh.
describe('the packages a task’s own checks run on', () => {
  /** Freshened as the verifier does, counting how often the watch would be stopped for a swap. */
  const freshen = async (c: { readonly repo: string; readonly worktree: string; readonly kept: string }): Promise<{ readonly said: string; readonly stops: number }> => {
    let stops = 0;
    const said = await freshenedFor({ ...c, ignored: ignoresAll }, { before: () => { stops += 1; } });
    return { said, stops };
  };
  /** A checkout cut on `lock` with the main checkout's current install linked in, `run` the installer from then on. */
  const linkedOn = async (lock: string, run: (at: string) => Promise<boolean>): Promise<{ readonly c: Awaited<ReturnType<typeof cut>>; readonly given: Installed }> => {
    const c = await cut(lock);
    installsWith(run);
    await mainInstalled(c.repo, 5);
    return { c, given: await provide(c) };
  };

  /** Its rules written, naming what it was given, and its lockfile changed after. */
  const relocked = async (c: { readonly worktree: string }, given: Installed): Promise<void> => {
    await writeRulesFiles(withShared(compiled, given), c.worktree, 'x');
    await writeFile(join(c.worktree, LOCK), 'lock 2');
  };

  it('are installed afresh, once, into the checkout’s own folder where its lockfile changed, the main checkout’s left as it was', async () => {
    const install = installing(), { c, given } = await linkedOn('lock 1', install.run);
    await relocked(c, given);
    expect(await freshen(c)).toEqual({ said: `node_modules did not match ${LOCK}, so it was installed afresh from it before the checks`, stops: 1 });
    expect(install.ran).toEqual([c.worktree]);
    expect(await installedIn(c.worktree)).toEqual({ linked: [], cloned: ['node_modules'] });
    expect(await readFile(join(c.worktree, 'node_modules', 'typescript', 'index.js'), 'utf8')).toBe('// from lock 2');
    expect([existsSync(join(c.repo, 'node_modules', 'left-pad')), existsSync(join(c.repo, 'node_modules', 'typescript'))]).toEqual([true, false]);
    // The rules now say the copy is the checkout's own, still sealed as Briefy's.
    const rules = await readFile(join(c.worktree, 'AGENTS.md'), 'utf8');
    expect([rules.includes(sharedRule({ linked: [], cloned: ['node_modules'] })), rules.includes('linked from the main checkout'), await rulesEditedIn(c.worktree)]).toEqual([true, false, []]);
    // Checked again on the same lockfile: nothing more installed, nothing stopped.
    expect([await freshen(c), install.ran.length]).toEqual([{ said: '', stops: 0 }, 1]);
  });

  it('are installed afresh though a folder in the old ones cannot be removed: the daemon stays up, and its log names what is left', async () => {
    const install = installing(), { c } = await linkedOn('lock 1', install.run);
    await writeFile(join(c.worktree, LOCK), 'lock 2');
    expect(await readOnlyInside(join(c.worktree, 'node_modules'), () => freshen(c))).toEqual({ said: 1, unhandled: 0 });
    expect([install.ran, existsSync(join(c.worktree, 'node_modules', 'typescript')), existsSync(join(c.worktree, 'node_modules', 'read-only'))]).toEqual([[c.worktree], true, false]);
  });

  it('say they are gone, in the verdict and in the rules, where a failed install’s old ones cannot be put back', async () => {
    const aside: string[] = [], { c, given } = await linkedOn('lock 1', async () => {
      await chmod(aside[0] ?? '', 0o555);
      return false;
    });
    aside.push(`${c.kept}.aside`);
    await relocked(c, given);
    const gone = `node_modules did not match ${LOCK}, and a clean install from it failed: the checks ran without the packages it names`;
    try {
      // The next check finds none there, and does not ask the installer again.
      const missing = `node_modules was missing beside ${LOCK}, and a clean install from it failed in the last ten minutes, so it was not tried again: the checks ran without them`;
      expect([(await freshen(c)).said, (await freshen(c)).said]).toEqual([gone, missing]);
      const rules = await readFile(join(c.worktree, 'AGENTS.md'), 'utf8');
      expect([rules.includes('node_modules is not installed here.'), rules.includes('linked from the main checkout'), await rulesEditedIn(c.worktree)]).toEqual([true, false, []]);
      expect(await readdir(aside[0] ?? '')).toHaveLength(1);
      // An install that then finishes is what the rules name.
      installsWith(installing().run);
      expect((await freshen(c)).said).toContain('installed afresh');
      expect(await readdir(aside[0] ?? '')).toHaveLength(1);
      const after = await readFile(join(c.worktree, 'AGENTS.md'), 'utf8');
      expect([after.includes('is not installed here'), after.includes("this checkout's own copy"), await rulesEditedIn(c.worktree)]).toEqual([false, true, []]);
    } finally { await chmod(aside[0] ?? '', 0o755); }
  });

  // Whatever stands in the mark's place, the look ends, and the packages beside it are taken for no lockfile's.
  const afreshOver = async (place: (mark: string, was: { readonly key: string; readonly repo: string }) => unknown): Promise<void> => {
    const c = await cut('lock 1'), install = installing();
    installsWith(install.run);
    await provide(c);
    const mark = join(c.worktree, 'node_modules', MADE_FROM), key = await readFile(mark, 'utf8');
    await rm(c.kept, { recursive: true, force: true });
    await rm(mark);
    await place(mark, { key, repo: c.repo });
    expect(await freshen(c)).toEqual({ said: `node_modules did not match ${LOCK}, so it was installed afresh from it before the checks`, stops: 1 });
    expect([install.ran.length, (await lstat(mark)).isFile(), await readFile(mark, 'utf8')]).toEqual([2, true, key]);
    expect((await freshen(c)).stops).toBe(0);
  };
  onHost('are installed afresh where the mark Briefy left is a pipe', () => afreshOver((mark) => execFileSync('mkfifo', [mark])));
  it('are installed afresh where the mark Briefy left is a link', () => afreshOver(async (mark, { key, repo }) => {
    await writeFile(join(repo, 'key'), key);
    await symlink(join(repo, 'key'), mark);
  }));
  it('are installed afresh where the mark Briefy left is empty', () => afreshOver((mark) => writeFile(mark, '')));
  it('are installed afresh where the mark Briefy left holds more than a mark', () => afreshOver((mark, { key }) => writeFile(mark, `${key}${' '.repeat(100)}`)));

  it('install nothing and stop nothing where the lockfile did not change', async () => {
    const install = installing(), { c } = await linkedOn('lock 1', install.run);
    expect([await freshen(c), install.ran.length]).toEqual([{ said: '', stops: 0 }, 0]);
    expect(await installedIn(c.worktree)).toEqual({ linked: ['node_modules'], cloned: [] });
  });

  it('say a failed install, one failed lately, and a folder that could not be set aside, each in its own words', async () => {
    let ran = 0;
    const { c } = await linkedOn('lock 1', async (at) => { ran += 1; await mkdir(join(at, 'node_modules', '.tmp'), { recursive: true }); return false; });
    await writeFile(join(c.worktree, LOCK), 'lock 2');
    expect((await freshen(c)).said).toBe(`node_modules did not match ${LOCK}, and a clean install from it failed: the checks ran on the packages the checkout had`);
    expect([(await freshen(c)).said, ran]).toEqual([`node_modules did not match ${LOCK}, and a clean install from it failed in the last ten minutes, so it was not tried again: the checks ran on the packages the checkout had`, 1]);
    expect(existsSync(join(c.worktree, 'node_modules', 'left-pad'))).toBe(true);
    // With no packages to begin with, there is nothing that did not match and nothing the checks ran on.
    const bare = await cut('lock 4');
    installsWith(() => Promise.resolve(false));
    expect([(await freshen(bare)).said, (await freshen(bare)).said]).toEqual([
      `node_modules was missing beside ${LOCK}, and a clean install from it failed: the checks ran without them`,
      `node_modules was missing beside ${LOCK}, and a clean install from it failed in the last ten minutes, so it was not tried again: the checks ran without them`,
    ]);
    const empty = await cut('lock 5');
    installsWith(installing().run);
    expect(await freshen(empty)).toEqual({ said: `node_modules was missing beside ${LOCK}, so it was installed afresh from it before the checks`, stops: 1 });
    // Where the folder beside the kept installs is a file, what the checkout holds cannot be moved aside.
    const { c: stuck } = await linkedOn('lock 1', installing().run);
    await writeFile(join(stuck.worktree, LOCK), 'lock 3');
    await writeFile(`${stuck.kept}.aside`, 'not a folder');
    expect((await freshen(stuck)).said).toBe(`node_modules did not match ${LOCK}, and what the checkout held could not be set aside, so nothing was installed: the checks ran on the packages it had`);
    expect(await installedIn(stuck.worktree)).toEqual({ linked: ['node_modules'], cloned: [] });
  });
});
