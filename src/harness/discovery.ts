// The discovered catalog around a boot (2026-09-16, the owner: "all the models should be listed for a model which
// user has in his machine"). Read from the daemon's home before any front is built, so the picker opens from
// what the last daemon learned (R1: nothing waits on a sign-in); then every sign-in asked again behind the boot,
// the answer written back for the next daemon and said on the bus so a client already open reads the list
// again (R29). The daemon's, not a repo's: one machine has one set of logins, and `candidates()` reads the
// catalog live, so every repo's front lists the new rows the moment they land.
import { join } from 'node:path';
import type { Config } from '../core/config.js';
import { ownCallsOr } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { paths } from '../core/paths.js';
import { err, ok, toError, tryCatch, type Result } from '../core/result.js';
import { addEndpoint, NOTHING_SIGNED_IN, type AuthStatus, type ConfiguredEndpoint } from '../providers/auth.js';
import { catalog, compatFamily, keepCatalog, listed, loadCatalog, setCatalog, type Catalog } from '../providers/catalog.js';
import { keysAsked } from '../providers/keys.js';
import { movedBins } from '../providers/cli-bins.js';
import { discoverAll, type Landed, type Probes } from '../providers/discover.js';
import { sameModel } from '../workers/adapter.js';
import { movePicks, pickOf, type Picks } from './model-moves.js';

/** Beside `config.json`: what each sign-in offered, and when it was asked. */
export const catalogPath = (home: string = paths.home): string => join(home, 'models.json');

/** What the last daemon learned, before the first candidate list. Native's pinned local catalog fills a missing
 *  family now: an explicit native pick refuses to attach otherwise, so background discovery cannot start.
 *  No login or network is asked here; all other discovery stays behind the boot. */
export const loadDiscovered = async (file: string, o?: Omit<Refresh, 'file' | 'picks'>): Promise<void> => {
  setCatalog(await loadCatalog(file));
  if (o?.auth.nativeCodex?.ok !== true || o.auth.scripted === true || (catalog().families['codex-native-thread']?.length ?? 0) > 0) return;
  const landed = await discoverAll({ ...NOTHING_SIGNED_IN, nativeCodex: o.auth.nativeCodex }, o.probes);
  await landOne({ ...o, file }, landed);
};

export type Refresh = {
  readonly auth: AuthStatus;
  /** The daemon's own bus — the event crosses every repo. */
  readonly bus: EventBus;
  readonly file: string;
  readonly log: (line: string) => void;
  /** The doors, stubbed by a test; the daemon takes the live ones. */
  readonly probes?: Probes;
  /** The saved picks a vendor's retirement moves (`model-moves.ts`, task row 63); absent, none is moved. */
  readonly picks?: Picks;
  readonly clock?: () => number;
};

/** What landed, made current, kept, and said — the tail every discovery shares. A door that did not answer is one
 *  line in the daemon's log — a person going looking for why a model is not listed finds it there — never a
 *  failed boot: the picker still has the dated rows and whatever the last refresh kept. */
const land = async (o: Refresh, landed: Landed, given: Catalog): Promise<void> => {
  const current: Catalog = { ...given, refused: keysAsked(landed) };
  setCatalog(current);
  for (const line of landed.failed) o.log(`models: ${line}`);
  const kept = await tryCatch(() => keepCatalog(o.file, current));
  if (!kept.ok) o.log(`models: ${o.file} was not written — ${kept.error.message}`);
  // A pick whose model the vendor retired moves now, and the move is said with the list (task row 63). A config that
  // will not save is a line in the log; the list lands either way.
  const picks = o.picks;
  const moving = picks === undefined ? null : await tryCatch(() => movePicks(picks, { catalog: current, answered: landed.answered, now: (o.clock ?? Date.now)() }));
  if (moving?.ok === false) o.log(`models: the moved picks were not saved — ${moving.error.message}`);
  const moved = moving?.ok === true ? moving.value : '';
  if (moved !== '') o.log(`models: ${moved}`);
  const models = listed(current).reduce((n, [, list]) => n + list.length, 0);
  o.bus.emit({ type: 'models.discovered', models, asked: current.at, ...(moved === '' ? {} : { moved }) });
};

