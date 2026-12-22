// **A file or folder of this project, shown in the machine's file manager** (the owner, 2026-11-29: "one more example
// of briefy chat being dumb it couldnt open finder"). Asked to show a finished Reel, the chat ran `open -R` through its
// shell, read "exit 0" and wrote "Finder is open with the Reel selected". Nothing had opened. Every command of the
// chat's shell runs in a jail that reaches no app (`workers/jail.ts`: `(deny default)`, a short list of mach services)
// in its look, and there `open -R` ends 0 having shown nothing (measured with no model: 0.2 s,
// exit 0, no window). No tool of the chat's could show a file at all.
//
// So showing one is an act of the daemon's own, outside the jail, and a narrow one. The path must lie inside the
// project folder as it really is on disk (links followed), and only a plain folder is opened: anything else is
// *revealed*, `open -R`, never `open`, which runs a script or starts an app it is handed. A drive of a throwaway home shows nothing and says the path
// (`BRIEFY_OPEN_PAGES=never`, as `core/open-page.ts` reads it). The answer says what was done — the file manager was
// asked — never that a window is on screen: nothing here can see one.
import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { asLaunched } from '../workers/owner-mark.js';

/** **What an answer that asked the file manager adds**: that nothing here sees a window. Said where it is true, after the
 *  ask, so the chat that reads it says what was done; the act's description said it before any call, apart from it. */
export const SEEN = 'nothing here sees whether its window opened';

/** How long the system's opener may take to hand a path to the file manager. */
const SHOW_MS = 15_000;

type Run = (file: string, args: readonly string[]) => Promise<Result<null, string>>;
/** The machine a file is shown on: its platform, its environment, and how a program is run on it. */
export type Shown = { readonly platform: NodeJS.Platform; readonly env: NodeJS.ProcessEnv; readonly run: Run };

/** The opener run as a person would run it, never marked as the daemon's own child (`workers/owned.ts`): its first
 *  line of complaint where it fails. */
const ran: Run = (file, args) => new Promise((done) => {
  execFile(file, [...args], { timeout: SHOW_MS, env: asLaunched(process.env) }, (e, _out, complaint) => {
    done(e === null ? ok(null) : err(complaint.trim().split('\n')[0] ?? e.message));
  });
});

/** A path typed in quotes, as a shell line would hold one with spaces, is the path inside them. */
const unquoted = (asked: string): string => /^(["'])(.*)\1$/su.exec(asked)?.[2] ?? asked;

const within = (root: string, full: string): boolean => full === root || full.startsWith(`${root}${sep}`);

/** **A folder is opened, a file revealed** (the owner, 2026-11-30: "open the Exports folder" put Finder on the folder
 *  it lies in, with it selected). A plain folder is opened in Finder; a file, or a folder named as a bundle — an app,
 *  an installer, a script bundle, which `open` would start — is only revealed. */
const BUNDLE = /\.[a-z0-9]+$/iu;

/** What the file manager is called on this machine, and the program that shows `full` in it: on macOS a plain folder
 *  opened and anything else selected in its folder; elsewhere `folder`, the folder it is or is in, opened. Null where
 *  this machine has neither. */
const opener = (platform: NodeJS.Platform, full: string, folder: string): { readonly name: string; readonly file: string; readonly args: readonly string[] } | null => {
  if (platform === 'darwin') return { name: 'Finder', file: 'open', args: folder === full && !BUNDLE.test(full) ? [full] : ['-R', full] };
  if (platform === 'linux') return { name: 'your file manager', file: 'xdg-open', args: [folder] };
  return null;
};

/** Where `named` really is on disk, links followed — or why it is not shown: nothing there, or outside the project. */
const placed = async (cwd: string, named: string): Promise<Result<string, string>> => {
  const [root, full] = await Promise.all([tryCatch(() => realpath(cwd)), tryCatch(() => realpath(resolve(cwd, named)))]);
  if (!root.ok || !full.ok) return err(`nothing to show at ${named} in this folder`);
  return within(root.value, full.value) ? ok(full.value) : err(`cannot show ${named}: it is outside this project folder, and only what is inside it is shown`);
};

/** `/show [path]`: the file or folder at `asked` in the project at `cwd` — bare, the project folder itself — shown in
 *  the file manager, and what happened said in one line. */
export const showFile = async (cwd: string, asked: string, there: Shown = { platform: process.platform, env: process.env, run: ran }): Promise<string> => {
  const named = unquoted(asked.trim()) || '.';
  const full = await placed(cwd, named);
  if (!full.ok) return full.error;
  if (there.env['BRIEFY_OPEN_PAGES'] === 'never') return `not shown here: ${full.value}`;
  const info = await tryCatch(() => stat(full.value));
  const how = opener(there.platform, full.value, info.ok && info.value.isDirectory() ? full.value : dirname(full.value));
  if (how === null) return `this machine has no file manager to show it in — it is at ${full.value}`;
  const shown = await there.run(how.file, how.args);
  return shown.ok ? `asked ${how.name} to show ${full.value}; ${SEEN}` : `could not show ${named} in ${how.name}: ${shown.error} — it is at ${full.value}`;
};
