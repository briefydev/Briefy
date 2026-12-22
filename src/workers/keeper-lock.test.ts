// Which holder owns a protocol's rooms is the kernel's word: a killed holder leaves nothing that is read to decide,
// and a holder from before the kernel's lock is still left its rooms while it lives.
import { describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { lockedBy } from './keeper-contact.js';
import { keeperLock } from './keeper-lock.js';
import { placeOf, PROTOCOL, type Place } from './keeper-place.js';
import { tempDir, until } from './fixture.js';
import { onHost } from './jail-fixture.js';

const place = async (): Promise<Place> => placeOf(PROTOCOL, await tempDir());
const quiet = (): void => undefined;

/** A pid no process has: what a killed holder leaves in a pid file. */
const DEAD_PID = '2147483646';

/** Another process that takes the holder's lock as the holder does, names itself, and keeps it until killed. */
const holder = async (p: Place): Promise<ChildProcess> => {
  const file = (name: string): string => JSON.stringify(fileURLToPath(new URL(name, import.meta.url)));
  const program = `const { keeperLock } = await import(${file('./keeper-lock.ts')}); const { writeOwnerOnly } = await import(${file('../core/paths.ts')}); const held = await keeperLock(${JSON.stringify(p)}, () => undefined); if (held !== null) await writeOwnerOnly(${JSON.stringify(p.pid)}, String(process.pid)); console.log(held === null ? 'refused' : 'held'); setInterval(() => undefined, 1000);`;
  const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.setEncoding('utf8');
  let said = '';
  child.stdout.on('data', (chunk: string) => { said += chunk; });
  expect(await until(() => said.trim() === 'held', 10_000)).toBe(true);
  return child;
};

describe('the room holder’s lock', () => {
  it('gives starters that all find a killed holder’s files one owner, not two', async () => {
    const p = await place();
    await Promise.all([writeFile(p.lock, DEAD_PID), writeFile(p.pid, DEAD_PID)]);
    const locks = await Promise.all([keeperLock(p, quiet), keeperLock(p, quiet), keeperLock(p, quiet)]);
    expect(locks.filter((held) => held !== null)).toHaveLength(1);
    // The dead holder's own pid file went with the takeover; the kernel's lock file is never removed.
    expect([existsSync(p.lock), existsSync(p.flock)]).toEqual([false, true]);
  });

  it('is given to the next starter once its owner lets go, and names nobody then', async () => {
    const p = await place();
    const first = await keeperLock(p, quiet);
    expect(await keeperLock(p, quiet)).toBeNull();
    await first?.release();
    expect(await lockedBy(p)).toEqual({ ok: true, value: null });
    expect(await keeperLock(p, quiet)).not.toBeNull();
  });

  it('leaves the rooms to a holder from before the lock while it lives, and refuses a pid file that names nobody', async () => {
    const p = await place();
    await writeFile(p.lock, String(process.pid));
    expect(await keeperLock(p, quiet)).toBeNull();
    expect(await readFile(p.lock, 'utf8')).toBe(String(process.pid));
    expect(await lockedBy(p)).toEqual({ ok: true, value: process.pid });
    await writeFile(p.lock, 'not a pid');
    expect(await keeperLock(p, quiet)).toBeNull();
    expect((await lockedBy(p)).ok).toBe(false);
    // Each refusal let the kernel's lock go again: the next starter is not kept out by it.
    await writeFile(p.lock, DEAD_PID);
    expect(await keeperLock(p, quiet)).not.toBeNull();
  });

  onHost('is refused while another process holds it, and given the moment that process is killed — whoever has its pid now', async () => {
    const p = await place();
    const owner = await holder(p);
    expect(await lockedBy(p)).toEqual({ ok: true, value: owner.pid });
    expect(await keeperLock(p, quiet)).toBeNull();
    owner.kill('SIGKILL');
    await once(owner, 'exit');
    // The killed holder's pid file is still there. Naming a living process, as a reused pid would, it keeps nobody out.
    await writeFile(p.pid, String(process.pid));
    expect(await lockedBy(p)).toEqual({ ok: true, value: null });
    const next = await keeperLock(p, quiet);
    expect(next).not.toBeNull();
    // Held and not yet named by its new owner: a holder lives, and nobody is told otherwise.
    await writeFile(p.pid, DEAD_PID);
    expect((await lockedBy(p)).ok).toBe(false);
    await next?.release();
  });
});
