// A worker never moves its HEAD (proof runs 10 and 11, 2026-09-26): a switch or a checkout of a branch is refused
// before it runs, with the way out; a file restore, a merge and another repository's git are left alone.
import { afterAll, describe, expect, it } from 'vitest';
import { quoted } from '../core/shell.js';
import { forbidHook } from './claude-stream.js';
import { HEAD_REFUSAL, keepingHead } from './head-guard.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'head-guard-'));
mkdirSync(join(root, 'src'));
writeFileSync(join(root, 'a.ts'), '');
writeFileSync(join(root, 'src', 'b.ts'), '');
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const guard = keepingHead(root, () => null);
const run = (command: string, tool = 'Bash'): string | null => guard(tool, { command });

describe('a worker never moves its HEAD', () => {
  it.each([
    ['git checkout fix/pr-12-login-form'],
    ['git fetch origin && git checkout fix/pr-12-login-form && git merge origin/main'],
    ['git switch fix/pr-12-login-form'],
    ['git switch -c feat/x'],
    ['git switch --detach origin/main'],
    ['git checkout -b feat/x'],
    ['git checkout -B feat/x origin/main'],
    ['git checkout --detach'],
    ['git checkout -'],
    ['git checkout origin/main'],
    ['git checkout "fix/pr-12"'],
    ['git checkout fix/pr-12 2>&1 | tail -5'],
    ['git -C . checkout main'],
    ['git -c advice.detachedHead=false checkout main'],
    ['GIT_TRACE=1 git switch main'],
    ['cd src && git checkout main'],
    ['bash -c "git switch main"'],
    ['gh pr checkout 12'],
  ])('refuses %s', (command) => {
    expect(run(command)).toBe(HEAD_REFUSAL);
  });

  it.each([
    ['git checkout -- a.ts'],
    ['git checkout a.ts'],
    ['git checkout .'],
    ['git checkout src/b.ts'],
    ['cd src && git checkout b.ts'],
    ['git checkout origin/main -- a.ts'],
    ['git checkout origin/main a.ts src/b.ts'],
    ['git checkout -p a.ts'],
    ['git checkout --theirs -- a.ts'],
    ['git checkout'],
    ['git merge origin/main'],
    ['git status && git log --oneline -3'],
    ['git restore a.ts'],
    ['git checkout-index -a'],
    ['echo "git switch main"'],
    ['cd /tmp/scratch && git init && git checkout -b main'],
    ['git -C /tmp/scratch switch main'],
    ['cd "$SCRATCH" && git switch main'],
    ['gh pr view 12'],
  ])('leaves %s', (command) => {
    expect(run(command)).toBeNull();
  });

  it('takes a quoted folder by its very name', () => {
    const said = (at: string, folder: string): string | null => keepingHead(at, () => null)('Bash', { command: `cd ${quoted(folder)} && git switch main` });
    expect([['/work/my app', '/work/my app/src'], ['/work/it\'s', '/work/it\'s/src'], [root, join(root, 'src', '$id')], [root, 'src/[slug]']].map(([at = '', folder = '']) => said(at, folder))).toEqual(Array.from({ length: 4 }, () => HEAD_REFUSAL));
    expect(said('/work/my app', '/work/my')).toBeNull();
  });

  it.each(['if [ -d /tmp/x ]; then cd /tmp/x; git checkout main; fi', '{ cd /tmp/x; git checkout main; }', '! cd /tmp/x; git checkout main', 'A=b cd /tmp/x; git checkout main', 'cd "/tmp/x" && git checkout main'])('follows the folder of %s, and refuses the same line for its own checkout', (line) => {
    expect(run(line)).toBeNull();
    expect(run(line.replace(/\/tmp\/x/gu, join(root, 'src')))).toBe(HEAD_REFUSAL);
  });

  it('reads only a shell call, and the owner’s rule answers first', () => {
    expect(run('git switch main', 'Read')).toBeNull();
    expect(run('git switch main', 'write_file')).toBeNull();
    expect(keepingHead(root, () => 'never touch git')('Bash', { command: 'git switch main' })).toBe('never touch git');
  });

  // Each route's own spelling of its shell (audit at 2e70869c, 2026-11-16): the raw API workers' tool is `bash`, which
  // the guard never read; a Codex hook says `Bash` (measured on CLI 0.166.0); a Codex item says `command`.
  it.each([['Bash'], ['bash'], ['command']])('refuses a switch from the %s tool', (tool) => {
    expect(run('git checkout -b x', tool)).toBe(HEAD_REFUSAL);
    expect(run('git status', tool)).toBeNull();
  });

  it('reads a command from the folder the CLI is in, and one in the checkout as it is written', async () => {
    const read: unknown[] = [];
    const hook = forbidHook({ cwd: root, forbid: (tool, input) => { read.push(input); return guard(tool, input); } });
    const refused = async (command: string, cwd: string): Promise<boolean> => {
      const said = await hook({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '', cwd, tool_name: 'Bash', tool_input: { command, timeout: 1 }, tool_use_id: 'u' }, 'u', { signal: new AbortController().signal });
      return JSON.stringify(said).includes(HEAD_REFUSAL);
    };
    const src = join(root, 'src');
    expect([await refused('cd .. && git switch main', src), await refused('git checkout b.ts', src), await refused('git status', src)]).toEqual([true, false, false]);
    expect([await refused('cd .. && git switch main', root), await refused('git checkout b.ts', root), await refused('git status', root)]).toEqual([false, true, false]);
    expect(read.at(-1)).toEqual({ command: 'git status', timeout: 1 });
    // A word that is a folder at the top and a branch: in a folder that has none by that name, it is the branch.
    expect([await refused('git checkout src', src), await refused('git checkout src', root)]).toEqual([true, false]);
  });

  it('says what to do instead', () => {
    expect(HEAD_REFUSAL).toContain('commit where HEAD is');
    expect(HEAD_REFUSAL).toContain('git merge <ref>');
    expect(HEAD_REFUSAL).toContain('git checkout -- <path>');
  });
});
