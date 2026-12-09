import { z } from 'zod';
import { searchFiles } from '../core/files.js';
import { err } from '../core/result.js';
import { defineTool, toolOk } from './types.js';

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 200;

/** Where a symbol, string or pattern lives in the repo: path, line, text. */
export const search = defineTool({
  name: 'search',
  description: 'Search the repo for a regex or a plain string; returns path:line hits. Use it before reading whole files.',
  schema: z.object({ pattern: z.string().min(1), limit: z.number().int().positive().max(MAX_LIMIT).default(DEFAULT_LIMIT) }),
  permission: 'read',
  cost: 'io',
  handler: async (input, ctx) => {
    const found = await searchFiles(ctx.cwd, input.pattern, input.limit);
    if (!found.ok) return err(found.error);
    return toolOk({ hits: found.value.hits, ...(found.value.plain ? { note: 'not a regex this search reads, so it was searched as plain text' } : {}) });
  },
});
