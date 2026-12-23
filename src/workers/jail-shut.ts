// **Transcripts in its CLI's home that a room's commands never read** (`own-chats.ts shutChats`): every `.jsonl` under
// `folder`. Seatbelt and the file tools' rules hold them by name, one made later too; bubblewrap, which binds paths and no
// patterns, hides the whole folder and binds `but` back in it.
import { sep } from 'node:path';
import { existing, notLink, realBeside } from './jail-paths.js';
import { sbString } from './jail-net.js';

export type ShutChats = { readonly folder: string; readonly but: readonly string[] };
const TRANSCRIPT = '.jsonl';

/** Seatbelt's rule. A second name for one is refused with it: a hard link would read as another file. */
export const shutRule = (shut: ShutChats | undefined): readonly string[] =>
  shut === undefined ? [] : [`(deny file-read* file-link (require-all (subpath ${sbString(realBeside(shut.folder))}) (regex #"\\${TRANSCRIPT}$")))`];

export const shutMounts = (shut: ShutChats | undefined): readonly string[] =>
  shut === undefined ? [] : ['--tmpfs', realBeside(shut.folder), ...existing(shut.but).filter(notLink).map(realBeside).flatMap((d) => ['--ro-bind', d, d]), '--remount-ro', realBeside(shut.folder)];

/** The folder no search goes through, and whether a path, as the disk has it, is one of its transcripts. */
export const shutPaths = (shut: ShutChats | undefined): { readonly folders: readonly string[]; readonly shuts: (at: string) => boolean } => {
  if (shut === undefined) return { folders: [], shuts: () => false };
  const folder = realBeside(shut.folder);
  return { folders: [folder], shuts: (at) => at.endsWith(TRANSCRIPT) && at.startsWith(`${folder}${sep}`) };
};
