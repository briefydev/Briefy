// A turn's folder is open to the lines of that turn: every other sandbox is kept from reading and writing it, one drawn
// before the folder was made included, and so are the file tools of a CLI outside the sandbox.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { tempDir } from './fixture.js';
import { onHost, plainSpec, shellIn } from './jail-fixture.js';
import { detectedJail, jailFor, seatbeltProfile, type Jail, type JailSpec } from './jail.js';
import { newTurnFolder, readyTurns, turnsFolder } from './jail-turn.js';
import { checkJail } from './shared-checks.js';

afterEach(() => { vi.unstubAllEnvs(); });

/** A worker's sandbox on `cwd`, or a line's, with the folder of its turn. */
const drawn = (cwd: string, turn: readonly string[] = [], over: Partial<JailSpec> = {}): Jail => {
  const jail = detectedJail({ worktree: cwd, writable: turn, guarded: [], vendor: [], net: 'none', home: homedir(), denied: [], ...over });
  if (!jail.ok) throw new Error(jail.error);
  return jail.value;
};
/** Another turn's folder, made now, with a script in it. */
const anothers = async (): Promise<string> => {
  if (!(await readyTurns())) throw new Error('the temp folder takes no folder');
  const folder = newTurnFolder();
  mkdirSync(folder, { mode: 0o700 });
  onTestFinished(() => { rmSync(folder, { recursive: true, force: true }); });
  writeFileSync(resolve(folder, 'step.sh'), 'echo first\n');
  return folder;
};
/** A temp folder of the test's own, with the parent of the turns' folders in it. */
const ownTemp = async (): Promise<string> => {
  const temp = await tempDir();
  vi.stubEnv('TMPDIR', temp);
  await readyTurns();
  return temp;
};
const tries = (folder: string): readonly string[] => [
  `cat ${folder}/step.sh`, `ls ${folder}/.`, `echo second > ${folder}/step.sh`, `echo new > ${folder}/new`, `ln ${folder}/step.sh linked && cat linked`,
  ...(process.platform === 'darwin' ? [`cp -c ${folder}/step.sh cloned && cat cloned`] : []),
  `mv ${folder} ${folder}0`, `rm -rf ${folder}`, `mv ${dirname(folder)} ${dirname(folder)}0`,
];
/** Each of these sandboxes writes in its own folder, and reaches nothing of a turn's folder made after it was drawn. */
const expectClosed = async (cwd: string, jails: readonly Jail[]): Promise<void> => {
  const folder = await anothers();
  for (const jail of jails) {
    const line = shellIn(jail, { cwd, home: homedir() });
    expect(line('echo here > here && cat here').stdout).toBe('here\n');
    expect(tries(folder).map((tried) => line(tried).stdout)).toEqual(tries(folder).map(() => ''));
    expect([readFileSync(resolve(folder, 'step.sh'), 'utf8'), statSync(resolve(folder, 'step.sh')).nlink, existsSync(resolve(folder, 'new'))]).toEqual(['echo first\n', 1, false]);
  }
};

