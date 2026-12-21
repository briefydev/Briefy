// The preferences in force for a repo (task row 93, `core/prefer.ts`): read off the rules that repo sees — its own rows
// first, said for it or shipped in its `.briefy.json`, then the ones held everywhere — the newest of each kind first. A
// preference is a rule like any other, so where it holds is the curator's answer (`curator.ts proposeRuleHere`); this only
// reads, and every place that acts on one asks it: the merge, the pull request, the curator's default, the settings view.
import { COAUTHOR_OFF, DECLARATION, preferenceOf, type MergeWay, type Preference } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import type { Memory } from './store-memories.js';
import type { Store } from './store.js';

/** One preference in force, and the rule that says it: its id for `/forget`, where it holds (its repo, or null for every
 *  repo), and where it came from — `.briefy.json` is the team's. */
export type Held<T> = { readonly value: T; readonly id: number; readonly text: string; readonly repo: string | null; readonly source: string };

export type Preferences = {
  readonly coauthor: Held<'on' | 'off'> | null;
  readonly into: Held<string> | null;
  readonly way: Held<MergeWay> | null;
  readonly fresh: Held<'here' | 'everywhere'> | null;
};

type Read = { readonly p: Preference; readonly m: Memory };

const heldAs = <T>(r: Read, value: T): Held<T> => ({ value, id: r.m.id, text: r.m.text, repo: r.m.repo, source: r.m.source });

/** A repo's own rule before one held everywhere — the narrower word is the one meant here — then the newest. */
const narrowestFirst = (a: Memory, b: Memory): number => Number(b.repo !== null) - Number(a.repo !== null) || b.at - a.at;

/** **The team's no on the co-author line wins** (the owner, 2026-10-15): a `never` its `.briefy.json` ships holds over
 *  any `allow` of yours, the newer one kept for this repo too — the curator keeps both, and newest-first let yours turn
 *  the team's off (measured). Your own `never` needs no help: off is off whoever said it. */
const teamRefuses = (r: Read): boolean => r.p.kind === 'coauthor' && !r.p.allow && r.m.source === DECLARATION;

/** The rule in force on the co-author line: the team's `never`, else the narrowest, then the newest. */
const coauthorOf = (read: readonly Read[]): Read | undefined => read.find(teamRefuses) ?? read.find((r) => r.p.kind === 'coauthor');

/** The preferences these rules hold: the narrowest, then the newest, of each kind. */
const inForce = (rules: readonly Memory[]): Preferences => {
  const read = [...rules].sort(narrowestFirst).flatMap((m): Read[] => {
    const p = preferenceOf(m.text);
    return p === null ? [] : [{ p, m }];
  });
  const of = (kind: Preference['kind']): Read | undefined => read.find((r) => r.p.kind === kind);
  const coauthor = coauthorOf(read);
  const into = of('into');
  const way = of('way');
  const fresh = of('fresh');
  return {
    coauthor: coauthor?.p.kind === 'coauthor' ? heldAs(coauthor, coauthor.p.allow ? ('on' as const) : ('off' as const)) : null,
    into: into?.p.kind === 'into' ? heldAs(into, into.p.branch) : null,
    way: way?.p.kind === 'way' ? heldAs(way, way.p.way) : null,
    fresh: fresh?.p.kind === 'fresh' ? heldAs(fresh, fresh.p.where) : null,
  };
};

/** Where a setting the dialog keeps came from (`core/setting.ts`): no row, so nothing to `/forget`. */
const SETTING = 'setting';
const fromSetting = <T>(held: { readonly value: T; readonly here: boolean } | null, repo: string): Held<T> | null =>
  held === null ? null : { value: held.value, id: 0, text: '', repo: held.here ? repo : null, source: SETTING };

/** The team's `never` on the co-author line, which holds over your setting too. */
const teamOff = (rules: Preferences): Preferences['coauthor'] => (rules.coauthor?.source === DECLARATION && rules.coauthor.value === 'off' ? rules.coauthor : null);

/** The preferences in force for a repo: a setting where one is kept, over a rule. */
export const preferencesFor = (store: Pick<Store, 'byKind'>, repo?: string): Preferences => {
  const rows = store.byKind('rule', repo);
  const rules = inForce(rows.ok ? rows.value : []);
  const at = repo ?? '';
  return {
    coauthor: teamOff(rules) ?? fromSetting(settingIn('coauthor', at), at) ?? rules.coauthor,
    into: fromSetting(settingIn('into', at), at) ?? rules.into,
    way: fromSetting(settingIn('way', at), at) ?? rules.way,
    fresh: fromSetting(settingIn('fresh', at), at) ?? rules.fresh,
  };
};

/** **The co-author line is off until a rule turns it on** (task row 97; the owner, 2026-10-08: "coauthor off by default"):
 *  with no rule of yours on it, the rules a reader is handed hold `never add co-author lines` as Briefy's own — the judge
 *  refuses a commit carrying one, and every worker's brief says so — exactly as the rule does when you say it. Id 0 is
 *  no row: there is nothing to `/forget`, and `allow co-author lines` is what takes it away. */
const COAUTHOR_DEFAULT: Memory = { id: 0, at: 0, kind: 'rule', text: COAUTHOR_OFF, tags: [], source: 'default', provenance: 'user', confidence: 1, expiresAt: null, why: 'Briefy’s default', confirmed: 0, repo: null };

/** The rules a repo sees, as the judge and a worker's brief hold them: Briefy's default where no rule of yours speaks to
 *  the co-author line, and else the one rule in force on it — the team's `never`, then this project's, then the newest —
 *  so a brief is never handed both your `allow` and the team's `never`. */
export const withDefaults = (rules: readonly Memory[], repo = ''): readonly Memory[] => {
  const held = inForce(rules).coauthor;
  const set = held?.source === DECLARATION ? undefined : settingIn('coauthor', repo)?.value;
  if (set !== undefined) {
    const others = rules.filter((m) => preferenceOf(m.text)?.kind !== 'coauthor');
    return set === 'on' ? others : [...others, COAUTHOR_DEFAULT];
  }
  if (held === null) return [...rules, COAUTHOR_DEFAULT];
  return rules.filter((m) => preferenceOf(m.text)?.kind !== 'coauthor' || m.id === held.id);
};
