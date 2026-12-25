import { describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemonBehind, daemonLine, living } from './pid.js';
import { until } from './workers/fixture.js';
import { onHost } from './workers/jail-fixture.js';

describe('daemonLine', () => {
  it('knows every way a daemon of ours is started, and no stranger', () => {
    for (const ours of ['node /x/dist/daemon.js', 'node --import /x/loader.mjs /x/src/cli.ts daemon', 'bun /x/src/cli.ts daemon', '/Users/v/.local/bin/briefy daemon\n', '/x/dist/briefy daemon']) expect(daemonLine(ours), ours).toBe(true);
    for (const stranger of ['docker daemon', '/usr/sbin/some-daemon', 'node /x/src/cli.ts', 'bun /x/src/cli.ts site-eval a b c', '/x/briefy', 'vim daemon.md']) expect(daemonLine(stranger), stranger).toBe(false);
  });

  // An npm install's binary stands where its launcher stood and keeps its name (`bin/install.js`): what it starts
  // is `…/bin/briefy.js daemon`, and the platform package's own binary where a package manager keeps the launcher.
  it.each(['/x/lib/node_modules/@briefydev/briefy/bin/briefy.js', '/x/lib/node_modules/@briefydev/linux-x64/bin/briefy'])('knows the daemon an npm install starts, whichever name its binary has: %s', (binary) => {
    expect(daemonLine(`${binary} daemon\n`)).toBe(true);
    expect([binary, `${binary} doctor`, '/x/bin/xbriefy.js daemon'].filter((line) => daemonLine(line))).toEqual([]);
  });

});

describe('daemonBehind', () => {
  /** A pid file of the test's own, not yet written. */
  const pidFile = async (): Promise<{ readonly dir: string; readonly file: string }> => {
    const dir = await mkdtemp(join(tmpdir(), 'bpid-'));
    return { dir, file: join(dir, 'daemon.pid') };
  };

  it('a file that names no living pid gives no check: no file, no number, this very process', async () => {
    const { dir, file } = await pidFile();
    expect(daemonBehind(file)).toBeNull();
    for (const named of ['', 'nope', '0', String(process.pid)]) {
      await writeFile(file, named);
      expect(daemonBehind(file), named).toBeNull();
    }
    await rm(dir, { recursive: true, force: true });
  });

  onHost('runs while the pid lives and the file names it; replaced in the file, or killed, it no longer does', async () => {
    const { dir, file } = await pidFile();
    const first = spawn('sleep', ['30'], { stdio: 'ignore' });
    const second = spawn('sleep', ['30'], { stdio: 'ignore' });
    await writeFile(file, `${String(first.pid)}\n`);
    const runs = daemonBehind(file);
    expect(runs?.()).toBe(true);
    await writeFile(file, String(second.pid));
    expect(runs?.()).toBe(false);
    await writeFile(file, String(first.pid));
    expect(runs?.()).toBe(true);
    first.kill('SIGKILL');
    await once(first, 'exit');
    expect(runs?.()).toBe(false);
    second.kill('SIGKILL');
    await once(second, 'exit');
    await rm(dir, { recursive: true, force: true });
  });

  // S245: an ended daemon its starter had not collected still answered signal 0, so a restart waited its 20 s out on it
  // and left no daemon running; the owner's client held one for hours (2026-10-22).
  onHost('a zombie is not living, and its pid file gives no check, as a dead pid does', async () => {
    const { dir, file } = await pidFile();
    const listed = (field: string, pid: number | undefined): string => execFileSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8' }).trim();
    // `cat` ends with its input, closed only once the shell has become `sleep 30`: a shell collects a child that ends
    // under it, which leaves no zombie, and `sleep` never does.
    const parent = spawn('sh', ['-c', 'exec 3<&0; cat <&3 >/dev/null & echo $!; exec sleep 30'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const said: unknown[] = await once(parent.stdout, 'data');
    const zombie = Number(String(said[0]).trim());
    expect(await until(() => listed('args', parent.pid) === 'sleep 30', 5000)).toBe(true);
    parent.stdin.end();
    expect(await until(() => listed('stat', zombie).startsWith('Z'), 5000)).toBe(true);
    // Signal 0 alone still answers for it — the case reaches the zombie, not a pid already gone.
    expect([living(zombie, undefined, () => false), living(zombie)]).toEqual([true, false]);
    await writeFile(file, String(zombie));
    expect(daemonBehind(file)).toBeNull();
    parent.kill('SIGKILL');
    await once(parent, 'exit');
    await rm(dir, { recursive: true, force: true });
  });
});
