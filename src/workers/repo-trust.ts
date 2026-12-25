// Whether the user has told their own CLI that they trust a repository: the one thing read here of what that CLI keeps.
import { cliConfig, trustedAt } from '../providers/claude-trust.js';
import { projectOf } from './claude-memory.js';

/** Whether the user's own CLI has recorded their trust of the repository `checkout` belongs to, by its main checkout, as that
 *  CLI does for every checkout of it. Not trusted where Briefy holds no pin for the checkout, where that is
 *  the home folder, whose trust the CLI keeps for no longer than a session, or where the record is unreadable. */
export const userTrustsRepo = async (checkout: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> => {
  const main = projectOf(checkout);
  return main !== null && trustedAt(await cliConfig(env), main) !== null;
};
