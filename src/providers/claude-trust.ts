// **Whether the user's own CLI trusts this folder** (2026-12-15). A project may carry settings of its own for the CLI — its
// hooks, rules, skills, helper agents and servers — and they run code, so the CLI asks in its own terminal before it reads
// them. A session driven from here is never asked: it would run them at once. So the chat reads them where the user has
// already said yes in that terminal, and only there; elsewhere it reads the user's own settings, as it always did.
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { pointerNow } from '../core/git-pointer.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';

/** The checkout `dir` lies in, and the repo a linked worktree belongs to, whose trust the CLI reads for it. */
const checkoutsOf = async (dir: string): Promise<readonly string[]> => {
  const at = join(dir, '.git'), there = await tryCatch(() => stat(at));
  if (!there.ok) return dirname(dir) === dir ? [] : checkoutsOf(dirname(dir));
  if (there.value.isDirectory()) return [dir];
  const main = /^gitdir: (.+)\/\.git\/worktrees\//u.exec((await pointerNow(at)) ?? '')?.[1];
  return main === undefined ? [dir] : [dir, main];
};

/** Where the CLI keeps that file: in a config folder you moved, else beside the usual one. */
export const configFile = (env: NodeJS.ProcessEnv = process.env): string => join(env['CLAUDE_CONFIG_DIR'] ?? homedir(), '.claude.json');

/** The CLI's own config file: its user-scope servers, and what it keeps for each folder. */
export const cliConfig = async (env: NodeJS.ProcessEnv = process.env): Promise<Readonly<Record<string, unknown>>> => {
  const config = await tryCatch(async (): Promise<unknown> => JSON.parse(await readFile(configFile(env), 'utf8')));
  return config.ok && isObject(config.value) ? config.value : {};
};

/** What the CLI keeps for exactly `dir`, where the user has said there that they trust it; else null. */
export const trustedAt = (config: Readonly<Record<string, unknown>>, dir: string): Readonly<Record<string, unknown>> | null => {
  const projects = config['projects'], kept = isObject(projects) ? projects[dir] : null;
  return isObject(kept) && kept['hasTrustDialogAccepted'] === true ? kept : null;
};

/** The folders the CLI keeps something in for `cwd`: that one, the checkout it lies in, and the main one of a linked worktree. */
const placesOf = async (cwd: string): Promise<readonly string[]> => {
  const real = await tryCatch(() => realpath(cwd));
  const folders = [...new Set([cwd, ...(real.ok ? [real.value] : [])])];
  return [...new Set([...folders, ...(await Promise.all(folders.map(checkoutsOf))).flat()])];
};

/** The folder the CLI trusts for `cwd`, with what it keeps for that folder, or null where it trusts none. */
export const trustedIn = async (config: Readonly<Record<string, unknown>>, cwd: string): Promise<{ readonly dir: string; readonly kept: Readonly<Record<string, unknown>> } | null> => {
  if (!isObject(config['projects'])) return null;
  for (const dir of await placesOf(cwd)) { const kept = trustedAt(config, dir); if (kept !== null) return { dir, kept }; }
  return null;
};

/** The folders whose settings a chat in `cwd` has the CLI read beside the user's own; none where the CLI does not trust it. */
export const projectsRead = async (cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<readonly string[]> =>
  ((await trustedIn(await cliConfig(env), cwd)) === null ? [] : placesOf(cwd));

const SERVER = z.union([
  z.object({ type: z.literal('stdio').optional(), command: z.string(), args: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional() }).loose(),
  z.object({ type: z.enum(['http', 'sse']), url: z.string(), headers: z.record(z.string(), z.string()).optional() }).loose(),
]);
export type CliServer = z.infer<typeof SERVER>;

/** One `mcpServers` table as the CLI reads it, and the names in it no CLI could start. */
export const serversIn = (v: unknown): { readonly servers: Readonly<Record<string, CliServer>>; readonly unread: readonly string[] } => {
  const table = isObject(v) && isObject(v['mcpServers']) ? Object.entries(v['mcpServers']) : [];
  const read = table.map(([name, server]) => [name, SERVER.safeParse(server)] as const);
  return { servers: Object.fromEntries(read.flatMap(([name, r]) => (r.success ? [[name, r.data]] : []))), unread: read.flatMap(([name, r]) => (r.success ? [] : [name])) };
};
