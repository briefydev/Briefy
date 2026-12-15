// Every tool call, whoever's loop issued it, passes through here: permission, events, timing (R11, R16).
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus } from '../core/events.js';
import { notFromAPhone } from '../core/relay.js';
import { GRANT } from '../core/budgets.js';
import { err, type Result } from '../core/result.js';
import type { Registry } from '../tools/registry.js';
import { calledAs, shownOn, type Permission, type Tool, type ToolContext } from '../tools/types.js';
import { nobodyAskedFor } from './never.js';
import { refusedCall, releaseHolds } from './judge.js';
import { KILLED_BY_YOU } from '../core/words.js';
import { startupFailed } from './silence.js';
import { inForce } from './shadow.js';
import type { Profile } from '../core/profile.js';

/** Allowed, or refused in the words the model reads back as the call's result — never a bare `deny`, because the
 *  front has to be able to say what happened and why in the same breath (R27). */
type Decision = 'allow' | { readonly refused: string };

/** read runs silently; write and ask go to the user. Remembered "always" decisions arrive with the permission cards (M4). */
export type Permits = (tool: Tool, input: unknown, ctx: ToolContext) => Promise<Decision>;

/** **Nobody typed this turn** (2026-09-22 row 1). Every turn kind but `event` began with a line of the developer's;
 *  `event` is the daemon waking the front with what just landed (`front-wake.ts`), and on one of those there is no
 *  line and nothing was asked for. The front may still report it and name the next command — those are reads — but
 *  an act is nobody's.
 *
 *  **Except where the owner has taken the switch.** The one dial on which Briefy acts unasked is full-auto, and
 *  `inForce` is what says the owner took it rather than merely asked for it: in shadow the dial reads `full-auto`
 *  and `auto-edits` is what runs, which is the same reading the disposition merges on (`disposition.ts`). So the
 *  front can never widen its own reach by moving the dial — `/mode full-auto` enters shadow, and only the card the
 *  owner answers makes it live.
 *
 *  Read here rather than as a fifth permission: it is about the *turn*, not about the tool, and a tool cannot see
 *  the turn it was called on (`permissionOf` gets only the input and folder). */
export const nobodyTyped = (ctx: ToolContext): boolean => ctx.turnKind === 'event' && inForce(ctx.tasks.profile(), ctx.tasks.shadow().state) !== 'full-auto';

/** Why an act is refused on a turn nobody typed: the words the model reports instead (a tool that asks itself says them too). */
export const unaskedWords = (name: string, ctx: ToolContext): string =>
  `${name} is not yours to run: nobody typed this turn — it is Briefy’s own news — so nothing here was asked for. Report the news and name the command the developer would type. The dial is ${ctx.tasks.profile()}; full-auto, once taken for this repo, is the one position on which Briefy acts unasked.`;

const unasked = (tool: Tool, ctx: ToolContext): Decision => ({ refused: unaskedWords(tool.name, ctx) });

/** **Behind the dial** (tasks 2026-09-17 row 1): a `write` is a card — unless the dial as asked for says nobody is
 *  asked (`never.ts nobodyAskedFor`), which is the one reading every card in the product is decided by (R7). An
 *  `outward` act is a card on every dial: full-auto was never consent to leave the machine (§13) — unless the line
 *  typed this turn named that very act (`ToolDef.named`). A `yours` act is
 *  the developer's own line made real, so it raises no card at all — and is refused outright where there was no
 *  line (2026-09-22 row 1). */
/** The typed line was the yes: a `yours` act always, an `outward` one where the line named that very act (the
 *  repo, on GitHub) — a card on top would be a second ask. */
const lineAsked = (tool: Tool, input: unknown, ctx: ToolContext, permission: Permission): boolean =>
  permission === 'yours' || (permission === 'outward' && tool.namedBy?.(input, ctx.turnLine ?? '') === true);

