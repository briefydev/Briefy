import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';

export const managedTargets = async (dir: string, names: readonly string[]): Promise<readonly { readonly name: string; readonly current: string | null }[]> => {
  const present = await Promise.all(names.map(async (name) => {
    const read = await tryCatch(() => readFile(join(dir, name), 'utf8'));
    return { name, current: read.ok ? read.value : null };
  }));
  const targets = present.filter((f) => f.current !== null);
  return targets.length > 0 ? targets : [{ name: names[0] ?? 'AGENTS.md', current: '' }];
};
