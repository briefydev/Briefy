// A check's own door: the run reaches what it reached without it, and each host it was refused is kept.
import { writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCheck } from '../harness/check-lane.js';
import { freshStore } from '../harness/fixture.js';
import { gateRecorder, greenGateAt, receipted, useReceipts } from '../harness/receipts.js';
import { clean, command, type Check } from '../harness/verify.js';
import { connectVia, unheardIn } from './mask-fixture.js';
import { KILL } from '../core/budgets.js';
import type { PushAsking } from './open-launch.js';
import { directWatch } from './check-direct.js';
import { atCheckDoor, checksReachBy, lookedInto, reachingAs, refusedSaid, steadily, type CheckReach } from './check-door.js';
import { checkEnv, listenLocal } from './env.js';
import { gitSync, tempDir, tempRepo } from './fixture.js';
import { jailFor, unjailed, type Jail, type Jailed } from './jail.js';
import type { Opened } from './sandbox-for.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { hostBackend, onHost } from './jail-fixture.js';

// Its doors are of the tests' own block, which no running daemon holds.
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

/** A code host stood in for, by the port it listens on; and whether every door of the block is taken. */
const at = vi.hoisted(() => ({ codeHost: 0, noDoor: false }));
vi.mock('./code-host-door.js', async (real) => {
  const own = await real<typeof import('./code-host-door.js')>();
  return { ...own, codeHostDoor: (authority: Parameters<typeof own.codeHostDoor>[0]) => own.codeHostDoor(authority, ...(at.codeHost === 0 ? [] : [() => ({ host: '127.0.0.1', port: at.codeHost, secure: false })])) };
});
/** Each run's watch as it is, with how often it was asked what the run tried. */
vi.mock('./check-direct.js', async (real) => {
  const own = await real<typeof import('./check-direct.js')>();
  return { ...own, directWatch: vi.fn((door: number) => { const watch = own.directWatch(door), kept = { ...watch, asked: 0, said: (ended: number, signal?: AbortSignal) => { kept.asked += 1; return watch.said(ended, signal); } }; return kept; }) };
});
vi.mock('./egress.js', async (real) => {
  const own = await real<typeof import('./egress.js')>();
  return { ...own, createEgress: (...made: Parameters<typeof own.createEgress>) => ({ ...own.createEgress(...made), ...(at.noDoor ? { listening: () => Promise.resolve(0) } : {}) }) };
});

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

  onHost('names the work whose installs the run sees, and none for a run of nobody’s work', async () => {
    const through = vi.fn<NonNullable<Jailed['through']>>(() => COMMAND), run = () => atCheckDoor({ ...COMMAND, through }, () => Promise.resolve({ exit: 0 }));
    off.push(checksReachBy(REPO, () => ({ allows: () => Promise.resolve(false), answers: () => '', installs: () => 'g7' })));
    await reachingAs(REPO, '4', run);
    await run();
    expect(through.mock.calls).toEqual([[expect.any(Number), true, 'g7'], [expect.any(Number), false, undefined]]);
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

  // A lease's jail hides the daemon's temp folder, and npm ends at once on a `cafile` it may not read.
  onHost('gives a run in a lease’s sandbox the certificates it names, though they lie in a temp folder in the home', async () => {
    policy(() => Promise.resolve(false));
    const cwd = await tempDir(), beside = join(await tempDir(), 'beside');
    writeFileSync(beside, 'held\n');
    const jail = jailFor({ backend: hostBackend(), worktree: cwd, writable: [], guarded: [], vendor: [], net: 'local', doors: [], home: dirname(tmpdir()), denied: [], scratch: await tempDir() });
    const read = jail.wrap('/bin/sh', ['-c', 'head -n 1 "$npm_config_cafile"; [ -r "${npm_config_cafile%pem}jks" ] && echo for Java; cat "$0"; true', beside]);
    const ran = await reachingAs(REPO, '4', () => runCheck(cwd, read, { ms: 20_000 }));
    expect(ran.stdout).toBe('-----BEGIN CERTIFICATE-----\nfor Java\n');
  });

  /** Whether a site is let through at the door of the run it is told about. */
  const tried = (told: Readonly<Record<string, string>>, site: string): Promise<string> => {
    const url = new URL(told['HTTPS_PROXY'] ?? '');
    return connectVia(Number(url.port), site, `${url.username}:${url.password}`);
  };

  const gone = (): never => { throw new Error('the store is gone'); };
  const yes = (): Promise<boolean> => Promise.resolve(true);
  onHost.each<[string, () => CheckReach]>([
    ['throws as it is asked', () => ({ allows: gone, answers: () => '' })],
    ['rejects', () => ({ allows: () => Promise.reject(new Error('the store is gone')), answers: () => '' })],
    ['cannot say its answers', () => ({ allows: yes, answers: gone })],
    ['cannot be had', gone],
  ])('refuses a site whose policy %s, names it, and goes on', async (_how, made) => {
    off.push(checksReachBy(REPO, made));
    const unheard = await unheardIn(async () => {
      const ran = await reachingAs(REPO, '4', () => atCheckDoor(offered, async (_at, told) => ({ lines: [await tried(told, 'one.example:443'), await tried(told, 'two.example:443')] })));
      expect([ran.lines.map((line) => line.split(' ')[1]), ran.refused]).toEqual([['403', '403'], ['one.example', 'two.example']]);
    });
    expect(unheard).toEqual([]);
  });

  onHost('says a run went by more than the answers it began with, though the new one was taken back before it ended', async () => {
    let answers = 'none';
    off.push(checksReachBy(REPO, () => ({ allows: () => { answers = 'one'; return Promise.resolve(true); }, answers: () => answers })));
    const run = (site: string | null) => reachingAs(REPO, '4', () => steadily('none', () => atCheckDoor(offered, async (_at, told) => {
      if (site !== null) await tried(told, site);
      answers = 'none';
      return {};
    })));
    expect([(await run(null)).steady, (await run('127.0.0.1:443')).steady]).toEqual([true, false]);
  });

  /** Answers a test sets, every site let through under them, and a repo whose checks go by them. */
  const answering = async () => {
    const at = { answers: 'none' }, cwd = await tempRepo();
    off.push(checksReachBy(REPO, () => ({ allows: yes, answers: () => at.answers })), () => { useReceipts(); });
    useReceipts(freshStore());
    return { at, cwd, where: { cwd, boundary: { backend: 'off', net: 'local' } as const, tidy: () => clean(cwd, undefined) } };
  };
  const reaching = (site: string) => atCheckDoor(offered, async (_at, told) => { await tried(told, site); return {}; });

  onHost.each([['one', false], ['none', true]] as const)('keeps a gate whose check reached a site under the answers “%s”, back at the first by its end: %s', async (under, kept) => {
    const { at, cwd, where } = await answering(), checks = [{ name: 'unit', run: 'a' }, { name: 'site', run: 'b' }];
    const green = (name: string, run: () => Promise<unknown>): Promise<Check> => receipted({ ...where, request: { purpose: 'run', declared: { name, run: name }, lines: [name], ms: 1_000, changed: null, base: '' } }, async () => { await run(); return { name, ok: true, evidence: 'green' }; });
    const proof = await reachingAs(REPO, '4', async () => {
      const keep = await gateRecorder({ ...where, checks, kind: 'full' });
      const first = await green('unit', () => Promise.resolve());
      at.answers = under;
      const second = await green('site', () => reaching('127.0.0.1:443'));
      at.answers = 'none';
      return keep([first, second]);
    });
    const found = await reachingAs(REPO, '4', () => greenGateAt({ ...where, checks, head: gitSync(cwd, ['rev-parse', 'HEAD']).trim() }));
    expect([proof !== null, found !== null]).toEqual([kept, kept]);
  });

  onHost.each([[false, 2], [true, 1]] as const)('gives a run that was refused a site to another task asking the same, where it is green (%s): %i run', async (ok, runs) => {
    const { where } = await answering();
    let ran = 0;
    const second: Promise<Check>[] = [];
    off.push(checksReachBy(REPO, () => ({ allows: () => Promise.resolve(false), answers: () => 'none' })));
    const asked = (work: string): Promise<Check> => reachingAs(REPO, work, () => receipted({ ...where, request: { purpose: 'run', declared: { name: 'unit', run: 'a' }, lines: ['a'], ms: 1_000, changed: null, base: '' } }, async () => {
      ran += 1;
      if (second.length === 0) second.push(asked('5'));
      // Long enough for the second to have joined.
      await new Promise((r) => setTimeout(r, 1_000));
      return reaching('site.example:443').then(() => ({ name: 'unit', ok, evidence: 'said' }));
    }));
    await asked('4');
    await Promise.all(second);
    expect(ran).toBe(runs);
  });

  onHost('names a site still asked for as the run ends', async () => {
    let asked = 0;
    policy(() => { asked += 1; return new Promise(() => undefined); });
    const ran = await reachingAs(REPO, '4', () => atCheckDoor(offered, async (_at, told) => {
      void tried(told, 'slow.example:443').catch(() => undefined);
      await vi.waitFor(() => { expect(asked).toBe(1); });
      return {};
    }));
    expect(ran.refused).toEqual(['slow.example']);
  });

  onHost('asks for nothing more once its time for answers is spent, though the clock reads a moment less', async () => {
    const whole = KILL.checkCardMs, asked: boolean[] = [];
    policy(({ unasked }) => { asked.push(unasked?.() === true); return new Promise(() => undefined); });
    Object.assign(KILL, { checkCardMs: 200 });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await reachingAs(REPO, '4', () => atCheckDoor(offered, async (_at, told) => { await tried(told, 'one.example:443'); await tried(told, 'two.example:443'); return {}; }));
      expect(asked).toEqual([false, true]);
    } finally { now.mockRestore(); Object.assign(KILL, { checkCardMs: whole }); }
  });

  it('is offered by a check’s jail alone, and runs any other command as it is', async () => {
    const jail = jailFor({ backend: 'seatbelt', worktree: '/wt/task-1', writable: [], net: 'proxied', proxy: 5000, home: '/Users/dev', denied: [], guarded: [], vendor: [] });
    expect([jail, jail.forChecks(), unjailed().forChecks()].map((j) => j.wrap('/bin/true', []).through !== undefined)).toEqual([false, true, false]);
    expect(await atCheckDoor(COMMAND, (at, told) => Promise.resolve({ at, told }))).toEqual({ at: COMMAND, told: {} });
  });

  it('runs a command whose work left for the sandbox while it waited as the sandbox has it', async () => {
    const waited: Jailed = { ...COMMAND, opened: { terminal: terminalWith(), asYou: launchWith() }, now: () => COMMAND };
    expect(await atCheckDoor(waited, (at) => Promise.resolve({ at }))).toEqual({ at: COMMAND });
  });

  /** An open command whose launch does `then`, and how many launches it has ended. */
  const launching = (then: (asking: PushAsking) => void): { readonly opened: Opened; readonly ended: () => number } => {
    let ended = 0;
    return { ended: () => ended, opened: { terminal: terminalWith(), asYou: launchWith({ start: (_over, { asking } = {}) => { if (asking !== undefined) then(asking); return Promise.resolve({ env: {}, done: () => { ended += 1; } }); } }) } };
  };

  it('runs a command whose work left while its launch was made as the sandbox has it, and ends that launch', async () => {
    let left = false;
    const { opened, ended } = launching(() => { left = true; }), open: Jailed = { ...COMMAND, opened };
    expect(await atCheckDoor({ ...open, now: () => (left ? COMMAND : open) }, (at, told) => Promise.resolve({ at, told }))).toEqual({ at: COMMAND, told: {} });
    expect(ended()).toBe(1);
  });

  it('gives a run whose terminal is not known the variables every worker is given', async () => {
    const given: unknown[] = [], asYou = launchWith({ start: (env) => { given.push(env); return Promise.resolve({ env: {}, done: () => undefined }); } });
    await atCheckDoor({ ...COMMAND, opened: { terminal: undefined, asYou } }, () => Promise.resolve({}));
    expect(given).toEqual([checkEnv()]);
  });

  it('refuses a push nobody answers once the time a check may wait is spent, and each later one', async () => {
    const whole = KILL.checkCardMs, whys: string[] = [], asked: PushAsking[] = [], refuse = (why: string): void => { whys.push(why); };
    const { opened } = launching((asking) => { asked.push(asking); asking.waits(new Promise(() => undefined), refuse); });
    Object.assign(KILL, { checkCardMs: 1 });
    try {
      await atCheckDoor({ ...COMMAND, opened }, async (_at, _told, waited) => {
        await vi.waitFor(() => { expect(whys).toHaveLength(1); });
        asked[0]?.waits(new Promise(() => undefined), refuse);
        await vi.waitFor(() => { expect(whys).toHaveLength(2); });
        expect(waited()).toBe(1);
        return {};
      });
      expect(new Set(whys)).toEqual(new Set(['nobody answered in the time a check may wait']));
    } finally { Object.assign(KILL, { checkCardMs: whole }); }
  });

  it('starts each run apart from the worker’s own commands', async () => {
    const apart: unknown[] = [];
    await atCheckDoor({ ...COMMAND, opened: launching((asking) => { apart.push(asking.apart); }).opened }, () => Promise.resolve({}));
    expect(apart).toEqual([true]);
  });

  it('says of a run whether a push of it was refused, so its red is given to no other', async () => {
    const refusedIn = async (then: (asking: PushAsking) => void): Promise<boolean> => (await steadily('', () => atCheckDoor({ ...COMMAND, opened: launching(then).opened }, () => Promise.resolve({})))).refused;
    expect([await refusedIn((asking) => { asking.refused?.(); }), await refusedIn(() => undefined)]).toEqual([true, false]);
  });
});

