// What the repo pane accepts off the wire, and how it reads (R25: the client parses, the daemon decides). The
// lines themselves are the daemon's own, shared rather than written twice (R7).
import { z } from 'zod';

export { repoLines } from '../harness/repo-state.js';

export const repoStateSchema = z.object({
  branch: z.string(),
  dirty: z.array(z.string()),
  moreDirty: z.number().int().nonnegative(),
  commits: z.array(z.string()),
  ahead: z.number().nullable(),
});
