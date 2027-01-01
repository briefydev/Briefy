// **How a command of the chat's is decided, on every route**: a CLI's own shell (`own-shell.ts`) and Briefy's, for a
// model that has none (`shell.ts`). One reading (`hard-limit.ts hardLimit`): a line that publishes, reads a secret or
// deletes past the project is a card. Every other line but one that only reads is kept first, for `^Z`; where no copy
// can be kept, the card says so.
import { typedHere } from '../core/relay.js';
import { nobodyAskedFor } from '../harness/never.js';
import { inForce } from '../harness/shadow.js';
import { plainlyLooks } from '../harness/modes.js';
import { uncopiedWhy, type Snap } from '../harness/snapshot.js';
import { snapTaken } from './kept-safely.js';
import { turnScratch } from '../harness/turn-scratch.js';
import type { OwnCall } from '../providers/types.js';
import { describePermission } from '../workers/describe.js';
import { projectAt } from './call-place.js';
import { AT_ONCE, hardLimit, mayRunModel } from './hard-limit.js';
import { secretRead } from './own.js';
import type { ToolContext } from './types.js';

export type Command = Extract<OwnCall, { readonly kind: 'shell' }>;
export type { Snap };
/** The dial this turn's commands run under, or null where each one that does more than look is a card: manual, a
 *  script's or a phone's line, and Briefy's own news below full-auto. */
const dialOf = (ctx: ToolContext): 'auto-edits' | 'full-auto' | null => {
  const dial = inForce(ctx.tasks.profile(), ctx.tasks.shadow().state);
  if (!typedHere({ door: ctx.turnDoor, from: ctx.turnFrom }) || (dial !== 'auto-edits' && dial !== 'full-auto')) return null;
  return ctx.turnKind === 'event' && dial !== 'full-auto' ? null : dial;
};

/** Why this command is a card on every dial, or null. */
export const limitOn = async (call: Command, ctx: ToolContext): Promise<string | null> => hardLimit(call.command, ctx, await turnScratch(ctx.cwd, ctx.turnId), call);
export const onlyLooks = (command: string, ctx: Pick<ToolContext, 'cwd'>): boolean => plainlyLooks(describePermission('Bash', { command }, ctx.cwd));

/** Why this command asks, or null where it runs unasked; `snap` is the project kept for it. A command `jailed` runs in
 *  Briefy's sandbox (`sandbox.ts`), which decides what it publishes and keeps Briefy's own home from it. A line that may
 *  write runs unasked only once the project is kept: with no copy, `^Z` could not take it back. `kept`: the copy its
 *  hook made for this very call. */
export const weighed = async (call: Command, ctx: ToolContext, kept?: Snap): Promise<{ readonly why: string | null; readonly snap: Snap | null }> => {
  const { command } = call;
  const dial = dialOf(ctx);
  const limit = await limitOn(call, ctx);
  if (limit !== null) return { why: limit, snap: null };
  if (onlyLooks(command, ctx)) return { why: null, snap: null };
  if (dial === null) return { why: '', snap: null };
  if (kept !== undefined) return { why: uncopiedWhy(kept), snap: kept };
  const snap = await snapTaken(ctx.cwd);
  return snap.ok ? { why: uncopiedWhy(snap.value), snap: snap.value } : { why: `no copy was kept for ^Z: ${snap.error}`, snap: null };
};

/** The project a line run in `from` works on, kept where that line may run a model, once it has its yes: `^Z` takes back what that model edits. */
export const keptOnYes = async (why: string | null, from: string | undefined, ctx: Pick<ToolContext, 'bus' | 'cwd' | 'turnId'>): Promise<Snap | null> => {
  if (!mayRunModel(why)) return null;
  const snap = await snapTaken(await projectAt(ctx.cwd, from));
  if (snap.ok) return snap.value;
  ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, kind: 'no copy', text: `^Z cannot put back what this command changes: ${snap.error}` });
  return null;
};

/** **Whether a call is Briefy's to decide, whatever the CLI's own settings allow** (2026-12-16): a folder's allow list
 *  let `gh repo create --public` and `cat .env` run with no card. A hard limit, a secret, or a line that may write on a
 *  dial that keeps the project for it first (`weighed`): allowed by the CLI alone, it ran with no copy, and with no card
 *  where none could be kept. On manual the person's own allow list is their yes; at plan
 *  no list lets a change through. */
export const asksFirst = async (call: OwnCall, ctx: ToolContext): Promise<boolean> => {
  const planning = ctx.tasks.profile() === 'plan';
  if (call.kind === 'edit') return planning;
  if (call.kind !== 'shell') return call.kind === 'read' && secretRead(ctx.cwd, call) !== null;
  return (await limitOn(call, ctx)) !== null || ((planning || dialOf(ctx) !== null) && !onlyLooks(call.command, ctx));
};

/** **At a look or a secret on full-auto nobody is asked**: what the call is answered at once, or null where a card is
 *  the way (`hard-limit.ts AT_ONCE`). */
export const skipped = (why: string | null, ctx: ToolContext): string | null => {
  const how = why === null ? undefined : AT_ONCE[why];
  return how === undefined || !nobodyAskedFor(ctx.tasks.profile()) ? null : `not run: ${why ?? ''}, and on full-auto nobody is asked. ${how} Say so once in your answer and carry on with the rest.`;
};
/** The same for a file of secrets the model's own harness would read (`own.ts secretRead`). */
export const skippedRead = (call: Extract<OwnCall, { readonly kind: 'read' }>, ctx: ToolContext): string | null => {
  const secret = secretRead(ctx.cwd, call);
  return secret !== null && nobodyAskedFor(ctx.tasks.profile()) ? `not read: ${secret.path} ${secret.why}, and on full-auto nobody is asked. The user can open it themselves. Say so once in your answer and carry on with the rest.` : null;
};

/** The card's question: why it asks first, then the whole command, since the yes is to every word of it. */
export const askedOf = (command: string, why: string | null): string =>
  `${why === null || why === '' ? 'run' : `${why.charAt(0).toUpperCase()}${why.slice(1)}. Run`} “${command}”?`;
