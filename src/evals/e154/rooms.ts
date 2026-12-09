// E154's rooms, in a process of its own (rooms P1a, task row 15): Briefy's own pty worker opened one room at a time,
// each over a program that fills its pane and the scrollback a pane keeps, so the eval can weigh this process with
// none, one and more rooms open. No vendor runs in them, so the gate needs no login (R22).
//
//   rooms.ts <dir>      says `ready <runtime>`; each `open` line opens one more room and says `open <n>` once that
//                       room holds its full screen and every row of scrollback; SIGTERM closes them all.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { WORKER } from '../../core/budgets.js';
import { createBus } from '../../core/events.js';
import { runtimeName } from '../../core/runtime.js';
import { sleep } from '../../core/time.js';
import type { Worker } from '../../workers/adapter.js';
import { programSource, ROOM } from '../e155/program.js';
import { roomWorker } from '../room-worker.js';

/** The arguments after the runtime and this script's own path. */
const OWN_ARGS = 2;
const LOOK_MS = 50;
const [dir = ''] = process.argv.slice(OWN_ARGS);
const program = join(dir, 'program.cjs');
writeFileSync(program, programSource('idle'));
const bus = createBus();
const rooms: Worker[] = [];

/** One more room, at the pane's size the research measured, held until it has read all its program wrote. */
const open = async (): Promise<void> => {
  const n = rooms.length + 1;
  const cwd = join(dir, `room-${String(n)}`);
  mkdirSync(cwd, { recursive: true });
  const worker = roomWorker({ id: `e154-room-${String(n)}`, program, cwd, bus });
  rooms.push(worker);
  worker.screen.resize(ROOM);
  for (;;) {
    const view = await worker.screen.view();
    if (view.ok && view.value.retired >= WORKER.scrollbackRows) break;
    await sleep(LOOK_MS);
  }
  process.stdout.write(`open ${String(n)}\n`);
};

let opening = Promise.resolve();
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === 'open') opening = opening.then(open);
});
process.on('SIGTERM', () => {
  void Promise.all(rooms.map((r) => r.close())).then(() => process.exit(0));
});
process.stdout.write(`ready ${runtimeName()}\n`);
