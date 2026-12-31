// **A command the model's own harness runs**: refused, the same model would have fewer tools here than in its own CLI.
// It runs as that CLI runs it, decided as every route's commands are (`weighed.ts`).
import { commandPlain } from '../workers/plain-card.js';
import { tryCatch } from '../core/result.js';
import { taken } from '../core/taken.js';
import { settleSnap } from '../harness/snapshot.js';
import type { HarnessAsk } from '../providers/types.js';
import { projectAt, sameProject } from './call-place.js';
import { askedElsewhere, type OwnDecided } from './own.js';
import { shell } from './shell.js';
import type { ToolContext } from './types.js';
import { takeSnap } from '../harness/snapshot.js';
import { namesOf } from '../core/snap-kept.js';
import { coversPushes } from './hard-limit.js';
import { forcedSaid, mayLast, pushNamed, spends, type Named } from './named-push.js';
import type { Push } from './push-ask.js';
import { askedOf, keptOnYes, limitOn, onlyLooks, skipped, weighed, type Command, type Snap } from './weighed.js';

/** How a command is decided: the tool the dial reads, why it asks where it does, and the project kept before it where
 *  it may lose a file. */
type Native = OwnDecided & { readonly snap: Snap | null; readonly why: string | null; /** The push it names, read before its card, so a yes is to the commits the card said. */ readonly push: Named | null };

/** What an "always" for a command covers: its exact words, in the chat's project and its worktrees; run in any other folder, there alone. None where it asks on every dial (`limit`), or where a yes to it may not last. */
const coversOf = async ({ command, from }: Command, { cwd }: ToolContext, limit: string | null): Promise<string | null> => {
  if (limit !== null || !mayLast(command)) return null;
  return from === undefined || (await sameProject(cwd, from)) ? command : `in ${from}: ${command}`;
};

const nativeCommand = async (call: Command, ctx: ToolContext, kept: Snap | undefined): Promise<Native> => {
  // In the person's own launch the project was kept as the call came (`first`), and what is asked is theirs to answer.
  const limit = call.asYou === true ? await limitOn(call, ctx) : null;
  const { why, snap } = call.asYou === true ? { why: limit ?? askedElsewhere(ctx, 'other'), snap: null } : await weighed(call, ctx, kept);
  const push = call.asYou === true && coversPushes(why) ? await pushNamed(call.command, call.from ?? ctx.cwd) : null, said = push === null ? why : `${why ?? ''}${forcedSaid(push)}`;
  return { tool: { ...shell, permission: why === null ? 'read' : 'outward', permissionOf: () => (why === null ? 'read' : 'outward'), askedOf: () => askedOf(call.command, said), plainFor: () => commandPlain(call) }, input: { command: call.command }, covers: await coversOf(call, ctx, limit), snap, why, push };
};

/** Read by the model beside the answer of a command the project was kept before: it told a user a deleted file was gone. */
const KEPT_SAID = 'Briefy kept the project as it was before this command: ^Z puts back what it deleted or changed.';

type Commands = {
  /** null: the command may run. Else why not, in the words the model reads back. */
  readonly permit: (call: Command, ctx: ToolContext, o: { readonly callId: string | undefined; readonly asked: HarnessAsk }) => Promise<string | null>;
  /** Whether Briefy asks before the CLI's own check sees this command (`own-launch.ts`). One it does not ask about, and
   *  that may write, has the project kept first; where no copy can be, that is said once and the check still decides. */
  readonly first: (id: string, call: Command, ctx: ToolContext) => Promise<boolean>;
  /** Whether the push git starts now, and what it replaces, is the very one a command's yes was given to (`named-push.ts`).
   *  Spent by asking. */
  readonly pushNamed: (push: Push, replaced: readonly string[]) => Promise<boolean>;
  /** What the model is told of the copy kept before this command, or null where there is none. */
  readonly kept: (id: string) => string | null;
  /** The command's answer came back: what it changed is what `^Z` puts back. */
  readonly settle: (id: string, turn: Parameters<typeof settleSnap>[2]) => void;
  /** A call of `turnId` began: a yes given in any other turn went with its command, answered or stopped. */
  readonly began: (turnId: string) => void;
};

/** A harness's own commands, put to `decide`, each with the project kept before it where it may lose a file. */
export const ownCommands = (decide: (d: OwnDecided, ctx: ToolContext, asked: HarnessAsk) => Promise<string | null>): Commands => {
  const snaps = new Map<string, { readonly snap: Snap; readonly command: string }>();
  /** The push each command in hand was given a yes for, and in which turn, by the command's call. */
  const named = new Map<string, Named & { readonly turnId: string }>(), unkept = new Set<string>();
  /** The copy made for this very call before its CLI asked about it. */
  const keptFor = (id: string | undefined, { command }: Command): Snap | undefined => {
    const held = id === undefined ? undefined : snaps.get(id);
    return held?.command === command ? held.snap : undefined;
  };
  return {
    first: async (id, call, ctx) => {
      if ((await limitOn(call, ctx)) !== null) return true;
      if (onlyLooks(call.command, { cwd: call.from ?? ctx.cwd })) return false;
      const snap = await takeSnap(await projectAt(ctx.cwd, call.from));
      if (snap.ok) snaps.set(id, { snap: snap.value, command: call.command });
      const text = snap.ok ? (snap.value.unkept.length === 0 ? null : `^Z cannot put back ${namesOf(snap.value.unkept)} here: no copy was kept.`) : `^Z cannot put back what this chat’s commands change here: ${snap.error}. the CLI’s own check still decides each one.`;
      if (text !== null && !unkept.has(text)) {
        unkept.add(text);
        ctx.bus.emit({ type: 'turn.unmodeled', turnId: ctx.turnId, kind: 'no copy', text });
      }
      return false;
    },
    pushNamed: (push, replaced) => spends(named, push, replaced),
    permit: async (call, ctx, { callId, asked }) => {
      const { tool, input, covers, snap, why, push } = await nativeCommand(call, ctx, keptFor(callId, call));
      const refused = (asked.person ? null : skipped(why, ctx)) ?? await decide({ tool, input, covers }, ctx, asked);
      const copy = refused === null ? snap ?? await keptOnYes(why, call.from, ctx) : null;
      if (copy !== null && callId !== undefined) snaps.set(callId, { snap: copy, command: call.command });
      if (refused === null && push !== null && callId !== undefined) named.set(callId, { ...push, turnId: ctx.turnId });
      return refused;
    },
    began: (turnId) => { for (const [id, given] of named) if (given.turnId !== turnId) named.delete(id); },
    kept: (id) => (snaps.has(id) ? KEPT_SAID : null),
    settle: (id, turn) => {
      named.delete(id);
      const kept = taken(snaps, id);
      if (kept !== undefined) void tryCatch(() => settleSnap(kept.snap, kept.command, turn));
    },
  };
};
