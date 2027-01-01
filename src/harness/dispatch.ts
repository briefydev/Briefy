// Every tool call, whoever's loop issued it, passes through here: permission, events, timing (R11, R16).
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus, Stamped } from '../core/events.js';
import { newestWhere } from '../memory/events-back.js';
import { notFromAPhone, typedHere } from '../core/relay.js';
import { onAbort } from '../core/abort.js';
import { FRONT, GRANT } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { knownHidden, knownSaidHidden } from '../core/secrets.js';
import { secretsKnown } from '../providers/keys.js';
import type { ToolAnswer } from '../providers/types.js';
import { drawOpened } from '../providers/tool-pictures.js';
import type { Registry } from '../tools/registry.js';
import { alwaysWord, atPlan, calledAs, shownOn, type Permission, type Tool, type ToolContext } from '../tools/types.js';
import { nobodyAskedFor } from './never.js';
import { cardRefused, KILLED_BY_YOU } from '../core/words.js'; import { heldByUser, heldSaid } from '../memory/held.js';
import { cutHolds } from './merge-wait.js';
import { removedHolds } from '../memory/removed.js';
import { startupFailed } from './silence.js';
import { fullAutoOn } from './shadow.js';

/** Allowed, or refused in the words the model reads back as the call's result — never a bare `deny`, because the
 *  front has to be able to say what happened and why in the same breath (R27). */
type Decision = 'allow' | { readonly refused: string };

/** read runs silently; write and ask go to the user. Remembered "always" decisions arrive with the permission cards (M4). */
export type Permits = (tool: Tool, input: unknown, ctx: ToolContext) => Promise<Decision>;

/** **Nobody typed this turn**: the chat going on by itself once the work it handed out has ended (`front-follow.ts`), which
 *  it does on full-auto alone. Where the dial has been moved below that since, an act is a card again; a shadowed
 *  full-auto runs as auto-edits, so the chat never widens its own reach. */
const nobodyTyped = (ctx: ToolContext): boolean => ctx.turnKind === 'event' && !fullAutoOn(ctx.tasks);

/** **Behind the dial** (tasks 2026-09-17 row 1): a `write` is a card — unless the dial as asked for says nobody is
 *  asked (`never.ts nobodyAskedFor`), which is the one reading every card in the product is decided by (R7). An
 *  `outward` act is a card on every dial: full-auto was never consent to leave the machine (§13) — unless the line
 *  typed this turn named that very act (`ToolDef.named`). A `yours` act is
 *  the developer's own line made real, so it raises no card at all — and is refused outright where there was no
 *  line (2026-09-22 row 1). */
/** The typed line was the yes: a `yours` act always, an `outward` one where the line named that very act — a
 *  card on top would be a second ask. */
const lineAsked = (tool: Tool, input: unknown, ctx: ToolContext, permission: Permission): boolean =>
  permission === 'yours' || (permission === 'outward' && tool.namedBy?.(input, ctx.turnLine ?? '') === true);

/** **A change `^Z` takes back**: the chat's own edit of a file in its folder, kept as it was before the turn's first
 *  change (`own-door.ts keepNow`). Auto-edits is the dial's word for edits with no card, so from auto-edits up it runs
 *  unasked; at manual it is a card, as every write is; plan changes nothing. */
export type UndoableEdit = Tool & { readonly undoable: (raw: unknown, cwd: string) => boolean | Promise<boolean> };
/** Whether this call is such an edit: the tool says so of the place it changes (`tools/own.ts freeEdit`). */
const marked = (tool: Tool): tool is UndoableEdit => 'undoable' in tool && typeof tool.undoable === 'function';
const editsUnasked = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<boolean> => marked(tool) && ctx.tasks.profile() === 'auto-edits' && personTyped(ctx) && (await tool.undoable(input, ctx.cwd));
/** **The person's own line, at their own composer** (the review of #562): a `briefy say` script, an agent and a phone
 *  gain none of the reach the dial gives it, so their edits keep the card any write takes. */
