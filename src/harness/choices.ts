// What the developer chose last time, and how to remember what they choose now: config-backed for the daemon,
// in memory for evals and tests (which pass `preferred` and must never write a developer's file).
//
// It sits apart from `boot.ts` because that file is at its line cap (R6, §23.5) and this is a whole
// responsibility of its own — the one place that reads and writes `config.json`, for every caller that boots.
import { DEFAULT_CONFIG, rolesIn, writeConfig, type Config } from '../core/config.js'; import { sealedConfig, type Doors } from '../core/sealed-tokens.js';
import { listeners } from '../core/listeners.js';
import { holdSettings } from '../core/setting.js';
import { moveDialogRulesAtBoot } from '../memory/dialog-rules.js';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { oneAtATime } from '../core/serialize.js';
import { asPolicy, type Policy } from './assign.js';
import type { BootOptions } from './booted.js';
import type { CockpitSizes } from '../core/rpc.js';
import { LOST_BY, spawns, type Role, type RoleRow } from './roles.js';
import { err, ok, type Result } from '../core/result.js';
import { asAdapterId, onModelServer, retiredAdapterNotice, runsNoWorker, splitIdentity, workerOfCliRow, workerOfFront } from '../workers/adapter.js';
import type { Store, TaskRow } from '../memory/store.js';
import type { Front } from './front.js';
import { EVENT_PREFIX } from './front-state.js';
import { asWorkerModel, WORKER_MODELS, type ModelLine } from './worker-model.js';
import { isPlanChat } from '../providers/logins.js';

/** The developer's choices, and the way to change one. `config` was a boot-time *snapshot*, and `save` wrote the
 *  file without updating it — so anything reading `shared.config` after boot read the state the daemon started
 *  with. `/role` was invisible for the rest of the session, and a second `/role` built its patch from the stale
 *  snapshot and silently discarded the first (R20 review, blocker). It is a live value now: `save` merges the
 *  patch into it, so the reader and the writer cannot disagree. */
export const choices = async (o: BootOptions, doors: Doors): Promise<Choices> => {
  const fromConfig = o.preferred === undefined;
  // An eval or a test passes `preferred`: it must neither read nor write a developer's choices, or a saved pin
  // would quietly change what it measures (R20 review). Tokens an older build kept in the file are sealed first, so none is held here to be written back.
  const live = liveConfig(fromConfig ? await sealedConfig(paths.config, doors) : DEFAULT_CONFIG, async (patch) => {
    if (!fromConfig) return;
    const kept = await writeConfig(paths.config, patch);
    if (!kept.ok) throw new Error(kept.error);
  });
  holdSettings(live.config().prefer);
  return { config: live.config, save: live.save, saved: savedOf(live.config()), changed: live.changed };
};

/** The dialog's old rule rows moved to their settings first (`memory/dialog-rules.ts`), where the config is the
 *  developer's: an eval or a test never writes it. */
export const movedFirst = (o: BootOptions, store: Pick<Store, 'byKind' | 'deleteMemory'>): Promise<void> => (o.preferred === undefined ? moveDialogRulesAtBoot(store) : Promise.resolve());

let configId = 0;

/** Apply only the object entries a caller changed, including removals. Entries copied from its snapshot must not
 *  overwrite another queued save; nested role choices follow the same rule. Arrays and scalars are replacements. */
const rebased = (before: unknown, patch: unknown, current: unknown): unknown => {
  if (!isObject(patch) || !isObject(current) || (before !== undefined && !isObject(before))) return patch;
  const base = before ?? {};
  const next = Object.fromEntries(Object.entries(current).filter(([key]) => !Object.hasOwn(base, key) || Object.hasOwn(patch, key)));
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.is(base[key], value)) next[key] = rebased(base[key], value, current[key]);
  }
  return next;
};

/** A change to the config: the fields it sets, or how to make them from the latest durable config. A field map
 *  built from `config()` cannot tell an entry it copied from one it set back to the value it read, so the rebase
 *  took a reversal queued behind a pending write for a copy and lost it: a dial set to B and back to A before the
 *  first write finished stayed B on disk while the live dial read A (review finding). The function form runs inside
 *  the queue, after every save before it is durable, as a transaction reads under its lock: nothing to rebase. */
export type ConfigPatch = Partial<Config> | ((now: Config) => Partial<Config>);

