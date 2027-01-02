// What a merge made, as a task's and a goal's merged events both carry it.
import { z } from 'zod';

export const mergeMade = { sha: z.string().optional(), into: z.string().optional(), /** The take's notes (`disposition.ts`, `dispose-goal.ts`): said on the merge line. */ note: z.string().optional(), /** The submodules it added or moved, which Briefy does not fetch (`core/submodules.ts`). */ submodules: z.array(z.string()).optional(), /** The landing carried no file: no commit landed, and there is nothing to undo. */ nothing: z.literal(true).optional() };