export const personTyped = (ctx: ToolContext): boolean => typedHere({ kind: ctx.turnKind, door: ctx.turnDoor, from: ctx.turnFrom });
/** What an edit hears at plan: the dial's own word, and how it moves. */
export const PLANNED = 'the dial is at plan, so nothing is changed: say what you would change, and the user moves the dial to have it done.';

/** **A phone's turn runs no program here** (security pass 2026-09-25), and hears so before any card: a card answered
 *  on the phone could only have ended in this refusal (task row 84). */
const fromAPhone = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision | null> => {
  const program = ctx.turnDoor === 'remote' ? ((await tool.programOf?.(input, ctx)) ?? null) : null;
  return program === null ? null : { refused: notFromAPhone(program) };
};

/** **Briefy recovers its own work** (plan step 3, 2026-10-13: "it finds the cause, then waits for you — type /resume
 *  166"). A resume the front makes on a turn nobody typed carries on work the user already approved, so it is not
 *  refused there as every other act is: on full-auto it runs, below it the user answers one card. What the user holds
 *  goes on to its own card at the admission (`tools/resume-card.ts`), never a y/n here too; never past two tries: a task that failed three times waits for the user. Null: not a recovery. */
const TRIES = 2;
const FAILURES_READ = 500;
/** Each time this task failed or its worker never started, oldest first, in the words it ended with. */
const failuresOf = (ctx: ToolContext, taskId: string): readonly string[] => {
  const failed = (e: Stamped): string | null => (e.type === 'task.failed' ? e.message : e.type === 'task.paused' && startupFailed(e.why) ? e.why : null);
  const read = newestWhere(ctx.store, taskId, { types: ['task.failed', 'task.paused'], keep: (e) => failed(e) !== null, want: FAILURES_READ });
  return read.ok ? read.value.rows.flatMap((e) => failed(e) ?? []) : [];
};
/** Why Briefy may not carry this task on by itself, or null where it may. A room the user closed says so only in its failure. */
const notToRecover = (taskId: string, failures: readonly string[]): Decision | null => {
  const held = failures.at(-1)?.startsWith(KILLED_BY_YOU) === true ? { what: 'stopped', revision: 0, reason: '' } as const : null;
  return held !== null ? { refused: `${heldSaid(held, taskId)}: resuming it is theirs to ask for. Report it and name that command.` } : failures.length > TRIES ? { refused: `#${taskId} has failed ${String(failures.length)} times and Briefy has tried it twice: it waits for the user now. Say why, and the command that settles it: /resume ${taskId} <what holds>.` } : null;
};
/** One card, y or n, in the call's own words. */
const asks = async (tool: Tool, input: unknown, ctx: ToolContext, options: readonly string[] = ['y', 'n']): Promise<string> =>
  ctx.ask(atPlan(ctx, (await tool.askedOf?.(input, ctx)) ?? calledAs(tool.name, input)), options, ...shownOn(tool, input));
/** …and "always" where the tool says what one covers (`ToolDef.always`), kept as a worker's is: for this repo, a week,
 *  listed and taken back in `/memory`. */
const onceFor = async (tool: Tool, input: unknown, ctx: ToolContext, target: string): Promise<string> => {
  const now = Date.now(), covers = { repo: ctx.repo, tool: tool.name, target }, given = ctx.store.matchGrant({ ...covers, now });
  if (given.ok && given.value !== null) return 'y';
  const always = alwaysWord(tool), answer = await asks(tool, input, ctx, ['allow', 'deny', always]);
  // The bare word typed at the card is that answer too.
  if (answer !== always && answer !== 'always') return answer;
  ctx.store.grant({ ...covers, createdAt: now, expiresAt: now + GRANT.ttlMs, source: 'chat' });
  return 'always';
};
export const carded = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision> => {
  const target = tool.alwaysOf?.(input) ?? null;
  const answer = await (target === null ? asks(tool, input, ctx) : onceFor(tool, input, ctx, target));
  return ['y', 'allow', 'always'].includes(answer) ? 'allow' : { refused: cardRefused(answer, tool.name) };
};
const recovering = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision | null> => {
  const taskId = ctx.turnKind === 'event' ? (tool.recoversOf?.(input) ?? null) : null;
  if (taskId === null) return null;
  if (removedHolds(ctx.store, taskId) !== null) return { refused: `#${taskId} was taken off the board by the user: starting it again would put it back unasked. Report it and name /resume ${taskId}.` };
  if (cutHolds(ctx.store, taskId) !== null) return { refused: `#${taskId} was started by a phone that is cut off: resuming it is the user's to ask for. Report it and name /resume ${taskId}.` };
  return heldByUser(ctx.store, taskId) !== null ? 'allow' : notToRecover(taskId, failuresOf(ctx, taskId)) ?? (nobodyTyped(ctx) ? carded(tool, input, ctx) : 'allow');
};

