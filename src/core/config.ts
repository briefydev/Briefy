// The user's own choices (R22): which front to use, how tasks are assigned, what is reviewed. One small JSON file;
// absence of a field means "the default".
import { readFile, rename, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { DEFAULT_MARKS, DEFAULT_THEME } from './theme.js';
import { limitsSchema } from './limits.js';
import { EVERY, holdSaved, holdSettings, patched, settingsSchema, type SettingChange, type Settings } from './setting.js';
import { attempt, err, ok, tryCatch, type Result } from './result.js';
import { isObject } from './schema.js';
import { cockpitSizes } from './rpc.js';
import { paths, writeOwnerOnly } from './paths.js';
import { oneAtATime } from './serialize.js';
import { stampOf } from '../providers/file-stamp.js';
import { isPlanChat } from '../providers/logins.js';
import { FEATURES, FEATURE_NAMES, isFeature, type Feature } from './features.js';

const INDENT = 2;
const MAX_PERCENT = 100;

/** **One step of the file's history**: the fields as an older build wrote them, to the fields the next one reads. Each
 *  runs once on a file, in this order, and the file's `version` is how many it has had — so a field renamed long ago
 *  is not looked for on every read for ever, and a step can do what a read cannot: change what the file itself holds.
 *  A new step goes at the end; one that has shipped is never changed, reordered or removed. Each reads raw JSON, so
 *  it takes nothing for granted, and leaves every field it does not name as it found it. */
type Fields = Record<string, unknown>;
type Step = (file: Fields) => Fields;

const without = (file: Fields, key: string): Fields => Object.fromEntries(Object.entries(file).filter(([k]) => k !== key));

/** `archived` was called `forgotten` for the five days `/repo forget` existed (E7): the developer's only copy of which
 *  repos they had put away. The new name wins where a file carries both. */
const archivedNamed: Step = (file) => {
  const before = z.array(z.string()).safeParse(file['forgotten']);
  return without(before.success && !z.array(z.string()).safeParse(file['archived']).success ? { ...file, archived: before.data } : file, 'forgotten');
};

/** `browser.ownAlways: true` was the one kept answer before T44 gave the door its own word. */
const doorNamed: Step = (file) => {
  const browser = file['browser'];
  if (!isObject(browser) || !('ownAlways' in browser)) return file;
  return { ...file, browser: without(browser['ownAlways'] === true && !('always' in browser) ? { ...browser, always: 'own' } : browser, 'ownAlways') };
};

/** `ownCalls` was each folder's `on` or `off` for Briefy's own calls; own calls in the worker's own session are the one
 *  way now. A folder that said `off` chatted on the one model kept for every folder (`front`): that becomes the
 *  folder's own choice rather than being lost. */
const ownCallsGone: Step = (file) => {
  const { ownCalls, front } = file;
  const roles = isObject(file['roles']) ? file['roles'] : {};
  const rest = without(file, 'ownCalls');
  if (!isObject(ownCalls) || typeof front !== 'string') return rest;
  const off = Object.keys(ownCalls).filter((folder) => ownCalls[folder] === 'off' && !(isObject(roles[folder]) && 'front' in roles[folder]));
  return off.length === 0 ? rest : { ...rest, roles: { ...roles, ...Object.fromEntries(off.map((folder) => [folder, { ...(isObject(roles[folder]) ? roles[folder] : {}), front }])) } };
};

/** Integrated plan chat became opt-in: a file from before the setting that chats on a plan keeps doing so. */
const planChatKept: Step = (file) => {
  if (Object.hasOwn(file, 'planChat')) return file;
  const roles = isObject(file['roles']) ? Object.values(file['roles']) : [];
  return { ...file, planChat: isPlanChat(file['front']) || roles.some((of) => isObject(of) && isPlanChat(of['front'])) };
};

/** `eye` was the choice to download a vision model, which nothing used. Every file written while it stood holds it. */
const eyeGone: Step = (file) => without(file, 'eye');

const STEPS: readonly Step[] = [archivedNamed, doorNamed, ownCallsGone, planChatKept, eyeGone];
/** The version this build writes: every step taken. */
const VERSION = STEPS.length;

const schema = z.object({
  /** How many of the file's steps it has had (`STEPS`). A file with none is from before versions: it has had no step. */
  version: z.number().int().nonnegative().default(VERSION),
  front: z.string().nullable().default(null),
  /** Integrated plan chat is opt-in; files predating this setting retain an explicit plan chat choice. */
  planChat: z.boolean().default(false),
  /** Explicit native Codex option; usage stops are the user's choice and default off. */
  nativeCodex: z.object({ enabled: z.boolean().default(false), stopAt: z.number().int().min(1).max(MAX_PERCENT).nullable().default(null), noticeReset: z.number().nonnegative().default(0), noticeChoice: z.enum(['', 'pending', 'keep-going', 'stop']).default(''), ordinaryAllowed: z.boolean().nullable().default(null), spendStopped: z.boolean().default(false) }).prefault({}),
  /** How tasks are assigned (A6): the cost policy, and the adapter this repo is pinned to ('' = none). */
  policy: z.string().default('balanced'),
  /** Kept for stores written before pins were per repo; `pins` is what is read and written now. */
  pin: z.string().default(''),
  /** Which model each repo is pinned to, by the repo's own path (A6, A8). */
  pins: z.record(z.string(), z.string()).default({}),
  /** A model chosen per role, per repo (16.5b): `{ '/path/to/repo': { reviewer: 'codex' } }`. Absent is the
   *  normal case — every role answers without being configured, and this only records a developer's override. */
  roles: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** Whether finished work is reviewed on another model automatically (A3). */
  review: z.string().default('on'),
  /** Whether the composer shows the chat model's guess at your next line (task row 96, `harness/suggest-mode.ts`): `on`
   *  or `off`. A word, as `review` is: one this build does not know (an older `sure` or `every`) reads as the default, on. */
  suggest: z.string().default('on'),
  /** Bone or Paper (M17 17.0): what every client of this daemon paints in. A word, so an older build reads a newer file. */
  theme: z.string().default(DEFAULT_THEME),
  /** How a worker's state is marked — `dots` or `symbols` (`core/theme.ts marksOf`) — set by `/marks` or the settings
   *  dialog, and painted by every client like the theme. A word, for the same reason. */
  marks: z.string().default(DEFAULT_MARKS),
  /** Every repo this daemon has attached, most recent last (17.1): what `repos.list` still lists after a restart, so one
   *  session reaches every repo the developer ever opened here, not only the ones with tasks in the store. */
  repos: z.array(z.string()).default([]),
  /** Repos that have left the sidebar — `/repo archive` and `/repo remove` both write this one list (E7). Kept
   *  rather than only removed from `repos`: a task in the store names the repo it ran in for ever, and that alone
   *  is enough to make the row again — so leaving has to be a fact of its own or it lasts until the next
   *  `repos.list`. `/repo add`, the picker or `^Z` clears it; a boot or a reconnect does not (2026-09-15). */
  archived: z.array(z.string()).default([]),
  /** **Repos where the owner has confirmed full-auto** with the agreement rate in front of them (part E item 3,
   *  shadow mode). A repo dialled to full-auto that is *not* in this list is in **shadow**: the dial says
   *  full-auto because that is what was asked for, the supervisor runs and decides nothing, every question is
   *  still a card, and `auto-edits` is what actually governs a worker until the owner takes the switch.
   *
   *  One list rather than a state per repo: the state is the dial and this bit, derived (`harness/shadow.ts`),
   *  because a stored state machine is one that can disagree with the dial the owner is looking at. */
  fullAuto: z.array(z.string()).default([]),
  /** The dial, by folder: what the owner last asked for in each. It lived in the attachment alone, so the
   *  re-attach after a folder became a repo — and every daemon restart — began at `auto-edits` and asked for
   *  everything the owner had just said not to ask about (2026-09-16). A word this build does not know is read
   *  as the default (`harness/modes.ts asProfile`). */
  dials: z.record(z.string(), z.string()).default({}),
  /** The dial by folder as the user last set it at this machine's own terminal, '' once another client moved it. It counts
   *  only while it is the position in `dials`. Absent, the position stands as it is; one that cannot be read is '', and for
   *  every folder where the field itself cannot (`core/profile.ts dialledHere`). */
  dialsHere: z.record(z.string(), z.string().catch('')).catch({ [EVERY]: '' }).default({}),
  /** **The effort dial**, by folder like the dial above (the owner, 2026-09-25): `low` · `medium` · `high`, how fast
   *  work goes and what it buys (`harness/effort.ts`). Absent is `medium`; a word this build does not know is too. */
  efforts: z.record(z.string(), z.string()).default({}),
  /** **The worker model**, by folder (the owner, 2026-10-16): `auto` · `opus` · `sonnet` · `haiku` (`harness/worker-model.ts`). Absent is `auto`. */
  workerModels: z.record(z.string(), z.string()).default({}),
  /** **How full-auto's finished work goes to GitHub**, by folder (the owner, 2026-12-11, after an outside test found it
   *  pushed, opened a PR and merged unasked): a `Publishing` word, asked once before a repo's first push, changed with
   *  `/github`, said by `briefy doctor`. Absent is not asked yet; a word this build does not know is too. */
  publishing: z.record(z.string(), z.string()).default({}),
  /** The settings the dialog and `/budget` keep, by project, '' for every project (`core/setting.ts`). */
  prefer: settingsSchema.default({}),
  /** The owner's one answer to the fast-mode card (asked the first time a folder goes to `low`): `yes` · `no` · ''
   *  while never asked. Fast mode bills usage credits, not the plan, so it is theirs to say — once, for every repo. */
  fastMode: z.string().default(''),
  /** The owner's one answer to the model-fallback card (`harness/capacity.ts`, asked the first time a model is down):
   *  `move` · `wait` · '' while never asked. Whether a task may go to the next model of the same login is theirs to
   *  say — once, for every repo; a word this build does not know is never asked. */
  modelFallback: z.string().default(''),
  /** By CLI, the user's one answer to whether Briefy may keep its hook in that CLI's own settings while a chat with it is
   *  open: `yes` · `no`; a CLI never asked about is absent. */
  hookIn: z.record(z.string(), z.string()).default({}),
  /** Each folder's answer to the card asked before work moves off the worker you chose (`harness/plan-move.ts`):
   *  `move` · `wait`; a folder never asked is absent. */
  planMoves: z.record(z.string(), z.string()).default({}),
  /** The owner's one answer to keeping today's API or ChatGPT chat: '' while never asked.
   *  Kept separately from the model-fallback answer so neither choice overwrites the other. */
  keepChat: z.string().default(''),
  /** **Repos whose every PR Briefy reviews** (`harness/pr-review.ts`), by folder: `/review prs on` adds one. Reviews
   *  are posted on GitHub, so the list is the owner's standing word for it — absent, only `/review pr <n>` reviews. */
  prReviews: z.array(z.string()).default([]),
  /** **Repos whose issues labelled `briefy` are not work** (`harness/issues.ts`), by folder. `/settings issues off`
   *  stops the intake in every repo. */
  issuesOff: z.array(z.string()).default([]),
  /** **Linear teams whose issues are work** (`harness/linear.ts`, plan step 2c), by folder: `/linear team ENG` binds
   *  one. The key is not here — it is sealed in the store (`/linear connect`); absent a team, Linear is never asked. */
  linearTeams: z.record(z.string(), z.string()).default({}),
  /** **The Slack door** (`clients/slack.ts`, plan step 2c): the folder its lines are typed in, the one Slack user who
   *  may drive it — paired by the code `/slack connect` prints — and the direct message they paired from, where Briefy
   *  answers. The two tokens are sealed in the store. */
  slack: z.object({ folder: z.string().default(''), user: z.string().default(''), channel: z.string().default('') }).prefault({}),
  /** **Lines on a clock** (`harness/every.ts`), by folder: `/every night <line>` adds one; `last` is when it last ran. */
  schedules: z.array(z.object({ folder: z.string(), when: z.string(), line: z.string(), last: z.number().default(0) })).default([]),
  /** The cockpit's three dragged sizes, by folder (T20): the sidebar's columns, the dock's rows, the diff pane's
   *  columns — `{ "/path": { "sidebar": 30, "dock": 12, "diff": 40 } }`. A field left out is that edge at its
   *  default; the diff is absent until it is dragged, because its default is a share of whatever terminal the
   *  client has. Per folder, like the dial, and read back at attach. */
  sizes: z.record(z.string(), cockpitSizes).default({}),
  /** What this daemon may run at once, and what it may spend (P14): `{ "limits": { "workers": 8, "dayUsd": 40 } }`.
   *  Every field is optional and absence is the default, so a file written before limits existed reads exactly
   *  as it did. The machine's own ceiling still applies over the top of whatever is written here — a number the
   *  hardware cannot hold is answered with both numbers, never silently obeyed (`core/limits.ts`). */
  limits: limitsSchema.prefault({}),
  /** The relay this daemon dials (M14): where, and as whom. Empty url = no relay. Its two tokens and its seal key are
   *  sealed in the store (`core/sealed-tokens.ts`); a build before kept them here, and they are read once, moved there
   *  and taken out — nothing writes them here again. */
  relay: z.object({ url: z.string().default(''), id: z.string().default(''), daemonToken: z.string().optional(), phoneToken: z.string().optional(), sealKey: z.string().optional(), /** The phones' push tickets (`harness/relay-push.ts`). */ pushTickets: z.array(z.string()).default([]), /** Their Live Activities' tickets (`harness/relay-activity.ts`). */ activityTickets: z.array(z.string()).default([]), /** When the last push that ended them was accepted (unix ms), 0 for never. */ activityEndedAt: z.number().default(0), /** When the day's summary is pushed, `HH:MM` on this machine's clock; '' for never (`harness/relay-summary.ts`). */ summaryAt: z.string().default(''), /** When the last one was weighed (unix ms): one a day, across restarts. */ summarySent: z.number().default(0) }).prefault({}),
  /** OpenAI-compatible servers of the developer's own (D18): `[{ "name": "local", "url": "http://…/v1", "keyEnv":
   *  "MY_KEY" }]`, written by `/model add`. The key itself is never here — `keyEnv` names the variable that holds
   *  it, '' for a server that takes none — and an endpoint whose variable is not set is not listed (R22). */
  endpoints: z.array(z.object({ name: z.string(), url: z.string(), keyEnv: z.string().default('') })).default([]),
  /** Your own API keys switched off, by vendor (task row 109, `providers/keys.ts`): `{ "<vendor>": "off" }`, written by
   *  `/key off`. Absent is on. The key itself is never here — it is sealed in the store, or your shell's variable. */
  keys: z.record(z.string(), z.string()).default({}),
  /** Your word on which of your environment's variables hold a secret (`workers/kept-out.ts`): `{ "GOPROXY": false,
   *  "DEPLOY_TOKEN": true }`. It stands over the chat model's answer; a name in neither is a secret. */
  envSecrets: z.record(z.string(), z.boolean()).default({}),
  /** Folders of yours workers and the chat's commands may read, whole (`workers/named-folders.ts`): `["~/sdks/kit"]`. Your
   *  hand alone writes it. */
  workerReads: z.array(z.string()).default([]),
  /** API refusals survive a restart: reset times only; null waits for an explicit provider fix. */
  keyLimits: z.record(z.string(), z.number().int().positive().nullable()).default({}),
  /** What you said once to do when a plan or a credit runs out (task row 125): `<vendor>.plan` → `key`, `<vendor>.credit` → `plan`. */
  whenOut: z.record(z.string(), z.string()).default({}),
  /** Code-context servers of the developer's own (owner, 2026-10-01: the RAG gap): MCP servers every headless
   *  worker is given, by a command it starts in its jail or a url — `[{ "name": "code", "command": ["index-server",
   *  "--stdio"] }]`, written by `/context add`. Briefy runs no index of its own; whichever server is named is the index.
   *  `here`: added at this machine's own terminal, or taken as theirs there, which the user's own work needs. */
  context: z.array(z.object({ name: z.string(), command: z.array(z.string()).default([]), url: z.string().default(''), here: z.literal(true).optional() })).default([]),
  /** The paired Chrome's door (T3): the loopback port the daemon listens on for the extension, written the first time
   *  an extension asks for the key (T33), 0 until then. The token that admits it is sealed in the store
   *  (`core/sealed-tokens.ts`); a build before kept it here, and it is read once, moved there and left '' after. */
  /** `always` (T44; T11, T33 before it): the one door kept, by `/browser always extension|door|own` — the
   *  extension in the person's browser, the person's browser through its debug door, or Briefy's own window —
   *  and '' while none is: the extension or the door where one is there, else Briefy's own window, nobody asked.
   *  Nothing else sets it: `/browser open` is not kept. The old `ownAlways: true` is read once as `always: 'own'`
   *  and never written again. */
  browser: z.object({ port: z.number().int().default(0), token: z.string().default(''), always: z.enum(['', 'extension', 'door', 'own']).default('') }).prefault({}),
  /** The first run (task row 54): `toured` is '' until the dry run is watched (`done`) or turned down (`skipped`),
   *  and the welcome card is never offered again after either; `tips` are the one-time tips already shown. */
  onboarding: z.object({ toured: z.enum(['', 'done', 'skipped']).default(''), tips: z.array(z.string()).default([]) }).prefault({}),
  /** Learning (2026-09-24, `browser/learn.ts`), both off until `/learn` turns one on: `idle` — while nothing runs, a
   *  site's search found in a throwaway browser; `decisions` — each plan kept on this machine for a local picker. */
  learn: z.object({ idle: z.boolean().default(false), decisions: z.boolean().default(false) }).prefault({}),
  /** **Scale step 2's switches** (design §4.7, §4.3; each goes back to the old way by a word, locked handoff §4
   *  "Rollback"): the proxy and the login forwarders on a thread of their own (`egressThread`), each worker's proxy
   *  address with a password of its own (`egressTokens`), the tunnels a worker may hold open at once (`tunnels`; null,
   *  Briefy's own number; 0, no limit), and each proxied worker held to a port of its own of the proxy, its
   *  jail shut to every other port of Briefy's reserved block (`pinLocal`, `workers/env.ts DOORS`). Step 3's (design §4.4):
   *  a graceful stop lets the holder's rooms run on (`releaseRooms`); the holder runs from a bundle of its own, never the
   *  checkout (`holderBundle`); a holder that answers late, or speaks another protocol, no longer stops the boot
   *  (`holderTolerant`). Step 4's: an update waits two minutes for its safe point, then leaves what still works for the
   *  next daemon, a task cut mid-check to be checked again there (`rollingUpdate`). Step 5's: a worker weighed by its
   *  physical footprint, not its resident size (`weighFootprint`); and the count made by memory alone, the fixed six and
   *  cores−1 gone (`countFollowsMemory`, off until steps 1–2 pass their live gates: the owner, 2026-10-23). Step 6b's: every
   *  row change said to the clients that read rows, and the topics they ask for (`subscriptions`); off, the
   *  daemon names none of it in its hello, and every client listens and reads the board as before. Step 6d's: the cards a
   *  daemon before this one left up closed at boot, and a phone paired for push keeping cards open a day with no client
   *  here (`keptCards`). */
  scale: z.object({ egressThread: z.boolean().default(true), egressTokens: z.boolean().default(true), tunnels: z.number().int().nonnegative().nullable().default(null), pinLocal: z.boolean().default(true), releaseRooms: z.boolean().default(true), holderBundle: z.boolean().default(true), holderTolerant: z.boolean().default(true), rollingUpdate: z.boolean().default(true), weighFootprint: z.boolean().default(true), countFollowsMemory: z.boolean().default(false), subscriptions: z.boolean().default(true), keptCards: z.boolean().default(true) }).prefault({}),
  /** A newer Briefy, said once and snoozed (T30, `core/update-check.ts`): `check` false turns it off; `auto` false
   *  leaves only that line where an install would update itself (`clients/self-update.ts`); the rest is the
   *  daemon's own bookkeeping — the latest version seen and when, the snooze and its rung, the version that ran last.
   *  `prices` false: the public price lists are not fetched (`harness/pricing.ts`) — the daemon's one other call out
   *  that is nobody's model, said and switched beside the update's (2026-11-27). */
  update: z.object({ check: z.boolean().default(true), auto: z.boolean().default(true), prices: z.boolean().default(true), latest: z.string().default(''), checkedAt: z.number().default(0), snoozedUntil: z.number().default(0), snoozes: z.number().int().default(0), ran: z.string().default('') }).prefault({}),  /** The features turned off, by their word (`core/features.ts`; `/settings phone|files on|off`): none by default.
   *  A list of words, so a build that does not know one (a retired one, `films`, among them) leaves it in the file. */
  off: z.array(z.string()).default([]),
});

export type Config = z.infer<typeof schema>;

const DEFAULTS: Config = schema.parse({});
/** The settings where the ones the user kept cannot be read: their own work stays in the sandbox, as they may have set. */
const SANDBOXED: Settings = { [EVERY]: { ownWork: 'sandbox' } };
/** What a file that exists and cannot be read answers; a missing one is a new home, and answers the defaults. */
const UNREAD: Config = { ...DEFAULTS, prefer: SANDBOXED, dialsHere: { [EVERY]: '' } };

/** What a boot that must not touch the developer's file uses instead (evals, tests). */
export const DEFAULT_CONFIG: Config = DEFAULTS;

/** **A folder's role choices** (16.5b): its own, wherever it has any (a cleared one too) — and a folder never set up takes
 *  the one chat every folder that chose one chose: a second repo asked "choose who answers" again (developer drive,
 *  2026-12-10). Where folders chose differently, a new one is left to its card. The one reader of `roles` by folder. */
export const rolesIn = (config: Pick<Config, 'roles'>, folder: string): Readonly<Record<string, string>> => {
  const own = config.roles[folder];
  if (own !== undefined) return own;
  const fronts = new Set(Object.values(config.roles).flatMap((r) => (r['front'] === undefined ? [] : [r['front']])));
  const [only] = fronts;
  return fronts.size === 1 && only !== undefined ? { front: only } : {};
};

/** The ways full-auto's finished work can go, as `/github` takes them, and what each does. */
const PUBLISHING = ['pr', 'merge', 'local'] as const;
export type Publishing = (typeof PUBLISHING)[number];
export const PUBLISHING_SAID: Readonly<Record<Publishing, string>> = {
  pr: 'pushes and opens a pull request · you merge it',
  merge: 'opens a pull request, merges it once GitHub checks pass (never with no checks)',
  local: 'merges into your checkout here · nothing is pushed',
};
/** The one-time card before a repo's first push (`harness/pr-auto.ts`): its question, and its answers, Enter's first. */
export const PUBLISHING_ASK = 'How should full-auto send finished work to GitHub from this repo? Asked once — /github changes it.';
export const PUBLISHING_ANSWERS: Readonly<Record<string, Publishing>> = { 'open PRs': 'pr', merge: 'merge', 'keep local': 'local' };
/** A folder's word on publishing, or null where it has not said one this build knows. */
export const publishingIn = (config: Pick<Config, 'publishing'>, folder: string): Publishing | null => PUBLISHING.find((w) => w === config.publishing[folder]) ?? null;

/** **The one reader** of whether a feature runs (`core/features.ts`): on until its word is in `off`. */
export const featureOn = (config: Pick<Config, 'off'>, name: Feature): boolean => !config.off.includes(name);

/** What `briefy pair` and `briefy relay` say while the phone link is off: nothing is written, nothing dialed. */
export const PHONE_OFF = 'the phone link is off here · /settings phone on turns it on, then pair again';
/** What a check that declares files to keep says, passed, while made files are off (`harness/kept.ts`). */
export const FILES_OFF = 'made files are off, so none was kept · /settings files on turns them on';
/** The relay the daemon dials: the kept one, with no address while the phone link is off — its sealed keys and a
 *  phone's tickets stay kept, so turning it on again needs no new pairing. */
export const relayOf = (config: Pick<Config, 'relay' | 'off'>): Config['relay'] => (featureOn(config, 'phone') ? config.relay : { ...config.relay, url: '' });

/** One bad field must not cost the rest. `safeParse` is all-or-nothing over the object, and a single wrong type
 *  — `"review": true` where a word belongs — used to discard the whole file. On the next boot the front choice,
 *  the policy, every per-repo pin, every per-role model, the theme, every remembered repo and both of the
 *  relay's tokens were gone, and the file that held them had been rewritten with the defaults (R27,
 *  2026-09-04). Each key is read on its own now, so a field Briefy cannot read costs only that field. */
const salvage = (value: Fields): Config => {
  const fields = fieldsOf(value);
  const whole = schema.safeParse(fields);
  if (!whole.success) return UNREAD;
  const lost = new Set(Object.keys(value).filter((key) => !(key in fields)));
  const config = { ...whole.data, ...(lost.has('prefer') ? { prefer: SANDBOXED } : {}), ...(lost.has('dials') ? { dialsHere: { ...whole.data.dialsHere, [EVERY]: '' } } : {}) };
  unread.set(config, lost);
  return config;
};

/** The fields of a file each config read from one could not be read from: their default stands in it. */
const unread = new WeakMap<Config, ReadonlySet<string>>();

/** The fields of the file a config was read from that could not be read, each standing at its default. */
export const unreadFields = (config: Config): readonly string[] => [...(unread.get(config) ?? [])];

/** Whether a config holds these fields as the file has them — false for the defaults a missing, torn or broken file
 *  answers, and for a field whose own value could not be read. */
export const readWhole = (config: Config, ...fields: readonly (keyof Config)[]): boolean => {
  const lost = unread.get(config);
  return config !== DEFAULTS && config !== UNREAD && !fields.some((f) => lost?.has(f) === true);
};

/** Each field of `source` the schema can read, on its own. */
const fieldsOf = (source: Record<string, unknown>): Record<string, unknown> => {
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    if (!(key in source)) continue;
    const one = field.safeParse(source[key]);
    if (one.success) kept[key] = one.data;
  }
  return kept;
};

