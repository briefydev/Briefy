// Asking each sign-in what it offers. Four doors, one per family the picker draws from, each a read-only list call on
// the login the developer already has: the first vendor's binary initializes on a plan, its Agent SDK answers
// `supportedModels()` on a key, and neither is sent a turn (the SDK list measured 902 ms, no tokens spent); the second
// vendor's CLI renders its catalog with `debug models` (1.5 s); a raw
// key lists through the SDK already in the deps. Each CLI's catalog is cut per client version — codex 0.154.0 lists a
// model that 0.149.1 does not — so each is asked of the binary every spawn then runs: the newer of the SDK's own and
// the developer's (`cli-bins.ts pickNewest`), kept with the list. The parsers are pure and tested with the
// vendors' real shapes; the probes are the seam a test replaces.
import type { ModelInfo, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';
import { withAbort } from '../core/abort.js';
import { statusOf } from './cause.js';
import { tryCatch } from '../core/result.js';
import { keysOf, type AuthStatus, type Endpoint } from './auth.js';
import { agentLists, binsAs, catalog, CLIS, compatFamily, type Catalog, type Cli, type Family, type ModelFacts } from './catalog.js';
import { noCodex, onPathAsync, pickNewest } from './cli-bins.js';
import { stampOf } from './file-stamp.js';
import { claudeBinaryDriver } from './claude-binary.js';
import { loadClaudeSdk } from './claude-sdk.js';
import { bareModel } from './models.js';
import { OPENAI_URL } from './openai.js';
import { nativeCatalog } from './native-session.js';

/** A stuck login, not a slow one: the two CLIs answered in 0.9 s and 1.5 s when this was measured. */
const PROBE_CEILING_MS = 20_000;
/** The catalog was 230 KB on 2026-09-16 with every model's prompt text inside it; node's default 1 MiB is one
 *  growth spurt away, and a truncated JSON reads as no catalog at all. */
const CATALOG_BYTES = 8_388_608;
/** The first vendor's picker carries an alias row that resolves to whatever the plan's default is that day —
 *  the same model as one of the named rows, so it would draw twice. */
const DEFAULT_ALIAS = 'default';

const run = promisify(execFile);
type DiscoveryMode = { readonly messagesKey?: string | null };

/** A model as the first vendor's key lists it: `maxOutput`, the most one answer may write, where the list says. */
type Listed = { readonly id: string; readonly maxOutput: number | null };

/** What each door answers, raw: the seam `discoverAll` takes so a test states the vendors' shapes itself. */
export type Probes = {
  /** The binary a CLI's door is asked on, and every spawn then runs; null where the machine has none. */
  readonly pick: (cli: Cli, mode?: DiscoveryMode) => Promise<string | null>;
  readonly session: (bin: string | null, mode?: DiscoveryMode) => Promise<readonly ModelInfo[]>;
  /** `debug models` on stdout, as JSON — parsed here. */
  readonly codex: (bin: string | null) => Promise<string>;
  readonly nativeCodex?: () => Promise<string>;
  /** The Codex on your PATH, which answers the chat; null where there is none. */
  readonly installedCodex?: () => Promise<string | null>;
  readonly messagesKey: (key: string) => Promise<readonly Listed[]>;
  /** The vendor's own list on its key, or any OpenAI-compatible server's on `baseURL` (D18): the same call. */
  readonly responsesKey: (key: string, baseURL: string) => Promise<readonly string[]>;
};

/** A prompt stream that never yields: the session initialises — which is where the model list comes from —
 *  and is closed before it could take a turn. */
async function* pending(): AsyncGenerator<SDKUserMessage> {
  await new Promise<never>(() => undefined);
}

const modelRows = z.object({
  models: z.array(z.object({
    value: z.string().min(1), displayName: z.string(), description: z.string(), resolvedModel: z.string().optional(),
    supportsEffort: z.boolean().optional(), supportedEffortLevels: z.array(z.enum(['low', 'medium', 'high', 'xhigh', 'max'])).optional(), supportsFastMode: z.boolean().optional(),
  }).loose().transform(({ resolvedModel, supportsEffort, supportedEffortLevels, supportsFastMode, ...row }) => ({
    ...row,
    ...(resolvedModel === undefined ? {} : { resolvedModel }),
    ...(supportsEffort === undefined ? {} : { supportsEffort }),
    ...(supportedEffortLevels === undefined ? {} : { supportedEffortLevels }),
    ...(supportsFastMode === undefined ? {} : { supportsFastMode }),
  }))),
});

export const liveSession = async (bin: string | null, mode: DiscoveryMode = {}): Promise<readonly ModelInfo[]> => {
  if (mode.messagesKey === undefined || mode.messagesKey === null) {
    if (bin === null) throw new Error('The installed claude binary is unavailable.');
    const driver = claudeBinaryDriver({ binary: bin, binarySource: 'catalog', cwd: homedir(), persist: false });
    try {
      const protocol = await driver.open(() => [
        '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
        '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--tools', '',
        '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
      ], AbortSignal.timeout(PROBE_CEILING_MS));
      return modelRows.parse(await protocol.initialize()).models;
    } finally { await driver.close(); }
  }
  // The same shape the front opens with (`claude-session.ts`), minus everything a turn needs: no tools, no MCP,
  // no settings from the home — a list is all that is wanted, and the developer's own servers must not boot for it.
  // Each SDK is read when its door is asked (task row 128), never at the daemon's start.
  const { query } = await loadClaudeSdk();
  const q = query({ prompt: pending(), options: { ...(bin === null ? {} : { pathToClaudeCodeExecutable: bin }), cwd: homedir(), tools: [], settingSources: [], strictMcpConfig: true, persistSession: false, permissionMode: 'default', env: { ...process.env, ANTHROPIC_API_KEY: mode.messagesKey, ANTHROPIC_AUTH_TOKEN: '' } } });
  try {
    return await q.supportedModels();
  } finally {
    q.close();
  }
};

/** The CLI's own catalog, as it prints it: the picker's list here, a sealed thread's tools (`codex-sealed.ts`). */
export const liveCodex = async (bin: string | null): Promise<string> => {
  if (bin === null) throw new Error(noCodex());
  return (await run(bin, ['debug', 'models'], { maxBuffer: CATALOG_BYTES })).stdout;
};

export const liveMessagesKey = async (key: string): Promise<readonly Listed[]> => {
  const out: Listed[] = [];
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  for await (const m of new Anthropic({ apiKey: key }).models.list()) out.push({ id: m.id, maxOutput: m.max_tokens });
  return out;
};

const liveResponsesKey = async (key: string, baseURL: string): Promise<readonly string[]> => {
  const out: string[] = [];
  const { default: OpenAI } = await import('openai');
  for await (const m of new OpenAI({ apiKey: key, baseURL }).models.list()) out.push(m.id);
  return out;
};

const LIVE_PROBES: Probes = { pick: (cli) => pickNewest(cli), session: liveSession, codex: liveCodex, messagesKey: liveMessagesKey, responsesKey: liveResponsesKey, installedCodex: () => onPathAsync('codex') };
const liveNativeCodex = async (): Promise<string> => { const catalog = await nativeCatalog(); if (!catalog.ok) throw new Error(catalog.error); return catalog.value; };

/** The plan's rows as models: the canonical id where the row gives one (`sonnet` → `claude-sonnet-5`), bare,
 *  each model once, and the alias row dropped — it is one of the others under a second name. */
export const sessionModels = (rows: readonly ModelInfo[]): string[] => [...new Set(rows.filter((r) => r.value !== DEFAULT_ALIAS).map((r) => bareModel(r.resolvedModel ?? r.value)))];

/** What each of the plan's rows says it can do (2026-09-25, CLI 2.1.282): its effort levels where it takes effort
 *  — Haiku takes none — and whether it serves fast mode. Keyed by the bare model, as the list above is. */
export const sessionFacts = (rows: readonly ModelInfo[]): Record<string, ModelFacts> =>
  Object.fromEntries(rows.filter((r) => r.value !== DEFAULT_ALIAS).map((r) => [bareModel(r.resolvedModel ?? r.value), { efforts: r.supportsEffort === true ? [...(r.supportedEffortLevels ?? [])] : [], fast: r.supportsFastMode === true }]));

const codexCatalog = z.object({
  models: z.array(
    z.object({
      slug: z.string(),
      visibility: z.string(),
      priority: z.number().default(0),
      supported_reasoning_levels: z.array(z.object({ effort: z.string() })).default([]),
      // Where the vendor retires a model and names the next (task row 63): `{ model, migration_markdown, retirement_at }`.
      // A shape this build does not read is no retirement — never a catalog that lists nothing.
      upgrade: z.object({ model: z.string(), retirement_at: z.string().nullish() }).nullish().catch(null),
    }),
  ),
});

/** The rows the vendor's own picker shows, in its own order. Hidden rows — an internal reviewer model, a reserve — are
 *  hidden there too (`visibility` on 2026-09-16: `list` · `hide`). */
const shown = (stdout: string): z.infer<typeof codexCatalog>['models'] => {
  const parsed = codexCatalog.safeParse(JSON.parse(stdout));
  return parsed.success ? parsed.data.models.filter((m) => m.visibility === 'list').sort((a, b) => a.priority - b.priority) : [];
};

/** The second vendor's catalog: what it would itself list, in its own order. */
export const codexModels = (stdout: string): string[] => [...new Set(shown(stdout).map((m) => m.slug))];

/** A retirement the vendor dates, the model it names instead, and its plan as the one retiring it; none where it dates none. */
const retiresOf = (upgrade: { readonly model: string; readonly retirement_at?: string | null | undefined } | null | undefined): Pick<ModelFacts, 'retires'> =>
  upgrade?.retirement_at === undefined || upgrade.retirement_at === null ? {} : { retires: { at: upgrade.retirement_at, to: upgrade.model, by: 'codex-thread' } };

/** The reasoning levels each listed model takes, off the same catalog (`supported_reasoning_levels`, 2026-09-25), and
 *  its retirement where the vendor dates one (task row 63). No fast mode on this path. */
export const codexFacts = (stdout: string): Record<string, ModelFacts> =>
  Object.fromEntries(shown(stdout).map((m) => [m.slug, { efforts: m.supported_reasoning_levels.map((l) => l.effort), fast: false, ...retiresOf(m.upgrade) }]));

/** The responses key's list carries every model the account can call — embeddings, speech, images among them.
 *  The chat families by their prefixes as of 2026-09-16 (R23: a dated fact, asserted where a key is present). */
const CHAT_MODEL = /^(gpt-|o\d)/u;
export const chatModels = (ids: readonly string[]): string[] => ids.filter((id) => CHAT_MODEL.test(id));

/** What a door answers: the models, and — where the provider says it — what each can do. */
type Answer = { readonly models: readonly string[]; readonly facts?: Readonly<Record<string, ModelFacts>>; readonly outputs?: Readonly<Record<string, number>> };
type Door = { readonly family: Family; readonly ask: () => Promise<Answer> };
const keyAnswer = (rows: readonly Listed[]): Answer =>
  ({ models: rows.map((m) => m.id), outputs: Object.fromEntries(rows.flatMap((m) => (typeof m.maxOutput !== 'number' ? [] : [[bareModel(m.id), m.maxOutput] as const]))) });
const namesOnly = async (names: Promise<readonly string[]>): Promise<Answer> => ({ models: await names });

/** An endpoint's list is taken whole: the chat-model prefixes above are the vendor's, and a server of the
 *  developer's own names its models as it likes. */
const endpointDoor = (e: Endpoint, p: Probes): Door => ({ family: compatFamily(e.name), ask: () => namesOnly(p.responsesKey(e.key, e.url)) });

/** **Codex's list is its own** (task row 111): `debug models` reads it off the CLI with no login and no network — 0.160.0
 *  listed its 8 bundled models with an empty CODEX_HOME and the network cut, in 0.05 s — so the daemon's own detection
 *  (`live`) asks it wherever Codex is installed, whatever Codex runs on. Asked only on Briefy's token, the `+` form offered
 *  one placeholder row to someone signed in to Codex itself. A boot that names its logins asks it where it names Codex's. */
const wantsCodex = (auth: AuthStatus): boolean => keysOf(auth).codexLogin || auth.live === true;

/** Whether the plan's own list is asked: on its login, or wherever its CLI was found. */
const asksSession = (auth: AuthStatus, bins: Readonly<Partial<Record<Cli, string>>>): boolean => auth.sessionLogin || bins.claude !== undefined;

/** **The models the chat's Codex offers, before it has answered once**: asked as the workers' list is, with no thread and
 *  no login, on the binary the chat runs, whose list can differ from the picked one's. Its own process says them again
 *  as the chat opens (`codex-models.ts`). A list nobody answers changes nothing. */
const chatDoors = async (auth: AuthStatus, p: Probes): Promise<Door[]> => {
  const bin = auth.live === true ? await p.installedCodex?.() ?? null : null;
  return bin === null ? [] : [{ family: 'acp:codex', ask: async () => ({ models: codexModels(await p.codex(bin)) }) }];
};

const doors = (auth: AuthStatus, p: Probes, bins: Readonly<Partial<Record<Cli, string>>>, mode: DiscoveryMode): Door[] => {
  // The daemon's keys as they stand now (task row 109): one switched off is not asked, and its rows go with it.
  const { messagesKey, responsesKey, codexLogin } = keysOf(auth);
  return [
    ...(asksSession(auth, bins) ? [{ family: 'claude-session' as const, ask: async (): Promise<Answer> => { const rows = await p.session(bins.claude ?? null, { ...mode, messagesKey }); return { models: sessionModels(rows), facts: sessionFacts(rows) }; } }] : []),
    // Wherever a Codex was picked (`wantsCodex`); on a token, a missing Codex is a line in the log.
    ...(codexLogin || bins.codex !== undefined ? [{ family: 'codex-thread' as const, ask: async (): Promise<Answer> => { const out = await p.codex(bins.codex ?? null); return { models: codexModels(out), facts: codexFacts(out) }; } }] : []),
    ...(auth.nativeCodex?.ok === true && auth.scripted !== true ? [{ family: 'codex-native-thread' as const, ask: async (): Promise<Answer> => { const out = await (p.nativeCodex ?? liveNativeCodex)(); return { models: codexModels(out), facts: codexFacts(out) }; } }] : []),
    ...(messagesKey === null ? [] : [{ family: 'anthropic-api' as const, ask: async (): Promise<Answer> => keyAnswer(await p.messagesKey(messagesKey)) }]),
    ...(responsesKey === null ? [] : [{ family: 'openai-api' as const, ask: async (): Promise<Answer> => ({ models: chatModels(await p.responsesKey(responsesKey, OPENAI_URL)) }) }]),
    ...auth.endpoints.map((e) => endpointDoor(e, p)),
  ];
};

/** `refused`: 401 or 403. `silent`: no HTTP answer at all. A door asked through a CLI has no status, and is `silent` too. */
type DoorNo = 'refused' | 'silent';
const UNAUTHORIZED = 401, FORBIDDEN = 403;
const noOf = (thrown: unknown): DoorNo | undefined => {
  const status = statusOf(thrown);
  if (status === undefined) return 'silent';
  return status === UNAUTHORIZED || status === FORBIDDEN ? 'refused' : undefined;
};

export type Landed = {
  readonly catalog: Catalog;
  /** One line per door that did not answer, for the daemon's log. */
  readonly failed: readonly string[];
  /** What each of those doors said by the status it answered with: it refused the login it was asked on, or nothing came. */
  readonly noes: Readonly<Partial<Record<Family, DoorNo>>>;
  /** The families whose door answered this time: only theirs can say a model is gone (`harness/model-moves.ts`). */
  readonly answered: readonly Family[];
};

/** The family each CLI's list feeds. */
const FAMILY_OF: Readonly<Record<Cli, Family>> = { claude: 'claude-session', codex: 'codex-thread' };

/** **The CLIs a sign-in here speaks for**, each picked a binary: the first vendor's always — its installed CLI is the
 *  plan's worker, and a key's worker spawns that CLI too (`workers/index.ts onYourKey`): with no pick made for it the
 *  spawn was handed the SDK's — 2.1.289 that day, beside an installed 2.1.325 — which the vendor answers on its newest
 *  model with "400 … version 2.1.290 or newer is required" (2026-11-16). Codex wherever its list is wanted
 *  (`wantsCodex`). */
const spokenFor = (auth: AuthStatus): readonly Cli[] => [
  'claude' as const,
  ...(wantsCodex(auth) ? ['codex' as const] : []),
];

/** The binary each of those CLIs runs on, and is asked its list on where it has one. */
const picked = async (auth: AuthStatus, probes: Probes, mode: DiscoveryMode): Promise<Partial<Record<Cli, string>>> => {
  const found = await Promise.all(spokenFor(auth).map(async (cli) => [cli, await probes.pick(cli, mode)] as const));
  return Object.fromEntries(found.filter(([, bin]) => bin !== null));
};

/** Each CLI's value, where `of` gives it one. */
const perCli = (of: (cli: Cli) => string | undefined): Partial<Record<Cli, string>> => {
  const out: Partial<Record<Cli, string>> = {};
  for (const cli of CLIS) {
    const value = of(cli);
    if (value !== undefined) out[cli] = value;
  }
  return out;
};

/** The file each picked binary is (`file-stamp.ts`), read before its door is asked: a CLI that updates itself while
 *  it is asked is then one whose list is asked again (`cli-bins.ts movedBins`), not one whose old list passes for new. */
const stampsOf = (picks: Partial<Record<Cli, string>>): Partial<Record<Cli, string>> =>
  perCli((cli) => { const bin = picks[cli]; return bin === undefined ? undefined : stampOf(bin)?.stamp; });

/** **The binary kept for each CLI** — what every spawn after runs — and, the same way, the file it was: the one
 *  just picked (`fresh`), except where its list's door was asked and did not answer — there, the one the kept list
 *  came from (`last`; task row 63 review: a new pick kept beside an old list ran a model that list offered on a
 *  binary that refuses it). A CLI with no list door of its own keeps its pick — a key's (`spokenFor`) — and one no
 *  sign-in speaks for was not picked, and keeps none. */
const keptWith = (o: { readonly fresh: Partial<Record<Cli, string>>; readonly last: Catalog['bins']; readonly asked: ReadonlySet<Family>; readonly answered: ReadonlySet<Family> }): Partial<Record<Cli, string>> =>
  perCli((cli) => (o.asked.has(FAMILY_OF[cli]) && !o.answered.has(FAMILY_OF[cli]) ? o.last?.[cli] : o.fresh[cli]));

/** Every signed-in door asked at once, each under its own ceiling — and Codex's, which needs none (`wantsCodex`). A door
 *  that does not answer keeps what the last refresh said for that family — an empty list is not an answer, and one slow
 *  moment must not shrink the picker (the same rule `cachedOllamaModels` keeps). A door that is not signed in is not
 *  asked, and its old rows go: a login that lapsed is not offering anything. */
export const discoverAll = async (auth: AuthStatus, probes: Probes = LIVE_PROBES, previous: Catalog = catalog(), mode: DiscoveryMode = {}): Promise<Landed> => {
  const families: Partial<Record<Family, readonly string[]>> = {};
  // What a door that did not answer last said stays true until it answers again, like its list does.
  const facts: Record<string, ModelFacts> = { ...previous.facts }, outputs: Record<string, number> = { ...previous.outputs };
  const failed: string[] = [];
  const noes: Partial<Record<Family, DoorNo>> = {};
  const answered: Family[] = [];
  const picks = await picked(auth, probes, mode);
  const stamps = stampsOf(picks);
  const asking = [...doors(auth, probes, picks, mode), ...await chatDoors(auth, probes)];
  await Promise.all(
    asking.map(async (door) => {
      const asked = await tryCatch(() => withAbort(door.ask(), AbortSignal.timeout(PROBE_CEILING_MS)));
      // An empty list is no answer either: a catalog this build could not read lists nothing (task row 63 review).
      if (asked.ok && asked.value.models.length > 0) {
        families[door.family] = asked.value.models;
        Object.assign(facts, asked.value.facts ?? {});
        Object.assign(outputs, asked.value.outputs ?? {});
        answered.push(door.family);
      } else {
        failed.push(`${door.family}: ${asked.ok ? 'it listed no model' : asked.error.message}`);
        const no = asked.ok ? undefined : noOf(asked.error);
        if (no !== undefined) noes[door.family] = no;
        const kept = previous.families[door.family];
        if (kept !== undefined) families[door.family] = kept;
      }
    }),
  );
  const doorsNow = { asked: new Set(asking.map((d) => d.family)), answered: new Set(answered) };
  const withBins = binsAs(keptWith({ ...doorsNow, fresh: picks, last: previous.bins }), keptWith({ ...doorsNow, fresh: stamps, last: previous.stamps }));
  const told = agentLists();
  return { catalog: { at: new Date().toISOString(), ...told, families: { ...told.families, ...families }, ...(Object.keys(facts).length === 0 ? {} : { facts }), ...(Object.keys(outputs).length === 0 ? {} : { outputs }), ...withBins }, failed, noes, answered };
};
