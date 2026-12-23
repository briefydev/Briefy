// A room's login, masked (rooms P3, task row 6): the room's calls carry a placeholder, and the forwarder carries them on
// with the real token in its place — to a stand-in for the vendor here. A call with no placeholder of a room's, or one
// a closed room held, is refused; so is one to a path its login is not for, and every call of a room whose login was
// revoked. Each room's calls are counted on its lease, by path, never a value (keyless rooms, task row 26).
import { createServer, request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createLoginMask, everyLease, revokeLeases } from './egress-link.js';
import { anthropicKeyForwarder, oneHostDoor, type Masked, type Paths } from './login-mask.js';
import { callThrough, endingsThrough, HONEST_ENDINGS, maskedRoom, portOf, renewingLogin, vendorStandIn } from './mask-fixture.js';
import { onHost } from './jail-fixture.js';

const REAL = 'the-real-token';

const upstream = vendorStandIn;

/** A call through the forwarder, as the room's CLI makes one: `mask-fixture.ts callThrough`. */
const call = (m: Masked, bearer: string, path = '/v1/messages'): ReturnType<typeof callThrough> => callThrough(m, bearer, path);

/** A room masked before a stand-in for the vendor, its forwarder listening: held by `who`, its login's paths `paths`. */
const maskedBefore = async (who = 'w-1', paths?: Paths): Promise<{ readonly api: Awaited<ReturnType<typeof upstream>>; readonly m: Masked }> => {
  const api = await upstream();
  return { api, m: await maskedRoom({ upstream: { host: '127.0.0.1', port: api.port, secure: false }, ...(paths === undefined ? {} : { paths }) }, REAL, { who, source: 'a test' }) };
};

/** Each of `paths` called with the room's placeholder: the statuses. */
const statuses = async (m: Masked, paths: readonly string[]): Promise<readonly number[]> => {
  const out: number[] = [];
  for (const path of paths) out.push((await call(m, m.placeholder, path)).status);
  return out;
};

