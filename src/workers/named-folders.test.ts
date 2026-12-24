import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_CONFIG, readConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { hostBackend, onHost, plainSpec, shellIn } from './jail-fixture.js';
import { bwrapArgs, jailFor, jailRules, jailSpecOf, type JailSpec } from './jail.js';
import { nameFolders, refusedFolders } from './named-folders.js';
import { tempDir } from './fixture.js';

const put = (path: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'x'); return path; };
/** The spec a jail is really built on, with what you named in it. */
const built = (s: JailSpec): JailSpec => { const made = jailSpecOf(jailFor(s)); if (made === null) throw new Error('no spec kept'); return made; };
const homeWith = async (at?: string): Promise<string> => {
  const home = realpathSync(at ?? await tempDir());
  for (const file of ['sdks/kit/lib.a', '.kit/data', 'other/x', '.aws/credentials', '.aws/kit/x']) put(join(home, file));
  return home;
};

afterEach(() => { nameFolders([]); vi.unstubAllEnvs(); });

describe('the folders you name for workers to read', () => {
  it('open whole and read-only, on both backends, and nothing beside them', async () => {
    const home = await homeWith();
    expect(nameFolders(['~/sdks', join(home, '.kit')], home)).toEqual([]);
    const s = built(plainSpec(home)), rules = jailRules(s);
    expect(['sdks/kit/lib.a', '.kit/data', 'other/x', '.aws/credentials'].map((f) => rules.reads(join(home, f)))).toEqual([true, true, false, false]);
    const args = bwrapArgs({ ...s, backend: 'bwrap' }).join(' ');
    for (const open of ['sdks', '.kit']) expect(args, open).toContain(`--ro-bind ${join(home, open)} ${join(home, open)}`);
    expect(args).not.toContain(join(home, 'other'));
  });

  it('are refused by name where one is a secret place, holds one or lies in one, by a link too', async () => {
    const home = await homeWith();
    symlinkSync(join(home, '.aws'), join(home, 'cloud'));
    const wrong = ['~/.aws', '~/.aws/kit', '~/.config', '~', '/', '~/cloud', paths.home, 'sdks', '~/not-there', '~/other/x'];
    const said = nameFolders([...wrong, '~/sdks'], home);
    expect(said.map((line) => line.split(' — ')[0])).toEqual(wrong);
    const rules = jailRules(built(plainSpec(home)));
    expect(['.aws/credentials', '.aws/kit/x', 'other/x', 'sdks/kit/lib.a'].map((f) => rules.reads(join(home, f)))).toEqual([false, false, false, true]);
    expect(refusedFolders(wrong, home)).toEqual(said);
  });

  it('open nothing elsewhere where one is replaced by a link afterwards', async () => {
    for (const [to, file] of [['.aws', 'credentials'], ['other', 'x']] as const) {
      const home = await homeWith();
      nameFolders(['~/sdks'], home);
      rmSync(join(home, 'sdks'), { recursive: true });
      symlinkSync(join(home, to), join(home, 'sdks'));
      const s = built(plainSpec(home));
      expect([jailRules(s).reads(join(home, to, file)), jailRules(s).reads(join(home, 'sdks', file))], to).toEqual([false, false]);
      expect(bwrapArgs({ ...s, backend: 'bwrap' }).join(' '), to).not.toContain(`--ro-bind ${join(home, 'sdks')} `);
    }
  });

  it('are your own settings’ to name, never a repository’s, and none for the chat’s commands', async () => {
    const home = await homeWith(), repo = join(home, 'wt');
    mkdirSync(repo);
    writeFileSync(join(repo, '.briefy.json'), JSON.stringify({ workerReads: ['~/other'] }));
    const file = join(home, 'config.json');
    expect((await readConfig(file)).workerReads).toEqual(DEFAULT_CONFIG.workerReads);
    writeFileSync(file, JSON.stringify({ workerReads: ['~/sdks'] }));
    nameFolders((await readConfig(file)).workerReads, home);
    expect(['sdks/kit/lib.a', 'other/x'].map((f) => jailRules(built(plainSpec(home, { worktree: repo }))).reads(join(home, f)))).toEqual([true, false]);
    expect(jailRules(built(plainSpec(home, { worktree: repo, chat: true }))).reads(join(home, 'sdks/kit/lib.a'))).toBe(false);
  });

  onHost('are read and not written inside the jail', async () => {
    const home = await homeWith(mkdtempSync(join(dirname(tmpdir()), 'named-'))), worktree = await tempDir();
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); });
    nameFolders(['~/sdks'], home);
    const run = shellIn(jailFor(plainSpec(home, { backend: hostBackend(), worktree })), { cwd: worktree, home });
    const read = run(`cat '${join(home, 'sdks/kit/lib.a')}'`);
    expect(read.stdout, read.stderr).toBe('x');
    for (const line of [`echo y > '${join(home, 'sdks/kit/lib.a')}'`, `cat '${join(home, 'other/x')}'`, `ls '${home}'`]) expect(run(line).status, line).not.toBe(0);
  });
});
