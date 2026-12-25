// The settings of OpenCode 1, OpenCode 2 and Kilo that a tab in the sandbox takes of the user's own files, by the schemas
// the three publish. A key that is not here is left out and named, so one a later version adds is never taken unread.
import { shownAddress } from '../core/git-address.js';
import { isObject } from '../core/schema.js';

/** How a value is taken: as it is where it is plain (`plain`), a model of the provider the tab has a key for (`model`),
 *  whatever it holds (`any`), a list of version 2's policies (`policies`), an object by its own names (`each`), or one by the
 *  names listed (`fields`). */
export type Take = 'plain' | 'model' | 'any' | 'policies' | 'address' | { readonly each: Take } | { readonly fields: ReadonlyMap<string, Take> };

const fields = (named: Readonly<Record<string, Take>>): Take => ({ fields: new Map(Object.entries(named)) });
const plain = (...names: readonly string[]): Readonly<Record<string, Take>> => Object.fromEntries(names.map((name) => [name, 'plain']));
const EACH: Take = { each: 'plain' };
/** Permission rules: an action by itself, by pattern, or as a list of rules. */
const RULES: Take = { each: EACH };
const IMAGES = fields({ image: fields(plain('auto_resize', 'max_width', 'max_height', 'max_base64_bytes')) });

export const AGENT = fields({
  ...plain('name', 'displayName', 'description', 'prompt', 'system', 'mode', 'variant', 'temperature', 'top_p', 'disable', 'disabled', 'hidden', 'color', 'steps', 'maxSteps'),
  model: 'model', tools: EACH, permission: RULES, permissions: RULES,
});
export const COMMAND = fields({ ...plain('name', 'template', 'description', 'agent', 'variant', 'subtask', 'subagent'), model: 'model' });

const AGENTS: Take = { each: AGENT }, COMMANDS: Take = { each: COMMAND };
export const SETTINGS = fields({
  ...plain('$schema', 'username', 'timezone', 'default_agent', 'subagent_depth', 'snapshot', 'snapshots', 'share', 'autoshare', 'autoupdate'),
  instructions: { each: 'address' },
  // Switches alone: as objects they name commands to run.
  ...plain('formatter', 'lsp'),
  // Kilo's own.
  ...plain('auto_collapse_reasoning', 'reasoning_display', 'terminal_command_display', 'code_edit_display', 'mcp_tool_display', 'hide_prompt_training_models', 'privacy_mode', 'shared_agent_board', 'subagent_variant', 'web_search'),
  model: 'model', small_model: 'model', subagent_model: 'model', memory_model: 'model',
  agent: AGENTS, agents: AGENTS, mode: AGENTS, command: COMMANDS, commands: COMMANDS,
  permission: RULES, permissions: RULES, tools: EACH, policies: 'policies',
  attachment: IMAGES, media: IMAGES,
  watcher: fields(plain('ignore')),
  tool_output: fields(plain('max_lines', 'max_bytes')),
  compaction: fields({ ...plain('auto', 'background', 'prune', 'tail_turns', 'preserve_recent_tokens', 'reserved', 'buffer', 'threshold_percent'), keep: fields(plain('tokens')) }),
  warming: fields(plain('interval')),
  websearch: fields(plain('provider')),
  subagent_variant_overrides: EACH,
  commit_message: fields(plain('prompt')),
  experimental: fields({ ...plain('subagent_depth', 'disable_paste_summary', 'batch_tool', 'primary_tools', 'continue_loop_on_deny', 'mcp_timeout', 'native_notebook_tools', 'glob_include_ignored', 'code_mode'), policies: 'policies' }),
});

/** The screen's own settings, of version 1 (`tui.json`) and version 2 (`cli.json`). */
export const SCREEN = fields({
  ...plain('$schema', 'leader_timeout', 'scroll_speed', 'diff_style', 'mouse', 'vim', 'title_icon', 'animations'),
  theme: EACH, leader: EACH, scroll: EACH, scroll_acceleration: EACH, attention: EACH, diffs: EACH, terminal: EACH, prompt: EACH, session: EACH, tabs: EACH, mini: EACH, cursor: EACH,
  keybinds: { each: RULES },
});

/** What a CLI puts a file's text in place of. OpenCode 1 reads no settings at all where such a file cannot be read, so a value
 *  with one is taken only where whatever a tab is given is taken and the tab can read each file (`filled`). */
export const FROM_FILE = '{file:';

