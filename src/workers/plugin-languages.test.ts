// A plugin's language server as a worker's CLI starts it: by a script of Briefy's, inside the worker's jail.
import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { tempDir } from './fixture.js';
import { hostBackend, onHost } from './jail-fixture.js';
import { jailFor } from './jail.js';
import { serversStartIn } from './plugin-languages.js';

/** Answers each message with what it was sent, and first with what it can read and see. */
const SERVER = `const fs = require('node:fs'); let login = 'refused'; try { login = fs.readFileSync(process.argv[2], 'utf8'); } catch {}
process.stdout.write(JSON.stringify({ login, arg: process.argv[3], bun: process.env.BUN_BE_BUN ?? null, key: process.env.KEY_OF_THE_CLI ?? null }) + '\\n'); process.stdin.pipe(process.stdout);`;
const framed = (said: unknown): string => { const text = JSON.stringify(said); return `Content-Length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`; };

onHost('starts in the jail, is told no editor to look for and nothing set for the CLI alone, hears all the rest as it was said, and ends with its CLI', async () => {
  const home = realpathSync(await tempDir()), worktree = realpathSync(await tempDir()), login = join(home, '.ssh', 'key'), server = join(worktree, 'server.cjs');
  mkdirSync(join(home, '.ssh'));
  writeFileSync(login, 'planted-login');
  writeFileSync(server, SERVER);
  const jail = jailFor({ backend: hostBackend(), worktree, home, writable: [], net: 'none', denied: [], guarded: [], vendor: [] });
  const child = spawn(serversStartIn(jail, 'languages-test', 'unset KEY_OF_THE_CLI\n')('it’s', process.execPath, [server, login, 'a b']), [], { cwd: worktree, env: { ...process.env, KEY_OF_THE_CLI: 'placeholder' }, stdio: ['pipe', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  // The first message in two parts, with the next one behind it.
  const first = framed({ id: 1, method: 'initialize', params: { processId: process.pid, rootUri: 'file:///é' } }), next = framed({ method: 'initialized', params: { processId: 7 } });
  child.stdin.write(first.slice(0, 30));
  child.stdin.end(first.slice(30) + next);
  const code = await new Promise<number | null>((resolve) => { child.on('close', resolve); });
  expect([code, said]).toEqual([0, `${JSON.stringify({ login: 'refused', arg: 'a b', bun: null, key: null })}\n${framed({ id: 1, method: 'initialize', params: { processId: null, rootUri: 'file:///é' } })}${next}`]);
});
