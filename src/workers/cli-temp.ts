// **What the agent CLI leaves empty in temp** (the fourth 17-job matrix, 2026-12-01: 23 empty folders stayed under
// /tmp/claude-501). Claude Code keeps a folder per working folder there — the folder's path with every other character
// a dash — and in it one per session, named by its id, holding a `started` folder and, where used, `tasks` and
// `scratchpad`. None goes when the session ends. A session's folders are removed only once Briefy has ended that
// session — a worker's checkout removed, the chat's session closed — and only where they hold no file at all; a live
// session's are never touched. What a daemon that stopped left is swept at the next start: a day old, its session not
// live in the CLI's own list (`<config home>/sessions/<pid>.json`).
import type { Dirent } from 'node:fs';
import { readdir, readFile, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { pidThere } from '../pid.js';

/** What moves the CLI's temp folder from /tmp. */
export const CLI_TEMP_ENV = 'CLAUDE_CODE_TMPDIR';
/** The CLI's temp folder for this user. */
const cliTempRoot = (): string => join(process.env[CLI_TEMP_ENV] ?? '/tmp', `claude-${String(process.getuid?.() ?? 0)}`);
/** The CLI's name for a working folder: its path with every character but a letter or a digit a dash. */
const slugOf = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/gu, '-');
const DAY_MS = 86_400_000;

/** The folders below `dir`, deepest first, `dir` last — or null where a file, a link or anything but a folder is there. */
const foldersOnly = async (dir: string): Promise<readonly string[] | null> => {
  const listed = await tryCatch(() => readdir(dir, { withFileTypes: true }));
  if (!listed.ok) return null;
  const entries: readonly Dirent[] = listed.value;
  const below: string[] = [];
  for (const e of entries) {
    const inner = e.isDirectory() ? await foldersOnly(join(dir, e.name)) : null;
    if (inner === null) return null;
    below.push(...inner);
  }
  return [...below, dir];
};
/** A folder that holds no file anywhere below it, removed from the bottom up — nothing of one that holds a file. `rmdir`
 *  refuses a folder with anything in it, so a file the CLI writes meanwhile is never lost. Whether it went. */
const removeEmpty = async (dir: string): Promise<boolean> => {
  const folders = await foldersOnly(dir);
  if (folders === null) return false;
  for (const at of folders) if (!(await tryCatch(() => rmdir(at))).ok) return false;
  return true;
};
/** The sessions' folders of one working folder that `gone` says are over and that hold no file, removed, and the
 *  working folder's own where that took a session out and left it empty: one that lost none may be seconds old. How many went. */
const emptyIn = async (at: string, gone: (session: string) => Promise<boolean>): Promise<number> => {
  const listed = await tryCatch(() => readdir(at, { withFileTypes: true }));
  if (!listed.ok) return 0;
  let n = 0;
  for (const e of listed.value) if (e.isDirectory() && await gone(e.name) && await removeEmpty(join(at, e.name))) n += 1;
  if (n > 0) await tryCatch(() => rmdir(at));
  return n;
};

/** **A checkout removed**: every session that ran in it is over. `cwd` as the kernel spells it (`/private/tmp/…`). */
export const emptyCliTemp = (cwd: string, root: string = cliTempRoot()): Promise<number> => emptyIn(join(root, slugOf(cwd)), () => Promise.resolve(true));
/** **A session Briefy closed**: its folders alone, never another session's in the same working folder. */
export const emptyCliSession = (cwd: string, session: string, root: string = cliTempRoot()): Promise<number> => emptyIn(join(root, slugOf(cwd)), (name) => Promise.resolve(name === session));

/** The sessions the CLI lists as running: each `<pid>.json` of its list whose process is there. */
/** The session a `<pid>.json` of the CLI's list names, where its process is there. */
const runningIn = async (dir: string, name: string): Promise<string | undefined> => {
  const pid = Number(/^(\d+)\.json$/u.exec(name)?.[1] ?? Number.NaN);
  if (!Number.isInteger(pid) || !pidThere(pid)) return undefined;
  const text = await tryCatch(() => readFile(join(dir, name), 'utf8'));
  return text.ok ? /"sessionId"\s*:\s*"([^"]+)"/u.exec(text.value)?.[1] : undefined;
};
export const liveCliSessions = async (dir: string = join(process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'), 'sessions')): Promise<ReadonlySet<string>> => {
  const names = await tryCatch(() => readdir(dir));
  const ids = await Promise.all((names.ok ? names.value : []).map((name) => runningIn(dir, name)));
  return new Set(ids.filter((id) => id !== undefined));
};

/** **At the daemon's start**: what a daemon that stopped left — a session's folders a day old, its session not running,
 *  holding no file — removed in every working folder. How many sessions' went. */
export const sweepCliTemp = async (o: { readonly root?: string; readonly live?: ReadonlySet<string>; readonly now?: number } = {}): Promise<number> => {
  const root = o.root ?? cliTempRoot();
  const live = o.live ?? (await liveCliSessions());
  const now = o.now ?? Date.now();
  const folders = await tryCatch(() => readdir(root, { withFileTypes: true }));
  let n = 0;
  for (const f of folders.ok ? folders.value : []) {
    const at = join(root, f.name);
    if (f.isDirectory()) n += await emptyIn(at, async (name) => {
      const s = await tryCatch(() => stat(join(at, name)));
      return !live.has(name) && s.ok && now - s.value.mtimeMs > DAY_MS;
    });
  }
  return n;
};
