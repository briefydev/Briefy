// A check's own door: the run reaches what it reached without it, and each host it was refused is kept.
import { createServer, request } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { command, type Check } from '../harness/verify.js';
import { connectVia } from './mask-fixture.js';
import { atCheckDoor, checksReachBy, reachingAs, type CheckReach } from './check-door.js';
import { listenLocal } from './env.js';
import { tempDir } from './fixture.js';
import { jailFor, unjailed, type Jail, type Jailed } from './jail.js';
import { hostBackend, onHost } from './jail-fixture.js';

// Its doors are of the tests' own block, which no running daemon holds.
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

const COMMAND: Jailed = { file: 'true', args: [] };
/** A command offered a door, as a check's jail offers one. */
const offered: Jailed = { ...COMMAND, through: () => COMMAND };

const REPO = '/a/repo';
const off: (() => void)[] = [];
afterEach(() => { for (const done of off.splice(0)) done(); });
/** The checks of `REPO` go by `allows`, for whatever work asks. */
const policy = (allows: CheckReach['allows']): void => { off.push(checksReachBy(REPO, () => ({ allows, answers: () => 'as given' }))); };

describe('the door of one run of a check', () => {
  onHost('lets no one through, to a listed host or with its password either, and keeps each host its run was refused', async () => {
    const ran = await atCheckDoor(offered, async (_at, told) => {
      const url = new URL(told['HTTPS_PROXY'] ?? ''), port = Number(url.port), user = `${url.username}:${url.password}`;
      return { lines: [
        await connectVia(port, 'github.com:443', user),
        await connectVia(port, 'odd-port.example:8443', user),
        await connectVia(port, 'github.com:443', user),
        await connectVia(port, 'stranger.example:443', 'check:wrong'),
      ] };
    });
    expect(ran.lines.map((line) => line.split(' ')[1])).toEqual(['403', '403', '403', '407']);
    expect(ran.refused).toEqual(['github.com', 'odd-port.example']);
  });

  onHost('lets through what the policy of the work allows, and no other site, and nothing once that policy is gone', async () => {
    const server = createServer((_req, res) => { res.end('the site'); }).unref(), site = await listenLocal(server);
    policy(({ host }) => Promise.resolve(host === '127.0.0.1'));
    const got = (told: Readonly<Record<string, string>>, url: string): Promise<string> => new Promise((resolve, reject) => {
      const via = new URL(told['HTTP_PROXY'] ?? ''), login = Buffer.from(`${via.username}:${via.password}`).toString('base64');
      request({ host: '127.0.0.1', port: via.port, path: url, headers: { host: new URL(url).host, 'proxy-authorization': `Basic ${login}` } }, (res) => {
        let said = '';
        res.on('data', (chunk) => { said += String(chunk); }).on('end', () => { resolve(`${String(res.statusCode)} ${said}`); });
      }).on('error', reject).end();
    });
    const both = (work: () => Promise<{ readonly lines: readonly string[] }>) => reachingAs(REPO, '4', work);
    const run = () => atCheckDoor(offered, async (_at, told) => ({ lines: [await got(told, `http://127.0.0.1:${String(site)}/`), await got(told, 'http://other.example/')] }));
    try {
      expect(await both(run)).toEqual({ lines: ['200 the site', '403 '], refused: ['other.example'] });
      expect(await run()).toEqual({ lines: ['403 ', '403 '], refused: ['127.0.0.1', 'other.example'] });
      for (const done of off.splice(0)) done();
      expect((await both(run)).lines).toEqual(['403 ', '403 ']);
    } finally { server.close(); }
  });

  it('is offered by a check’s jail alone, and runs any other command as it is', async () => {
    const jail = jailFor({ backend: 'seatbelt', worktree: '/wt/task-1', writable: [], net: 'proxied', proxy: 5000, home: '/Users/dev', denied: [], guarded: [], vendor: [] });
    expect([jail, jail.forChecks(), unjailed().forChecks()].map((j) => j.wrap('/bin/true', []).through !== undefined)).toEqual([false, true, false]);
    expect(await atCheckDoor(COMMAND, (at, told) => Promise.resolve({ at, told }))).toEqual({ at: COMMAND, told: {} });
  });
});

