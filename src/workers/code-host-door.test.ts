import { execFile } from 'node:child_process';
import { createServer as httpServer, type IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { createServer as netServer, type AddressInfo } from 'node:net';
import { lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { codeHostDoor, codeHostReady, codeHostTrust, sweepBundles, writeOf } from './code-host-door.js';
import { createEgress } from './egress.js';
import { tempDir, tempRepo, until } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { roomAuthority } from './room-authority.js';

// Plan S1: a token found in a checkout must have no way to publish through the code hosts a worker reads from.
describe('what a worker may do on a code host', () => {
  it.each([
    ['github.com', 'GET', '/o/r.git/info/refs?service=git-upload-pack', null],
    ['github.com', 'POST', '/o/r.git/git-upload-pack', null, 'application/x-git-upload-pack-request'],
    ['github.com', 'POST', '/o/r.git/git-upload-pack', 'a POST to /o/r.git/git-upload-pack'],
    ['gitlab.com', 'POST', '/api/v4/projects/1/repository/files/git-upload-pack', 'a POST to /api/v4/projects/1/repository/files/git-upload-pack', 'application/json'],
    ['api.github.com', 'GET', '/repos/o/r', null],
    ['registry.npmjs.org', 'POST', '/-/npm/v1/security/advisories/bulk', null],
    ['github.com', 'GET', '/o/r.git/info/refs?service=git-receive-pack', 'a git push'],
    ['github.com', 'POST', '/o/r.git/git-receive-pack', 'a git push'],
    ['api.github.com', 'POST', '/gists', 'a POST to /gists'],
    ['gitlab.com', 'PUT', '/api/v4/projects/1', 'a PUT to /api/v4/projects/1'],
    ['registry.npmjs.org', 'PUT', '/my-package', 'a PUT to /my-package'],
    ['registry.yarnpkg.com', 'POST', '/-/npm/v1/security/audits/quick', null],
    ['registry.npmjs.org', 'DELETE', '/my-package/-rev/3-abc', 'a DELETE to /my-package/-rev/3-abc'],
    ['upload.pypi.org', 'POST', '/legacy/', 'a POST to /legacy/'],
    ['crates.io', 'PUT', '/api/v1/crates/new', 'a PUT to /api/v1/crates/new'],
    ['crates.io', 'DELETE', '/api/v1/crates/c/1.0.0/yank', 'a DELETE to /api/v1/crates/c/1.0.0/yank'],
    ['rubygems.org', 'POST', '/api/v1/gems', 'a POST to /api/v1/gems'],
    ['index.crates.io', 'GET', '/se/rd/serde', null],
    ['rubygems.org', 'GET', '/info/rails', null],
  ])('%s %s %s → %s', (...[host, method, url, said, type]: readonly [string, string, string, string | null, string?]) => {
    expect(writeOf(host, method, url, type)).toBe(said);
  });
});

const portOf = (s: { readonly address: () => string | AddressInfo | null }): number => {
  const at = s.address();
  return typeof at === 'object' && at !== null ? at.port : 0;
};

/** A stand-in for every code host, the door before it, and each call that reached it, as `<method> <path> <login>`. */
const hostBehindDoor = async () => {
  const authority = roomAuthority(['github.com'], 'test');
  const seen: string[] = [];
  const upstream = httpServer((req, res) => {
    seen.push(`${req.method ?? ''} ${req.url ?? ''} ${req.headers.authorization ?? 'no login'}`);
    res.end('from the host');
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  const door = codeHostDoor(authority, () => ({ host: '127.0.0.1', port: portOf(upstream), secure: false }));
  return { authority, seen, door, close: () => upstream.close() };
};

/** Whether a program failed, and what it wrote to stderr, run without holding the loop the door answers on. */
const ran = (program: string, args: readonly string[], o: { readonly cwd: string; readonly env: NodeJS.ProcessEnv }): Promise<{ readonly failed: boolean; readonly stderr: string }> =>
  new Promise((resolve) => {
    execFile(program, args, o, (error, _stdout, stderr) => {
      resolve({ failed: error !== null, stderr });
    });
  });

const PROXY_WAIT_MS = 2000;

describe('the code-host door, end to end', () => {
  onHost('carries a fetch to the host without its login and refuses a push before it leaves, on a certificate only the door signs', async () => {
    const host = await hostBehindDoor();
    const proxy = netServer((socket) => {
      const enter = host.door('github.com');
      if (enter === null) socket.destroy();
      else enter(socket);
    });
    const call = async (method: string, path: string): Promise<{ readonly status: number; readonly body: string }> => {
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        const headers = { host: 'github.com', authorization: 'token planted', 'content-type': 'application/x-git-upload-pack-request' };
        const req = request({ host: '127.0.0.1', port: portOf(proxy), servername: 'github.com', ca: host.authority.pem, method, path, headers }, resolve);
        req.on('error', reject);
        req.end();
      });
      const parts: Buffer[] = [];
      for await (const part of res) parts.push(Buffer.from(String(part)));
      return { status: res.statusCode ?? 0, body: Buffer.concat(parts).toString() };
    };
    try {
      await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
      expect(await call('POST', '/o/r.git/git-upload-pack')).toEqual({ status: 200, body: 'from the host' });
      const push = await call('POST', '/o/r.git/git-receive-pack');
      expect(push.status).toBe(403);
      expect(push.body).toContain('a git push');
      expect((await call('GET', '/api/v4/projects/1?private_token=planted&ref=main&access_token=planted')).status).toBe(200);
      // The planted token never reaches the host, in a header or the query, even on a call that passes.
      expect(host.seen).toEqual(['POST /o/r.git/git-upload-pack no login', 'GET /api/v4/projects/1?ref=main no login']);
      expect(host.door('example.com')).toBeNull();
    } finally {
      host.close();
      proxy.close();
    }
  });

  // The door reads git's protocol, not the line: a hook skipped, a script or an agent's own shell push alike.
  onHost('refuses a git push made with --no-verify through the proxy before it reaches the host', async () => {
    const host = await hostBehindDoor();
    const egress = createEgress(() => Promise.resolve(true), (name) => host.door(name));
    const repo = await tempRepo();
    const ca = join(await tempDir(), 'ca.pem');
    writeFileSync(ca, host.authority.pem);
    try {
      await until(() => egress.port() > 0, PROXY_WAIT_MS);
      const env = { ...process.env, ...egress.env('worker-1'), GIT_SSL_CAINFO: ca, GIT_TERMINAL_PROMPT: '0' };
      const push = await ran('git', ['push', '--no-verify', 'https://github.com/o/r.git', 'HEAD:refs/heads/main'], { cwd: repo, env });
      expect(push.failed).toBe(true);
      expect(push.stderr).toContain('Briefy refused a git push on github.com');
      expect(host.seen).toEqual([]);
    } finally {
      egress.close?.();
      host.close();
    }
  });

  it('stands before every registry a worker could publish to, and leaves PyPI’s reads tunnelled', () => {
    const door = codeHostDoor(roomAuthority(['github.com'], 'test'));
    const doored = (name: string): boolean => door(name) !== null;
    expect(['upload.pypi.org', 'test.pypi.org', 'crates.io', 'index.crates.io', 'rubygems.org', 'registry.npmjs.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org'].filter(doored)).toHaveLength(8);
    expect(['pypi.org', 'files.pythonhosted.org'].filter(doored)).toEqual([]);
  });
});

it('adds what a JVM trusts to the proxy it was told, and loses neither', async () => {
  const told = codeHostTrust({ JAVA_TOOL_OPTIONS: '-Dhttps.proxyPort=1' });
  // The write it starts takes its names from TMPDIR, which the next test changes.
  await codeHostReady();
  expect(told['JAVA_TOOL_OPTIONS']).toBe(`-Dhttps.proxyPort=1 -Djavax.net.ssl.trustStore=${(told['SSL_CERT_FILE'] ?? '').replace(/pem$/u, 'jks')} -Djavax.net.ssl.trustStoreType=JKS`);
});

it('puts its certificates in place of what stands at their names, a link or a folder too, and writes through neither', async () => {
  const temp = await tempDir(), theirs = join(temp, 'theirs'), at = join(temp, `briefy-code-hosts-${String(process.pid)}`);
  vi.stubEnv('TMPDIR', temp);
  vi.stubEnv('BRIEFY_CODE_HOST_DOOR', '');
  writeFileSync(theirs, 'theirs');
  symlinkSync(theirs, `${at}.pem`);
  mkdirSync(join(`${at}.jks`, 'inner'), { recursive: true });
  vi.resetModules();
  const door = await import('./code-host-door.js');
  await door.codeHostReady();
  expect([`${at}.pem`, `${at}.jks`].map((file) => lstatSync(file).isFile())).toEqual([true, true]);
  expect([readFileSync(theirs, 'utf8'), readFileSync(`${at}.pem`, 'utf8').includes('BEGIN CERTIFICATE')]).toEqual(['theirs', true]);
  vi.unstubAllEnvs();
});

// The fourth 17-job matrix, 2026-12-01: a 182 KB bundle stayed in temp after the daemon stopped.
describe('the bundle a stopped daemon left', () => {
  it('is removed, and a running daemon’s, this one’s and any other file are kept', async () => {
    const dir = await tempDir();
    const names = ['briefy-code-hosts-1.jks', 'briefy-code-hosts-1.pem', 'briefy-code-hosts-2.jks', 'briefy-code-hosts-2.pem', `briefy-code-hosts-${String(process.pid)}.pem`, 'briefy-code-hosts-x.pem', 'other.pem'];
    for (const name of names) writeFileSync(join(dir, name), 'cert');
    expect(await sweepBundles(dir, (pid) => pid === 2)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(names.slice(2).sort());
  });
});