/** The dial's answer: silent, or a card. */
const dialPermits: Permits = async (tool, input, ctx) => {
  const permission = await tool.permissionOf(input, ctx);
  // `ask` tools put their own question to the user; a permission card on top would be a second card (R11). They
  // stay open on a turn nobody typed, deliberately: asking is how the front reaches a person when it has no line.
  if (permission === 'read' || permission === 'ask') return 'allow';
  return (await recovering(tool, input, ctx)) ?? dialed(tool, input, ctx, permission);
};

/** Past a recovery: a card on a turn nobody typed (2026-12-16: it was refused, and the person never got to say yes),
 *  allowed on the line's word or where nobody is asked, else a card. */
const dialed = async (tool: Tool, input: unknown, ctx: ToolContext, permission: Permission): Promise<Decision> => {
  const news = nobodyTyped(ctx);
  if (marked(tool) && ctx.tasks.profile() === 'plan' && (news || permission === 'write')) return { refused: PLANNED };
  if (news) return carded(tool, input, ctx);
  if (lineAsked(tool, input, ctx, permission)) return 'allow';
  if (permission === 'write' && (nobodyAskedFor(ctx.tasks.profile()) || (await editsUnasked(tool, input, ctx)))) return 'allow';
  return broughtOrCarded(tool, input, ctx);
};

/** **On full-auto a clone or a fetch runs unasked**: it only brings something in. Any other outward call is the card. */
const broughtOrCarded = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision> =>
  fullAutoOn(ctx.tasks) && personTyped(ctx) && (await tool.bringsIn?.(input, ctx)) === true ? 'allow' : carded(tool, input, ctx);

export const askingPermits: Permits = async (tool, input, ctx) => (await fromAPhone(tool, input, ctx)) ?? dialPermits(tool, input, ctx);

export type DispatchOptions = {
  readonly registry: Registry;
  readonly bus: EventBus;
  readonly permits: Permits;
  readonly context: (parent?: RequestIdentity) => ToolContext;
  /** What a call waits on before its context is built, where anything: the folder growing into a repo (`front-grow.ts`). */
  readonly ready?: () => Promise<unknown> | null;
};

export type Dispatcher = {
  readonly call: (callId: string, name: string, input: unknown, parent?: RequestIdentity) => Promise<ToolAnswer>;
  /** Whether this call of this turn was run here — one of Briefy's own tools — and never by a CLI itself, whose own
   *  Grep and Read are shown under Briefy's names for them (`turn.ts ranOf`). By its id, never its name. */
  readonly dispatched?: (turnId: string, callId: string) => boolean;
};

/** What a call answers when its turn was stopped before it ran or while it waited: nothing came of it. */
export const CANCELLED = 'tool call cancelled';
/** What a call left running past its turn's stop answers. It may still finish, so it is never said undone. */
export const LEFT = 'still running when the turn was stopped: it may still finish, and what it came to is not known';

/** **A stop does not wait out a call that only reads and ignores it.** One that may change something is waited for, so
 *  that it never writes beside a call of the next turn. */
const mayLeave = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<boolean> => tool.changesFiles?.(input) !== true && (await tool.permissionOf(input, ctx)) === 'read';
const orLeft = (signal: AbortSignal, answer: Promise<Result<unknown, string>>): Promise<Result<unknown, string>> => {
  const left = Promise.withResolvers<Result<unknown, string>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = onAbort(signal, () => { timer = setTimeout(() => { left.resolve(err(LEFT)); }, FRONT.stopHoldMs); });
  return Promise.race([answer, left.promise]).finally(() => { off(); clearTimeout(timer); });
};

