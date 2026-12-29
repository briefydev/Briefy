// The models each sign-in on this machine actually offers, kept beside the dated table rather than in it. The table
// names what was priced and verified on a date; a login names what it serves *today*, and the two can disagree: a
// picker on the dated table alone misses a model the plan's own catalog holds. What each sign-in said is cached under
// the daemon's home with the day it said it, read at boot so the picker opens from what is known, and refreshed
// behind it (`harness/discovery.ts`), which says so on the bus so an open picker redraws. Answered synchronously,
// the way `cachedOllamaModels` is: a candidate list and a spawn cannot await. The probes that fill it are
// `discover.ts`'s; this file is the store, the file and the merge.

import { z } from 'zod';
import { readChecked } from '../core/json-file.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { bareModel, lineOf, setOutputsSaid } from './models.js';
import { writeOwnerOnly } from '../core/paths.js';

/** The front families a sign-in feeds — the candidate id's part before the colon (`index.ts`). */
const FAMILIES = ['claude-session', 'codex-thread', 'anthropic-api', 'openai-api', 'codex-native-thread'] as const;
/** An endpoint of the developer's own (D18) is a family per name — `openai-compat:<name>` — so what each one
 *  serves is kept and refreshed the way a sign-in's list is, and a candidate id reads `openai-compat:<name>:<model>`. */
export const COMPAT = 'openai-compat';
/** An agent CLI's own models are a family per CLI, told by its chat's session and by no sign-in (`acp-models.ts`);
 *  Codex's by its own catalog too, before the chat has opened (`discover.ts`). */
const AGENT = 'acp';
export type Family = (typeof FAMILIES)[number] | `${typeof COMPAT | typeof AGENT}:${string}`;
export const compatFamily = (name: string): Family => `${COMPAT}:${name}`;

/** What a provider said a model **can do**, beside its name. The effort dial asks a model only at a level it takes, and
 *  fast mode only of one that has it — the plan's Haiku takes no effort and three Opus rows take fast mode, and neither
 *  fact is ours to keep in a table. */
export type ModelFacts = {
  /** The effort levels it takes, in the vendor's words; empty where it takes none. */
  readonly efforts: readonly string[];
  /** Served at the vendor's faster, pricier speed on request. */
  readonly fast: boolean;
  /** When the vendor retires it, the model it names instead, and the family whose catalog said so (task row 63) — the
   *  second vendor's plan catalog does: "GPT-5.5 retires on October 14, 2026. Switch to GPT-6.1 Sol" (2026-10-04); its
   *  plan's retirement is not its API's. Absent where nothing is said. */
  readonly retires?: { readonly at: string; readonly to: string; readonly by: string };
};

/** A vendor CLI the plan families run on (`cli-bins.ts`), by the name it is typed as. */
export const CLIS = ['claude', 'codex'] as const;
export type Cli = (typeof CLIS)[number];

export type Catalog = {
  /** The day the sign-ins were asked, ISO — a reader of the file, and `doctor`, know how stale it is. */
  readonly at: string;
  readonly families: Readonly<Partial<Record<Family, readonly string[]>>>;
  /** What a family's models are called, by their ids, where its CLI said so. Absent in a file written before names were kept. */
  readonly names?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** By bare model name, what its provider said it can do. Absent in a file written before facts were kept. */
  readonly facts?: Readonly<Record<string, ModelFacts>>;
  /** By bare model name, the most one answer may write where a key's own list says it (`max_tokens`). Beside the facts and
   *  not among them: a key's list says nothing of effort, and a fact with none says the model takes none. */
  readonly outputs?: Readonly<Record<string, number>>;
  /** The binary each CLI's list came from, which every spawn after runs (task row 63): kept with the list, so a daemon's
   *  first worker — a spare warmed at boot — runs what the last refresh picked, before this one has asked. And the
   *  binary picked for a CLI only a key speaks for, which has no list of its own (`discover.ts spokenFor`). */
  readonly bins?: Readonly<Partial<Record<Cli, string>>>;
  /** The file each of those binaries was when it was picked (`file-stamp.ts`, 2026-11-16): a CLI updates itself
   *  where it stands and its list is cut per version, so a binary that has changed since is a list to ask again
   *  (`cli-bins.ts movedBins`). Absent in a file written before stamps were kept, which is asked again once. */
  readonly stamps?: Readonly<Partial<Record<Cli, string>>>;
  /** The vendors whose API key its own list call refused at that ask (`keys.ts keysAsked`): no key, only who refused —
   *  so `briefy doctor`, a process of its own, can say what the daemon heard (2026-12-11). Absent in an older file. */
  readonly refused?: readonly string[];
};

