// Your own Codex in a room (rooms P1b, task row 5): the CLI you run every day, on its real terminal, in a worktree of
// its own inside the jail. What it is started with, and why (the rooms reference, results.json A14–A24, and the open
// test of 2026-09-27, measured on 0.154.0 and 0.157.1):
//
// - **The repo's config never loads.** Codex loads a repo's `.codex/config.toml`, its hooks and its exec policies
//   once the folder is trusted, and it looks the folder up, then its project root, then — for a linked worktree —
//   the main checkout, which your own config may well trust. So the room names its worktree untrusted on the command
//   line, which outranks your config. Untrusted, Codex also skips the repo's AGENTS.md: the room hands it over as
//   instructions in its private home, after your own — instructions, never settings.
// - **Your permission mode.** Your own `approval_policy` stands; with none, the one Codex gives a folder you trust
//   (on-request), never a bypass flag. Its own sandbox is off: macOS cannot nest one inside the jail.
// - **Hooks that watch**, trusted in the private home by their hash (`codex-hooks.ts`) and never by the bypass flag.
// - **No skill it cannot run**: one whose allowed commands are not on the PATH is off (`codex-skills.ts`).
//   A never-rule is refused there: Codex's hooks cannot ask (a hook that tries is logged as failed and the call runs).
// - **Briefy's scrollback keeps the history** (`--no-alt-screen`): from 0.157 Codex draws full screen by default.
// - **On a token Briefy holds** (task row 106): Briefy's own Sign in with ChatGPT plan, or your key — OpenAI's provider
//   setup for app-server (`openai-plan.ts`), a placeholder in the room and the token in the daemon's forwarder alone.
//   Your `~/.codex/auth.json` is never read or copied.
// - **Nothing leaves the room**: no shared daemon (`--no-daemon`, from 0.156.0), no update check — its "update now"
//   ran npm outside any room, measured — and no model turn spent on a recap when the pane loses focus (A8).
// - **A session it names itself**: the id arrives in its SessionStart hook, which Codex runs with the first turn; a room
//   reopened before that has no session of Codex's to take up, and starts one.
//
// A session of the user's own work may run with no sandbox (`RoomSpawn.own`). It then starts as Codex does in their terminal
// (`codex-own.ts`): the points above on the repo's config, the permission mode and the skills are the sandbox's alone.
//
// From 0.157, an untrusted folder opens on Codex's own "Folder access" screen, every time, and its choices are to open
// restricted — the room's own, made above — or to quit: the room answers it (`FOLDER_ACCESS`, `room-opening.ts`).
import { specOf } from '../providers/keys.js';
import { CHATGPT_PLAN } from '../providers/logins.js';
import { newer } from '../core/update-check.js';
import { onPath, pickedBin, shippedCodex } from '../providers/cli-bins.js';
import { codexHome } from '../providers/login-homes.js';
import { untrusted } from '../providers/codex-sealed.js';
import { recordOf } from '../core/schema.js';
import { join } from 'node:path';
import { z } from 'zod';
import { ok } from '../core/result.js';
import type { Capability, RoomDoor, RoomSignIn, RoomSpawn, SpawnOptions } from './adapter.js';
import { tomlChosen, type ChosenSources } from './room-chosen.js';
import { hooksFileIn, inline, trustFlags, writeRoomHooks, type HookTrust } from './codex-hooks.js';
import { onTheirs, providerSaid, theirsPays } from './codex-provider.js';
import { codexBilling, codexOnToken, configFlags, hasOpenaiToken, NO_PLAN_SEEN, openaiMasks } from './openai-plan.js';
import { self } from '../core/runtime.js';
import { codexBeside } from './codex-beside.js';
import { hooksHeard, ownHooks, unheld } from './codex-holds.js';
import { hooksListed } from './codex-hooks-list.js';
import { asksFlags, CODEX_READS, codexOwnStart, pushFlags, writeOwnInstructions } from './codex-own.js';
import { skillsOff, unrunnable } from './codex-skills.js';
import type { Opening } from './room-opening.js';
import type { Refusal } from './room-refusal.js';
import type { Titles } from './room-signals.js';
import { roomTerminal } from './room-terminal.js';
import { codexMeter, newestRollout } from './codex-meter.js';
import { lastOf } from './session-log.js';
import { real } from './jail-paths.js';
import { writtenText, writtenUnderSync } from './jail-written.js';
import { seeAdministered } from './codex-copy.js';
import { seedHome } from './vendor-home.js';
import { heldFile, roomHome, writeInstructionsTo, writeMade } from './room-home.js';
import { readRoomCatalog, roomCatalogFile } from './codex-room-catalog.js';
import { codexChat } from './room-chat.js';
import { chosenFlags, firstPrompt, readyCli, type Chosen } from './room-cli.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { CODEX_SHELL_CONFIG, spawnEnv } from './env.js';
import { INSTRUCTIONS } from './codex-checkout.js';

