// §C11: the operating system's own folder picker, one branch per platform, with the dialog mocked. What is
// asserted is the thing that actually differs between machines — which binary is asked for and with what — plus
// the two answers every one of them can give: a path, and a cancel.
import { describe, expect, it } from 'vitest';
import { onPath, pickFolder, PROMPT, wantsTui, type RunDialog } from './picker.js';
import { MAC_PICKER } from './picker-mac.js';

const PATH_ENV: NodeJS.ProcessEnv = { PATH: '/usr/bin:/usr/local/bin' };
/** Every candidate binary is on this machine, so the *first* one for each platform is the one that runs. */
const anywhere = (): boolean => true;
/** Nothing is installed: the machine has no folder dialog at all. */
const nowhere = (): boolean => false;

const chosen = (path: string): RunDialog => () => Promise.resolve({ ok: true, out: `${path}\n` });
const cancelled: RunDialog = () => Promise.resolve({ ok: false, out: '' });

/** What was asked for, so the arguments can be read back. */
const recorded = (): { readonly run: RunDialog; readonly seen: { current: { file: string; args: readonly string[] } | null } } => {
  const seen: { current: { file: string; args: readonly string[] } | null } = { current: null };
  return { seen, run: (d) => { seen.current = { file: d.file, args: d.args }; return Promise.resolve({ ok: true, out: '/work/p-map' }); } };
};

