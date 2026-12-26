// Serialize room creation, and return the terminal's actual answers rather than optimistic acknowledgements.
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { frameParams } from '../core/rpc.js';
import type { Worker } from './adapter.js';
import type { Underway } from './first-hook.js';
import type { HookOff } from './hook-off.js';
import type { LeftAsking } from './keeper-left.js';
import { keeperNews, keeperOpen, keeperSize, type KeeperOpen } from './keeper-wire.js';
import { KEYS_UNSENT, TEXT_WAITS, type TrustAsked } from './trust-asked.js';

export type HeldRoom = { readonly worker: Worker; readonly data: KeeperOpen; readonly news: Map<string, z.infer<typeof keeperNews>>;
  /** Whether it runs with no sandbox. */
  readonly open: boolean;
  /** What its row was told once. */
  readonly told: Set<string>;
  /** The id it was asked for with, where its program has another. */
  readonly askedAs?: string;
  /** What waits for the user's answer to a question of its CLI's about trust, and says so on its row. */
  readonly trust?: { readonly waits: TrustAsked; readonly say: (line: string) => void };
  /** Whether the user has Briefy's hook switched off in its CLI, as its row says. */
  readonly off?: HookOff;
  /** Closes it and its proxy, once however often it is called. It takes no more input from the moment this is called.
   *  `first`: done before its program is closed. */
  readonly end: (first?: () => Promise<unknown>) => Promise<void>; readonly ending: () => boolean };
/** A session's end: its program closed whatever `first` met, then its proxy. What the program left running goes on, as it does when a terminal
 *  closes. An end that failed is tried again by the next call. */
export const endOf = (worker: Pick<Worker, 'close'>, closeProxy: () => void): Pick<HeldRoom, 'end' | 'ending'> => {
  let began = false, running: Promise<void> | null = null;
  const close = async (first?: () => Promise<unknown>): Promise<void> => { try { if (first !== undefined) await tryCatch(first); await worker.close(); } catch (e) { running = null; throw e; } finally { closeProxy(); } };
  return { ending: () => began, end: (first) => { began = true; return running ??= close(first); } };
};
/** Ends a session and forgets it, but not another opened under its id meanwhile. `closing`: told of one with no sandbox
 *  while its program still runs. */