/** **A change `^Z` takes back** (the owner, 2026-11-30, D1/D2): the chat's own edit of a file in its folder, kept as it
 *  was before the turn's first change (`own-door.ts keepNow`). Auto-edits is the dial's word for edits with no card, so
 *  from auto-edits up it runs unasked; at manual it is a card, as every write is; plan changes nothing. */
export type UndoableEdit = Tool & { readonly undoable: (raw: unknown, cwd: string) => boolean };
/** Whether this call is such an edit: the tool says so of the place it changes (`tools/own.ts freeEdit`). */
const marked = (tool: Tool): tool is UndoableEdit => 'undoable' in tool && typeof tool.undoable === 'function';
const undoable = (tool: Tool, input: unknown, cwd: string): boolean => marked(tool) && tool.undoable(input, cwd);
/** **The person's own line, at their own composer** (the review of #562): a `briefy say` script, an agent and a phone
 *  gain none of the reach the dial gives it, so their edits keep the card any write takes. */
const personTyped = (ctx: ToolContext): boolean => ctx.turnKind !== 'event' && ctx.turnFrom === undefined && ctx.turnDoor !== 'remote';
/** What an edit hears at plan: the dial's own word, and how it moves. */
export const PLANNED = 'the dial is at plan, so nothing is changed: say what you would change, and the user moves the dial to have it done.';
/** An undoable edit's answer on each dial that decides it here; the rest read the dial as any write does. */
const UNDOABLE_AT: Partial<Record<Profile, Decision>> = { 'auto-edits': 'allow', plan: { refused: PLANNED } };

/** **A phone's turn runs no program here** (security pass 2026-09-25), and hears so before any card: a card answered
 *  on the phone could only have ended in this refusal (task row 84). */
const fromAPhone = (tool: Tool, input: unknown, ctx: ToolContext): Decision | null => {
  const program = ctx.turnDoor === 'remote' ? (tool.programOf?.(input) ?? null) : null;
  return program === null ? null : { refused: notFromAPhone(program) };
};

/** **Briefy recovers its own work** (plan step 3, 2026-10-13: "it finds the cause, then waits for you — type /resume
 *  166"). A resume the front makes on a turn nobody typed carries on work the user already approved, so it is not
 *  refused there as every other act is: on full-auto it runs, below it the user answers one card. Never a task the user
 *  stopped, and never past two tries: a task that failed three times waits for the user. Null: not a recovery. */
const TRIES = 2;
const FAILURES_READ = 500;
/** Each time this task failed or its worker never started, oldest first, in the words it ended with. */
const failuresOf = (ctx: ToolContext, taskId: string): readonly string[] => {
  const seen = ctx.store.recent(['task.failed', 'task.paused'], FAILURES_READ, ctx.repo);
  return (seen.ok ? seen.value : []).flatMap((e) => (e.type === 'task.failed' && e.taskId === taskId ? [e.message] : e.type === 'task.paused' && e.taskId === taskId && startupFailed(e.why) ? [e.why] : []));
};
/** Why Briefy may not carry this task on by itself, or null where it may. */
const notToRecover = (taskId: string, failures: readonly string[]): Decision | null => {
  if (failures.at(-1)?.startsWith(KILLED_BY_YOU) === true) return { refused: `#${taskId} was stopped by the user: resuming it is theirs to ask for. Report it and name /resume ${taskId}.` };
  return failures.length > TRIES ? { refused: `#${taskId} has failed ${String(failures.length)} times and Briefy has tried it twice: it waits for the user now. Say why, and the command that settles it: /resume ${taskId} <what holds>.` } : null;
};
/** One card, y or n, in the call's own words. */
const asks = async (tool: Tool, input: unknown, ctx: ToolContext, options: readonly string[] = ['y', 'n']): Promise<string> =>
  ctx.ask((await tool.askedOf?.(input, ctx)) ?? calledAs(tool.name, input), options, ...shownOn(tool, input));
/** …and "always" where the tool says what one covers (`ToolDef.always`), kept as a worker's is: for this repo, a week,
 *  listed and taken back in `/memory`. */