/** A config read live: saves run in order, rebasing changes from the caller's snapshot onto the last durable
 *  value, or building them from it (`ConfigPatch`). Only a successful write publishes choices and notifies
 *  listeners. `set` replaces it whole. */
export const liveConfig = (seed: Config, write: (patch: Partial<Config>) => Promise<unknown>): LiveConfig => {
  let held = seed;
  const key = `live-config:${String(++configId)}`;
  const heard = listeners();
  return {
    config: () => held,
    save: (patch: ConfigPatch): Promise<void> => {
      const before: Record<string, unknown> = held;
      return oneAtATime(key, async () => {
        const current: Record<string, unknown> = held;
        const next: Partial<Config> = typeof patch === 'function' ? patch(held) : Object.fromEntries(Object.entries(patch).map(([field, value]) =>
          [field, rebased(before[field], value, current[field])]));
        await write(next);
        held = { ...held, ...next };
        heard.moved();
      });
    },
    changed: heard.changed,
    set: (next: Config): void => {
      held = next;
      heard.moved();
    },
  };
};

type Choices = {
  readonly config: () => Config;
  readonly save: (patch: ConfigPatch) => Promise<void>;
  readonly saved: { readonly policy: Policy; readonly pin: string };
  /** Hears each successful save as it is merged. */
  readonly changed: (listener: () => void) => () => void;
};

type LiveConfig = Pick<Choices, 'config' | 'save' | 'changed'> & { readonly set: (next: Config) => void };

/** The policy and pin a boot starts its pool on, read once from the config it boots with. */
const savedOf = (config: Config): Choices['saved'] => ({ policy: asPolicy(config.policy) ?? 'balanced', pin: config.pin });

/** One notice per attachment, even when several saved choices name the same retired CLI. */
export const savedAdapterNotice = (config: Config, folder: string, rows: readonly TaskRow[]): string | null => {
  const choices = [config.front ?? '', config.pin, config.pins[folder] ?? '', ...Object.values(rolesIn(config, folder)),
    ...rows.flatMap((row) => [row.adapter ?? '', row.switchAdapter ?? '', row.taskPin ?? ''])];
  return choices.map(retiredAdapterNotice).find((line) => line !== null) ?? null;
};

/** Read stored choices through the store, and use the front's ordinary model-free news line. */
export const announceSavedAdapter = async (config: Config, folder: string, store: Pick<Store, 'tasks'>, front: Pick<Front, 'wake'>): Promise<void> => {
  const rows = store.tasks();
  if (!rows.ok) throw new Error(`saved adapter choices could not be read: ${rows.error.message}`);
  const notice = savedAdapterNotice(config, folder, rows.value);
  if (notice !== null) await front.wake(`${EVENT_PREFIX}${notice}`, { routine: true });
};

/** The cockpit's dragged edges for one folder (T20), off the live config and written back through the same
 *  `save` — by folder like the dial, so a bare folder and the repo it becomes share the key. */
export type SizeKeeper = { readonly read: () => CockpitSizes | null; readonly keep: (s: CockpitSizes) => Promise<void> };
type Kept = { readonly config: () => Config; readonly save: (patch: Partial<Config>) => Promise<void> };
/** A choice kept by key, such as a folder's edges or role: built from the durable config when its turn to write
 *  comes, so a choice set back while an earlier one is still writing stands (`ConfigPatch`). */
type Keyed = Pick<Kept, 'config'> & { readonly save: (patch: ConfigPatch) => Promise<void> };
export type ChatChoice = {
  readonly answer: () => string;
  readonly save: (answer: 'keep' | 'move') => Promise<void>;
  readonly plan?: { readonly enabled: () => boolean; readonly save: (enabled: boolean) => Promise<void> };
};
export const planChatChoice = (chat: ChatChoice | undefined, preferred: string | null): (() => boolean) => chat?.plan?.enabled ?? (() => isPlanChat(preferred));
const chatChoices = new WeakMap<Kept['save'], ChatChoice>();
/** One setter per shared config: attached repos share a pending consent card and its durable write. */
export const chatChoice = (shared: Kept): ChatChoice => {
  let choice = chatChoices.get(shared.save);
  if (choice === undefined) {
    choice = {
      answer: () => shared.config().keepChat, save: (keepChat) => shared.save({ keepChat }),
      plan: { enabled: () => shared.config().planChat, save: (planChat) => shared.save({ planChat }) },
    };
    chatChoices.set(shared.save, choice);
  }
  return choice;
};
export const sizeKeeper = (shared: Keyed, folder: string): SizeKeeper => ({
  read: () => shared.config().sizes[folder] ?? null,
  keep: (kept) => shared.save((now) => ({ sizes: { ...now.sizes, [folder]: kept } })),
});

