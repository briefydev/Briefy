import { z } from 'zod';
import { listFiles, withInside } from '../core/files.js';
import { defineTool, toolOk } from './types.js';

const LIMIT = 300;

/** The shape of the repo, or of one directory of it. */
export const listFilesTool = defineTool({
  name: 'list_files',
  description: 'List files under a directory of the repo (default: the whole repo, generated trees skipped).',
  schema: z.object({ dir: z.string().default('.') }),
  permission: 'read',
  cost: 'io',
  handler: (input, ctx) => withInside(ctx.cwd, input.dir, async (full) => toolOk({ files: await listFiles(ctx.cwd, full, LIMIT) })),
});
