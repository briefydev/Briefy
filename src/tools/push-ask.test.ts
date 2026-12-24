// A push asks at git's own signal, whatever form of the line starts it, and the repository's own hooks still run.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { branchesIn, remotePair, went } from './fixture.js';
import { pushAsks, pushSaid, runsConfigHooks, type Push } from './push-ask.js';
import { gitIn, tempDir } from '../workers/fixture.js';

/** What git said of a push that did not go. */
const whyNot = (cwd: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<string> =>
  new Promise((done) => { execFile('git', [...args], { cwd, env: { ...process.env, ...env } }, (_e, _out, said) => { done(said); }); });

describe('a push asked at git’s own signal', () => {
  it('asks once per push, through an alias too, with what it sends and where: a no keeps it off the remote', async () => {
    const { work, remote } = await remotePair();
    const ownHook = join(work, 'own-hook-ran');
    writeFileSync(join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch ${JSON.stringify(ownHook)}\n`);
    chmodSync(join(work, '.git', 'hooks', 'pre-push'), 0o755);
    const asked: Push[] = [], answers = [false, true];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(answers.shift() === true ? null : 'not pushed: denied by user'); });
    try {
      expect(await went(work, ['-c', 'alias.ship=push', 'ship', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect(branchesIn(remote)).toBe('main');
      expect(asked).toEqual([0, 1].map(() => ({ at: realpathSync(work), remote: 'origin', url: remote, refs: [expect.stringMatching(/^HEAD [0-9a-f]{40} refs\/heads\/main [0-9a-f]{40}$/u)] })));
      expect(pushSaid(asked[0] ?? { at: '', remote: '', url: '', refs: [] })).toBe(`it publishes: git sends HEAD to refs/heads/main to origin (${remote})`);
      expect(existsSync(ownHook)).toBe(true);
    } finally { await pushes.close(); }
  });

  it.each(['repository’s', 'user’s'])('asks at a script’s push whatever the %s git configuration for hooks says', async (whose) => {
    const { work, remote } = await remotePair(), own = join(work, '..', 'own-config');
    writeFileSync(own, '');
    writeFileSync(join(work, 'ship.sh'), 'git push origin HEAD:main\n');
    const at = whose === 'user’s' ? ['--file', own] : [], counted = { asks: 0 };
    const pushes = await pushAsks(() => { counted.asks += 1; return Promise.resolve('not pushed: denied by user'); });
    try {
      for (const key of ['hook.briefy-push.enabled', 'hook.pre-push.enabled']) {
        gitIn(work, ['config', ...at, key, 'false']);
        expect(await went(work, ['-c', 'alias.ship=!sh ship.sh', 'ship'], { ...pushes.env, GIT_CONFIG_GLOBAL: own })).toBe(false);
        gitIn(work, ['config', ...at, '--unset', key]);
      }
      expect([counted.asks, branchesIn(remote)]).toEqual([2, '']);
    } finally { await pushes.close(); }
  });

  it('says to git’s own output why a push did not go', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.resolve('not pushed: it holds a secret'));
    try {
      expect(await whyNot(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toContain('not pushed: it holds a secret');
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });

  it('refuses a push once its run is over, at once and with no card', async () => {
    const { work, remote } = await remotePair();
    const asked: Push[] = [];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(null); });
    await pushes.close();
    expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
    expect([asked, branchesIn(remote)]).toEqual([[], '']);
  });

  it('refuses a push whose card could not be raised', async () => {
    const { work, remote } = await remotePair();
    const pushes = await pushAsks(() => Promise.reject(new Error('the turn is over')));
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
    } finally { await pushes.close(); }
  });
});

describe('whether a git runs the push signal', () => {
  it('says yes only where a shell ran the hook set in config, never for a git that says its arguments back', async () => {
    const dir = await tempDir();
    const git = (name: string, body: string): string => { const file = join(dir, name); writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); return file; };
    const runs = git('runs', 'for a in "$@"; do case "$a" in hook.briefy-probe.command=*) sh -c "${a#hook.briefy-probe.command=}";; esac; done');
    const echoes = git('echoes', 'echo "$@"; echo "$@" >&2');
    expect(await Promise.all([runs, echoes, join(dir, 'none')].map(runsConfigHooks))).toEqual([true, false, false]);
  });
});

