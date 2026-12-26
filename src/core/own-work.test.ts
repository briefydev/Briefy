// The switch for the user's own work: what each value and none set mean, what an answer says, and what keeps it.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { ensureRepoId } from '../workers/worktree.js';
import { join } from 'node:path';
import { holdPreferred, keepSetting, onConfigNote, readConfig } from './config.js';
import { carryOwnWork, carrySandbox, holdNoOpen, leaveOwnWork, notCovered, ownWorkAsked, ownWorkSaid, sayOwnWorkOnce, setOwnWork } from './own-work.js';
import { err, ok } from './result.js';
import { holdSettings, ownWorkHeld, ownWorkOpens, settingIn, type Settings } from './setting.js';

const REPO = '/work/app', OTHER = '/work/site';
afterEach(() => { holdSettings({}); });
const file = async (): Promise<string> => join(await tempDir(), 'config.json');
/** `prefer` in the file as well as held: a save holds none that takes the sandbox off which the file does not have. */
const inFile = async (prefer: Settings): Promise<string> => {
  const path = await file();
  await writeFile(path, JSON.stringify({ prefer }));
  holdPreferred(await readConfig(path), path);
  return path;
};
/** A path no file can be written at: a folder stands there. */
const unwritable = async (): Promise<string> => { const path = await file(); await mkdir(path); return path; };

describe('where the user’s own work runs', () => {
  it('is as the user where none is set, as where no sandbox is, and in it only where that is set', () => {
    expect(ownWorkOpens(REPO)).toBe(true);
    holdSettings({ '': { ownWork: 'open' } });
    expect(ownWorkOpens(REPO)).toBe(true);
    holdSettings({ '': { ownWork: 'sandbox' } });
    expect(ownWorkOpens(REPO)).toBe(false);
  });

  it('is a project’s own where it keeps one, whatever every project’s is', () => {
    holdSettings({ '': { ownWork: 'open' }, [REPO]: { ownWork: 'sandbox' } });
    expect([ownWorkOpens(REPO), ownWorkOpens(OTHER)]).toEqual([false, true]);
  });

  it('is said in a sentence that names the line which changes it, and what it does not cover', () => {
    expect(ownWorkSaid(null)).toContain('run as you, with no sandbox, where the agent can · keep it in the sandbox: /settings own-work sandbox');
    expect(ownWorkSaid({ value: 'sandbox', here: false })).toBe(`your chat lines, tasks and tabs run in the sandbox, for every project · back to the default: /settings own-work default · ${notCovered()}`);
    expect(ownWorkSaid({ value: 'open', here: true })).toContain('for this project · as every project is: /settings own-work default here');
    // A word a newer daemon sent is read, and said as it came.
    expect(ownWorkSaid(ownWorkHeld.parse({ value: 'later', here: false }))).toContain('your chat lines, tasks and tabs are set to later, which this Briefy does not know, for every project');
    expect(notCovered()).toMatch(/not covered: the commands of a chat on the installed Codex CLI, Cursor or Copilot, and ! lines, which run as you$/u);
    expect(ownWorkSaid({ value: 'sandbox', here: false }, 'Cursor')).toMatch(/this chat runs its commands as you in Cursor; the switch does not change that$/u);
  });
});

describe('the words after /settings own-work', () => {
  it('are a value, with here for this project, and nothing else', () => {
    expect(ownWorkAsked([])).toEqual(ok(null));
    expect(ownWorkAsked(['sandbox'])).toEqual(ok({ own: 'sandbox', here: false }));
    expect(ownWorkAsked(['no-sandbox', 'here'])).toEqual(ok({ own: 'open', here: true }));
    expect(ownWorkAsked(['default'])).toEqual(ok({ own: null, here: false }));
    for (const words of [['open'], ['off'], ['sandbox', 'there'], ['sandbox', 'here', 'now']]) expect(ownWorkAsked(words).ok, words.join(' ')).toBe(false);
  });
});