export const EMPTY_CATALOG: Catalog = { at: '', families: {} };

const factsFile = z.object({ efforts: z.array(z.string()).default([]), fast: z.boolean().default(false), retires: z.object({ at: z.string(), to: z.string(), by: z.string() }).optional().catch(undefined) });
const perCliFile = z.object({ claude: z.string().optional(), codex: z.string().optional() }).optional();
const catalogFile = z.object({ at: z.string(), families: z.record(z.string(), z.array(z.string())), names: z.record(z.string(), z.record(z.string(), z.string())).optional().catch(undefined), facts: z.record(z.string(), factsFile).optional(), outputs: z.record(z.string(), z.number().int().positive()).optional().catch(undefined), bins: perCliFile, stamps: perCliFile, refused: z.array(z.string()).optional() });

/** A family a vendor's sign-in feeds — a key or a plan login — as against an endpoint of the developer's own. */
export type SignIn = (typeof FAMILIES)[number];
export const isSignIn = (name: string): name is SignIn => FAMILIES.some((f) => f === name);
const isFamily = (name: string): name is Family => isSignIn(name) || name.startsWith(`${COMPAT}:`) || isAgent(name);
const isAgent = (name: string): boolean => name.startsWith(`${AGENT}:`);

let current: Catalog = EMPTY_CATALOG;

/** What the sign-in behind this family last said it offers; nothing until it has been asked. */
export const discovered = (family: Family): readonly string[] => current.families[family] ?? [];

/** What this family's CLI calls its models, by their ids. */
export const namesIn = (family: Family): Readonly<Record<string, string>> => current.names?.[family] ?? {};

/** What the provider said this model can do, or null when no provider has described it yet — a model the picker
 *  names by hand, or a catalog from before facts were kept. Read by its bare name, as every list here is. */
export const factsOf = (model: string): ModelFacts | null => current.facts?.[bareModel(model)] ?? null;

/** The catalog every candidate list reads from now on — what a refresh landing sets, and a test's seam. */
export const setCatalog = (c: Catalog): void => {
  current = c;
  setOutputsSaid(c.outputs ?? {});
};

export const catalog = (): Catalog => current;

/** Each family the catalog holds with its list, in the order kept — the one reading `doctor`, the bus line and
 *  E0 share, since a family keyed by an endpoint's name is a pattern the record cannot promise a value for. */
export const listed = (c: Catalog): readonly (readonly [string, readonly string[]])[] => Object.entries(c.families).flatMap(([family, models]) => (models === undefined ? [] : [[family, models] as const]));

/** What a file names per CLI — a binary, the file it was — each only where it names one. */
const perCli = (raw: { readonly claude?: string | undefined; readonly codex?: string | undefined } = {}): Partial<Record<Cli, string>> => ({
  ...(raw.claude === undefined ? {} : { claude: raw.claude }),
  ...(raw.codex === undefined ? {} : { codex: raw.codex }),
});

/** The binaries and the files they were, as a catalog keeps them: each left out where no CLI has one. */
export const binsAs = (bins: Partial<Record<Cli, string>>, stamps: Partial<Record<Cli, string>>): Pick<Catalog, 'bins' | 'stamps'> => ({
  ...(Object.keys(bins).length === 0 ? {} : { bins }),
  ...(Object.keys(stamps).length === 0 ? {} : { stamps }),
});

/** Each model's facts as kept, a retirement only where one is named. */
const keptFacts = (raw: Readonly<Record<string, z.infer<typeof factsFile>>>): Record<string, ModelFacts> =>
  Object.fromEntries(Object.entries(raw).map(([model, f]) => [model, { efforts: f.efforts, fast: f.fast, ...(f.retires === undefined ? {} : { retires: f.retires }) }]));

/** A file that parsed, as the catalog: the families this build knows, and the rest as kept. */
const fromFile = (data: z.infer<typeof catalogFile>): Catalog => {
  const families: Partial<Record<Family, readonly string[]>> = {};
  for (const [name, models] of Object.entries(data.families)) if (isFamily(name)) families[name] = models;
  return { at: data.at, families, ...(data.names === undefined ? {} : { names: data.names }), ...(data.facts === undefined ? {} : { facts: keptFacts(data.facts) }), ...(data.outputs === undefined ? {} : { outputs: data.outputs }), ...binsAs(perCli(data.bins), perCli(data.stamps)), ...(data.refused === undefined ? {} : { refused: data.refused }) };
};

