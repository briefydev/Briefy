// Your own Claude Code in a room (rooms P1b, task row 4): the CLI you run every day, on its real terminal, in a
// worktree of its own. What it is started with, and why (the rooms reference, results.json A1–A12):
//
// - **Your own login, as your own `claude` reads it** (task row 106): Briefy never reads, copies or holds it — Anthropic's
//   terms forbid that — so the CLI runs outside the jail as you run it, where it can reach its login, and every command it
//   runs is the jail's (`jail-prefix.ts`); its own file tools are held to the jail's lines by its hooks (`jail-calls.ts`).
//   Its folder is the room's, and the CLI's own switch points it at your login (`login-homes.ts sharedLogin`): no new
//   sign-in, and no copy of it anywhere.
//
// - **Your settings, never the repo's.** Your own settings, commands, agents and MCP servers are copied into the room's
//   private home (`own-config.ts`) and read as the user source, and your skills are read where they live (`prepare`,
//   `skill-links.ts`), as your own CLI runs them; the repo's settings and `.mcp.json` are
//   never loaded — a repo's settings approved commands, ran their own hooks and pointed the login elsewhere (the
//   security pass of 2026-09-25). Its CLAUDE.md is read as instructions, as a worker's is.
// - **Your permission mode.** No mode flag is passed and never a bypass one: the CLI starts in the mode your own
//   settings name, and its own dialogs ask you, in the pane. Users revolted against tools that forced bypass (the
//   reference's B6); the jail is the room's safety, and a never-rule still reaches you as the CLI's own question.
// - **Its own sandbox off.** Every command it runs is already in Briefy's jail, and macOS cannot nest a sandbox in a
//   sandbox (measured: `sandbox_apply` refuses) — a vendor sandbox that fails leaves every command failing.
// - **Agent view off.** A single ← on an empty prompt would move the session to the CLI's own supervisor, out of
//   the room's terminal and out of the jail (from 2.1.196, the reference's A12).
// - **A session the room owns.** Its id is chosen before it starts (`--session-id`) and its project folder named
//   after the room (`CLAUDE_CODE_PROJECT_DIR_NAME`), so a resume finds it wherever the checkout is.
// - **Hooks that watch** (`hooks.ts roomHookSettings`), and remote control off: the room is driven here.
// - **Briefy's browser, told** (task row 36): appended to the system prompt at every start, a resume too — the CLI
//   keeps no system prompt in its session.
// - **Your memory for the repo** (task row 52): its memory is the folder your own CLI keeps for the repo, opened in the
//   room's jail to read — never to write (your word, 2026-10-03) — and nothing else of your CLI's home with it
//   (`claude-memory.ts`, `jail.ts sharedRules`): what you taught your CLI reaches the room, and nothing a room writes
//   reaches your CLI. On Linux too: bubblewrap binds the folder back read-only (`jail.ts bwrapArgs`, task row 53).
//
// A session of the user's own work may run with no sandbox (`RoomSpawn.own`). It then starts as that CLI does in their
// terminal, and what is said above of the sandbox, the repo's settings and the memory is `claude-own.ts`'s to say.
import { dirname, join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { log } from '../core/log.js';
import { ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { newer } from '../core/update-check.js';
import { claudeExecutable, onPath, pickedBin } from '../providers/cli-bins.js';
import { askedElsewhere, callIn } from '../providers/claude-first.js';
import type { Capability, RoomCli, RoomDoor, RoomSignIn, RoomSpawn, SpawnOptions } from './adapter.js';
import type { SessionReads } from './session-calls.js';
import { settingsChosen, type ChosenSources } from './room-chosen.js';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { INSTRUCTIONS_ONLY, QUIET_CLI, seededHome } from './claude-home.js';
import { memoryIn, memorySeeded } from './own-memory.js';
import { asksSettings, claudeTrust, openPermissions, openReads, openSettings, openSources, ownStartOf } from './claude-own.js';
import type { OwnStart } from './own-start.js';
import { spawnEnv } from './env.js';
import { roomHookSettings } from './hooks.js';
import { roomWord } from './room-home.js';
import { claudeChat } from './room-chat.js';
import { sharedMemoryOf } from './claude-memory.js';
import { sharedLogin } from '../providers/login-homes.js';
import { cliLogin } from '../providers/claude-status.js';
import { outside, type Jail } from './jail.js';
import { askedFor, closedRules, wallOf } from './mention-wall.js';
import type { ShutChats } from './jail-shut.js';
import { broughtIn, savedOutputs, sessionLog, shutChats, takeChat } from './own-chats.js';
import { jailedCommands } from './jail-prefix.js';
import { seedOwnConfig } from './own-config.js';
import { laySkills } from './skill-links.js';
import { ownSkills, syncedSaid } from './worker-setup.js';
import { leftOutNote, pluginFlags, vetPlugins } from './own-plugins.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import type { Titles } from './room-signals.js';
import { PLAN_LIMIT, type Refusal } from './room-refusal.js';
import { chosenFlags, firstPrompt, readyCli, type Chosen, type RoomVersions } from './room-cli.js';
import { roomTerminal } from './room-terminal.js';
import { wallHook } from './wall-hook.js';
import { claudeAnswers } from './claude-answers.js';
import { callRuns, lastChosen, lastEffort } from './session-log.js';
import { claudeMeter, meterStatusLine, theirStatusLine } from './claude-meter.js';
import { mcpConfigFile, mcpFolder, objectAt } from './own-config.js';

const CLI = 'claude';

/** The versions a room is known to run on (R23, dated 2026-09-27): the oldest with every flag and variable a room
 *  passes — the project folder's name is from 2.1.234 (the reference's A6) — and the newest it was proven on: a
 *  hook's `ask` still prompts in the CLI's bypass mode on 2.1.283, measured with one model turn. */
export const ROOM_VERSIONS: RoomVersions = { oldest: '2.1.234', proven: '2.1.283' };

/** Its title while it works and while it waits (dated, R23): ◐ ◑ from 2.1.228, braille before it; ✳ at the prompt —
 *  the reference's A5, and the 2.1.283 bundle's own `["◐","◑"]` and `"✳"`. It has no form for a question. */
export const ROOM_TITLES: Titles = { working: /^[⠀-⣿◐-◓] /u, idle: /^✳ /u };

/** Out of quota, as it says it (task row 52, dated R23): the stop its hook says failed on `rate_limit`, its last message
 *  one the CLI itself counts as a limit reached — 2.1.287's own list opens with "You've hit your" and "You've reached
 *  your", and has "You're out of usage credits", "You're out of extra usage" and "Your org is out of usage". Its seat
 *  and admin words are no quota, and its server's own throttle says "not your usage limit". */
export const ROOM_REFUSAL: Refusal = { where: 'hook', failed: 'rate_limit', words: PLAN_LIMIT };

/** Flag settings, which outrank your own: the CLI's sandbox off, every hook on (a setting of yours that turned them
 *  all off would blind the room), remote control off, no plugin synced from your account (it would load past `vetPlugins`;
 *  a synced skill comes, as every skill of yours does here), and the full-screen renderer pinned: it redraws in place,
 *  which the room's VT takes ~6× faster than scrolling text, and the CLI gates it by install age and flags — pinned,
 *  every room draws the same whatever those decide. */
const OPEN_SETTINGS = { disableAllHooks: false, disableRemoteControl: true, tui: 'fullscreen', syncClaudeAiPlugins: false } as const;
const ROOM_SETTINGS = { sandbox: { enabled: false }, ...OPEN_SETTINGS } as const;

/** `--effort` as far back as it was shown here: in the `--help` of 2.1.282, the oldest CLI on this machine (2026-10-01).
 *  An older one starts on its own effort — a flag it does not know would stop it at launch. */
const EFFORT_FROM = '2.1.282';
const EFFORT = (level: string): readonly string[] => ['--effort', level];

/** `autoMemoryDirectory` read from the flag settings, ahead of your own (`policySettings`, then `flagSettings`, …,
 *  `userSettings`): in the bundle of every CLI on this machine, 2.1.282 (the SDK's own) to 2.1.287 (2026-10-03). An
 *  older one shares no memory — its jail opens no folder it would not use. */
const MEMORY_FROM = '2.1.282';

type Settled = { /** What no worker reads, as the CLI's own deny rules (`mention-wall.ts closedRules`). */ readonly closed?: readonly string[] | undefined; readonly own?: OwnStart | undefined; readonly asksIn?: string | undefined; readonly shell?: Readonly<Record<string, string>> | undefined; readonly memory?: string | undefined; readonly statusLine?: Readonly<Record<string, unknown>> };
const settingsOf = ({ own, asksIn, shell, memory, statusLine, closed }: Settled): Readonly<Record<string, unknown>> => ({
  ...(own === undefined ? { ...ROOM_SETTINGS, ...(closed === undefined ? {} : { permissions: { deny: [...closed] } }) } : { ...OPEN_SETTINGS, ...asksSettings(asksIn), permissions: openPermissions(own) }), ...(shell === undefined ? {} : { env: shell }),
  ...(memory === undefined ? {} : { autoMemoryDirectory: memory }), ...(statusLine === undefined ? {} : { statusLine }),
});

/** A call of a session with no sandbox, as the chat's own launch reads one (`providers/claude-first.ts`). */
const claudeCalls: SessionReads['callsIn'] = (tool, input, log) => (askedElsewhere(tool) ? [] : [callIn({ jailed: false, asYou: {}, cwd: '', ...(log === '' ? {} : { saved: savedOutputs(log) }) })(tool, isObject(input) ? input : {})]);
const READS: SessionReads = { shell: '$SHELL', callsIn: claudeCalls, record: { runs: callRuns, answers: claudeAnswers } };

/** The room's command line: the watching hooks, your own settings and servers, your memory for the repo where the
 *  room shares it, the worktree's instructions, and the session — begun on the id the room chose, with what the form
 *  chose, or taken up again at the effort it last ran at (`--resume` keeps the model, not the effort:
 *  `session-log.ts lastEffort`) — or, a switch's (`retune`, task row 113), on the model it chose: `--model` names "the
 *  model for the current session", a resumed one too (2.1.295's `--help`) — and a new one's first prompt. */
export const roomArgs = (o: Chosen & { readonly asksIn?: string | undefined; readonly facts: string; readonly cwd: string; readonly session: string; readonly resume: boolean; readonly retune?: true | undefined; readonly mcp: string | null; readonly version: string; readonly first?: string | undefined; readonly memory?: string | undefined; /** What a session with no sandbox starts with. */ readonly own?: OwnStart | undefined; /** What its commands run through (`jailedCommands`), as flag settings too. */ readonly shell?: Readonly<Record<string, string>>; readonly closed?: readonly string[]; /** `--plugin-dir` flags for your plugins (`own-plugins.ts`). */ readonly plugins?: readonly string[]; /** The jail's wall as its own HTTP hook (`wall-hook.ts`). */ readonly wall?: readonly Readonly<Record<string, unknown>>[]; /** The status line that saves the CLI's own numbers and hands them to yours (`claude-meter.ts`, task row 115). */ readonly statusLine?: Readonly<Record<string, unknown>>; /** The room's word (`room-home.ts roomWord`): Briefy's browser alone where none is given. */ readonly word?: string; /** Its permission dialog is a card too (`hooks.ts PermissionAnswer`): its hook waits for one. */ readonly asks?: boolean }): readonly string[] => {
  const effort = newer(EFFORT_FROM, o.version) ? undefined : o.effort;
  return [
    '--settings', roomHookSettings(o.facts, settingsOf(o), o.wall, { asks: o.asks === true, reads: o.own === undefined ? undefined : READS }),
    ...(o.own === undefined ? ['--setting-sources=user', '--add-dir', o.cwd, '--strict-mcp-config'] : openSources(o.own, o.cwd)),
    ...(o.mcp === null ? [] : ['--mcp-config', o.mcp]),
    ...(o.plugins ?? []),
    '--append-system-prompt', o.word ?? ROOM_BROWSER_NOTE,
    ...(o.resume ? ['--resume', o.session, ...chosenFlags({ ...(o.retune === true ? { model: o.model } : {}), effort }, EFFORT)] : ['--session-id', o.session, ...chosenFlags({ model: o.model, effort }, EFFORT)]),
    ...firstPrompt(o),
  ];
};

/** The CLI a room would run: the one the model lists came from (`cli-bins.ts pickedBin`, task row 63) — yours on the
 *  PATH unless the one beside this copy is newer, so a room is offered only models its own CLI runs — before any
 *  refresh, yours on the PATH — a room is your CLI — else the one beside this copy. */
/** The CLI a room runs, before any check: the one the model lists came from, else yours, else the one beside this copy. */
const cliFile = (): string | null => {
  const shipped = claudeExecutable();
  return pickedBin(CLI) ?? onPath(CLI) ?? ('pathToClaudeCodeExecutable' in shipped ? shipped.pathToClaudeCodeExecutable : null);
};

const ready = async (): Promise<Result<RoomCli, string>> => {
  const file = cliFile();
  const checked = await readyCli({ cli: CLI, file, versions: ROOM_VERSIONS, update: `${CLI} update` });
  if (!checked.ok) return checked;
  // Your plugins, vetted by this CLI before every open (task row 87): what stays out is said on the room's first line.
  const out = leftOutNote(await vetPlugins(checked.value.file));
  return ok({ ...checked.value, note: [checked.value.note, out].filter((n) => n !== '').join(' · ') });
};

/** **Sign in on the fly** (2026-10-05): `claude auth login` as you, outside the jail — Anthropic's own sign-in, the one
 *  way its terms allow (task row 106) — it prints its link and takes the code back pasted, so it works over SSH as it does
 *  here (2.1.289; a bare `claude login` starts a session instead). Its login screen, where the CLI finds no login: its own
 *  "Select login method:". */
const SIGN_IN: RoomSignIn = { command: CLI, args: ['auth', 'login'], screen: /Select login method:/u };

/** Where it keeps a choice made inside it (`room-chosen.ts`, measured on 2.1.289, 2026-10-05): `/model` and `/effort`
 *  land in its home's `settings.json` at once — the model as an alias, `"fable"`, and the effort per model — and every
 *  turn's assistant record in its session log names the model and effort the turn ran on. */
const chosenIn = (home: string, log: string): ChosenSources => ({ file: { path: join(home, 'settings.json'), read: settingsChosen }, turn: () => lastChosen(log) });

/** What holds its commands and its file tools to the sandbox: its shell's launcher, and a hook its CLI asks over HTTP, which
 *  nothing in the sandbox can answer for Briefy (`wall-hook.ts`). A session with no sandbox has neither. */
type Launch = {
  readonly args: Pick<Parameters<typeof roomArgs>[0], 'own' | 'asksIn' | 'shell' | 'wall' | 'memory' | 'closed'>;
  readonly env: Readonly<Record<string, string>>;
  /** The user's settings as this session reads them, where not as a terminal of theirs does. */
  readonly read?: ReturnType<typeof openSettings>;
  readonly close: () => void;
};
const launchOf = (o: Pick<SpawnOptions, 'cwd' | 'workerId' | 'asksIn'>, { own, memory }: Pick<RoomSpawn, 'own' | 'memory'>, { home, jail }: { readonly home: string; readonly jail: Jail }): Launch => {
  if (own !== undefined) return { args: { own, asksIn: o.asksIn, memory: memoryIn(home) }, env: openReads(own), read: openSettings(own), close: () => undefined };
  const wall = wallHook({ rules: jail.rules, cwd: o.cwd }), shell = jailedCommands(jail, o.workerId);
  return { args: { shell, wall: wall.hooks, memory, closed: closedRules(jail) }, env: { ...INSTRUCTIONS_ONLY, ...shell }, close: wall.close };
};

/** A room's first prompt, which may be words a teammate or a program sent (`/tell`): in a room in the jail, walled as every
 *  line to this CLI is (`mention-wall.ts`). */
const firstOf = (r: Pick<RoomSpawn, 'first' | 'own'>, at: { readonly jail: Jail; readonly cwd: string }): string | undefined =>
  (r.first === undefined ? undefined : wallOf(at.jail.rules, at.cwd, { open: r.own !== undefined })(r.first));

/** Whether it goes on with a conversation its home holds: its own, or a copy of one of the user's. */
const takesUp = ({ resume, proof }: Pick<RoomSpawn, 'resume' | 'proof'>, shut: ShutChats | undefined): boolean => resume || (shut !== undefined && proof !== true);

export const claudeRoom = (capability: Capability): RoomDoor => ({
    resident: true,
  ready,
  release: { file: () => onPath(CLI), update: `${CLI} update`, pkg: '@anthropic-ai/claude-code' },
  signIn: SIGN_IN,
  // The CLI's own word, in a room's environment (task row 106): signed in where your own `claude` is.
  signedIn: async () => {
    const file = cliFile();
    return file !== null && (await cliLogin('claude-code', file, { ...process.env, ...sharedLogin() })).signedIn === true;
  },
  takesModel: true,
  // A switch to it is the same chat (task row 122): proven on 2.1.296, 2026-10-10 (`room-chat.ts`).
  chat: '2.1.296',
  reads: READS,
  take: takeChat,
  memory: (checkout, cli) => (newer(MEMORY_FROM, cli.version) ? null : sharedMemoryOf(checkout)),
  own: ownStartOf,
  trust: claudeTrust,
  hooksAwaitTrust: true,
  firstHookMs: PTY.trustedFirstHookMs,
  brought: broughtIn,
  prepare: async ({ home, reads, own, opening, cwd }) => {
    // The places the first prompt names are asked now, off the thread, so it is judged at the open as a send is.
    await askedFor(opening?.first, cwd);
    await mcpFolder();
    const left = [...await laySkills(ownSkills(), join(home, 'skills'), { reads }), ...await syncedSaid(dirname(ownSkills()), 'plugins')];
    for (const line of left) log(`your setup, in a room: ${line}`);
    return own === undefined ? left : [...own.said, ...await memorySeeded(own.memory, memoryIn(home)), ...left];
  },
  open: (o, r) => {
    // Opened on a copy of a conversation of yours: its commands are kept out of it, and it is always taken up, never begun.
    const brought: { shut?: ShutChats | undefined } = {};
    const { home, facts, jail } = seededHome(o, (at) => (brought.shut = shutChats(at, o.workerId, r.session)), r.own);
    const launch = launchOf(o, r, { home, jail });
    // Your own config first: your own status line is read from it, to be handed the CLI's numbers too.
    const servers = mcpConfigFile(seedOwnConfig(home, undefined, launch.read));
    // A switch's chat (task row 122): the session begins as the chat so far, written in the CLI's own shape, and is taken
    // up as its own.
    const log = sessionLog(home, o.workerId, r.session);
    if (r.chat !== undefined && !r.resume) claudeChat({ file: log, session: r.session, cwd: o.cwd, version: r.cli.version, chat: r.chat, at: Date.now() });
    const kept = takesUp(r, brought.shut);
    const resume = kept || r.chat !== undefined;
    const room = roomTerminal({
      ...o,
      // The CLI outside the jail, so it reads your login itself (task row 106); every command it runs inside it.
      jail: outside(jail),
      told: r.told,
      // Its permission dialog, a card on your phone as well; answered first at the Mac, it comes down.
      ...(r.permit === undefined ? {} : { permit: r.permit }),
      capability,
      file: r.cli.file,
      args: roomArgs({ facts, ...launch.args, cwd: o.cwd, session: r.session, resume, mcp: servers.path, plugins: pluginFlags(home), first: firstOf(r, { jail, cwd: o.cwd }), model: o.model, retune: r.retune, effort: (r.retune === true ? r.effort : undefined) ?? (kept ? lastEffort(log) : r.effort), version: r.cli.version, word: roomWord(home), asks: r.permit !== undefined, statusLine: meterStatusLine(facts, theirStatusLine(objectAt(join(home, 'settings.json'))?.['statusLine'])) }),
      env: () => ({ ...spawnEnv(o), ...QUIET_CLI, ...ROOM_TERMINAL, CLAUDE_CONFIG_DIR: home, ...sharedLogin(), ...launch.env, CLAUDE_CODE_DISABLE_AGENT_VIEW: '1', CLAUDE_CODE_PROJECT_DIR_NAME: o.workerId }),
      factsDir: facts,
      titles: ROOM_TITLES,
      floor: 'ask',
      refusal: ROOM_REFUSAL,
      signedOut: SIGN_IN.screen,
      chosen: chosenIn(home, log),
      meter: claudeMeter(facts),
      // Its prompt hook's words reach the model (2.1.296, proven against a stand-in, task row 123).
      tells: true,
    });
    return { ...room, close: async () => { launch.close(); await room.close(); await servers.remove(); } };
  },
});
