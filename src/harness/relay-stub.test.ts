// Security pass 2026-09-25: `briefy relay` listens on every interface, and one request with no token killed it — a
// path of `//` threw in `new URL`, a bad escape (`%E0`) in `decodeURIComponent`, and neither was caught.
import { request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseRelayPath, phoneLink } from '../core/relay.js';
import { localRelay } from './relay-fixture.js';
import { reachableHosts, startLanRelay } from './relay-stub.js';

/** One request with its path sent exactly as written (fetch would tidy it), answered with its status. */
const statusOf = (url: string, path: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(`${url}/`, { path }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });

describe('the relay on this machine', () => {
  it('answers a malformed request and stays up for the next one', async () => {
    const stub = await localRelay();
    for (const path of ['//', '/p/%E0', '/d/%E0/socket', '/d/mac/socket']) expect(await statusOf(stub.url, path), path).toBeGreaterThanOrEqual(400);
    expect(await statusOf(stub.url, '/p/phone?k=wrong')).toBe(401);
    await stub.close();
  });

  it('reads a bad escape in the id as no relay path, on both transports', () => {
    expect(parseRelayPath('/p/%E0')).toBeNull();
    expect(parseRelayPath('/p/my%20mac')).toEqual({ side: 'phone', id: 'my mac', what: '' });
  });

  // Hosted relay, 2026-10-01: the keys are the daemon's, made once; the link carries the phone key in its query and the
  // seal key in its fragment, which no phone sends to a server — so plain http on the Wi-Fi shows nothing it could open.
  it('prints the daemon\'s link, its seal key in the fragment, and lets no phone in before a daemon claims the id', async () => {
    const started = await startLanRelay({ host: '127.0.0.1', port: 0, id: 'my mac', phoneToken: 'p', sealKey: 's' });
    if (!started.ok) throw new Error(started.error);
    expect(started.value.phones).toEqual([`${started.value.url}/p/my%20mac?k=p#s=s`]);
    expect(await statusOf(started.value.url, '/p/my%20mac?k=p')).toBe(401);
    await started.value.close();
  });

  // The link it printed named `0.0.0.0`, which a phone cannot open: every address of this Mac, the Simulator's last (M14).
  it('names every address a phone can open it at, never the wildcard it listens on', () => {
    const lan = (address: string) => ({ address, family: 'IPv4' as const, internal: false, netmask: '', mac: '', cidr: null });
    const loopback = { ...lan('127.0.0.1'), internal: true };
    const v6 = { address: 'fe80::1', family: 'IPv6' as const, internal: false, netmask: '', mac: '', cidr: null, scopeid: 0 };
    const interfaces = { lo0: [loopback], en0: [v6, lan('192.168.1.4')], utun3: [lan('100.101.7.9')] };
    expect(reachableHosts('0.0.0.0', interfaces)).toEqual(['192.168.1.4', '100.101.7.9', '127.0.0.1']);
    expect(reachableHosts('127.0.0.1', interfaces)).toEqual(['127.0.0.1']);
  });

  it('the phone link names the relay page, the phone key in its query and the seal key in its fragment', () => {
    expect(phoneLink('https://relay.example.workers.dev', 'my mac', 'p', 's')).toBe('https://relay.example.workers.dev/p/my%20mac?k=p#s=s');
  });
});
