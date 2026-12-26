// What a session with no sandbox takes from the user's own CLI setup beside what its holder copies. It is read by the daemon,
// which alone knows the repository a checkout belongs to, and sent with each open.
import { z } from 'zod';

const texts = z.array(z.string()).readonly();
export const ownStart = z.object({
  /** The repository, by its main checkout, where the user's own CLI has recorded that they trust it; else null. */
  trusts: z.string().nullable(),
  /** Whether the checkout has settings of its own that the CLI asks about before it loads them, where the CLI's door looks for
   *  them. The CLI looks once, as it starts. */
  project: z.boolean().optional(),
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

/** What a CLI goes by for the folder a session runs in. `asks`: it has no answer of the user's, and asks for one as it starts. */
export type TrustSaid = 'asks' | 'trusted' | 'untrusted';

/** A start that takes longer than its CLI's usual one, for work of the CLI's own. `said`: that work, for the row. `cut`: why the
 *  session has the sandbox where `waitMs` ended first. */
export type SlowStart = { readonly waitMs: number; readonly said: string; readonly cut: string };

/** Thrown by a door that finds, as it readies a home, that its session needs the sandbox. The holder starts it in one. */
export class NeedsSandbox extends Error {}

/** Why a CLI that does not run Briefy's hook has its sessions in the sandbox. */
export const UNASKED = 'so Briefy could not ask before a command publishes, reads a secret or deletes your files';

/** What a program in a session finds in the two variables that take its CLI to the key given to Briefy. */
export const keySaid = (key: string, address: string, at = 'Briefy’s address'): string =>
  `commands in this tab find Briefy’s stand-in in ${key} and ${at} in ${address}, in place of your own, and a program here can use the key given to Briefy at that address`;