const noted = new Set<(line: string) => void>();
/** Hears what a person should know of their settings file, each thing once, in one sentence they can act on: a file
 *  set aside, one a newer build wrote, one that could not be brought up to this build. */
export const onConfigNote = (hear: (line: string) => void): (() => void) => {
  noted.add(hear);
  return () => noted.delete(hear);
};
const onceSaid = new Set<string>();
/** Says `line` of your settings to whoever listens. */
export const noteConfig = (line: string): void => { for (const hear of noted) hear(line); };
const noteOnce = (line: string): void => {
  if (onceSaid.has(line)) return;
  onceSaid.add(line);
  noteConfig(line);
};

/** How many steps a file says it has had: none where it says nothing a count can be read from. */
const versionOf = (file: Fields): number => {
  const said = z.number().int().nonnegative().safeParse(file['version']);
  return said.success ? said.data : 0;
};

/** **The file brought to this build's version**: each step it has not had, in order, then written whole with the
 *  version that says so, so the steps run once. A file a newer build wrote is left exactly as it is — its steps are
 *  not this build's to undo — and read for the fields this build knows, said once. A file that could not be written
 *  is still read as stepped, said once, and stepped again at the next read. */
const stepped = async (path: string, file: Fields): Promise<{ readonly file: Fields; readonly text?: string }> => {
  const had = versionOf(file);
  if (had > VERSION) noteOnce(`${path} was written by a newer Briefy (settings version ${String(had)}, this one reads ${String(VERSION)}): it is read for the settings this version knows and left as it is`);
  if (had >= VERSION) return { file };
  const now = { ...STEPS.slice(had).reduce((fields, step) => step(fields), file), version: VERSION };
  const text = `${JSON.stringify(now, null, INDENT)}\n`;
  const kept = await tryCatch(() => writeOwnerOnly(path, text));
  if (!kept.ok) noteOnce(`${path} could not be rewritten for this version of Briefy (${kept.error.message}): it is read as if it had been, and tried again when it is next read`);
  return { file: now, ...(kept.ok ? { text } : {}) };
};

