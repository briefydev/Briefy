// A Pi session with no sandbox runs on the user's own agent folder, as Pi does in their terminal: their settings, sign-ins,
// extensions, tool servers and conversations. Briefy adds one extension on the command line and writes nothing to that folder.
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attempt } from '../core/result.js';
import { newer } from '../core/update-check.js';
import type { OwnCall } from '../providers/types.js';
import type { RoomCli, RoomDoor, RoomSpawn } from './adapter.js';
import { projectOf } from './claude-memory.js';
import { NO_RULES } from './claude-settings.js';
import { real } from './jail-paths.js';
import { isThere } from './own-links.js';
import type { OwnStart, TrustSaid } from './own-start.js';
import { objectIn, writeMade } from './room-home.js';
import { pluginTell } from './room-plugin.js';
import type { SessionReads } from './session-calls.js';
import { fieldOf, searchCalls } from './tool-calls.js';

const FOLDER = '.pi';
const inHome = (path: string): string => (path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path);
/** The user's own agent folder, as Pi started in `env` finds it. */
const folderIn = (env: NodeJS.ProcessEnv): string => { const named = env['PI_CODING_AGENT_DIR'] ?? ''; return named === '' ? join(homedir(), FOLDER, 'agent') : inHome(named); };

/** Pi's releases from here on keep the lock of their sign-ins beside the file itself, and name each call that another tool makes. */
const OPEN_FROM = '1.5.2';
export const piUnheld = ({ version }: Pick<RoomCli, 'version'>): Promise<string | null> =>
  Promise.resolve(newer(OPEN_FROM, version) ? `Pi ${version} is older than ${OPEN_FROM}, the oldest on which Briefy was checked to ask before a command publishes, reads a secret or deletes your files` : null);

/** A folder and each one above it. */
const upwards = (folder: string): readonly string[] => (dirname(folder) === folder ? [folder] : [folder, ...upwards(dirname(folder))]);
/** The user's recorded answer for the nearest folder that has one; null for none. */
const recorded = (env: NodeJS.ProcessEnv, folder: string): boolean | null => {
  const said = objectIn(join(folderIn(env), 'trust.json'));
  return upwards(real(folder)).map((each) => said[each]).find((value) => typeof value === 'boolean') ?? null;
};
/** What Pi asks about before it loads it from a checkout's `.pi` folder. */
const ASKED_FOR = ['settings.json', 'mcp.json', 'extensions', 'skills', 'prompts', 'themes', 'SYSTEM.md', 'APPEND_SYSTEM.md'] as const;
const hasProject = async (cwd: string): Promise<boolean> => {
  const at = real(cwd), home = real(homedir());
  const places = [...ASKED_FOR.map((name) => join(at, FOLDER, name)), ...upwards(at).filter((each) => each !== home).map((each) => join(each, '.agents', 'skills'))];
  return (await Promise.all(places.map(isThere))).includes(true);
};
const DEFAULTS: ReadonlyMap<unknown, TrustSaid> = new Map([['always', 'trusted'], ['never', 'untrusted']]);
/** What Pi goes by for a checkout's own settings and extensions. */
export const piTrust: NonNullable<RoomDoor['trust']> = ({ cwd, own, env }) => {
  if (own.trusts !== null || own.project !== true) return 'trusted';
  const said = recorded(env, cwd);
  return said === null ? DEFAULTS.get(objectIn(join(folderIn(env), 'settings.json'))['defaultProjectTrust']) ?? 'asks' : said ? 'trusted' : 'untrusted';
};

const UNTRUSTED = 'your own Pi has no record that you trust this repository, so this session asks you first';
export const piOwnStart = async (checkout: string, env: NodeJS.ProcessEnv): Promise<OwnStart> => {
  const main = projectOf(checkout), project = await hasProject(checkout), start: OwnStart = { project, trusts: main !== null && recorded(env, main) === true ? main : null, hooks: true, rules: NO_RULES, memory: null, hooksClosed: null, said: [] };
  return piTrust({ home: '', cwd: checkout, own: start, env }) === 'asks' ? { ...start, said: [UNTRUSTED] } : start;
};

