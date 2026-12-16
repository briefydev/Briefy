// **How a command of the chat's is decided, on every route** (the owner, 2026-12-15: "end its entire clumsiness"): a CLI's
// own shell (`own-shell.ts`) and Briefy's, for a model that has none (`shell.ts`). One reading (`hard-limit.ts
// hardLimit`): a line that publishes, spends, reads a secret or deletes past the project is a card. At a secret on
// full-auto nobody is asked: the step is skipped and said (`skipped`).
// A line that may lose a file of the project is kept first, for `^Z`, where it can be.
import { resolve } from 'node:path';
import { rulesSay } from '../harness/judge.js';
import { nobodyAskedFor } from '../harness/never.js';
import { inForce } from '../harness/shadow.js';
import { onlyLooks } from '../harness/modes.js';
import { inlineProgram, losesOrReplaces } from '../harness/shell.js';
import { takeSnap } from '../harness/snapshot.js';
import { turnScratch } from '../harness/turn-scratch.js';
import type { OwnCall } from '../providers/types.js';
import { describePermission } from '../workers/describe.js';
import { AT_ONCE, hardLimit } from './hard-limit.js';
import { secretRead } from './own.js';
import type { ToolContext } from './types.js';

export type Command = Extract<OwnCall, { readonly kind: 'shell' }>;
export type Snap = NonNullable<Awaited<ReturnType<typeof takeSnap>>>;
/** The dial this turn's commands run under, or null where each one that does more than look is a card: manual, a
 *  script's or a phone's line, and Briefy's own news below full-auto. */
const dialOf = (ctx: ToolContext): 'auto-edits' | 'full-auto' | null => {
  const dial = inForce(ctx.tasks.profile(), ctx.tasks.shadow().state);
  if (ctx.turnDoor === 'remote' || ctx.turnFrom !== undefined || (dial !== 'auto-edits' && dial !== 'full-auto')) return null;
  return ctx.turnKind === 'event' && dial !== 'full-auto' ? null : dial;
};

/** Why this command asks, or null where it runs unasked; `snap` is the project kept for it. `walled`: it runs with
 *  Briefy's own home read-only (`jail.ts ownHomeWall`), so naming that home asks nothing. */
export const weighed = async (call: Command, ctx: ToolContext, walled = false): Promise<{ readonly why: string | null; readonly snap: Snap | null }> => {
  const { command } = call;
  const dial = dialOf(ctx);
  const limit = await hardLimit(command, ctx, await turnScratch(ctx.cwd, ctx.turnId), walled);
  if (limit !== null) return { why: limit, snap: null };
  if (onlyLooks(describePermission('Bash', { command }, ctx.cwd))) return { why: null, snap: null };
  if (dial === null) return { why: '', snap: null };
  if (!(await losesOrReplaces(ctx.cwd, command)) && !inlineProgram(command)) return { why: null, snap: null };
  // What a line left running does later, no copy made now can hold.
  const snap = call.background === true ? null : await takeSnap(ctx.cwd);
  return { why: null, snap };
};

/** **Whether a call is the person's to answer, whatever the CLI's own settings allow** (2026-12-16): a folder's allow list
 *  let `gh repo create --public` and `cat .env` run with no card. A hard limit, a secret, or their own "ask me first". */
export const asksFirst = async (act: { readonly tool: string; readonly input: unknown }, call: OwnCall, ctx: ToolContext): Promise<boolean> => {
  if (rulesSay(ctx.store, act).kind === 'ask') return true;
  if (call.kind === 'shell') return (await hardLimit(call.command, ctx, await turnScratch(ctx.cwd, ctx.turnId))) !== null;
  return call.kind === 'read' && secretRead(resolve(ctx.cwd, call.path));
};

/** **At a look or a secret on full-auto nobody is asked** (the owner, 2026-12-16: "skip that step, say so once, carry
 *  on. Never sit waiting"): what the call is answered at once, or null where a card is the way — below full-auto, or
 *  any other reason (`hard-limit.ts AT_ONCE`). A line the person types themselves runs. */
export const skipped = (why: string | null, ctx: ToolContext): string | null => {
  const how = why === null ? undefined : AT_ONCE[why];
  return how === undefined || nobodyAskedFor(ctx.store, ctx.repo, ctx.tasks.profile()) === null ? null : `not run: ${why ?? ''}, and on full-auto nobody is asked. ${how} Say so once in your answer and carry on with the rest.`;
};
/** The same for a file of secrets the model's own harness would read (`own.ts secretRead`). */
export const skippedRead = (path: string, ctx: ToolContext): string | null =>
  secretRead(resolve(ctx.cwd, path)) && nobodyAskedFor(ctx.store, ctx.repo, ctx.tasks.profile()) !== null ? `not read: ${path} holds secrets, and on full-auto nobody is asked. The user can open it themselves. Say so once in your answer and carry on with the rest.` : null;

/** How much of a command its card shows: the whole of it stands on the call's own row. */
const SHOWN_CHARS = 160;
/** The card's question: why it asks first, where there is a reason past the dial, then the command, shortened — a long
 *  command filled the card and cut its reason off (the owner, 2026-12-16). */
export const askedOf = (command: string, why: string | null): string =>
  `${why === null || why === '' ? 'run' : `${why.charAt(0).toUpperCase()}${why.slice(1)}. Run`} “${command.length <= SHOWN_CHARS ? command : `${command.slice(0, SHOWN_CHARS)}…`}”?`;
