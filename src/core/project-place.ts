// Where Briefy starts a project for you, and what it calls it (the owner, 2026-11-29: "if someone directly drop it some
// files and give instructions it should edit it and save it locally"). Every project goes in `~/Briefy/<Project>`,
// named as the chat said it (the delegate's `project: "new: <name>"`), else by the day. Inside, the files you dropped
// go in one folder, `Files/` — nothing here reads what kind of work it is, or what a file holds.
//
// Pure, for both ends of the wire: the daemon makes the folder and the client says where it is, and both say it in the
// words Finder shows (`Briefy › Spring Sale`), never the machine's own path, which names its owner.
import { join } from 'node:path';
import { FROM_HOME, underHome } from './repo.js';

/** The folder of projects under this home: it holds many projects and is never one itself (`refuse-init.ts`). */
export const projectsRoot = (home: string): string => join(home, 'Briefy');

/** `Briefy › Spring Sale`: a folder under home as Finder names it; a folder elsewhere as it is. */
export const finderWords = (path: string, home: string): string => {
  const named = underHome(path, home);
  return named.startsWith(FROM_HOME) ? named.slice(FROM_HOME.length).split('/').join(' › ') : named;
};

/** The project folder every dropped file is copied into. */
export const FILES_FOLDER = 'Files';

/** The longest a folder name may be: Finder's column shows about this much. */
const NAME_CHARS = 40;

/** `2026-11-29`, on this machine's calendar: a name that sorts in Finder. */
const DAY_DIGITS = 2;
const dayOf = (at: number): string => {
  const d = new Date(at);
  const two = (n: number): string => String(n).padStart(DAY_DIGITS, '0');
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** The project a request asks for, before anything is made: its folder of projects and its name — the one the chat
 *  gave (`said`), as a folder can hold it, else `Project <day>`. Read the same way by the birth that makes it. */
export const projectFor = (said: string, o: { readonly home: string; readonly at: number }): { readonly root: string; readonly name: string } => {
  const name = folderName(said);
  return { root: projectsRoot(o.home), name: name === '' ? `Project ${dayOf(o.at)}` : name };
};

/** The delegate's `project` as a new project: `new`, or `new: Wedding film` with the name it gives the folder ('' for
 *  none). Null: a project made before, named. */
export const newProjectName = (project: string): string | null => {
  const m = /^new(?:\s*:(.*))?$/isu.exec(project.trim());
  return m === null ? null : (m[1] ?? '').trim();
};

/** A name as a folder can hold it: no slash or colon, nothing unseen, no leading dot, whole words up to the cap. */
export const folderName = (said: string): string => {
  const plain = said.replace(/[/\\:]+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ').trim().replace(/^\.+/u, '');
  if (plain.length <= NAME_CHARS) return plain;
  const cut = plain.slice(0, NAME_CHARS);
  return cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut;
};