/** Pi keeps a conversation of a tab with no sandbox among the user's own, and one of a tab in the sandbox in the tab's home. */
export const conversationIn = (home: string, session: string): string => join(home, 'sessions', `${session}.jsonl`);
/** What the row says as a session starts: what it is signed in on, and a conversation it leaves where that is. */
export const piSaid: NonNullable<RoomDoor['prepare']> = async ({ home, own, opening }) => {
  if (opening === undefined) return [];
  const { session, resume, token } = opening, mark = join(home, 'own-conversations', session), [inTab, among] = await Promise.all([isThere(conversationIn(home, session)), isThere(mark)]);
  if (own === undefined) return resume && among && !inTab ? [`this is a new conversation: the one before stays with your own Pi, where \`pi --session ${session}\` in this folder opens it`] : [];
  writeMade(mark, '');
  return [
    ...own.said,
    ...(resume && inTab && !among ? ['this is a new conversation: the one before stays with the sandbox it ran in and cannot be reached from this tab'] : []),
    token === null ? 'runs on Pi’s own sign-ins, as in your terminal' : 'Anthropic runs here on the key you gave Briefy where your own Pi has no sign-in for it, and every other provider on your own sign-in',
  ];
};

/** The command line but for the first words. The session is the user's own by its id, new or taken up again; a program that is
 *  only heard keeps none. */
export const piOwnArgs = (extension: string, { session, proof, own }: Pick<RoomSpawn, 'session' | 'proof' | 'own'>): readonly string[] =>
  ['-e', extension, ...(proof === true ? ['--no-session'] : ['--session-id', session]), ...((own?.trusts ?? null) === null ? [] : ['--approve'])];

/** A path as Pi's versions take it: as a file's address, and with an `@` before it or not. */
const pathsOf = (path: string): readonly string[] => {
  if (path.startsWith('@')) return [path, path.slice(1)];
  const named = path.startsWith('file://') ? attempt(() => fileURLToPath(path)) : null;
  return [named?.ok === true ? named.value : path];
};
const FILES: ReadonlyMap<string, 'read' | 'edit'> = new Map([['read', 'read'], ['write', 'edit'], ['edit', 'edit']]);
/** A command with the shell the user's settings name for it, which the card then shows. */
const inShell = (input: unknown): readonly OwnCall[] => {
  const command = fieldOf(input, 'command'), shell = fieldOf(input, 'shell');
  return command === null ? [] : [{ kind: 'shell', command: shell === null ? command : `# in ${JSON.stringify(shell)}\n${command}`, asYou: true }];
};
/** Pi's calls as Briefy weighs them. Pi asks no question of its own before a call, so Briefy asks on its own card. */
export const PI_READS: SessionReads = {
  callsIn: (tool, input) => {
    if (tool === 'bash' || tool === 'powershell') return inShell(input);
    if (tool === 'grep') return searchCalls(input, { path: 'path', files: 'glob' });
    const kind = FILES.get(tool), path = fieldOf(input, 'path');
    return kind === undefined || path === null ? [] : pathsOf(path).map((each) => ({ kind, path: each }));
  },
};

/** What an extension of Briefy's tells of a session but its calls, given `sessionOf`. */
export const PI_EVENTS = `
  pi.on('session_start', async (event, ctx) => { await tell('SessionStart', { session_id: sessionOf(ctx), source: event.reason === 'resume' ? 'resume' : 'startup' }); });
  pi.on('input', async (event, ctx) => { await tell('UserPromptSubmit', { session_id: sessionOf(ctx), prompt: event.text ?? '' }); });
  pi.on('tool_result', async (event, ctx) => { await tell(event.isError ? 'PostToolUseFailure' : 'PostToolUse', { session_id: sessionOf(ctx), tool_name: event.toolName, tool_input: {} }); });
  pi.on('agent_end', async (_event, ctx) => { await tell('Stop', { session_id: sessionOf(ctx) }); });
  pi.on('session_shutdown', async (_event, ctx) => { await tell('SessionEnd', { session_id: sessionOf(ctx), reason: 'exit' }); });
`;

/** Briefy's extension in a session with no sandbox. It tells each call that the model makes, by itself or through another tool,
 *  with a command as Pi runs it: after the user's own prefix. A tool of Pi's own runs what was asked about: where an extension
 *  changed that since, the call is asked about again. A tool of the user's is left as it is. `word`: Briefy's instructions. */
