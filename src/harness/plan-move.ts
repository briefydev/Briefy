// Work moves off the worker you chose only on your word: asked once for each move in a folder, the answer kept (`config.planMoves`).
import { clearRole } from '../core/commands.js';
import { tryCatch } from '../core/result.js';
import type { Config } from '../core/config.js';
import type { Asker } from './ask.js';
import type { RoleRow } from './roles.js';

export const MOVE_ON = 'Run it on what is here';
export const WAIT_FOR = 'Wait for my choice';
type Kept = { readonly asker: Pick<Asker, 'ask'>; readonly repo: string; readonly config?: (() => Partial<Pick<Config, 'planMoves'>>) | undefined; readonly save?: ((patch: (now: Config) => Partial<Pick<Config, 'planMoves'>>) => Promise<void>) | undefined };

/** Whether a task whose role row lost your choice (`roles.ts ruled`) may run on what the row names instead. One card, and
 *  one answer, per move: this folder's role onto that model. An answer outside its options keeps nothing and holds this task. */
export const planMoves = (o: Kept): ((row: RoleRow) => Promise<boolean>) & { /** The answer kept for this move, if any. */ readonly kept: (row: RoleRow) => string | undefined } => {
  const said = new Map<string, string>(), asking = new Map<string, Promise<string>>();
  const keyOf = (row: RoleRow): string => `${o.repo} · ${row.role} → ${row.model}`;
  const keptFor = (row: RoleRow): string | undefined => o.config?.().planMoves?.[keyOf(row)] ?? said.get(keyOf(row));
  return Object.assign(async (row: RoleRow) => {
    const key = keyOf(row), kept = keptFor(row);
    if (kept === 'move' || kept === 'wait') return kept === 'move';
    const card = asking.get(key) ?? o.asker.ask(`${row.why}.\n\nRun this folder’s ${row.role} work on ${row.model} instead? Briefy keeps this answer for this move in this folder; ${clearRole(row.role)} chooses what is here.`, [MOVE_ON, WAIT_FOR], { id: `plan-move:${key}`, kind: 'question' }).finally(() => { asking.delete(key); }); asking.set(key, card);
    const answer = await card;
    if (answer !== MOVE_ON && answer !== WAIT_FOR) return false;
    said.set(key, answer === MOVE_ON ? 'move' : 'wait');
    await tryCatch(async () => { await o.save?.((now) => ({ planMoves: { ...now.planMoves, [key]: said.get(key) ?? '' } })); });
    return answer === MOVE_ON;
  }, { kept: keptFor });
};