describe('setting it', () => {
  it('keeps it in the file, and names the projects that keep their own', async () => {
    const path = await file();
    expect(await setOwnWork({ repo: REPO }, { own: 'open', here: true }, path)).toMatchObject({ ok: true });
    const said = await setOwnWork({ repo: OTHER }, { own: 'sandbox', here: false }, path);
    expect(said.ok && said.value).toContain(`every project but those that keep their own setting: ${REPO} (no sandbox)`);
    expect((await readConfig(path)).prefer).toEqual({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: 'open' } });
    expect([ownWorkOpens(REPO), ownWorkOpens(OTHER)]).toEqual([true, false]);
  });

  it('moves what runs once it is the sandbox, and nothing where it is not', async () => {
    const path = await file(), moved: boolean[] = [], moves = (): void => { moved.push(ownWorkOpens(REPO)); };
    await setOwnWork({ repo: REPO, moves }, { own: 'open', here: false }, path);
    expect(moved).toEqual([]);
    await setOwnWork({ repo: REPO, moves }, { own: 'sandbox', here: false }, path);
    expect(moved).toEqual([false]);
  });

  it('moves what runs where a project goes back to the sandbox every project is set to', async () => {
    const path = await inFile({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: 'open' } }), moved: boolean[] = [];
    expect(await setOwnWork({ repo: REPO, moves: () => { moved.push(ownWorkOpens(REPO)); } }, { own: null, here: true }, path)).toMatchObject({ ok: true });
    expect(moved).toEqual([false]);
  });

  it('moves what runs in the other projects where every project is set to the sandbox from one that keeps its own', async () => {
    const path = await inFile({ [REPO]: { ownWork: 'open' } }), moved: boolean[] = [];
    expect(await setOwnWork({ repo: REPO, moves: () => { moved.push(ownWorkOpens(OTHER)); } }, { own: 'sandbox', here: false }, path)).toMatchObject({ ok: true });
    expect([moved, ownWorkOpens(REPO)]).toEqual([[false], true]);
  });

  it('holds the sandbox where it cannot be saved, says so, and does not hold no sandbox there', async () => {
    const path = await unwritable();
    const kept = await setOwnWork({ repo: REPO }, { own: 'sandbox', here: false }, path);
    expect(kept.ok ? '' : kept.error).toContain('it applies all the same, until Briefy restarts');
    expect(await setOwnWork({ repo: REPO }, { own: 'open', here: false }, path)).toMatchObject({ ok: false });
    expect(ownWorkOpens(REPO)).toBe(false);
  });

  it('is cleared by default, for a project or for every one, and says what holds then', async () => {
    const path = await inFile({ '': { ownWork: 'open' }, [REPO]: { ownWork: 'sandbox' } }), moved: boolean[] = [], o = { repo: REPO, moves: (): void => { moved.push(ownWorkOpens(REPO)); } };
    const here = await setOwnWork(o, { own: null, here: true }, path);
    expect(here.ok && here.value).toContain('this project keeps no setting of its own now, and follows every project: no sandbox');
    // It took the sandbox off, so nothing that runs is moved.
    expect([settingIn('ownWork', REPO), moved]).toEqual([{ value: 'open', here: false }, []]);
    expect(await setOwnWork(o, { own: null, here: false }, path)).toMatchObject({ ok: true });
    expect([settingIn('ownWork', REPO), moved, (await readConfig(path)).prefer]).toEqual([null, [], {}]);
  });

  it('is not cleared where that takes the sandbox off and cannot be saved', async () => {
    const path = await unwritable();
    holdSettings({ '': { ownWork: 'open' }, [REPO]: { ownWork: 'sandbox' } });
    const kept = await setOwnWork({ repo: REPO }, { own: null, here: true }, path);
    expect([kept.ok ? '' : kept.error.includes('until Briefy restarts'), ownWorkOpens(REPO)]).toEqual([false, false]);
  });

  it.each([['', false], [REPO, true]])('is not taken back to the default where that cannot be saved: %j', async (scope, here) => {
    const path = await unwritable();
    holdSettings({ [scope]: { ownWork: 'sandbox' } });
    expect([(await setOwnWork({ repo: REPO }, { own: null, here }, path)).ok, ownWorkOpens(REPO)]).toEqual([false, false]);
  });

  it('holds the sandbox that could not be saved through another setting’s save', async () => {
    const path = await unwritable(), elsewhere = await file();
    await setOwnWork({ repo: REPO }, { own: 'open', here: false }, elsewhere);
    expect(await setOwnWork({ repo: REPO }, { own: 'sandbox', here: false }, path)).toMatchObject({ ok: false });
    expect(await keepSetting('', { workers: 3 }, elsewhere)).toMatchObject({ ok: true });
    expect([ownWorkOpens(REPO), settingIn('workers', '')?.value]).toEqual([false, 3]);
  });

  it('holds with a save what another setting was changed to in the file, and no looser one of its own', async () => {
    const path = await file(), written = (prefer: Settings): Promise<void> => writeFile(path, JSON.stringify({ prefer }));
    await keepSetting('', { workers: 2 }, path);
    await written({ '': { workers: 5, ownWork: 'open' }, [REPO]: { ownWork: 'sandbox' } });
    expect(await keepSetting('', { goalUsd: 4 }, path)).toMatchObject({ ok: true });
    expect([settingIn('workers', '')?.value, settingIn('goalUsd', '')?.value, settingIn('ownWork', ''), settingIn('ownWork', REPO)?.value]).toEqual([5, 4, null, 'sandbox']);
  });

  it('holds no lack of a sandbox again with a save, of a project whose folder could not be read', async () => {
    const path = await file();
    await setOwnWork({ repo: REPO }, { own: 'open', here: true }, path);
    holdNoOpen(REPO);
    expect(await keepSetting('', { workers: 3 }, path)).toMatchObject({ ok: true });
    expect([settingIn('ownWork', REPO), (await readConfig(path)).prefer[REPO]]).toEqual([null, { ownWork: 'open' }]);
  });

  it('holds the newer of two set at once, whichever is saved last', async () => {
    const path = await file(), during: boolean[] = [];
    holdSettings({ '': { ownWork: 'sandbox' } });
    const off = setOwnWork({ repo: REPO }, { own: 'open', here: false }, path).then((said) => { during.push(ownWorkOpens(REPO)); return said; });
    const on = setOwnWork({ repo: REPO }, { own: 'sandbox', here: false }, path);
    expect([await off, (await on).ok, during, ownWorkOpens(REPO)]).toEqual([err(expect.stringContaining('this one is in the file, and applies when Briefy next starts unless the later one is saved too')), true, [false], false]);
    expect((await readConfig(path)).prefer).toEqual({ '': { ownWork: 'sandbox' } });
  });

  it('says that no sandbox does not outlast the next open of a project Briefy has no mark in, and nothing where it has one', async () => {
    const path = await file(), marked = await tempRepo(), answer = async (repo: string, own: 'open' | 'sandbox'): Promise<string> => { const said = await setOwnWork({ repo }, { own, here: true }, path); return said.ok ? said.value : said.error; };
    expect(await answer(marked, 'open')).toContain('lasts only until the folder is next opened');
    expect(await answer(marked, 'sandbox')).not.toContain('lasts only');
    expect(await ensureRepoId(marked)).toMatchObject({ ok: true });
    expect(await answer(marked, 'open')).not.toContain('lasts only');
  });

  it('says so too where the file could not be written as the project was opened, until an open where it can', async () => {
    const path = await file(), repo = await tempRepo(), answer = async (): Promise<string> => { const said = await setOwnWork({ repo }, { own: 'open', here: true }, path); return said.ok ? said.value : said.error; };
    expect(await ensureRepoId(repo)).toMatchObject({ ok: true });
    expect(await leaveOwnWork(repo, await unwritable())).toBe(false);
    expect(await answer()).toContain('so this lasts only until the folder is next opened');
    expect(await leaveOwnWork(repo, path)).toBe(true);
    expect(await answer()).not.toContain('lasts only');
  });

  it('keeps none for a folder that is no project', async () => {
    expect(await setOwnWork({ repo: '' }, { own: 'open', here: true }, await file())).toEqual(err('this folder is not a project yet, so it keeps no setting of its own: leave out `here` to set it for every project'));
  });
});

