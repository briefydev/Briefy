import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as config from '../core/config.js';
import { DEFAULT_CONFIG, readConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { hostBackend, onHost, plainSpec, shellIn } from './jail-fixture.js';
import { bwrapArgs, jailFor, jailRules, jailSpecOf, type JailSpec } from './jail.js';
import { namedFolders, nameFolders, refusedFolders, seeNamed } from './named-folders.js';
import { NO_RULES, tempDir, tempRepo } from './fixture.js';
import { createWorktree } from './worktree.js';

const put = (path: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'x'); return path; };
/** The spec a jail is really built on, with what you named in it. */
const built = (s: JailSpec): JailSpec => { const made = jailSpecOf(jailFor(s)); if (made === null) throw new Error('no spec kept'); return made; };
const homeWith = async (at?: string): Promise<string> => {
  const home = realpathSync(at ?? await tempDir());
  for (const file of ['sdks/kit/lib.a', '.kit/data', 'other/x', '.aws/credentials', '.aws/kit/x']) put(join(home, file));
  return home;
};

afterEach(() => { nameFolders([]); vi.unstubAllEnvs(); });

/** A worker's jail, and one the chat's commands run in. */
const WHOSE = [['a worker', {}], ['the chat', { chat: true }]] as const;

describe('the folders you name for workers and the chat to read', () => {
  it.each(WHOSE)('open whole and read-only to %s, on both backends, and nothing beside them', async (_whose, own) => {
    const home = await homeWith();
    expect(nameFolders(['~/sdks', join(home, '.kit')], home)).toEqual([]);
    const s = built(plainSpec(home, own)), rules = jailRules(s);
    expect(['sdks/kit/lib.a', '.kit/data', 'other/x', '.aws/credentials'].map((f) => rules.reads(join(home, f)))).toEqual([true, true, false, false]);
    const args = bwrapArgs({ ...s, backend: 'bwrap' }).join(' ');
    for (const open of ['sdks', '.kit']) expect(args, open).toContain(`--ro-bind-try ${join(home, open)} ${join(home, open)}`);
    expect(args).not.toContain(join(home, 'other'));
  });

  it.each(WHOSE)('are refused to %s by name where one is a secret place, holds one or lies in one, by a link too', async (_whose, own) => {
    const home = await homeWith();
    symlinkSync(join(home, '.aws'), join(home, 'cloud'));
    const wrong = ['~/.aws', '~/.aws/kit', '~/.config', '~', '/', '~/cloud', paths.home, 'sdks', '~/not-there', '~/other/x'];
    const said = nameFolders([...wrong, '~/sdks'], home);
    expect(said.map((line) => line.split(' — ')[0])).toEqual(wrong);
    const rules = jailRules(built(plainSpec(home, own)));
    expect(['.aws/credentials', '.aws/kit/x', 'other/x', 'sdks/kit/lib.a'].map((f) => rules.reads(join(home, f)))).toEqual([false, false, false, true]);
    expect(refusedFolders(wrong, home)).toEqual(said);
  });

  it('are told to the worker by name where refused, and no longer once the setting is right', async () => {
    const home = await homeWith(), repo = await tempRepo();
    const rules = async (branch: string): Promise<string> => {
      const w = await createWorktree(repo, branch, NO_RULES, { detach: true });
      if (!w.ok) throw w.error;
      return readFileSync(join(w.value.path, 'AGENTS.md'), 'utf8');
    };
    symlinkSync(join(home, '.aws'), join(home, 'linked'));
    nameFolders(['~/.aws', '~/linked', '~/sdks'], home);
    const told = await rules('feat/refused'), CLOSED = 'it stays closed to workers and the chat’s commands: it is, holds or lies in';
    // By the name written alone: where the link leads is not said to a model.
    expect([`- workerReads names ~/.aws — ${CLOSED}`, `- workerReads names ~/linked — ${CLOSED}`, join(home, '.aws'), '~/sdks'].map((part) => told.includes(part))).toEqual([true, true, false, false]);
    nameFolders(['~/sdks'], home);
    expect(await rules('feat/right')).not.toContain('workerReads');
  });

  it.each(WHOSE)('open nothing elsewhere to %s where one is replaced by a link afterwards', async (_whose, own) => {
    for (const [to, file] of [['.aws', 'credentials'], ['other', 'x']] as const) {
      const home = await homeWith();
      nameFolders(['~/sdks'], home);
      rmSync(join(home, 'sdks'), { recursive: true });
      symlinkSync(join(home, to), join(home, 'sdks'));
      const s = built(plainSpec(home, own));
      expect([jailRules(s).reads(join(home, to, file)), jailRules(s).reads(join(home, 'sdks', file))], to).toEqual([false, false]);
      for (const bind of ['--ro-bind', '--ro-bind-try']) expect(bwrapArgs({ ...s, backend: 'bwrap' }).join(' '), to).not.toContain(`${bind} ${join(home, 'sdks')} `);
    }
  });

  it('are your own settings’ to name, never a repository’s', async () => {
    const home = await homeWith(), repo = join(home, 'wt');
    mkdirSync(repo);
    writeFileSync(join(repo, '.briefy.json'), JSON.stringify({ workerReads: ['~/other'] }));
    const file = join(home, 'config.json');
    expect((await readConfig(file)).workerReads).toEqual(DEFAULT_CONFIG.workerReads);
    writeFileSync(file, JSON.stringify({ workerReads: ['~/sdks'] }));
    nameFolders((await readConfig(file)).workerReads, home);
    for (const [whose, own] of WHOSE) expect(['sdks/kit/lib.a', 'other/x'].map((f) => jailRules(built(plainSpec(home, { worktree: repo, ...own }))).reads(join(home, f))), whose).toEqual([true, false]);
  });

  it('open where a link leads, and say so, but never a secret place', async () => {
    const home = await homeWith();
    symlinkSync(join(home, 'other'), join(home, 'sdks', 'linked'));
    symlinkSync(join(home, '.aws'), join(home, 'sdks', 'cloud'));
    const said = nameFolders(['~/sdks/linked', '~/sdks/kit', '~/sdks/cloud'], home);
    expect(said).toEqual([expect.stringMatching(/^~\/sdks\/cloud — it stays closed/u), `~/sdks/linked — a link leads it to ${join(home, 'other')}, and that folder opens`]);
    expect(built(plainSpec(home, { chat: true })).named).toEqual([join(home, 'other'), join(home, 'sdks/kit')]);
  });

  onHost.each(WHOSE)('open to %s around an app’s sign-ins, which stay closed in them', async (_whose, own) => {
    const home = await homeWith(mkdtempSync(join(dirname(tmpdir()), 'named-'))), data = '~/Library/Application Support', at = (file: string): string => join(home, 'Library/Application Support', file);
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); });
    const open = ['Google/x', 'Firefox/x', 'kit/x'].map(at), closed = ['Google/Chrome/Default/Cookies', 'Firefox/Profiles/a/logins.json', 'Bitwarden/data.json', 'kilo-uts/production.cred'].map(at);
    [...open, ...closed].forEach(put);
    const wrong = [`${data}/Google/Chrome`, `${data}/Firefox/Profiles/a`];
    expect(nameFolders([...wrong, data], home).map((line) => line.split(' — ')[0])).toEqual(wrong);
    const worktree = await tempDir(), jail = jailFor(plainSpec(home, { backend: hostBackend(), worktree, ...own })), run = shellIn(jail, { cwd: worktree, home });
    for (const [files, reads] of [[open, true], [closed, false]] as const) {
      for (const file of files) expect([jail.rules.reads(file), run(`cat '${file}'`).stdout === 'x'], file).toEqual([reads, reads]);
    }
  });

  it('follow your setting as it changes, with no restart, and each change is said once', async () => {
    const home = await homeWith(), said: string[] = [], stop = config.onConfigNote((line) => { said.push(line.split(' — ')[0] ?? ''); });
    const saved = vi.spyOn(config, 'heldConfig');
    try {
      for (const [list, opened] of [[['~/sdks', '~/.aws'], ['sdks']], [['~/sdks', '~/.aws'], ['sdks']], [['~/other'], ['other']], [[], []]] as const) {
        saved.mockResolvedValue({ ...DEFAULT_CONFIG, workerReads: [...list] });
        await seeNamed(home);
        expect(namedFolders()).toEqual(opened.map((dir) => join(home, dir)));
      }
      expect(said).toEqual(['~/.aws']);
    } finally { saved.mockRestore(); stop(); }
  });

  // A folder opens whole: what a tool reads there is not Briefy's to guess from a file's name.
  it.each(WHOSE)('open to %s with every file in them, whatever its name', async (_whose, own) => {
    const home = await homeWith(), key = put(join(home, 'sdks/kit/id_rsa'));
    nameFolders(['~/sdks'], home);
    expect(jailRules(built(plainSpec(home, own))).reads(key)).toBe(true);
  });

  it('close nothing shared without them: the program a chat’s own CLI runs, in a folder beside one or around it', async () => {
    const home = await homeWith(), program = join(home, 'sdks', 'codex');
    put(join(program, 'bin', 'codex'));
    put(join(program, 'data', 'x'));
    for (const list of [[], ['~/sdks/kit'], ['~/sdks/codex/data']]) {
      nameFolders(list, home);
      const s = built(plainSpec(home, { chat: true, shared: [program] }));
      expect(jailRules(s).reads(join(program, 'bin', 'codex')), String(list)).toBe(true);
      expect(bwrapArgs({ ...s, backend: 'bwrap' }).join(' '), String(list)).toContain(`--ro-bind ${program} ${program}`);
    }
  });

  onHost('leave a chat’s project written and what lies beside it read, where one holds the project or lies in it', async () => {
    const home = await homeWith(mkdtempSync(join(dirname(tmpdir()), 'named-'))), project = join(home, 'sdks', 'app');
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); });
    put(join(project, 'kit', 'x'));
    nameFolders(['~/sdks', '~/sdks/app/kit'], home);
    const run = shellIn(jailFor(plainSpec(home, { backend: hostBackend(), worktree: project, chat: true })), { cwd: project, home });
    for (const line of ['echo y > made', 'echo y > kit/x', `cat '${join(home, 'sdks/kit/lib.a')}'`]) { const did = run(line); expect(did.status, `${line}: ${did.stderr}`).toBe(0); }
    expect(run(`echo y > '${join(home, 'sdks/kit/lib.a')}'`).status).not.toBe(0);
    // The chat's look at the same project writes nothing.
    const look = shellIn(jailFor(plainSpec(home, { backend: hostBackend(), worktree: project, chat: true, readOnly: { root: project, writable: [] } })), { cwd: project, home });
    expect([look(`cat '${join(home, 'sdks/kit/lib.a')}'`).status === 0, look('echo y > kit/x').status === 0]).toEqual([true, false]);
  });

  onHost.each(WHOSE)('are read and not written inside the jail of %s', async (_whose, own) => {
    const home = await homeWith(mkdtempSync(join(dirname(tmpdir()), 'named-'))), worktree = await tempDir();
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); });
    nameFolders(['~/sdks'], home);
    const run = shellIn(jailFor(plainSpec(home, { backend: hostBackend(), worktree, ...own })), { cwd: worktree, home });
    const read = run(`cat '${join(home, 'sdks/kit/lib.a')}'`);
    expect(read.stdout, read.stderr).toBe('x');
    for (const line of [`echo y > '${join(home, 'sdks/kit/lib.a')}'`, `cat '${join(home, 'other/x')}'`, `ls '${home}'`]) expect(run(line).status, line).not.toBe(0);
  });
});
