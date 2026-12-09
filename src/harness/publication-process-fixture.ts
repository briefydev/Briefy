// Child runtimes share only the durable store and the parent's simulated PR service.
import { expect } from 'vitest';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { PublicationWorld } from './crash-point-fixture.js';
import type { Gh } from './gh.js';

const program = `
import { openStore } from ${JSON.stringify(new URL('../memory/store.ts', import.meta.url).href)};
import { createBus } from ${JSON.stringify(new URL('../core/events.ts', import.meta.url).href)};
import { prTask } from ${JSON.stringify(new URL('./pr-open.ts', import.meta.url).href)};
import { readPublication } from ${JSON.stringify(new URL('./pr-publication.ts', import.meta.url).href)};
const [path, repo, id] = process.argv.slice(1);
const opened = openStore(path);
if (!opened.ok) throw opened.error;
const store = opened.value, pending = new Map();
let key = 0;
const gh = (cwd, args) => new Promise((resolve) => {
  pending.set(++key, resolve);
  process.send({ type: 'gh', key, cwd, args });
});
process.on('message', (message) => {
  if (message.type === 'reply') {
    const resolve = pending.get(message.key);
    if (!resolve) throw new Error('unknown service reply');
    pending.delete(message.key); resolve(message.result); return;
  }
  if (message.type !== 'start') throw new Error('unexpected publication message');
  void prTask({ store, bus: createBus(), gh }, repo, id).then((result) => {
    store.close();
    process.send({ type: 'result', pid: process.pid, ok: result.ok, said: result.ok ? result.value : result.error }, () => process.disconnect());
  }).catch((cause) => { store.close(); console.error(cause); process.exit(1); });
});
const intent = readPublication(store, repo, id);
if (!intent.ok || intent.value === null) throw new Error('missing shared publication');
process.send({ type: 'ready', pid: process.pid, id: intent.value.id, sha: intent.value.sha, state: intent.value.state });
`;
const messageShape = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), pid: z.number(), id: z.string(), sha: z.string(), state: z.string() }),
  z.object({ type: z.literal('gh'), key: z.number(), cwd: z.string(), args: z.array(z.string()) }),
  z.object({ type: z.literal('result'), pid: z.number(), ok: z.boolean(), said: z.string() }),
]);
type Message = z.infer<typeof messageShape>;
type Ready = Extract<Message, { type: 'ready' }>;
type Finished = Extract<Message, { type: 'result' }>;

const publisher = (w: PublicationWorld, gh: Gh): {
  readonly ready: Promise<Ready>; readonly finished: Promise<Finished>;
  readonly start: () => void; readonly close: () => Promise<void>;
} => {
  const ready = Promise.withResolvers<Ready>(), finished = Promise.withResolvers<Finished>(), closed = Promise.withResolvers<undefined>();
  const child = spawn(process.execPath, ['-e', program, w.path, w.repo, w.id], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let result: Finished | null = null, stderr = '';
  void ready.promise.catch(() => undefined); void finished.promise.catch(() => undefined);
  const fail = (cause: Error): void => { ready.reject(cause); finished.reject(cause); };
  const send = (message: object): void => { child.send(message, (cause) => { if (cause) fail(cause); }); };
  const receive = async (message: unknown): Promise<void> => {
    const checked = messageShape.parse(message);
    if (checked.type === 'ready') ready.resolve(checked);
    else if (checked.type === 'result') result = checked;
    else send({ type: 'reply', key: checked.key, result: await gh(checked.cwd, checked.args) });
  };
  child.on('message', (message) => { void receive(message).catch(fail); });
  child.on('error', fail);
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  child.once('close', (code, signal) => {
    if (code === 0 && result !== null) finished.resolve(result);
    else fail(new Error(`publication child exited ${String(code)}/${String(signal)}: ${stderr}`));
    closed.resolve(undefined);
  });
  return {
    ready: ready.promise, finished: finished.promise,
    start: (): void => { send({ type: 'start' }); },
    close: async (): Promise<void> => { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed.promise; },
  };
};


/** Each runtime opens the same recorded state before either is released; cleanup awaits both exits. */
export const withPublishers = async (w: PublicationWorld, gh: Gh, check: (at: {
  readonly ready: readonly Ready[]; readonly results: readonly Finished[];
}) => Promise<void>): Promise<void> => {
  const children = [publisher(w, gh), publisher(w, gh)];
  try {
    const ready = await Promise.all(children.map((child) => child.ready));
    expect(new Set(ready.map((child) => child.pid)).size).toBe(children.length);
    expect(ready.map((child) => child.pid)).not.toContain(process.pid);
    const [first, second] = ready;
    if (first === undefined || second === undefined) throw new Error('missing publisher handshake');
    expect({ id: first.id, sha: first.sha, state: first.state }).toEqual({ id: second.id, sha: second.sha, state: second.state });
    for (const child of children) child.start();
    await check({ ready, results: await Promise.all(children.map((child) => child.finished)) });
  } finally { await Promise.all(children.map((child) => child.close())); }
};
