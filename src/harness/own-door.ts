// **The door the model's own harness reaches Briefy through** (task row 99). The chat's model runs inside its maker's
// harness, which reads, edits and runs commands itself. Every such call still passes here: the dial decides whether it
// may run, with the cards Briefy's own tools raise (`askingPermits`), the never-rules bind first, the chat pane shows it
// as one of Briefy's own rows, and a file the chat changes is kept as it was, so `^Z` puts it back (`core/undo.ts`).
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { taken } from '../core/taken.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { putEach } from '../core/undo.js';
import { picturesApart } from '../providers/tool-pictures.js';
import type { HarnessAsk, Launch, OwnCall, OwnDoor } from '../providers/types.js';
import { alwaysYours, askedBy, askedElsewhere, decidedAt, ownRefusal, ownTool, sessionTurn, type OwnDecided } from '../tools/own.js';
import { ownLaunch } from '../tools/own-launch.js';
import { askPerson, askPlan } from '../tools/ask_user.js';
import { heldInPlan, plannedTurn } from '../tools/planning.js';
import { saidAsYou } from '../tools/as-you.js';
import { passedOn } from '../tools/whole-answer.js';
import { ownCommands } from '../tools/own-shell.js';
import { asksFirst, skippedRead } from '../tools/weighed.js';
import { sessionSandbox } from '../tools/sandbox.js';
import { harnessCards } from '../tools/site-cards.js';
import { keptUnder, type ToolContext } from '../tools/types.js';
import { carded, forCall, personTyped, PLANNED, type Permits } from './dispatch.js';
import { editMeasured } from './made-here.js';
import { editsDir } from '../core/snap-kept.js';

/** A file this large is not kept: `^Z` says it cannot put it back, rather than copying a build artefact on every edit. */
const KEEP_BYTES = 5_000_000;

export type Copy = { readonly path: string; readonly id: string; readonly kept: string | null };
/** A call between `seen` and `said`: when it started, its name as shown, and the copy an edit made. */
type Open = { readonly at: number; readonly name: string; readonly turnId: string; /** The turn its copy is kept under (`keptUnder`). */ readonly kept: string; readonly copy: Copy | null; readonly asYou: true | undefined };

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

/** Whether the turn is a line the person typed at this machine, while that line stands. */
const onTypedLine = (ctx: ToolContext): boolean => personTyped(ctx) && (ctx.turnLine ?? '') !== '';
/** Whose turn a call is on. The line is spent as its turn ends: a turn the CLI starts itself after it is nobody's, but in
 *  the person's own session, which takes no turn of anyone else's. */
const onTurn = (ctx: ToolContext): Parameters<typeof ownRefusal>[1] =>
  ({ remote: ctx.turnDoor === 'remote', theirs: (ctx.asYou === true && ctx.turnDoor !== 'remote') || onTypedLine(ctx) });

