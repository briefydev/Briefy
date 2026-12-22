import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimHome, type Claim } from './claim.js';
import { lockWatch } from './core/flock.js';
import { until } from './workers/fixture.js';
import { onHost } from './workers/jail-fixture.js';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A home of the test's own: nobody answers on it, no daemon works in it, and no pid is a daemon of ours. */
const home = async (over: Partial<Claim> = {}): Promise<Claim> => {
  const dir = await mkdtemp(join(tmpdir(), 'bclaim-'));
  made.push(dir);
  return { lock: join(dir, 'daemon.lock'), pid: join(dir, 'daemon.pid'), waitMs: 300, answers: () => Promise.resolve(false), working: () => Promise.resolve(null), daemon: () => false, log: () => undefined, ...over };
};

/** A pid no process has: what a killed daemon leaves in its pid file. */
const DEAD_PID = '2147483646';

/** Another process that claims the same home and holds it until killed; it prints `held` once it does. */
const holder = async (c: Claim): Promise<ChildProcess> => {
  const claim = fileURLToPath(new URL('./claim.ts', import.meta.url));
  const program = `const { claimHome } = await import(${JSON.stringify(claim)}); const held = await claimHome({ lock: ${JSON.stringify(c.lock)}, pid: ${JSON.stringify(c.pid)}, waitMs: 0, answers: () => Promise.resolve(false), working: () => Promise.resolve(null), daemon: () => false, log: () => undefined }); console.log(held === null ? 'left' : 'held'); setInterval(() => undefined, 1000);`;
  const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.setEncoding('utf8');
  let said = '';
  child.stdout.on('data', (chunk: string) => { said += chunk; });
  expect(await until(() => said.trim() === 'held', 10_000)).toBe(true);
  return child;
};

describe('claiming a home', () => {
  it('gives two starters that both find a killed daemon’s pid file one owner, not two', async () => {
    const c = await home();
    await writeFile(c.pid, DEAD_PID);
    const claims = await Promise.all([claimHome(c), claimHome(c), claimHome(c)]);
    expect(claims.filter((held) => held !== null)).toHaveLength(1);
    expect((await readFile(c.pid, 'utf8')).trim()).toBe(String(process.pid));
  });

  it('gives the home to the next starter once its owner lets go', async () => {
    const c = await home();
    const first = await claimHome(c);
    expect(await claimHome(c)).toBeNull();
    await first?.release();
    expect(await claimHome(c)).not.toBeNull();
  });

  it('says once that the owner neither answered nor went, and leaves it the home', async () => {
    const said: string[] = [];
    const c = await home({ log: (line) => said.push(line) });
    const first = await claimHome(c);
    expect(await claimHome(c)).toBeNull();
    expect(said).toEqual([`another daemon holds ${c.lock} and has not answered or gone in 0.3 s`]);
    await first?.release();
  });

  it('leaves the home to a daemon that answers while this one waits', async () => {
    const c = await home();
    const first = await claimHome(c);
    expect(await claimHome({ ...c, waitMs: 60_000, answers: () => Promise.resolve(true) })).toBeNull();
    await first?.release();
  });

  it('waits on a daemon from before the lock that its pid file names, and writes the file only once it is gone', async () => {
    let old = true;
    const c = await home({ daemon: (pid) => old && pid === 4242, waitMs: 60_000 });
    await writeFile(c.pid, '4242');
    const claiming = claimHome(c);
    const owned = await lockWatch(c.lock);
    expect(await until(() => owned?.() === true, 5000)).toBe(true);
    expect((await readFile(c.pid, 'utf8')).trim()).toBe('4242');
    old = false;
    expect(await claiming).not.toBeNull();
    expect((await readFile(c.pid, 'utf8')).trim()).toBe(String(process.pid));
  });

  onHost('is refused while another process owns the home, and given the moment that process is killed', async () => {
    const c = await home();
    const owner = await holder(c);
    const owned = await lockWatch(c.lock);
    expect(owned?.()).toBe(true);
    expect((await readFile(c.pid, 'utf8')).trim()).toBe(String(owner.pid));
    expect(await claimHome(c)).toBeNull();
    owner.kill('SIGKILL');
    await once(owner, 'exit');
    expect(owned?.()).toBe(false);
    // The killed owner's pid file is still there, naming it: nothing is read from it.
    expect((await readFile(c.pid, 'utf8')).trim()).toBe(String(owner.pid));
    const next = await claimHome({ ...c, waitMs: 0 });
    expect(next).not.toBeNull();
    await next?.release();
  });
});
