// Your own Goose in a room (rooms P3, task row 19): the CLI of the Agentic AI Foundation (aaif-goose/goose, Block's
// before). Goose ships compiled (Rust), so what it is started with was read from its source at v1.52.0 — the tag of
// the installed 1.52.0 release — and its runs on this machine (2026-10-03):
//
// - **Its home is the room's** (`GOOSE_PATH_ROOT`, `config/paths.rs`): its config, sessions, state and plugins under
//   the room's home; its secrets in a file there, never Keychain (`GOOSE_DISABLE_KEYRING`), which the jail denies. The
//   room writes its config, which Goose fills out with its built-in extensions on first load (`config/migrations.rs`).
// - **Hooks that watch**, in a plugin of the room's own (`hooks/hooks.json` in its plugins folder — every folder there
//   is a plugin, on unless switched off, `plugins/discovery.rs`): the first CLI's event names, a payload of its own
//   (`hooks/mod.rs HookContext`: `event`, `session_id`, `tool_name`, the prompt as `message`), and a refusal is
//   `decision: "block"` — no ask — so a call the gate would ask about is refused there; a hook that answers nothing lets the call go.
//   Proven with a turn against a stand-in API (2026-10-03): SessionStart, the prompt, `PreToolUse` with the shell call —
//   refused with its reason, the command never ran — and Stop with the answer. A repo's own plugins
//   (`.agents/plugins`) load as Goose loads them for you; the jail is their floor.
// - **A session the room names**: `--name` with the room's session, and the same name taken up again with
//   `--resume`. Its first hook says Goose's own id for it, which the room keeps out, so the name stays the room's.
// - **No first prompt**: `goose session` takes none (`goose run` would), so `/again` opens it empty.
// - **Nothing leaves the room**: no telemetry (`GOOSE_TELEMETRY_OFF`, and Goose asks no consent once told); it
//   checks for no update at start (only `goose update` does).
// - **Your hints, then Briefy's browser**, as its global `.goosehints` in its config folder (`load_hints.rs`).
// - **A login it never holds** (keyless rooms, task row 26): an Anthropic API key you give its rooms stays in the
//   daemon; the room holds a placeholder, and Goose is pointed at the daemon's loopback forwarder by its own host
//   switch (`ANTHROPIC_HOST`, `providers/anthropic_def.rs`). On the room's own command line a fake key went to that
//   host's `/v1/messages` in `x-api-key` and nowhere else (2026-10-03) — the forwarder's one path. Goose trusts no
//   authority it is given (a trace on fakes: no TLS door was ever met), so it is never met at one. Its model is Goose's
//   own default for the provider (`--provider`). Not yet proven with a turn on the model API: no key on this machine.
// - **With no sandbox, as in your terminal** (`goose-own.ts`): your own config, sign-ins, extensions and conversations, with
//   Briefy's plugin in the checkout while the tab runs.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { newer } from '../core/update-check.js';
import { AS_STARTED } from './as-started.js';
import type { RoomCli } from './adapter.js';
import { GOOSE_READS } from './goose-calls.js';
import { goosePrepared, HOOKS, onOwnFolders, placed, pluginHooks, providerOf, takenBack } from './goose-own.js';
import { providerSaid } from './goose-providers.js';
import { PLUGINS } from './own-files.js';
import type { HookDialect } from './hooks.js';
import { createLoginMask } from './egress-link.js';
import { anthropicKeyForwarder } from './login-mask.js';
import type { RoomVersions } from './room-cli.js';
import { ANTHROPIC_KEY_LOGIN, asGiven, roomDoor, type Opening, type Readied } from './room-door.js';
import { asRoom, reasonOf, roomWord, textField, textIn, writeMade } from './room-home.js';

const CLI = 'goose';
const PROVIDER = 'anthropic';

/** The daemon's one forwarder for this CLI's rooms, on loopback: Anthropic's model calls alone. */
const masks = createLoginMask(anthropicKeyForwarder());

/** The hooks are proven with turns against a stand-in model (`goose-hook-proof.test.ts`). */
const ROOM_VERSIONS: RoomVersions = { oldest: '1.52.0', proven: '1.64.0' };

