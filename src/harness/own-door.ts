// **The door the model's own harness reaches Briefy through** (task row 99). The chat's model runs inside its maker's
// harness, which reads, edits and runs commands itself. Every such call still passes here: the dial decides whether it
// may run, with the cards Briefy's own tools raise (`askingPermits`), the never-rules bind first, the chat pane shows it
// as one of Briefy's own rows, and a file the chat changes is kept as it was, so `^Z` puts it back (`core/undo.ts`).
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { putEach } from '../core/undo.js';
import type { OwnCall, OwnDoor } from '../providers/types.js';
import { editMakes, inFolder, ownRefusal, ownTool, ruled, scratchFor } from '../tools/own.js';
import { nativeCommand } from '../tools/own-shell.js';
import { asksFirst, type Snap } from '../tools/weighed.js';
import type { ToolContext } from '../tools/types.js';
import { forCall, type Permits } from './dispatch.js';
import { editMeasured } from './made-here.js';
import { neverRules } from './never.js';
import { EDITS, settleSnap } from './snapshot.js';
import { turnMade } from './turn-scratch.js';

const editsDir = (): string => join(paths.home, EDITS);

/** A file this large is not kept: `^Z` says it cannot put it back, rather than copying a build artefact on every edit. */
const KEEP_BYTES = 5_000_000;

export type Copy = { readonly path: string; readonly id: string; readonly kept: string | null };
/** A call between `seen` and `said`: when it started, its name as shown, and the copy an edit made. */
type Open = { readonly at: number; readonly name: string; readonly turnId: string; readonly copy: Copy | null };

/** The file as it is now, kept under a fresh name — `kept` null where there is no file yet, which `^Z` undoes by
 *  removing what the edit made. Undefined where it cannot be kept (too large, unreadable): no `^Z` for that one. */
export const keepNow = (path: string): Copy | undefined => {
  const id = randomUUID();
  if (!existsSync(path)) return { path, id, kept: null };
  const size = attempt(() => statSync(path).size);
  if (!size.ok || size.value > KEEP_BYTES) return undefined;
  const kept = join(editsDir(), id);
  const copied = attempt(() => {
    mkdirSync(editsDir(), { recursive: true });
    copyFileSync(path, kept);
  });
  return copied.ok ? { path, id, kept } : undefined;
};

/** Read by the model beside the answer of a command the project was kept before: it told a user a deleted file was gone. */
const KEPT_SAID = 'Briefy kept the project as it was before this command: ^Z puts back what it deleted or changed.';

export type OwnDoorOptions = { readonly permits: Permits; readonly context: () => ToolContext };

