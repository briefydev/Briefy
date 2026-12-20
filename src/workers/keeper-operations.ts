// Serialize room creation, and return the terminal's actual answers rather than optimistic acknowledgements.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { frameParams } from '../core/rpc.js';
import type { Worker } from './adapter.js';
import { keeperNews, keeperOpen, keeperSize, type KeeperOpen } from './keeper-wire.js';

export type HeldRoom = { readonly worker: Worker; readonly data: KeeperOpen; readonly news: Map<string, z.infer<typeof keeperNews>>; readonly closeProxy: () => void };
type Answer = Result<unknown, string>;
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
export const keeperOperations = (rooms: Map<string, HeldRoom>, open: (s: KeeperOpen) => Promise<Answer>): ((method: string, value: unknown) => Promise<Answer>) => {
  const opening = new Map<string, Promise<Answer>>();
  const operations: Readonly<Record<string, Operation>> = {
    close: async (h, input) => { await h.worker.close(); h.closeProxy(); rooms.delete(input.workerId); return ok('closed'); },
    draft: async (h, input) => ok(await h.worker.draft?.(z.object({ ask: z.string(), evidence: z.string() }).parse(input.value)) ?? false),
  };
  const openOne = async (s: KeeperOpen): Promise<Answer> => {
    const previous = opening.get(s.workerId);
    if (previous !== undefined) await previous;
    const work = open(s);
    opening.set(s.workerId, work);
    try { return await work; } finally { if (opening.get(s.workerId) === work) opening.delete(s.workerId); }
  };
  return async (method, value) => {
    if (method === 'open') return openOne(keeperOpen.parse(value));
    const input = z.object({ workerId: z.string(), value: z.unknown().optional() }).parse(value);
    const pending = opening.get(input.workerId);
    if (pending !== undefined) await pending;
    const h = rooms.get(input.workerId);
    if (h === undefined) return err('this room is not held');
    const operation = operations[method];
    return operation === undefined ? screenCall(method, h, input.value) : operation(h, input);
  };
};
