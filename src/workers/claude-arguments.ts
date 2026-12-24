// What a Claude Code session is started with: the setup it opens on, and the command line of the installed CLI.
import type { Options as SdkOptions, Settings } from '@anthropic-ai/claude-agent-sdk';
import type { SpawnOptions } from './adapter.js';
import { NO_SYNC, type Rules } from './claude-settings.js';
import { reachFlags } from './claude-reach.js';
import { mcpConfigFile, type McpFile } from './own-config.js';
import type { Hooks } from './own-programs.js';

/** What a worker's session opens with: its plugins, the repo's copy then yours (`worker-setup.ts carrySetup`), and the
 *  file of the servers its CLI starts itself, and the hooks handed on, and the rules of the
 *  project (`claude-local.ts openRules`). */
export type Setup = { readonly plugins: readonly string[]; readonly servers: McpFile; readonly hooks: Hooks; readonly rules?: Rules | undefined };
export const NO_SETUP: Setup = { plugins: [], servers: mcpConfigFile(null), hooks: {} };

/** What Briefy's own flag settings say: a session's calls come to Briefy's gate while it plans, as in every other mode
 *  (`useAutoModeDuringPlan`). A job answered from its own text reads none of yours, so the sync is off here too. */
export const flagSettings = (o: Pick<SpawnOptions, 'fast' | 'textOnly'>): Settings => ({ useAutoModeDuringPlan: false, ...(o.fast === true ? { fastMode: true } : {}), ...(o.textOnly === true ? NO_SYNC : {}) });
/** The rules handed on, as settings hold them. */
export const permissionsOf = (rules: Setup['rules']): Pick<Settings, 'permissions'> =>
  (rules === undefined ? {} : { permissions: { deny: [...rules.deny], ask: [...rules.ask], ...(rules.allow.length === 0 ? {} : { allow: [...rules.allow] }) } });
/** Those settings with the hooks and rules handed on (`worker-setup.ts`): as text where there are any hooks, since the SDK
 *  types each it knows. The project's rules are in no file of yours, so a pattern of theirs lifts none of yours. */
export const settingsWith = (flags: Settings, { hooks, rules }: Pick<Setup, 'hooks' | 'rules'>): Pick<SdkOptions, 'settings'> => {
  const settings: Settings = { ...flags, ...permissionsOf(rules) };
  return { settings: Object.keys(hooks).length > 0 ? JSON.stringify({ ...settings, hooks }) : settings };
};

export const effortFlag = (effort: SdkOptions['effort'] | null): readonly string[] => (effort === undefined || effort === null ? [] : ['--effort', effort]);
export const pluginDirs = (dirs: readonly string[]): readonly string[] => dirs.flatMap((dir) => ['--plugin-dir', dir]);

const settingsFlag = (settings: SdkOptions['settings']): readonly string[] =>
  settings === undefined ? [] : ['--settings', typeof settings === 'string' ? settings : JSON.stringify(settings)];

/** The last of these are the repo's packs (`workers/packs.ts`), Briefy's own plugin folders, never fetched, then the copy
 *  of the repo's skills, commands and agents, then your plugins, less their programs (`worker-setup.ts`). */
export const workerArguments = (options: SdkOptions, mcp: { readonly own: Readonly<Record<string, unknown>>; readonly file: McpFile }, session: string | null, packs: readonly string[]): readonly string[] => [
  '--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--include-partial-messages', '--permission-prompt-tool', 'stdio',
  ...reachFlags(options), '--permission-mode', options.permissionMode ?? 'default',
  '--add-dir', options.cwd ?? '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: mcp.own }), ...mcp.file.flags,
  '--json-schema', JSON.stringify(options.outputFormat?.schema), ...(options.maxTurns === undefined ? [] : ['--max-turns', String(options.maxTurns)]),
  ...(options.model === undefined ? [] : ['--model', options.model]), ...effortFlag(options.effort),
  ...(session === null ? [] : ['--resume', session]),
  ...settingsFlag(options.settings),
  ...(options.allowedTools === undefined || options.allowedTools.length === 0 ? [] : ['--allowedTools', options.allowedTools.join(',')]), ...pluginDirs(packs),
];
