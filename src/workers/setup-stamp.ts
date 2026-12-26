// **Whether your setup is still what a warm spare was started with.** A worker's home is laid out from your CLI's setup as
// the worker starts, and a spare starts long before its task: a skill added or an instruction changed since would reach
// the worker after the next one. So a spare is claimed as it is only where the stamp of that setup has not changed.
import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { contextSize } from '../core/setting.js';
import type { WorkerAdapter } from './adapter.js';

/** A folder of your setup, and how many levels of it a worker's home is laid out from: what lies deeper is read live. */
export type Laid = { readonly at: string; readonly deep: number };
/** A folder of skills: each skill's own entries are linked, so what a folder of a skill holds is read live. */
export const SKILL_DEEP = 2;

/** Every file under a path with its size and time, links followed: `deep` ends one that leads back to itself. */
const filesAt = async ({ at, deep }: Laid): Promise<readonly string[]> => {
  const found = await tryCatch(() => stat(at));
  if (!found.ok) return [];
  if (!found.value.isDirectory()) return [`${at}:${String(found.value.size)}:${String(found.value.mtimeMs)}`];
  const names = deep === 0 ? { ok: false as const } : await tryCatch(() => readdir(at));
  // A folder's own time moves with files no CLI reads, such as a file manager's: its names are what counts.
  const below = names.ok ? names.value.filter((name) => !name.startsWith('.')).sort() : [];
  return [at, ...(await Promise.all(below.map((name) => filesAt({ at: join(at, name), deep: deep - 1 })))).flat()];
};

/** One word for a setup: what was read of it, which may hold a key and is kept only as this digest, the context size a worker
 *  is started on, and its files. */
export const stampOf = async (read: unknown, laid: readonly Laid[]): Promise<string> =>
  createHash('sha256').update(JSON.stringify([read, contextSize(), await Promise.all(laid.map(filesAt))])).digest('hex');

/** The stamp of an adapter's setup for a checkout; '' for one that lays none out, or whose setup cannot be read. */
export const setupNow = async ({ setup }: Pick<WorkerAdapter, 'setup'>, cwd: string): Promise<string> => {
  const now = await tryCatch(async () => (await setup?.(cwd)) ?? '');
  return now.ok ? now.value : '';
};