/** **The turn's context for one call**: its cards name the call, so its row says it waits on you, and its own step goes
 *  under its row — a browser goal's planning, steps and checks as they go. */
export const forCall = (turn: ToolContext, callId: string): ToolContext => {
  const progress: ToolContext['progress'] = (text, job) => { turn.bus.emit({ type: 'tool.progress', turnId: turn.turnId, callId, text, ...(job === undefined ? {} : { job }) }); };
  return {
    ...turn,
    callId,
    ask: (text, options, extra) => turn.ask(text, options, { ...extra, callId }),
    // A card the filing raises — the git card, before any task exists — names this call too, and a long copy of the
    // files it names says how far it is under the call's row (`project-files.ts`); so does a slash command it runs.
    file: (line, said) => turn.file(line, { ...said, callId, progress }),
    command: (line, said) => turn.command(line, { ...said, callId }),
    progress,
  };
};

/** What the chat reads back never holds a secret Briefy knows by where it came from (`keys.ts secretsKnown`). */
const unread = (r: Result<unknown, string>, known = secretsKnown()): Result<unknown, string> => (r.ok ? ok(knownHidden(r.value, known)) : err(knownSaidHidden(r.error, known)));

/** A call's answer; `refused` where it never ran — the dial, a card or a stop said no — so its error is no run's failure. */
type Ran = { readonly result: Result<unknown, string>; readonly refused: boolean };

/** **One call, however many times it was sent at once**: the same call in the same turn while the first is still in
 *  flight waits on it — one card, one act, the one answer handed to both. */
export const createDispatcher = (opts: DispatchOptions): Dispatcher => {
  const inflight = new Map<string, Promise<Ran>>();
  let ran: { readonly turnId: string; readonly ids: Set<string> } = { turnId: '', ids: new Set() };
  const stopped = (ctx: ToolContext): boolean => ctx.signal?.aborted === true;
  const run = async (tool: Tool, name: string, input: unknown, ctx: ToolContext): Promise<Ran> => {
    let refused = false;
    const { signal } = ctx, leaves = signal !== undefined && (await mayLeave(tool, input, ctx));
    const decision = stopped(ctx) ? { refused: CANCELLED } : await opts.permits(tool, input, ctx);
    const no = stopped(ctx) ? CANCELLED : decision === 'allow' ? null : decision.refused;
    if (no !== null) return { result: err(no), refused: true };
    const answer = opts.registry.call(name, input, { ...ctx, notRun: () => { refused = true; } });
    return { result: unread(await (leaves ? orLeft(signal, answer) : answer)), refused };
  };
  return {
    dispatched: (turnId, callId) => ran.turnId === turnId && ran.ids.has(callId),
    call: async (callId, name, input, parent) => {
      const calledAt = Date.now(), waiting = opts.ready?.() ?? null;
      if (waiting !== null) await waiting;
      const ctx = { ...forCall(opts.context(parent), callId), calledAt };
      if (stopped(ctx)) return err(CANCELLED);
      const tool = opts.registry.get(name);
      if (!tool) return err(`unknown tool: ${name}`);
      // The ids run here, for the turn in front: turns run one at a time, so an older turn's ids are let go.
      if (ran.turnId !== ctx.turnId) ran = { turnId: ctx.turnId, ids: new Set() };
      ran.ids.add(callId);
      opts.bus.emit({ type: 'tool.called', turnId: ctx.turnId, callId, name, input });
      const started = performance.now();
      const key = `${ctx.turnId}\n${name}\n${JSON.stringify(input)}`;
      const once = inflight.get(key) ?? run(tool, name, input, ctx).finally(() => { inflight.delete(key); });
      inflight.set(key, once);
      const { result, refused } = await once;
      opts.bus.emit({ type: 'tool.result', turnId: ctx.turnId, callId, name, output: result.ok ? result.value : { error: result.error, ...(refused ? { refused } : {}) }, ms: performance.now() - started });
      drawOpened({ bus: opts.bus, turnId: ctx.turnId, callId }, result);
      return result;
    },
  };
};
