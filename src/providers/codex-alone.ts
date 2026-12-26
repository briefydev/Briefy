// What a Codex thread with nothing to reach still lists of the CLI's own, and what takes each away: one list for every
// request that must list no tool, the sealed thread (`codex-sealed.ts`, the planner's and the answerer's aside) on
// either route and any other that comes to need it, so none keeps a copy that falls behind the CLI. The chat's own
// thread, whose tools are Briefy's, takes its list from here too (`LISTS_OURS`).
// Read off what the CLI sent to a stand-in server (no model, no login) on 2026-11-16, on 0.160.0, the pinned 0.163.0 and
// 0.166.0 alike: a sealed thread with every feature off and code mode taken back still listed `request_user_input`,
// `request_user_input_async`, `apply_patch` and `clock.curr_time` (4.0k characters on every call), and told the model of
// a sandbox and of modes it had no tool to use.
import { isObject } from '../core/schema.js';

/** **The catalog fields that hand a model a tool** (`codex debug models`), each at the value that hands none. Code mode:
 *  `tool_mode` gives `exec` and `wait`, `multi_agent_version` gives `collaboration.*`. Named outright: the patch tool,
 *  and the experimental ones (`clock`, and `send_user_message_async`, listed as `request_user_input_async`). The CLI
 *  reads its catalog where its process starts; a thread's config naming one changed nothing (0.160.0, 2026-10-16). */
const CATALOG_TOOLS = { tool_mode: null, multi_agent_version: null, apply_patch_tool_type: null, experimental_supported_tools: [] } as const;
export type CatalogTool = keyof typeof CATALOG_TOOLS;
export type ModelCatalog = Readonly<Record<string, unknown>> & { readonly models: readonly unknown[] };

const withModels = (catalog: unknown, off: Readonly<Record<string, unknown>>): ModelCatalog | null => {
  if (!isObject(catalog) || !Array.isArray(catalog['models'])) return null;
  return { ...catalog, models: catalog['models'].map((m: unknown) => (isObject(m) ? { ...m, ...off } : m)) };
};

/** The CLI's own catalog with the tools `fields` hand out taken back: those fields of each model at the value that hands
 *  none, every other field as the CLI wrote it. The same again on its own result. Null where the text is no catalog. */
export const catalogWithout = (catalog: unknown, fields: readonly CatalogTool[]): ModelCatalog | null =>
  withModels(catalog, Object.fromEntries(fields.map((f) => [f, CATALOG_TOOLS[f]])));

/** The catalog of a process whose threads list no tool: every field above taken back. */
export const catalogAlone = (catalog: unknown): ModelCatalog | null => withModels(catalog, CATALOG_TOOLS);

/** **The CLI's question to the person** (`request_user_input`, and its async twin on 0.163.0 and later): a `tools`
 *  switch on by default, no feature. Off for every thread whose client never answers it (2026-11-16). */
export const NO_QUESTION = { tools: { experimental_request_user_input: { enabled: false } } } as const;

/** **A thread's own config that lists nothing more** (2026-11-16, 0.160.0 / 0.163.0 / 0.166.0): no web search; no mode
 *  question; and none of what the CLI tells the model of a sandbox, its two modes and apps, all about tools the thread
 *  has none of (1.3k characters). What it says of the machine stays: its folder, its shell and the date, which is all
 *  a thread without the clock knows of the time. */
export const LISTS_NOTHING = {
  web_search: 'disabled',
  ...NO_QUESTION,
  include_permissions_instructions: false,
  include_collaboration_mode_instructions: false,
  include_apps_instructions: false,
} as const;

/** **The CLI's own tools, off for a front that holds ours** — as the other session path holds none of its vendor's
 *  (`claude-session.ts`, `--tools ""`). On, one board read cost 59k input tokens; off, 30k — two model calls, the
 *  least a tool's round trip takes (measured 2026-09-24, CLI 0.149.1, `codex features list`). `code_mode_host` stays
 *  on: off, the thread said "the tool host is disabled" and called nothing. `sleep_tool` (`clock.sleep`, on by default
 *  since 0.160.0) was the one tool feature it missed (0.166.0, 2026-11-16); a name a CLI does not know is taken without
 *  a word (same day). The dated list, for a CLI that lists no features: what the CLI lists itself is read first
 *  (`codex-sealed.ts frontFeaturesOff`, task row 63). */
export const OWN_TOOLS_OFF = { shell_tool: false, unified_exec: false, apps: false, plugins: false, plugin_sharing: false, remote_plugin: false, browser_use: false, browser_use_external: false, browser_use_full_cdp_access: false, computer_use: false, goals: false, hooks: false, image_generation: false, multi_agent: false, skill_search: false, skill_mcp_dependency_install: false, sleep_tool: false, tool_suggest: false, view_image: false, workspace_dependencies: false } as const;

/** **The chat's own thread on the CLI you installed** (`codex-native-thread:cli`, `codex-thread.ts installedSettings`),
 *  whose tools are Briefy's, reached through `exec`: none of the CLI's own tools above, and not its question, which
 *  nobody answers there (no answerer is set, so every request the CLI sends is refused, `codex-app.ts asked`), nor the
 *  text that tells the model how to use it. A thread's features add to the ones your own config names rather than
 *  replacing them (0.166.0, 2026-11-16: a `sleep_tool = false` in config.toml stayed off under a thread naming 19
 *  others), so the rest of your settings stay yours. The CLI's base prompt, its code mode and its sub-agents are left
 *  as they are: the chosen agent's own loop. Read off what 0.166.0 sent to a stand-in server that day (no model): the
 *  chat's first request went from 49,342 to 45,004 characters (`clock.sleep` and the two question tools gone), and a
 *  call to Briefy's tool through `exec` still ran, before and after the thread was resumed. */
const LISTS_OURS = { features: OWN_TOOLS_OFF, ...NO_QUESTION, include_collaboration_mode_instructions: false } as const;
/** The same thread while Codex plans on it, with its question and its words on modes; and once it has, with the words
 *  alone, which end the mode. */
export const listsIn = (planning: 'on' | 'over' | null): Readonly<Record<string, unknown>> =>
  planning === null ? LISTS_OURS : { features: OWN_TOOLS_OFF, ...(planning === 'over' ? NO_QUESTION : {}) };