const onceFor = async (tool: Tool, input: unknown, ctx: ToolContext, target: string): Promise<string> => {
  const now = Date.now(), covers = { repo: ctx.repo, tool: tool.name, target }, given = ctx.store.matchGrant({ ...covers, now });
  if (given.ok && given.value !== null) return 'y';
  const answer = await asks(tool, input, ctx, ['allow', 'deny', 'always']);
  if (answer === 'always') ctx.store.grant({ ...covers, createdAt: now, expiresAt: now + GRANT.ttlMs, source: 'chat' });
  return answer;
};
const carded = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision> => {
  const target = tool.alwaysOf?.(input) ?? null;
  const answer = await (target === null ? asks(tool, input, ctx) : onceFor(tool, input, ctx, target));
  return ['y', 'allow', 'always'].includes(answer) ? 'allow' : { refused: `denied by user: ${tool.name}` };
};
const recovering = async (tool: Tool, input: unknown, ctx: ToolContext): Promise<Decision | null> => {
  const taskId = ctx.turnKind === 'event' ? (tool.recoversOf?.(input) ?? null) : null;
  if (taskId === null) return null;
  return notToRecover(taskId, failuresOf(ctx, taskId)) ?? (nobodyTyped(ctx) ? carded(tool, input, ctx) : 'allow');
};

/** The dial's answer: silent, or a card. */
const dialPermits: Permits = async (tool, input, ctx) => {
  const permission = await tool.permissionOf(input, ctx);
  // `ask` tools put their own question to the user; a permission card on top would be a second card (R11). They
  // stay open on a turn nobody typed, deliberately: asking is how the front reaches a person when it has no line.
  if (permission === 'read' || permission === 'ask') return 'allow';
  return (await recovering(tool, input, ctx)) ?? dialed(tool, input, ctx, permission);
};

/** Past a recovery: refused on a turn nobody typed, allowed on the line's word or where nobody is asked, else a card. */
const dialed = (tool: Tool, input: unknown, ctx: ToolContext, permission: Permission): Decision | Promise<Decision> => {
  if (nobodyTyped(ctx)) return unasked(tool, ctx);
  if (lineAsked(tool, input, ctx, permission)) return 'allow';
  const dial = permission === 'write' && personTyped(ctx) && undoable(tool, input, ctx.cwd) ? UNDOABLE_AT[ctx.tasks.profile()] : undefined;
  if (dial !== undefined) return dial;
  if (permission === 'write' && nobodyAskedFor(ctx.store, ctx.repo, ctx.tasks.profile()) !== null) return 'allow';
  return broughtOrCarded(tool, input, ctx);
};

/** **On full-auto a clone or a fetch runs unasked**: it only brings something in. Any other outward call is the card. */
const broughtOrCarded = (tool: Tool, input: unknown, ctx: ToolContext): Decision | Promise<Decision> =>
  inForce(ctx.tasks.profile(), ctx.tasks.shadow().state) === 'full-auto' && personTyped(ctx) && tool.bringsIn?.(input) === true ? 'allow' : carded(tool, input, ctx);

export const askingPermits: Permits = (tool, input, ctx) => {
  const refused = fromAPhone(tool, input, ctx);
  return refused === null ? dialPermits(tool, input, ctx) : Promise.resolve(refused);
};

export type DispatchOptions = {
  readonly registry: Registry;
  readonly bus: EventBus;
  readonly permits: Permits;
  readonly context: (parent?: RequestIdentity) => ToolContext;
  /** What a call waits on before its context is built, where anything: the folder growing into a repo (`front-grow.ts`). */
  readonly ready?: () => Promise<unknown> | null;
};

export type Dispatcher = {
  readonly call: (callId: string, name: string, input: unknown, parent?: RequestIdentity) => Promise<Result<unknown, string>>;
  /** Whether this call of this turn was run here — one of Briefy's own tools — and never by a CLI itself, whose own
   *  Grep and Read are shown under Briefy's names for them (`turn.ts ranOf`). By its id, never its name. */
  readonly dispatched?: (turnId: string, callId: string) => boolean;
};

