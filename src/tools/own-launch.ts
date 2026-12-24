// **The launch the person's own line gets** (`providers/two-sessions.ts`): the CLI's commands run as them, and its own
// permission mode, set from the dial, decides each call. Briefy asks before that check only at a hard limit, a secret and
// an edit no dial lets through; it keeps the project first for `^Z`, and git asks at every push of the session.
import { BORN } from '../workers/owner-mark.js';
import { inForce } from '../harness/shadow.js';
import type { AsYou } from '../providers/types.js';
import { replacedBy } from './named-push.js';
import { ownTool, secretRead } from './own.js';
import type { ownCommands } from './own-shell.js';
import { NO_PUSH_SIGNAL, pushAsks, pushSaid, runsConfigHooks, type Push } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import type { ToolContext } from './types.js';
import { onlyLooks } from './weighed.js';

type Launching = { readonly context: () => ToolContext; readonly commands: Pick<ReturnType<typeof ownCommands>, 'first' | 'pushNamed'>; /** The turn running now, asked for alone; the context's where it is not given. */ readonly turn?: (() => string) | undefined; /** Whether this git asks at a push (`runsConfigHooks`). */ readonly asks?: (git: string) => Promise<boolean> };

/** A push as git starts it: what it sends is read for secrets, then it asks, unless a command's own card named this very push. */
const pushed = ({ context, commands }: Launching) => async (push: Push): Promise<string | null> => {
  const held = await pushedSecret(push);
  if (held !== null) return `not pushed: ${held}`;
  const replaced = await replacedBy(push);
  if (await commands.pushNamed(push, replaced)) return null;
  return await context().ask(`A command this chat runs pushes: ${pushSaid(push, replaced)}. Let it?`, ['y', 'n']) === 'y' ? null : 'not pushed: denied by user';
};

export const ownLaunch = (o: Launching): AsYou => ({
  start: async () => {
    if (!(await (o.asks ?? runsConfigHooks)('git'))) throw new Error(NO_PUSH_SIGNAL);
    const { env, close } = await pushAsks(pushed(o));
    // Marked as every process the daemon starts: what it runs is known as Briefy's while it carries the mark.
    return { env: { ...env, [BORN]: '1' }, done: () => { void close(); } };
  },
  dial: () => { const { tasks } = o.context(); return inForce(tasks.profile(), tasks.shadow().state); },
  turn: o.turn ?? (() => o.context().turnId),
  first: async (id, call, drifted) => {
    const ctx = o.context();
    if (call.kind === 'shell') return (await o.commands.first(id, call, ctx)) || ((drifted || ctx.tasks.profile() === 'plan') && !onlyLooks(call.command, ctx));
    if (call.kind === 'read') return secretRead(ctx.cwd, call);
    if (call.kind === 'other' || drifted) return drifted;
    const { tool, input } = await ownTool(call, ctx.cwd);
    return (await tool.permissionOf(input, ctx)) === 'outward';
  },
});
