// A terminal opened on a worker's session holds what its calls started until its process goes — and it goes two ways:
// closed with Esc, or by the program inside it exiting on its own (P15, filed).
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSemaphore } from '../core/semaphore.js';
import { recording } from '../harness/fixture.js';
import type { Worker } from './adapter.js';
import { workerEnv } from './env.js';
import { blankScreen, rawSpawn, tempDir, until } from './fixture.js';
import { ptyWorker } from './pty-worker.js';
import { SCRIPTED } from '../evals/scripted.js';
import { createSubagents } from './subagents.js';
import { attachable } from './terminal-attach.js';
import { onHost } from './jail-fixture.js';

const REPO = '/repo/a';

/** A turn that says nothing: nothing here sends one. */
async function* silentTurn(): AsyncGenerator<never> {
  await Promise.resolve();
}

/** A worker's session with a terminal that can be opened on it, over a fleet of four, and the one terminal opened —
 *  whose program is told to exit by `exits`. */
const standing = async () => {
  const fleet = createSemaphore({ all: () => 4, here: () => 4 });
  await fleet.take('1', REPO);
  const { bus } = recording();
  const subagents = createSubagents({ repo: REPO, bus, fleet, fanOut: () => 3, ref: (workerId) => ({ workerId, taskId: '1', mode: 'implement' }) });
  const ended = (id: string): void => {
    subagents.ended('w-1', id);
  };
  const spawned = { ...rawSpawn({ cwd: REPO, onPermission: () => Promise.resolve('allow'), forbid: subagents.forbidFor('w-1', () => null) }), ended };
  const opened: { exits: (() => void)[]; forbid: (tool: string) => string | null } = { exits: [], forbid: () => null };
  const terminal = attachable(spawned, {
    session: () => 'session-1',
    open: (o): Worker => {
      opened.exits.push(o.onExit);
      opened.forbid = (tool) => o.forbid(tool, {});
      return { id: 'w-1', capability: SCRIPTED, send: () => silentTurn(), interrupt: () => Promise.resolve(), close: () => Promise.resolve(), screen: blankScreen() };
    },
  });
  expect(terminal.attach().ok).toBe(true);
  return { fleet, terminal, opened };
};

/** One sub-agent started in the terminal opened last — on a unit of its own — then `then`, and the units the fleet
 *  has taken after it: the task's own, and that sub-agent's while anything still holds it. */
const takenAfter = (s: Awaited<ReturnType<typeof standing>>, then: () => void): number => {
  expect(s.opened.forbid('Agent')).toBeNull();
  expect(s.fleet.state().taken).toBe(2);
  then();
  return s.fleet.state().taken;
};

describe('a terminal opened on a worker’s session', () => {
  it('keeps a failed close held without rejecting or opening a second terminal', async () => {
    const close = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('terminal process is still running'));
    const open = vi.fn((): Worker => ({ id: 'w', capability: SCRIPTED, send: silentTurn, interrupt: () => Promise.resolve(), close, screen: blankScreen() }));
    const terminal = attachable(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), { session: () => 'saved', open });
    expect(terminal.attach().ok).toBe(true);
    expect((await terminal.detach()).ok).toBe(false);
    expect(terminal.attach().ok).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    close.mockResolvedValue(undefined);
    expect((await terminal.detach()).ok).toBe(true);
    expect(terminal.attach().ok).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);
    await terminal.detach();
  });

  it('gives back its sub-agents’ units when its program exits by itself, before anyone detaches', async () => {
    const s = await standing();
    expect(takenAfter(s, () => s.opened.exits[0]?.())).toBe(1);
  });

  it('gives them back once, whichever of its exit and a detach comes first', async () => {
    const s = await standing();
    expect(s.opened.forbid('Agent')).toBeNull();
    await s.terminal.detach();
    s.opened.exits[0]?.();
    expect(s.fleet.state().taken).toBe(1);
  });

  it('ends only its own calls: a terminal closed and gone late does not end the next one’s', async () => {
    const s = await standing();
    await s.terminal.detach();
    expect(s.terminal.attach().ok).toBe(true);
    expect(takenAfter(s, () => s.opened.exits[0]?.())).toBe(2);
  });
});

describe('the program a terminal runs', () => {
  onHost('says when it has exited by itself, which is what ends the calls its terminal made', async () => {
    const dir = await tempDir();
    let gone = 0;
    const term = ptyWorker({
      ...rawSpawn({ cwd: dir, onPermission: () => Promise.resolve('allow') }),
      capability: { ...SCRIPTED, screen: 'pty' },
      file: '/bin/sh',
      args: ['-c', 'exit 0'],
      env: workerEnv(),
      factsDir: dir,
      reportPath: join(dir, 'report.json'),
      reporting: new Set<string>(),
      asksDeveloper: new Map<string, string>(),
      windowOf: () => null,
      dialFile: join(dir, 'dial'),
      dialLine: (profile) => profile,
      onExit: () => {
        gone += 1;
      },
    });
    expect(await until(() => gone === 1, 8000)).toBe(true);
    await term.close();
  });
});
