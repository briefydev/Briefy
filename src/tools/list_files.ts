import { z } from 'zod';
import { listPage, withInside } from '../core/files.js';
import { defineTool, toolOk } from './types.js';

const PAGE = 300;

/** The shape of the repo, or of one directory of it, a page at a time. */
export const listFilesTool = defineTool({
  name: 'list_files',
  description: 'List files under a directory of the repo (default: the whole repo; files git ignores left out), 300 a page with the total. When there are more, `next` is the `from` that gets the next page.',
  schema: z.object({ dir: z.string().default('.'), from: z.number().int().nonnegative().default(0) }),
  permission: 'read',
  cost: 'io',
  handler: (input, ctx) => withInside(ctx.cwd, input.dir, async (full) => toolOk({ ...(await listPage(ctx.cwd, full, input.from, PAGE)) })),
});