const CLI = 'codex';

/** The versions a room is known to run on (R23, dated 2026-09-27): the oldest and newest proven with a real turn —
 *  hooks trusted by hash and fired, the repo's config refused — and the first that has a shared daemon to refuse. */
const ROOM_VERSIONS = { oldest: '0.154.0', proven: '0.157.1' } as const;
const NO_DAEMON_FROM = '0.156.0';

/** Its title while it works, while it waits for you, and otherwise (dated, R23; the same on 0.154.0 and 0.157.1): a
 *  braille spinner first, then `[ ! ] Action Required` blinking with `[ . ]` — both after a ● while it listens — and
 *  the thread and project names alone at rest. Once a hook has spoken the hooks end its turns, an interrupt too: the
 *  spinner also turns while Codex loads and while it names the thread after a turn, which is not your work. */
export const ROOM_TITLES: Titles = { working: /^(?:● )?[⠀-⣿](?: |$)/u, blocked: /^(?:● )?\[ [!.] \] Action Required/u, idle: /\S/u, hooksEndTurns: true };

/** Where Codex reads instructions in a home: the room's own, written there; the repo's file names are the worker's too
 *  (`codex-checkout.ts INSTRUCTIONS`). */
const OWN = 'AGENTS.md';

/** The room's own instructions: yours, then the repo's, then the room's word — rewritten at every opening. */
export const writeInstructions = (home: string, cwd: string, own: string = codexHome()): void => {
  writeInstructionsTo(join(home, OWN), join(own, OWN), { cwd, names: INSTRUCTIONS, home });
};

/** Your own approval policy, where the copy of your config in the room's home names one at its top; else the one
 *  Codex gives a folder you trust — the worktree is named untrusted, and that default asks before nearly anything. A
 *  line's indent is its own (row 41): `^\s*` read on from every line start, and blank lines cost the square of them. */
