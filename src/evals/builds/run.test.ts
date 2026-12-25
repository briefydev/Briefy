// The driver of the real builds writes in the home it runs in, so it stops before it touches one that is not a throwaway.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect } from 'vitest';
import { onHost } from '../../workers/jail-fixture.js';

const DRIVER = join(import.meta.dirname, 'run.sh');
const LINK = join('.local', 'bin', 'briefy'), VERSION = join('.local', 'share', 'briefy', 'versions', '0.0.0');

describe('the driver of the real builds', () => {
  let home = '';
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'briefy-driver-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });
  const there = (): readonly string[] => readdirSync(home, { recursive: true }).map(String).toSorted();
  /** The driver run in that home, on a machine of that kind, and what it said and left there. */
  const ran = (machine: Readonly<Record<string, string>>) => {
    const run = spawnSync('sh', [DRIVER, 'java', 'without'], { cwd: home, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, RUNNER_TEMP: join(home, 'temp'), ...machine } });
    return { code: run.status, said: run.stderr, there: there() };
  };

  for (const { kind, machine } of [{ kind: 'names no kind', machine: {} }, { kind: 'is not GitHub’s', machine: { RUNNER_ENVIRONMENT: 'self-hosted' } }]) {
    onHost(`stops with one line and writes nothing on a machine that ${kind}`, () => {
      mkdirSync(join(home, 'against', 'src', 'evals', 'builds'), { recursive: true });
      const before = there();
      expect(ran(machine)).toEqual({ code: 1, said: 'run.sh: runs on GitHub\'s own machines only, since it installs a Briefy in the home\n', there: before });
    });
  }

  onHost('stops where a Briefy is installed, and leaves its link as it is, one that leads nowhere too', () => {
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    symlinkSync(join(home, 'gone'), join(home, LINK));
    const before = there();
    expect(ran({ RUNNER_ENVIRONMENT: 'github-hosted' })).toEqual({ code: 1, said: `run.sh: ${join(home, LINK)} is there already\n`, there: before });
    expect(readlinkSync(join(home, LINK))).toBe(join(home, 'gone'));
  });

  onHost('stops where the version it would write is there', () => {
    mkdirSync(join(home, VERSION), { recursive: true });
    const before = there();
    expect(ran({ RUNNER_ENVIRONMENT: 'github-hosted' })).toEqual({ code: 1, said: `run.sh: ${join(home, VERSION)} is there already\n`, there: before });
  });
});