export type Picked = { readonly value: unknown; readonly left: readonly string[] };
const under = (take: Take, key: string): Take | undefined => {
  if (take === 'any') return take;
  if (typeof take === 'string') return undefined;
  return 'each' in take ? take.each : take.fields.get(key);
};
/** Whether a model is one of `login`'s: `provider/model`, or version 2's object. */
const ofLogin = (model: unknown, login: string): boolean => {
  if (isObject(model)) return model['providerID'] === login && Object.values(model).every((part) => typeof part === 'string');
  return model === null || (typeof model === 'string' && model.startsWith(`${login}/`));
};
const fromFile = (value: unknown): boolean => JSON.stringify(value).includes(FROM_FILE);
/** Of whom a tab's models are, and whether the tab can read every file that a JSON text takes text from. */
type By = { readonly login: string; readonly filled?: ((json: string) => boolean) | undefined };
const unfilled = (take: Take | undefined, value: unknown, { filled }: By): boolean => fromFile(value) && !(take === 'any' && filled?.(JSON.stringify(value)) === true);
/** Whether an address of instructions may hold a sign-in: one that is not shown whole. */
const signsIn = (at: string): boolean => shownAddress(at) !== at;
const takenWhole = (take: Take, value: unknown, by: By): boolean => {
  if (unfilled(take, value, by)) return false;
  if (take === 'address') return typeof value === 'string' && !signsIn(value);
  if (take === 'model') return ofLogin(value, by.login);
  return !isObject(value) && (!Array.isArray(value) || (take === 'plain' && value.every((each) => typeof each !== 'object' && takenWhole(take, each, by))));
};

/** The policies that say which providers, accounts and plugins may be used. A tab has its own. */
const APART: ReadonlySet<string> = new Set(['provider.use', 'integration.connect', 'integration.use', 'plugin.use']);
/** What a policy on `integration.use` covers instead of an account, by how its resource begins. */
const COVERS: readonly string[] = ['mcp:', 'skill:'];
const textAt = (of: Readonly<Record<string, unknown>>, name: string): string => { const value = of[name]; return typeof value === 'string' ? value : ''; };
/** Every other policy is taken in its order, as the user's own refusals of tools, paths and commands are among them. */
const policiesIn = (listed: readonly unknown[], at: string): Picked => {
  const each = listed.map((one) => { const of = isObject(one) ? one : {}; return { action: textAt(of, 'action'), resource: textAt(of, 'resource'), effect: textAt(of, 'effect') }; });
  const taken = each.filter(({ action, resource }) => !fromFile([action, resource]) && (!APART.has(action) || (action === 'integration.use' && COVERS.some((start) => resource.startsWith(start)))));
  return { value: taken, left: [...new Set(each.filter((one) => !taken.includes(one)).map(({ action }) => `${at}.${action}`))] };
};

type Entry = { readonly key: string; readonly value: unknown };
const pickedIn = (entries: readonly Entry[], pickOne: (entry: Entry) => Picked | null, at: string): { readonly kept: readonly (readonly [string, unknown])[]; readonly left: readonly string[] } => {
  const each = entries.map((entry) => ({ entry, picked: pickOne(entry) ?? { value: undefined, left: [`${at}${entry.key}`] } }));
  return {
    kept: each.filter(({ picked }) => picked.value !== undefined).map(({ entry, picked }) => [entry.key, picked.value]),
    left: each.flatMap(({ picked }) => picked.left),
  };
};
/** What is taken of `value`, undefined where nothing is, and the path of each part that is left. `at` is its own path. */
export const picked = (take: Take, value: unknown, { at, ...by }: By & { readonly at: string }): Picked => {
  if (takenWhole(take, value, by)) return { value, left: [] };
  if (take === 'policies' && Array.isArray(value)) return policiesIn(value, at);
  if (typeof take === 'string' && take !== 'any') return { value: undefined, left: [at] };
  const prefix = at === '' ? '' : `${at}.`;
  const inner = (takes: Take | undefined, entry: Entry): Picked | null => (takes === undefined || unfilled(takes, entry.key, by) ? null : picked(takes, entry.value, { at: `${prefix}${entry.key}`, ...by }));
  if (Array.isArray(value)) {
    const list = value.map((one: unknown, index) => ({ key: String(index), value: one }));
    const { kept, left } = pickedIn(list, (entry) => inner(typeof take === 'object' && 'each' in take ? take.each : take, entry), prefix);
    return { value: kept.map(([, one]) => one), left };
  }
  if (!isObject(value)) return { value: undefined, left: [at] };
  const { kept, left } = pickedIn(Object.entries(value).map(([key, one]) => ({ key, value: one })), (entry) => inner(under(take, entry.key), entry), prefix);
  return { value: Object.fromEntries(kept), left };
};
