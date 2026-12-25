// **What the process that holds a session with no sandbox does for it** (`workers/keeper-start.ts`): git's ask at each
// push, and what is refused while there is no daemon to ask.
import { isAbsolute } from 'node:path';
import { digestsRead } from '../core/known-digests.js';
import { ok, tryCatch } from '../core/result.js';
import { scan } from '../core/shell-scan.js';
import { everyOnPath } from '../providers/cli-bins.js';
import type { SessionsHeld } from '../workers/keeper-start.js';
import { describePermission } from '../workers/describe.js';
import { shellsFor, type Way, type WorkerShells } from '../workers/worker-git.js';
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
/** How the git of each shell asks at a push. */
const waysOf = (each: WorkerShells['each'], env: Readonly<Record<string, string>>, among?: readonly Way[]): Promise<readonly Awaited<ReturnType<typeof workersWay>>[]> =>
  Promise.all(each.map(async (one) => workersWay(await gitIn(one), { env, each: [one] }, undefined, among)));

export const sessionsHeld: SessionsHeld = {
  way: async (variables, { cwd, shell }) => {
    const each = (await shellsFor({ cwd, env: variables, prepared: false })).filter((one) => (shell === undefined ? one.shell !== 'account' : one.shell === shell));
    if (each.length === 0) return pushWay((await everyOnPath('git', variables))[0] ?? 'git', variables);
    const asked = (among?: readonly Way[]): ReturnType<typeof waysOf> => waysOf(each, variables, among), ways = await asked();
    // One way for every shell: where they differ, the one every git has is asked of them all.
    const found = new Set(ways.flatMap((way) => (way.ok ? [way.value] : []))).size > 1 ? await asked(['folder']) : ways;
    return found.find((way) => !way.ok) ?? found[0] ?? ok('config');
  },
  pushes: (ask, variables, { under, cwd, way }) => startedAsking(async ({ to, ...push }, signal) => {
    const held = await pushedSecret({ ...push, to });
    return held === null ? ask({ ...push, whole: push.url === to, exact: digestOf(to) }, signal) : `not pushed: ${held}`;
  }, { env: variables, folder: cwd, way, under }),
  weigh: (cwd) => {
    const weigh = weighSession(cwd);
    return async (call) => {
      const weighed = await weigh(call);
      return weighed === null ? null : { why: weighed.why, held: weighed.secret || (call.kind === 'shell' && sendsOrSpends(call.command)) };
    };
  },
  whole: (calls) => {
    const commands = calls.flatMap((call) => (call.kind === 'shell' ? [call.command] : []));
    return digestsRead(null) && commands.every((command) => {
      const { input, what } = describePermission('Bash', { command });
      return !scan(command).unsure && digestsRead([input, what]);
    });
  },
};