describe('a check in its jail', () => {
  const checksJail = (worktree: string): Jail => jailFor({ backend: hostBackend(), worktree, writable: [worktree], net: 'none', home: homedir(), denied: [], guarded: [], vendor: [] }).forChecks();
  const checked = async (line: string): Promise<Check> => {
    const dir = await tempDir();
    return command(dir, 'unit', checksJail(dir).wrap('/bin/sh', ['-c', line]));
  };

  onHost('is red with the host it tried to reach, where its tool was refused one', async () => {
    const red = await checked('curl -sS --max-time 10 https://github.com/');
    expect([red.ok, red.refused]).toEqual([false, ['github.com']]);
    // Its own words name a host, and nothing was tried: no fact, so a plain red.
    const plain = await checked('echo "could not reach https://github.com/"; exit 1');
    expect([plain.ok, plain.refused]).toEqual([false, undefined]);
  });

  onHost('reads a code host through its door, and pushes to none', async () => {
    policy(() => Promise.resolve(true));
    const push = await reachingAs(REPO, '4', () => checked('curl -sS --max-time 10 -X POST --data x https://github.com/o/r.git/git-receive-pack'));
    expect(push.evidence).toContain('Briefy refused a git push on github.com');
    const login = await reachingAs(REPO, '4', () => checked('curl -sS --max-time 10 -X PUT --data x https://registry.npmjs.org/a-package'));
    expect(login.evidence).toContain('Briefy refused a PUT to /a-package on registry.npmjs.org');
  });

  // The jail has always let a check dial the machine it runs on; on Linux its network holds this machine's address nowhere.
  onHost('dials this machine by its own address as before, and asks about any other machine’s', async () => {
    const asked: string[] = [];
    policy(({ host }) => { asked.push(host); return Promise.resolve(false); });
    const other = await reachingAs(REPO, '4', () => checked('curl -sS --fail --max-time 10 http://192.0.2.7/'));
    expect([other.ok, other.refused, asked]).toEqual([false, ['192.0.2.7'], ['192.0.2.7']]);
    const own = Object.values(networkInterfaces()).flatMap((at) => at ?? []).find((a) => !a.internal && a.family === 'IPv4')?.address;
    if (process.platform !== 'darwin' || own === undefined) return;
    const server = createServer((_req, res) => { res.end('mine'); }).unref();
    await new Promise<void>((resolve) => { server.listen(0, own, resolve); });
    const at = server.address(), port = typeof at === 'object' && at !== null ? at.port : 0;
    try {
      const ran = await reachingAs(REPO, '4', () => checked(`curl -sS --max-time 10 http://${own}:${String(port)}/`));
      expect([ran.ok, ran.evidence, asked.length]).toEqual([true, 'mine', 1]);
    } finally { server.close(); }
  });

  onHost('is not cut at its time limit for the time it waited on an answer', async () => {
    policy(async () => { await new Promise((resolve) => { setTimeout(resolve, 3_000); }); return false; });
    const dir = await tempDir();
    const ran = await reachingAs(REPO, '4', () => command(dir, 'unit', checksJail(dir).wrap('/bin/sh', ['-c', 'curl -sS --max-time 20 https://site.example/; echo went on']), { ms: 2_000 }));
    expect([ran.ok, ran.timedOut, ran.evidence.includes('went on')]).toEqual([true, undefined, true]);
  });

  onHost('reaches nothing around its door, and what it serves itself as before', async () => {
    const around = await checked('curl -sS --noproxy "*" --max-time 10 https://github.com/');
    expect([around.ok, around.refused]).toEqual([false, undefined]);
    if (process.platform !== 'darwin') return;
    const server = createServer((_req, res) => { res.end('mine'); }).unref();
    const port = await listenLocal(server);
    try {
      for (const host of ['localhost', '127.0.0.1', '0.0.0.0']) {
        const own = await checked(`curl -sS --max-time 10 http://${host}:${String(port)}/`);
        expect([own.ok, own.evidence, own.refused], host).toEqual([true, 'mine', undefined]);
      }
    } finally { server.close(); }
  });
});
