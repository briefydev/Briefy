// **A saved pick follows its model's retirement** (task row 63; the owner, 2026-10-04: "whatever providers we are using
// they keep on changing or updating their models"). A model the front or a role was pinned to stays the pick until the
// vendor says it is going: the second vendor dates a retirement and names the model to move to ("GPT-5.5 retires on
// October 14, 2026. Switch to GPT-6.1 Sol", its catalog on 2026-10-04), and a login whose list no longer carries a model
// says so by leaving it out. Then the pick moves — to the named model once the date has passed, else to the newest of the
// gone model's own line, never to an older one — is saved, and is said once on the bus. A choice is never moved while
// its model is offered: the vendor's newer model is the default's to follow (`front.ts`), not a pick's. Only a family
// whose door answered this time can say a model is gone: one that did not answer kept its last list, and one whose login
// lapsed lists nothing at all.
import type { Config } from '../core/config.js';
import { isSignIn, type Catalog, type Family, type SignIn } from '../providers/catalog.js';
import { OWN_CLI_CHAT } from '../providers/index.js';
import { bareModel, lineOf } from '../providers/models.js';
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

/** A saved pick's family and model: a front candidate (`codex-thread:gpt-5.5`) or a worker identity
 *  (`codex:gpt-5.5`), whose adapter runs on a family's login. Null for a bare adapter, and for a local model or an
 *  endpoint of the developer's own — theirs to keep, not a vendor's to retire. Null too for the installed CLI's own row
 *  (`OWN_CLI_CHAT`): its `cli` is no model, and looked up as one it was never in its sign-in's list (2026-11-24). */
export const pickOf = (pick: string): { readonly family: SignIn; readonly model: string } | null => {
  if (pick === OWN_CLI_CHAT) return null;
  const { adapter, model } = splitIdentity(pick);
  const family = isSignIn(adapter) ? adapter : familyOfAdapter(adapter);
  return model === '' || family === null || !isSignIn(family) ? null : { family, model };
};

export type Picks = { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> };

/** Every saved pick whose model the catalog says is going, moved and saved; what moved, as one line for the bus — '' where
 *  nothing did. */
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