/** What Goose says under its own names: its session's start without Goose's own id, so the room's name stays its
 *  session, and the prompt it calls a message. */
const OWN_NAMES: Readonly<Record<string, (raw: unknown) => Readonly<Record<string, unknown>>>> = {
  SessionStart: () => ({ session_id: '' }),
  UserPromptSubmit: (raw) => ({ prompt: textField(raw, 'message') }),
  PreToolUse: (raw) => ({ tool_use_id: textField(raw, 'tool_call_id'), cwd: textField(raw, 'working_dir') }),
};

/** Goose's payload as the room's, and a refusal as `block`; no other answer, which Goose takes as letting the call go. */
export const GOOSE_DIALECT: HookDialect = {
  read: (event, raw) => asRoom(event, raw, OWN_NAMES[event]?.(raw) ?? {}),
  answer: (a) => (a.permissionDecision === 'deny' ? JSON.stringify({ decision: 'block', reason: reasonOf(a) }) : ''),
};

/** The command line: its session on the room's own name, new or taken up again, on `provider`: the one the room's key is
 *  for, on Goose's default model, or the user's own choice, named so that it is settled for the start. */
export const roomArgs = (r: Opening, provider = PROVIDER): readonly string[] => ['session', '--provider', provider, ...(r.resume ? ['--resume'] : []), '--name', r.session];

/** The room's home readied — its config, its hooks plugin, your hints then Briefy's browser — and what Goose is told to
 *  find it by: on a key you gave its rooms, a placeholder for it and the forwarder as its Anthropic host. */
export const gooseHome = (o: Pick<Readied, 'home' | 'facts' | 'masked' | 'own' | 'environment'>): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return onOwnFolders(o);
  const root = join(o.home, CLI);
  writeMade(join(root, 'config', 'config.yaml'), `GOOSE_PROVIDER: ${PROVIDER}\nGOOSE_TELEMETRY_ENABLED: false\n`);
  writeMade(hookFileIn(o.home), pluginHooks(o.facts));
  writeMade(join(root, 'config', '.goosehints'), [textIn(join(homedir(), '.config', CLI, '.goosehints')), roomWord(o.home)].filter((t) => t !== null).join('\n\n'));
  const login = o.masked === null ? {} : { [ANTHROPIC_KEY_LOGIN.env]: o.masked.placeholder, ANTHROPIC_HOST: o.masked.url };
  return { GOOSE_PATH_ROOT: root, GOOSE_DISABLE_KEYRING: '1', GOOSE_TELEMETRY_OFF: '1', ...login };
};

/** The room's hooks, in Briefy's plugin, in the plugins folder Goose reads every plugin of (task row 119). */
const hookFileIn = (home: string): string => join(home, CLI, PLUGINS, 'briefy-room', HOOKS);

/** The oldest Goose a session with no sandbox was checked on. */
const OPEN_FROM = '1.55.0';
const unheld = ({ version }: Pick<RoomCli, 'version'>): Promise<string | null> => Promise.resolve(newer(OPEN_FROM, version) ? `Goose ${version} is older than ${OPEN_FROM}, the oldest on which Briefy was checked to ask before a command publishes, reads a secret or deletes your files` : null);

export const gooseRoom = roomDoor({
  prepare: goosePrepared,
  unheld,
  own: AS_STARTED.own,
  ownLogin: () => true,
  ownKeys: true,
  reads: GOOSE_READS,
  promptSaid: providerSaid,
  ended: takenBack,
  // Goose tells its start before it takes a prompt; tool servers start beside it.
  firstHookMs: PTY.gooseFirstHookMs,
  held: (home) => [{ file: hookFileIn(home), owns: join(home, CLI, PLUGINS) }],
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: `${CLI} update`,
  home: gooseHome,
  args: (r, home) => roomArgs(placed(r, home), r.own === undefined ? PROVIDER : providerOf(home) ?? PROVIDER),
  titles: null,
  floor: 'deny',
  dialect: GOOSE_DIALECT,
  toldOnResume: 'dropped',
  login: ANTHROPIC_KEY_LOGIN,
  masked: asGiven(masks),
});
