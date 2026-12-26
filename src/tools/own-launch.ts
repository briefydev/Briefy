// **The launch the person's own line gets** (`providers/two-sessions.ts`): the CLI's commands run as them, and its own
// permission mode, set from the dial, decides each call. Briefy asks before that check only at a hard limit, a secret and
// an edit no dial lets through; it keeps the project first for `^Z`, and git asks at a push on which it runs its pre-push hook.
import { log } from '../core/log.js';
import { tryCatch, type Result } from '../core/result.js';
import { BORN } from '../workers/owner-mark.js';
import { inForce } from '../harness/shadow.js';
import type { AsYou, OwnCall } from '../providers/types.js';
import { CONFIG_HOOKS_FROM, pastSandbox, type Way } from '../workers/worker-git.js';
import { replacedBy } from './named-push.js';
import { decidedAt, onOwnDial, ownTool, secretRead } from './own.js';
import type { ownCommands } from './own-shell.js';
import { firstWay, othersKept, pushAsks, pushSaid, type Decide, type Push, type Run } from './push-ask.js';
import { pushedSecret } from './push-secrets.js';
import type { ToolContext } from './types.js';
import { onlyLooks } from './weighed.js';

type Launching = { readonly context: () => ToolContext; readonly commands: Pick<ReturnType<typeof ownCommands>, 'first' | 'pushNamed'>; /** The turn running now, asked for alone; the context's where it is not given. */ readonly turn?: (() => string) | undefined; /** How this session's git asks at a push, or why it would at none (`firstWay`). */ readonly asks?: () => Promise<Result<Way, string>>; /** What is said of the other gits on the PATH (`othersKept`). */ readonly others?: (folder: string, way: Way) => Promise<readonly string[]> };

/** `named`: whether a command's own card named this very push. `ask`: null to let it go, else why not. */
type Pushing = { readonly named: (push: Push, replaced: readonly string[]) => Promise<boolean>; readonly ask: (push: Push, replaced: readonly string[], signal?: AbortSignal) => Promise<string | null> };
/** A push as git starts it: what it sends is read for secrets, then it asks, unless a command's own card named it. */
export const pushed = ({ named, ask }: Pushing): Decide => async (push, signal) => {
  const held = await pushedSecret(push);
  if (held !== null) return `not pushed: ${held}`;
  const replaced = await replacedBy(push);
  return await named(push, replaced) ? null : ask(push, replaced, signal);
};
/** What a session with no sandbox starts with: each push put to `decide`, and the mark of every process the daemon starts. */
export const startedAsking = async (decide: Decide, run: Run): ReturnType<AsYou['start']> => {
  const { env, dir, close } = await pushAsks(decide, run);
  return { env: { ...env, [BORN]: '1' }, asksIn: dir, done: () => { void close(); } };
};

/** Said to the user, and to the model, where pushes ask from a hooks folder: what installs hooks finds that folder. */
const FOLDER_ROW = `To install git hooks, run the command yourself: type it with ! before it, or use your own terminal. From this chat such a command may fail on this git. Hooks already installed run as usual. Git ${CONFIG_HOOKS_FROM} or later has no such limit.`;
const FOLDER_TOLD = 'A command that installs git hooks, an npm install whose prepare script does included, may fail from this chat on this git. The user runs it with ! before the line, or in their own terminal. Hooks already installed run as usual.';

/** What was said of the machine's gits, once in the daemon's life: the chat opens a door for each session. */
const toldGits = new Set<string>();
const sayGit = (ctx: ToolContext, kind: string, text: string): void => {
  if (toldGits.has(text)) return;
  toldGits.add(text);
  ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, kind, text });
};
const sayGits = async (ctx: ToolContext, way: Way, others: NonNullable<Launching['others']>): Promise<void> => {
  if (way === 'folder') sayGit(ctx, 'git hooks', FOLDER_ROW);
  const found = await tryCatch(async () => { for (const text of await others(ctx.cwd, way)) sayGit(ctx, 'another git', text); });
  if (!found.ok) log(`the other gits on the PATH could not be read: ${found.error.message}`);
};

/** Whether Briefy asks about a call that is no command: a read of a secret, an edit that is a card on every dial, and all but a read where the dial has `drifted`. */
const asksOf = async (call: Exclude<OwnCall, { readonly kind: 'shell' }>, ctx: ToolContext, { drifted }: { readonly drifted: boolean }): Promise<boolean> => {
  if (call.kind === 'other' || (drifted && call.kind === 'edit')) return drifted;
  const at = await decidedAt(ctx, call);
  if (call.kind === 'read') return secretRead(at.cwd, call) !== null;
  const { tool, input } = await ownTool(call, at.cwd, ctx.cwd);
  return (await tool.permissionOf(input, at)) === 'outward';
};

export const ownLaunch = (o: Launching): AsYou => {
  /** How this session's git asks, until its first call says so: a session can start before a turn has a row for it. */
  let unsaid: Way | null = null;
  return {
    start: async (ownSandbox) => {
      // The chat's CLI runs in the daemon's whole environment.
      const from = { env: process.env, folder: o.context().cwd }, way = await (o.asks ?? (() => firstWay(from)))();
      const asks = pastSandbox(way, way.ok && way.value === 'folder' ? await ownSandbox() : undefined);
      if (!asks.ok) throw new Error(asks.error);
      const started = await startedAsking(pushed({
        named: o.commands.pushNamed,
        ask: async (push, replaced) => (await o.context().ask(`A command this chat runs pushes: ${pushSaid(push, replaced)}. Let it?`, ['y', 'n'], { whole: () => undefined }) === 'y' ? null : 'not pushed: denied by user'),
      }), { ...from, way: asks.value });
      unsaid = asks.value;
      return { ...started, ...(asks.value === 'folder' ? { said: FOLDER_TOLD } : {}) };
    },
    dial: () => { const { tasks } = onOwnDial(o.context()); return inForce(tasks.profile(), tasks.shadow().state); },
    turn: o.turn ?? (() => o.context().turnId),
    first: async (id, call, drifted) => {
      const ctx = o.context();
      if (unsaid !== null) void sayGits(ctx, unsaid, o.others ?? ((folder, way) => othersKept({ env: process.env, folder, way })));
      unsaid = null;
      if (call.kind === 'shell') return (await o.commands.first(id, call, ctx)) || ((drifted || ctx.tasks.profile() === 'plan') && !onlyLooks(call.command, { cwd: call.from ?? ctx.cwd }));
      return asksOf(call, ctx, { drifted });
    },
  };
};