describe('a masked login', () => {
  onHost('carries a room’s call on with the real token in the placeholder’s place', async () => {
    const { api, m } = await maskedBefore();
    expect(m.placeholder).not.toContain(REAL);
    expect(await call(m, m.placeholder)).toEqual({ status: 200, body: 'answered' });
    expect(api.seen).toEqual([`Bearer ${REAL}`]);
  });

  onHost('refuses a call with no placeholder of a room’s, and one a closed room held', async () => {
    const { api, m } = await maskedBefore();
    expect((await call(m, 'someone-else')).status).toBe(403);
    m.forget();
    expect((await call(m, m.placeholder)).status).toBe(403);
    expect(api.seen).toEqual([]);
  });

  it('masks nothing before it listens: the room runs on its login as it did', () => {
    expect(createLoginMask(anthropicKeyForwarder()).mask(() => Promise.resolve(REAL), { who: 'w-1', source: 'a test' })).toBeNull();
  });

  onHost('refuses a path its login is not for — however the path is dressed — and keeps the lease by path, never a value', async () => {
    const { api, m } = await maskedBefore('w-paths', { deny: ['/api/oauth/'] });
    const minting = ['/api/oauth/claude_cli/create_api_key', '/v1/../api/oauth/claude_cli/create_api_key', '/v1/%2e%2e/api/oauth/x', '/v1%2Fapi/oauth/x'];
    expect(await statuses(m, ['/v1/messages?beta=true', ...minting])).toEqual([200, 403, 403, 403, 403]);
    expect(api.seen).toEqual([`Bearer ${REAL}`]);
    const lease = everyLease().find((l) => l.who === 'w-paths');
    // The escaped two are refused before any placeholder is looked for; the dot-segment one is the minting path.
    expect(lease).toMatchObject({ source: 'a test', host: '127.0.0.1', calls: 3, blocked: 2, paths: [['POST /v1/messages', 1]], refused: ['POST /api/oauth/claude_cli/create_api_key', 'POST /api/oauth/claude_cli/create_api_key'] });
    expect(JSON.stringify(everyLease())).not.toContain(REAL);
    expect(JSON.stringify(everyLease())).not.toContain(m.placeholder);
  });

  onHost('refuses a call whose path does not parse, and carries the next call', async () => {
    const { api, m } = await maskedBefore('w-unparsed', { deny: ['/api/oauth/'] });
    expect(await statuses(m, ['//[', '/v1/messages'])).toEqual([403, 200]);
    expect(api.seen).toEqual([`Bearer ${REAL}`]);
  });

  onHost('closes a call it fails on itself, says so once without the failure’s words, and carries the next call', async () => {
    const api = await upstream();
    const said: string[] = [];
    const masks = createLoginMask({ upstream: { host: '127.0.0.1', port: api.port, secure: false }, witness: (c) => { said.push(c.outcome); } });
    await masks.ready();
    // A token no header can carry: the onward request throws inside the forwarder.
    const [broken, sound] = [masks.mask(() => Promise.resolve('two\nlines'), { who: 'w-broken', source: 'a test' }), masks.mask(() => Promise.resolve(REAL), { who: 'w-sound', source: 'a test' })];
    if (broken === null || sound === null) throw new Error('the forwarder is not listening');
    const ended = await new Promise<string>((resolve) => {
      const at = new URL(broken.url);
      const req = request({ host: at.hostname, port: at.port, path: '/v1/messages', method: 'POST', headers: { authorization: `Bearer ${broken.placeholder}` } }, (res) => { resolve(`answered ${String(res.statusCode)}`); });
      req.once('error', () => { resolve('closed'); });
      req.end('{}');
    });
    expect(ended).toBe('closed');
    expect(said).toEqual([expect.stringMatching(/^closed, the forwarder failed on it \([\w ]+\)$/u)]);
    expect((await call(sound, sound.placeholder)).status).toBe(200);
    expect(api.seen).toEqual([`Bearer ${REAL}`]);
  });

  onHost('ends its answer as the vendor ended it: cut where it was cut, whole where it was whole', async () => {
    expect(await endingsThrough(async (port) => {
      const m = await maskedRoom({ upstream: { host: '127.0.0.1', port, secure: false } }, REAL);
      return { port: new URL(m.url).port, path: '/v1/messages', headers: { authorization: `Bearer ${m.placeholder}` } };
    })).toEqual(HONEST_ENDINGS);
  });

  onHost('takes only the calls an allow list names', async () => {
    const { m } = await maskedBefore('w-allow', { allow: ['/aiserver.v1.', '/agent.v1.'] });
    expect(await statuses(m, ['/aiserver.v1.DashboardService/GetMe', '/agent.v1.AgentService/Run', '/auth/exchange_user_api_key', '/aiserver.v1./../auth/x'])).toEqual([200, 200, 403, 403]);
  });

  onHost('takes an Anthropic key to the model calls alone, matched whole', async () => {
    const { m } = await maskedBefore('w-whole', anthropicKeyForwarder().paths);
    expect(await statuses(m, ['/v1/messages?beta=true', '/v1/messages/count_tokens', '/v1/messages/batches', '/v1/messages/batches/x/results', '/v1/models'])).toEqual([200, 200, 403, 403, 403]);
  });

  onHost('counts a call its room’s real login could not carry — a key its vendor would not trade, say', async () => {
    const api = await upstream();
    const masks = createLoginMask({ upstream: { host: '127.0.0.1', port: api.port, secure: false } });
    await masks.ready();
    const m = masks.mask(() => Promise.resolve(null), { who: 'w-unsigned', source: 'a test' });
    if (m === null) throw new Error('the forwarder is not listening');
    expect((await call(m, m.placeholder)).status).toBe(403);
    expect(masks.leases()).toMatchObject([{ calls: 1, blocked: 0, unsigned: 1 }]);
    expect(api.seen).toEqual([]);
  });

  // Task row 113: the owner's Codex read "403 Forbidden: Unknown error" — the forwarder answered nothing. It says why now,
  // in the error every vendor's client reads its message from, and never with a top-level `type` (Codex 0.160 waited on
  // one for good): its words where its forwarder has some, how to give a login where it has none.
  onHost('says why it refused, in the error shape every CLI reads — its own words for a login it could not have', async () => {
    const api = await upstream();
    const masks = createLoginMask({ upstream: { host: '127.0.0.1', port: api.port, secure: false }, unsigned: 'no OK for this one yet' });
    await masks.ready();
    const m = masks.mask(() => Promise.resolve(null), { who: 'w-words', source: 'a test' });
    if (m === null) throw new Error('the forwarder is not listening');
    const refused = await call(m, m.placeholder);
    expect([refused.status, JSON.parse(refused.body)]).toEqual([403, { error: { message: 'Briefy: no OK for this one yet', type: 'permission_error', code: 403, status: 'PERMISSION_DENIED' } }]);
    expect(JSON.parse((await call(m, 'someone-else')).body)).toMatchObject({ error: { message: 'Briefy: no placeholder of an agent’s' } });
    const plain = await maskedBefore('w-plain');
    m.forget();
    expect(JSON.parse((await call(plain.m, 'nobody')).body)).not.toHaveProperty('type');
  });

  // Task row 49: your CLI's renewal revokes the token before it, and the minute's kept one was handed to the first
  // CLI's one retry too — a bench run died on "token has been revoked". Turned away, the login is read again at once.
  onHost('reads your login again the moment its vendor turns the kept token away, so the retry carries the renewed one', async () => {
    const login = renewingLogin('token-1');
    const seen: string[] = [];
    const api = createServer((req, res) => {
      seen.push(req.headers.authorization ?? '');
      res.writeHead(login.revoked(req.headers.authorization) ? 401 : 200).end();
    });
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: await portOf(api), secure: false } }, login.real);
    expect((await call(m, m.placeholder)).status).toBe(200);
    login.renew('token-2');
    expect((await call(m, m.placeholder)).status).toBe(401);
    expect((await call(m, m.placeholder)).status).toBe(200);
    expect(seen).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2']);
    expect(login.reads()).toBe(2);
  });

  onHost('cuts a revoked room’s login: its next call is refused, and its lease is gone', async () => {
    const { api, m } = await maskedBefore('w-revoke');
    expect((await call(m, m.placeholder)).status).toBe(200);
    expect(revokeLeases(['w-revoke'])).toBe(1);
    expect((await call(m, m.placeholder)).status).toBe(403);
    expect(everyLease().some((l) => l.who === 'w-revoke')).toBe(false);
    expect(api.seen).toHaveLength(1);
  });

  // Keyless rooms (task row 26): Gemini's key rides in `x-goog-api-key` and looks like a key.
  onHost('swaps in the header its vendor carries a login in, a placeholder shaped as its profile says', async () => {
    const seen: string[] = [];
    const api = createServer((req, res) => {
      seen.push(String(req.headers['x-goog-api-key'] ?? ''));
      res.writeHead(200).end('answered');
    });
    const m = await maskedRoom({ upstream: { host: '127.0.0.1', port: await portOf(api), secure: false }, carriers: ['x-goog-api-key'], placeholder: () => 'AIza-shaped-placeholder' }, REAL);
    expect(m.placeholder).toBe('AIza-shaped-placeholder');
    const status = await new Promise<number>((resolve) => {
      request(new URL('/v1beta/models/x:generateContent', m.url), { method: 'POST', headers: { 'x-goog-api-key': m.placeholder } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).end('{}');
    });
    expect(status).toBe(200);
    expect(seen).toEqual([REAL]);
    // In a header its vendor never carries a login in, the placeholder is not one.
    expect((await call(m, m.placeholder)).status).toBe(403);
  });
});

describe('a one-host TLS door, as a trace drafts it', () => {
  it('answers as that host exactly — never a lookalike — its login in `authorization`, its plain port carrying nothing', () => {
    const p = oneHostDoor('ampcode.com', { deny: ['/api/auth/'] });
    const host = p.door?.hosts[0]?.host;
    expect(['ampcode.com', 'evilampcode.com', 'ampcode.com.evil', 'ampcodeXcom'].map((h) => host?.test(h))).toEqual([true, false, false, false]);
    expect(p).toMatchObject({ carriers: ['authorization'], paths: { allow: [] }, door: { permitted: ['ampcode.com'], hosts: [{ paths: { deny: ['/api/auth/'] } }] } });
  });
});
