// **Your own API key, held by Briefy**: pasted once on a card (`/key`, `harness/key-said.ts`), checked with the
// vendor's own model list, kept sealed (`memory/store-secrets.ts`), and read here, live, by everything that calls a
// vendor with a key — the chat, the API worker, Codex on a key, and the rooms whose CLI takes the same key — so a key
// reaches each of them at once, with no restart. A key in your shell still works and wins, as every vendor's own CLI
// lets it: the newest one a `briefy` handed in from its shell (`shell-keys.ts`), else the one the daemon started with —
// what a script or CI starts briefy with. Every surface says which is used (`keySource`). A key can be switched off
// without being forgotten: every role on it goes back to your plan, and switched on again they come back.
//
// The vendors' own terms allow it. Anthropic: "This does not restrict how customers provision and manage their own API
// keys … provided the resulting usage is billed to the key owner" (code.claude.com/docs/en/legal-and-compliance).
// OpenAI: "store them in a secure location" (developers.openai.com/api/docs/ guides/production-best-practices). Never a
// key Briefy ships; never one person's key for another.
import { createKeyLimits } from './key-limits.js';
import { createGoalYes } from './key-goals.js';
import { digestedNames } from '../core/known-digests.js';
import { credentialsHidden, isCredential, keptOutNow, type Known } from '../core/secrets.js';
import type { AdapterId } from '../workers/adapter.js';
import { z } from 'zod';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Cause, Fault } from '../core/fault.js';
import { KEY_FROM, SHELL_KEYS, shellKeysIn } from './shell-keys.js';
import { catalog, onLearned, type Family } from './catalog.js';
import { localDay, localHour } from '../core/time.js';
import { MANAGE_USAGE } from './chatgpt-signin.js';
import { planHeard, planSpent, USAGE_LIMIT } from './plan-limits.js';
import { cliLogin as installedLogin, type CliLogin } from './claude-status.js';

export type { CliLogin };

export type KeyVendor = 'anthropic' | 'openai';

export type KeySpec = {
  readonly vendor: KeyVendor;
  /** What a person calls it, on every surface — the screen may not spell a vendor (R18), so it travels there as data. */
  readonly name: string;
  /** The words `/key` takes for it, the first the one it says. */
  readonly words: readonly string[];
  /** The variable a shell gives it in, which wins over a kept one. */
  readonly env: string;
  /** Where the sealed store keeps it. */
  readonly door: string;
  /** A paste that is not one of its keys is refused before any call is made. */
  readonly shape: RegExp;
  /** Where a person makes one: the page's whole address, so every sentence that names it is a link a terminal opens,
   *  never the site and a path of menus to click through. */
  readonly make: string;
  /** The family of candidates it unlocks (`index.ts`), and the one its model list lands in (`discover.ts`). */
  readonly family: Family;
  /** Briefy's own worker on it (`workers/raw.ts`). */
  readonly worker: AdapterId;
  /** The vendor's own CLI on it, where Briefy runs one (task row 126): Claude Code's whole harness, its calls through
   *  the daemon's forwarder (`workers/claude-key.ts`). */
  readonly cli?: string;
  /** Whether a room whose CLI reads `env` runs on it when it was given no key of its own (Aider, Pi, Crush and Goose read
   *  this vendor's). Not the second's: Qwen Code reads its variable for a server of its own, and Codex reaches this one
   *  through Briefy's forwarder already (`workers/openai-plan.ts`). */
  readonly rooms: boolean;
  /** The plan beside it (task row 125): the CLI that runs on it for tasks, its chat's family, and — for a plan whose vendor
   *  asks for it — its own page for your usage, put first when the plan's limit is reached (task row 126: OpenAI, "Make
   *  Manage usage the primary action", developers.openai.com/siwc/ui-ux-guidelines). */
  readonly plan: { readonly adapter: string; readonly family: string; /** That vendor's installed CLI, as the chat lists it with own calls on (`index.ts candidates`): the family its rows are named under, and whether a row per model is the same CLI on the same login — a chat on this key goes there while the key is switched off (`front.ts planTwin`). */ readonly installed: { readonly family: string; readonly models: boolean }; readonly usage?: string; /** What a person calls the plan, and the limit its vendor puts on its shared usage. */ readonly spent?: { readonly name: string; readonly limit: string } };
  /** The words its API says when the key's credit is gone. */
  readonly broke: RegExp;
  readonly limit?: { readonly words: RegExp; readonly page: string; readonly where: string };
  /** Whose models a worker on it runs, as a person says it: `workers on <maker> carry on`. */
  readonly maker: string;
};

