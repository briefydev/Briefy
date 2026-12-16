import { createServer as httpServer, type IncomingMessage, type Server } from 'node:http';
import { request } from 'node:https';
import { createServer as netServer, type AddressInfo } from 'node:net';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeHostDoor, sweepBundles, writeOf } from './code-host-door.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { roomAuthority } from './room-authority.js';

// Plan S1: a token found in a checkout must have no way to publish through the code hosts a worker reads from.
describe('what a worker may do on a code host', () => {
  it.each([
    ['github.com', 'GET', '/o/r.git/info/refs?service=git-upload-pack', null],
    ['github.com', 'POST', '/o/r.git/git-upload-pack', null],
    ['api.github.com', 'GET', '/repos/o/r', null],
    ['registry.npmjs.org', 'POST', '/-/npm/v1/security/advisories/bulk', null],
    ['github.com', 'GET', '/o/r.git/info/refs?service=git-receive-pack', 'a git push'],
    ['github.com', 'POST', '/o/r.git/git-receive-pack', 'a git push'],
    ['api.github.com', 'POST', '/gists', 'a POST to /gists'],
    ['gitlab.com', 'PUT', '/api/v4/projects/1', 'a PUT to /api/v4/projects/1'],
    ['registry.npmjs.org', 'PUT', '/my-package', 'a PUT to /my-package'],
    ['registry.yarnpkg.com', 'POST', '/-/npm/v1/security/audits/quick', null],
  ])('%s %s %s → %s', (host, method, url, said) => {
    expect(writeOf(host, method, url)).toBe(said);
  });
});

const portOf = (s: { readonly address: () => string | AddressInfo | null }): number => {
  const at = s.address();
  return typeof at === 'object' && at !== null ? at.port : 0;
};

describe('the code-host door, end to end', () => {
  onHost('carries a fetch to the host without its login and refuses a push before it leaves, on a certificate only the door signs', async () => {
    const authority = roomAuthority(['github.com'], 'test');
    const seen: string[] = [];
    const upstream: Server = httpServer((req, res) => {
      seen.push(`${req.method ?? ''} ${req.url ?? ''} ${req.headers.authorization ?? 'no login'}`);
      res.end('from the host');
    });
    const door = codeHostDoor(authority, () => ({ host: '127.0.0.1', port: portOf(upstream), secure: false }));
    const proxy = netServer((socket) => {
      const enter = door('github.com');
      if (enter === null) socket.destroy();
      else enter(socket);
    });
    const call = async (method: string, path: string): Promise<{ readonly status: number; readonly body: string }> => {
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: portOf(proxy), servername: 'github.com', ca: authority.pem, method, path, headers: { host: 'github.com', authorization: 'token planted' } }, resolve);
        req.on('error', reject);
        req.end();
      });
      const parts: Buffer[] = [];
      for await (const part of res) parts.push(Buffer.from(String(part)));
      return { status: res.statusCode ?? 0, body: Buffer.concat(parts).toString() };
    };
    try {
      await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
      await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
      expect(await call('POST', '/o/r.git/git-upload-pack')).toEqual({ status: 200, body: 'from the host' });
      const push = await call('POST', '/o/r.git/git-receive-pack');
      expect(push.status).toBe(403);
      expect(push.body).toContain('a git push');
      // The planted token never reaches the host, even on a call that passes.
      expect(seen).toEqual(['POST /o/r.git/git-upload-pack no login']);
      expect(door('example.com')).toBeNull();
    } finally {
      upstream.close();
      proxy.close();
    }
  });
});

// The fourth 17-job matrix, 2026-12-01: a 182 KB bundle stayed in temp after the daemon stopped.
describe('the bundle a stopped daemon left', () => {
  it('is removed, and a running daemon’s, this one’s and any other file are kept', async () => {
    const dir = await tempDir();
    const names = ['briefy-code-hosts-1.pem', 'briefy-code-hosts-2.pem', `briefy-code-hosts-${String(process.pid)}.pem`, 'briefy-code-hosts-x.pem', 'other.pem'];
    for (const name of names) writeFileSync(join(dir, name), 'cert');
    expect(await sweepBundles(dir, (pid) => pid === 2)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(names.slice(1).sort());
  });
});