/** Every signed-in door asked, the catalog made current, kept, and said. */
export const refreshDiscovered = async (o: Refresh): Promise<void> => {
  // The catalog is shared: any folder's on switch selects direct session discovery. '' stands for a folder that never
  // said, and with no saved picks to read (an eval's boot) the default is read (`config.ts ownCallsOr`).
  const read = o.picks?.config;
  const ownCalls = ['', ...Object.keys(read?.().ownCalls ?? {})].some((folder) => ownCallsOr(read, folder));
  const landed = await discoverAll(o.auth, o.probes, catalog(), { ownCalls });
  await land(o, landed, landed.catalog);
};

/** How old the catalog may be before a look at the list asks the sign-ins again (task row 58, the owner: "these
 *  models should be automatically updated if any providers update or introduce their new models"). A daemon runs for
 *  days, and asked only at its boot, a model a vendor shipped since was no row until a restart. An hour: a look costs
 *  two list calls (0.9 s and 1.5 s, no tokens), and a vendor ships on its own day. */
export const STALE_MS = 3_600_000;

/** Whether what `at` says was asked is `staleMs` old; a date that does not parse was never asked. */
const aged = (at: string, now: number, staleMs: number): boolean => {
  const asked = Date.parse(at);
  return Number.isNaN(asked) || now - asked >= staleMs;
};

/** **Why the kept lists do not fit this machine, whatever their age** (2026-11-16), one line each and none where they
 *  fit: a CLI's binary that has changed, or been passed by a newer one, since its list was asked (`cli-bins.ts
 *  movedBins`); and a pick that names a model its sign-in's list does not carry. A bench pin came back "is not
 *  installed any more" twice — a tester's on 2026-11-15, a worker's on 2026-11-16 — on a home whose file carried no
 *  list of that sign-in. A pick of a bare adapter, a local model or an endpoint of your own names no sign-in's model,
 *  and is no line here. */
const unfit = (picks: readonly string[], c: Catalog = catalog()): string[] => [
  ...movedBins(c),
  ...[...new Set(picks)].flatMap((pick) => {
    const at = pickOf(pick);
    const listed = at === null || (c.families[at.family] ?? []).some((model) => sameModel(model, at.model));
    return listed ? [] : [`${pick} is not in its sign-in's list`];
  }),
];

/** Every saved pick a list is judged by: the front's, and each folder's roles (`model-moves.ts` moves the same ones). */
const savedPicks = (picks: Picks | undefined): string[] => {
  const config = picks?.config();
  return config === undefined ? [] : [...(config.front === null ? [] : [config.front]), ...Object.values(config.roles).flatMap((chosen) => Object.values(chosen))];
};

export type Asking = {
  /** Asked now: the boot's. */
  readonly now: () => void;
  /** Asked only when what was asked last is older than its limit, or does not fit for a reason not asked about yet:
   *  whenever a client reads the list (`front.list`), and on age alone in the daemon (`serveDiscovery`). */
  readonly ifStale: () => void;
  /** Asked by the same rule as `ifStale`, with `wanted` (picks about to be judged) beside the saved ones, and waited
   *  for: the ask already out, or one now. Resolves at once where nothing is due. */
  readonly fit: (wanted: readonly string[]) => Promise<void>;
};

/** **One ask at a time, whoever asks** — a client reading the list while an ask is out hears that one land on the bus —
 *  and a stale one only past `staleMs` of what `at` says was asked last, and past `retryMs` of the last ask: an ask that
 *  failed leaves `at` as it was, and every read of the list would ask again (task row 63 review). The sign-ins' lists
 *  ask this way, and the public price list (`pricing.ts`). `may` says whether this process asks at all.
 *
 *  `unfit` is what is wrong with a young answer, a line per reason (2026-11-16): each line is asked about **once** —
 *  a model no sign-in offers stays unlisted, and must not be asked for at every read — and an ask covers every line
 *  standing when it goes out or while it is out, the boot's included: it asks every sign-in for its whole list. The
 *  age rule asks on, as before. `ask` is told why it was asked, for the log. */
