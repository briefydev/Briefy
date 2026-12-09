// Drive a terminal program by hand, without tmux: the program runs on the same pseudo-terminal a worker gets
// (`workers/pty.ts`), its screen is read by the same interpreter the work pane reads (`core/vt.ts`), and a small
// holder keeps both alive between commands so a session can type, look, and type again.
//
//   npm run drive -- start  <name> [--cols 160] [--rows 48] -- <program> [args...]
//   npm run drive -- keys   <name> <key|text>...     Enter Esc Tab BTab BSpace Space Up Down Left Right Home End
//                                                     PageUp PageDown Delete, C-x (ctrl), M-x (alt); else literal
//   npm run drive -- screen <name>                   the screen as text, trailing blanks cut, then the cursor
//   npm run drive -- wait   <name> <text> [--ms 10000]  until the screen shows <text>; exit 1 with the screen if not
//   npm run drive -- resize <name> <cols> <rows>
//   npm run drive -- stop   <name>
//
// The program runs in the folder you called from and inherits this shell's environment: set BRIEFY_HOME for a
// Briefy that must not meet your own daemon. Briefy itself, from any repo:
//   npm --prefix <briefy> run drive -- start b -- bun <briefy>/src/cli.ts
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderGrid } from '../src/core/cell.js';
import { talkingTerminal } from '../src/core/vt.js';
import { DARK_GROUND } from '../src/core/vt-talk.js';
import { unjailed } from '../src/workers/jail.js';
import { spawnPty } from '../src/workers/pty.js';

type Request =
  | { readonly op: 'keys'; readonly keys: readonly string[] }
  | { readonly op: 'screen' }
  | { readonly op: 'resize'; readonly cols: number; readonly rows: number }
  | { readonly op: 'stop' };

const NAMED: Readonly<Record<string, string>> = {
  Enter: '\r', Esc: '\u001b', Tab: '\t', BTab: '\u001b[Z', BSpace: '\u007f', Space: ' ',
  Up: '\u001b[A', Down: '\u001b[B', Right: '\u001b[C', Left: '\u001b[D', Home: '\u001b[H', End: '\u001b[F',
  PageUp: '\u001b[5~', PageDown: '\u001b[6~', Delete: '\u001b[3~',
};
const CTRL_MASK = 0x1f;
const READY_MS = 5000;
const POLL_MS = 100;

/** One key word as the bytes a terminal would send: a name, `C-x`, `M-x`, or the word itself, typed. */
const bytesOf = (key: string): string => {
  const named = NAMED[key];
  if (named !== undefined) return named;
  const chord = /^([CM])-(.+)$/u.exec(key);
  if (chord?.[1] === 'C' && chord[2]?.length === 1) return String.fromCharCode(chord[2].charCodeAt(0) & CTRL_MASK);
  if (chord?.[1] === 'M' && chord[2] !== undefined) return `\u001b${bytesOf(chord[2])}`;
  return key;
};