export const createOwnDoor = (o: { readonly permits: Permits; readonly context: (launch?: Launch) => ToolContext; readonly turn?: () => string }): OwnDoor => {
  const open = new Map<string, Open>();
  /** The files this turn has kept already: `^Z` goes back to before the turn's first edit of each. */
  const keptIn = new Map<string, Set<string>>();
  const copyFor = (turnId: string, call: OwnCall, cwd: string): Copy | null => {
    if (call.kind !== 'edit') return null;
    const path = resolve(cwd, call.path);
    const turn = keptIn.get(turnId) ?? new Set<string>();
    keptIn.clear();
    keptIn.set(turnId, turn);
    if (turn.has(path)) return null;
    const copy = keepNow(path) ?? null;
    if (copy !== null) turn.add(path);
    return copy;
  };
  const cards = harnessCards(o.context);
  /** The edits whose answers have not been measured yet: the file, and whether the edit made it. */
  const edits = new Map<string, { readonly path: string; readonly made: boolean; readonly turnId: string }>();
  /** Each edit's measured line, kept for its row: the CLI's hook measures before the answer comes back. */
  const lines = new Map<string, string>();
  /** The dial's answer, or the person's on a card where the harness hands them the call. */
  const dialled = async ({ tool, input, ...kept }: OwnDecided, ctx: ToolContext, asked: HarnessAsk): Promise<string | null> => {
    const why = tool.name === 'other' || (await tool.permissionOf(input, ctx)) === 'write' ? askedElsewhere(ctx, tool.name === 'edit' ? 'edit' : 'other') : '';
    const reason = [asked.reason, why].filter((part) => part !== '').join('\n');
    const decision = await (asked.person ? carded : o.permits)(askedBy(tool, { ...asked, reason }, alwaysYours(kept, ctx, asked), ctx), input, ctx);
    return decision === 'allow' ? null : decision.refused;
  };
  /** What a read or an edit is told with nobody asked. */
  const unasked = (call: OwnCall, ctx: ToolContext): string | null => (call.kind === 'edit' && ctx.tasks.profile() === 'plan' ? PLANNED : call.kind === 'read' ? skippedRead(call, ctx) : null);
  const commands = ownCommands(dialled);
  return {
    typed: () => onTypedLine(o.context()), asYou: ownLaunch({ context: o.context, commands, turn: o.turn }),
    apart: (mine, launch) => createOwnDoor({ ...o, context: () => sessionTurn(o.context(launch), { mine: mine(), launch }) }),
    measured: async (id) => {
      const kept = commands.kept(id);
      if (kept !== null) return kept;
      const edit = taken(edits, id);
      const line = edit === undefined ? null : await editMeasured({ ...o.context(), turnId: edit.turnId }, edit);
      if (line !== null) lines.set(id, line);
      return line;
    },
    permit: async (call, signal, callId, asked = { reason: '', person: false }) => {
      // Its cards end with the CLI's question too: its cancel, the chat's close or the CLI's exit takes them down.
      const turn = callId === undefined ? o.context() : forCall(o.context(), callId), ask: ToolContext['ask'] = (text, options, extra) => turn.ask(text, options, { ...extra, signal: AbortSignal.any([signal, extra?.signal].filter((s) => s !== undefined)) });
      const ctx = await plannedTurn(call, { ...turn, ask }, asked);
      if (typeof ctx === 'string') return ctx;
      if (call.kind === 'shell') return ownRefusal(call, onTurn(ctx)) ?? commands.permit(call, ctx, { callId, asked });
      const at = await decidedAt(ctx, call);
      return (asked.person ? null : unasked(call, at)) ?? dialled(await ownTool(call, at.cwd, ctx.cwd), at, asked);
    },
    asks: async (tool, _input, call) => !tool.startsWith('mcp__briefy__') && asksFirst(call, o.context()),
    question: (text, options, signal, several) => askPerson(text, options, { ctx: o.context(), signal, several }),
    held: (tool, input) => heldInPlan(tool, input, o.context()),
    plan: (plan, file) => askPlan(plan, file, o.context()), secret: (text) => askPerson(text, [], { ctx: o.context(), secret: true }), theirs: (text, options, signal) => askPerson(text, options, { ctx: o.context(), signal, theirs: true }),
    waited: cards.waited, over: cards.over, left: cards.left, answered: () => passedOn(o.context()),
    sandbox: (also) => sessionSandbox(o.context, cards, also),
    forbid: (tool, _input, call) => (tool.startsWith('mcp__briefy__') || call === undefined ? null : ownRefusal(call, onTurn(o.context()))),
    seen: (id, call, shown) => {
      const ctx = o.context();
      // Turns run one at a time (`front-lane.ts`): a call of an earlier turn that never heard its answer (the turn
      // stopped first) is over. Its copy, if it made one, goes with the week's sweep.
      for (const [was, left] of open) if (left.turnId !== ctx.turnId) open.delete(was);
      for (const [was, left] of edits) if (left.turnId !== ctx.turnId) edits.delete(was);
      for (const was of lines.keys()) if (!open.has(was)) lines.delete(was);
      commands.began(ctx.turnId);
      cards.started(id, call);
      if (call.kind === 'shell') saidAsYou(ctx, { jailed: call.jailed === true, checked: call.asYou === true });
      const kept = keptUnder(ctx), copy = copyFor(kept, call, ctx.cwd);
      open.set(id, { at: performance.now(), name: shown.name, turnId: ctx.turnId, kept, copy, asYou: ctx.asYou });
      if (call.kind === 'edit') edits.set(id, { path: resolve(ctx.cwd, call.path), made: copy?.kept === null, turnId: ctx.turnId });
      ctx.bus.emit({ type: 'tool.called', turnId: ctx.turnId, callId: id, name: shown.name, input: shown.input });
    },
    said: (id, answer, failed, refused = false) => {
      const call = taken(open, id);
      if (call === undefined) return;
      cards.ended(id, failed);
      const ctx = o.context(), output = picturesApart({ bus: ctx.bus, turnId: call.turnId, callId: id }, answer);
      const line = taken(lines, id);
      commands.settle(id, { bus: ctx.bus, turnId: call.turnId, asYou: call.asYou, cliOwn: call.kept !== call.turnId });
      ctx.bus.emit({ type: 'tool.result', turnId: call.turnId, callId: id, name: call.name, output: failed ? { error: output, ...(refused ? { refused } : {}) } : withMade(output, line), ms: performance.now() - call.at });
      const { copy } = call;
      if (copy === null) return;
      if (failed) {
        keptIn.get(call.kept)?.delete(copy.path);
        if (copy.kept !== null) rmSync(copy.kept, { force: true });
        return;
      }
      ctx.bus.emit({ type: 'chat.edited', turnId: call.kept, run: ctx.run, path: copy.path, id: copy.id, kept: copy.kept, ...(call.kept === call.turnId ? {} : { cliOwn: true }) });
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
