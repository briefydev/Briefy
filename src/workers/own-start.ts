// What a session with no sandbox takes from the user's own CLI setup beside what its holder copies. It is read by the daemon,
// which alone knows the repository a checkout belongs to, and sent with each open.
import { z } from 'zod';

const texts = z.array(z.string()).readonly();
export const ownStart = z.object({
  /** The repository, by its main checkout, where the user's own CLI has recorded that they trust it; else null. */
  trusts: z.string().nullable(),
  /** Whether hooks run, the user's and the project's: not where one of their settings turns them all off. */
  hooks: z.boolean(),
  /** The permission rules kept with the project. */
  rules: z.object({ deny: texts, ask: texts, allow: texts }).readonly(),
  /** The folder their own CLI keeps its memory of this repository in, which may not be there yet. */
  memory: z.string().nullable(),
  /** How the CLI's own sandbox may keep git from reading Briefy's hooks folder, as the row says it (`worker-git.ts pastSandbox`);
   *  null where it does not. */
  hooksClosed: z.string().nullable(),
  /** What is left out, and why. */
  said: texts,
}).readonly();
export type OwnStart = z.infer<typeof ownStart>;