const socketOf = (name: string): string => join(tmpdir(), `briefy-drive-${name}.sock`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The holder: the program on its own pty, its screen kept, one JSON request per connection. */
const serve = (name: string, cols: number, rows: number, argv: readonly string[]): void => {
  const [file, ...args] = argv;
  if (file === undefined) throw new Error('no program');
  // It answers what the program asks, as the developer's own terminal does: a drive of a terminal that never
  // answered was a drive no developer would ever see (task row 7).
  const { term, answerInto } = talkingTerminal({ cols, rows }, DARK_GROUND);
  let exited: string | null = null;
  const pty = spawnPty({
    file, args, cwd: process.env['INIT_CWD'] ?? process.cwd(), env: process.env as Record<string, string>, jail: unjailed(), size: { cols, rows },
    onData: (bytes) => { term.write(bytes); },
    onExit: (code, said) => { exited = `exited ${String(code)}${said === '' ? '' : `: ${said}`}`; },
  });
  if (!pty.ok) throw new Error(pty.error);
  answerInto(pty.value.write);
  const path = socketOf(name);
  rmSync(path, { force: true });
  const server = createServer((sock: Socket) => {
    let text = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      text += chunk;
      if (!text.endsWith('\n')) return;
      const req = JSON.parse(text) as Request;
      if (req.op === 'keys') for (const key of req.keys) pty.value.write(bytesOf(key));
      if (req.op === 'resize') {
        term.resize({ cols: req.cols, rows: req.rows });
        pty.value.resize({ cols: req.cols, rows: req.rows });
      }
      const lines = renderGrid(term.grid()).map((l) => l.trimEnd());
      const cur = term.cursor();
      const tail = `-- cursor ${String(cur.row)}:${String(cur.col)}${cur.visible ? '' : ' hidden'}${exited === null ? '' : ` · ${exited}`}`;
      sock.end(req.op === 'screen' ? `${lines.join('\n')}\n${tail}\n` : 'ok\n');
      if (req.op === 'stop') void pty.value.kill().then(() => { server.close(); rmSync(path, { force: true }); process.exit(0); });
    });
  });
  server.listen(path);
};

const ask = (name: string, req: Request): Promise<string> =>
  new Promise((resolve, reject) => {
    const sock = createConnection(socketOf(name));
    let out = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => { out += chunk; });
    sock.on('end', () => { resolve(out); });
    sock.on('error', (e) => { reject(new Error(`no drive named ${name}: ${e.message}`)); });
    sock.write(`${JSON.stringify(req)}\n`);
  });

const flag = (args: readonly string[], name: string, fallback: number): number => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : Number(args[at + 1]);
};

/** A holder started in the background, ready once its socket answers. */
const start = async (name: string, rest: readonly string[]): Promise<void> => {
  const dash = rest.indexOf('--');
  if (dash < 0) throw new Error('start <name> [--cols N] [--rows N] -- <program> [args...]');
  const opts = rest.slice(0, dash);
  const cols = flag(opts, '--cols', 160);
  const rows = flag(opts, '--rows', 48);
  const child = spawn(process.execPath, [...process.execArgv, import.meta.filename, 'serve', name, String(cols), String(rows), ...rest.slice(dash + 1)], { detached: true, stdio: 'ignore' });
  child.unref();
  const until = Date.now() + READY_MS;
  while (Date.now() < until) {
    if (await ask(name, { op: 'screen' }).then(() => true, () => false)) return;
    await sleep(POLL_MS);
  }
  throw new Error(`drive ${name} did not come up in ${String(READY_MS)} ms`);
};

const wait = async (name: string, text: string, ms: number): Promise<void> => {
  const until = Date.now() + ms;
  let screen = '';
  while (Date.now() < until) {
    screen = await ask(name, { op: 'screen' });
    if (screen.includes(text)) return;
    await sleep(POLL_MS);
  }
  process.stdout.write(screen);
  throw new Error(`"${text}" not on screen after ${String(ms)} ms`);
};

const [cmd, name, ...rest] = process.argv.slice(2);
if (cmd === undefined || name === undefined) throw new Error('usage: drive.mts start|keys|screen|wait|resize|stop <name> ...');
switch (cmd) {
  case 'serve': serve(name, Number(rest[0]), Number(rest[1]), rest.slice(2)); break;
  case 'start': await start(name, rest); break;
  case 'keys': await ask(name, { op: 'keys', keys: rest }); break;
  case 'screen': process.stdout.write(await ask(name, { op: 'screen' })); break;
  case 'wait': await wait(name, rest[0] ?? '', flag(rest, '--ms', 10_000)); break;
  case 'resize': await ask(name, { op: 'resize', cols: Number(rest[0]), rows: Number(rest[1]) }); break;
  case 'stop': await ask(name, { op: 'stop' }); break;
  default: throw new Error(`unknown command ${cmd}`);
}
