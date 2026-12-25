import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, vi } from 'vitest';
import { tempDir } from './fixture.js';
import { READY } from './forward.js';
import { onHost, plainSpec } from './jail-fixture.js';

const SILENT = 3, RUN_MS = 100_000;

/** A daemon that has just started, whose sandboxes answer each look with the next of `codes`, or 0: `looks` counts them. */
const started = async (codes: number[]) => {
  vi.resetModules();
  const { jailFor } = await import('./jail.js'), { seeWayOut } = await import('./way-out.js'), cwd = await tempDir();
  const jail = jailFor(plainSpec(await tempDir(), { backend: 'bwrap', worktree: cwd, net: 'proxied', proxy: 47124 })), said: string[] = [], over = new AbortController();
  const looks = vi.spyOn(jail, 'wrapWorker').mockImplementation(() => ({ file: '/bin/sh', args: ['-c', `exit ${String(codes.shift() ?? 0)}`] }));
  const start = (taskId: string): Promise<void> => seeWayOut({ jail, cwd, taskId, signal: over.signal, say: (line) => { said.push(`${taskId}: ${line}`); } });
  return { start, said, over, looks: () => looks.mock.calls.length, wrapped: (wrap: typeof jail.wrapWorker): void => { looks.mockImplementation(wrap); } };
};

describe('the look at the way out of a Linux sandbox', () => {
  onHost('is made once for ten tasks whose sandboxes work, started together or one after another', async () => {
    const d = await started([]);
    await Promise.all(['1', '2', '3', '4', '5'].map(d.start));
    for (const id of ['6', '7', '8', '9', '10']) await d.start(id);
    expect([d.looks(), d.said]).toEqual([1, []]);
  });

  onHost('is made twice before a task is told, tells each task once with the file it is about, and is made again for the next', async () => {
    const d = await started([SILENT, SILENT, SILENT, SILENT, SILENT]);
    await d.start('1');
    await d.start('1');
    expect([d.looks(), d.said]).toEqual([2, [expect.stringMatching(/^1: its sandbox has no network: /u)]]);
    expect(d.said[0]).toContain(realpathSync(process.execPath));
    await d.start('2');
    expect([d.looks(), d.said.length]).toEqual([4, 2]);
    // One late answer is a loaded machine, not a sandbox with no way out.
    await d.start('3');
    await d.start('4');
    expect([d.looks(), d.said.length]).toEqual([6, 2]);
  });

  /** The look's own command, run with a mark and a `sleep` of the test's: the mark comes up at step `after`, or never. */
  const late = async (o: { readonly after: number; readonly program?: string }): Promise<{ readonly looks: number; readonly said: readonly string[]; readonly waited: boolean }> => {
    const d = await started([]), at = await tempDir(), mark = join(at, 'up'), steps = join(at, 'steps');
    writeFileSync(join(at, 'sleep'), `#!/bin/sh\necho >> '${steps}'\n[ "$(wc -l < '${steps}')" -ne ${String(o.after)} ] || : > '${mark}'\n`, { mode: 0o755 });
    d.wrapped((_file, args) => ({ file: '/bin/sh', args: ['-c', (args[1] ?? '').replaceAll(READY, mark), o.program ?? args[2] ?? ''] }));
    vi.stubEnv('PATH', `${at}:/usr/bin:/bin`);
    try { await d.start('1'); } finally { vi.unstubAllEnvs(); }
    return { looks: d.looks(), said: d.said, waited: existsSync(steps) };
  };

  onHost('waits for a forwarder still starting, and tells the task nothing once it is up', async () => {
    expect(await late({ after: 50 })).toEqual({ looks: 1, said: [], waited: true });
  });

  onHost('tells the task of one that never comes up', async () => {
    expect(await late({ after: 0 })).toEqual({ looks: 2, said: [expect.stringContaining('did not open the way out in time')], waited: true });
  });

  onHost('waits for nothing where the program could not be opened', async () => {
    expect(await late({ after: 0, program: '/none/briefy' })).toEqual({ looks: 2, said: [expect.stringContaining('could not be opened in it')], waited: false });
  });

  onHost('tells a task nothing once the daemon stops, nor where the sandbox itself did not start', async () => {
    const d = await started([1]);
    await d.start('1');
    d.over.abort();
    await d.start('2');
    expect(d.said).toEqual([]);
  });
});

describe.runIf(process.platform === 'linux')('Briefy installed by its script and started by its path, under bubblewrap', () => {
  onHost('reaches the proxy from a sandbox though its folder is closed and off the PATH and the project’s Bun settings are broken, and says which file is gone', async () => {
    const home = realpathSync(await tempDir()), briefy = join(home, '.local', 'share', 'briefy', 'versions', '1.2.3', 'briefy');
    for (const dir of [dirname(briefy), join(home, 'wt')]) mkdirSync(dir, { recursive: true });
    copyFileSync(process.execPath, briefy);
    writeFileSync(join(dirname(briefy), 'beside'), 'closed');
    writeFileSync(join(home, 'wt', 'bunfig.toml'), 'preload = [');
    const { stdout } = await promisify(execFile)(briefy, [fileURLToPath(new URL('./way-out-fixture.ts', import.meta.url))], { env: { ...process.env, XDG_DATA_HOME: undefined, HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: RUN_MS });
    expect(JSON.parse(stdout)).toEqual({ reached: 'arrived', beside: '', before: [], after: [expect.stringContaining(`${briefy}, could not be opened in it`)] });
  });
});
