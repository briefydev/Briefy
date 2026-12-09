// E155's daemon half, in a process of its own (rooms P1a, task row 1): Briefy's own pty worker — the jail, the
// Bun's pty, the interpreter, the frame tick — behind Briefy's own `serve` and `fanOut` on a unix socket,
// answering `task.keys`, `task.frame` and `task.resize` exactly as the daemon does. What runs in the terminal is
// the echo program `run.ts` wrote (`program.ts`): a room with no vendor in it, so the gate needs no login (R22).
//
//   room.ts <socket> <program> <cwd>      prints `ready` once the socket listens; SIGTERM closes it all.
import { rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { createBus } from '../../core/events.js';
import { ok } from '../../core/result.js';
import { frameParams, keysParams, resizeParams } from '../../core/rpc.js';
import { screenControls } from '../../harness/screen.js';
import type { Handler } from '../../harness/handlers.js';
import { fanOut, serve, type Route, type Wire } from '../../harness/serve.js';
import { roomWorker } from '../room-worker.js';
import { ROOM, TASK } from './program.js';

/** The arguments after the runtime and this script's own path. */
const OWN_ARGS = 2;
const [socketPath = '', program = '', cwd = ''] = process.argv.slice(OWN_ARGS);
const bus = createBus();
const worker = roomWorker({ id: 'e155-room', program, cwd, bus });
const { screen } = worker;
const controls = screenControls(() => ok(screen), 'no room');
/** Only the calls a room's pane makes, answered by the controls the daemon answers them with. */
const HANDLERS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  ['task.keys', (params) => {
    const p = keysParams.parse(params);
    return Promise.resolve(controls.keys(p.taskId, p.bytes));
  }],
  ['task.frame', (params) => {
    const p = frameParams.parse(params);
    return controls.frame(p.taskId, p.since);
  }],
  ['task.resize', (params) => {
    const p = resizeParams.parse(params);
    return Promise.resolve(controls.resize(p.taskId, { cols: p.cols, rows: p.rows }));
  }],
]);
const route: Route = (method) => HANDLERS.get(method) ?? null;
const clients = new Map<Socket, Wire>();
bus.subscribe((e) => {
  fanOut(clients, e);
});
rmSync(socketPath, { force: true });
const server = createServer((socket) => {
  const wire = { repo: '' };
  clients.set(socket, wire);
  socket.on('close', () => clients.delete(socket));
  serve(socket, route, wire);
});
/** Ready once the terminal has the pane's size: the program is told it at its first output (`pty.ts resize`). */
server.listen(socketPath, () => {
  if (!screen.resize(ROOM)) throw new Error('the room’s terminal took no size');
  process.stdout.write(`ready ${TASK}\n`);
});
process.on('SIGTERM', () => {
  server.close();
  void worker.close().then(() => process.exit(0));
});