/** What the file holds, whether it was readable at all — a file that is not a JSON object is not a file to overwrite — whether
 *  it was read, why it could not be opened when it exists (only a missing file is no settings), its raw fields, and the
 *  text it was rewritten to where a step was taken. */
const readFileConfig = async (path: string): Promise<{ readonly config: Config; readonly readable: boolean; readonly read: boolean; readonly unopened?: string; readonly raw?: Fields; readonly text?: string }> => {
  const raw = await tryCatch(() => readFile(path, 'utf8'));
  if (!raw.ok) return 'code' in raw.error && raw.error.code === 'ENOENT' ? { config: DEFAULTS, readable: true, read: false } : { config: UNREAD, readable: true, read: false, unopened: raw.error.message };
  const json = attempt((): unknown => JSON.parse(raw.value));
  if (!json.ok || !isObject(json.value)) return { config: UNREAD, readable: false, read: false };
  const { file, text } = await stepped(path, json.value);
  return { config: salvage(file), readable: true, read: true, raw: file, ...(text === undefined ? {} : { text }) };
};

/** This process's reads and writes of one config file, one at a time. */
const inTurn = <T>(path: string, work: () => Promise<T>): Promise<T> => oneAtATime(`config:${resolve(path)}`, work);

/** A read takes its turn with this process's writes, so it answers what the last one wrote. */
export const readConfig = (path: string): Promise<Config> => inTurn(path, async () => (await readFileConfig(path)).config);