export const KEYS: readonly KeySpec[] = [
  { vendor: 'anthropic', name: 'Claude API key', words: ['claude', 'anthropic'], env: SHELL_KEYS.anthropic.env, door: 'api-key:anthropic', shape: /^sk-ant-(?:api\d{2}|usr)-[\w-]{20,}$/u, make: 'https://platform.claude.com/settings/keys', family: 'anthropic-api', worker: 'raw-anthropic', cli: 'claude-code-key', rooms: true, plan: { adapter: 'claude-code', family: 'claude-session', installed: { family: 'claude-binary', models: true } }, broke: /credit balance is too low/iu, limit: { words: /you have reached your (?:specified (?:workspace )?)?API usage limits|enforced_spend_limit_reached/iu, page: 'https://platform.claude.com/settings/billing', where: 'platform.claude.com → Billing → Spend limits' }, maker: 'Claude' },
  { vendor: 'openai', name: 'OpenAI API key', words: ['openai', 'gpt'], env: SHELL_KEYS.openai.env, door: 'api-key:openai', shape: /^sk-[\w-]{20,}$/u, make: 'https://platform.openai.com/api-keys', family: 'openai-api', worker: 'raw-openai', rooms: false, plan: { adapter: 'codex', family: 'codex-thread', installed: { family: 'codex-native-thread', models: false }, usage: MANAGE_USAGE, spent: { name: 'ChatGPT plan', limit: 'subscription sharing limit' } }, broke: /insufficient_quota|credit_balance_exhausted|exceeded your current quota/iu, maker: 'OpenAI' },
];

export const apiLimits = createKeyLimits(KEYS);
/** The user's yes to browser goals on a key (`key-goals.ts`). */
export const goalYes = createGoalYes();

/** **A plan's usage spent in one plain sentence** (S206): the plan and its limit, its reset where known, which connection waits and
 *  what to check — never a sign-in or a network to check: the fault a screen draws it in (`core/fault.ts`). */
export const spentSaid = (spec: KeySpec, resetsAt: number | null = null): Fault => ({
  what: `${spec.plan.spent?.name ?? 'Your plan'}: ${spec.plan.spent?.limit ?? 'usage limit'} reached${resetsAt === null ? '' : ` — resets ${localDay(resetsAt)}, ${localHour(resetsAt)}`}`,
  why: 'Requests through this ChatGPT connection are paused. Your overall plan may still have usage left.',
  next: `Review app limits at ${spec.plan.usage ?? MANAGE_USAGE}, or wait for the applicable reset`,
  fix: null,
});

/** The plan a candidate runs on, where its vendor says when that plan's usage is spent. */
const planOfCandidate = (candidateId: string): KeySpec | undefined => KEYS.find((k) => k.plan.spent !== undefined && candidateId.startsWith(`${k.plan.family}:`));

/** **A call on a plan whose usage is spent waits** (S206): the chat's and the supervisor's, told why in the one sentence
 *  — null where the candidate is on no such plan, or its limit is past (`plan-limits.ts planSpent`). */
export const spentHold = (candidateId: string, now = Date.now()): string | null => {
  const cap = apiLimits.get(candidateId, now);
  if (cap !== null) return apiLimits.said(cap);
  const s = planHeld(candidateId, now);
  return s === null ? null : `${s.what}. ${s.why} ${s.next}.`;
};

/** **What a CLI's shared plan is held for now**, as its vendor's own code said it (`plan-limits.ts planSpent`): null where
 *  the CLI has no such plan, or its limit is past. */
