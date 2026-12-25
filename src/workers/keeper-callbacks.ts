// A resident process cannot decide a new rule or browser action from an old daemon's state.
import { z } from 'zod';
import { planHeard } from '../providers/plan-limits.js';
import { stampedSchema } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import type { RoomSpawn, SpawnOptions } from './adapter.js';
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
type Handle = (value: unknown, at: Callbacks, signal?: AbortSignal) => Promise<Result<unknown, string>>;
const handles = {
  judge: (value, at) => {
    const call = z.object({ tool: z.string(), input: z.unknown() }).parse(value);
    return Promise.resolve(ok(at.options.forbid(call.tool, call.input)));
  },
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
    const call = z.object({ push: keeperPush }).parse(value);
    return ok(at.room.push === undefined ? PUSH_NOT_ASKED : await at.room.push(call.push, signal));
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
  judge: err(MOVED_CALL), egress: ok(false), browser: err(MOVED_CALL), permission: ok(null), push: ok(MOVED_CALL), news: 'goes on', event: 'goes on',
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
  return at === undefined || !isCallback(method) ? err('the daemon has not reattached this room') : answered(method, value, at, signal);
};
