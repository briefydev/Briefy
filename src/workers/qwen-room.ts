// Your own Qwen Code in a room (rooms P3, task row 19): a fork of Gemini CLI, so its command line is Gemini's room's
// (`gemini-room.ts`). What it is started with, and why (read from the installed 0.24.7 bundle, 2026-10-03):
//
// - **Its home is the room's** (`QWEN_HOME`, `Storage.getGlobalQwenDir`): the room's own settings, trust list and
//   context file — none of yours is copied, for your settings can hold a key (`security.auth.apiKey`). Two of yours
//   are read where the daemon runs and carried, being no secret: the base URL and the model you chose.
// - **The worktree untrusted**: folder trust is on in the room's settings and the worktree is marked `DO_NOT_TRUST`, so
//   the repo's settings, hooks and MCP servers never load (`getProjectHooks` returns none in an untrusted folder). The
//   repo's instructions are handed over instead, after yours, in the room's own `QWEN.md` — read from `QWEN_HOME`.
// - **Hooks that watch**, as the system's (`QWEN_CODE_SYSTEM_SETTINGS_PATH`, which outranks yours and which Qwen never
//   writes; held): the first CLI's event names, payload and answer (`PreToolUseHookOutput`). In the room's own settings,
//   which its agent writes, an agent's edit took them out the moment you opened `/hooks` (0.25.0 reads them all again
//   there, measured 2026-10-10, task row 121); an extension it added, with hooks of its own, goes at every start. Qwen asks its own permission first and runs `PreToolUse` once you allow, so a
//   call the gate asks about is put to you again as its own question, its reason in it (`permissionDecision: "ask"`). Its title
//   says it works (◐) or waits on you (✳) — the rung that sees an interrupt, which no hook says. Proven with a turn
//   against a stand-in API (2026-10-03): SessionStart on the room's session, the prompt, the permission request and
//   its notification, `PreToolUse` after the allow — asked again with its reason, refused when denied — the turn's
//   Stop with its answer, both titles; the repo's own hook never ran.
// - **A session the room owns**: `--session-id` up front, `--resume` to take it up again, `-i` for a first prompt. That
//   words `/tell` gave reach the session taken up again is proven on Gemini, not on Qwen.
// - **Nothing leaves the room**: no update check (`general.enableAutoUpdate`), no usage statistics to Alibaba's RUM
//   (`privacy.usageStatisticsEnabled` gates `QwenLogger`), and its own sandbox off — macOS cannot nest one in the jail.
// - **A login it never holds** (keyless rooms, task row 26): a Model Studio (DashScope) API key you give its rooms stays
//   in the daemon; the room holds a placeholder in `OPENAI_API_KEY` on Qwen's OpenAI-compatible login. Traced on fakes
//   (0.24.7, 2026-10-03, `scripts/cli-trace.mts -- qwen --auth-type openai -p`): the key rides `authorization` to
//   dashscope.aliyuncs.com `/compatible-mode/v1/chat/completions`, over https through the jail's proxy, trusting the
//   room's authority (`NODE_EXTRA_CA_CERTS`); the usage report to *.rum.aliyuncs.com carried none. The door answers as
//   each of Model Studio's regional hosts and its Coding Plan's, so the region your settings name is the one called.
//   Not yet proven with a turn on Model Studio itself: no key on this machine.
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { REFUSES } from './hooks.js';
import { isObject } from '../core/schema.js';
import { createLoginMask } from './egress-link.js';
import { doorOnly } from './login-mask.js';
import type { RoomVersions } from './room-cli.js';
import { asGiven, doorLogin, roomDoor, type Readied } from './room-door.js';
import type { Titles } from './room-signals.js';
import { roomArgs } from './gemini-room.js';
import { type EventMap, heldFile, hooksFor, objectIn, sameNames, writeInstructionsTo, writeMade } from './room-home.js';

const CLI = 'qwen';
const KEY = 'OPENAI_API_KEY';

/** Read from the 0.24.7 bundle (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.24.7', proven: '0.24.7' };

/** Its title (0.24.7 `titleStatusPrefix`): ◐ while it answers, ✳ while it waits on your confirmation, bare at rest. */
const ROOM_TITLES: Titles = { working: /^◐/u, blocked: /^✳/u, idle: /^(?![◐✳])/u };