export const spentOn = (adapter: string | undefined, now = Date.now()): { readonly fault: Fault; readonly cause: Cause } | null => {
  const spec = KEYS.find((k) => k.plan.spent !== undefined && k.plan.adapter === adapter);
  const spent = spec === undefined ? null : planSpent(spec.plan.adapter);
  return spec === undefined || spent === null || spent.until <= now ? null : { fault: spentSaid(spec, spent.resetsAt), cause: { kind: 'spent' } };
};

/** The plan's hold, in the fault a screen draws it in: none while the limit is an API's own, said as it came. */
const planHeld = (candidateId: string, now: number): Fault | null => spentOn(planOfCandidate(candidateId)?.plan.adapter, now)?.fault ?? null;
/** …and that hold beside its sentence, for the event that says it (`front-session.ts heldOff`). */
export const heldFault = (candidateId: string, now = Date.now()): { readonly fault?: Fault } => {
  const s = apiLimits.get(candidateId, now) === null ? planHeld(candidateId, now) : null;
  return s === null ? {} : { fault: s };
};

/** **That plan answering again** after its limit was heard: back for every reader of the limit, said once — whoever heard
 *  it first, the chat's answer or the forwarder's (`workers/openai-plan.ts`), which hears the same call end after it. */
export const planBack = (spec: KeySpec): void => {
  if (planSpent(spec.plan.adapter) === null) return;
  planHeard({ adapter: spec.plan.adapter, status: 'allowed', utilization: null, resetsAt: null, window: USAGE_LIMIT });
};

/** **A call on that plan answered** after its limit was heard: it is back (`planBack`). */
export const heardBack = (candidateId: string): void => {
  const spec = planOfCandidate(candidateId);
  if (spec !== undefined) planBack(spec);
};

/** **A call on a candidate's plan, minding its usage** (S206): refused with the one sentence while the limit lasts, and
 *  an answer brings the plan back. The supervisor's calls go through here. */
export const onPlan = async <T>(candidateId: string, call: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const held = spentHold(candidateId);
  if (held !== null) return err(held);
  const answered = await call();
  if (answered.ok) heardBack(candidateId);
  else apiLimits.record(candidateId, answered.error);
  return answered;
};

/** What the chat says when a plan held for its usage answers again, or null for any other word on a plan's limit. */
export const planBackSaid = (l: { readonly adapter: string; readonly status: string; readonly window: string }): string | null => {
  const spent = l.window === USAGE_LIMIT && l.status === 'allowed' ? KEYS.find((k) => k.plan.adapter === l.adapter)?.plan.spent : undefined;
  return spent === undefined ? null : `${spent.name} answers again — Briefy’s chat and supervisor are back on it`;
};

const [FIRST, SECOND] = KEYS as readonly [KeySpec, KeySpec];

export const specOf = (vendor: KeyVendor): KeySpec => (vendor === FIRST.vendor ? FIRST : SECOND);

/** The vendor a word names (`/key claude`), or null. */
export const keyVendorOf = (word: string): KeySpec | null => KEYS.find((k) => k.words.includes(word.toLowerCase())) ?? null;

/** What the ring reads, set once by the daemon's boot (`harness/boot.ts`): the sealed store, the switch kept in the config,
 *  and whether Briefy holds a ChatGPT plan now. Unset — a test, `briefy doctor` before it opens the store — it reads the
 *  environment alone. */
export type KeyRing = { readonly sealed: (door: string) => string | null; readonly off: (vendor: KeyVendor) => boolean; readonly plan: () => boolean; readonly goals?: { readonly saved: Readonly<Record<string, string>>; readonly keep: (saved: Readonly<Record<string, string>>) => void }; readonly limits?: { readonly saved: Readonly<Record<string, number | null>>; readonly keep: (saved: Readonly<Record<string, number | null>>) => void } };

let ring: KeyRing | null = null;
/** The sealed keys, opened once each until the next change: a candidate list is built on every look at the picker. */
const opened = new Map<KeyVendor, string | null>();
const listeners = new Set<() => void>();

/** Every reader told: a key kept, forgotten, or switched. A reader that throws does not stop the others. */
export const keysChanged = (): void => {
  opened.clear();
  for (const heard of [...listeners]) attempt(heard);
};