export const approvalFor = (home: string): string | null => {
  const top = writtenText(join(home, 'config.toml'))?.split(/^[^\S\n\r\u2028\u2029]*\[/mu, 1)[0] ?? '';
  return /^[^\S\n\r\u2028\u2029]*approval_policy\s*[=.]/mu.test(top) ? null : 'on-request';
};

/** The effort the `+` form chose, the way the vendor's own SDK passes it (`--config model_reasoning_effort="…"`). */
const EFFORT = (level: string): readonly string[] => ['-c', `model_reasoning_effort=${JSON.stringify(level)}`];

/** What a room in Briefy's sandbox sets over your config: Codex's own sandbox off, the worktree untrusted, no turn spent on a
 *  recap, the daemon's PATH kept and the skills it cannot run left out. */
type Sandboxed = { readonly projects: Readonly<Record<string, unknown>>; readonly approval: string | null; readonly off?: readonly string[] };
const sandboxedFlags = (o: Sandboxed): readonly string[] => [
  '--sandbox', 'danger-full-access',
  ...(o.approval === null ? [] : ['--ask-for-approval', o.approval]),
  '-c', 'tui.auto_recap=false',
  '-c', `projects=${inline(o.projects)}`,
  ...configFlags(CODEX_SHELL_CONFIG),
  ...skillsOff(o.off ?? []),
];

/** The room's command line: a new session, or the room's own taken up again, with the room's settings as flags —
 *  they outrank your config and leave the file as yours. A resume is handed the model and effort its session last ran
 *  on (`lastTurn`): `codex resume` takes up neither and falls back to your config's. */
export const roomArgs = (o: Chosen & Sandboxed & { /** What a session with no sandbox is started with in place of what the sandbox sets (`codex-own.ts`). */ readonly own?: readonly string[] | undefined; readonly trust: HookTrust; readonly version: string; readonly session: string; readonly resume: boolean; readonly first?: string | undefined; /** Its provider on Briefy's token (`openai-plan.ts`). */ readonly flags?: readonly string[] }): readonly string[] => [
  ...(o.resume ? ['resume'] : []),
  ...(o.own ?? sandboxedFlags(o)),
  '--no-alt-screen',
  ...(newer(NO_DAEMON_FROM, o.version) ? [] : ['--no-daemon']),
  '-c', 'check_for_update_on_startup=false',
  ...trustFlags(o.trust),
  ...(o.flags ?? []),
  ...chosenFlags(o, EFFORT),
  ...(o.resume ? [o.session] : []),
  ...firstPrompt(o),
];

/** Codex's "Folder access" screen with its first choice, open restricted, under the cursor: Enter takes it (0.157.1).
 *  The choice is looked for after the screen's first heading only (row 41): looked for after each, a screen that said
 *  the heading over and over cost the square of it, every time the screen moved. */
export const FOLDER_ACCESS: Opening = { screen: /^(?:(?!Folder access)[\s\S])*Folder access[\s\S]*› 1\. Open restricted/u, keys: '\r' };

/** Out of quota, as it says it (task row 52, dated R23): no hook — 0.157.1 ends the turn with no Stop — but its error
 *  cell, `■` at the row's start: "You’ve hit your usage limit. …" (its curly apostrophe), or "… for <model>. Switch to
 *  another model now", or its workspace's "You hit your spend cap …". Drawn live against a stand-in API, 2026-10-03. */
export const USAGE_LIMIT: Refusal = { where: 'screen', words: /^■ (You(?:’ve)? hit your (?:usage limit|spend cap)[^\n]*)/gmu };

/** A session Codex has written into the room's home — `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` — rather than
 *  the id the room held before Codex named one. */
export const sessionFile = (home: string, session: string): string | undefined =>
  session === '' ? undefined : writtenUnderSync(join(home, 'sessions')).find((file) => file.endsWith(`-${session}.jsonl`));

const turnSchema = z.object({ type: z.literal('turn_context'), payload: z.object({ model: z.string().optional(), effort: z.string().nullish() }) });

/** **What the session last ran on** — the model and effort of its rollout's last turn — or nothing where none is
 *  read (task row 33, measured 2026-10-01 on 0.157.1): `codex resume` brought a session begun on gpt-5.6-luna back
 *  on your config's gpt-5.6-sol, and one begun at low effort back at medium. A `/model` typed inside counts too. */
export const lastTurn = (file: string): Chosen =>
  lastOf(file, (line) => {
    const row = recordOf(line);
    const turn = row === null ? null : turnSchema.safeParse(row);
    return turn?.success === true ? { model: turn.data.payload.model, effort: turn.data.payload.effort ?? undefined } : undefined;
  }) ?? {};

/** The room's private home, readied to open on: the folder its hooks write into, the hooks with their trust, and
 *  its instructions. The pool seeds the home with your login and your config; a bare spawn gets an empty one. */
type Readied = { readonly home: string; readonly facts: string; readonly trust: HookTrust };
const readied = (o: Pick<SpawnOptions, 'vendorHome' | 'workerId' | 'cwd'>, own: RoomSpawn['own']): Readied => {
  const { home, facts } = roomHome(o);
  if (own === undefined) {
    writeInstructions(home, o.cwd);
    return { home, facts, trust: writeRoomHooks(home, facts) };
  }
  writeOwnInstructions(home);
  return { home, facts, trust: ownHooks({ home, facts, own }).all };
};
/** What its command line has in the sandbox, and in its place with none: nothing over the user's config but that hooks run,
 *  Briefy's among them, and that git's question at a push reaches its commands. */
const launchOf = (o: SpawnOptions, own: RoomSpawn['own'], home: string): Sandboxed & { readonly own?: readonly string[] } =>
  own === undefined ? { projects: untrusted(o.cwd), approval: approvalFor(home), off: unrunnable(o.cwd) } : { projects: {}, approval: null, own: ['--enable', 'hooks', ...asksFlags(o, { home, cwd: o.cwd, own }), ...pushFlags(o, spawnEnv(o), { home, cwd: o.cwd, own })] };

/** **Sign in on the fly** (2026-10-05), Briefy's own way for Codex since task row 106: Sign in with ChatGPT, once, in your
 *  browser — `briefy login chatgpt`, run as you on this terminal, whose loopback the browser comes back to. Codex's own
 *  login screen, should it ever draw one: its choices with no login (read from 0.160.0's own screen text). */

/** Where Codex keeps a choice made inside it (`room-chosen.ts`, measured on 0.160.0, 2026-10-05): `/model` saved as the
 *  default lands in `config.toml` at once; one made `for this session only` lands nowhere but the line it prints —
 *  `• Model changed to gpt-6-astra low for this session only`; and every turn's `turn_context` in the rollout says what
 *  it ran on. */
const chosenIn = (home: string): ChosenSources => ({
  file: { path: join(home, 'config.toml'), read: tomlChosen },
  said: /Model changed to ([\w.-]+(?: [\w-]+)?)/gu,
  turn: () => {
    const file = newestRollout(home);
    return file === undefined ? {} : lastTurn(file);
  },
});
/** A switch's choices over what a resumed session last ran on (task row 113): each one that was made. */
const over = (last: Chosen, chose: Chosen): Chosen => ({ ...last, ...(chose.model === undefined ? {} : { model: chose.model }), ...(chose.effort === undefined ? {} : { effort: chose.effort }) });

const briefyLogin = self('login', ['chatgpt']);
/** Briefy's OK on your plan, not Codex's own login (task row 111): the screen says which, since you may be signed in to Codex. */
const SIGN_IN: RoomSignIn = { command: briefyLogin.file, args: briefyLogin.args, screen: /Sign in with Device Code|Provide your own API key/u, plan: CHATGPT_PLAN };
/** Signed out, as its screen says it: its own login screen, or Briefy's door saying it holds no token for it (task row
 *  113) — either way the bar's `ctrl+q l` gives your OK, and every agent runs on it after. */
const SIGNED_OUT = new RegExp(`${SIGN_IN.screen.source}|${NO_PLAN_SEEN.source}`, 'u');

/** Your own OpenAI API key, the other way its agents run (task row 106): usage billed to your key. */
const KEY_LOGIN = { env: specOf('openai').env, asks: 'an OpenAI API key', make: specOf('openai').make, shape: specOf('openai').shape } as const;

type Login = { readonly flags: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly forget: () => void; readonly watched: Pick<Parameters<typeof roomTerminal>[0], 'refusal' | 'signedOut' | 'meter'> };
/** What pays for the session. On the user's provider the command line gives its name alone, and Codex reads the rest from their
 *  config: a conversation taken up again otherwise goes on with the provider it began on. No limit or sign-in it reports is taken
 *  for the plan's. */
const loginOf = (o: SpawnOptions, r: RoomSpawn, home: string): Login => {
  const theirs = onTheirs(r);
  if (theirs !== null) return { flags: configFlags({ model_provider: theirs }), env: {}, forget: () => undefined, watched: { meter: codexMeter(home, { apart: true }) } };
  // On Briefy's token (task row 106): the key you gave its agents, else Briefy's plan or your key — a placeholder here.
  const { config, env, forget } = codexOnToken(o.workerId, r.token);
  return { flags: configFlags({ ...config, model_catalog_json: roomCatalogFile(home) }), env, forget, watched: { refusal: USAGE_LIMIT, signedOut: SIGNED_OUT, meter: codexMeter(home, { billing: r.token === null ? codexBilling : 'api' }) } };
};

export const codexRoom = (capability: Capability): RoomDoor => ({
    resident: true,
    noTaskPort: true,
  // Their trust rides the command line; the hooks themselves, a file in the home, are held (task row 119).
  held: heldFile(hooksFileIn),
  release: { file: () => onPath(CLI), update: `${CLI} update`, pkg: '@openai/codex' },
  ready: async () => {
    await openaiMasks.ready();
    // The binary the model lists came from (task row 63), so the `+` form offers only what it runs; before any refresh,
    // yours on the PATH.
    const cli = await readyCli({ cli: CLI, file: pickedBin(CLI) ?? onPath(CLI) ?? shippedCodex(), versions: ROOM_VERSIONS, update: `${CLI} update` });
    if (!cli.ok) return cli;
    const [catalog, boxed] = await Promise.all([readRoomCatalog(cli.value.file), unheld(cli.value)]);
    return catalog.ok ? ok({ ...cli.value, modelCatalog: catalog.value, ...(boxed === null ? {} : { boxed }) }) : catalog;
  },
  takesModel: true,
  reads: CODEX_READS,
  own: codexOwnStart,
  ownLogin: theirsPays,
  prepare: async ({ home, own, cwd, file, environment, opening }) => {
    const said = [...await codexBeside(home, own), ...(opening === undefined ? [] : providerSaid({ token: opening.token, own }))];
    // Asked for open, it may still be kept in the sandbox.
    if (own === undefined) { await seeAdministered(); seedHome(home, 'codex'); return said; }
    const at = { home, cwd, file: real(file), env: spawnEnv({ port: 0, environment }) };
    const off = own.hooks ? [] : await hooksListed({ ...at, trusts: own.trusts });
    await hooksHeard({ ...at, own });
    return [...said, ...off];
  },
  // A switch to it is the same chat (task row 122): proven on 0.160.0, 2026-10-10 (`room-chat.ts`).
  chat: '0.160.0',
  signIn: SIGN_IN,
  login: KEY_LOGIN,
  signedIn: () => Promise.resolve(hasOpenaiToken()),
  open: (o, r) => {
    if (r.cli.modelCatalog === undefined) throw new Error('Codex’s model settings are missing. Reopen the agent tab to check its CLI again.');
    const { home, facts, trust } = readied(o, r.own);
    // Startup-only in Codex: a later thread override has no effect. Use the common wire format on this
    // connection even before plan sign-in, since the forwarder can receive that sign-in while a room stays open.
    writeMade(roomCatalogFile(home), r.cli.modelCatalog);
    // A switch's chat (task row 122): the session begins as the chat so far, in Codex's own shape, and is taken up as its own.
    const file = r.resume ? sessionFile(home, r.session) : r.chat === undefined ? undefined : codexChat({ home, session: r.session, cwd: o.cwd, version: r.cli.version, chat: r.chat, at: Date.now() });
    // A switch's model and effort (task row 113) over what the session last ran on: `codex resume` takes `--model`.
    const chosen = file === undefined ? { model: o.model, effort: r.effort } : r.retune === true ? over(lastTurn(file), { model: o.model, effort: r.effort }) : lastTurn(file);
    const login = loginOf(o, r, home);
    const args = roomArgs({ ...launchOf(o, r.own, home), trust, version: r.cli.version, session: r.session, resume: file !== undefined, first: r.first, flags: login.flags, ...chosen });
    const room = roomTerminal({ ...o, capability, told: r.told, file: real(r.cli.file), args, env: () => ({ ...spawnEnv(o), ...ROOM_TERMINAL, CODEX_HOME: home, ...login.env }), factsDir: facts, titles: ROOM_TITLES, floor: 'deny', ...(r.own === undefined ? { opening: FOLDER_ACCESS } : {}), chosen: chosenIn(home), ...login.watched, tells: true });
    return {
      ...room,
      close: async () => {
        login.forget();
        await room.close();
      },
    };
  },
});
