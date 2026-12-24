// **What the process that holds a session with no sandbox does for it** (`workers/keeper-start.ts`): git's ask at each
// push, and what is refused while there is no daemon to ask.
import { isAbsolute } from 'node:path';
import { tryCatch } from '../core/result.js';
import { everyOnPath } from '../providers/cli-bins.js';
import type { SessionsHeld } from '../workers/keeper-start.js';
import { shellsFor, type WorkerShells } from '../workers/worker-git.js';
import { sendsOrSpends } from './hard-limit.js';
import { startedAsking } from './own-launch.js';
import { pushWay, workersWay } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import { digestOf, weighSession } from './worker-launch.js';

/** The git a command in this shell starts, by its path where the shell has one: its startup may put another first. */
const gitIn = async ({ run }: WorkerShells['each'][number]): Promise<string> => {
  const said = await tryCatch(() => run('command -v git')), file = said.ok ? said.value.stdout.trim() : '';
  return isAbsolute(file) ? file : 'git';
};

export const sessionsHeld: SessionsHeld = {
  unasked: async (variables, { cwd, shell }) => {
    const each = (await shellsFor({ cwd, env: variables, prepared: false })).filter((one) => shell === undefined || one.shell === shell);
    if (each.length === 0) {
      const way = await pushWay((await everyOnPath('git', variables))[0] ?? 'git', variables, ['config']);
      return way.ok ? null : way.error;
    }
    const ways = await Promise.all(each.map(async (one) => workersWay(await gitIn(one), { env: variables, each: [one] }, undefined, ['config'])));
    return ways.flatMap((way) => (way.ok ? [] : [way.error]))[0] ?? null;
  },
  pushes: (ask, variables) => startedAsking(async ({ to, ...push }, signal) => {
    const held = await pushedSecret({ ...push, to });
    return held === null ? ask({ ...push, whole: push.url === to, exact: digestOf(to) }, signal) : `not pushed: ${held}`;
  }, { env: variables, way: 'config' }),
  weigh: (cwd) => {
    const weigh = weighSession(cwd);
    return async (call) => {
      const weighed = await weigh(call);
      return weighed === null ? null : { why: weighed.why, held: weighed.secret || (call.kind === 'shell' && sendsOrSpends(call.command)) };
    };
  },
};
