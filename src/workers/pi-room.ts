// Your own Pi in a room (rooms P3, task row 19): the CLI you run every day, on its real terminal, in a worktree of its
// own inside the jail. What it is started with, and why (read from the installed 0.73.1 `dist`, 2026-10-03):
//
// - **Its agent folder is the room's** (`PI_CODING_AGENT_DIR`, `config.js getAgentDir`): its settings, its models,
//   its login file and its sessions live in the room's home — the jail hides `~/.pi`, and nothing of it is copied.
// - **An extension that watches**: Pi has no hook commands; it loads extensions (`docs/extensions.md`). The room's,
//   given by `-e` with discovery off (`--no-extensions`: an explicit `-e` still loads), tells the room each event, and
//   a never-rule blocks the call (`tool_call` may return `{ block, reason }`, `extensions/runner.js emitToolCall`). The
//   repo's own extensions are never discovered.
// - **Nothing leaves the room** (`PI_OFFLINE`, `main.js`): no version check, no install report to pi.dev, no package
//   installed or updated at start — a repo's `.pi/settings.json` would otherwise install its packages — and no tool
//   downloaded; install telemetry is off besides (`PI_TELEMETRY`).
// - **The repo's say is the repo's** (task row 124): a repo's `.pi/settings.json` is merged over the room's
//   (`settings-manager.js`), and its `shellCommandPrefix` and `shellPath` run before every command, where the room's
//   extension never sees them — so it is read-only in the room, and on Linux one not there is set back before the next
//   start (`set-aside.ts`).
// - **A session the room owns**: `--session` with a file in the room's home makes that file the session, new or taken up
//   again (`session-manager.js setSessionFile`), and words after it are the session's first prompt (`interactive-mode.js`
//   prompts it). Pi has no `--`: a word opening with `-` is a flag to it and one opening with `@` a file, so such a
//   prompt is given one space before it.
// - **Your instructions, then Briefy's browser**, as its global context file (`AGENTS.md` in its agent folder,
//   `resource-loader.js`); the repo's it reads itself, from every folder up from the worktree.
// - **A login it never holds** (keyless rooms, task row 26): an Anthropic API key you give its rooms stays in the daemon;
//   the room holds a placeholder. Traced on fakes (0.73.1, 2026-10-03, `scripts/cli-trace.mts -- pi -p`): Pi reads
//   `ANTHROPIC_API_KEY` and sends it in `x-api-key` to api.anthropic.com `/v1/messages` over https through the jail's
//   proxy, trusting the room's authority (`NODE_EXTRA_CA_CERTS`). Not yet proven with a turn: no model key on this
//   machine. Pi's own `/login` can sign Pi in to subscriptions; a Claude one is not for a room — Anthropic does not let a
//   third-party app take a Claude.ai login (code.claude.com/docs/en/legal-and-compliance, task row 106), and the room's
//   door refuses any call that carries no placeholder of its own, so no such token passes Briefy.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RoomSpawn } from './adapter.js';
import type { RoomVersions } from './room-cli.js';
import { ANTHROPIC_KEY_LOGIN, asGiven, doorLogin, roomDoor, type Opening, type Readied } from './room-door.js';
import { createLoginMask } from './egress-link.js';
import { anthropicKeyDoor } from './login-mask.js';
import { pluginTell } from './room-plugin.js';
import { heldFile, writeInstructionsTo, writeMade } from './room-home.js';

const CLI = 'pi';
const KEY = 'ANTHROPIC_API_KEY';
const EXTENSION = 'briefy-room.js';
const SESSIONS = 'sessions';

/** The daemon's one forwarder for this CLI's rooms, met at its TLS door on Anthropic's API: the key rides `x-api-key`,
 *  to the model calls alone. */
const masks = createLoginMask(anthropicKeyDoor());

/** Read from 0.73.1 (R23, dated 2026-10-03). Not yet proven with a turn — that waits on a model key. */
const ROOM_VERSIONS: RoomVersions = { oldest: '0.73.1', proven: '0.73.1' };

