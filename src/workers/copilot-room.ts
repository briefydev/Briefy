// Your own GitHub Copilot CLI in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a
// worktree of its own inside the jail. What it is started with, and why (read from 1.0.89's help and its changelog,
// 2026-09-30):
//
// - **Its home is the room's** (`COPILOT_HOME`), never a copy of yours (task row 106: yours can hold your token), and
//   the room's hooks among its personal ones (`hooks/`), which load in every folder. Written with the first CLI's event names, so Copilot sends the first CLI's
//   payloads — the room reads them as they come.
// - **The folder is yours to trust.** Copilot asks on its own screen before it loads a repo's hooks, skills and MCP
//   servers; the room never answers for you. A never-rule is put to you as Copilot's own question (`ask`).
// - **The repo's say is the repo's** (task row 124): once trusted, a hook in its `.github/hooks` and a server in its
//   `.mcp.json` ran unasked (1.0.89 against a stand-in model, 2026-10-10) — so those, its settings and its LSP and
//   extension files are read-only in the room (`REPO_SAY`). Its own `/settings --repo` and `--local` write two of them,
//   so in a room those are refused: set them in your own checkout; your user settings stay yours to change there. On
//   Linux a folder not there is held by an empty one; a file is set back before the next start (`set-aside.ts`): with
//   a folder in a file's place, Copilot warned at every start.
// - **What its agent leaves in the home ends with its session** (task row 121; 1.0.89 against a stand-in model,
//   2026-10-10). Copilot reads your settings from `settings.json` — at each start it moves what `config.json` holds
//   there, and keeps its own state in `config.json`. Left there by one session, each took the next one over: the
//   room's hooks listed in `disabledHooks` (by the content hash Copilot's own runtime gives) never ran, and a plugin or
//   an MCP server an agent added ran unasked. So each start drops your say over the agent from `settings.json`
//   (`SAY`), writes `config.json` afresh and removes what was added (`ADDED`); your model and theme stay. Copilot reads
//   them as it starts: written mid-session, they held nothing until the next start.
// - **A session the room owns**: its id chosen up front (`--session-id`), taken up again with `--resume`.
// - **Nothing leaves the room**: no update (`--no-auto-update`), no remote control (it is driven here).
// - **A token you made for it, masked** (keyless rooms, task row 26, P2; task row 106): a fine-grained token with the
//   Copilot Requests permission — GitHub's words: environment tokens are "Recommended for CI/CD pipelines, containers,
//   and non-interactive environments" (docs.github.com, authenticate-copilot-cli). Never your own `copilot login` or `gh`
//   sign-in, which are those CLIs' own. The room holds a `gho_`-shaped placeholder, never the token
//   you gave its rooms. Copilot reaches GitHub and its API only over https through the jail's proxy, so the proxy hands
//   those connections to the daemon's TLS door (`login-mask-tls.ts`), which answers on a certificate of the room's own
//   authority — the one the room is told to trust (`NODE_EXTRA_CA_CERTS`), able to sign for GitHub's and Copilot's
//   domains alone — and swaps the token in, call by call, on the paths a turn calls (E1, 2026-10-01). The placeholder
//   is still kept out of every command it runs (`--secret-env-vars`).
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { PTY } from '../core/budgets.js';
import type { First } from '../providers/acp-first.js';
import { COPILOT_OWN, COPILOT_READS, projectHooksOff, unfitForChat } from './copilot-own.js';
import { variablesOf } from './gemini-room.js';
import { placed } from './opencode-own.js';
import { doorLogin, firstArg, roomDoor, sessionArgs, type Opening, type Readied } from './room-door.js';
import type { RepoSay } from './adapter.js';
import type { OwnStart } from './own-start.js';
import type { RoomVersions } from './room-cli.js';
import { LONGEST_S, type HookDialect } from './hooks.js';
import { heldFile, asRoom, hooksFor, keepWithoutSay, reasonOf, roomWord, writeInstructionsTo, writeMade, type EventMap } from './room-home.js';
import { createLoginMask } from './egress-link.js';
import type { Refusal } from './room-refusal.js';

const CLI = 'copilot';
const TOKEN = 'COPILOT_GITHUB_TOKEN';
/** The folders beside the repository that Copilot reads instructions in. */
const WORDS = 'COPILOT_CUSTOM_INSTRUCTIONS_DIRS';

/** Read from 1.0.89 (R23, dated 2026-09-30): `--session-id`, personal hooks and the `ask` answer are there. Not yet
 *  proven with a turn — that waits on your login. */
const ROOM_VERSIONS: RoomVersions = { oldest: '1.0.89', proven: '1.0.89' };

