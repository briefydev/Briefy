// Briefy as a user's install starts it: run by a copy of the runtime laid out in the home (`way-out.test.ts`). Prints
// what a task's sandbox reached and what the task was told, with that file there and once it is gone.
import { execFile } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort } from './env.js';
import { egressBridgeFor, egressOutside } from './forward.js';
import { jailFor, type Jail } from './jail.js';
import { seeWayOut } from './way-out.js';

const LOOK_MS = 10, RUN_MS = 60_000;
const port = await freePort(), worktree = join(homedir(), 'wt'), said: string[] = [];
const proxy = createServer((caller) => { caller.once('data', () => { caller.end('HTTP/1.1 200 OK\r\nContent-Length: 7\r\n\r\narrived'); }); });
await new Promise<void>((resolve) => { proxy.listen(port, '127.0.0.1', resolve); });
egressOutside(port);
while (!existsSync(egressBridgeFor(port).socket)) await sleep(LOOK_MS);

const drawn = (): Jail => jailFor({ backend: 'bwrap', worktree, writable: [], net: 'proxied', proxy: port, home: homedir(), denied: [], guarded: [], vendor: [] });
const told = (taskId: string): Promise<void> => seeWayOut({ jail: drawn(), cwd: worktree, taskId, signal: new AbortController().signal, say: (line) => { said.push(line); } });
const ran = (file: string, args: readonly string[]): Promise<string> => {
  const w = drawn().wrap(file, args);
  return new Promise((resolve) => { execFile(w.file, [...w.args], { cwd: worktree, encoding: 'utf8', timeout: RUN_MS }, (_e, out) => { resolve(out); }); });
};

await told('there');
const reached = await ran('/usr/bin/curl', ['-s', '--max-time', '10', '-x', `http://127.0.0.1:${String(port)}`, 'http://away.test/']);
const beside = await ran('/bin/cat', [join(dirname(process.execPath), 'beside')]), before = [...said];
rmSync(process.execPath);
await told('gone');
process.stdout.write(JSON.stringify({ reached, beside, before, after: said }), () => { process.exit(0); });