/** The room's extension, as Pi loads one: a default export given Pi's API. Its session is told by its file's name — the
 *  room's own session, which the room takes up again by that file — never by the id Pi writes inside it. */
export const extensionSource = (facts: string): string => `${pluginTell(facts)}const sessionOf = (ctx) => (ctx.sessionManager?.getSessionFile?.() ?? '').replace(/^.*[\\\\/]/, '').replace(/\\.jsonl$/, '');
export default function briefyRoom(pi) {
  pi.on('session_start', async (event, ctx) => { await tell('SessionStart', { session_id: sessionOf(ctx), source: event.reason === 'resume' ? 'resume' : 'startup' }); });
  pi.on('input', async (event, ctx) => { await tell('UserPromptSubmit', { session_id: sessionOf(ctx), prompt: event.text ?? '' }); });
  pi.on('tool_call', async (event, ctx) => {
    const refused = refusal(await tell('PreToolUse', { session_id: sessionOf(ctx), tool_name: event.toolName, tool_input: event.input }));
    return refused === null ? undefined : { block: true, reason: refused };
  });
  pi.on('tool_result', async (event, ctx) => { await tell(event.isError ? 'PostToolUseFailure' : 'PostToolUse', { session_id: sessionOf(ctx), tool_name: event.toolName, tool_input: {} }); });
  pi.on('agent_end', async (_event, ctx) => { await tell('Stop', { session_id: sessionOf(ctx) }); });
  pi.on('session_shutdown', async (_event, ctx) => { await tell('SessionEnd', { session_id: sessionOf(ctx), reason: 'exit' }); });
}
`;

/** A prompt as Pi takes words: one that opens as a flag or a file would be read as one, so it is given a space first. */
const asWords = (first: string): string => (/^[-@]/u.test(first) ? ` ${first}` : first);

/** The command line: the room's extension alone, and its session file, new or taken up again, with a first prompt for
 *  `/again` or the words `/tell` gave. */
export const roomArgs = (r: Opening & { readonly home: string }): readonly string[] => [
  '--no-extensions',
  '-e',
  join(r.home, EXTENSION),
  '--session',
  join(r.home, SESSIONS, `${r.session}.jsonl`),
  ...(r.first === undefined ? [] : [asWords(r.first)]),
];

/** The room's home readied — its extension, your instructions then Briefy's browser — and what Pi is told to find it by:
 *  on a key you gave its rooms, a placeholder for it and its authority's certificate. */
export const piHome = (o: Pick<Readied, 'home' | 'facts' | 'cwd' | 'masked'>): Readonly<Record<string, string>> => {
  const agent = join(o.home, 'agent');
  writeMade(join(o.home, EXTENSION), extensionSource(o.facts));
  // Pi writes a session file it was named but never makes its folder.
  mkdirSync(join(o.home, SESSIONS), { recursive: true });
  writeInstructionsTo(join(agent, 'AGENTS.md'), join(homedir(), '.pi', 'agent', 'AGENTS.md'), { cwd: o.cwd, names: [], home: o.home });
  return { PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0', ...doorLogin(o, KEY) };
};

export const piRoom = roomDoor({
  // Its extension is its hooks: held (task row 119).
  held: heldFile((home) => join(home, EXTENSION)),
  guarded: { files: [join('.pi', 'settings.json')] },
  // Its extension tells a turn's end on `agent_end`, and no failure (`extensionSource`).
  ends: ['done'],
  cli: CLI,
  versions: ROOM_VERSIONS,
  update: 'npm i -g @mariozechner/pi-coding-agent',
  home: piHome,
  args: (r: RoomSpawn, home) => roomArgs({ ...r, home }),
  titles: null,
  floor: 'deny',
  login: ANTHROPIC_KEY_LOGIN,
  masked: asGiven(masks),
});
