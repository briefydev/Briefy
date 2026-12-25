// **The launch the person's own line gets** (`providers/two-sessions.ts`): the CLI's commands run as them, and its own
// permission mode, set from the dial, decides each call. Briefy asks before that check only at a hard limit, a secret and
// an edit no dial lets through; it keeps the project first for `^Z`, and git asks at a push on which it runs its pre-push hook.
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { BORN } from '../workers/owner-mark.js';
import { inForce } from '../harness/shadow.js';
import type { AsYou } from '../providers/types.js';
import { replacedBy } from './named-push.js';
import { onOwnDial, ownTool, secretRead } from './own.js';
import type { ownCommands } from './own-shell.js';
import { firstUnasked, othersKept, pushAsks, pushSaid, type Push } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import type { ToolContext } from './types.js';
import { onlyLooks } from './weighed.js';

type Launching = { readonly context: () => ToolContext; readonly commands: Pick<ReturnType<typeof ownCommands>, 'first' | 'pushNamed'>; /** The turn running now, asked for alone; the context's where it is not given. */ readonly turn?: (() => string) | undefined; /** Why this session's git would ask at no push, or null where it does (`firstUnasked`). */ readonly unasked?: () => Promise<string | null>; /** What is said of the other gits on the PATH (`othersKept`). */ readonly others?: (folder: string) => Promise<readonly string[]> };

/** A push as git starts it: what it sends is read for secrets, then it asks, unless a command's own card named this very push. */
const pushed = ({ context, commands }: Launching) => async (push: Push): Promise<string | null> => {
  const held = await pushedSecret(push);
  if (held !== null) return `not pushed: ${held}`;
  const replaced = await replacedBy(push);
  if (await commands.pushNamed(push, replaced)) return null;
  return await context().ask(`A command this chat runs pushes: ${pushSaid(push, replaced)}. Let it?`, ['y', 'n']) === 'y' ? null : 'not pushed: denied by user';
};

/** What was said of the other gits on the PATH, once in the daemon's life: the chat opens a door for each session. */
const toldOthers = new Set<string>();
const sayOthers = async (ctx: ToolContext, others: (folder: string) => Promise<readonly string[]>): Promise<void> => {
  const found = await tryCatch(async () => {
    for (const text of await others(ctx.cwd)) {
      if (toldOthers.has(text)) continue;
      toldOthers.add(text);
      ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, kind: 'another git', text });
    }
  });
  if (!found.ok) log(`the other gits on the PATH could not be read: ${found.error.message}`);
};

export const ownLaunch = (o: Launching): AsYou => {
  /** Whether this session has yet to say what other gits there are. A session can start before a turn has a row for it. */
  let looks = false;
  return {
    start: async () => {
      // The chat's CLI runs in the daemon's whole environment.
      const why = await (o.unasked ?? (() => firstUnasked({ env: process.env, folder: o.context().cwd })))();
      if (why !== null) throw new Error(why);
      looks = true;
      const { env, close } = await pushAsks(pushed(o), process.env);
      // Marked as every process the daemon starts.
      return { env: { ...env, [BORN]: '1' }, done: () => { void close(); } };
    },
    dial: () => { const { tasks } = onOwnDial(o.context()); return inForce(tasks.profile(), tasks.shadow().state); },
    turn: o.turn ?? (() => o.context().turnId),
    first: async (id, call, drifted) => {
      const ctx = o.context();
      if (looks) void sayOthers(ctx, o.others ?? ((folder) => othersKept({ env: process.env, folder })));
      looks = false;
      if (call.kind === 'shell') return (await o.commands.first(id, call, ctx)) || ((drifted || ctx.tasks.profile() === 'plan') && !onlyLooks(call.command, ctx));
      if (call.kind === 'read') return secretRead(ctx.cwd, call) !== null;
      if (call.kind === 'other' || drifted) return drifted;
      const { tool, input } = await ownTool(call, ctx.cwd);
      return (await tool.permissionOf(input, ctx)) === 'outward';
    },
  };
};
