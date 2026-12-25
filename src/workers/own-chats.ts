// **A conversation of your own, taken into a room**: `/drive <cli> resume` lists the ones your CLI kept for this repo, and
// the room opens on a copy of the one you pick. Yours is only ever read: the copy lies in the room's home under the room's
// own session id, and what the room adds stays there. Claude Code 2.1.357 takes up a transcript by its file's name, a
// last line cut short included, so a conversation still open in a terminal can be copied as it stands.
//
// An old conversation can hold a secret an agent once read, so the room's commands and file tools are kept out of the
// transcripts (`shutChats`); the CLI, outside the jail, reads them to go on.
import { constants } from 'node:fs';
import { copyFile, lstat, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { loadClaudeSdk } from '../providers/claude-sdk.js';
import { claudeHome } from '../providers/login-homes.js';
import type { CommandChoice } from '../core/command-options.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { roomAdapterOf, type OwnChat, type RoomCli, type RoomDoor, type TakenChat } from './adapter.js';
import { realFoldersAsync } from './jail-paths.js';
import { foldersMade } from './jail-written.js';
import type { ShutChats } from './jail-shut.js';
import { carriedInto, writeMade } from './room-home.js';
import { regularText } from './rules-files.js';

/** In a room's home: it opened on a copy of yours. Its commands cannot write there, so none can lift what it closes. */
const BROUGHT = 'briefy-brought.json';

/** What the model is told of where it now is (`room-home.ts roomWord`). */
const WORD = 'This conversation is a copy of one the person had in their own terminal. You are now in a checkout of your own, on a branch of its own: changes that were not committed then are not here, and paths named earlier may be outside it. Read a file again before relying on what was said about it. Long tool outputs saved to a file earlier were not copied.';

/** Where the CLI keeps a room's session log: its home's `projects/`, under the folder the room names (`CLAUDE_CODE_PROJECT_DIR_NAME`). */
export const sessionLog = (home: string, workerId: string, session: string): string => join(home, 'projects', workerId, `${session}.jsonl`);
/** Where the CLI keeps the long tool outputs of the session whose log this is. */
export const savedOutputs = (log: string): string => join(dirname(log), basename(log, '.jsonl'), 'tool-results');

const WHEN = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

const listed = async (repo: string): Promise<readonly OwnChat[]> =>
  (await (await loadClaudeSdk()).listSessions({ dir: repo })).map((s) => ({ id: s.sessionId, title: s.customTitle ?? s.summary, at: s.lastModified, branch: s.gitBranch ?? '' }));

/** The conversations `/drive <cli> resume` offers, newest first, or why there are none to offer. */
export const chatChoices = async (cli: string, repo: string): Promise<Result<readonly CommandChoice[], string>> => {
  if (roomAdapterOf(cli) !== 'claude-code') return err(`${cli} cannot open on a conversation of yours yet`);
  const found = await tryCatch(() => listed(repo));
  if (!found.ok) return err(`your conversations could not be read: ${found.error.message}`);
  return ok(found.value.map((c) => ({ value: c.id, label: c.title, description: [WHEN.format(c.at), c.branch].filter((w) => w !== '').join(' · ') })));
};

/** Your transcript of that id: a file of its own, never a link. */
const fileOf = async (id: string): Promise<string | null> => {
  const projects = join(claudeHome(), 'projects');
  for (const name of await readdir(projects)) {
    const file = join(projects, name, `${id}.jsonl`);
    const kind = await tryCatch(() => lstat(file));
    if (kind.ok && kind.value.isFile()) return file;
  }
  return null;
};

/** **One of yours, ready to be copied into a room**: found before anything is cut. `copy` closes the room's transcripts to
 *  its commands first, then writes the copy. */
export const takeChat = async (o: { readonly repo: string; readonly id: string }): Promise<Result<TakenChat, string>> => {
  const found = await tryCatch(async () => {
    const chat = (await listed(o.repo)).find((c) => c.id === o.id);
    return chat === undefined ? null : { chat, file: await fileOf(chat.id) };
  });
  if (!found.ok) return err(`your conversations could not be read: ${found.error.message}`);
  const { chat, file } = found.value ?? { chat: undefined, file: null };
  if (chat === undefined || file === null) return err('no conversation of yours by that id in this repo');
  return ok({
    note: `a copy of your conversation “${chat.title}” · yours is not changed · edits you had not committed are not here`,
    copy: async (home, session) => {
      const to = sessionLog(home, basename(home), session);
      const copied = await tryCatch(async () => {
        writeMade(join(home, BROUGHT), JSON.stringify({ from: chat.id }));
        carriedInto(home, WORD);
        await realFoldersAsync(home, dirname(to));
        await copyFile(file, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      });
      return copied.ok ? ok(undefined) : err(`your conversation could not be copied: ${copied.error.message}`);
    },
  });
};

const NONE: TakenChat = { note: '', copy: () => Promise.resolve(ok(undefined)) };
/** What a room opens on: its CLI, checked, and the conversation of yours it takes up — one that copies nothing where it
 *  takes none, else said on the room's first line. */
type OpensOn = { readonly cli: RoomCli; readonly chat: TakenChat };
export const opensOn = async (cli: Result<RoomCli, string>, o: { readonly take: RoomDoor['take']; readonly repo: string; readonly how: { readonly chat?: string } | undefined }): Promise<Result<OpensOn, string>> => {
  const id = o.how?.chat;
  if (!cli.ok || id === undefined) return cli.ok ? ok({ cli: cli.value, chat: NONE }) : cli;
  const chat = await o.take?.({ repo: o.repo, id }) ?? err('this CLI cannot open on a conversation of yours yet');
  return chat.ok ? ok({ cli: { ...cli.value, note: [chat.value.note, cli.value.note].filter((w) => w !== '').join(' · ') }, chat: chat.value }) : chat;
};

/** A room's CLI started once the copy is in its home, never where it could not be made. */
export const onceCopied = async <T>(chat: TakenChat, at: { readonly home: string; readonly session: string }, start: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const copied = await chat.copy(at.home, at.session);
  return copied.ok ? start() : copied;
};

/** Whether a home holds a copy of a conversation of yours. */
export const broughtIn = (home: string): boolean => regularText(join(home, BROUGHT)) !== null;
/** What a room that opened on a copy of yours closes to its commands: every transcript under its `projects` folder, a
 *  branch of it and a subagent's too. Its long tool outputs and its memory stay readable. Undefined for any other room. */
export const shutChats = (home: string, workerId: string, session: string): ShutChats | undefined => {
  if (!broughtIn(home)) return undefined;
  const folder = join(home, 'projects', workerId);
  const but = [savedOutputs(sessionLog(home, workerId, session)), join(folder, 'memory')];
  for (const dir of but) foldersMade(dir);
  return { folder, but };
};