/** The config as this process last read or wrote it, by the file's own path, with the file's stamp at that moment:
 *  what `settings.get` answers from. */
const held = new Map<string, { readonly stamp: string; readonly config: Config }>();

/** The config from memory while the file is the one held, in its turn with this process's writes: each call stats the
 *  file, and reads it again only when its stamp moved — another process wrote it, or a person repaired it by hand. The
 *  stamp is taken before the read, so a write landing during it moves the stamp for the next call. Only a file that was
 *  really read is held: a missing, unopenable or broken one answers the defaults and is read again next time. */
export const heldConfig = (path: string): Promise<Config> => inTurn(path, async () => {
  const key = resolve(path);
  const stamp = stampOf(key)?.stamp;
  const kept = held.get(key);
  if (kept !== undefined && kept.stamp === stamp) return kept.config;
  const { config, read, text } = await readFileConfig(path);
  // A step rewrote the file after the stamp was taken: the stamp held is the rewritten file's.
  const now = text === undefined ? stamp : await stampHolding(path, text);
  if (read && now !== undefined) held.set(key, { stamp: now, config });
  else held.delete(key);
  return config;
});

/** Where a config Briefy could not read is kept, rather than lost: it is the only copy of the developer's own
 *  settings, and a human can repair it by hand where a machine cannot (R27). */