export const useKeyRing = (next: KeyRing | null): void => {
  ring = next;
  refusedKeys.clear();
  handed.clear();
  apiLimits.bind(next?.limits?.saved ?? {}, next?.limits?.keep);
  goalYes.bind(next?.goals);
  keysChanged();
};

/** Told after every change: each attached front settles on a model it can still run (`harness/front-refit.ts`). */
export const onKeysChanged = (heard: () => void): (() => void) => {
  listeners.add(heard);
  return () => listeners.delete(heard);
};

/** The newest key each variable was handed by a shell you opened `briefy` from (`handShellKeys`), by variable. */
const handed = new Map<string, string>();

/** Your shell's key for this vendor: the newest handed in, else the daemon's own start's. */
const fromEnv = (spec: KeySpec): string | null => {
  const value = handed.get(spec.env) ?? process.env[spec.env];
  return value === undefined || value === '' ? null : value;
};

const sealedOf = (spec: KeySpec): string | null => {
  if (!opened.has(spec.vendor)) opened.set(spec.vendor, ring?.sealed(spec.door) ?? null);
  return opened.get(spec.vendor) ?? null;
};

const keyOff = (vendor: KeyVendor): boolean => ring?.off(vendor) === true;

/** The key a call on this vendor runs on now — your shell's, else the one Briefy keeps — or null: none, or switched off. */
export const keyNow = (vendor: KeyVendor): string | null => {
  const spec = specOf(vendor);
  return keyOff(vendor) ? null : (fromEnv(spec) ?? sealedOf(spec));
};

/** The kept key alone, for a shell whose own variable is another server's (`OPENAI_BASE_URL`, `auth.ts`). */
export const keptKeyNow = (vendor: KeyVendor): string | null => (keyOff(vendor) ? null : sealedOf(specOf(vendor)));

/** **Every key Briefy holds**, sealed or from a shell, switched on or not. A shell's value is a key only in its vendor's
 *  format (`shape`), the check a pasted one passes before it is sealed: `OPENAI_API_KEY=ollama` for a local server is none. */
const shellKey = (spec: KeySpec): string | null => { const k = fromEnv(spec); return k !== null && spec.shape.test(k) ? k : null; };
export const keysHeld = (): readonly string[] => [...new Set(KEYS.flatMap((spec) => [shellKey(spec), sealedOf(spec)]).filter((k): k is string => k !== null))];

/** Every value Briefy knows to be a secret by where it came from: a key it holds, and a value of the person's
 *  environment that no worker is given (`core/secrets.ts keptOutNow`), but one too short to look for in a text. */
export const secretsKnown = (): readonly Known[] => [...keysHeld().map((value) => ({ said: 'a key Briefy holds', value })), ...keptOutNow().filter((k) => k.readOnly !== true)];

/** A secret Briefy knows by where it came from or a pasted credential by its format, hidden where the person's words
 *  are carried (a brief, a review); the words around it stay. */
export const secretsHidden = (text: string): string => credentialsHidden(text, secretsKnown().map((k) => k.value));

/** The variables named here whose value, in this daemon's environment or a shell's hand-over, is a key Briefy holds or a
 *  credential by its format (`core/secrets.ts isCredential`), or that the person's environment holds and no worker is
 *  given (`keptOutNow`), wherever its value was seen, or that a holder was told of (`digestedNames`): the held ones first; with none named, every variable there. */
export const keyVariables = (names?: readonly string[]): readonly string[] => {
  const held = new Set(keysHeld()), keptOut = new Set([...keptOutNow().flatMap((k) => k.variable ?? []), ...digestedNames()]);
  const valued = (names ?? [...new Set([...Object.keys(process.env), ...handed.keys(), ...keptOut])]).map((name) => ({ name, value: handed.get(name) ?? process.env[name] ?? '' }));
  return [...valued.filter((v) => held.has(v.value)), ...valued.filter((v) => !held.has(v.value) && (isCredential(v.value) || keptOut.has(v.name)))].map((v) => v.name);
};

