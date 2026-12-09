// The watch on the Durable Object (relay cost, 2026-10-04): the object runs the same core as `briefy relay`, so a
// phone's stream says `watch on` down the daemon's socket and its snapshot waits for the replay; and a socket the
// runtime says went is gone from the core, so a phone that opens then is not held for a replay nobody will send.
// Run on an object woken from hibernation with the daemon's socket still open — the way a hosted relay meets most.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RELAY_WIRE, daemonDown, tokenHash, type DaemonDown, type SealedEvent } from '../core/relay.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchesOf } from './relay-fixture.js';
import worker, { RelayDaemon } from './relay-worker.js';

type Socket = ConstructorParameters<typeof RelayDaemon>[0] extends { readonly getWebSockets: (tag: string) => readonly (infer S)[] } ? S : never;

beforeAll(() => {
  // The runtime's ping and pong pair: the object only hands it back to the runtime, so any constructor stands in.
  Object.assign(globalThis, { WebSocketRequestResponsePair: Array });
});
afterAll(() => {
  Reflect.deleteProperty(globalThis, 'WebSocketRequestResponsePair');
});

const PHONE_KEY = 'k';
const here = dirname(fileURLToPath(import.meta.url));
const ev = (seq: number): SealedEvent => ({ seq, box: `box${String(seq)}` });

/** An object holding a claim, with the daemon's socket open, and what was said down that socket. */
const wokenObject = async (): Promise<{ readonly object: RelayDaemon; readonly socket: Socket; readonly down: DaemonDown[] }> => {
  const down: DaemonDown[] = [];
  const socket: Socket = {
    send: (message) => {
      down.push(daemonDown.parse(JSON.parse(message)));
    },
    close: () => undefined,
  };
  const claim = { daemon: await tokenHash('d'), phone: await tokenHash(PHONE_KEY) };
  const object = new RelayDaemon({
    storage: { get: () => Promise.resolve(claim), put: () => Promise.resolve(), delete: () => Promise.resolve(true) },
    acceptWebSocket: () => undefined,
    getWebSockets: () => [socket],
    // The tags the daemon's socket was accepted with: its wire rides in one, so a woken object still knows it.
    getTags: () => ['daemon', 'wire:1'],
    setWebSocketAutoResponse: () => undefined,
    getWebSocketAutoResponseTimestamp: () => null,
  });
  return { object, socket, down };
};

/** A phone's stream on the object, and when its first message came. */
const openStream = async (object: RelayDaemon): Promise<{ readonly first: Promise<string>; readonly close: () => Promise<void> }> => {
  const r = await object.fetch(new Request(`https://relay.example/p/mac/stream?k=${PHONE_KEY}`));
  const reader = r.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (reader === undefined) throw new Error(`no stream: ${String(r.status)}`);
  const first = reader.read().then((chunk) => chunk.value ?? '');
  return { first, close: () => reader.cancel() };
};


describe('the watch on the Durable Object', () => {
  it('says `on` as a phone opens, writes the snapshot once the replay is in, and `off` as it closes', async () => {
    const { object, socket, down } = await wokenObject();
    const phone = await openStream(object);
    expect(watchesOf(down)).toEqual([true]);
    object.webSocketMessage(socket, JSON.stringify({ t: 'events', events: [ev(1), ev(2)] }));
    const first = await phone.first;
    expect(first).toMatch(/^event: snapshot\n/u);
    expect(first).toContain(JSON.stringify([ev(1), ev(2)]));
    // Woken from hibernation with no request in hand, the object read the daemon's wire from its socket's tag.
    expect(first).toContain(`"wire":{"relay":${String(RELAY_WIRE)},"daemon":1}`);
    expect(down[0]).toEqual({ t: 'hello', wire: RELAY_WIRE });
    await phone.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(watchesOf(down)).toEqual([true, false]);
  });

  it('forgets a socket the runtime says went: a phone that opens after is not held for a replay', async () => {
    const { object, socket, down } = await wokenObject();
    object.webSocketClose(socket);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const phone = await openStream(object);
      // No wait of RELAY.replayWaitMs is set: the snapshot comes with the clock stood still.
      expect(vi.getTimerCount()).toBe(0);
      expect(await phone.first).toMatch(/^event: snapshot\n/u);
      expect(watchesOf(down)).toEqual([]);
      await phone.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('erasing what the relay keeps of a Mac', () => {
  const asked = async (key: string | undefined, path: string, bearer: string, method = 'POST'): Promise<{ readonly status: number; readonly reached: readonly string[] }> => {
    const reached: string[] = [];
    const RELAY = {
      idFromName: (name: string) => name,
      get: (id: unknown) => ({
        fetch: (request: Request) => {
          reached.push(`${String(id)} ${new URL(request.url).pathname}`);
          return Promise.resolve(new Response('erased'));
        },
      }),
    };
    const request = new Request(`https://relay.example${path}`, { method, headers: { authorization: `Bearer ${bearer}` } });
    const r = await worker.fetch(request, { RELAY, ...(key === undefined ? {} : { ERASE_KEY: key }) });
    return { status: r.status, reached };
  };

  it('reaches the Mac’s object by the key alone; anyone else finds no such path', async () => {
    expect(await asked('secret', '/erase/a%2Fb', 'secret')).toEqual({ status: 200, reached: ['a/b /erase'] });
    const none = { status: 404, reached: [] };
    for (const [key, path, bearer, method] of [
      ['secret', '/erase/mac', 'secre', 'POST'], ['secret', '/erase/mac', '', 'POST'], ['secret', '/erase/mac', 'secret', 'GET'],
      ['secret', '/erase', 'secret', 'POST'], ['secret', '/erase/%E0', 'secret', 'POST'], ['', '/erase/mac', '', 'POST'], [undefined, '/erase/mac', 'undefined', 'POST'],
    ] as const) expect(await asked(key, path, bearer, method)).toEqual(none);
  });

  it('forgets the claim and the messages it held, and closes the daemon’s socket: the phone’s key opens nothing', async () => {
    const { object, socket } = await wokenObject();
    const close = vi.spyOn(socket, 'close');
    expect((await object.fetch(new Request('https://relay.example/erase', { method: 'POST' }))).status).toBe(200);
    expect(close).toHaveBeenCalledOnce();
    expect((await object.fetch(new Request(`https://relay.example/p/mac/stream?k=${PHONE_KEY}`))).status).toBe(401);
  });
});

// The hosted relay could not be deployed from 2026-10-15 to 10-23: the page's two card lines came from a module that
// reached the store, and `bun:sqlite` does not build for a Worker. Nothing ran the Worker's bundle, so no check saw it.
describe("the Worker's code", () => {
  it('imports only its own modules and zod: nothing that needs bun or node', () => {
    const outside = new Set<string>();
    const seen = new Set([join(here, 'relay-worker.ts')]);
    for (const file of seen) {
      for (const [, spec = ''] of readFileSync(file, 'utf8').matchAll(/^import (?!type )[^;]*? from '([^']+)'/gmu)) {
        if (spec.startsWith('.')) seen.add(join(dirname(file), spec.replace(/\.js$/u, '.ts')));
        else outside.add(spec);
      }
    }
    expect([...outside]).toEqual(['zod']);
  });
});