export const endRoom = async (rooms: Map<string, HeldRoom>, workerId: string, h: HeldRoom, closing?: LeftAsking['closing']): Promise<void> => {
  await h.end(h.open ? async () => closing?.(workerId) : undefined);
  if (rooms.get(workerId) === h) rooms.delete(workerId);
};
/** How a live session was started; null where none is. */
const runsOf = (h: HeldRoom | undefined): 'open' | 'sandboxed' | null => {
  if (h === undefined || h.ending() || h.worker.screen?.live() !== true) return null;
  return h.open ? 'open' : 'sandboxed';
};
type Answer = Result<unknown, string>;
const INPUT: ReadonlySet<string> = new Set(['keys', 'type', 'draft']);
type Input = { readonly workerId: string; readonly value?: unknown };
type Operation = (h: HeldRoom, input: Input) => Promise<Answer>;
/** Text put into a session's input line, or kept while its CLI asks about trust. */
const drafted: Operation = async ({ worker, trust }, { value }) => {
  const text = z.object({ ask: z.string(), evidence: z.string() }).parse(value);
  if (trust?.waits.undecided() !== true) return ok(await worker.draft?.(text) ?? false);
  trust.waits.keep([text.ask, text.evidence].filter((part) => part !== '').join('\n'));
  trust.say(TEXT_WAITS);
  return ok(true);
};
/** An open that is not answered yet. */
type Opening = { readonly work: Promise<Answer>; readonly closes: AbortController; readonly shown: Promise<unknown>; readonly now: () => Pick<HeldRoom, 'worker'> | null; readonly sized: (size: unknown) => void };
const opening = (start: (at: Underway) => Promise<Answer>): Opening => {
  const closes = new AbortController(), first = Promise.withResolvers<undefined>();
  let worker: Worker | null = null, size: z.infer<typeof keeperSize> | null = null;
  const fit = (): void => { if (size !== null) worker?.screen?.resize(size); };
  const work = start({ closes: closes.signal, shows: (one) => { worker = one; fit(); first.resolve(undefined); } });
  return { work, closes, shown: first.promise, now: () => (worker === null ? null : { worker }), sized: (value) => { size = keeperSize.parse(value); fit(); } };
};
/** What reaches a program whose hook is still waited for: a look at its screen, and the size of its pane. */
const SHOWN: ReadonlySet<string> = new Set(['frame', 'view', 'resize']);
/** Waits for an open to be answered, or answers from the program it shows. A close ends it. */
const during = async (method: string, { value }: Input, one: Opening): Promise<Answer | null> => {
  if (method === 'close') one.closes.abort();
  if (!SHOWN.has(method)) { await tryCatch(() => one.work); return null; }
  if (method === 'resize') one.sized(value);
  await tryCatch(() => Promise.race([one.work, one.shown]));
  const h = one.now();
  return h === null ? null : screenCall(method, h, value);
};
/** Keys for a program whose start is still waited for go only where they answer its question. */
const waits = ({ trust }: Pick<HeldRoom, 'trust'>, method: string, value: unknown): boolean => {
  if (method !== 'keys' && method !== 'type') return false;
  return trust?.waits.takes(method === 'keys' ? Buffer.from(z.base64().parse(value), 'base64') : Buffer.from(z.string().parse(value))) === false;
};
const screenCall = async (method: string, h: Pick<HeldRoom, 'worker'>, value: unknown): Promise<Answer> => {
  const screen = h.worker.screen;
  if (screen === undefined) return err('this room has no terminal');
  if (method === 'frame') return screen.frame(frameParams.shape.since.parse(value));
  if (method === 'view') return screen.view();
  if (method === 'keys') { screen.type(Buffer.from(z.base64().parse(value), 'base64')); return ok('typed'); }
  if (method === 'type') { screen.type(Buffer.from(z.string().parse(value))); return ok('typed'); }
  if (method === 'resize') return ok(screen.resize(keeperSize.parse(value)));
  return err('unknown room holder operation');
};
export const keeperOperations = (rooms: Map<string, HeldRoom>, open: (s: KeeperOpen, at: Underway) => Promise<Answer>, { closed, moved, closing }: { readonly closed: (workerId: string) => void; readonly closing?: LeftAsking['closing']; /** Its task is no longer the user's own, whether or not a session of it is held. */ readonly moved: (workerId: string) => void }): ((method: string, value: unknown) => Promise<Answer>) => {
  const underway = new Map<string, Opening>();
  const operations: Readonly<Record<string, Operation>> = {
    close: async (h, input) => { await endRoom(rooms, input.workerId, h, closing); return ok('closed'); },
    // Its task is no longer the user's own. A session in the sandbox is not touched.
    endOpen: async (h, input) => { if (!h.open) return ok('kept'); closed(input.workerId); await endRoom(rooms, input.workerId, h); moved(input.workerId); return ok('closed'); },
    draft: drafted,
    // Keys typed before the program was heard, which its question about trust may have been waiting for.
    unsent: ({ trust }) => { trust?.say(KEYS_UNSENT); return Promise.resolve(ok('kept back')); },
  };
  /** After the open asked before it, whatever became of that one: its own caller hears it. Its place is taken at once, so
   *  two asked together are not both started. */
  const openOne = async (s: KeeperOpen): Promise<Answer> => {
    const previous = underway.get(s.workerId)?.work;
    const one = opening((at) => (previous === undefined ? open(s, at) : tryCatch(() => previous).then(() => open(s, at))));
    underway.set(s.workerId, one);
    try { return await one.work; } finally { if (underway.get(s.workerId) === one) underway.delete(s.workerId); }
  };
  const onHeld = async (method: string, input: Input): Promise<Answer> => {
    if (method === 'close') closed(input.workerId);
    if (method === 'endOpen') moved(input.workerId);
    const h = rooms.get(input.workerId);
    if (method === 'runs') return ok(runsOf(h));
    if (h === undefined) return err('this room is not held');
    if (INPUT.has(method) && h.ending()) return err('this session is closing');
    if (waits(h, method, input.value)) return ok('kept');
    const operation = operations[method];
    return operation === undefined ? screenCall(method, h, input.value) : operation(h, input);
  };
  return async (method, value) => {
    if (method === 'open') return openOne(keeperOpen.parse(value));
    const input = z.object({ workerId: z.string(), value: z.unknown().optional() }).parse(value);
    for (let one = underway.get(input.workerId); one !== undefined; one = underway.get(input.workerId)) {
      const early = await during(method, input, one);
      if (early !== null) return early;
    }
    // Nothing is awaited before this: an open that comes right after a close has to find the session ending.
    return onHeld(method, input);
  };
};