/** GitHub's own pre-filled page for the token Copilot's agents run on ("Make Copilot requests", docs.github.com,
 *  managing-your-personal-access-tokens): its one permission, `user_copilot_requests=read`, already chosen. */
const MAKE_TOKEN = 'https://github.com/settings/personal-access-tokens/new?name=Briefy+Copilot&description=Copilot+requests+for+Briefy%27s+agents&user_copilot_requests=read';

/** An OAuth token's look — `gho_` and 36 more, as E1's placeholder was — worn by the placeholder that stands for one. */
const TOKEN_TAIL = 36;
const TOKEN_BYTES = 27;
const tokenShaped = (): string => `gho_${randomBytes(TOKEN_BYTES).toString('base64url').replace(/[-_]/gu, '0').slice(0, TOKEN_TAIL)}`;

/** The paths a turn calls, each read from E1's log (1.0.89, 2026-10-01) or Copilot's own logs: its account check on
 *  GitHub's API — nothing else there, so the room cannot read or push a repo with your token — and on Copilot's API
 *  its models, its answers (by the Responses, Chat Completions or Messages shape, as the model takes) and the GitHub
 *  MCP server's read-only door. Telemetry carries no login and is tunnelled as any host. */
const MODEL_PATHS: readonly string[] = ['/models', '/auto', '/responses', '/chat/completions', '/v1/messages', '/mcp/readonly'];

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door: the token rides in `authorization`. Its plain
 *  port carries nothing — no room is told it. */
const masks = createLoginMask({
  upstream: { host: 'api.githubcopilot.com', port: 443, secure: true },
  carriers: ['authorization'],
  placeholder: tokenShaped,
  paths: { allow: [] },
  door: {
    hosts: [
      { host: /^api\.github\.com$/u, paths: { allow: ['/copilot_internal/user'] } },
      { host: /^api\.(?:[a-z\d-]+\.)?githubcopilot\.com$/u, paths: { allow: MODEL_PATHS } },
    ],
    permitted: ['github.com', 'githubcopilot.com'],
  },
});

/** Its events under the first CLI's names, which it accepts alongside its own — and its own `ErrorOccurred`, a model
 *  call that failed, which the room hears as a turn's failure where its quota ended the turn (`quotaFailure`). */
const EVENTS: EventMap = { SessionStart: 'SessionStart', UserPromptSubmit: 'UserPromptSubmit', PreToolUse: 'PreToolUse', PermissionRequest: 'PermissionRequest', PostToolUse: 'PostToolUse', PostToolUseFailure: 'PostToolUseFailure', Notification: 'Notification', Stop: 'Stop', SessionEnd: 'SessionEnd', ErrorOccurred: 'StopFailure' };

/** The kind of failure the room's refusal reads (`AI_CREDITS`): Copilot's own name for these codes' errors. */
const QUOTA = 'quota';

/** The codes Copilot itself calls quota that end the turn — answered once, never tried again (1.0.89 against a stand-in
 *  that answered 402, 2026-10-03; R23) — each with the line it draws where the vendor sent no words of its own. Not
 *  `session_quota_exceeded`, a cap on one session ("Start a new session to continue"), nor a rate limit: those it
 *  tries again, or offers its auto model for. */
const OUT_OF_QUOTA: ReadonlyMap<unknown, string> = new Map([
  ['quota_exceeded', "You've run out of your included AI credits for the month. Manage budget: https://github.com/settings/copilot/features"],
  ['additional_spend_limit_reached', "You've reached your additional usage limit for your plan. Go to https://github.com/settings/copilot/features for more details."],
]);

/** The vendor's error as Copilot read it for its hook — `{"message","code"}`, as JSON in the error's message — of a
 *  model call, or null. */
const vendorError = (raw: unknown): Readonly<Record<string, unknown>> | null => {
  const error = isObject(raw) && raw['error_context'] === 'model_call' ? raw['error'] : undefined;
  const read = isObject(error) && typeof error['message'] === 'string' ? attempt((): unknown => JSON.parse(String(error['message']))) : null;
  return read?.ok === true && isObject(read.value) ? read.value : null;
};

/** A failed model call as the room's turn failure, where its quota ended the turn: in the vendor's words when it sent
 *  some — what Copilot draws then — else in Copilot's own. Any other failure is not read (null): Copilot fires this
 *  hook for every try, and may try again. */
