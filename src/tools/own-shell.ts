// **A command the model's own harness runs** (the owner, 2026-12-15: "end its entire clumsiness"). It was refused with "use
// your shell tool", so the same model had fewer tools here than in its own CLI. Now it runs as that CLI runs it, decided
// as every route's commands are (`weighed.ts`).
import type { EventBus } from '../core/events.js';
import { tryCatch } from '../core/result.js';
import { taken } from '../core/taken.js';
import { settleSnap } from '../harness/snapshot.js';
import type { HarnessAsk } from '../providers/types.js';
import type { OwnDecided } from './own.js';
import { shell } from './shell.js';
import type { ToolContext } from './types.js';
import { askedOf, skipped, weighed, type Command, type Snap } from './weighed.js';

/** How a command is decided: the tool the dial reads, why it asks where it does, and the project kept before it where
 *  it may lose a file. */
type Native = OwnDecided & { readonly snap: Snap | null; readonly why: string | null };

const nativeCommand = async (call: Command, ctx: ToolContext): Promise<Native> => {
  const { why, snap } = await weighed(call, ctx);
  return { tool: { ...shell, permission: why === null ? 'read' : 'outward', permissionOf: () => (why === null ? 'read' : 'outward'), askedOf: () => askedOf(call.command, why) }, input: { command: call.command }, snap, why };
};

/** Read by the model beside the answer of a command the project was kept before: it told a user a deleted file was gone. */
const KEPT_SAID = 'Briefy kept the project as it was before this command: ^Z puts back what it deleted or changed.';

type Commands = {
  /** null: the command may run. Else why not, in the words the model reads back. */
  readonly permit: (call: Command, ctx: ToolContext, o: { readonly callId: string | undefined; readonly asked: HarnessAsk }) => Promise<string | null>;
  /** What the model is told of the copy kept before this command, or null where there is none. */
  readonly kept: (id: string) => string | null;
  /** The command's answer came back: what it changed is what `^Z` puts back. */
  readonly settle: (id: string, turn: { readonly bus: EventBus; readonly turnId: string }) => void;
};

/** A harness's own commands, put to `decide`, each with the project kept before it where it may lose a file. */
export const ownCommands = (decide: (d: OwnDecided, ctx: ToolContext, asked: HarnessAsk) => Promise<string | null>): Commands => {
  const snaps = new Map<string, { readonly snap: Snap; readonly command: string }>();
  return {
    permit: async (call, ctx, { callId, asked }) => {
      const { tool, input, snap, why } = await nativeCommand(call, ctx);
      const refused = (asked.person ? null : skipped(why, ctx)) ?? await decide({ tool, input }, ctx, asked);
      if (refused === null && snap !== null && callId !== undefined) snaps.set(callId, { snap, command: call.command });
      return refused;
    },
    kept: (id) => (snaps.has(id) ? KEPT_SAID : null),
    settle: (id, { bus, turnId }) => {
      const kept = taken(snaps, id);
      if (kept !== undefined) void tryCatch(() => settleSnap(kept.snap, kept.command, bus, turnId));
    },
  };
};
