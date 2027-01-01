// **A Claude Code worker with no sandbox** (`sandbox-for.ts`): the CLI's own permission mode, set from the dial, decides
// each call, and what it asks is the person's to answer. Briefy asks before that check at a publish, a secret, a delete or
// an edit past the project, and git asks at a push. Where the CLI does not take the dial's mode, it is put in the one
// that asks most, and each call but a look or a report is put to Briefy's reading; the task's pane says so.
import { cliSaid } from './plain-card.js';
import type { CanUseTool, HookCallback, PermissionMode, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { withAbort } from '../core/abort.js';
import { signInsHidden } from '../core/git-address.js';
import type { Profile } from '../core/profile.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { forSession, suggestedIn, TAKES_NONE, type CliAsk } from '../providers/claude-controls.js';
import { askedElsewhere, ASKS, callIn, firstHook, fromTop, LOOKS, OURS } from '../providers/claude-first.js';
import type { ClaudeQuery } from '../providers/claude-protocol.js';
import { plainWords } from '../providers/claude-refusal.js';
import { folderOf } from '../providers/command-actions.js';
import type { OwnCall } from '../providers/types.js';
import { SHOWN_AS_COMMAND, type Decision, type PermissionRequest, type SpawnOptions, type WorkerEvent } from './adapter.js';
import { forProject, keptAs, ruleText, saveRules } from './claude-local.js';
import { permissionGate, type Walls } from './claude-stream.js';
import { REPORTS } from './final-call.js';
import { startedOnce } from './open-env.js';
import { ownPlan, stillAsks } from './worker-setup.js';

/** The dial in the CLI's own modes, as the SDK spells them: the flag's `manual` is its `default`. */
const OWN_MODE: Readonly<Record<Profile, PermissionMode>> = { manual: 'default', 'auto-edits': 'acceptEdits', plan: 'plan', 'full-auto': 'auto' };

/** How long the CLI may take to answer a mode it is put in. */
const TAKES_MS = 30_000;
const NO_ANSWER = 'it did not answer';
const refusedMode = (mode: string, why: string, reset: string | null): string =>
  `Claude Code did not take its ${mode} mode (${why}), so Briefy’s own reading of each call decides here${reset === null ? '' : `. It did not go back to its default mode either (${reset}), so every call but a report is put to that reading`}`;

/** The answer to a call put to the person as `shown`: an edit of words that are not the call's own runs nothing. */
const answerTo = (req: PermissionRequest, shown: PermissionRequest, said: Decision): Decision =>
  typeof said === 'object' && 'edit' in said && shown.input !== req.input ? { refused: SHOWN_AS_COMMAND } : said;

/** What those updates cover, as the CLI's settings spell its rules. */
const covers = (updates: readonly PermissionUpdate[]): string => signInsHidden(plainWords(updates.flatMap((u) => {
  if ('rules' in u) return u.rules.map(ruleText);
  return 'directories' in u ? u.directories.map((dir) => `the folder ${dir}`) : [];
}).join(', ')));

/** What a yes may last for: the CLI's session, and the project where the CLI would save its rules there; where they cannot be
 *  saved, the first says why. */
const lasting = async (cwd: string, updates: readonly PermissionUpdate[]): Promise<PermissionRequest['lasts']> => {
  if (updates.length === 0) return undefined;
  const session = covers(updates), rules = forProject(updates);
  if (rules.length === 0) return { session };
  const kept = await keptAs(cwd, rules);
  return kept.ok ? { session, project: kept.value } : { session: `${session}; not for the project: ${kept.error}` };
};

/** What the CLI asks, with its reason, and what a yes may last for. */
const askedWith = (req: PermissionRequest, { decisionReason }: CliAsk, lasts: PermissionRequest['lasts']): PermissionRequest => {
  const reason = plainWords(decisionReason);
  return { ...req, what: reason === '' ? req.what : `${req.what} (${reason})`, lasts };
};

type Launch = NonNullable<SpawnOptions['asYou']>;
type Given = {
  readonly o: SpawnOptions;
  readonly walls: Walls;
  readonly dial: () => Profile;
  /** The two channels a person answers through. */
  readonly held: Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
  readonly query: () => ClaudeQuery;
  /** The mode a sandboxed worker's CLI starts in. */
  readonly boxed: PermissionMode;
  /** Whether a hook of the user's may change a call after it was ruled on. */
  readonly rewrites: () => boolean;
  /** The adapter's id, whose CLI's name says what that CLI says a call does (`plain-card.ts cliSaid`). */
  readonly cli?: string;
};

/** What a session's calls go through, and what it is started with. */
type Calls = {
  /** The permission mode the CLI starts in. */
  readonly mode: PermissionMode;
  readonly hook: HookCallback;
  readonly gate: CanUseTool;
  /** Whether the CLI's own mode decides now. */
  readonly decides: () => boolean;
  /** The dial moved: the live session's mode goes with it. */
  readonly redial: () => void;
  /** A turn, once the CLI is in the dial's mode. */
  readonly turn: (turn: AsyncIterable<WorkerEvent>, signal?: AbortSignal) => AsyncGenerator<WorkerEvent>;
  /** What its commands start with beside the jail's own, begun once, laid over `over`. */
  readonly env: (over: Readonly<Record<string, string>>) => Promise<Readonly<Record<string, string>>>;
  readonly close: () => Promise<void>;
};

/** Whether what the CLI asks here is the person's to answer: not a tool of Briefy's, which asks by itself, nor a look, unless
 *  the CLI's own safety check hands it over. */
const toPerson = (tool: string, { decisionReasonType }: CliAsk): boolean => !tool.startsWith(OURS) && (!LOOKS.has(tool) || decisionReasonType === 'classifier');

/** Said of a CLI that gives no answer because it ended, which its turn says. */
const ENDED = Symbol('ended');
/** The CLI's mode as the dial has it: one change at a time, each to the dial as it then stands. */
const modeOf = ({ query, dial }: Pick<Given, 'query' | 'dial'>) => {
  /** The mode the CLI is known to be in: the dial's, its default where it did not take that one, or neither. */
  let known: 'dial' | 'default' | null = null, last: Promise<unknown> = Promise.resolve();
  /** Null where the CLI took the mode, else why it is not in it. */
  const asked = async (mode: PermissionMode, signal?: AbortSignal): Promise<string | null | typeof ENDED> => {
    const late = AbortSignal.timeout(TAKES_MS);
    const said = await tryCatch(() => withAbort(query().permits?.(mode) ?? Promise.resolve(TAKES_NONE), signal === undefined ? late : AbortSignal.any([signal, late])));
    return said.ok ? said.value : late.aborted ? NO_ANSWER : ENDED;
  };
  /** Null where the CLI is in the dial's mode, or ended; else why it is not. */
  const put = async (signal?: AbortSignal): Promise<string | null> => {
    // The limit is on the CLI's answer, never on its start.
    const opened = await tryCatch(() => withAbort(query().ready?.() ?? Promise.resolve(), signal));
    const mode = OWN_MODE[dial()], said = opened.ok ? await asked(mode, signal) : ENDED;
    known = said === null ? 'dial' : null;
    if (said === null || said === ENDED) return null;
    // The hook asks about each call whatever the mode; in this one the CLI allows the fewest of the rest by itself.
    const reset = await asked('default', signal);
    if (reset === null) known = 'default';
    return refusedMode(mode, said, reset === ENDED ? NO_ANSWER : reset);
  };
  return {
    decides: () => known === 'dial',
    unknown: () => known === null,
    // A stopped turn waits for none of the changes before its own.
    take: async (signal?: AbortSignal): Promise<string | null> => {
      const next = last.then(() => put(signal));
      last = next;
      const said = await tryCatch(() => withAbort(next, signal));
      return said.ok ? said.value : null;
    },
  };
};

/** A sandboxed worker's calls: Briefy's gate decides each, whatever mode the CLI is in. */
const inBox = ({ o, held, walls, boxed, rewrites, cli }: Given): Calls => ({
  mode: boxed, hook: stillAsks(walls.own, rewrites), gate: permissionGate({ ...o, ...held, onPermission: (req, signal) => held.onPermission({ ...req, ...cliSaid(cli, req.input) }, signal) }, walls),
  decides: () => false, redial: () => undefined, turn: async function* same(turn) { yield* turn; }, env: () => Promise.resolve({}), close: () => Promise.resolve(),
});

const ownMode = (given: Given, asYou: Launch): Calls => {
  const { o, walls, dial, held, query, cli } = given, own = startedOnce((over) => asYou.start(over, { person: true }));
  const mode = modeOf({ query, dial }), state = { jailed: false, asYou, cwd: o.cwd }, callOf = callIn(state);
  // Where the CLI's mode does not decide, no other check reads the call; on the plan dial a command that does more than look asks.
  const first = (made?: string): HookCallback =>
    firstHook({ mode: () => OWN_MODE[dial()], first: (id, call, drifted) => asYou.first(id, call, drifted || !mode.decides() || (call.kind === 'shell' && dial() === 'plan'), made) }, state, callOf);
  /** The command a call runs, as it was made. */
  const commandOf = (tool: string, made: Readonly<Record<string, unknown>>): string | undefined => { const call = callOf(tool, made); return call.kind === 'shell' ? call.command : undefined; };
  /** The folder of each call the CLI makes elsewhere than at the worktree's top, as its hook names it. */
  const folders = new Map<string, string>();
  /** Where the CLI's mode does not decide, every call asks but a report, a plan's own and one that looks, whose secrets do. */
  const undecided: HookCallback = async (input, id, options) => {
    if (input.hook_event_name !== 'PreToolUse' || REPORTS.has(input.tool_name)) return {};
    const { tool_name: tool } = input;
    if (mode.unknown() || given.rewrites() || tool.startsWith(OURS)) return ASKS;
    if (ownPlan(walls.own, tool, input.tool_input)) return {};
    return askedElsewhere(tool) || callOf(tool, {}).kind === 'read' ? first()(input, id, options) : ASKS;
  };
  /** How a call the CLI's mode does not decide is answered, no sandbox holding it: below full-auto a command that does more
   *  than look, and an edit Briefy asks about first, by the person, and a look as it was made; any other by the gate alone. */
  const unheld = async (id: string, call: OwnCall, made: string | undefined): Promise<'person' | 'look' | 'gate'> => {
    if (call.kind !== 'edit' && (call.kind !== 'shell' || dial() === 'full-auto')) return 'gate';
    const asks = await tryCatch(() => asYou.first(id, call, call.kind === 'shell', made));
    if (!asks.ok || asks.value) return 'person';
    return call.kind === 'shell' ? 'look' : 'gate';
  };
  /** The calls Briefy asked about before the CLI's own check: each is answered for that call alone. */
  const raised = new Set<string>();
  /** What Briefy's hook says of a call before the CLI's own check. */
  const asked: HookCallback = async (input, id, options) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const at = folderOf({ cwd: input.cwd }, o.cwd);
    if (at === o.cwd) folders.delete(input.tool_use_id);
    else folders.set(input.tool_use_id, at);
    const made = isObject(input.tool_input) ? input.tool_input : {}, call = { ...input, cwd: o.cwd, tool_input: fromTop(input.tool_name, made, { cwd: o.cwd, at }) };
    if (!mode.decides()) return undecided(call, id, options);
    if (call.tool_name.startsWith(OURS)) return ASKS;
    if (ownPlan(walls.own, call.tool_name, call.tool_input)) return {};
    const said = await first(commandOf(input.tool_name, made))(call, id, options);
    if (said === ASKS) raised.add(input.tool_use_id);
    return said;
  };
  let told: string | null = null;
  /** What the task's pane is still to say of its permissions. */
  const notes: string[] = [];
  const noted = function* (): Generator<WorkerEvent> { for (const text of notes.splice(0)) yield { type: 'unmodeled', kind: 'permissions', text }; };
  /** Puts the CLI in the dial's mode: why it is not in it is said once. */
  const follow = async (signal?: AbortSignal): Promise<void> => {
    const why = await mode.take(signal);
    if (why !== null && why !== told) notes.push(why);
    told = why;
  };
  /** What a yes may cover past this call: what the CLI suggests, where its own check is what asks. */
  const offered = ({ toolUseID, suppressAlwaysAllowRule, suggestions }: Parameters<CanUseTool>[2]): readonly PermissionUpdate[] =>
    (raised.delete(toolUseID) || !mode.decides() || suppressAlwaysAllowRule === true ? [] : suggestedIn(suggestions));
  return {
    mode: OWN_MODE[o.profile],
    decides: mode.decides,
    redial: () => { void follow(); },
    hook: async (...call) => {
      // A call the hook could not weigh is asked about.
      const said = await tryCatch(() => asked(...call));
      return said.ok ? said.value : ASKS;
    },
    gate: async (tool, made, options) => {
      const updates = offered(options), id = options.toolUseID, now: Pick<PermissionRequest, 'cliDecidesNow'> = mode.decides() ? { cliDecidesNow: true } : {};
      const input = fromTop(tool, made, { cwd: o.cwd, at: folders.get(id) }), call = callOf(tool, input);
      const put: SpawnOptions['onPermission'] = (req, signal) => held.onPermission({ ...req, ...now, callId: id, ...cliSaid(cli, made) }, signal);
      /** Ruled on as it reads from the top, and run as it was made where nobody edited it. */
      const ruled = async (onPermission: SpawnOptions['onPermission'], as = input): ReturnType<CanUseTool> => {
        const said = await permissionGate({ ...o, ...held, onPermission }, walls)(tool, as, options);
        return said?.behavior === 'allow' && said.updatedInput === as ? { ...said, updatedInput: made } : said;
      };
      const answered = async (): ReturnType<typeof unheld> => {
        if (now.cliDecidesNow === true) return toPerson(tool, options) ? 'person' : 'gate';
        return ownPlan(walls.own, tool, input) ? 'gate' : unheld(id, call, commandOf(tool, made));
      };
      const by = await answered();
      if (by !== 'person') return ruled(put, by === 'look' ? made : input);
      let kept: readonly PermissionUpdate[] = [];
      const result = await ruled(async (req, signal) => {
        const shown = await asYou.asked(call, { ...askedWith(req, options, await lasting(o.cwd, updates)), ...now });
        const said = await put(shown, signal);
        if (said === 'session' || said === 'project') kept = forSession(updates);
        const unsaved = said === 'project' ? await saveRules(o.cwd, forProject(updates)) : null;
        if (unsaved !== null) notes.push(`Your yes holds for this session only, not for the project: ${unsaved}`);
        return answerTo(req, shown, said);
      });
      return result?.behavior === 'allow' && kept.length > 0 ? { ...result, updatedPermissions: [...kept] } : result;
    },
    turn: async function* inMode(turn, signal) {
      asYou.ended(); raised.clear(); folders.clear();
      await follow(signal);
      yield* noted();
      for await (const e of turn) {
        // A yes to the push a command names ends as its result comes back, whatever else runs beside it.
        if (e.type === 'result') { asYou.ended(e.id); folders.delete(e.id); }
        yield* noted();
        yield e;
      }
    },
    env: own.env, close: own.done,
  };
};

export const callsOf = (given: Given): Calls => (given.o.asYou === undefined ? inBox(given) : ownMode(given, given.o.asYou));
