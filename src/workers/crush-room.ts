// Your own Crush in a room (rooms P3, task row 19): Charm's CLI, on its real terminal, in a worktree of its own inside
// the jail. What it is started with, and why (read from its source at v0.97.1 — the tag of the installed 0.97.1 — and
// its runs on this machine, 2026-10-03):
//
// - **Its one hook**: Crush's hooks say one event, `PreToolUse` (`docs/hooks/README.md`), stdin the first CLI's fields
//   and the answer a top-level `decision`, which has no ask — so a call the gate would ask about is refused there, and a call is the room's
//   one word that it works. No hook says a turn's end and its title is "crush" and the folder always, so the room goes
//   quiet after a call until it is told more. It notifies only a terminal that reports its focus
//   (`shouldSendNotification`); the bell is its way where it does (`options.notifications`). Proven with a turn
//   against a stand-in API (2026-10-03): the hook ran through Crush's own shell with the call on its stdin, the call
//   was refused with its reason and never ran, and its database stayed out of the worktree.
// - **Its config and data are the room's**: XDG's folders in the room's home (`GlobalConfig`, `GlobalConfigData`), and
//   its per-project database out of the worktree (`--data-dir`, which outranks every config) — the change `/done` checks
//   never holds it. A reopened room takes up the room's latest session there (`--continue`).
// - **What its agent leaves in Crush's own configs ends with its session** (task row 121; 0.98.1 against a stand-in
//   model, 2026-10-10). Crush merges the room's config with two it writes itself — in its data folder and its
//   `--data-dir` — and an MCP server an agent added to either ran unasked at the next start. So each start drops your
//   say over the agent from both (`SAY`); the room's hook is the room's config's alone, and no config Crush reads took
//   it out — a list of none, one under its name, or another hook's allow beside its deny.
// - **A repo's own config loads as Crush loads it for you, and no agent writes it** (task row 124): Crush has no switch
//   to keep a project's `crush.json`, its hooks and MCP servers, or a `.crushrc` it runs (`lookupConfigs`; an agent's
//   `.crushrc` ran at the next start, 0.98.1 against a stand-in model, 2026-10-10), so the jail keeps all four read-only
//   (`REPO_SAY`). On Linux one not there is set back before the next start instead (`set-aside.ts`): run with a folder
//   in the place of `crush.json`, Crush stopped on it — "is a directory".
// - **No first prompt**: Crush takes none for its own screen (`crush run` answers one and exits), so `/again` opens it
//   empty.
// - **Nothing leaves the room** but its release check, a notice with no switch (`app.checkForUpdates`, api.github.com):
//   no metrics (`disable_metrics`), no provider list fetched (`disable_provider_auto_update`).
// - **Your instructions, then Briefy's browser**, as its global context file (`CRUSH.md` in its config folder).
// - **A login it never holds** (keyless rooms, task row 26): an Anthropic API key you give its rooms stays in the daemon;
//   the room holds a placeholder. Traced on fakes (0.97.1, 2026-10-03, `scripts/cli-trace.mts -- crush run`): the key
//   rides `x-api-key` to api.anthropic.com `/v1/messages` over https through the jail's proxy, and Crush trusts the
//   room's authority given in `SSL_CERT_FILE` alone — so it is given the bundle (`bundleLogin`). Charm's own Hyper signs
//   in with refreshed tokens (`oauth/hyper`), never a key a room could hold. Not yet proven with a turn: no model key
//   on this machine.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createLoginMask } from './egress-link.js';
import { anthropicKeyDoor } from './login-mask.js';
import type { RepoSay } from './adapter.js';
import type { RoomVersions } from './room-cli.js';
import { dataDirOf, OWN_DOOR, ownArgs, ownCrushHome, takesUp } from './crush-own.js';
import { placed } from './opencode-own.js';
import { ANTHROPIC_KEY_LOGIN, asGiven, bundleLogin, roomDoor, type Opening, type Readied } from './room-door.js';
import { DECISION_DIALECT, keepWithoutSay, writeInstructionsTo, writeMade, xdgRoom } from './room-home.js';
import { LONGEST_S, roomHookCommand } from './hooks.js';

const CLI = 'crush';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on Anthropic's API. */
const masks = createLoginMask(anthropicKeyDoor());

/** Read from 0.97.1 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a model key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.97.1', proven: '0.97.1' };

/** The room's config: no metrics, no provider list fetched, the bell where it would notify you, and the room's hook on
 *  every call, which refuses the call when it fails. */
const roomConfig = (facts: string): Readonly<Record<string, unknown>> => ({
  options: { disable_metrics: true, disable_provider_auto_update: true, notifications: 'bell' },
  hooks: { PreToolUse: [{ name: 'briefy-room', command: roomHookCommand(facts, 'PreToolUse'), timeout: LONGEST_S, on_error: 'deny' }] },
});

/** What Crush reads as your say over its agent in a config it writes itself (0.98.1): hooks added, tools it runs
 *  without asking, the MCP and LSP servers it starts, and the commands in its variables. */
const SAY: ReadonlySet<string> = new Set(['hooks', 'permissions', 'mcp', 'lsp', 'env']);

/** What Crush reads as your say in the checkout (0.98.1): the four files it names when it cannot read one. */
const REPO_SAY: RepoSay = { files: ['.crushrc', 'crushrc', '.crush.json', 'crush.json'] };

/** The command line: its database in the room's home, and the room's latest session taken up again on a reopen. */
export const roomArgs = (r: Pick<Opening, 'resume'> & { readonly home: string }): readonly string[] => ['--data-dir', dataDirOf(r.home), ...(r.resume ? ['--continue'] : [])];

/** The room's home readied — its config, your instructions then Briefy's browser — and what Crush is told to find it by:
 *  on a key you gave its rooms, a placeholder for it and the bundle that trusts its authority. */
export const crushHome = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'masked' | 'own' | 'environment'>): Readonly<Record<string, string>> => {
  if (o.own !== undefined) return ownCrushHome(o);
  const config = join(o.home, 'xdg', CLI);
  writeMade(join(config, 'crush.json'), JSON.stringify(roomConfig(o.facts)));
  for (const kept of [join(o.home, 'data', CLI, 'crush.json'), join(dataDirOf(o.home), 'crush.json')]) keepWithoutSay(kept, SAY);
  writeInstructionsTo(join(config, 'CRUSH.md'), join(homedir(), '.config', CLI, 'CRUSH.md'), { cwd: o.cwd, names: [], home: o.home });
  return { ...xdgRoom(o.home), CRUSH_DISABLE_METRICS: '1', ...bundleLogin(o, ANTHROPIC_KEY_LOGIN.env) };
};

export const crushRoom = roomDoor({
  ...OWN_DOOR,
  guarded: REPO_SAY,
  // No first words on its command line: a switch's hand-over goes into its prompt instead (task row 113).
  takesFirst: false,
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @charmland/crush',
  home: crushHome,
  args: (r, home) => (r.own === undefined ? roomArgs({ resume: takesUp(home, r), home }) : ownArgs(placed(r, home))),
  titles: null,
  floor: 'deny',
  dialect: DECISION_DIALECT,
  toldOnResume: 'dropped',
  login: ANTHROPIC_KEY_LOGIN,
  masked: asGiven(masks),
});
