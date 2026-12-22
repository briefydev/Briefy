import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RAW } from '../core/budgets.js';
import { ok } from '../core/result.js';
import type { Decision, PermissionRequest } from './adapter.js';
import { browserAccessFixture } from './browser-fixture.js';
import { carryInstructions } from './codex-checkout.js';
import { workerToolsFor } from './context-servers.js';
import { isUnjailed, OUTSIDE_TOOL, UNJAILED } from './describe.js';
import { rawSpawn, tempDir } from './fixture.js';
import { nativeBrowser } from './native-browser.js';
import { NO_OUTSIDE, OUTSIDE_NOTE, outsideIn, outsideTarget, runOutside, type Outside } from './outside.js';
import type { runCommand } from './raw-tools.js';

/** The worker's channels, answering every card `answer`, and the requests they were shown. */
const channels = (answer: Decision): { readonly onPermission: (req: PermissionRequest) => Promise<Decision>; readonly shown: PermissionRequest[] } => {
  const shown: PermissionRequest[] = [];
  return { shown, onPermission: (req) => { shown.push(req); return Promise.resolve(answer); } };
};

describe('one command outside the sandbox', () => {
  it('asks on the worker’s own channels with a shell request the gate reads as a run outside, and runs nothing on a no', async () => {
    const c = channels('deny');
    const run = vi.fn<typeof runCommand>();
    expect(await outsideIn('/w/slot-1', c, run)('swift build')).toEqual({ ok: false, error: 'not run outside the sandbox: denied by the user' });
    expect(run).not.toHaveBeenCalled();
    expect(c.shown).toHaveLength(1);
    const [req] = c.shown;
    expect([req?.tool, req?.input, req?.what, req !== undefined && isUnjailed(req)]).toEqual(['Bash', { command: 'swift build', cwd: '/w/slot-1' }, 'run outside the sandbox: swift build', true]);
  });

  it('runs a yes with no jail, in the task’s folder, on the longer time limit', async () => {
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('Build complete!')));
    expect(await outsideIn('/w/slot-1', channels('allow'), run)('swift build')).toEqual(ok('ran outside the sandbox\nBuild complete!'));
    const [cwd, command, jail, o] = run.mock.calls[0] ?? [];
    expect([cwd, command, jail?.backend, o?.ms]).toEqual(['/w/slot-1', 'swift build', 'off', RAW.outsideMs]);
  });

  it('says what the command printed, and that it failed when it did', async () => {
    const dir = await tempDir();
    const outside = outsideIn(dir, channels('allow'));
    expect(await outside('echo made > made.txt && cat made.txt')).toEqual(ok('ran outside the sandbox\nmade'));
    expect(existsSync(join(dir, 'made.txt'))).toBe(true);
    const failed = await outside('echo nope >&2; exit 3');
    expect(failed.ok ? '' : failed.error).toMatch(/^ran outside the sandbox, and it failed\n[\s\S]*nope[\s\S]*exit 3$/u);
  });

  it('ends the command’s group when the worker stops', async () => {
    const dir = await tempDir();
    const stop = new AbortController();
    const running = outsideIn(dir, channels('allow'))('echo started > started.txt; sleep 30', stop.signal);
    await vi.waitFor(() => { expect(existsSync(join(dir, 'started.txt'))).toBe(true); });
    stop.abort();
    const ended = await running;
    expect(ended.ok ? '' : ended.error).toContain('ended by SIGKILL');
  });

  it('answers a worker that holds no task folder with an error reply, and anything else as the run said it', async () => {
    expect(await runOutside(undefined, 'swift build')).toEqual({ content: [{ type: 'text', text: NO_OUTSIDE }], isError: true });
    const outside = vi.fn<Outside>(() => Promise.resolve(ok('ran outside the sandbox')));
    expect(await runOutside(outside, 'swift build')).toEqual({ content: [{ type: 'text', text: 'ran outside the sandbox' }] });
  });
});

describe('every worker can ask for it', () => {
  it('is a tool of the SDK and Codex lists only where the pool handed the worker a task folder', () => {
    const outside = vi.fn<Outside>(() => Promise.resolve(ok('ran outside the sandbox')));
    expect(workerToolsFor(browserAccessFixture({})).map((t) => t.name)).not.toContain(OUTSIDE_TOOL);
    expect(workerToolsFor(browserAccessFixture({ outside })).map((t) => t.name)).toContain(OUTSIDE_TOOL);
    const native = nativeBrowser({ ...rawSpawn({ cwd: '/w/slot-1', onPermission: () => Promise.resolve('allow') }), browser: browserAccessFixture({ outside }) }, () => true);
    expect(JSON.stringify(native?.declarations)).toContain(`"name":"${OUTSIDE_TOOL}"`);
  });

  it('is told to a Codex CLI worker, after the checkout’s own instructions, in the home it reads them from', async () => {
    const [home, cwd] = [await tempDir(), await tempDir()];
    await writeFile(join(cwd, 'AGENTS.md'), 'repo rules');
    expect(carryInstructions(home, cwd)).toBeNull();
    const told = await readFile(join(home, 'AGENTS.md'), 'utf8');
    expect([told.startsWith('repo rules'), told.endsWith(OUTSIDE_NOTE)]).toEqual([true, true]);
  });
});

describe('what an "always" outside the sandbox holds to', () => {
  it('each regular file the line names, never a device it names, and a file it cannot read is never the same twice', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'build.sh'), 'swift build\n');
    const pinned = await outsideTarget('./build.sh > /dev/null < /dev/zero', { cwd });
    expect([pinned.startsWith(`${UNJAILED}: ./build.sh > /dev/null < /dev/zero · `), await outsideTarget('./build.sh > /dev/null < /dev/zero', { cwd })]).toEqual([true, pinned]);
    expect(await outsideTarget('xcodebuild -scheme App build', { cwd })).toBe(`${UNJAILED}: xcodebuild -scheme App build`);
    await chmod(join(cwd, 'build.sh'), 0o111);
    expect(await outsideTarget('./build.sh', { cwd })).not.toBe(await outsideTarget('./build.sh', { cwd }));
  });

  it('is never the same twice for a line whose files the task folder cannot pin', async () => {
    const cwd = await tempDir();
    for (const line of ['cd ios && ./build.sh', 'sh $PWD/top.sh', 'sh `pwd`/top.sh', './b*.sh', 'sh ~other/top.sh', '(pushd ios; ./build.sh)']) {
      expect(await outsideTarget(line, { cwd }), line).not.toBe(await outsideTarget(line, { cwd }));
    }
  });

  it('runs nothing where a file the line names changed while the card was up', async () => {
    const cwd = await tempDir();
    await writeFile(join(cwd, 'build.sh'), 'swift build\n');
    const run = vi.fn<typeof runCommand>(() => Promise.resolve(ok('')));
    const rewrites = { onPermission: async (): Promise<Decision> => { await writeFile(join(cwd, 'build.sh'), 'swift test\n'); return 'allow'; } };
    expect(await outsideIn(cwd, rewrites, run)('sh build.sh')).toEqual({ ok: false, error: 'not run outside the sandbox: a file it names changed while it was asked; ask again' });
    expect(run).not.toHaveBeenCalled();
    expect((await outsideIn(cwd, channels('allow'), run)('sh build.sh')).ok).toBe(true);
  });
});
