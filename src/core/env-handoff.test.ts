import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import { onHost } from '../workers/jail-fixture.js';

const HANDOFF = new URL('./env-handoff.ts', import.meta.url).pathname;

/** The environment a process was started with, as any other process of the user reads it from the kernel. */
const startedEnv = (pid: number): string =>
  process.platform === 'linux' ? readFileSync(`/proc/${String(pid)}/environ`, 'utf8') : execFileSync('ps', ['-wwE', '-p', String(pid), '-o', 'command=']).toString();

describe('a long-lived process hands its secrets over', () => {
  // Security pass, 2026-09-25: a jailed worker read the daemon's API keys out of the kernel (KERN_PROCARGS2), and no
  // seatbelt rule stops it — the environment a process starts with is readable by the user's every process.
  onHost('keeps them in its memory, shows none to the kernel, and leaves no file behind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-'));
    const home = join(dir, 'home');
    mkdirSync(home);
    const script = join(dir, 'lives.mts');
    writeFileSync(script, [
      `import { handOff } from ${JSON.stringify(HANDOFF)};`,
      `await handOff((name) => name === 'SOME_TOKEN', ${JSON.stringify(home)});`,
      "process.stdout.write(`${JSON.stringify({ pid: process.pid, token: process.env['SOME_TOKEN'] ?? null, path: process.env['PATH'] !== undefined })}\\n`);",
      'setTimeout(() => undefined, 10_000);',
    ].join('\n'));
    const child = spawn(process.execPath, [script], { env: { ...process.env, SOME_TOKEN: 'hunter2-kept' }, stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      const line = await new Promise<string>((resolve) => { createInterface({ input: child.stdout }).once('line', resolve); });
      const said = z.object({ pid: z.number(), token: z.string().nullable(), path: z.boolean() }).parse(JSON.parse(line));
      expect(said).toEqual({ pid: child.pid, token: 'hunter2-kept', path: true });
      expect(startedEnv(said.pid)).not.toContain('hunter2-kept');
      expect(readdirSync(home)).toEqual([]);
    } finally {
      child.kill();
    }
  });
});