export const createOwnDoor = (o: OwnDoorOptions): OwnDoor => {
  const open = new Map<string, Open>();
  /** The temp folders this session's edits made: the chat's own scratch (`tools/own.ts scratchFor`). */
  const scratch = new Set<string>();
  /** The files this turn has kept already: a turn's second edit of a file keeps nothing, so `^Z` goes back to
   *  before the turn's first. */
  const keptIn = new Map<string, Set<string>>();
  const copyFor = (turnId: string, call: OwnCall, cwd: string): Copy | null => {
    if (call.kind !== 'edit') return null;
    const path = resolve(cwd, call.path);
    const turn = keptIn.get(turnId) ?? new Set<string>();
    keptIn.clear();
    keptIn.set(turnId, turn);
    if (turn.has(path)) return null;
    const copy = keepNow(path);
    if (copy === undefined) return null;
    turn.add(path);
    return copy;
  };
  /** The edits whose answers have not been measured yet: the file, and whether the edit made it. */
  const edits = new Map<string, { readonly path: string; readonly made: boolean; readonly turnId: string }>();
  /** **Each edit's measured line, kept for its row** (the 17-job matrix, 2026-11-30: a tightened chapter and a notes file
   *  came back measured to the model alone, and their rows and the record said only `+24 −24`). The CLI's hook measures
   *  before the answer comes back (the provider's measured hook), so the answer carries it. */
  const lines = new Map<string, string>();
  /** The project kept before a command that may lose a file, until its answer comes back (`tools/own-shell.ts`). */
  const snaps = new Map<string, { readonly snap: Snap; readonly command: string }>();
  const dialled = async ({ tool, input }: ReturnType<typeof ownTool>, ctx: ToolContext): Promise<string | null> => {
    const decision = await o.permits(tool, input, ctx);
    return decision === 'allow' ? null : decision.refused;
  };
  const command = async (call: Extract<OwnCall, { readonly kind: 'shell' }>, ctx: ToolContext, callId: string | undefined): Promise<string | null> => {
    const { tool, input, snap } = await nativeCommand(call, ctx);
    const refused = await dialled({ tool, input }, ctx);
    if (refused === null && snap !== null && callId !== undefined) snaps.set(callId, { snap, command: call.command });
    return refused;
  };
  const edited = async (call: Extract<OwnCall, { readonly kind: 'edit' }>, ctx: ToolContext): Promise<string | null> => {
    // The turn's own: its folder, and what its shell lines made (`turn-scratch.ts`), shared both ways.
    const turn = ctx.turnKind === 'event' ? new Set<string>() : turnMade(ctx.cwd, ctx.turnId);
    const at = resolve(ctx.cwd, call.path);
    const top = inFolder(ctx.cwd, call.path) ? null : await scratchFor(at, new Set([...scratch, ...turn]));
    const makes = top === null ? null : await editMakes(at);
    const refused = await dialled(ruled(ownTool(call, ctx.cwd, { scratch: top !== null }), call, ctx), ctx);
    // What this edit makes is the session's and the turn's own: never the folder it lies in.
    if (refused === null && makes !== null) { scratch.add(makes); turn.add(makes); }
    return refused;
  };
  return {
    measured: async (id) => {
      if (snaps.has(id)) return KEPT_SAID;
      const edit = edits.get(id);
      edits.delete(id);
      const line = edit === undefined ? null : await editMeasured({ ...o.context(), turnId: edit.turnId }, edit);
      if (line !== null) lines.set(id, line);
      return line;
    },
    permit: async (call, _signal, callId) => {
      const ctx = callId === undefined ? o.context() : forCall(o.context(), callId);
      if (call.kind === 'shell') return ownRefusal(call, { remote: ctx.turnDoor === 'remote' }) ?? command(call, ctx, callId);
      return call.kind === 'edit' ? edited(call, ctx) : dialled(ruled(ownTool(call, ctx.cwd), call, ctx), ctx);
    },
    asks: async (tool, input, call) => !tool.startsWith('mcp__briefy__') && asksFirst({ tool, input }, call, o.context()),
    forbid: (tool, input, call) => {
      // Briefy's own tools meet the rules where every route's calls of them arrive (`dispatch.ts`).
      if (tool.startsWith('mcp__briefy__')) return null;
      const ctx = o.context();
      return (call === undefined ? null : ownRefusal(call, { remote: ctx.turnDoor === 'remote' })) ?? neverRules(ctx.store)(tool, input);
    },
    seen: (id, call, shown) => {
      const ctx = o.context();
      // Turns run one at a time (`front-lane.ts`): a call of an earlier turn that never heard its answer (the turn
      // stopped first) is over. Its copy, if it made one, goes with the week's sweep.
      for (const [was, left] of open) if (left.turnId !== ctx.turnId) open.delete(was);
      for (const [was, left] of edits) if (left.turnId !== ctx.turnId) edits.delete(was);
      for (const was of lines.keys()) if (!open.has(was)) lines.delete(was);
      const copy = copyFor(ctx.turnId, call, ctx.cwd);
      open.set(id, { at: performance.now(), name: shown.name, turnId: ctx.turnId, copy });
      if (call.kind === 'edit') edits.set(id, { path: resolve(ctx.cwd, call.path), made: copy?.kept === null, turnId: ctx.turnId });
      ctx.bus.emit({ type: 'tool.called', turnId: ctx.turnId, callId: id, name: shown.name, input: shown.input });
    },
    said: (id, output, failed) => {
      const call = open.get(id);
      if (call === undefined) return;
      open.delete(id);
      const ctx = o.context();
      const line = lines.get(id);
      lines.delete(id);
      const kept = snaps.get(id);
      snaps.delete(id);
      if (kept !== undefined) void tryCatch(() => settleSnap(kept.snap, kept.command, ctx.bus, call.turnId));
      ctx.bus.emit({ type: 'tool.result', turnId: call.turnId, callId: id, name: call.name, output: failed ? { error: output } : withMade(output, line), ms: performance.now() - call.at });
      const { copy } = call;
      if (copy === null) return;
      if (failed) {
        keptIn.get(call.turnId)?.delete(copy.path);
        if (copy.kept !== null) rmSync(copy.kept, { force: true });
        return;
      }
      ctx.bus.emit({ type: 'chat.edited', turnId: call.turnId, run: ctx.run, path: copy.path, id: copy.id, kept: copy.kept });
    },
  };
};

/** An answer with its measured line: beside its counts (`made`), or under its words. */
const withMade = (output: unknown, line: string | undefined): unknown => {
  if (line === undefined) return output;
  if (typeof output === 'string') return `${output}\n${line}`;
  return typeof output === 'object' && output !== null && !Array.isArray(output) ? { ...output, made: line } : output;
};

const putParams = z.object({ path: z.string(), id: z.string(), kept: z.string().nullable() });

/** **`^Z` on a file the chat changed** (`core/undo.ts`): the copy put back, or the file the chat made removed — and
 *  said, so the next `^Z` reaches the change before it. A copy is only ever one of Briefy's own. */
const putOne = (params: unknown, bus: EventBus): Result<string, string> => {
  const p = putParams.safeParse(params);
  if (!p.success) return err('chat.unedit needs {path, id, kept}');
  const { path, id, kept } = p.data;
  if (kept !== null && !kept.startsWith(`${editsDir()}${sep}`)) return err('that copy is not one Briefy kept');
  if (kept !== null && !existsSync(kept)) return err(`the copy of ${path} is gone, so it cannot be put back`);
  const done = attempt(() => {
    if (kept !== null) copyFileSync(kept, path);
    rmSync(kept ?? path, { force: true });
  });
  if (!done.ok) return err(`${path} was not put back: ${done.error.message}`);
  bus.emit({ type: 'chat.unedited', path, id });
  return ok(path);
};
/** A turn's files go back together, each through the one above (`core/undo.ts putEach`). */
export const putBack = (params: unknown, bus: EventBus): Result<string, string> => putEach(params, (file) => putOne(file, bus));
