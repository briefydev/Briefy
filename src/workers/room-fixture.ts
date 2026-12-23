// A stand-in for an agent CLI in a room (rooms P1b, task row 4): a program that obeys the room's `--settings` hooks
// the way the vendor's CLI runs them — `sh -c` with the event on stdin, a hook marked `async` never waited on, every
// other one waited on and read — sets its title as that CLI does (✳ at the prompt, ◐ at work), and takes the session
// flags. A line typed at its `>` is one turn: the prompt, one shell call named by the line, the stop — a model's
// moment apart, as a real turn's are. `write <file> <words>` writes the file during its turn, as an agent's edit
// lands; a prompt after `--` on its command line is its first turn (task row 6, `/again`); a bracketed paste is words
// at its prompt, never a turn (task row 6, the quiet checks' draft). A session is written at its first prompt, as the
// vendor's is, and `--resume` of one never written ends at once, as the vendor's does (proven 2026-10-01 on the
// CLI itself: "No conversation found with session ID: …"). `crash` dies as
// a program dies; `exit` leaves as a person leaves; `limit` is a turn its quota refused (task row 52). So a room is
// proven end to end with no login and no model (R22).
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ok } from '../core/result.js';
import type { Capability, RoomDoor } from './adapter.js';
import { roomArgs, ROOM_REFUSAL, ROOM_TITLES, ROOM_VERSIONS } from './claude-room.js';
import { workerEnv } from './env.js';
import { roomTerminal } from './room-terminal.js';
import { settingsChosen } from './room-chosen.js';
import { claudeReading } from './claude-meter.js';
import { textIn } from './room-home.js';

const SOURCE = String.raw`
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const at = (flag) => { const i = args.indexOf(flag); return i < 0 ? null : args[i + 1]; };
const settings = JSON.parse(at('--settings') ?? '{}');
const first = args.includes('--') ? args[args.indexOf('--') + 1] : undefined;
const resumed = at('--resume') !== null;
const session = at('--session-id') ?? at('--resume') ?? '';
const E = '\u001b';
// Where the sessions it has been prompted in are kept, beside the stand-in itself — the vendor's own transcripts.
const kept = require('node:path').join(__dirname, 'sessions', session);
if (resumed && !require('node:fs').existsSync(kept)) {
  process.stdout.write('No conversation found with session ID: ' + session + '\r\n');
  process.exit(1);
}
const title = (t) => process.stdout.write(E + ']0;' + t + '\u0007');
const hook = (event, fields) => new Promise((resolve) => {
  const spec = settings.hooks?.[event]?.[0]?.hooks?.[0];
  if (spec === undefined) return resolve('');
  const child = spawn('/bin/sh', ['-c', spec.command], { stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.on('close', () => resolve(out));
  child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: session, transcript_path: '', cwd: process.cwd(), ...fields }));
  if (spec.async === true) resolve('');
});
const ready = () => process.stdout.write('\r\n> ');
// The model's own time between two events of a turn: never nothing, on a real CLI.
const thinking = () => new Promise((resolve) => setTimeout(resolve, 40));
// Out of quota, as the first CLI's own hook says it (2.1.287): the stop failed on its rate limit, in its words.
const refused = async () => {
  title('✳ stand-in');
  await hook('StopFailure', { error: 'rate_limit', last_assistant_message: "You've hit your session limit · resets 5pm" });
};
// An API error that is not its quota (task row 87): the stop failed, in the words its own error row writes.
const overloaded = async () => {
  title('✳ stand-in');
  await hook('StopFailure', { error: 'server_error', error_details: 'overloaded', last_assistant_message: 'API Error: overloaded' });
};
const turn = async (said) => {
  if (said === 'crash') process.exit(3);
  if (said === 'exit') process.exit(0);
  require('node:fs').mkdirSync(require('node:path').dirname(kept), { recursive: true });
  require('node:fs').writeFileSync(kept, '');
  // What its prompt's hook told it, kept beside its session as the first CLI hands it to the model (task row 123).
  const told = await hook('UserPromptSubmit', { prompt: said });
  if (told !== '') require('node:fs').appendFileSync(kept + '.told', told + '\n');
  title('◐ stand-in');
  await thinking();
  if (said === 'limit') return refused();
  if (said === 'overloaded') return overloaded();
  const call = { tool_name: 'Bash', tool_input: { command: said } };
  const verdict = await hook('PreToolUse', call);
  if (verdict.includes('"ask"')) {
    await hook('PermissionRequest', call);
    process.stdout.write('\r\nHook requires confirmation: ' + JSON.parse(verdict).hookSpecificOutput.permissionDecisionReason);
  } else {
    if (said.startsWith('write ')) { const [, file, ...words] = said.split(' '); require('node:fs').writeFileSync(file, words.join(' ') + '\n'); }
    await hook('PostToolUse', { ...call, tool_response: 'ok', tool_use_id: 'u1' });
  }
  await thinking();
  title('✳ stand-in');
  await hook('Stop', { stop_hook_active: false, last_assistant_message: 'did: ' + said });
};
// Raw at once, as a real CLI is: keys typed while its session starts are kept, and each line is a turn after the one before.
process.stdin.setRawMode(true);
let busy = (async () => {
  title('✳ stand-in');
  process.stdout.write('stand-in · session ' + session + (resumed ? ' · resumed' : '') + ' · ' + (process.env.CLAUDE_CODE_DISABLE_AGENT_VIEW === '1' ? 'no agent view' : 'agent view') + ' · ' + (process.env.ROOM_TOKEN === undefined ? 'a login copy' : 'its own token') + (at('--model') === null ? '' : ' · on ' + at('--model') + ' at ' + (at('--effort') ?? 'its own effort')));
  await hook('SessionStart', { source: resumed ? 'resume' : 'startup' });
  ready();
})();
if (first !== undefined) busy = busy.then(() => turn(first)).then(ready);
let line = '';
// A paste arrives bracketed, as both CLIs ask for it: its newlines are words in the prompt, never Enter.
process.stdout.write(E + '[?2004h');
const unbracketed = (text) => text.replace(/\u001b\[200~([\s\S]*?)\u001b\[201~/g, (_, p) => p.replace(/[\r\n]+/g, ' '));
process.stdin.on('data', (d) => {
  for (const ch of unbracketed(d.toString())) {
    if (ch !== '\r' && ch !== '\n') { line += ch; process.stdout.write(ch); continue; }
    const said = line;
    line = '';
    busy = busy.then(() => turn(said)).then(ready);
  }
});
`;