/** Whether Briefy holds a ChatGPT plan now — the ring's word; false before the boot set one. */
export const planNow = (): boolean => ring?.plan() === true;

/** **The worker that stands for a chat on installed Codex**, whose own login runs no task: the one on the ChatGPT plan
 *  Briefy holds, or null without that plan. The same worker also runs on an OpenAI key, and a key runs only what the user
 *  puts on it, so the worker's presence alone never answers this. */
export const planWorkerOf = (chat: string, plan: { readonly held: boolean } = { held: planNow() }): string | null => {
  const { installed, adapter } = specOf('openai').plan;
  return plan.held && chat === `${installed.family}:cli` ? adapter : null;
};

/** The plan Claude Code says it is on (`claude auth status`, read at detection, `auth.ts`), or null. */
let claudePlan: string | null = null;
export const useSessionPlan = (plan: string | null): void => {
  claudePlan = plan;
};
/** That plan, as its CLI said it. */
export const sessionPlanNow = (): string | null => claudePlan;
const PLAN_NAMES: Readonly<Record<string, string>> = { max: 'Max plan', pro: 'Pro plan', team: 'Team plan', enterprise: 'Enterprise plan' };
/** The plan beside a vendor's key, by its name — `Max plan`, `ChatGPT plan` — or null where you hold none (task row 125). */
export const planNameOf = (vendor: KeyVendor): string | null => (vendor === 'anthropic' ? (claudePlan === null ? null : (PLAN_NAMES[claudePlan] ?? 'plan')) : planNow() ? 'ChatGPT plan' : null);
/** What a plan gives with a key, said where the key is offered — and only for a plan that has it. "Monthly API credits
 *  for Max, Ultra, and Team plans": Max $100, Ultra $200, Team per seat pooled up to $500; "Free, Pro, and Enterprise
 *  plans aren't eligible"; claimed by linking a Console organization on claude.ai
 *  (support.claude.com/en/articles/17154008). The CLI names no `ultra` in reach here, so `max` says both. */
const CREDIT: Readonly<Record<string, string>> = { max: 'your plan includes $100 (Max) or $200 (Ultra) of API credit a month · claim it on claude.ai', team: 'your Team plan includes API credit each month · claim it on claude.ai' };
const perkOf = (vendor: KeyVendor): string | null => (vendor === 'anthropic' && claudePlan !== null ? (CREDIT[claudePlan] ?? null) : null);

/** **The keys their vendor refused at the last ask of its model list**, so no surface says `on` of a key that answers
 *  `401 invalid x-api-key`. Told by each landing (`harness/discovery.ts land`): refused where the key's own list call
 *  was, cleared where it answered; a list that could not be reached says nothing either way. For this daemon's life:
 *  the next refresh says it again. The vendors refused now come back, for the catalog the landing keeps (`catalog.ts
 *  refused`), which `briefy doctor` reads. */
const refusedKeys = new Set<KeyVendor>();
export const keysAsked = (asked: { readonly answered: readonly string[]; readonly noes: Readonly<Partial<Record<string, 'refused' | 'silent'>>> }): readonly KeyVendor[] => {
  for (const spec of KEYS) {
    if (asked.answered.includes(spec.family)) refusedKeys.delete(spec.vendor);
    else if (asked.noes[spec.family] === 'refused') refusedKeys.add(spec.vendor);
  }
  return KEYS.flatMap((spec) => (refusedKeys.has(spec.vendor) ? [spec.vendor] : []));
};

/** **A shell's keys, taken** (`keys.shell`, sent by `start.ts connectHere`): each new value is used from the next call on,
 *  a key its vendor refused before is asked about again, and every reader is told, as a pasted key tells them. An unset
 *  variable takes nothing away — a script or a terminal with no key never pulls one from work that runs on it; `/key off`
 *  does. The vendors whose key changed come back. */
export const handShellKeys = (given: Readonly<Record<string, string>>): readonly KeyVendor[] => {
  const changed = KEYS.flatMap((spec) => {
    const value = given[spec.env];
    if (value === undefined || value === '' || value === fromEnv(spec)) return [];
    handed.set(spec.env, value);
    refusedKeys.delete(spec.vendor);
    return [spec.vendor];
  });
  if (changed.length > 0) keysChanged();
  return changed;
};

