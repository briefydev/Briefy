import { z } from 'zod';
import { inside, searchFiles } from '../core/files.js';
import { err } from '../core/result.js';
import { defineTool, toolOk } from './types.js';

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 200;

/** Where a symbol, string or pattern lives in the repo: path, line, text. */
export const search = defineTool({
  name: 'search',
  description: 'Search the repo, or one folder of it (`dir`), for a regex or a plain string; returns path:line hits, files git ignores left out. When there are more hits than `limit`, `next` is the `from` that gets the next page. A hit shows the first 200 characters of its line; where the line is longer, its `nextChar` is the `from_char` a read_file of that line goes on from. Use it before reading whole files.',
  schema: z.object({ pattern: z.string().min(1), dir: z.string().default('.'), from: z.number().int().nonnegative().default(0), limit: z.number().int().positive().max(MAX_LIMIT).default(DEFAULT_LIMIT) }),
  permission: 'read',
  cost: 'io',
  handler: async (input, ctx) => {
    const dir = inside(ctx.cwd, input.dir);
    if (!dir.ok) return err(dir.error);
    const found = await searchFiles(ctx.cwd, input.pattern, { dir: dir.value, from: input.from, limit: input.limit });
    if (!found.ok) return err(found.error);
    const { hits, plain, next } = found.value;
    return toolOk({ hits, ...(next === undefined ? {} : { next }), ...(plain ? { note: 'not a regex this search reads, so it was searched as plain text' } : {}) });
  },
});
