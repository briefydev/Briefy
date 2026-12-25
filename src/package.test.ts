// The package's own scripts, run the way npm runs them, where npm runs them: a clone, a ZIP of one, and a package
// installed under somebody else's repository. `prepare` pointed git at `.githooks` unasked, so outside a clone it
// exited 128 and took `npm ci` and `npm pack` down with it — and inside another repository it would have pointed
// THAT repository's hooks at a folder it does not have.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect } from 'vitest';
import { onHost } from './workers/jail-fixture.js';

const root = join(import.meta.dirname, '..');
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A copy of what a download of the package holds that `prepare` and `pack` read: its manifest and its launcher. */
const unpacked = (into: string): string => {
  mkdirSync(join(into, 'bin'), { recursive: true });
  copyFileSync(join(root, 'package.json'), join(into, 'package.json'));
  copyFileSync(join(root, 'bin', 'briefy.js'), join(into, 'bin', 'briefy.js'));
  return into;
};
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-package-'));
  made.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const hooksPath = (cwd: string): string => spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd, encoding: 'utf8' }).stdout.trim();
const npm = (cwd: string, ...args: string[]): { readonly code: number | null; readonly said: string } => {
  const r = spawnSync('npm', args, { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, npm_config_update_notifier: 'false' } });
  return { code: r.status, said: `${r.stdout}${r.stderr}` };
};

/** The flags Briefy's launcher in `at` gives bun. */
const ownSettings = (at: string): readonly string[] => ['--config', '--env-file'].map((flag) => `${flag}=${join(at, 'bin', 'bunfig.toml')}`);

describe("a checkout's own settings for bun", () => {
  onHost('are what its launcher starts the sources with', () => {
    const dir = unpacked(realpathSync(fresh()));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'cli.ts'), '');
    writeFileSync(join(dir, 'bun'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const said = execFileSync('node', [join(dir, 'bin', 'briefy.js'), 'doctor'], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}` } });
    expect(said.trim().split('\n')).toEqual([...ownSettings(dir), join(dir, 'bin', '..', 'src', 'cli.ts'), 'doctor']);
  });

  onHost('are what the sources start the daemon with', () => {
    const file = join(fresh(), 'daemon.ts');
    writeFileSync(file, `import { self } from '${join(root, 'src', 'core', 'runtime.ts')}';\nconsole.log(JSON.stringify(self('daemon').args));\n`);
    const said = execFileSync(process.execPath, [...ownSettings(root), file], { encoding: 'utf8' });
    expect(JSON.parse(said)).toEqual([...ownSettings(root), join(root, 'src', 'cli.ts'), 'daemon']);
  });
});

describe('the package scripts', () => {
  onHost('npm pack works from a download with no .git', () => {
    const r = npm(unpacked(fresh()), 'pack', '--dry-run');
    expect(r.code, r.said).toBe(0);
  });

  onHost("prepare leaves an enclosing repository's hooks alone", () => {
    const outer = fresh();
    git(outer, 'init', '-q', '-b', 'main');
    const inside = unpacked(join(outer, 'lib', 'node_modules', 'briefy'));
    expect(npm(inside, 'run', 'prepare').code).toBe(0);
    expect(hooksPath(outer)).toBe('');
  });

  onHost("prepare points a clone's own hooks at .githooks", () => {
    const clone = unpacked(fresh());
    git(clone, 'init', '-q', '-b', 'main');
    expect(npm(clone, 'run', 'prepare').code).toBe(0);
    expect(hooksPath(clone)).toBe('.githooks');
  });
});