describe('a project’s own setting', () => {
  it('goes with it to another path, never over a sandbox kept there', async () => {
    const path = await file();
    holdSettings({ [REPO]: { ownWork: 'open' } });
    await carryOwnWork(REPO, OTHER, path);
    expect([settingIn('ownWork', OTHER), (await readConfig(path)).prefer]).toEqual([{ value: 'open', here: true }, { [OTHER]: { ownWork: 'open' } }]);
    for (const [from, to] of [['open', 'sandbox'], ['sandbox', 'open']] as const) {
      holdSettings({ [REPO]: { ownWork: from }, [OTHER]: { ownWork: to } });
      await carryOwnWork(REPO, OTHER, path);
      expect(ownWorkOpens(OTHER), from).toBe(false);
    }
  });

  it('goes to a project made for a line where it is the sandbox, and never where it takes it off', async () => {
    for (const [ownWork, carried] of [['open', null], ['sandbox', { value: 'sandbox', here: true }]] as const) {
      holdSettings({ [REPO]: { ownWork } });
      await carrySandbox(REPO, OTHER, await file());
      expect(settingIn('ownWork', OTHER), ownWork).toEqual(carried);
    }
  });

  it('is held at its new path, and the log says so, where the file does not take it', async () => {
    const logged = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => { logged.mockRestore(); });
    holdSettings({ [REPO]: { ownWork: 'sandbox' } });
    await carrySandbox(REPO, OTHER, await unwritable());
    expect(settingIn('ownWork', OTHER)).toEqual({ value: 'sandbox', here: true });
    expect(logged.mock.calls.map(([line]) => String(line)).join('')).toContain(`${OTHER}: its setting for the user's own work, taken along from another path, holds only until Briefy restarts`);
  });

  it('is not held to take the sandbox off where whose folder it is could not be read, and stays in the file', () => {
    holdSettings({ [REPO]: { ownWork: 'open' }, [OTHER]: { ownWork: 'sandbox' } });
    for (const repo of [REPO, OTHER]) holdNoOpen(repo);
    expect([settingIn('ownWork', REPO), ownWorkOpens(OTHER)]).toEqual([null, false]);
  });

  it('is dropped with a project that left its path where it takes the sandbox off, and stays where it is the sandbox', async () => {
    const path = await file();
    holdSettings({ [REPO]: { ownWork: 'open' }, [OTHER]: { ownWork: 'sandbox' } });
    for (const repo of [REPO, OTHER]) await leaveOwnWork(repo, path);
    expect([settingIn('ownWork', REPO), settingIn('ownWork', OTHER)]).toEqual([null, { value: 'sandbox', here: true }]);
  });

  it('is dropped from the file by what the file says, where another value or none is held', async () => {
    const path = await file();
    for (const held of [{}, { [REPO]: { ownWork: 'sandbox' } }] as const) {
      await writeFile(path, JSON.stringify({ prefer: { [REPO]: { ownWork: 'open' }, [OTHER]: { ownWork: 'sandbox' } } }));
      holdSettings(held);
      for (const repo of [REPO, OTHER]) await leaveOwnWork(repo, path);
      expect([(await readConfig(path)).prefer, settingIn('ownWork', REPO)?.value]).toEqual([{ [OTHER]: { ownWork: 'sandbox' } }, held[REPO]?.ownWork]);
    }
  });
});