/** The cached catalog under the daemon's home, if there is one that parses; an unreadable file is an empty
 *  catalog, never a failed boot — the refresh behind the boot writes a good one. */
export const loadCatalog = async (file: string): Promise<Catalog> => {
  readFrom = file;
  const data = await readChecked(file, catalogFile);
  return data === null ? EMPTY_CATALOG : fromFile(data);
};

/** Indented like `config.json` beside it: a person reads this file to see why a model is or is not listed. */
const INDENT = 2;
export const keepCatalog = (file: string, c: Catalog): Promise<void> => writeOwnerOnly(file, `${JSON.stringify(c, null, INDENT)}\n`);

/** The file the catalog was read from, where what a chat learns is kept too; null before one was. */
let readFrom: string | null = null;
const hearers = new Set<() => void>();
/** Told whenever a chat's session changed a list. */
export const onLearned = (hear: () => void): void => { hearers.add(hear); };

/** What a chat's own session said it offers: current at once, kept for the next daemon, and told where it is new. */
export const learned = (family: Family, models: readonly string[], names: Readonly<Record<string, string>> = {}): void => {
  if (models.length === 0 || JSON.stringify([models, names]) === JSON.stringify([discovered(family), namesIn(family)])) return;
  setCatalog({ ...current, families: { ...current.families, [family]: models }, ...(Object.keys(names).length === 0 && current.names === undefined ? {} : { names: { ...current.names, [family]: names } }) });
  const file = readFrom, now = current;
  if (file !== null) void tryCatch(() => keepCatalog(file, now)).then((kept) => { if (!kept.ok) log(`models: ${file} was not written — ${kept.error.message}`); });
  for (const hear of hearers) hear();
};
/** Every list a chat's session told: no sign-in answers for one, so a refresh of the sign-ins carries them over. */
export const agentLists = (): Pick<Catalog, 'families' | 'names'> => ({ families: Object.fromEntries(listed(current).filter(([name]) => isAgent(name))), ...(current.names === undefined ? {} : { names: current.names }) });

/** The rows a family lists: what its sign-in last answered, in the sign-in's own order — a model the
 *  vendor adds is a row the next time it is asked, and one it retires is gone — or the dated list where the sign-in
 *  has never answered (a first boot before the probe lands, an empty answer). `datedFirst` keeps the dated rows the
 *  sign-in still offers ahead of the rest: a raw key's list comes in no order a person would read. */
export const offered = (dated: readonly string[], family: Family, o: { readonly datedFirst?: boolean } = {}): string[] => {
  const found = discovered(family);
  if (found.length === 0) return [...dated];
  const still = new Set(found.map(bareModel));
  return mergeModels(o.datedFirst === true ? dated.filter((m) => still.has(bareModel(m))) : [], found);
};

/** **The vendor's newest in each typed slot**. A dated list names lines in the order its design wants them —
 *  the strong line first, a second slot of one line for the reviewer of the first — and each slot is the newest model
 *  of its line the sign-in offers, the next newest where an earlier slot of that line took it, so a new model of a line
 *  takes the slot with no edit here. A line the sign-in no longer offers leaves its slot out; a sign-in
 *  that has never answered keeps the typed names. Only the slots: what the sign-in offers beyond them is the caller's
 *  to add (`mergeModels`). */
export const newestOf = (typed: readonly string[], found: readonly string[]): string[] => {
  if (found.length === 0) return [...typed];
  const taken = new Set<string>();
  for (const name of typed) {
    const { line } = lineOf(name);
    const pick = found
      .map(bareModel)
      .filter((m) => lineOf(m).line === line && !taken.has(m))
      .sort((a, b) => lineOf(b).version - lineOf(a).version)[0];
    if (pick !== undefined) taken.add(pick);
  }
  return [...taken];
};

/** The dated list first — those are the rows the table prices and E0 has measured — then what the sign-in
 *  offers beyond it, in the order the sign-in gave. A model the dated list already carries under its dated or
 *  windowed name is the same row (`bareModel`), so a login that answers `…-5-20251001` for `…-5` adds nothing;
 *  and a new one is listed under its bare name, which is the form every path here is handed as `model`. */
export const mergeModels = (dated: readonly string[], found: readonly string[]): string[] => {
  const seen = new Set(dated.map(bareModel));
  const out = [...dated];
  for (const model of found) {
    const bare = bareModel(model);
    if (seen.has(bare)) continue;
    seen.add(bare);
    out.push(bare);
  }
  return out;
};
