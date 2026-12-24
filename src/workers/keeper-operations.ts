// Serialize room creation, and return the terminal's actual answers rather than optimistic acknowledgements.
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { frameParams } from '../core/rpc.js';
import type { Worker } from './adapter.js';
import type { LeftAsking } from './keeper-left.js';
import { keeperNews, keeperOpen, keeperSize, type KeeperOpen } from './keeper-wire.js';

export type HeldRoom = { readonly worker: Worker; readonly data: KeeperOpen; readonly news: Map<string, z.infer<typeof keeperNews>>;
  /** Whether it runs with no sandbox. */
  readonly open: boolean;
  /** What its row was told once. */
  readonly told: Set<string>;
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
const screenCall = async (method: string, h: HeldRoom, value: unknown): Promise<Answer> => {
  const screen = h.worker.screen;
  if (screen === undefined) return err('this room has no terminal');
  if (method === 'frame') return screen.frame(frameParams.shape.since.parse(value));
  if (method === 'view') return screen.view();
  if (method === 'keys') { screen.type(Buffer.from(z.base64().parse(value), 'base64')); return ok('typed'); }
  if (method === 'type') { screen.type(Buffer.from(z.string().parse(value))); return ok('typed'); }
  if (method === 'resize') return ok(screen.resize(keeperSize.parse(value)));
  return err('unknown room holder operation');
};
export const keeperOperations = (rooms: Map<string, HeldRoom>, open: (s: KeeperOpen) => Promise<Answer>, { closed, moved, closing }: { readonly closed: (workerId: string) => void; readonly closing?: LeftAsking['closing']; /** Its task is no longer the user's own, whether or not a session of it is held. */ readonly moved: (workerId: string) => void }): ((method: string, value: unknown) => Promise<Answer>) => {
  const opening = new Map<string, Promise<Answer>>();
  const operations: Readonly<Record<string, Operation>> = {
    close: async (h, input) => { await endRoom(rooms, input.workerId, h, closing); return ok('closed'); },
    // Its task is no longer the user's own. A session in the sandbox is not touched.
    endOpen: async (h, input) => { if (!h.open) return ok('kept'); closed(input.workerId); await endRoom(rooms, input.workerId, h); moved(input.workerId); return ok('closed'); },
    draft: async (h, input) => ok(await h.worker.draft?.(z.object({ ask: z.string(), evidence: z.string() }).parse(input.value)) ?? false),
  };
  /** After the open asked before it, whatever became of that one: its own caller hears it. Its place is taken at once, so
   *  two asked together are not both started. */
  const openOne = async (s: KeeperOpen): Promise<Answer> => {
    const previous = opening.get(s.workerId);
    const work = previous === undefined ? open(s) : tryCatch(() => previous).then(() => open(s));
    opening.set(s.workerId, work);
    try { return await work; } finally { if (opening.get(s.workerId) === work) opening.delete(s.workerId); }
  };
  return async (method, value) => {
    if (method === 'open') return openOne(keeperOpen.parse(value));
    const input = z.object({ workerId: z.string(), value: z.unknown().optional() }).parse(value);
    for (let pending = opening.get(input.workerId); pending !== undefined; pending = opening.get(input.workerId)) await tryCatch(() => pending);
    if (method === 'close') closed(input.workerId);
    if (method === 'endOpen') moved(input.workerId);
    const h = rooms.get(input.workerId);
    if (method === 'runs') return ok(runsOf(h));
    if (h === undefined) return err('this room is not held');
    if (INPUT.has(method) && h.ending()) return err('this session is closing');
    const operation = operations[method];
    return operation === undefined ? screenCall(method, h, input.value) : operation(h, input);
  };
};
