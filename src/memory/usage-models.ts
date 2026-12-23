// One call's tokens for each model it ran on, kept beside its one ledger row where it ran on more than one: a sub-agent
// on another model. The row stays the call's whole usage, which every total reads; its parts here sum to it.
//
// Made beside the schema, as `usage-asked.ts` is, not by a version step: an older Briefy still opens this store. The
// trigger is the store's own, so a row an older Briefy forgets takes its parts with it, and its id can be used again.
import type { ModelShare, Usage } from '../providers/types.js';
import { countedAs } from '../core/model-said.js';
import { onFirstUse, type Db } from './db.js';

export const modelsSchema = (db: Db): void => {
  db.exec(`CREATE TABLE IF NOT EXISTS usage_models (usage_id INTEGER NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
    cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost_usd REAL NOT NULL, PRIMARY KEY (usage_id, model));
  CREATE TRIGGER IF NOT EXISTS usage_models_gone AFTER DELETE ON usage BEGIN DELETE FROM usage_models WHERE usage_id = OLD.id; END;`);
};

/** A part of a call as it is booked: its dollars too, none where its route bills none. */
export type PricedShare = ModelShare & { readonly costUsd?: number };
/** The call's row: the model it was started on, any other name its vendor gave that model, and the whole it came to. */
type Whole = { readonly model: string; readonly served: string | undefined; readonly usage: Usage; readonly costUsd: number };
type Part = ModelShare & { readonly costUsd: number };

const minus = (whole: Part, part: Part): Part => ({ model: whole.model, costUsd: whole.costUsd - part.costUsd, usage: {
  input: whole.usage.input - part.usage.input, output: whole.usage.output - part.usage.output,
  cacheRead: whole.usage.cacheRead - part.usage.cacheRead, cacheWrite: whole.usage.cacheWrite - part.usage.cacheWrite } });
const possible = ({ usage: u }: Part): boolean => Math.min(u.input, u.output, u.cacheRead, u.cacheWrite) >= 0;

export const modelsWriter = (db: Db): ((usageId: number, whole: Whole, others: readonly PricedShare[]) => void) => {
  const st = onFirstUse(() => ({ drop: db.prepare('DELETE FROM usage_models WHERE usage_id = ?'), add: db.prepare('INSERT INTO usage_models VALUES (?, ?, ?, ?, ?, ?, ?)') }));
  return (usageId, whole, named) => {
    const others = named.filter((o) => o.model !== whole.model && o.model !== whole.served).map((o) => ({ ...o, costUsd: o.costUsd ?? 0 }));
    // The call's own model has what the others leave of the row, so the parts cannot miss it.
    const own = others.reduce(minus, { ...whole, model: countedAs(whole.model, whole.served) });
    st().drop.run(usageId);
    if (others.length === 0 || !possible(own)) return;
    for (const { model, usage: u, costUsd } of [own, ...others]) st().add.run(usageId, model, u.input, u.output, u.cacheRead, u.cacheWrite, costUsd);
  };
};
