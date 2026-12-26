// **A saved pick follows its model's retirement.** It stays until the vendor retires the model or a login that answered
// lists it no longer. Then it moves to the model the vendor names, else to the newest of the gone model's own line and
// never an older one, is saved, and is said once on the bus. A login that did not answer says nothing of its models.
import type { Config } from '../core/config.js';
import { isSignIn, type Catalog, type Family, type SignIn } from '../providers/catalog.js';
import { bareModel, lineOf, ownCodexChat } from '../providers/models.js';
import { familyOfAdapter, splitIdentity } from '../workers/adapter.js';

type Move = { readonly to: string; readonly said: string };

type Saved = { readonly model: string; readonly family: Family; readonly catalog: Catalog; readonly answered: ReadonlySet<Family>; readonly now: number };

/** The model a dated retirement names, once its date has passed and its family lists it — a retirement is its own
 *  family's: the plan's catalog that dated one does not speak for a key's API (task row 63 review). */
const retiredTo = (o: Saved, from: string, listed: readonly string[]): string | null => {
  const retires = o.catalog.facts?.[from]?.retires;
  if (retires?.by !== o.family || Date.parse(retires.at) > o.now) return null;
  const to = bareModel(retires.to);
  return listed.includes(to) ? to : null;
};

/** Where a saved model goes, or null where it stays. */
export const successorOf = (o: Saved): Move | null => {
  const listed = (o.catalog.families[o.family] ?? []).map(bareModel);
  const from = bareModel(o.model);
  const retired = retiredTo(o, from, listed);
  if (retired !== null) return { to: retired, said: `${from} retired` };
  if (!o.answered.has(o.family) || listed.includes(from)) return null;
  const { line, version } = lineOf(from);
  const newer = listed.filter((m) => lineOf(m).line === line && lineOf(m).version > version).sort((a, b) => lineOf(b).version - lineOf(a).version)[0];
  return newer === undefined ? null : { to: newer, said: `${from} is no longer offered` };
};

/** The family and model of a saved chat row or worker identity. Null where no sign-in's list answers for it: a bare
 *  adapter, a local model, an endpoint of yours, and the chat on the installed Codex. */
export const pickOf = (pick: string): { readonly family: SignIn; readonly model: string } | null => {
  if (ownCodexChat(pick)) return null;
  const { adapter, model } = splitIdentity(pick);
  const family = isSignIn(adapter) ? adapter : familyOfAdapter(adapter);
  return model === '' || family === null || !isSignIn(family) ? null : { family, model };
};

export type Picks = { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> };

/** Moves and saves every pick whose model is going. Answers what moved, as one line for the bus, or ''. */
export const movePicks = async (picks: Picks, o: { readonly catalog: Catalog; readonly answered: readonly Family[]; readonly now: number }): Promise<string> => {
  const answered = new Set(o.answered);
  const said = new Set<string>();
  const moved = (pick: string): string => {
    const at = pickOf(pick);
    const next = at === null ? null : successorOf({ ...at, catalog: o.catalog, answered, now: o.now });
    if (at === null || next === null) return pick;
    said.add(`${next.said} · your picks now use ${next.to}`);
    return pick.slice(0, pick.length - at.model.length) + next.to;
  };
  const config = picks.config();
  const front = config.front === null ? null : moved(config.front);
  const roles = Object.fromEntries(Object.entries(config.roles).map(([repo, chosen]) => [repo, Object.fromEntries(Object.entries(chosen).map(([role, pick]) => [role, moved(pick)]))]));
  if (said.size === 0) return '';
  await picks.save({ front, roles });
  return [...said].join(' · ');
};
