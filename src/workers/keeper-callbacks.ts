// A resident process cannot decide a new rule or browser action from an old daemon's state.
import { z } from 'zod';
import { planHeard } from '../providers/plan-limits.js';
import { stampedSchema } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import type { RoomSpawn, SpawnOptions } from './adapter.js';
import { ON_CARD, type RoomPush, type StartedPush } from './session-calls.js';
import { answerAsk, askSchema } from './browser-asks.js';
import { keeperLimit, keeperNews, keeperPush } from './keeper-wire.js';
import { PUSH_NOT_ASKED } from './keeper-push.js';
import { openaiPlanState, openaiToken } from './openai-plan.js';
import { PROTOCOL } from './keeper-place.js';

const MAX_PORT = 65535;
/** A permission request as `describePermission` made it on the holder. */
const permissionShape = z.object({ tool: z.string(), input: z.unknown(), what: z.string(), blastRadius: z.string(), reversible: z.boolean() });

/** `protocol`: the holder the room is on (scale step 3), so a holder lost tells its own rooms alone. */
type Callbacks = { readonly options: SpawnOptions; readonly room: RoomSpawn; /** Whether it runs with no sandbox, once its holder answered. */ readonly open: () => Promise<boolean>; protocol: number };
const callbacks = new Map<string, Callbacks>();
/** A push that no room here asks about, put to the user where its task is known (`session-left.ts`); undefined elsewhere. */
export type LeftPush = (workerId: string, push: StartedPush, signal?: AbortSignal) => ReturnType<RoomPush> | undefined;
const leftPushes = new Set<LeftPush>();
export const hearLeft = (put: LeftPush): (() => void) => { leftPushes.add(put); return () => { leftPushes.delete(put); }; };
const pushShape = z.object({ workerId: z.string(), push: keeperPush });
const leftPush = (value: unknown, signal?: AbortSignal): ReturnType<LeftPush> => {
  const { workerId, push } = pushShape.parse(value);
  for (const put of leftPushes) { const asked = put(workerId, push, signal); if (asked !== undefined) return asked; }
  return undefined;
};
type Handle = (value: unknown, at: Callbacks, signal?: AbortSignal) => Promise<Result<unknown, string>>;
const handOver = z.object({ agent: z.string(), by: z.string(), why: z.string(), instead: z.string(), once: z.literal(true).optional() });
/** `call` comes with one of a session with no sandbox: a worker's rules are none of its, so it moves its HEAD as the user does. */
const callShape = z.object({ id: z.string(), log: z.string(), cwd: z.string(), parent: z.string().nullish(), handOver: handOver.optional(), unasked: z.literal(true).optional() }), judged = z.object({ tool: z.string(), input: z.unknown() });
const judge: Handle = async (value, at) => {
  const { call, ...said } = judged.extend({ call: callShape.optional() }).parse(value);
  if (call === undefined) return ok(at.options.forbid(said.tool, said.input));
  // Its holder reads the call itself where nothing here does.
  return at.room.asks === undefined ? err('the daemon does not read this session’s calls') : ok(await at.room.asks({ ...said, ...call }));
};
const onCard: Handle = async (value, at, signal) => {
  const { call, ...said } = judged.extend({ call: callShape }).parse(value);
  return at.room.card === undefined ? err('the daemon has no card for this session’s calls') : ok(await at.room.card({ ...said, ...call }, signal));
};
const handles = {
  judge, [ON_CARD]: onCard,
  egress: async (value, at) => {
    const call = z.object({ host: z.string(), workerId: z.string(), port: z.number().int().min(1).max(MAX_PORT).optional(), tunnel: z.literal(true).optional() }).parse(value);
    return ok(await at.options.allowHost?.({ host: call.host, workerId: call.workerId, ...(call.port === undefined ? {} : { port: call.port }), ...(call.tunnel === undefined ? {} : { tunnel: call.tunnel }) }) ?? false);
  },
  browser: async (value, at, signal) => {
    const call = z.object({ ask: askSchema }).parse(value);
    return ok(await answerAsk(at.options.browser, call.ask, signal));
  },
  // A room's permission dialog, as a card (`room-terminal.ts permitted`): your allow or deny, or null to leave it to the Mac.
  permission: async (value, at, signal) => {
    const call = z.object({ req: permissionShape }).parse(value);
    return ok(at.room.permit === undefined ? null : await at.room.permit(call.req, signal ?? new AbortController().signal, await at.open() ? { here: true } : {}));
  },
  // A push of a session with no sandbox: null lets it go, else why it did not.
  push: async (value, at, signal) => {
    // A room in the sandbox starts no git that asks: this is of an earlier session of its task, left running.
    return ok(at.room.push === undefined ? await (leftPush(value, signal) ?? PUSH_NOT_ASKED) : await at.room.push(pushShape.parse(value).push, signal));
  },
  news: async (value, at) => {
    const call = z.object({ news: keeperNews }).parse(value);
    // Only its end is still news of the session: the rest is of a program that no longer speaks for it.
    if (call.news.kind !== 'exit' && hasLeft(at)) return ok(null);
    const context = await at.room.told(call.news) ?? null;
    return ok(hasLeft(at) ? null : context);
  },
  event: (value, at) => {
    const call = z.object({ event: stampedSchema }).parse(value);
    at.options.bus.emit(call.event);
    return Promise.resolve(ok('heard'));
  },
} satisfies Readonly<Record<string, Handle>>;
export type Callback = keyof typeof handles;

