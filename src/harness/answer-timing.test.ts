// The daemon's answer regression (S17, the owner's 2026-10-16 target): the calls every attach and every switch
// waits on, each answered with bounded work — the span `serve.ts timed` logs as a slow rpc, the handler from its call
// to its answer, here run straight off the router so it holds inside a jail as well as on the host. A real daemon on
// a fresh git repo, an in-memory store and no workers. **Weighed in processes, never in milliseconds** (rule 3): what
// makes a handler slow is a process it starts and waits on, and a count of them is the same on every machine at any
// load, where a clock read under a full suite timed the machine.
import { describe, expect, it, vi } from 'vitest';
import { ChildProcess, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { router } from './serve.js';
import { standUp } from '../evals/daemon-fixture.js';
import { attachedResult } from '../core/rpc.js';
import { repoKey } from '../core/same-path.js';
import { onPath } from '../providers/cli-bins.js';

/** Every process the daemon starts: the async ones through `ChildProcess.spawn`, the sync ones through the module. */
const started = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  const counted =
    (f: (...args: never[]) => unknown) =>
    (...args: never[]): unknown => {
      started.count += 1;
      return f(...args);
    };
  return { ...real, execFileSync: counted(real.execFileSync), execSync: counted(real.execSync), spawnSync: counted(real.spawnSync) };
});

/** Count `ChildProcess`'s own spawn, which every async start goes through and the types leave out; put it back after. */
const countingSpawns = (): (() => void) => {
  const original: unknown = Reflect.get(ChildProcess.prototype, 'spawn');
  if (typeof original !== 'function') throw new Error('no ChildProcess spawn to count');
  const put = (value: unknown): boolean => Reflect.defineProperty(ChildProcess.prototype, 'spawn', { value, writable: true, configurable: true });
  put(function (this: unknown, ...args: unknown[]): unknown {
    started.count += 1;
    const child: unknown = Reflect.apply(original, this, args);
    return child;
  });
  return () => put(original);
};

const SAMPLES = 5;
/** What a client asks for on every attach and every switch, beside the attach itself. */
const ASKED = ['status', 'board.list', 'repo.state'] as const;

describe('the daemon answers', () => {
  it(`repo.attach, ${ASKED.join(', ')} each with the processes it starts bounded`, async () => {
    const cwd = repoKey(mkdtempSync(join(tmpdir(), 'briefy-answer-timing-')));
    execFileSync('git', ['init', '-q', cwd]);
    // The machine this states: git and no vendor CLI, whose login checks would start behind the attach.
    const git = onPath('git');
    if (git === null) throw new Error('no git on the PATH');
    const bin = mkdtempSync(join(tmpdir(), 'briefy-answer-path-'));
    symlinkSync(git, join(bin, 'git'));
    vi.stubEnv('PATH', bin);
    const restore = countingSpawns();
    const stood = await standUp(cwd);
    try {
      const { route } = router(stood.repos);
      /** One call as the wire runs it, and the processes it started; a refusal is the failure, said whole. */
      const counted = async (method: string, params: unknown): Promise<{ readonly processes: number; readonly value: unknown }> => {
        const handler = route(method, params);
        if (handler === null) throw new Error(`no handler for ${method}`);
        const before = started.count;
        const r = await handler(params);
        const processes = started.count - before;
        if (!r.ok) throw new Error(`${method}: ${r.error}`);
        return { processes, value: r.value };
      };
      const attached = await counted('repo.attach', { cwd });
      const params = { repo: attachedResult.parse(attached.value).folder };
      const most: Record<string, number> = { 'repo.attach': attached.processes };
      for (const method of ASKED) {
        for (let i = 0; i < SAMPLES; i += 1) most[method] = Math.max(most[method] ?? 0, (await counted(method, params)).processes);
      }
      // The attach asks git for the repo's root once; every call after answers from what the daemon holds.
      expect(most).toEqual({ 'repo.attach': 1, status: 0, 'board.list': 0, 'repo.state': 0 });
    } finally {
      restore();
      await stood.close();
      vi.unstubAllEnvs();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