const UNREADABLE_SUFFIX = '.unreadable';

/** The unreadable file moved to a name of its own, never onto one kept earlier; why where it could not be moved. */
const setAside = async (path: string): Promise<Result<void, string>> => {
  const first = `${path}${UNREADABLE_SUFFIX}`;
  const kept = (await tryCatch(() => stat(first))).ok ? `${first}.${String(Date.now())}` : first;
  const moved = await tryCatch(() => rename(path, kept));
  if (!moved.ok) return err(`${path} cannot be read as settings and could not be set aside (${moved.error.message}), so nothing was written over it`);
  noteOnce(`${path} could not be read as settings: it is kept as ${kept}, and a new file was written with the defaults`);
  return ok(undefined);
};

/** The file's stamp while it still holds `text`, or undefined. A stamp taken after a write proves nothing alone:
 *  another process may have written between the two. So the stamp is taken first and the file read back after it —
 *  a write that landed before the stamp shows in the bytes, and one that lands after it moves the stamp. */
const stampHolding = async (path: string, text: string): Promise<string | undefined> => {
  const stamp = stampOf(resolve(path))?.stamp;
  const back = await tryCatch(() => readFile(path, 'utf8'));
  return back.ok && back.value === text ? stamp : undefined;
};

/** What a write changes: the fields it sets, or how to make them from what the file holds when its turn comes — null
 *  where nothing is to change, and nothing is written. */
