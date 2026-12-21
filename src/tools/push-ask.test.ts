// A push asks at git's own signal, whatever form of the line starts it, and the repository's own hooks still run.
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { branchesIn, remotePair } from './fixture.js';
import { pushAsks, pushSaid, type Push } from './push-ask.js';

/** Whether git, run with `env` added, ended well. */
const went = (cwd: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<boolean> =>
  new Promise((done) => { execFile('git', [...args], { cwd, env: { ...process.env, ...env } }, (e) => { done(e === null); }); });

describe('a push asked at git’s own signal', () => {
  it('asks once per push, through an alias too, with what it sends and where: a no keeps it off the remote', async () => {
    const { work, remote } = await remotePair();
    const ownHook = join(work, 'own-hook-ran');
    writeFileSync(join(work, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch ${JSON.stringify(ownHook)}\n`);
    chmodSync(join(work, '.git', 'hooks', 'pre-push'), 0o755);
    const asked: Push[] = [], answers = [false, true];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(answers.shift() ?? false); });
    try {
      expect(await went(work, ['-c', 'alias.ship=push', 'ship', 'origin', 'HEAD:main'], pushes.env)).toBe(false);
      expect(branchesIn(remote)).toBe('');
      expect(await went(work, ['push', 'origin', 'HEAD:main'], pushes.env)).toBe(true);
      expect(branchesIn(remote)).toBe('main');
      expect(asked).toEqual([0, 1].map(() => ({ remote: 'origin', url: remote, refs: [expect.stringMatching(/^HEAD [0-9a-f]{40} refs\/heads\/main [0-9a-f]{40}$/u)] })));
      expect(pushSaid(asked[0] ?? { remote: '', url: '', refs: [] })).toBe(`it publishes: git sends HEAD to refs/heads/main to origin (${remote})`);
      expect(existsSync(ownHook)).toBe(true);
    } finally { await pushes.close(); }
  });

  it('refuses a push once its run is over, at once and with no card', async () => {
    const { work, remote } = await remotePair();
    const asked: Push[] = [];
    const pushes = await pushAsks((p) => { asked.push(p); return Promise.resolve(true); });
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
