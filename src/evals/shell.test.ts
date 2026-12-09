import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { killGroup } from '../harness/kill-group.js';
import { attempt, ok, tryCatch, type Result } from '../core/result.js';
import { socketTooLong } from '../core/paths.js';

const source = await readFile('scripts/evals.sh', 'utf8');
const fn = (name: string): string => new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(source)?.[0] ?? '';
const functions = ['eval_budget', 'eval_group', 'run_one'].map(fn).join('\n');
const footer = source.slice(source.indexOf('failed=""\n'));

const run = async (script: string, root: string): Promise<{ code: number | null; out: string }> => {
  const child = spawn('bash', ['-c', `set -uo pipefail\n${functions}\n${script}`], {
    cwd: root, detached: true,
    env: { ...process.env, EVALS_RUN: 'bash', EVALS_ROOT: root, EVALS_MARKS: join(root, 'marks'), EVALS_LOGS: join(root, 'logs') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => { out += text; });
  child.stderr.setEncoding('utf8').on('data', (text: string) => { out += text; });
  // A broken watchdog must fail the test and leave no fake eval behind.
  const cleanup: { stopped: Promise<Result<void, Error>> } = { stopped: Promise.resolve(ok(undefined)) };
  const timer = setTimeout(() => { cleanup.stopped = tryCatch(() => killGroup(child, 'SIGKILL')); }, 12_000);
  try {
    const code = await new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    return { code, out };
  } finally {
    clearTimeout(timer);
    const earlier = await cleanup.stopped;
    await killGroup(child, 'SIGKILL');
    if (!earlier.ok) throw earlier.error;
  }
};

const fixture = async (): Promise<string> => {
  const root = await tempDir();
  await Promise.all(['marks', 'logs', 'src/evals'].map((dir) => mkdir(join(root, dir), { recursive: true })));
  return root;
};

const fake = async (root: string, name: string, body: string, budget?: string): Promise<void> => {
  const dir = join(root, 'src/evals', name);
  await mkdir(dir);
  await writeFile(join(dir, 'run.ts'), body);
  if (budget !== undefined) await writeFile(join(dir, 'budget-seconds'), budget);
};

const cleanup = async (root: string): Promise<void> => {
  for (const name of ['leader', 'descendant']) {
    const pid = Number(await readFile(join(root, 'marks', name), 'utf8').catch(() => ''));
    attempt(() => signalPid(pid, 'SIGKILL'));
  }
};

describe('eval budgets (S238)', () => {
  it('leaves room for the pool’s actual socket reserve beneath each CI eval home', async () => {
    const root = /mktemp -d "\$roots\/([^"]+)"/u.exec(source)?.[1];
    const home = /export BRIEFY_HOME="([^"]+)"/u.exec(fn('run_one'))?.[1];
    const scratch = await readFile('src/workers/scratch.ts', 'utf8');
    const hash = /const KEY_CHARS = (\d+);/u.exec(scratch)?.[1];
    const reserve = /const SOCKET_ROOM = (\d+);/u.exec(scratch)?.[1];
    if (root === undefined || home === undefined || hash === undefined || reserve === undefined) throw new Error('eval home or scratch layout not found');
    const refusals = ['/Users/runner', '/home/runner', '/private/tmp'].flatMap((base) =>
      ['e50', 'e163'].map((e) => {
        const path = home.replace('$EVALS_ROOT', join(base, root)).replace('$e', e);
        return socketTooLong(join(path, 'tmp', 'h'.repeat(Number(hash)), 's'.repeat(Number(reserve))));
      }),
    ).filter((reason) => reason !== '');
    expect(refusals).toEqual([]);
  });

  onHost('force-stops a never-ending group, reaps its leader, and keeps three neighbours’ verdicts', async () => {
    const root = await fixture();
    await fake(root, 'eHang', 'trap "" TERM\necho "$$" > "$EVALS_MARKS/leader"\nsh -c \'trap "" TERM; while :; do sleep 1; done\' &\necho "$!" > "$EVALS_MARKS/descendant"\nwait\n', '1');
    for (const name of ['eA', 'eB', 'eC']) {
      await fake(root, name, 'while [ ! -e "$EVALS_MARKS/eHang.timeout" ]; do sleep 0.05; done\necho PASS\n');
    }
    try {
      const result = await run(`export -f eval_budget eval_group run_one
evals="eHang eA eB eC"
set=ci
printf '%s\\n' $evals | xargs -P 4 -n 1 bash -c 'run_one "$1"' _
${footer}`, root);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/eHang\s+FAIL/u);
      expect(result.out).toContain('eHang: timed out after 1 s');
      expect(result.out).toMatch(/failed: eHang\n$/u);
      for (const name of ['eA', 'eB', 'eC']) expect(result.out).toMatch(new RegExp(`${name}\\s+ok\\s+\\d+s\\s+PASS`, 'u'));
      expect(await readFile(join(root, 'logs/eHang.log'), 'utf8')).toMatch(/timed out after 1 s\n$/u);
      for (const name of ['leader', 'descendant']) {
        const pid = Number(await readFile(join(root, 'marks', name), 'utf8'));
        expect(ended(pid)).toBe(true);
      }
    } finally { await cleanup(root); }
  });

  onHost('uses declared and default budgets, keeps the scale duration, and refuses invalid input before starting', async () => {
    const root = await fixture();
    await fake(root, 'eOwn', 'echo PASS\n', '17\n');
    await fake(root, 'eBad', 'echo started > "$EVALS_MARKS/started"\n', '0');
    const result = await run(`eval_budget eOwn
BRIEFY_EVAL_SET=ci eval_budget eDefault
BRIEFY_EVAL_SET=vendor eval_budget eDefault
BRIEFY_EVAL_SET=vendor eval_budget eOwn
BRIEFY_E171_MINUTES=2 eval_budget e171
run_one eBad
test ! -e "$EVALS_MARKS/started" && test -e "$EVALS_MARKS/eBad"
cat "$EVALS_LOGS/eBad.log"`, root);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/^17\n300\n10800\n17\n11850\n/u);
    expect(result.out).toContain('invalid time budget');
    expect(result.out).toContain('eBad');
    expect(await readdir(join(root, 'marks'))).toEqual(['eBad']);
  });
});