/** The stand-in written into `dir`: run it as `process.execPath <path> …flags`. */
export const standInCli = (dir: string): string => {
  const path = join(dir, 'stand-in-cli.cjs');
  writeFileSync(path, SOURCE);
  return path;
};

/** The file the stand-in's model choice is kept in, as the first CLI keeps its `settings.json`. */
export const chosenFile = (dir: string, workerId: string): string => join(dir, 'chosen', `${workerId}.json`);

/** Where the stand-in says what it has left, as the first CLI's status line saves it (task row 115): the same JSON, watched. */
export const meterFile = (dir: string, workerId: string): string => join(dir, 'chosen', `${workerId}.meter.json`);

/** The stand-in's own login: a command nobody runs here, and its login screen — words typed into it draw them. */
const SIGN_IN = { command: 'stand-in', args: ['login'], screen: /Select login method:/u };

/** A room door on the stand-in, behind the first CLI's own room flags: a room with no login and no model, for tests
 *  and evals that open rooms the way the daemon does. Its hooks write under `dir`; a token it is given reaches it as
 *  `ROOM_TOKEN`, and it says whether one did. */
export const standInDoor = (dir: string, capability: Capability): RoomDoor => ({
  ready: () => Promise.resolve(ok({ file: process.execPath, version: '0.0.0', note: '' })),
  login: { env: 'ROOM_TOKEN', asks: 'a token for the stand-in', shape: /^tok-\w+$/u },
  signIn: SIGN_IN,
  // Signed in its own way, as a CLI on your own login is (task row 106: asked of the CLI, never read out of its store).
  signedIn: () => Promise.resolve(true),
  takesModel: true,
  open: (o, r) => {
    const facts = join(dir, 'facts', `${o.workerId}-${String(Date.now())}`);
    mkdirSync(facts, { recursive: true });
    // Where its `/model` would write the choice: a file of its own per worker, as a CLI's home is (`room-chosen.ts`).
    mkdirSync(join(dir, 'chosen'), { recursive: true });
    const args = [standInCli(dir), ...roomArgs({ facts, cwd: o.cwd, session: r.session, resume: r.resume, retune: r.retune, mcp: null, first: r.first, model: o.model, effort: r.effort, version: ROOM_VERSIONS.proven })];
    return roomTerminal({ ...o, told: r.told, capability, file: process.execPath, args, env: { ...workerEnv(), TERM: 'xterm-256color', ...(r.token === null ? {} : { ROOM_TOKEN: r.token }) }, factsDir: facts, titles: ROOM_TITLES, floor: 'ask', refusal: ROOM_REFUSAL, signedOut: SIGN_IN.screen, chosen: { file: { path: chosenFile(dir, o.workerId), read: settingsChosen } }, meter: { file: meterFile(dir, o.workerId), read: () => claudeReading(textIn(meterFile(dir, o.workerId))) }, tells: true });
  },
});

/** **Briefy's own code, as a jailed program reads it**: this checkout and the packages it loads, where they really lie,
 *  read and never written as a checkout's linked packages are (`JailSpec.linked`). An installed Briefy is opened by the
 *  home's line through your PATH; a test runs it from a checkout the home may hold, which a jail opened on a folder of
 *  its own does not read. Not a shared folder: `npm test` puts the checkout's `node_modules/.bin` on PATH, the line
 *  passes through the checkout to it, and a room shares no folder the line passes through. */
export const briefyProgram = (): readonly string[] => {
  const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  return [...new Set([root, realpathSync(join(root, 'node_modules'))])];
};