/** What a call answers when its turn was stopped before it ran or while it waited: nothing came of it. */
export const CANCELLED = 'tool call cancelled';

/** **The turn's context for one call** (task row 100): its cards name the call — the ones its filing raises too — so its
 *  row says it waits on you, and
 *  its own step goes under its row — a browser goal's planning, steps and checks as they go. */
export const forCall = (turn: ToolContext, callId: string): ToolContext => {
  const progress = (text: string): void => { turn.bus.emit({ type: 'tool.progress', turnId: turn.turnId, callId, text }); };
  return {
    ...turn,
    callId,
    ask: (text, options, extra) => turn.ask(text, options, { ...extra, callId }),
    // A card the filing raises — the git card, before any task exists — names this call too (2026-10-14: the delegate's
    // row said `running 10s` under the git card it was waiting on); and a long copy of the files it names says how far
    // it is under the call's row (`project-files.ts`).
    file: (line, said) => turn.file(line, { ...said, callId, progress }),
    // …and so does a card a slash command it runs raises (the chat's `git init` is `/init`): its row read `running 41s`
    // under the git card it waited on (2026-12-04).
    command: (line, said) => turn.command(line, { ...said, callId }),
    progress,
  };
};

/** **One call, however many times it was sent at once** (the owner's run, 2026-09-26): the model sent `publish` twice
 *  in one reply, and two cards asked the same question. The same call in the same turn while the first is still in
 *  flight waits on it — one card, one act, the one answer handed to both. */
export const createDispatcher = (opts: DispatchOptions): Dispatcher => {
  const inflight = new Map<string, Promise<Result<unknown, string>>>();
  let ran: { readonly turnId: string; readonly ids: Set<string> } = { turnId: '', ids: new Set() };
  const stopped = (ctx: ToolContext): boolean => ctx.signal?.aborted === true;
  const run = async (tool: Tool, name: string, input: unknown, ctx: ToolContext): Promise<Result<unknown, string>> => {
    if (stopped(ctx)) return err(CANCELLED);
    // The person's "never" rules, on every route: a CLI's own hook leaves Briefy's tools to this one reading.
    const rule = refusedCall(ctx.store, name, input, ctx.callId ?? '');
    if (rule !== null) return err(rule);
    const decision = await opts.permits(tool, input, ctx);
    if (stopped(ctx)) return err(CANCELLED);
    return decision === 'allow' ? opts.registry.call(name, input, ctx) : err(decision.refused);
  };
  return {
    dispatched: (turnId, callId) => ran.turnId === turnId && ran.ids.has(callId),
    call: async (callId, name, input, parent) => {
      const waiting = opts.ready?.() ?? null;
      if (waiting !== null) await waiting;
      const ctx = forCall(opts.context(parent), callId);
      if (stopped(ctx)) return err(CANCELLED);
      const tool = opts.registry.get(name);
      if (!tool) return err(`unknown tool: ${name}`);
      // The ids run here, for the turn in front: turns run one at a time, so an older turn's ids are let go.
      if (ran.turnId !== ctx.turnId) ran = { turnId: ctx.turnId, ids: new Set() };
      ran.ids.add(callId);
      opts.bus.emit({ type: 'tool.called', turnId: ctx.turnId, callId, name, input });
      const started = performance.now();
      const key = `${ctx.turnId}\n${name}\n${JSON.stringify(input)}`;
      const once = inflight.get(key) ?? run(tool, name, input, ctx).finally(() => { inflight.delete(key); releaseHolds(ctx.store, callId); });
      inflight.set(key, once);
      const result = await once;
      opts.bus.emit({ type: 'tool.result', turnId: ctx.turnId, callId, name, output: result.ok ? result.value : { error: result.error }, ms: performance.now() - started });
      return result;
    },
  };
};
