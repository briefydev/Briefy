// Test-only: an installed CLI as a program of its own, for a test whose daemon runs in a process of its own: it signs in to
// nothing, calls no model, and writes down every start, line and stop. `linkCli` is the same CLI in memory.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The chat row it answers as. */
export const STAND_IN_CHAT = 'claude-binary:cli';
/** A line with this in it is answered until it is stopped, with a command of the CLI's own running. */
export const UNTIL_STOPPED = 'go on until I stop you';
/** Newer than any a package carries, so it is the one picked. */
const VERSION = '99.0.0';
const RUNNABLE = 0o755;
const JOURNAL = 'BRIEFY_STAND_IN_JOURNAL';

const event = z.object({ did: z.enum(['start', 'line', 'command', 'stop']), pid: z.number() });
export type StandInEvent = z.infer<typeof event>;

/** The program put in `dir`, for the front of a PATH: the variables to start the daemon with, and what it wrote down. */
export const standInCli = (dir: string): { readonly bin: string; readonly env: Readonly<Record<string, string>>; readonly events: () => readonly StandInEvent[] } => {
  const bin = join(dir, 'bin'), file = join(bin, 'claude'), journal = join(dir, 'journal');
  mkdirSync(bin, { recursive: true });
  writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`);
  chmodSync(file, RUNNABLE);
  return { bin, env: { [JOURNAL]: journal }, events: () => (existsSync(journal) ? readFileSync(journal, 'utf8').trim().split('\n').map((line) => event.parse(JSON.parse(line))) : []) };
};

const wire = z.object({ type: z.string(), request_id: z.string().optional(), uuid: z.string().optional(), message: z.unknown().optional(), request: z.object({ subtype: z.string(), mode: z.string().optional() }).optional() });

/** One session on its standard streams. */
const converse = (): void => {
  const session = randomUUID();
  const wrote = (did: StandInEvent['did'], pid: number): void => { appendFileSync(process.env[JOURNAL] ?? '/dev/null', `${JSON.stringify({ did, pid })}\n`); };
  const say = (frame: Record<string, unknown>): void => { process.stdout.write(`${JSON.stringify({ session_id: session, uuid: randomUUID(), ...frame })}\n`); };
  const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  let running: { readonly line: string | undefined; readonly command: ChildProcess } | null = null;
  const words = (text: string): void => { say({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } }); };
  const over = (line: string | undefined, result: string): void => {
    say({ type: 'result', subtype: 'success', is_error: false, result, user_message_uuid: line, duration_ms: 1, duration_api_ms: 1, num_turns: 1, stop_reason: 'end_turn', total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [] });
  };
  const answer = (m: z.infer<typeof wire>): void => {
    wrote('line', process.pid);
    if (JSON.stringify(m.message).includes(UNTIL_STOPPED)) {
      const command = spawn('sleep', ['600'], { stdio: 'ignore' });
      running = { line: m.uuid, command };
      wrote('command', command.pid ?? 0);
      words('Working on it');
      return;
    }
    for (const piece of ['First piece, ', 'second piece.']) words(piece);
    over(m.uuid, 'First piece, second piece.');
  };
  const control = (m: z.infer<typeof wire>): void => {
    const { subtype, mode } = m.request ?? { subtype: '' };
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: subtype === 'set_permission_mode' ? { mode } : subtype === 'initialize' ? { commands: [], models: [{ value: 'default', displayName: 'Default', description: '' }] } : {} } });
    if (subtype !== 'interrupt') return;
    wrote('stop', process.pid);
    const stopped = running;
    running = null;
    stopped?.command.kill('SIGKILL');
    if (stopped !== null) over(stopped.line, '');
  };
  wrote('start', process.pid);
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const m = wire.parse(JSON.parse(line));
    if (m.type === 'control_request') control(m);
    if (m.type === 'user') answer(m);
  });
  lines.on('close', () => { running?.command.kill('SIGKILL'); process.exit(0); });
};

if (import.meta.main) {
  const [, , ...args] = process.argv;
  if (args.includes('--version')) process.stdout.write(`${VERSION}\n`);
  else if (args[0] === 'auth') process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }));
  else if (args.includes('--input-format')) converse();
  else process.exitCode = 1;
}