describe('the folder of a turn', () => {
  const places = (): { readonly mine: string; readonly other: string } => ({ mine: `${turnsFolder()}/0a1b2c3d`, other: `${turnsFolder()}/4e5f6a7b` });

  it('is closed by the profile after every rule that opens a folder, but for the turn it is of', () => {
    const { mine } = places(), rules = seatbeltProfile(plainSpec('/Users/dev', { writable: [mine] })).split('\n');
    const line = rules.findIndex((rule) => rule.startsWith('(deny file-read-data file-read-xattr file-write* file-link'));
    expect(rules[line]).toContain(`(regex "^.*/${basename(turnsFolder())}(-[2-8])?(/|$)") (require-not (subpath "${mine}"))`);
    expect(rules.slice(line).filter((rule) => rule.startsWith('(allow file-'))).toEqual([]);
    // No folder over the parent that this sandbox writes is moved from over it.
    expect(rules.filter((rule) => rule.startsWith('(deny file-write-unlink')).join()).toContain(`(literal "${dirname(turnsFolder())}")`);
  });

  it('is closed to the file tools of a CLI outside the sandbox, and so are its other names, in any temp folder', () => {
    const { mine, other } = places(), spec = plainSpec('/Users/dev', { writable: [mine] }), { rules } = jailFor(spec), above = dirname(turnsFolder());
    expect([mine, other, `${other}/a.txt`, turnsFolder()].map((at) => [rules.reads(at), rules.writes(at)])).toEqual([[true, true], [false, false], [false, false], [false, false]]);
    expect([rules.searches(mine), rules.searches(turnsFolder()), rules.reads(`${above}/notes.txt`)]).toEqual([true, false, true]);
    for (const at of [`${turnsFolder()}-8/a.txt`, `/var/tmp/${basename(turnsFolder())}/a.txt`]) expect([rules.reads(at), rules.writes(at)]).toEqual([false, false]);
    expect([`${turnsFolder()}-9`, `${turnsFolder()}0`, `${above}/briefy-turns.md`].map((at) => rules.reads(at))).toEqual([true, true, true]);
  });

  it('is kept from a search of the temp folder whole, made outside the sandbox, while it is there', async () => {
    const cwd = await tempDir();
    await ownTemp();
    const mine = newTurnFolder(), above = dirname(turnsFolder()), { rules } = jailFor(plainSpec('/Users/dev', { worktree: cwd, writable: [mine], cliOutside: { open: [] } }));
    mkdirSync(mine);
    expect([rules.searches(mine), rules.searches(above)]).toEqual([true, true]);
    const other = await anothers();
    expect([rules.searches(mine), rules.searches(above)]).toEqual([true, false]);
    rmSync(other, { recursive: true });
    expect(rules.searches(above)).toBe(true);
  });

  it('lies in the very parent found first: another by its name is refused, and one gone is made again', async () => {
    const temp = await tempDir();
    vi.stubEnv('TMPDIR', temp);
    expect(await readyTurns()).toBe(true);
    const parent = turnsFolder();
    renameSync(parent, `${parent}-was`);
    mkdirSync(parent);
    expect(await readyTurns()).toBe(false);
    rmSync(parent, { recursive: true });
    expect([await readyTurns(), turnsFolder()]).toEqual([true, parent]);
  });

  it('lies in a real folder of the user’s own, private to them: another thing by that name stays, and the next name is taken', async () => {
    const temp = await tempDir(), elsewhere = await tempDir();
    vi.stubEnv('TMPDIR', temp);
    const first = turnsFolder();
    symlinkSync(elsewhere, first);
    expect(await readyTurns()).toBe(true);
    expect([dirname(turnsFolder()), basename(turnsFolder())]).toEqual([dirname(first), `${basename(first)}-2`]);
    expect([lstatSync(first).isSymbolicLink(), statSync(turnsFolder()).mode & 0o777]).toEqual([true, 0o700]);
  });

  it('has no parent where each name tried is another’s, and nothing there is touched', async () => {
    const temp = await tempDir();
    vi.stubEnv('TMPDIR', temp);
    const first = turnsFolder(), names = [first, ...Array.from({ length: 7 }, (_, i) => `${first}-${String(i + 2)}`)];
    for (const name of names) writeFileSync(name, 'theirs');
    expect(await readyTurns()).toBe(false);
    expect(readdirSync(temp).sort()).toEqual(names.map((name) => basename(name)).sort());
    expect(names.map((name) => readFileSync(name, 'utf8'))).toEqual(names.map(() => 'theirs'));
  });

  it('has its parent by the first name on a system that gives no user id', async () => {
    const temp = await tempDir(), getuid = Object.getOwnPropertyDescriptor(process, 'getuid');
    vi.stubEnv('TMPDIR', temp);
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true });
    onTestFinished(() => { if (getuid !== undefined) Object.defineProperty(process, 'getuid', getuid); });
    expect(await readyTurns()).toBe(true);
    expect(readdirSync(temp)).toEqual([basename(turnsFolder())]);
  });

  onHost('is neither read nor written from another sandbox, one drawn before it was made included', async () => {
    await readyTurns();
    const cwd = await tempDir(), check = checkJail(cwd);
    if (!check.ok) throw new Error(check.error);
    await expectClosed(cwd, [drawn(cwd), drawn(cwd, [await anothers()]), check.value]);
  });

  onHost('leaves the certificates of any process of Briefy’s as they are', async () => {
    const temp = await ownTemp(), cwd = await tempDir(), there = resolve(temp, 'briefy-code-hosts-1.pem'), late = resolve(temp, 'briefy-code-hosts-2.jks');
    writeFileSync(there, 'certificates\n');
    const jail = drawn(cwd), line = shellIn(jail, { cwd, home: homedir() });
    expect(line(`cat ${there}; echo b > ${temp}/notes.txt && cat ${temp}/notes.txt`).stdout).toBe('certificates\nb\n');
    for (const tried of [`echo own > ${there}`, `rm -f ${there}`, `echo own > mine && mv -f mine ${there}`, `ln ${there} second && echo own > second`,
      ...(process.platform === 'darwin' ? [`echo own > ${late}`, `ln -s ${cwd}/mine ${late}`, `mkdir ${late}`] : [])]) line(tried);
    expect(readFileSync(there, 'utf8')).toBe('certificates\n');
    expect(readdirSync(temp).filter((name) => name.startsWith('briefy-code-hosts-'))).toEqual(['briefy-code-hosts-1.pem']);
    expect([there, late, resolve(temp, 'notes.txt')].map((at) => jail.rules.writes(at))).toEqual([false, false, true]);
  });

  onHost('leaves what the user has in the temp folder read and written from a sandboxed line', async () => {
    const temp = await ownTemp(), cwd = await tempDir(), folder = await anothers();
    writeFileSync(resolve(temp, 'notes.txt'), 'notes\n');
    mkdirSync(resolve(temp, 'briefy-turns'));
    writeFileSync(resolve(temp, 'briefy-turns', 'a.txt'), 'a\n');
    for (const jail of [drawn(cwd), drawn(cwd, [folder])]) {
      const line = shellIn(jail, { cwd, home: homedir() });
      expect(line(`cat ${temp}/notes.txt ${temp}/briefy-turns/a.txt`).stdout).toBe('notes\na\n');
      expect(line(`echo b > ${temp}/briefy-turns/b.txt && echo new > ${temp}/new.txt && rm ${temp}/briefy-turns/b.txt && mv ${temp}/new.txt ${temp}/briefy-turns/new.txt && cat ${temp}/briefy-turns/new.txt`).stdout).toBe('new\n');
    }
    expect(readdirSync(resolve(temp, 'briefy-turns')).sort()).toEqual(['a.txt', 'new.txt']);
  });

  onHost('keeps what the sandbox of its own line holds in it: a repository’s hooks and config, and a folder it reads alone', async () => {
    const cwd = await tempDir(), folder = await anothers(), repo = resolve(folder, 'repo'), hooks = resolve(repo, '.git', 'hooks'), config = resolve(repo, '.git', 'config');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(config, 'config\n');
    const line = shellIn(drawn(cwd, [folder], { guarded: [hooks, config] }), { cwd, home: homedir() });
    expect(line(`echo a > ${repo}/a && cat ${repo}/a`).stdout).toBe('a\n');
    line(`echo hook > ${hooks}/pre-commit; echo second >> ${config}; mv ${hooks} ${hooks}0`);
    expect([readdirSync(resolve(repo, '.git')).sort(), readdirSync(hooks), readFileSync(config, 'utf8')]).toEqual([['config', 'hooks'], [], 'config\n']);
    const reads = shellIn(drawn(cwd, [folder], { readOnly: { root: repo, writable: [] } }), { cwd, home: homedir() });
    expect(reads(`echo b > ${folder}/b && cat ${folder}/b ${repo}/a; echo c > ${repo}/a`).stdout).toBe('b\na\n');
    expect(readFileSync(resolve(repo, 'a'), 'utf8')).toBe('a\n');
  });

  onHost('stays where it is beneath a folder a sandbox writes', async () => {
    const above = await tempDir(), temp = resolve(above, 'inner');
    mkdirSync(temp);
    vi.stubEnv('TMPDIR', temp);
    await readyTurns();
    const line = shellIn(drawn(above), { cwd: above, home: homedir() });
    line(`mv ${temp} ${temp}0`);
    expect(readdirSync(above)).toEqual(['inner']);
    await expectClosed(above, [drawn(above)]);
  });

  onHost('is closed to a sandbox whose own folder is the temp folder', async () => {
    const temp = await ownTemp();
    await expectClosed(temp, [drawn(temp)]);
  });

  onHost('lies in the temp folder the user set, closed to every other sandbox there too', async () => {
    const temp = mkdtempSync('/var/tmp/briefy-temp-'), cwd = await tempDir();
    onTestFinished(() => { rmSync(temp, { recursive: true, force: true }); });
    vi.stubEnv('TMPDIR', temp);
    await readyTurns();
    expect(basename(dirname(turnsFolder()))).toBe(basename(tmpdir()));
    await expectClosed(cwd, [drawn(cwd)]);
    const folder = await anothers();
    expect(shellIn(drawn(cwd, [folder]), { cwd, home: homedir() })(`sh ${folder}/step.sh`).stdout).toBe('first\n');
  });

  // Most Linux machines' temp folder, over which bubblewrap lays one of the sandbox's own.
  onHost('is there for its own turn’s lines, and kept from line to line, where the temp folder is /tmp itself', async () => {
    const cwd = await tempDir();
    vi.stubEnv('TMPDIR', '/tmp');
    const folder = await anothers(), line = shellIn(drawn(cwd, [folder]), { cwd, home: homedir() });
    expect(dirname(dirname(folder))).toBe(realpathSync('/tmp'));
    expect(line(`export TMPDIR=${folder}; made=$(mktemp -d "$TMPDIR/build.XXXXXX") && echo two > "$made/two" && cat "$made/two"`).stdout).toBe('two\n');
    expect(line(`cat ${folder}/build.*/two`).stdout).toBe('two\n');
  });

  onHost('is read, written and run from the sandbox of its own turn’s line', async () => {
    const cwd = await tempDir(), folder = await anothers(), line = shellIn(drawn(cwd, [folder]), { cwd, home: homedir() });
    expect(line(`sh ${folder}/step.sh; echo two > ${folder}/two; ls ${folder}`).stdout).toBe('first\nstep.sh\ntwo\n');
  });
});