const hasLeft = (at: Callbacks): boolean => at.room.leaves?.aborted === true;
/** What each call of a session is answered once its task goes on in another program. `news` gives it nothing back, and `event` only says what happened. */
const LEFT: Readonly<Record<Callback, Result<unknown, string> | 'goes on'>> = {
  judge: err(MOVED_CALL), [ON_CARD]: err(MOVED_CALL), egress: ok(false), browser: err(MOVED_CALL), permission: ok(null), push: ok(MOVED_CALL), news: 'goes on', event: 'goes on',
};
const isCallback = (method: string): method is Callback => Object.hasOwn(handles, method);
/** One call of a session: given up as the session leaves, whatever it would have been answered. */
const answered = async (method: Callback, value: unknown, at: Callbacks, signal?: AbortSignal): Promise<Result<unknown, string>> => {
  const over = LEFT[method], { leaves } = at.room;
  const handle: Handle = handles[method];
  if (over === 'goes on' || leaves === undefined) return handle(value, at, signal);
  if (leaves.aborted) return over;
  const said = await handle(value, at, AbortSignal.any([leaves, ...(signal === undefined ? [] : [signal])]));
  return hasLeft(at) ? over : said;
};

export const registerKeeper = (options: SpawnOptions, room: RoomSpawn, open: () => Promise<boolean> = () => Promise.resolve(false)): { readonly unregister: () => void; readonly on: (protocol: number) => void } => {
  const at: Callbacks = { options, room, open, protocol: PROTOCOL };
  callbacks.set(options.workerId, at);
  return { unregister: () => { if (callbacks.get(options.workerId) === at) callbacks.delete(options.workerId); }, on: (protocol) => { at.protocol = protocol; } };
};
const unattached = async (method: string, value: unknown, signal?: AbortSignal): Promise<Result<unknown, string>> => {
  const asked = method === 'push' ? leftPush(value, signal) : undefined;
  return asked === undefined ? err('the daemon has not reattached this room') : ok(await asked);
};
/** What the daemon answers the holder of `protocol`. */
export const hearKeeperOn = (protocol: number) => async (method: string, value: unknown, signal?: AbortSignal): Promise<Result<unknown, string>> => {
  if (method === 'limit') { planHeard(keeperLimit.parse(value)); return ok('heard'); }
  if (method === 'lost') {
    for (const at of [...callbacks.values()].filter((c) => c.protocol === protocol)) {
      await at.room.told({ kind: 'exit', code: null, said: 'the room holder disconnected; its terminal is unavailable' });
      at.options.bus.emit({ type: 'worker.screen', workerId: at.options.workerId, seq: 0 });
    }
    return ok('disconnected');
  }
  if (method === 'token') {
    const ask = z.object({ turnedAway: z.string().nullable() }).parse(value);
    return ok({ token: await openaiToken(ask.turnedAway ?? undefined), ...openaiPlanState() });
  }
  const who = z.object({ workerId: z.string() }).parse(value);
  const at = callbacks.get(who.workerId);
  return at === undefined || !isCallback(method) ? unattached(method, value, signal) : answered(method, value, at, signal);
};
