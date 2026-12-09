// A failure a person can act on: what went wrong, in words, and the way out.
//
// The operating system and git write for a log — `Command failed: git init -q /Users/you/Desktop/f\n
// /Users/you/Desktop/f/.git: Permission denied` — and that whole string reached the pane, cut off at the path
// (the owner, 2026-09-21). A person wants two things from a failure: the reason in one plain clause, and the
// one thing that fixes it. Where the reason is known, both are here; where it is not, git's own sentence stands
// and the way out is the honest one — fix that, then try again.
import { gitSaid, plainly } from './sentences.js';

export type Recovery = {
  /** What went wrong, as a clause after a dash: `the folder is not writable by you`. */
  readonly what: string;
  /** The way out, as a sentence: `make it writable — chmod u+w ~/f — then try again`. */
  readonly fix: string;
};

/** One rule per failure kind: the test, and what it says about `where` (the folder as the person sees it). */
type Rule = { readonly is: RegExp; readonly say: (where: string) => Recovery };

const TRY_AGAIN = 'then try again';

/** A folder as a pasted command reads it: under home from `$HOME`, in double quotes — no owner's name in it, and a space
 *  or an apostrophe in a project's name (`Coffee Cart's Opening`) still one word to the shell. */
export const pastedPath = (folder: string, home: string): string => {
  const quoted = (said: string): string => said.replace(/["\\$`]/gu, '\\$&');
  if (folder === home) return '"$HOME"';
  return folder.startsWith(`${home}/`) ? `"$HOME/${quoted(folder.slice(home.length + 1))}"` : `"${quoted(folder)}"`;
};

const RULES: readonly Rule[] = [
  { is: /spawn git ENOENT|git: (?:command )?not found/iu, say: () => ({ what: 'git is not installed on this machine', fix: `install git — \`xcode-select --install\` on a Mac, \`apt install git\` on Linux — ${TRY_AGAIN}` }) },
  { is: /Operation not permitted|\bEPERM\b/iu, say: () => ({ what: 'macOS is not letting briefy write there', fix: `System Settings → Privacy & Security → Files and Folders, allow the terminal (or node), ${TRY_AGAIN}` }) },
  { is: /Read-only file system|\bEROFS\b/iu, say: () => ({ what: 'it is on a read-only disk', fix: 'pick a folder on a disk you can write to' }) },
  { is: /Permission denied|\bEACCES\b/iu, say: (where) => ({ what: 'it is not writable by you', fix: `make it writable — \`chmod u+w ${where}\` — or pick a folder you own, ${TRY_AGAIN}` }) },
  { is: /No space left|\bENOSPC\b/iu, say: () => ({ what: 'the disk is full', fix: `free some space, ${TRY_AGAIN}` }) },
  { is: /dubious ownership/u, say: (where) => ({ what: 'git will not touch it: another user owns it', fix: `\`git config --global --add safe.directory ${where}\`, ${TRY_AGAIN}` }) },
  { is: /Please tell me who you are|empty ident|user\.(?:name|email)/u, say: () => ({ what: 'git has no name and email to sign the first commit with', fix: `\`git config --global user.name "You"\` and \`git config --global user.email you@example.com\`, ${TRY_AGAIN}` }) },
];

/** What a failure means and what to do about it. `where` is the folder as the person sees it (`~/f`, never the
 *  real path): it goes into the sentence and into the command the person will paste — or `command` does, where `where`
 *  is in Finder's words, which no shell takes (the read of the drop build's third round: `chmod u+w Movies › Briefy ›
 *  Spring Sale`). `after`: what became of the folder, said after a way out of git's own words — nothing changed, unless
 *  the caller knows otherwise: a project Briefy made is taken back, and its caller says so (`made-project.ts`). */
export const recoveryOf = (message: string, where: string, o: { readonly after?: string; readonly command?: string } = {}): Recovery => {
  const rule = RULES.find((r) => r.is.test(message));
  if (rule !== undefined) return rule.say(o.command ?? where);
  return { what: gitSaid(plainly(message)), fix: `fix that, ${TRY_AGAIN}${o.after ?? ' — nothing has been changed'}` };
};

/** The two halves as one line, for a surface with no card: `~/f could not be set up as a repo — the folder is
 *  not writable by you. make it writable — …`. */
export const recoveryLine = (r: Recovery, said: string): string => `${said} — ${r.what}. ${r.fix}`;