/** One folder's entry of a per-folder record, given to another folder as it is — or taken off it where the first has none. */
const keptFor = <T>(by: Readonly<Record<string, T>>, from: string, to: string): Record<string, T> => {
  const rest = Object.fromEntries(Object.entries(by).filter(([at]) => at !== to));
  const said = by[from];
  return said === undefined ? rest : { ...rest, [to]: said };
};

/** **A project Briefy makes for a line keeps the settings of the folder the line was typed in** (the review and the live
 *  walk of 2026-11-29): at full-auto in home, the new project opened at the dial's default and its task waited on a "Start
 *  it?" card; manual became auto-edits; and the chat chosen on the welcome card was not there — "no model", and a second
 *  card asked which CLI should chat. Every choice kept by folder goes with it: the dial and whether full-auto is switched
 *  on, the effort, the worker model, Briefy's own calls, each role's model (the chat's CLI among them), the pin, and the
 *  cockpit's edges. Not the folder's ties outside — a Linear team, PR reviews, a schedule — which would act twice. Built
 *  from the durable config when its turn comes (`ConfigPatch`), so a dial moved a moment before is the one carried. */
export const carriedFrom = (from: string, to: string) => (now: Config): Partial<Config> => ({
  dials: keptFor(now.dials, from, to), efforts: keptFor(now.efforts, from, to), workerModels: keptFor(now.workerModels, from, to),
  roles: keptFor(now.roles, from, to), pins: keptFor(now.pins, from, to), sizes: keptFor(now.sizes, from, to),
  fullAuto: now.fullAuto.includes(from) ? [...new Set([...now.fullAuto, to])] : now.fullAuto.filter((at) => at !== to),
});

/** An adapter chosen without a model: what the worker model's line picks the model on. */
const bare = (chosen: string): boolean => chosen !== '' && splitIdentity(chosen).model === '';

/** **A model chosen for one role, for one folder** (16.5b), written back through the same `save` — by folder like the
 *  edges above. An empty model clears the choice rather than storing '': the row goes back to the precedence.
 *  The worker's `opus`, `sonnet` or `haiku` is the worker model (`worker-model.ts`), not an identity: it is kept apart,
 *  and a named model and a line clear each other, so the last word you gave is the one in force — `auto` clears both.
 *  An adapter chosen without a model (`/role worker <key adapter>`) leaves the model to the line, so the two stand
 *  side by side (the owner, 2026-10-18). Written over what the folder runs on (`rolesIn`): its shared chat stays. */
export const roleChooser = (shared: Keyed, folder: string) => (role: Role, model: string): Promise<void> => shared.save((config) => {
  const now = config.roles, here = rolesIn(config, folder);
  const line = role === 'worker' ? asWorkerModel(model) : null;
  const bareHeld = bare(here[role] ?? '');
  const kept = Object.entries(here).filter(([name]) => name !== role || (line !== null && bareHeld));
  const mine = Object.fromEntries(model === '' || line !== null ? kept : [...kept, [role, model]]);
  const picks = Object.entries(config.workerModels).filter(([at]) => at !== folder || (line === null && bare(model)));
  const workerModels = role !== 'worker' ? {} : { workerModels: Object.fromEntries(line === null ? picks : [...picks, [folder, line]]) };
  return { roles: { ...now, [folder]: mine }, ...workerModels };
});

/** The word that clears a role's choice: the precedence decides again, and the worker model goes back to `auto`. */
export const AUTO = 'auto';

/** What a typed or picked word chooses for a spawning role, one reading for `/role` and the picker (R7): '' clears it,
 *  a front candidate id is the worker its family spawns, and the worker's `opus`, `sonnet` or `haiku` is its worker
 *  model. An adapter id alone, a key's too, is taken: the line picks its model.
 *  A bare worker word that is none of those, and no adapter this build knows, is refused rather than saved as a
 *  choice nothing can run. `now`: the role's row as it stands, which a pick of an installed CLI's own row keeps. */
