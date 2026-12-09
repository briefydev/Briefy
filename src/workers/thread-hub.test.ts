// A question for a thread under a time limit (`thread-hub.ts askThread`, scale step 1 — design §4.3: "time out long
// ones and log them"): one the thread never answers is answered with the limit's words, said once in the log, and its
// seat let go, so a late answer reaches nobody and a thread nobody else asks is stopped.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Ear, Hub } from './thread-hub.js';
import { createCancellation } from '../core/abort.js';

type From = { readonly k: number; readonly said: string };

// Model the unresolved binding reported by CI while the process runner's imports are loading.
const loading = vi.hoisted(() => ({ ready: false }));
vi.mock('./thread-hub.js', async (load) => {
  const real = await load<typeof import('./thread-hub.js')>();
  return { ...real, get threadHub() { return loading.ready ? real.threadHub : undefined; } };
});

it('runs a process after being imported while the thread hub is still loading', async () => {
  const { execOff } = await import('./spawn-off.js');
  loading.ready = true;
  const scope = createCancellation();
  expect(await scope.run(() => execOff('git', ['hash-object', '--stdin'], { input: 'hello\n' }))).toEqual({
    stdout: 'ce013625030ba8dba906f756967f9e9ca394464a\n',
    stderr: '',
  });
  await scope.drain();
});

/** A hub whose thread hears every question and answers none until told to. */
const silentHub = (): { readonly hub: Hub<number, Ear<From>>; readonly ears: Map<number, Ear<From>>; readonly left: number[] } => {
  const ears = new Map<number, Ear<From>>();
  const left: number[] = [];
  let next = 0;
  const hub: Hub<number, Ear<From>> = {
    join: (ear) => {
      next += 1;
      const k = next;
      ears.set(k, ear);
      return { k, send: () => undefined, leave: () => { ears.delete(k); left.push(k); return Promise.resolve(); } };
    },
    ears: () => ears,
    post: () => undefined,
    stop: () => Promise.resolve(),
  };
  return { hub, ears, left };
};

describe('thread hub module loading', () => {
  it('exports threadHub when loaded first in a fresh module graph', async () => {
    vi.resetModules();
    const { threadHub } = await import('./thread-hub.js');
    expect(typeof threadHub).toBe('function');
  });
});

describe('a question past its time limit', () => {
  let askThread: typeof import('./thread-hub.js').askThread;
  beforeAll(async () => {
    askThread = (await import('./thread-hub.js')).askThread;
  });

  it('is answered with why, said once in the log, and lets its seat go: a late answer reaches nobody', async () => {
    const { hub, ears, left } = silentHub();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const answer = await askThread(hub, (k) => k, { ms: 1, said: 'the job ran past its limit' });
    const lines = stderr.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('the job ran past its limit'));
    stderr.mockRestore();
    expect(answer).toEqual({ ok: false, error: 'the job ran past its limit' });
    expect(lines).toHaveLength(1);
    expect(left).toEqual([1]);
    expect(ears.size).toBe(0);
  });

  it('is answered as soon as the thread answers, and lets its seat go once', async () => {
    const { hub, ears, left } = silentHub();
    const asked = askThread(hub, (k) => k, { ms: 60_000, said: 'never said' });
    ears.get(1)?.heard({ k: 1, said: 'done' });
    expect(await asked).toEqual({ ok: true, value: { k: 1, said: 'done' } });
    expect(left).toEqual([1]);
  });
});
