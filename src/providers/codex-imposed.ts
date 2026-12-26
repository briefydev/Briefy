// **What this computer's own Codex settings put above a thread's.** The files an administrator writes come before
// everything Briefy starts Codex with, so they are read from the running server before a thread opens, and Briefy asks,
// turns off or says what they leave it.
import { access, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { absent } from './native-files.js';

const TABLE = z.record(z.string(), z.unknown());
/** The servers are read closely, so that each can be named and asked about. */
const CONFIG = z.object({ mcp_servers: z.record(z.string(), z.object({ tools: TABLE.optional() }).loose()).optional() }).loose();
const LAYER = z.object({
  name: z.object({ type: z.string(), file: z.string().nullish(), dotCodexFolder: z.string().nullish() }).loose(),
  config: CONFIG, disabledReason: z.string().nullish(),
});
const LAYERS = z.object({ config: CONFIG, layers: z.array(LAYER) });
const REQUIRED = z.object({ requirements: z.object({
  allowedApprovalPolicies: z.array(z.unknown()).nullish(), allowedApprovalsReviewers: z.array(z.string()).nullish(),
  autoReview: z.object({ requiredOnModels: z.array(z.string()).nullish() }).nullish(), featureRequirements: TABLE.nullish(),
}).nullable() });
const HOOKS = z.object({ data: z.array(z.object({ hooks: z.array(z.object({
  key: z.string(), eventName: z.string(), source: z.string(), sourcePath: z.string(), enabled: z.boolean(), trustStatus: z.string().optional(),
})) })) });

type Layer = z.infer<typeof LAYER>;
type Hook = z.infer<typeof HOOKS>['data'][number]['hooks'][number];
export type Table = Readonly<Record<string, unknown>>;
/** `layers`: highest first. `above`: those of them that come before a thread's own settings. */
export type ConfigLayers = { readonly config: Table; readonly layers: readonly Layer[]; readonly above: readonly Layer[] };
/** `required`: null where the server did not say. */
type Requirements = NonNullable<z.infer<typeof REQUIRED>['requirements']>;
/** `requiredIn`: where those are written, as a reader is told it. */
export type Imposed = ConfigLayers & { readonly required: Requirements | null; readonly requiredIn: string };

/** The layers a thread's own settings come before; any other kind is taken to come before a thread's. */
const BELOW: ReadonlySet<string> = new Set(['sessionFlags', 'project', 'user', 'system', 'mdm', 'enterpriseManaged', 'packagedDefaults']);

export const configLayers = async (server: AppServer, cwd: string): Promise<Result<ConfigLayers, string>> => {
  const read = await server.call('config/read', { cwd, includeLayers: true });
  if (!read.ok) return read;
  const said = LAYERS.safeParse(read.value);
  if (!said.success) return err('missing or invalid layers');
  const { config, layers } = said.data, below = layers.findIndex((l) => BELOW.has(l.name.type));
  return ok({ config, layers, above: below === -1 ? layers : layers.slice(0, below) });
};

const requirementsOnce = async (server: AppServer): Promise<Requirements | null> => {
  const read = await server.call('configRequirements/read', {}), said = REQUIRED.safeParse(read.ok ? read.value : undefined);
  return said.success ? said.data.requirements ?? {} : null;
};

export const SYSTEM = '/etc/codex';
const REQUIREMENTS = join(SYSTEM, 'requirements.toml');
const requirementsAt = (): Promise<string> => access(REQUIREMENTS).then(() => REQUIREMENTS, () => 'the Codex requirements of an administrator');

export const imposedOn = async (server: AppServer, cwd: string): Promise<Result<Imposed, string>> => {
  const layers = await configLayers(server, cwd);
  // Once more where it failed: a server still starting is no reason to change how a worker runs.
  return layers.ok ? ok({ ...layers.value, required: await requirementsOnce(server) ?? await requirementsOnce(server), requiredIn: await requirementsAt() }) : layers;
};

export const valueAt = (config: unknown, path: readonly string[]): unknown => path.reduce<unknown>((on, key) => (isObject(on) ? on[key] : undefined), config);
/** The table there, empty where there is none. */
export const tableAt = (config: unknown, path: readonly string[]): Table => { const at = valueAt(config, path); return isObject(at) ? at : {}; };
export const fileOf = (layer: Layer): string => layer.name.file ?? 'the settings an administrator manages on this computer';
/** Where a setting above a thread's is written: a file, or what an administrator requires of every Codex here. */
const whereSet = ({ above, requiredIn }: Imposed, path: readonly string[]): string => {
  const layer = above.find((l) => valueAt(l.config, path) !== undefined);
  return layer !== undefined ? fileOf(layer) : requiredIn;
};

const has = (allowed: readonly unknown[] | null | undefined, wanted: string): boolean => allowed?.includes(wanted) ?? true;

/** Why the asks of a thread would not all come to Briefy, or null where they do. */
export const asksElsewhere = (o: Imposed): string | null => {
  const { required } = o;
  if (required === null) return 'Briefy could not read what an administrator requires of Codex on this computer';
  if (!has(required.allowedApprovalPolicies, 'untrusted')) return `${whereSet(o, ['approval_policy'])} sets when Codex asks, and it does not ask about every call`;
  const reviewed = (required.autoReview?.requiredOnModels ?? []).length > 0;
  return has(required.allowedApprovalsReviewers, 'user') && !reviewed ? null : `${whereSet(o, ['approvals_reviewer'])} has Codex’s own reviewer answer what it asks`;
};

/** The `.codex` folders of the project whose config Codex reads. */
export const projectFolders = ({ layers }: Pick<ConfigLayers, 'layers'>): readonly string[] =>
  layers.flatMap(({ name, disabledReason }) => (typeof name.dotCodexFolder === 'string' && typeof disabledReason !== 'string' ? [name.dotCodexFolder] : []));

/** The folders whose command rules a thread runs by: the computer's, and the repository's where a setting above the
 *  thread's trusts it. */
const ruleFolders = (o: ConfigLayers): readonly string[] => {
  const { layers, above } = o;
  const system = layers.flatMap(({ name }) => (name.type === 'system' && typeof name.file === 'string' ? [dirname(name.file)] : []));
  const trusted = above.some((l) => valueAt(l.config, ['projects']) !== undefined);
  return [...new Set([SYSTEM, ...system, ...(trusted ? projectFolders(o) : [])])].map((folder) => join(folder, 'rules'));
};

const rulesIn = async (folder: string): Promise<string | null> => {
  const found = await tryCatch(() => readdir(folder));
  if (!found.ok) return absent(found.error) ? null : `Briefy could not read the command rules in ${folder}`;
  const file = found.value.find((name) => name.endsWith('.rules'));
  return file === undefined ? null : `the command rules in ${join(folder, file)} can run a command before Codex asks`;
};

/** Why the commands of a thread could not all ask Briefy, or null where they can. */
export const commandsUnasked = async (o: Imposed): Promise<string | null> => {
  const elsewhere = asksElsewhere(o);
  return elsewhere ?? (await Promise.all(ruleFolders(o).map(rulesIn))).find((why) => why !== null) ?? null;
};

const KEEPS = ['shell_environment_policy', 'include_only'];
/** The variables alone that a config lets a command keep; empty where it names none. */
export const keepsIn = (config: unknown): readonly unknown[] => { const list = valueAt(config, KEEPS); return Array.isArray(list) ? list : []; };
/** The shell settings by which a thread's commands get `env`, whatever else its config lets them keep. */
export const givenTo = (keeps: readonly unknown[], env: Readonly<Record<string, string>>): Table => ({ set: env, ...(keeps.length === 0 ? {} : { include_only: [...keeps, ...Object.keys(env)] }) });
/** Why git could not ask at a push of a command, by the settings above a thread's, or null: it asks by variables of its own. */
export const variablesKept = (o: Imposed): string | null =>
  o.above.some((l) => keepsIn(l.config).length > 0) ? `${whereSet(o, KEEPS)} keeps from a command the variables by which git asks at a push` : null;

/** Whether Codex answers what a thread opened to ask about every call was opened with; a Codex that names neither changed neither. */
export const asksEveryCall = (answer: Table): boolean => (answer['approvalPolicy'] ?? 'untrusted') === 'untrusted' && (answer['approvalsReviewer'] ?? 'user') === 'user';
/** Said where a thread answers another policy and no file is known to set it. */
export const ANOTHER_POLICY = 'the Codex settings of this computer set when Codex asks, and it does not ask about every call';

/** Whether a feature Briefy leaves off is on by a setting above a thread's, and where. */
const requiredOn = (o: Imposed, feature: string): string | null =>
  o.required?.featureRequirements?.[feature] === true || o.above.some((l) => valueAt(l.config, ['features', feature]) === true) ? whereSet(o, ['features', feature]) : null;

/** The account's apps, off for a thread where they are on by a setting above it: a server does not say which of their
 *  tools an administrator lets run without an ask. */
const appsOff = (o: Imposed): { readonly config: Table; readonly said: readonly string[] } => {
  const by = requiredOn(o, 'apps');
  if (by === null) return { config: {}, said: [] };
  const named = isObject(o.config['apps']) ? Object.keys(o.config['apps']) : [];
  return { config: { apps: Object.fromEntries(['_default', ...named].map((app) => [app, { enabled: false }])) }, said: [`apps are off here: ${by} turns them on, and not every call of theirs would ask`] };
};

const hooksHere = async (server: AppServer, cwd: string): Promise<Result<readonly Hook[], string>> => {
  const read = await server.call('hooks/list', { cwds: [cwd] });
  if (!read.ok) return read;
  const said = HOOKS.safeParse(read.value);
  return said.success ? ok(said.data.data.flatMap((d) => d.hooks).filter((h) => h.enabled)) : err('missing or invalid hooks');
};
/** A hook that Codex runs: a file it does not trust is listed as enabled all the same. */
const TRUSTED = 'trusted';
/** Why a hook of Briefy's in `file` would not run before the calls of a thread, or null where it does. */
export const hookUnrun = async (server: AppServer, cwd: string, file: string): Promise<string | null> => {
  const hooks = await hooksHere(server, cwd);
  if (!hooks.ok) return `Briefy could not read which Codex hooks run here: ${hooks.error}`;
  return hooks.value.some((h) => h.sourcePath === file && h.trustStatus === TRUSTED) ? null : 'this Codex, by its version or the settings of this computer, does not run Briefy’s own hook, which holds each call to your never-rules';
};
const files = (hooks: readonly Hook[]): string => [...new Set(hooks.map((h) => h.sourcePath))].join(', ');

/** Codex lists a hook only where hooks are on. The repository's is off for the thread; the computer's stays as it is. */
const hooksOn = (hooks: Result<readonly Hook[], string>): { readonly config: Table; readonly said: readonly string[] } => {
  if (!hooks.ok) return { config: {}, said: [`Briefy could not read which Codex hooks run here: ${hooks.error}`] };
  const repo = hooks.value.filter((h) => h.source === 'project');
  const answering = hooks.value.filter((h) => h.source !== 'project' && h.eventName === 'permissionRequest');
  return {
    config: repo.length === 0 ? {} : { hooks: { state: Object.fromEntries(repo.map((h) => [h.key, { enabled: false }])) } },
    said: [
      ...(answering.length === 0 ? [] : [`a Codex hook of this computer can answer before Briefy is asked: ${files(answering)}`]),
      ...(repo.length === 0 ? [] : [`the repository’s own Codex hooks are off here: ${files(repo)}`]),
    ],
  };
};

/** What a thread of the native owner adds to its config under these settings, and what its reader is told of them. */
export const nativeUnder = async (server: AppServer, cwd: string, o: Imposed): Promise<{ readonly config: Table; readonly said: readonly string[] }> => {
  const listed = await hooksHere(server, cwd);
  // Once more where it failed: a hook that is not named here cannot be turned off.
  const apps = appsOff(o), hooks = hooksOn(listed.ok ? listed : await hooksHere(server, cwd)), agents = requiredOn(o, 'multi_agent');
  return {
    config: { ...apps.config, ...hooks.config },
    said: [...apps.said, ...hooks.said, ...(agents === null ? [] : [`${agents} turns sub-agents on, and their calls are refused here`])],
  };
};