const shellParams = z.record(z.string(), z.string());

/** The daemon's `keys.shell` call: a shell's keys in, the vendors whose key changed out — never a key. */
export const takeShellKeys = (params: unknown): Promise<Result<readonly KeyVendor[], string>> => {
  const p = shellParams.safeParse(params);
  return Promise.resolve(p.success ? ok(handShellKeys(p.data)) : err('keys.shell needs {VARIABLE: key}'));
};

type KeyState = 'none' | 'on' | 'off';
export type KeySource = '' | 'env' | 'sealed';
/** A key as every surface says it: its name, whether it is on, and where it comes from — never the key. */
export type KeyRow = { readonly vendor: KeyVendor; readonly name: string; readonly state: KeyState; readonly source: KeySource; /** Browser goals may run on it: the user said yes. */ readonly goals?: true; /** On, and refused by its vendor at the last ask of its list (`keysAsked`). */ readonly refused?: true; /** What your plan gives with it, where it gives something. */ readonly perk?: string; /** What Briefy billed it this month (`harness/key-spend.ts`). */ readonly spentUsd?: number };

export const keySource = (vendor: KeyVendor): KeySource => {
  const spec = specOf(vendor);
  return fromEnv(spec) !== null ? 'env' : sealedOf(spec) !== null ? 'sealed' : '';
};

/** Whether browser goals may run on this vendor's key as it is now. */
const goalsOn = (vendor: KeyVendor): boolean => [keyNow(vendor), keptKeyNow(vendor)].some((key) => key !== null && goalYes.given(vendor, key));

export const keyRows = (): readonly KeyRow[] =>
  KEYS.map((spec) => {
    const source = keySource(spec.vendor);
    const perk = perkOf(spec.vendor);
    const state: KeyState = source === '' ? 'none' : keyOff(spec.vendor) ? 'off' : 'on';
    return { vendor: spec.vendor, name: spec.name, state, source, ...(state === 'on' && refusedKeys.has(spec.vendor) ? { refused: true as const } : {}), ...(perk === null ? {} : { perk }), ...(goalsOn(spec.vendor) ? { goals: true as const } : {}) };
  });

/** A key its vendor refused at the last ask, said where the key is named (the live walk, 2026-12-11: doctor ticked it,
 *  and the chat read it as in use). */
const REFUSED_SAID = 'refused by its vendor at the last ask — /key <vendor> opens a hidden box for a new one';

/** **Where each key that is on comes from** (2026-12-11), as `/models` says it: a shell's wins over a pasted one. */
export const keysFromSaid = (rows: readonly KeyRow[] = keyRows()): readonly string[] =>
  rows.flatMap((k) => (k.state === 'on' && k.source !== '' ? [`${k.name} · ${KEY_FROM[k.source]}${k.refused === true ? ` · ${REFUSED_SAID}` : ''}`] : []));

/** What doctor says after a key's name: where it comes from, then what stands in its way. */
const keyNotes = (k: KeySpec, o: { readonly mine: boolean; readonly sealed: boolean; readonly off: boolean; readonly refused: boolean }): string => [
  o.mine ? `${KEY_FROM.env}: ${k.env}${o.sealed ? ', used over the one pasted with /key' : ''}` : KEY_FROM.sealed,
  ...(o.off ? ['switched off — /key on'] : o.refused ? [REFUSED_SAID] : []),
].join(', ');

/** **Your keys as `briefy doctor` says them** (task row 109; 2026-12-11): this shell's — the one any `briefy` opened here hands
 *  the daemon (`shell-keys.ts`) — over the one pasted with `/key`, whether you switched it off, and whether its vendor refused
 *  it when the daemon last asked (`catalog.ts refused`, kept in the file doctor reads). */
