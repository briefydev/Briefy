// **A plugin's language servers, in a worker.** The CLI starts each itself, past its shell prefix, so a worker's copy of the
// plugin names a script of Briefy's in the server's place, which starts the server inside the worker's jail. Run on the CLI
// 2.1.357 against a stand-in model: its answer and its diagnostics reached the model, and a planted login did not.
//
// **The editor's process id stays out.** A server is told it and asks every 3 seconds whether that process lives; from
// inside the jail no process outside answers, and the TypeScript and Python servers quit at the first try. Told none, both
// ran on. So the script passes the first message on without it, and ends the server when the CLI closes its side.
import { quoted } from '../core/shell.js';
import { BE_BUN, codeOnRuntime, WITH_FOLDER } from '../core/runtime.js';
import type { Jail } from './jail.js';
import { jailScript } from './jail-prefix.js';

/** Starts a plugin's language server in a worker's jail: the command its CLI is given for it. */
export type ServerStart = (name: string, command: string, args: readonly string[]) => string;

const END_MS = 2000;
/** Runs outside the jail and reads the CLI's side alone; what the server says goes straight back. */
const RELAY = `const { spawn } = require('node:child_process');
const env = { ...process.env }; delete env.${BE_BUN};
const cwd = process.argv.pop();
const child = spawn(process.argv[1], process.argv.slice(2), { cwd, env, stdio: ['pipe', 'inherit', 'inherit'] });
child.on('error', () => process.exit(127));
child.on('exit', (code) => process.exit(code ?? 1));
child.stdin.on('error', () => {});
for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => child.kill(name));
process.stdin.on('end', () => setTimeout(() => child.kill('SIGKILL'), ${String(END_MS)}));
let held = Buffer.alloc(0);
const first = (chunk) => {
  held = Buffer.concat([held, chunk]);
  const head = held.indexOf('\\r\\n\\r\\n');
  if (head < 0) return;
  const start = head + 4, end = start + Number(/content-length: *(\\d+)/i.exec(held.subarray(0, head).toString())?.[1] ?? 0);
  if (held.length < end) return;
  process.stdin.off('data', first);
  let body = held.subarray(start, end);
  try { const said = JSON.parse(body.toString()); if (said.params) said.params.processId = null; body = Buffer.from(JSON.stringify(said)); } catch {}
  child.stdin.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body, held.subarray(end)]));
  process.stdin.pipe(child.stdin);
};
process.stdin.on('data', first);`;

/** Each server's script is the worker's own, named by its place among them. `first`: the lines an open worker's run ahead of
 *  it (`terminal-env.ts openFirst`). */
export const serversStartIn = (jail: Jail, who: string, first?: string): ServerStart => {
  let made = 0;
  return (name, command, args) => {
    const { file, args: inside } = jail.wrap(command, args);
    made += 1;
    return jailScript(`${who}-language-${String(made)}`, codeOnRuntime(RELAY, [file, ...inside]), WITH_FOLDER, { first, env: { [BE_BUN]: '1' }, note: `The language server ${quoted(name).replaceAll('\n', ' ')} of a plugin, in Briefy's sandbox.` });
  };
};
