// The operating system's own folder picker (§C11). Adding a repo is the one thing Briefy asks for that the
// machine already has a good answer to: every desktop ships a folder chooser that can browse anywhere, remembers
// where you were last, and — the reason the brief names it — lets you **make a new folder** inside the dialog.
// A list drawn in a terminal can do none of those without becoming a file manager.
//
// Three rules the brief sets, and they are the whole design:
//  · it is **modal**: while it is out the cockpit waits under it, says so, and takes no key but Esc, which takes
//    the picker down (`add-repo.ts`, `loop.ts`) — the way a window waits under its own sheet.
//  · **cancel is silent.** Nothing is said, nothing is added; you changed your mind and that is not news.
//  · the in-TUI browser is the *fallback*, for a machine with no picker binary at all or `--tui` on the command
//    line — never the default, because the default should be the thing the developer already knows how to use.
//
// Everything the platforms differ in is one table. The spawn and the binary lookup are injected, so each branch
// is tested with the command mocked rather than by owning a Linux desktop.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { MAC_PICKER } from './picker-mac.js';

/** What the picker came back with. `unavailable` is not a failure: it is the machine saying it has no dialog,
 *  and the caller opens the in-TUI browser instead. */
export type Picked = { readonly kind: 'chosen'; readonly path: string } | { readonly kind: 'cancelled' } | { readonly kind: 'unavailable' };

/** One candidate: the binary to look for, and the arguments that make it ask for a directory. */
type Dialog = { readonly file: string; readonly args: readonly string[] };

export const PROMPT = 'Add a repo to Briefy';

/** The PowerShell one-liner: `FolderBrowserDialog` with the new-folder button on, which is what §C11 asks for on
 *  every platform. Its owner is a form that is never shown but is `TopMost`, so the dialog opens over the
 *  terminal and stays over it — the documented way, as the dialog has no top-most switch of its own. It prints
 *  the chosen path and nothing at all when the dialog is cancelled. */
const WINDOWS_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms;',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
  '$d.ShowNewFolderButton = $true;',
  `$d.Description = "${PROMPT}";`,
  'if ($d.ShowDialog((New-Object System.Windows.Forms.Form -Property @{ TopMost = $true })) -eq "OK") { Write-Output $d.SelectedPath }',
].join(' ');

/** The X window of the terminal Briefy runs in, where the terminal says (`WINDOWID`: xterm, kitty, alacritty,
 *  konsole, wezterm…): a Linux dialog is made that window's child, so it opens over it and cannot fall behind
 *  it. Anything that is not a window number is no window. */
const terminalWindow = (env: NodeJS.ProcessEnv): string | null => (/^\d+$/u.test(env['WINDOWID'] ?? '') ? (env['WINDOWID'] ?? null) : null);

/** Every dialog stays in front of the terminal it was opened from (owner, 2026-09-24: "make sure its same for
 *  any os"): macOS by its own panel (`picker-mac.ts`), Windows by a top-most owner, zenity and kdialog as the
 *  terminal's child where it names its window (zenity 4 ignores `--attach` with a warning, and `--modal` still
 *  holds), yad — which takes no parent — on top.
 *
 *  kdialog wants a directory to open in and answers nothing without one, so `$HOME` is passed as the start —
 *  the same place the other two open in by default. */
const dialogsFor = (platform: string, o: { readonly home: string; readonly env: NodeJS.ProcessEnv }): readonly Dialog[] => {
  if (platform === 'darwin') return [{ file: 'osascript', args: ['-l', 'JavaScript', '-e', MAC_PICKER, PROMPT, o.env['__CFBundleIdentifier'] ?? ''] }];
  if (platform === 'win32') return [{ file: 'powershell', args: ['-NoProfile', '-Command', WINDOWS_SCRIPT]  }];
  const win = terminalWindow(o.env);
  return [
    { file: 'zenity', args: ['--file-selection', '--directory', `--title=${PROMPT}`, '--modal', ...(win === null ? [] : [`--attach=${win}`])] },
    { file: 'kdialog', args: [...(win === null ? [] : ['--attach', win]), '--getexistingdirectory', o.home] },
    { file: 'yad', args: ['--file', '--directory', `--title=${PROMPT}`, '--on-top'] },
  ];
};

/** Where a binary is on the PATH: the first entry that holds it, the one a shell would run — null where none does.
 *  `which` is not spawned for this: one `existsSync` per PATH entry is cheaper than a process, and it answers the
 *  same question. Detection asks where as well as whether (row 41): `/usr/bin/python3` may be a stub that is no
 *  python at all (`harness/runnable.ts`).
 *
 *  The extensions matter on Windows and nowhere else: the binary there is `powershell.exe`, so looking only for
 *  the bare name would have made the Windows branch answer `unavailable` on every real Windows machine — a claim
 *  the code could not keep (R20 review). `PATHEXT` is the list the shell itself uses. */
export const whereOn = (file: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): string | null => {
  const suffixes = ['', ...(env['PATHEXT'] ?? '').split(';').filter((ext) => ext !== '')];
  return (env['PATH'] ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '')
    .flatMap((dir) => suffixes.map((ext) => join(dir, `${file}${ext}`)))
    .find((path) => exists(path)) ?? null;
};

/** Whether a binary is on the PATH at all. */
export const onPath = (file: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): boolean => whereOn(file, env, exists) !== null;

/** Running one dialog: its exit code and what it printed. A picker that is cancelled exits non-zero on every
 *  platform but Windows, which simply prints nothing — so both are read as a cancel. So is one taken down by
 *  `signal`: the child is killed and its dialog goes with it. */
export type RunDialog = (d: Dialog, signal?: AbortSignal) => Promise<{ readonly ok: boolean; readonly out: string }>;

const spawned: RunDialog = (d, signal) =>
  new Promise((resolve) => {
    execFile(d.file, [...d.args], signal === undefined ? {} : { signal }, (error, stdout) => {
      resolve({ ok: error === null, out: stdout });
    });
  });

export type PickerDeps = {
  readonly platform: string;
  readonly env: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly exists?: (p: string) => boolean;
  readonly run?: RunDialog;
  /** Takes the dialog down (Esc in the cockpit): the answer is a cancel. */
  readonly signal?: AbortSignal;
};

/** The machine's own folder picker, or `unavailable` when it has none. */
export const pickFolder = async (deps: PickerDeps): Promise<Picked> => {
  const home = deps.home ?? homedir();
  const exists = deps.exists ?? existsSync;
  const run = deps.run ?? spawned;
  const dialog = dialogsFor(deps.platform, { home, env: deps.env }).find((d) => onPath(d.file, deps.env, exists));
  if (dialog === undefined) return { kind: 'unavailable' };
  const answer = await run(dialog, deps.signal);
  const path = answer.out.trim();
  return answer.ok && path !== '' ? { kind: 'chosen', path } : { kind: 'cancelled' };
};

/** `--tui` on the command line, or `BRIEFY_TUI_PICKER=1` in the environment: the in-TUI browser, on a machine
 *  that has a dialog and an owner who would rather not leave the terminal. The environment is the same switch
 *  said another way, and it is what lets a gate drive ` new` and `+` without a real dialog opening in front of
 *  whoever is running the suite. */
export const wantsTui = (argv: readonly string[], env: NodeJS.ProcessEnv = {}): boolean => argv.includes('--tui') || env['BRIEFY_TUI_PICKER'] === '1';
