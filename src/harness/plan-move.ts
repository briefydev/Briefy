// Work moves off the worker you chose only on your word: asked once per folder, the answer kept (`config.planMoves`).
import { tryCatch } from '../core/result.js';
import type { Config } from '../core/config.js';
import type { Asker } from './ask.js';
import type { RoleRow } from './roles.js';

export const MOVE_ON = 'Run it on what is here';
export const WAIT_FOR = 'Wait for my choice';
type Kept = { readonly asker: Pick<Asker, 'ask'>; readonly repo: string; readonly config?: (() => Partial<Pick<Config, 'planMoves'>>) | undefined; readonly save?: ((patch: (now: Config) => Partial<Pick<Config, 'planMoves'>>) => Promise<void>) | undefined };

/** Whether a task whose role row lost your choice (`roles.ts ruled`) may run on what the row names instead. One card for
 *  every task meeting it until answered; an answer outside its options keeps nothing and holds this task only. */
export const planMoves = (o: Kept): ((row: RoleRow) => Promise<boolean>) => {
  let said = '';
  let asking: Promise<string> | null = null;
  return async (row) => {
    const kept = o.config?.().planMoves?.[o.repo] ?? said;
    if (kept === 'move' || kept === 'wait') return kept === 'move';
    asking ??= o.asker.ask(`${row.why}.\n\nRun this folder’s ${row.role} work on ${row.model} instead? Briefy keeps this answer for this folder; /role ${row.role} auto chooses what is here.`, [MOVE_ON, WAIT_FOR], { id: `plan-move:${o.repo}`, kind: 'question' }).finally(() => { asking = null; });
    const answer = await asking;
    if (answer !== MOVE_ON && answer !== WAIT_FOR) return false;
    said = answer === MOVE_ON ? 'move' : 'wait';
    await tryCatch(async () => { await o.save?.((now) => ({ planMoves: { ...now.planMoves, [o.repo]: said } })); });
    return said === 'move';
  };
};