export const askingWhenStale = (o: { readonly ask: (why: readonly string[]) => Promise<void>; readonly failed: (e: unknown) => void; readonly at: () => string; readonly staleMs: number; readonly retryMs?: number; readonly clock?: (() => number) | undefined; readonly may?: () => boolean; readonly unfit?: (wanted: readonly string[]) => readonly string[] }): Asking => {
  const clock = o.clock ?? Date.now;
  const askedAbout = new Set<string>();
  let out: Promise<void> | null = null;
  let askedAt = Number.NEGATIVE_INFINITY;
  const ask = (wanted: readonly string[], why: readonly string[]): Promise<void> => {
    if (o.may?.() === false) return Promise.resolve();
    for (const line of o.unfit?.(wanted) ?? []) askedAbout.add(line);
    if (out === null) {
      askedAt = clock();
      out = o.ask(why).catch(o.failed).finally(() => { out = null; });
    }
    return out;
  };
  /** Why the list is due to be asked now, or null where it is not. */
  const due = (wanted: readonly string[]): readonly string[] | null => {
    const at = o.at();
    if (aged(at, clock(), o.staleMs)) return clock() - askedAt >= (o.retryMs ?? 0) ? [at === '' ? 'never asked' : `last asked ${at}`] : null;
    const why = (o.unfit?.(wanted) ?? []).filter((line) => !askedAbout.has(line));
    return why.length === 0 ? null : why;
  };
  /** Due, it is asked (or joins the ask out). Not due, it still waits on an ask that is out while a line stands: that
   *  ask answers it, and judging now would read the list it is about to replace — the boot's ask marks every saved pick
   *  it answers, and a pick or a task placed while it is out must not take its old list for the answer. */
  const asked = (wanted: readonly string[]): Promise<void> => {
    const why = due(wanted);
    if (why !== null) return ask(wanted, why);
    return out !== null && (o.unfit?.(wanted) ?? []).length > 0 ? out : Promise.resolve();
  };
  return {
    now: () => { void ask([], due([]) ?? []); },
    ifStale: () => { void asked([]); },
    fit: asked,
  };
};

/** What a discovery that threw is in the log. */
const unfinished = (e: unknown): string => `models: discovery did not finish — ${toError(e).message}`;

/** The sign-ins' lists, asked behind the boot, again on a read of an hour-old catalog, and once on a read of one that
 *  does not fit its binaries or the saved picks (`unfit`); each ask that has a reason says it in the log. */
export const asking = (o: Refresh): Asking =>
  askingWhenStale({
    ask: (why) => {
      if (why.length > 0) o.log(`models: asking every sign-in again — ${why.join('; ')}`);
      return refreshDiscovered(o);
    },
    failed: (e) => { o.log(unfinished(e)); },
    at: () => catalog().at,
    staleMs: STALE_MS,
    clock: o.clock,
    unfit: (wanted) => unfit([...wanted, ...savedPicks(o.picks)]),
  });

/** The daemon's refresher, once it serves this process (`serveDiscovery`); null in every other process. */
let serving: Asking | null = null;

/** **The daemon's refresher, as the one this process asks** (2026-11-16), and asked on age alone. A list over an hour
 *  old was asked again only when a client read it (`ifStale` on `front.list`), so a daemon whose clients never read it
 *  kept an old one: the owner's was three days old on 2026-11-16. Here it is asked at most once every `STALE_MS`, on a
 *  timer that never holds the process open and blocks nothing; with nobody reading, a list is under two of them old.
 *  A pick waits on this same refresher (`fitDiscovered`), so the daemon has one ask at a time and one memory of what
 *  it asked about. Returns the stop the daemon calls on close. */