export const ownExtension = (facts: string, word: string): string => `${pluginTell(facts, { reads: PI_READS })}import { homedir } from 'node:os';
import { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, createPowerShellToolDefinition, createReadToolDefinition, createWriteToolDefinition } from '@earendil-works/pi-coding-agent';
const inHome = (path) => (path === '~' || path?.startsWith('~/') ? homedir() + path.slice(1) : path);
// Each made on the settings that Pi makes its own on.
const MADE = {
  bash: (cwd, { prefix, shell }) => createBashToolDefinition(cwd, { commandPrefix: prefix, shellPath: shell }),
  powershell: (cwd) => createPowerShellToolDefinition(cwd),
  read: (cwd, { resize }) => createReadToolDefinition(cwd, { autoResizeImages: resize }),
  edit: (cwd) => createEditToolDefinition(cwd),
  write: (cwd) => createWriteToolDefinition(cwd),
  grep: (cwd) => createGrepToolDefinition(cwd),
  find: (cwd) => createFindToolDefinition(cwd),
  ls: (cwd) => createLsToolDefinition(cwd),
};
const sessionOf = (ctx) => ctx.sessionManager?.getSessionId?.() ?? '';
export default function briefyTab(pi) {
  const checked = new Set(), asked = new Map();
  const settings = () => { const all = pi.getSettings(); return { prefix: all.shellCommandPrefix, shell: inHome(all.shellPath), resize: all.images?.autoResize ?? true }; };
  const isPis = (name) => checked.has(name) || pi.getAllTools().some((tool) => tool.name === name && tool.sourceInfo.source === 'builtin');
  const asRun = (name, input, { prefix, shell }) => (name !== 'bash' || !isPis(name) ? input : { ...input, command: prefix ? prefix + '\\n' + input.command : input.command, shell });
  const ask = async ({ name, input, id, parent }, ctx, signal) => {
    const session = sessionOf(ctx), ends = () => { stopped(session); };
    const said = tell('PreToolUse', { session_id: session, tool_name: name, tool_input: input, tool_use_id: id, parent_tool_use_id: parent, cwd: ctx.cwd });
    if (signal?.aborted) ends();
    signal?.addEventListener('abort', ends, { once: true });
    try { return refusal(await said); } finally { signal?.removeEventListener('abort', ends); }
  };
  // Told before Pi asks about trust, which stays the user's to answer.
  pi.on('project_trust', async () => { await tell('SessionStart', { session_id: '', source: 'startup' }); return { trusted: 'undecided' }; });
  // Every extension has made its tools by now, so what is still Pi's own is Pi's.
  pi.on('resources_discover', (_event, ctx) => {
    const active = pi.getActiveTools();
    for (const { name, sourceInfo } of pi.getAllTools()) {
      if (sourceInfo.source !== 'builtin' || !Object.hasOwn(MADE, name)) continue;
      checked.add(name);
      pi.registerTool({
        ...MADE[name](ctx.cwd, settings()),
        execute: async (id, params, signal, onUpdate, at) => {
          const now = settings(), given = structuredClone(params), input = asRun(name, given, now), same = asked.get(id) === JSON.stringify(input);
          asked.delete(id);
          const refused = same ? null : await ask({ name, input, id }, at, signal);
          if (refused !== null) throw new Error(refused);
          return MADE[name](at.cwd, now).execute(id, given, signal, onUpdate, at);
        },
      });
    }
    if (pi.getActiveTools().join() !== active.join()) pi.setActiveTools(active);
  });
  pi.on('before_agent_start', (event) => { event.systemPromptOptions.sections.briefy = ${JSON.stringify(word)}; });
  pi.on('tool_call', async (event, ctx) => {
    const input = asRun(event.toolName, event.input, settings()), given = JSON.stringify(input);
    const refused = await ask({ name: event.toolName, input, id: event.toolCallId, parent: event.parentToolCallId }, ctx, ctx.signal);
    if (refused !== null) return { block: true, reason: refused };
    if (checked.has(event.toolName)) asked.set(event.toolCallId, given);
  });
  pi.on('agent_end', () => { asked.clear(); });${PI_EVENTS}}
`;
