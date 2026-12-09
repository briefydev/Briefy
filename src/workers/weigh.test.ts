// P15: what a worker weighs is read, not guessed. The pool finds a spare by the checkout it runs in.
import { spawn } from 'node:child_process';
import { describe, expect } from 'vitest';
import { commandsOf, residentOf, weighBy } from './weigh.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { killGroup } from '../harness/kill-group.js';

const MB = 1_048_576;

describe('a worker’s resident memory', () => {
  onHost('is every process this one started in the checkout, and everything under them', async () => {
    const checkout = await tempDir();
    const elsewhere = await tempDir();
    // A shell that stays a parent (the `wait` keeps it from exec-ing its child), with a node process under it that says
    // when it is up: one read then, never a `ps` every few milliseconds beside a busy suite.
    const shell = spawn('/bin/sh', ['-c', `"${process.execPath}" -e "process.stdout.write('up');setInterval(() => undefined, 1000)" & wait`], { cwd: checkout, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    await new Promise((resolve) => shell.stdout.once('data', resolve));
    // Which processes count is what this asks, so they are weighed as the kernel lists them (`footprint.test.ts` has the
    // footprint): an idle runtime's footprint leaves out the shared pages its resident size counts.
    weighBy({ by: 'resident' });
    const bytes = await residentOf(checkout);
    const nobody = await residentOf(elsewhere);
    weighBy({ by: 'footprint' });
    await killGroup(shell, 'SIGTERM');
    // The shell alone is a megabyte or two; the node process under it is what makes this tens.
    expect(bytes).toBeGreaterThan(10 * MB);
    expect(nobody).toBeNull();
  });
});

describe('a process’s command line', () => {
  onHost('is read for each pid still running, beside one that has gone', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => undefined, 1000)', 'repo-host'], { stdio: 'ignore' });
    const gone = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
    const { pid } = child;
    const gonePid = gone.pid;
    if (pid === undefined || gonePid === undefined) throw new Error('a command-line test process has no pid');
    await new Promise((resolve) => gone.once('exit', resolve));
    const read = await commandsOf([pid, gonePid]);
    child.kill('SIGKILL');
    expect(read.get(pid)).toMatch(/ repo-host$/u);
    expect(read.has(gonePid)).toBe(false);
  });
});
