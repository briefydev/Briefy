// **How a command of the chat's is decided, on every route** (the owner, 2026-12-15: "end its entire clumsiness"): a CLI's
// own shell (`own-shell.ts`) and Briefy's, for a model that has none (`shell.ts`). One reading (`hard-limit.ts
// hardLimit`): a line that publishes, spends, reads a secret, deletes past the project, or changes the machine is a card.
// A line that may lose a file of the project is kept first, for `^Z`.
import { inForce } from '../harness/shadow.js';
import { onlyLooks } from '../harness/modes.js';
import { inlineProgram, losesOrReplaces } from '../harness/shell.js';
import { takeSnap } from '../harness/snapshot.js';
import { turnScratch } from '../harness/turn-scratch.js';
import type { OwnCall } from '../providers/types.js';
import { describePermission } from '../workers/describe.js';
import { hardLimit } from './hard-limit.js';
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

/** Why this command asks, or null where it runs unasked; `snap` is the project kept for it. */
export const weighed = async (call: Command, ctx: ToolContext): Promise<{ readonly why: string | null; readonly snap: Snap | null }> => {
  const { command } = call;
  const dial = dialOf(ctx);
  const limit = await hardLimit(command, ctx, await turnScratch(ctx.cwd, ctx.turnId));
  if (limit !== null) return { why: limit, snap: null };
  if (onlyLooks(describePermission('Bash', { command }, ctx.cwd))) return { why: null, snap: null };
  if (dial === null) return { why: '', snap: null };
  if (!inlineProgram(command) && !(await losesOrReplaces(ctx.cwd, command))) return { why: null, snap: null };
  // What a line left running does later, no copy made now can hold.
  const snap = call.background === true ? null : await takeSnap(ctx.cwd);
  return { why: snap === null ? 'it may delete or replace files, and the project could not be kept for ^Z' : null, snap };
};

/** The card's question: the command, and why it asks where there is a reason past the dial. */
export const askedOf = (command: string, why: string | null): string => `run “${command}”?${why === null || why === '' ? '' : ` ${why.charAt(0).toUpperCase()}${why.slice(1)}.`}`;