export const serveDiscovery = (models: Asking): (() => void) => {
  serving = models;
  const ageing = setInterval(() => { models.ifStale(); }, STALE_MS);
  ageing.unref();
  return () => {
    clearInterval(ageing);
    if (serving === models) serving = null;
  };
};

/** **A pick judged on what its sign-in offers today** (2026-11-16): `/role worker <model>` answered "is not installed
 *  any more" for a model the sign-in did offer, because the kept list lacked it and a refresh came only on the next
 *  read of the list. The daemon's refresher asks once where the list is old or lacks the pick, and this waits for that
 *  ask; a model no sign-in offers is asked about once, so typing it again asks nothing more. Outside a daemon (a test
 *  or an eval boot) nothing serves, and this resolves at once: those boots never asked behind themselves either. */
export const fitDiscovered = (wanted: readonly string[]): Promise<void> => serving?.fit(wanted) ?? Promise.resolve();

/** **A kept list made fit before a pick is judged by it, where the caller can wait and no daemon asks** (2026-11-16):
 *  the same rule the daemon asks by (`askingWhenStale`) — an hour old, or `unfit` for its binaries or for the picks
 *  about to be made (`wanted`, beside the saved ones) — asked here once and waited for, so the pick is refused only on
 *  what the sign-ins say today. The bench is such a caller (`evals/e162/briefy-settings.ts`): it loaded its home's file
 *  and never asked, and its home had to be written by hand. A boot does not wait here (R1): the daemon asks behind it
 *  (`asking`). A scripted run reaches no vendor, so it asks nothing; an ask that fails is a line in the log, and the
 *  kept list stands. */
export const healDiscovered = async (o: Refresh & { readonly wanted?: readonly string[] }): Promise<void> => {
  if (o.auth.scripted !== true) await asking(o).fit(o.wanted ?? []);
};

/** One door's answer folded into the catalog the sign-ins filled, kept and said — an endpoint's (`/model add`), a key's
 *  (`/key`, task row 109). Everything else the catalog holds stays: what each model can do, the binaries the lists came
 *  from — and the day the sign-ins were asked (2026-11-16): one door's answer is not theirs. Dated by its one door, a
 *  home that had only ever landed its native list read as asked that minute (the bench's, 2026-11-15T14:47Z), and a
 *  pin on another sign-in's model was refused 48 minutes later off a file that had never asked it. */
export const landOne = (o: Omit<Refresh, 'auth'>, landed: Landed): Promise<void> =>
  land({ ...o, auth: NOTHING_SIGNED_IN }, landed, { ...catalog(), families: { ...catalog().families, ...landed.catalog.families }, facts: { ...catalog().facts, ...landed.catalog.facts } });

/** `/model add <name> <url> [KEY_ENV]` (D18): the endpoint written to the config, detected the way a boot detects
 *  one, asked for its models now, and its rows folded into the catalog the sign-ins filled — said on the bus, so
 *  an open picker draws them (R29). What comes back is the models it listed, or why it is written and not
 *  listed: its key's variable is not set, or the server did not answer. */
export const keepEndpoint =
  (shared: { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> }, o: Omit<Refresh, 'auth'>) =>
  async (e: ConfiguredEndpoint): Promise<Result<readonly string[], string>> => {
    const kept = await tryCatch(() => shared.save({ endpoints: [...shared.config().endpoints.filter((x) => x.name !== e.name), e] }));
    if (!kept.ok) return err(`${e.name} was not written — ${kept.error.message}`);
    const detected = addEndpoint(e);
    if (detected === null) return err(`${e.name} is written, but ${e.keyEnv} is not set where the daemon runs — it is listed once it is`);
    // One door: nothing signed in but this endpoint, so no login is asked again.
    const landed = await discoverAll({ ...NOTHING_SIGNED_IN, endpoints: [detected] }, o.probes, catalog());
    await landOne(o, landed);
    const models = landed.catalog.families[compatFamily(e.name)] ?? [];
    return landed.failed.length > 0 ? err(`${e.name} is written, but ${detected.url} did not answer: ${landed.failed.join('; ')}`) : ok(models);
  };