type FilePatch = Partial<Config> | ((now: Config) => Partial<Config> | null);

/** A patch is merged over what the file already holds, so choosing a front never forgets the policy. The file
 *  is the owner's alone (`writeOwnerOnly`): an older build kept tokens in it until they are moved. This process's writes
 *  take turns: two at once each read the file before the other wrote it, and the later put the earlier's field back. */
export const writeConfig = (path: string, patch: FilePatch): Promise<Result<void, string>> => inTurn(path, () => written(path, patch));

const written = async (path: string, patch: FilePatch): Promise<Result<void, string>> => {
  const { config, readable, unopened, raw } = await readFileConfig(path);
  if (unopened !== undefined) return err(`${path} could not be read (${unopened}), so nothing was written over it`);
  const change = typeof patch === 'function' ? patch(config) : patch;
  if (change === null) return ok(undefined);
  const aside = readable ? ok(undefined) : await setAside(path);
  if (!aside.ok) return aside;
  const next = { ...config, ...change };
  // A field this build cannot read (a newer build's, or a value it does not know) is written back as it was.
  const text = `${JSON.stringify({ ...next, ...Object.fromEntries(unreadFields(config).filter((key) => !(key in change)).map((key) => [key, raw?.[key]])) }, null, INDENT)}\n`;
  const r = await tryCatch(() => writeOwnerOnly(path, text));
  // A write that failed, a file that cannot be stamped after it, or one another process wrote over it leaves the file
  // unknown: the next read of the memory reads the file again.
  const key = resolve(path);
  const stamp = r.ok ? await stampHolding(path, text) : undefined;
  if (stamp !== undefined) held.set(key, { stamp, config: next });
  else held.delete(key);
  return r.ok ? ok(undefined) : err(r.error.message);
};