const quotaFailure = (raw: unknown): unknown => {
  const vendor = vendorError(raw);
  const own = OUT_OF_QUOTA.get(vendor?.['code']);
  if (own === undefined) return null;
  const words = typeof vendor?.['message'] === 'string' && vendor['message'] !== '' ? vendor['message'] : own;
  return asRoom('StopFailure', raw, { error: QUOTA, error_details: words, last_assistant_message: words });
};

/** Out of quota, as it says it (task row 53): a turn its hook says failed on one of those codes (`quotaFailure`). */
export const AI_CREDITS: Refusal = { where: 'hook', failed: QUOTA, words: /\S/u };

/** A tool's arguments, where Copilot sends its own shape instead: `toolArgs` as a JSON string. */
const argsOf = (raw: unknown): unknown => {
  if (!isObject(raw) || typeof raw['toolArgs'] !== 'string') return isObject(raw) ? raw['tool_input'] : undefined;
  try {
    return JSON.parse(raw['toolArgs']);
  } catch {
    return raw['toolArgs'];
  }
};

/** The first CLI's payload as it comes; a call in Copilot's own shape is read as one, and the answer is said both ways. */
export const COPILOT_DIALECT: HookDialect = {
  read: (event, raw) => {
    if (event === 'StopFailure') return quotaFailure(raw);
    return isObject(raw) && raw['tool_name'] === undefined && typeof raw['toolName'] === 'string' ? asRoom(event, raw, { tool_name: raw['toolName'], tool_input: argsOf(raw) }) : asRoom(event, raw);
  },
  answer: (a) => {
    const said = { permissionDecision: a.permissionDecision, permissionDecisionReason: reasonOf(a) };
    return JSON.stringify({ ...said, hookSpecificOutput: { hookEventName: 'PreToolUse', ...said } });
  },
};

/** What Copilot reads as your say over its agent and its hooks (1.0.89's settings, `copilot help config`): the hooks it
 *  skips or all of them, hooks and plugins added, what runs without asking you — its permission mode and rules, the
 *  sites it opens, its own sandbox — the mode a session starts in, the folders trusted, a status line it runs. */
const SAY: ReadonlySet<string> = new Set(['disabledHooks', 'disableAllHooks', 'hooks', 'enabledPlugins', 'extraKnownMarketplaces', 'defaultPermissionMode', 'permissions', 'allowedUrls', 'sandbox', 'defaultMode', 'trustedFolders', 'statusLine']);

/** Copilot's own state — the plugins it installed, the folders you trusted for good — started afresh: no update, no banner. */
const STATE = { autoUpdate: false, banner: 'never' } as const;

/** What an agent can add that Copilot runs unasked at the next start: a plugin, with its hooks, and an MCP server. */
const ADDED: readonly string[] = ['installed-plugins', 'mcp-config.json'];

/** Copilot tells its hooks nothing before it has a prompt. So the start that Briefy's hook is first heard from (`first-hook.ts`) has
 *  one, on no sign-in and no network, for a model at an address where nothing answers. */
const HEARD_ON = { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: 'http://127.0.0.1:9', COPILOT_PROVIDERS_CONFIG: '', COPILOT_MODEL: 'none' } as const;
/** An empty Copilot home that trusts this folder alone, for that start. */
const homeTrusting = (home: string, folder: string): string => {
  const at = join(home, 'copilot-check');
  writeMade(join(at, 'config.json'), JSON.stringify({ ...STATE, trustedFolders: [folder] }));
  return at;
};
const pluginIn = (home: string): string => join(home, 'copilot-plugin');
/** Briefy's hooks for one session, in a plugin folder that its command line names. */
const pluginWith = (home: string, facts: string, events: EventMap): void => {
  const plugin = pluginIn(home), hooks = hooksFor(facts, events, (command, _event, timeout) => [{ hooks: [{ type: 'command', command, timeout }] }], { reads: COPILOT_READS, longestS: LONGEST_S });
  writeMade(join(plugin, 'plugin.json'), JSON.stringify({ name: 'briefy-session', version: '1.0.0', description: 'Briefy’s hooks for this session' }));
  writeMade(join(plugin, 'hooks.json'), JSON.stringify({ version: 1, hooks }));
};
/** …and for a chat, which hears of a call alone: the rest it is told over the protocol. */
export const COPILOT_FIRST: First = {
  name: 'Copilot',
  args: (home, facts) => { pluginWith(home, facts, { PreToolUse: 'PreToolUse' }); return [`--plugin-dir=${pluginIn(home)}`]; },
  dialect: COPILOT_DIALECT, reads: COPILOT_READS, unfit: unfitForChat, closed: projectHooksOff, allowing: ['COPILOT_ALLOW_ALL'],
};
/** The command line of a session with no sandbox. `--session-id` takes up a session that is there, and else starts it. No allow-all:
 *  what Briefy's hook has not answered, Copilot asks about. */