describe('a settings file that cannot be read', () => {
  it('is the sandbox, said once, where it exists; a missing one sets nothing', async () => {
    const path = await file(), said: string[] = [], stop = onConfigNote((line) => said.push(line));
    const held = async (): Promise<boolean> => { holdPreferred(await readConfig(path), path); return ownWorkOpens(REPO); };
    expect([await held(), said]).toEqual([true, []]);
    for (const text of ['not json', '[1]', JSON.stringify({ marks: 'symbols', prefer: { '': { ownWork: 'sandbx' } } })]) {
      await writeFile(path, text);
      expect(await held(), text).toBe(false);
    }
    stop();
    expect(said).toEqual([`${path} could not be read for how your own work runs, so it runs in the sandbox · /settings own-work`]);
  });

  it('is the sandbox in the new file written in its place', async () => {
    const path = await file();
    await writeFile(path, 'not json');
    expect(await setOwnWork({ repo: REPO }, { own: 'open', here: true }, path)).toMatchObject({ ok: true });
    expect((await readConfig(path)).prefer).toEqual({ '': { ownWork: 'sandbox' }, [REPO]: { ownWork: 'open' } });
  });
});

describe('what the first start says', () => {
  it('is what runs as the user and the line that turns it off, once per home', async () => {
    const home = await tempDir();
    // Told of the chat's lines alone, by an earlier version.
    await writeFile(join(home, 'own-work-told'), '');
    expect(await sayOwnWorkOnce({ home })).toMatch(/^Your own work at this machine now runs as you.*no sandbox.*run without asking\. A mistake can then change or delete any file you can; in a project you do not trust, use \/mode manual or the sandbox\. \/mode manual.*makes them ask there.*filed before this start stays where it was.*\/settings own-work sandbox · not covered: the commands of a chat on the installed Codex CLI.*run as you\.$/u);
    expect(await sayOwnWorkOnce({ home })).toBeNull();
  });

  it('is nothing where the user set the sandbox already', async () => {
    holdSettings({ '': { ownWork: 'sandbox' } });
    expect(await sayOwnWorkOnce({ home: await tempDir() })).toBeNull();
  });
});
