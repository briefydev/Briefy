// A file of the daemon's own, read and checked: the model catalog and the price list beside it are read at boot this
// way, and a file that is missing, broken or from another build is nothing to read — never a failed boot.
import { readFile } from 'node:fs/promises';
import type { z } from 'zod';
import { attempt, tryCatch } from './result.js';

/** What `file` holds where it reads and parses as `schema`; null otherwise. */
export const readChecked = async <T>(file: string, schema: z.ZodType<T>): Promise<T | null> => {
  const raw = await tryCatch(() => readFile(file, 'utf8'));
  const json = raw.ok ? attempt((): unknown => JSON.parse(raw.value)) : null;
  const parsed = json?.ok === true ? schema.safeParse(json.value) : null;
  return parsed?.success === true ? parsed.data : null;
};
