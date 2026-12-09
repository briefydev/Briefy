// The form data that may cross a client replacement. Keys and pending requests stay out of the handoff.
import { z } from 'zod';
import { roomClisResult } from '../core/rpc.js';
import type { NewPick } from '../ui/new-form.js';
import type { RowMenuAct } from '../ui/screens/row-menu.js';

const asks = z.object({ kind: z.enum(['merge', 'pr', 'stop', 'remove']), taskId: z.string() });
const action: z.ZodType<RowMenuAct> = z.lazy(() => z.union([
  z.object({ kind: z.literal('form'), form: z.enum(['switch', 'rename', 'tell', 'into']), taskId: z.string(), then: action.optional() }).transform(({ then, ...rest }) => ({ ...rest, ...(then === undefined ? {} : { then }) })),
  z.object({ kind: z.literal('line'), text: z.string(), finish: z.boolean(), shown: z.string() }),
  z.object({ kind: z.literal('call'), method: z.string(), taskId: z.string() }),
  z.object({ kind: z.enum(['open', 'answer', 'editor']), taskId: z.string() }),
  z.object({ kind: z.literal('copy'), text: z.string(), what: z.string() }),
  z.object({ kind: z.literal('browser'), url: z.string() }),
]).and(z.object({ asks: asks.optional() })).transform(({ asks, ...rest }) => ({ ...rest, ...(asks === undefined ? {} : { asks }) })));

const line = z.union([
  z.object({ kind: z.literal('folder'), host: z.string() }),
  z.object({ kind: z.enum(['rename', 'tell', 'into']), taskId: z.string(), then: action.optional() }).transform(({ then, ...rest }) => ({ ...rest, ...(then === undefined ? {} : { then }) })),
]);
const panel = z.object({ filter: z.string(), at: z.number(), more: z.literal(true).optional() }).transform(({ more, ...rest }) => ({ ...rest, ...(more === undefined ? {} : { more }) }));
const open = z.object({ taskId: z.string(), cli: z.string(), word: z.string(), brief: z.string(), name: z.string().optional() }).transform(({ name, ...rest }) => ({ ...rest, ...(name === undefined ? {} : { name }) }));
const pick = z.object({
  on: z.string(), offers: roomClisResult, model: z.number(), effort: z.number(),
  read: z.literal(true).optional(), worker: z.string().optional(), fallback: z.literal(true).optional(),
  row: z.enum(['cli', 'model', 'effort']).optional(), inRows: z.literal(true).optional(), panel: panel.optional(),
  agents: z.literal(true).optional(), open: z.array(open).optional(), line: line.optional(), refused: z.string().optional(),
  switching: z.object({ taskId: z.string(), from: z.string(), room: z.boolean() }).optional(),
});
type Picked = z.infer<typeof pick>;
const workerOf = (p: Picked): Partial<NewPick> => ({
  ...(p.read === undefined ? {} : { read: p.read }),
  ...(p.worker === undefined ? {} : { worker: p.worker }),
  ...(p.fallback === undefined ? {} : { fallback: p.fallback }),
});
const navigationOf = (p: Picked): Partial<NewPick> => ({
  ...(p.row === undefined ? {} : { row: p.row }),
  ...(p.inRows === undefined ? {} : { inRows: p.inRows }),
  ...(p.panel === undefined ? {} : { panel: p.panel }),
});
const targetOf = (p: Picked): Partial<NewPick> => ({
  ...(p.agents === undefined ? {} : { agents: p.agents }),
  ...(p.open === undefined ? {} : { open: p.open }),
  ...(p.line === undefined ? {} : { line: p.line }),
  ...(p.switching === undefined ? {} : { switching: p.switching }),
  ...(p.refused === undefined ? {} : { refused: p.refused }),
});
export const reloadPick = pick.transform((p): NewPick => ({ on: p.on, offers: p.offers, model: p.model, effort: p.effort, ...workerOf(p), ...navigationOf(p), ...targetOf(p) }));

export const pickForReload = (pick: NewPick | undefined): NewPick | undefined => {
  if (pick === undefined) return undefined;
  const refused = pick.opening === true ? 'Reloaded while waiting for a reply. Check its result before trying again.' : pick.key ? 'Reloaded — paste the key again to continue.' : pick.refused;
  return reloadPick.parse({ ...pick, refused });
};
