// What each agent CLI sends that Briefy shows only plainly, counted by CLI, version and kind and kept in the home, so the
// update pill and `briefy doctor` can say what a new version sends that Briefy does not show yet (`cli-news.ts`).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { paths, writeOwnerOnly } from '../core/paths.js';
import { tryCatch } from '../core/result.js';

const shape = z.record(z.string(), z.record(z.string(), z.record(z.string(), z.number())));
export type PlainCounts = z.infer<typeof shape>;

const WRITE_AFTER_MS = 1000;
const fileOf = (): string => join(paths.home, 'plain-output.json');

/** The counts as the home keeps them; none where nothing was kept or the file does not read. */
export const plainCounts = async (file: string = fileOf()): Promise<PlainCounts> => {
  const read = await tryCatch(async () => shape.parse(JSON.parse(await readFile(file, 'utf8'))));
  return read.ok ? read.value : {};
};

let held: Promise<PlainCounts> | null = null;
let due: ReturnType<typeof setTimeout> | null = null;

/** One message of `kind` from `cli` at `version` — as the stream says it, or asked of the CLI itself — kept a moment later. */
export const countPlain = (cli: string, version: string | (() => Promise<string>), kind: string): void => {
  const file = fileOf();
  held ??= plainCounts(file);
  void Promise.all([held, typeof version === 'string' ? version : version()]).then(([counts, at]) => {
    const byVersion = (counts[cli] ??= {});
    const kinds = (byVersion[at] ??= {});
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    due ??= setTimeout(() => {
      due = null;
      void tryCatch(() => writeOwnerOnly(file, JSON.stringify(counts)));
    }, WRITE_AFTER_MS);
    due.unref();
  });
};