export const roleWord = (role: Role, said: string, o: { readonly now?: RoleRow | undefined } = {}): Result<string, string> => {
  const word = said.trim();
  if (word === '' || word.toLowerCase() === AUTO) return ok('');
  const retired = retiredAdapterNotice(word);
  if (retired !== null) return err(retired);
  if (!spawns(role)) return ok(word);
  return cliRowWord(word, o.now) ?? spawnedWord(role, word);
};

/** Any other word for a spawning role: a front candidate's worker, an identity or adapter as said, or a worker model. */
const spawnedWord = (role: Role, word: string): Result<string, string> => {
  const worker = workerOfFront(word);
  if (worker !== null) return ok(worker);
  if (role !== 'worker' || word.includes(':') || asAdapterId(word) !== null) return ok(word);
  const line = asWorkerModel(word);
  return line !== null ? ok(line) : err(`no such worker model: ${word} · ${WORKER_MODELS.join(' · ')} · <adapter:model>`);
};

/** An installed CLI's own row, picked for a role that spawns: the worker that CLI runs (`workerOfCliRow`), or a refusal
 *  in one line where no worker runs on it — said as every refused pick is (`picks.ts`); null for any other word. */
const cliRowWord = (word: string, now: RoleRow | undefined): Result<string, string> | null => {
  if (word === 'codex-native-thread:cli') return err('Installed Codex is a chat connection, and its own login runs no task. `/chatgpt sign in` lets Codex run tasks on your ChatGPT plan; or choose a named native Codex model for workers and reviewers, whose login is separate.');
  if (onModelServer(word)) return err(`${word} is a model server of yours: it answers the chat, and no task runs on one — choose an installed CLI, a model on your key or a local model here`);
  if (runsNoWorker(word)) return err(`${word} runs no worker — that CLI opens only as your own agent, in a room of its own`);
  const worker = workerOfCliRow(word, now === undefined ? '' : runsNow(now));
  return worker === null ? null : ok(worker);
};

/** What a role runs now, as a pick of its CLI's own row keeps it: a model the worker model's line put there stays the
 *  line's, so the adapter alone is kept and the line with it (`roleChooser`). */
const runsNow = (row: RoleRow): string => (row.line === undefined ? row.model : splitIdentity(row.model).adapter);

/** What a worker model said resolves to on the table: the row's model and why, or headroom's word while no adapter is
 *  placed. The line does not reach an adapter that bills your key or lists no model of it (`roles.ts lineOn`), and the
 *  row stays on the precedence's model there: that is said, rather than naming that model as the line's. Whether it
 *  reached is the row's own word (`line`), never guessed from the model's name — a key's precedence model can be of
 *  the line and still not be on your plan's login. */
const lineSaid = (row: RoleRow | undefined, line: ModelLine): string => {
  if (row === undefined || row.model === '') return `worker model is ${line}: headroom decides the adapter`;
  if (row.line === line) return `worker model is ${line}: ${row.model} · ${row.why}`;
  return `worker model is ${line} — but ${splitIdentity(row.model).adapter} runs no ${line} on your plan's login, so ${row.model} answers: ${row.why}`;
};

/** What a choice did, read back off the table: cleared, taken, or named something the machine does not have. */
export const roleSaid = (row: RoleRow | undefined, role: string, model: string): string => {
  if (model === '') return `${role} follows the precedence again: ${row === undefined ? ' · ' : `${row.model} · ${row.by}`}`;
  const line = role === 'worker' ? asWorkerModel(model) : null;
  if (line !== null && line !== AUTO) return lineSaid(row, line);
  const lost = row !== undefined && LOST_BY.has(row.by);
  return `${role} is ${model}${lost ? ` — but nothing here has it, so ${row.model} answers: ${row.why}` : onLine(row, model)}`;
};

/** An adapter chosen without a model, said with the line the table put it on and the model that runs there. */
const onLine = (row: RoleRow | undefined, model: string): string =>
  row?.line === undefined || !bare(model) ? '' : `, on the ${row.line} line: ${row.model} · ${row.why}`;

/** This repo's pin, from the per-repo table, falling back to the single pin older stores wrote. */
export const pinFor = (config: Config, repo: string): string => config.pins[repo] ?? (repo === '' ? config.pin : '');