export const keysHere = (sealed: ReadonlySet<string>, off: (vendor: KeyVendor) => boolean, shell: Readonly<Record<string, string>> = shellKeysIn(process.env), refused: readonly string[] = catalog().refused ?? []): readonly string[] =>
  KEYS.flatMap((k) => {
    const mine = shell[k.env] !== undefined;
    if (!mine && !sealed.has(k.vendor)) return [];
    return [`your ${k.name} (${keyNotes(k, { mine, sealed: sealed.has(k.vendor), off: off(k.vendor), refused: refused.includes(k.vendor) })})`];
  });

/** The key a room runs on where it was given none of its own: Briefy's for a vendor whose key that room's CLI reads under the
 *  same variable (`rooms`), or null. */
export const sharedKeyFor = (env: string): string | null => {
  const spec = KEYS.find((k) => k.rooms && k.env === env);
  return spec === undefined ? null : keyNow(spec.vendor);
};

/** What a key you switched off parks (task row 109) — its worker, and its family of chat models — so a role chosen on one waits
 *  for `/key on` and says so. */
export const parkedWorkers = (): readonly string[] => KEYS.filter((k) => keyOff(k.vendor) && keySource(k.vendor) !== '').flatMap((k) => [...workersOn(k), k.family]);

/** Every worker a key runs (task row 126): Briefy's own, and the vendor's CLI where Briefy runs one on it. */
export const workersOn = (spec: KeySpec): readonly string[] => [spec.worker, ...(spec.cli === undefined ? [] : [spec.cli])];

/** Whether two workers bill the same key of yours: a task you put on one may go to the other. */
export const sameKey = (a: string, b: string): boolean => KEYS.some((k) => workersOn(k).includes(a) && workersOn(k).includes(b));

/** Payment metadata names a plan only when it pays; the CLI's raw status keeps its reported subscription. */
export const cliLogin = async (...args: Parameters<typeof installedLogin>): Promise<CliLogin> => {
  const login = await installedLogin(...args);
  return login.billing === 'api' ? { ...login, plan: null } : login;
};

/** A key of yours pays the row, or the installed CLI it runs on is signed in with one. */
export const paidByKey = (row: { readonly quota: string; readonly login?: Pick<CliLogin, 'billing'> | undefined }): boolean => row.quota === 'api' || row.login?.billing === 'api';

/** Candidate IDs and status commands belong together in the provider layer. */
export const cliLoginStatuses = async (bins: { readonly cli: string | null; readonly plan: string | null; readonly acp: (id: string) => string | null }): Promise<Readonly<Record<string, CliLogin>>> => {
  const installed = [['codex-native-thread:cli', 'codex', bins.cli], ['claude-binary:cli', 'claude-code', bins.plan], ...['cursor', 'copilot'].map((id) => [`acp:${id}`, id, bins.acp(id)] as const)] as const;
  return Object.fromEntries(await Promise.all(installed.flatMap(([id, name, bin]) => bin === null ? [] : [cliLogin(name, bin).then((login) => [id, login] as const)])));
};

/** **The picker never waits on a CLI's own login check** (a review of the picker work, 2026-11-07): `front.list`
 *  awaited the status reads above on every picker open and client attach, up to 10 s each. It answers from the last
 *  reading at once and starts the next one behind it, as an editor's status bar does: one reading in flight at a
 *  time, {} before the first, and a failed one keeps the last. **A reading that says something new is told**
 *  (`changed`; walk 2, 2026-11-28): the first-run picker is drawn from the list read at attach, before the first
 *  reading lands, so its rows wore `✳ ⬢ ◇` with none of the words `/models` gave them a minute later. So is a list of
 *  models an agent CLI's chat just told (`catalog.ts learned`). */
export const loginsBehind = (read: () => Promise<Readonly<Record<string, CliLogin>>>, changed: () => void = () => undefined): (() => Readonly<Record<string, CliLogin>>) => {
  let last: Readonly<Record<string, CliLogin>> = {};
  let reading = false;
  onLearned(changed);
  const landed = (now: Readonly<Record<string, CliLogin>>): void => {
    const moved = JSON.stringify(now) !== JSON.stringify(last);
    last = now;
    if (moved) changed();
  };
  return () => {
    if (!reading) {
      reading = true;
      void read().then(landed, () => undefined).finally(() => { reading = false; });
    }
    return last;
  };
};