const ownArgs = (r: Opening, { home, trusts }: { readonly home: string } & Pick<OwnStart, 'trusts'>): readonly string[] => ['--session-id', r.session, `--plugin-dir=${pluginIn(home)}`, '--no-auto-update', `--secret-env-vars=${TOKEN}`, ...firstArg('--interactive', trusts === null ? r : { ...r, first: 'start' })];
/** The user's own Copilot home as it stands, with Briefy's hooks in a plugin and its word in an instructions folder, both the tab's. */
const inOwnHome = (o: Readied, { trusts }: OwnStart): Readonly<Record<string, string>> => {
  const word = join(o.home, 'copilot-word'), theirs = variablesOf(o.environment)[WORDS] ?? '';
  // Copilot runs a permission hook before its own rules and the user's, so one would ask about calls that they allow.
  const events = Object.fromEntries(Object.entries(EVENTS).filter(([event]) => event !== 'PermissionRequest'));
  pluginWith(o.home, o.facts, events);
  writeMade(join(word, 'AGENTS.md'), roomWord(o.home));
  return { ...(trusts === null ? {} : { ...HEARD_ON, COPILOT_HOME: homeTrusting(o.home, trusts) }), COPILOT_AUTO_UPDATE: 'false', [WORDS]: [theirs, word].filter((each) => each !== '').join(','), ...doorLogin(o, TOKEN) };
};

/** The command line: a new session on the room's id, or that session taken up again; a first prompt for `/again`, or
 *  the words `/tell` gave. */
export const roomArgs = (r: Opening): readonly string[] => [
  ...sessionArgs(r),
  '--no-auto-update',
  '--no-remote',
  `--secret-env-vars=${TOKEN}`,
  ...firstArg('--interactive', r),
];

/** The room's home readied — your settings without your say over the agent (`SAY`), Copilot's own state afresh, what an
 *  agent added gone, the room's hooks among its personal ones, your personal instructions then Briefy's browser as its
 *  own (`copilot-instructions.md` in its home, listed as personal by `copilot instruction list` on 1.0.89; the repo's it
 *  reads itself) — and what Copilot is told to find it by: on a token you gave its rooms, a placeholder for it and its
 *  authority's certificate, never the token. */
export const copilotHome = (o: Readied): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return inOwnHome(o, o.own);
  writeInstructionsTo(join(o.home, 'copilot-instructions.md'), join(homedir(), '.copilot', 'copilot-instructions.md'), { cwd: o.cwd, names: [], home: o.home });
  keepWithoutSay(join(o.home, 'settings.json'), SAY);
  writeMade(join(o.home, 'config.json'), JSON.stringify(STATE));
  for (const added of ADDED) rmSync(join(o.home, added), { recursive: true, force: true });
  const hooks = hooksFor(o.facts, EVENTS, (command) => [{ hooks: [{ type: 'command', command, timeout: PTY.roomHookS }] }]);
  writeMade(hookFileIn(o.home), JSON.stringify({ version: 1, hooks }));
  return { COPILOT_HOME: o.home, COPILOT_AUTO_UPDATE: 'false', ...doorLogin(o, TOKEN) };
};

/** What Copilot reads as your say in the checkout (1.0.89's runtime): its MCP servers, its repo settings and their
 *  local layer, its language servers, and the folders of hooks and extensions it loads every file of. */
const REPO_SAY: RepoSay = { files: ['.mcp.json', '.github/copilot/settings.json', '.github/copilot/settings.local.json', '.github/lsp.json'], folders: ['.github/hooks', '.github/extensions'] };

/** The room's hooks file, in the hooks folder Copilot reads every file of (task row 119). */
const hookFileIn = (home: string): string => join(home, 'hooks', 'briefy-room.json');

export const copilotRoom = roomDoor({
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @github/copilot',
  held: heldFile(hookFileIn, { owned: true }),
  guarded: REPO_SAY,
  home: copilotHome,
  ...COPILOT_OWN,
  args: (r, home) => { const at = placed(r, home); return r.own === undefined ? roomArgs(at) : ownArgs(at, { home, trusts: r.own.trusts }); },
  titles: null,
  floor: 'ask',
  dialect: COPILOT_DIALECT,
  refusal: AI_CREDITS,
  login: { env: TOKEN, asks: 'a GitHub token with Copilot Requests', shape: /^github_pat_\w+$/u, make: MAKE_TOKEN },
  masked: { masks, real: (token) => () => Promise.resolve(token) },
});
