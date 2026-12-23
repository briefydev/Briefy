// **A command the model's own harness runs** (the owner, 2026-12-15: "end its entire clumsiness"). It was refused with "use
// your shell tool", so the same model had fewer tools here than in its own CLI. Now it runs as that CLI runs it, decided
// as every route's commands are (`weighed.ts`).
import { turnScratch } from '../harness/turn-scratch.js';
import { MAY_STAND, mayStand } from './hard-limit.js';
import { outsideWhy, pushesAsYou, shell } from './shell.js';
import type { Tool, ToolContext } from './types.js';
import { askedOf, weighed, type Command, type Snap } from './weighed.js';

/** Read by the model beside the answer of a command the project was kept before: it told a user a deleted file was gone. */
export const KEPT_SAID = 'Briefy kept the project as it was before this command: ^Z puts back what it deleted or changed.';

/** How a command is decided: the tool the dial reads, why it asks where it does, and the project kept before it where
 *  it may lose a file. */
export type Native = { readonly tool: Tool; readonly input: unknown; readonly snap: Snap | null; readonly why: string | null; /** What it is started with where it runs as the person: its pushes decided as git starts them. */ readonly asYou: () => ReturnType<typeof pushesAsYou> };

/** **What an "always" on the card of a line outside the sandbox covers**: that exact line, in this project. None is
 *  offered on what the person always decides: a publish, a secret, a file deleted, or a change ^Z could not take back. */
const alwaysFor = async (call: Command, why: string | null, ctx: ToolContext): Promise<string | null> =>
  call.outside !== true || (why !== null && why !== '' && !MAY_STAND.has(why)) || !(await mayStand(call.command, ctx, await turnScratch(ctx.cwd, ctx.turnId))) ? null : `outside the sandbox: ${call.command}`;

export const nativeCommand = async (call: Command, ctx: ToolContext): Promise<Native> => {
  const { outside, jailed, ...line } = call;
  const read = await weighed(outside === true || jailed !== true ? line : { ...line, jailed }, ctx), { snap } = read;
  // Outside the sandbox it runs as the person, so it asks on every dial, as the chat's own shell does.
  const why = outside === true ? outsideWhy(read.why) : read.why;
  const always = await alwaysFor(call, read.why, ctx);
  return { asYou: () => pushesAsYou(call.command, read.why, ctx), tool: { ...shell, alwaysOf: () => always, permission: why === null ? 'read' : 'outward', permissionOf: () => (why === null ? 'read' : 'outward'), askedOf: () => askedOf(call.command, why) }, input: { command: call.command }, snap, why };
};