/** Whether a feature is off, read off the file where no config is in hand (a check's thread, a tool, the CLI). */
export const featureOff = async (name: Feature, path: string = paths.config): Promise<boolean> => !featureOn(await heldConfig(path), name);

const FEATURE_USAGE = `usage: /settings ${FEATURES.join('|')} on|off`;
/** What turning each off stops, said once as it is turned off. */
const OFF_MEANS: Readonly<Record<Feature, string>> = {
  phone: 'this machine stops dialing the relay, and `briefy pair` pairs no phone',
  files: 'a check keeps no files, and a chat line’s files are not measured',
  issues: 'open GitHub issues labelled briefy are no longer taken as tasks, in any repo',
};
const standing = (config: Pick<Config, 'off'>, name: Feature): string => `${FEATURE_NAMES[name]} ${featureOn(config, name) ? 'on' : 'off'}`;

/** The features as `/settings` says them, in one line. */
export const featuresSaid = async (path: string = paths.config): Promise<string> => {
  const config = await heldConfig(path);
  return `features · ${FEATURES.map((name) => standing(config, name)).join(' · ')} · /settings ${FEATURES.join('|')} on|off`;
};

/** `/settings phone|files|issues [on|off]`: the word kept in `off`, or taken out of it; bare, where it stands. Null
 *  where the first word names no feature: the line is some other setting's. */
