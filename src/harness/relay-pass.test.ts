// The pass (relay cost, 2026-10-04): with `PASS_KEY` set, the Worker lets a phone's request on to its object only with
// a pass signed by the key the relay trusts, for that daemon, not yet expired — and answers 402 before any object
// wakes. The shared vector is the contract the gateway signs to; a key made here covers what it does not.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PASS_NEEDED, PASS_PAGE, passCheck, passRefusal } from './relay-pass.js';
import { PASS_VECTOR } from './relay-fixture.js';
import worker, { type RelayEnv } from './relay-worker.js';

const b64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');

/** A key of this test's own, and a pass it signs over any payload. */
const signer = async (): Promise<{ readonly spki: string; readonly pass: (payload: unknown) => Promise<string> }> => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = b64url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)));
  return {
    spki,
    pass: async (payload) => {
      const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(body)));
      return `${body}.${b64url(sig)}`;
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a pass, checked', () => {
  it('takes the vector\'s valid pass for its daemon, and refuses the expired one and another daemon\'s', async () => {
    const check = passCheck(PASS_VECTOR.key);
    expect(await check(PASS_VECTOR.valid, PASS_VECTOR.daemon)).toBe(true);
    expect(await check(PASS_VECTOR.expired, PASS_VECTOR.daemon)).toBe(false);
    expect(await check(PASS_VECTOR.otherDaemon, PASS_VECTOR.daemon)).toBe(false);
    expect(await check(PASS_VECTOR.valid, 'other-daemon')).toBe(false);
  });

  it('refuses a pass changed on the way, another key\'s, another version\'s, and what is no pass at all', async () => {
    const check = passCheck(PASS_VECTOR.key);
    const [payload = '', sig = ''] = PASS_VECTOR.valid.split('.');
    const forged = b64url(new TextEncoder().encode(JSON.stringify({ v: 1, d: PASS_VECTOR.daemon, exp: 4_102_444_800_001 })));
    const mine = await signer();
    for (const pass of [`${forged}.${sig}`, `${payload}.${sig.slice(0, -2)}AA`, await mine.pass({ v: 1, d: PASS_VECTOR.daemon, exp: Date.now() + 60_000 }), '', 'x', `${payload}.`, `${PASS_VECTOR.valid}.x`, '%%%.%%%']) {
      expect(await check(pass, PASS_VECTOR.daemon), pass).toBe(false);
    }
    const own = passCheck(mine.spki);
    expect(await own(await mine.pass({ v: 2, d: PASS_VECTOR.daemon, exp: Date.now() + 60_000 }), PASS_VECTOR.daemon)).toBe(false);
    expect(await own(await mine.pass({ v: 1, d: PASS_VECTOR.daemon, exp: Date.now() + 60_000 }), PASS_VECTOR.daemon)).toBe(true);
  });

  it('keeps a pass it verified, read from memory, only until its exp', async () => {
    const mine = await signer();
    let now = 1_000;
    const check = passCheck(mine.spki, () => now);
    const pass = await mine.pass({ v: 1, d: 'mac', exp: 2_000 });
    const verify = vi.spyOn(crypto.subtle, 'verify');
    expect(await check(pass, 'mac')).toBe(true);
    expect(await check(pass, 'mac')).toBe(true);
    expect(verify).toHaveBeenCalledTimes(1);
    now = 2_000;
    expect(await check(pass, 'mac')).toBe(false);
  });

  it('refuses every pass under a key that does not import, and leaves no rejection unread when no pass came', async () => {
    expect(await passCheck('not-a-key')(PASS_VECTOR.valid, PASS_VECTOR.daemon)).toBe(false);
    expect(await passRefusal('not-a-key', PASS_VECTOR.daemon, 'stream', null)).toBe(PASS_NEEDED);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

/** The Worker over objects that only answer "reached", and what each request came back as. */
const throughWorker = async (env: { readonly PASS_KEY?: string }, path: string, init: RequestInit = {}): Promise<{ readonly status: number; readonly body: string }> => {
  const relay: RelayEnv['RELAY'] = { idFromName: (name) => name, get: () => ({ fetch: () => Promise.resolve(new Response('reached')) }) };
  const r = await worker.fetch(new Request(`https://relay.example${path}`, init), { RELAY: relay, ...env });
  return { status: r.status, body: await r.text() };
};
const REACHED = { status: 200, body: 'reached' };
const withPass = (pass: string): RequestInit => ({ headers: { 'x-briefy-pass': pass } });

describe('the Worker with PASS_KEY set', () => {
  const env = { PASS_KEY: PASS_VECTOR.key };
  const id = PASS_VECTOR.daemon;

  it('answers a phone without a good pass 402 before its object is reached, and lets a good one on', async () => {
    const needed = { status: 402, body: PASS_NEEDED };
    expect(await throughWorker(env, `/p/${id}/stream?k=key`)).toEqual(needed);
    expect(await throughWorker(env, `/p/${id}/call`, { method: 'POST', ...withPass(PASS_VECTOR.expired) })).toEqual(needed);
    expect(await throughWorker(env, `/p/${id}/stream`, withPass(PASS_VECTOR.otherDaemon))).toEqual(needed);
    expect(await throughWorker(env, `/p/${id}/stream`, withPass(PASS_VECTOR.valid))).toEqual(REACHED);
    expect(await throughWorker(env, `/p/${id}/call`, { method: 'POST', ...withPass(PASS_VECTOR.valid) })).toEqual(REACHED);
  });

  it('answers the page 402 with where a browser can have it; the daemon\'s socket needs no pass', async () => {
    const page = await throughWorker(env, `/p/${id}?k=key`);
    expect(page).toEqual({ status: 402, body: PASS_PAGE });
    expect(page.body).toContain('briefy relay');
    expect(page.body).toContain('relay/README.md');
    expect(await throughWorker(env, `/d/${id}/socket`)).toEqual(REACHED);
  });
});

describe('the Worker with no PASS_KEY', () => {
  it('checks nothing: a phone with no pass reaches its object, as on `briefy relay`', async () => {
    for (const path of [`/p/mac/stream`, `/p/mac`, `/d/mac/socket`]) expect(await throughWorker({}, path), path).toEqual(REACHED);
    expect(await throughWorker({ PASS_KEY: '' }, '/p/mac/stream')).toEqual(REACHED);
  });
});