describe('the folder picker', () => {
  it('macOS runs its own folder panel, with the brief’s prompt and the terminal it belongs to', async () => {
    const { run, seen } = recorded();
    const picked = await pickFolder({ platform: 'darwin', env: { ...PATH_ENV, __CFBundleIdentifier: 'com.mitchellh.ghostty' }, exists: anywhere, run });
    expect(seen.current?.file).toBe('osascript');
    expect(seen.current?.args).toEqual(['-l', 'JavaScript', '-e', MAC_PICKER, PROMPT, 'com.mitchellh.ghostty']);
    expect(MAC_PICKER).toContain('NSOpenPanel');
    expect(MAC_PICKER).toContain('canCreateDirectories = true');
    expect(picked).toEqual({ kind: 'chosen', path: '/work/p-map' });
  });

  it('a terminal macOS does not name gives the panel no terminal to stay in front of', async () => {
    const { run, seen } = recorded();
    await pickFolder({ platform: 'darwin', env: PATH_ENV, exists: anywhere, run });
    expect(seen.current?.args.at(-1)).toBe('');
  });

  it('a picker taken down by its signal is a cancel, and the signal reaches the spawn', async () => {
    const taken = new AbortController();
    const seen: { signal: AbortSignal | undefined } = { signal: undefined };
    const run: RunDialog = (_d, signal) => {
      seen.signal = signal;
      return new Promise((resolve) => { signal?.addEventListener('abort', () => { resolve({ ok: false, out: '' }); }); });
    };
    const picked = pickFolder({ platform: 'darwin', env: PATH_ENV, exists: anywhere, run, signal: taken.signal });
    taken.abort();
    expect(await picked).toEqual({ kind: 'cancelled' });
    expect(seen.signal).toBe(taken.signal);
  });

  it('Linux prefers zenity, and falls to kdialog and yad as each is missing', async () => {
    const only = (name: string) => (p: string): boolean => p.endsWith(`/${name}`);
    const asked = async (name: string): Promise<string> => {
      const { run, seen } = recorded();
      await pickFolder({ platform: 'linux', env: PATH_ENV, exists: only(name), run, home: '/home/dev' });
      return seen.current?.file ?? '';
    };
    expect(await asked('zenity')).toBe('zenity');
    expect(await asked('kdialog')).toBe('kdialog');
    expect(await asked('yad')).toBe('yad');
  });

  it('kdialog is given a folder to open in, because it answers nothing without one', async () => {
    const { run, seen } = recorded();
    await pickFolder({ platform: 'linux', env: PATH_ENV, exists: (p) => p.endsWith('/kdialog'), run, home: '/home/dev' });
    expect(seen.current?.args).toEqual(['--getexistingdirectory', '/home/dev']);
  });

  it('Windows opens the folder dialog with its new-folder button on', async () => {
    const { run, seen } = recorded();
    await pickFolder({ platform: 'win32', env: PATH_ENV, exists: anywhere, run });
    expect(seen.current?.file).toBe('powershell');
    const script = seen.current?.args.join(' ') ?? '';
    expect(script).toContain('FolderBrowserDialog');
    expect(script).toContain('ShowNewFolderButton = $true');
    expect(script).toContain(PROMPT);
    // Owned by a top-most form, so it opens over the terminal and stays there.
    expect(script).toContain('ShowDialog((New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }))');
  });

  it('a Linux dialog is the terminal’s child where the terminal names its window, and on top where it cannot be', async () => {
    const argsOf = async (name: string, env: NodeJS.ProcessEnv): Promise<readonly string[]> => {
      const { run, seen } = recorded();
      await pickFolder({ platform: 'linux', env, exists: (p) => p.endsWith(`/${name}`), run, home: '/home/dev' });
      return seen.current?.args ?? [];
    };
    const named = { ...PATH_ENV, WINDOWID: '4194312' };
    expect(await argsOf('zenity', named)).toEqual(['--file-selection', '--directory', `--title=${PROMPT}`, '--modal', '--attach=4194312']);
    expect(await argsOf('kdialog', named)).toEqual(['--attach', '4194312', '--getexistingdirectory', '/home/dev']);
    expect(await argsOf('yad', named)).toContain('--on-top');
    // No window, or something that is not one: still modal, attached to nothing.
    expect(await argsOf('zenity', PATH_ENV)).toEqual(['--file-selection', '--directory', `--title=${PROMPT}`, '--modal']);
    expect(await argsOf('kdialog', { ...PATH_ENV, WINDOWID: '0x4 ; rm' })).toEqual(['--getexistingdirectory', '/home/dev']);
  });

  it('a cancel is a cancel, and so is a dialog that answers with nothing at all', async () => {
    expect(await pickFolder({ platform: 'darwin', env: PATH_ENV, exists: anywhere, run: cancelled })).toEqual({ kind: 'cancelled' });
    // Windows prints nothing rather than failing when the dialog is dismissed.
    expect(await pickFolder({ platform: 'win32', env: PATH_ENV, exists: anywhere, run: () => Promise.resolve({ ok: true, out: '\r\n' }) })).toEqual({ kind: 'cancelled' });
  });

  it('a machine with no picker binary says so, so the caller opens the browser instead', async () => {
    for (const platform of ['darwin', 'linux', 'win32']) {
      expect(await pickFolder({ platform, env: PATH_ENV, exists: nowhere, run: chosen('/x') })).toEqual({ kind: 'unavailable' });
    }
  });

  it('trims what the dialog printed: every one of them ends its answer with a newline', async () => {
    expect(await pickFolder({ platform: 'darwin', env: PATH_ENV, exists: anywhere, run: chosen('/work/p-map') })).toEqual({ kind: 'chosen', path: '/work/p-map' });
  });

  it('looks for a binary on the PATH rather than spawning `which` to ask', () => {
    expect(onPath('zenity', PATH_ENV, (p) => p === '/usr/local/bin/zenity')).toBe(true);
    expect(onPath('zenity', PATH_ENV, nowhere)).toBe(false);
    expect(onPath('zenity', {}, anywhere)).toBe(false);
  });

  it('finds a Windows binary by its extension, which is the only name it has there', () => {
    // `powershell.exe` is the file; looking for the bare name made the Windows branch answer `unavailable` on
    // every real Windows machine, and the mocked `exists` in the branch tests above could not see it.
    const windows: NodeJS.ProcessEnv = { PATH: 'C:\\Windows\\System32', PATHEXT: '.COM;.EXE;.BAT' };
    expect(onPath('powershell', windows, (p) => p.endsWith('powershell.EXE'))).toBe(true);
    expect(onPath('powershell', windows, (p) => p.endsWith('powershell'))).toBe(true);
    expect(onPath('powershell', windows, nowhere)).toBe(false);
  });

  it('`--tui` asks for the browser on a machine that has a dialog, and so does the environment', () => {
    expect(wantsTui(['briefy', '--tui'])).toBe(true);
    expect(wantsTui(['briefy'])).toBe(false);
    expect(wantsTui(['briefy'], { BRIEFY_TUI_PICKER: '1' })).toBe(true);
    expect(wantsTui(['briefy'], { BRIEFY_TUI_PICKER: '0' })).toBe(false);
  });
});
