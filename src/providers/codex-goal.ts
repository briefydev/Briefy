// A browser goal's thread on the Codex the user installed, on the login that CLI has: a sealed process of its own, which
// ends with the goal. Briefy starts the CLI and asks it which kind of login it has; the login itself it never reads.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { onPathAsync } from './cli-bins.js';
import { inTime, releaseServer, warmServer } from './codex-app.js';
import { planPays } from './codex-pictures.js';
import { sealedConfig } from './codex-sealed.js';
import { codexThreadProvider, type CodexOptions } from './codex-thread.js';
import type { Provider } from './types.js';

const PROCESS = 'browser goals';
/** How long a goal waits for its thread before it is run another way. */
const OPEN_S = 20;

type Goal = Required<Pick<CodexOptions, 'prefix' | 'tools' | 'dispatch' | 'cwd'>> & Pick<CodexOptions, 'effort'>;
/** The thread, open and on a plan, or why there is none. Each turn names its model; the effort left out is Codex's own. */
export const codexGoalThread = async (goal: Goal, find = (): Promise<string | null> => onPathAsync('codex')): Promise<Result<Provider, string>> => {
  const bin = await find();
  if (bin === null) return err('Codex is not installed any more');
  const sealed = await sealedConfig(bin);
  if (!sealed.ok) return sealed;
  const owner = {}, alone = sealed.value;
  const connect = (): ReturnType<typeof warmServer> => warmServer(bin, alone.server, { ownLogin: true, owner, name: PROCESS });
  const thread = codexThreadProvider({ ...goal, model: null, sealed: true, holds: true, native: { connect, alone, picks: true, before: () => Promise.resolve(ok(undefined)) } });
  const opened = async (): Promise<Result<void, string>> => {
    const server = await connect();
    if (!server.ok) return server;
    const pays = await planPays(server.value);
    return pays.ok ? await thread.ready?.(goal.prefix) ?? ok(undefined) : pays;
  };
  const tried = await tryCatch(() => inTime(OPEN_S, opened())), r = tried.ok ? tried.value : err(tried.error.message);
  if (!r.ok) { releaseServer(owner); return r; }
  return ok({ ...thread, close: async () => { try { await thread.close(); } finally { releaseServer(owner); } } });
};
