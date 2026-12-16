// **A command the model's own harness runs** (the owner, 2026-12-15: "end its entire clumsiness"). It was refused with "use
// your shell tool", so the same model had fewer tools here than in its own CLI. Now it runs as that CLI runs it, decided
// as every route's commands are (`weighed.ts`).
import { shell } from './shell.js';
import type { Tool, ToolContext } from './types.js';
import { askedOf, weighed, type Command, type Snap } from './weighed.js';

/** How a command is decided: the tool the dial reads, why it asks where it does, and the project kept before it where
 *  it may lose a file. */
export type Native = { readonly tool: Tool; readonly input: unknown; readonly snap: Snap | null; readonly why: string | null };

export const nativeCommand = async (call: Command, ctx: ToolContext): Promise<Native> => {
  const { why, snap } = await weighed(call, ctx);
  return { tool: { ...shell, permission: why === null ? 'read' : 'outward', permissionOf: () => (why === null ? 'read' : 'outward'), askedOf: () => askedOf(call.command, why) }, input: { command: call.command }, snap, why };
};