/** Its events: the first CLI's names (0.24.7 `HookEventName`), each as the room hears it. */
const EVENTS: EventMap = sameNames(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']);

/** Model Studio's pay-as-you-go hosts — mainland China, international, US. Never its Coding Plan's (`coding.`,
 *  `coding-intl.`): "Do not use the plan's API key for automated scripts, application backends, or other
 *  non-interactive scenarios" (alibabacloud.com/help/en/model-studio/coding-plan, updated 2026-10-11, read 2026-10-29),
 *  and a room's key rides Briefy's forwarder. */
const MODEL_STUDIO = /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/u;
const REGIONS: readonly string[] = ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com'];

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door: the key rides `authorization`, to the model
 *  APIs alone (OpenAI-compatible and Model Studio's own). */
const masks = createLoginMask(doorOnly('dashscope.aliyuncs.com', { hosts: [{ host: MODEL_STUDIO, paths: { allow: ['/compatible-mode/', '/v1/', '/api/v1/'] } }], permitted: REGIONS }));

/** The two choices of yours a room carries — the base URL, where it is one of Model Studio's, and the model. */
const yourChoices = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const auth = isObject(own['security']) && isObject(own['security']['auth']) ? own['security']['auth'] : {};
  const model = isObject(own['model']) ? own['model']['name'] : undefined;
  const base = typeof auth['baseUrl'] === 'string' && URL.canParse(auth['baseUrl']) && MODEL_STUDIO.test(new URL(auth['baseUrl']).hostname) ? auth['baseUrl'] : undefined;
  return { ...(base === undefined ? {} : { baseUrl: base }), ...(typeof model === 'string' ? { model } : {}) };
};

/** The room's settings: your base URL and model, its OpenAI-compatible login, folder trust on, titles that speak, no
 *  update, no usage statistics, no sandbox of its own. */
export const roomSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const { baseUrl, model } = yourChoices(own);
  return {
    security: { auth: { selectedType: 'openai', ...(baseUrl === undefined ? {} : { baseUrl }) }, folderTrust: { enabled: true } },
    ...(model === undefined ? {} : { model: { name: model } }),
    general: { enableAutoUpdate: false },
    privacy: { usageStatisticsEnabled: false },
    ui: { hideWindowTitle: false, showStatusInTitle: true },
    tools: { sandbox: false },
  };
};

/** Qwen's settings version (`SETTINGS_VERSION`, 4 on 0.24.7 and 0.25.0): a file without it Qwen writes again as it
 *  starts, which the jail refuses a held one. */
const SETTINGS_VERSION = 4;

/** Qwen reads 1000 and more as milliseconds, and says so. */
const LONGEST_CALL_S = 600;

/** The room's hooks as the system's settings, and every hook on: no setting of the room's own switches them off. */
const roomSystem = (facts: string): Readonly<Record<string, unknown>> => ({
  $version: SETTINGS_VERSION,
  hooks: hooksFor(facts, EVENTS, (command, event, timeout) => [{ hooks: [{ type: 'command', command, timeout, ...(event === 'PreToolUse' ? { onFailure: REFUSES } : {}) }] }], { longestS: LONGEST_CALL_S }),
  disableAllHooks: false,
});

/** Where the room's hooks are held: outside Qwen's home, read-only to its jail (task row 121). */
const systemIn = (home: string): string => join(home, 'qwen-held', 'settings.json');

/** What an agent can add in Qwen's home that loads at the next start: an extension, with its hooks. */
const ADDED: readonly string[] = ['extensions', 'extension-store'];

/** The room's home readied — its settings, the worktree untrusted, your instructions then the repo's then Briefy's
 *  browser — and what Qwen is told to find it by: on a key you gave its rooms, a placeholder for it and its
 *  authority's certificate. */
export const qwenHome = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'masked'>): Readonly<Record<string, string>> => {
  const own = join(o.home, 'qwen');
  writeMade(join(own, 'settings.json'), JSON.stringify(roomSettings(objectIn(join(homedir(), '.qwen', 'settings.json')))));
  writeMade(systemIn(o.home), JSON.stringify(roomSystem(o.facts)));
  writeMade(join(own, 'trustedFolders.json'), JSON.stringify({ [o.cwd]: 'DO_NOT_TRUST' }));
  for (const added of ADDED) rmSync(join(own, added), { recursive: true, force: true });
  writeInstructionsTo(join(own, 'QWEN.md'), join(homedir(), '.qwen', 'QWEN.md'), { cwd: o.cwd, names: ['QWEN.md', 'AGENTS.md'], home: o.home });
  return { QWEN_HOME: own, QWEN_CODE_SYSTEM_SETTINGS_PATH: systemIn(o.home), ...doorLogin(o, KEY) };
};

export const qwenRoom = roomDoor({
  held: heldFile(systemIn, { owned: true }),
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @qwen-code/qwen-code',
  home: qwenHome,
  args: (r) => roomArgs(r),
  titles: ROOM_TITLES,
  floor: 'ask',
  login: { env: KEY, asks: 'a Model Studio (DashScope) pay-as-you-go API key — not a Coding Plan key (sk-sp-…), which Alibaba keeps to interactive tools', make: 'Alibaba Cloud Model Studio → API keys', shape: /^sk-(?!sp-)[\w-]{20,}$/u },
  masked: asGiven(masks),
});