export const featureSaid = async (rest: readonly string[], path: string = paths.config): Promise<Result<string, string> | null> => {
  const [name, how, ...more] = rest;
  if (!isFeature(name)) return null;
  if (more.length > 0 || (how !== undefined && how !== 'on' && how !== 'off')) return err(FEATURE_USAGE);
  if (how === undefined) return ok(`${standing(await readConfig(path), name)} · /settings ${name} on|off`);
  const saved = await writeConfig(path, (now) => (featureOn(now, name) === (how === 'on') ? null : { off: how === 'on' ? now.off.filter((f) => f !== name) : [...now.off, name] }));
  if (!saved.ok) return err(`${FEATURE_NAMES[name]}: not kept — ${saved.error}`);
  return ok(how === 'on' ? `${FEATURE_NAMES[name]} on` : `${FEATURE_NAMES[name]} off: ${OFF_MEANS[name]} · /settings ${name} on brings it back`);
};

/** **A folder's word on publishing, read and kept in the file each time** (the owner, 2026-12-11): `/github` and the
 *  one-time card before a repo's first push both write it, and the daemon's held copy would not see the other's word. */
export type PublishingDoor = { readonly now: () => Promise<Publishing | null>; readonly keep: (w: Publishing) => Promise<void>; readonly forget?: () => Promise<void> };
export const publishingDoor = (folder: string, path: string = paths.config): PublishingDoor => ({
  now: async () => publishingIn(await readConfig(path), folder),
  keep: async (w) => { await writeConfig(path, (c) => ({ publishing: { ...c.publishing, [folder]: w } })); },
  forget: async () => { await writeConfig(path, (c) => ({ publishing: Object.fromEntries(Object.entries(c.publishing).filter(([k]) => k !== folder)) })); },
});
/** `ask`: the folder's word taken back, so the one-time card asks again before the next push (the settings row's way
 *  back to the default, 2026-12-12). */
const ASK = 'ask';
const WORDS = [...PUBLISHING, ASK].join('|');
/** The folder's word once `said` is done: a known word kept, `ask` taken back, and nothing said read as it stands. */
const keptAfter = async (door: PublishingDoor, said: string): Promise<Publishing | null> => {
  if (said === ASK) {
    await door.forget?.();
    return null;
  }
  const wanted = PUBLISHING.find((w) => w === said);
  if (wanted === undefined) return door.now();
  await door.keep(wanted);
  return wanted;
};
/** `/github [pr|merge|local|ask]`: how full-auto's finished work goes to GitHub from this folder, said and kept. */
export const githubSaid = async (door: PublishingDoor, rest: readonly string[]): Promise<Result<string, string>> => {
  const said = rest[0] ?? '';
  if (!['', ASK, ...PUBLISHING].includes(said)) return err(`no such word: ${said} · /github ${WORDS}`);
  const w = await keptAfter(door, said);
  return ok(w === null ? `github: not chosen — asked before the first push · /github ${WORDS}` : `github ${w}: ${PUBLISHING_SAID[w]}`);
};

/** The settings a daemon starts on, held; and said where what the user kept for their own work could not be read. */
export const holdPreferred = (config: Config, path: string = paths.config): void => {
  holdSettings(config.prefer);
  if (config === UNREAD || unreadFields(config).includes('prefer')) noteOnce(`${path} could not be read for how your own work runs, so it runs in the sandbox · /settings own-work`);
};

/** Keep a change to the settings of `scope` (`core/setting.ts`) in the file, and hold what the file then says (`holdSaved`). */
export const keepSetting = async (scope: string, patch: SettingChange, path: string = paths.config): Promise<Result<void, string>> => {
  let next: Settings = {};
  const kept = await writeConfig(path, (c) => {
    next = patched(c.prefer, scope, patch);
    return { prefer: next };
  });
  if (kept.ok) holdSaved(next);
  return kept;
};
