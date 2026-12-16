// **How a command of the chat's is decided, on every route** (the owner, 2026-12-15: "end its entire clumsiness"): a CLI's
// own shell (`own-shell.ts`) and Briefy's, for a model that has none (`shell.ts`). One reading (`hard-limit.ts
// hardLimit`): a line that publishes, spends, reads a secret, deletes past the project, or changes the machine is a card.
// A line that may lose a file of the project is kept first, for `^Z`.
import { resolve } from 'node:path';
import { rulesSay } from '../harness/judge.js';
import { inForce } from '../harness/shadow.js';
import { onlyLooks } from '../harness/modes.js';
import { inlineProgram, losesOrReplaces } from '../harness/shell.js';
import { takeSnap } from '../harness/snapshot.js';
import { turnScratch } from '../harness/turn-scratch.js';
import type { OwnCall } from '../providers/types.js';
import { describePermission } from '../workers/describe.js';
import { hardLimit } from './hard-limit.js';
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

/** Why this command asks, or null where it runs unasked; `snap` is the project kept for it. */
export const weighed = async (call: Command, ctx: ToolContext): Promise<{ readonly why: string | null; readonly snap: Snap | null }> => {
  const { command } = call;
  const dial = dialOf(ctx);
  const limit = await hardLimit(command, ctx, await turnScratch(ctx.cwd, ctx.turnId));
  if (limit !== null) return { why: limit, snap: null };
  if (onlyLooks(describePermission('Bash', { command }, ctx.cwd))) return { why: null, snap: null };
  if (dial === null) return { why: '', snap: null };
  const loses = await losesOrReplaces(ctx.cwd, command);
  if (!loses && !inlineProgram(command)) return { why: null, snap: null };
  // What a line left running does later, no copy made now can hold.
  const snap = call.background === true ? null : await takeSnap(ctx.cwd);
  // A program written on the line runs as a script in a file does, kept where it can be; only a line read to lose a file asks.
  return { why: snap === null && loses ? 'it may delete or replace files, and the project could not be kept for ^Z' : null, snap };
};

/** **Whether a call is the person's to answer, whatever the CLI's own settings allow** (2026-12-16): a folder's allow list
 *  let `gh repo create --public` and `cat .env` run with no card. A hard limit, a secret, or their own "ask me first". */
export const asksFirst = async (act: { readonly tool: string; readonly input: unknown }, call: OwnCall, ctx: ToolContext): Promise<boolean> => {
  if (rulesSay(ctx.store, act).kind === 'ask') return true;
  if (call.kind === 'shell') return (await hardLimit(call.command, ctx, await turnScratch(ctx.cwd, ctx.turnId))) !== null;
  return call.kind === 'read' && secretRead(resolve(ctx.cwd, call.path));
};

/** The card's question: the command, and why it asks where there is a reason past the dial. */
export const askedOf = (command: string, why: string | null): string => `run “${command}”?${why === null || why === '' ? '' : ` ${why.charAt(0).toUpperCase()}${why.slice(1)}.`}`;