describe('a check in its jail', () => {
  const checksJail = (worktree: string): Jail => jailFor({ backend: hostBackend(), worktree, writable: [worktree], net: 'none', home: homedir(), denied: [], guarded: [], vendor: [] }).forChecks();
  const checked = async (line: string): Promise<Check> => {
    const dir = await tempDir();
    return command(dir, 'unit', checksJail(dir).wrap('/bin/sh', ['-c', line]));
  };

  onHost('keeps the password of its proxy out of what it said, whatever it prints', async () => {
    const said = await checked('echo "$HTTPS_PROXY"; echo "$JAVA_TOOL_OPTIONS" >&2; exit 1');
    expect(said.evidence).toContain(':[secret hidden]@127.0.0.1');
    expect(said.evidence).toContain('-Dhttps.proxyPassword=[secret hidden]');
  });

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

  onHost('reads a code host without the login the run sends', async () => {
    const seen: string[] = [];
    const host = createServer((req, res) => { seen.push(`${req.method ?? ''} ${req.url ?? ''} ${req.headers.authorization ?? 'no login'}`); res.end('its refs'); }).unref();
    at.codeHost = await listenLocal(host);
    policy(() => Promise.resolve(true));
    try {
      const read = await reachingAs(REPO, '4', () => checked('curl -sS --fail --max-time 10 -H "authorization: token planted" "https://github.com/o/r.git/info/refs?service=git-upload-pack"'));
      expect([read.ok, read.evidence, seen]).toEqual([true, 'its refs', ['GET /o/r.git/info/refs?service=git-upload-pack no login']]);
    } finally { at.codeHost = 0; host.close(); }
  });

  onHost('reaches this machine alone where no door is free, and a red one says so', async () => {
    at.noDoor = true;
    let asked = 0;
    policy(() => { asked += 1; return Promise.resolve(true); });
    try {
      const red = await reachingAs(REPO, '4', () => checked('curl -sS --max-time 10 https://github.com/'));
      expect([red.ok, red.refused, asked]).toEqual([false, ['every site (no door of Briefy’s was free)'], 0]);
      expect((await reachingAs(REPO, '4', () => checked('echo fine'))).ok).toBe(true);
    } finally { at.noDoor = false; }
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

  const never = (): Promise<boolean> => new Promise(() => undefined);
  const capped = async (line: string): Promise<Check> => {
    const dir = await tempDir();
    return reachingAs(REPO, '4', () => command(dir, 'unit', checksJail(dir).wrap('/bin/sh', ['-c', line]), { ms: 2_000 }));
  };
  onHost('is cut at its time limit once the tool that asked has given up, though nobody answers', async () => {
    policy(never);
    const ran = await capped('curl -sS --max-time 1 https://site.example/; exec sleep 60');
    expect([ran.ok, ran.timedOut, ran.refused]).toEqual([false, true, ['site.example']]);
  });

  onHost('waits for answers no longer than all one run may, then is refused, and asks for nothing more', async () => {
    const asked: string[] = [], whole = KILL.checkCardMs;
    policy(({ host, unasked }) => { asked.push(`${host} ${unasked?.() === true ? 'unasked' : 'may ask'}`); return never(); });
    Object.assign(KILL, { checkCardMs: 1_000 });
    try {
      const ran = await capped('for s in one two; do curl -sS --max-time 20 https://$s.example/; done; exit 1');
      expect([ran.ok, ran.timedOut, ran.refused, asked]).toEqual([false, undefined, ['one.example', 'two.example'], ['one.example may ask', 'two.example unasked']]);
    } finally { Object.assign(KILL, { checkCardMs: whole }); }
  });

  onHost('looks into a red run only once it has settled, and into none that was stopped', async () => {
    const asked = (): unknown => vi.mocked(directWatch).mock.results.at(-1)?.value;
    const red = await atCheckDoor(offered, () => Promise.resolve({ exit: 1 }));
    expect(asked()).toMatchObject({ asked: 0 });
    expect(await lookedInto(Promise.resolve(red))).toMatchObject({ exit: 1 });
    expect(asked()).toMatchObject({ asked: 1 });
    expect(await lookedInto(atCheckDoor(offered, () => Promise.resolve({ exit: null })), AbortSignal.abort())).toEqual({ exit: null });
    expect(asked()).toMatchObject({ asked: 0 });
  });

  const RECORDED = { timeout: 40_000, interval: 500 } as const;
  onHost('reaches nothing around its door, and what it serves itself as before', async () => {
    const around = await checked('curl -sS --noproxy "*" --max-time 10 https://github.com/');
    expect([around.ok, around.refused]).toEqual([false, undefined]);
    // The system log on macOS may hold a run's record only a moment after the run: asked until it does.
    await vi.waitFor(async () => { expect(refusedSaid(await checked('curl -sS --noproxy "*" --max-time 10 https://github.com/'))).toContain('this check had no direct network here, only Briefy’s proxy, and '); }, RECORDED);
    const words = process.platform === 'darwin' ? 'it tried to connect to another machine directly, on port 8080' : 'it tried to reach an address outside its own network directly';
    await vi.waitFor(async () => { expect((await checked('curl -sS --noproxy "*" --max-time 10 http://192.0.2.7:8080/')).direct).toBe(words); }, RECORDED);
    // Words alone are no try, and a green run says nothing of one.
    expect((await checked('echo "could not connect to 192.0.2.7:8080"; exit 1')).direct).toBeUndefined();
    expect((await checked('curl -sS --noproxy "*" --max-time 10 http://192.0.2.7:8080/; exit 0')).direct).toBeUndefined();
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
