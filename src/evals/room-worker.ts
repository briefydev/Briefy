// A room with no vendor in it (rooms P1a): Briefy's own pty worker — the jail, Bun's pty, the terminals'
// thread, the frame tick — over a program an eval wrote, so a gate on a room needs no login (R22). E155 times a key
// through one; E154 weighs what each one holds.
import { join } from 'node:path';
import type { EventBus } from '../core/events.js';
import type { Worker, WorkerScreen } from '../workers/adapter.js';
import { workerEnv } from '../workers/env.js';
import { jailedAt } from '../workers/fixture.js';
import { ptyWorker } from '../workers/pty-worker.js';
import { spawnBase } from './kit.js';
import { SCRIPTED } from './scripted.js';

export const roomWorker = (o: { readonly id: string; readonly program: string; readonly cwd: string; readonly bus: EventBus }): Worker & { readonly screen: WorkerScreen } => {
  const worker = ptyWorker({
    workerId: o.id,
    cwd: o.cwd,
    mode: 'implement',
    ...spawnBase({ bus: o.bus, jail: jailedAt(o.cwd), vendorHome: null }),
    dialFile: join(o.cwd, 'dial'),
    dialLine: (p: string): string => p,
    capability: { ...SCRIPTED, screen: 'pty' },
    file: process.execPath,
    args: [o.program],
    env: { ...workerEnv(), TERM: 'xterm-256color' },
    factsDir: o.cwd,
    reporting: new Set<string>(),
    asksDeveloper: new Map(),
    reportPath: join(o.cwd, 'report.json'),
    windowOf: () => null,
  });
  const { screen } = worker;
  if (screen === undefined) throw new Error('a pty worker with no screen');
  return { ...worker, screen };
};
