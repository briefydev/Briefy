// What an earlier life left is given back, and nothing else (task rows 83 and 86): the daemon's own temp folders a day
// on, the run folders before this life makes any, a log past its cap, and a spent task's screenshots and old drops.
import { describe, expect, it, vi } from 'vitest';
import { afterBoot, clearRunFiles, sweepTempLeftovers, trimLogs } from './earlier-life.js';
import { filedTask, freshStore } from './fixture.js';
import { WORKER } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { THIS_FENCE } from '../workers/owned.js';
import { noteRepo } from '../workers/shared-checks.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keeperFiles } from '../workers/keeper-identity.js';
import { scratchKey } from '../workers/scratch.js';

/** A day and a second after now: read once the folders are made, so each of them is older than the day. */
const dayOn = (): number => Date.now() + 86_400_000 + 1000;

describe('the temp dir an earlier life left', () => {
  it('loses a checkout and a probe a day old, and keeps everything else', async () => {
    const dir = await tempDir();
    const made = ['briefy-checkout-AbC123', 'briefy-inspect-XyZ789', 'briefy-review-Q1w2E3', 'someone-elses'];
    for (const name of made) mkdirSync(join(dir, name, 'app'), { recursive: true });
    expect([...(await sweepTempLeftovers(dir, dayOn()))].sort()).toEqual(['briefy-checkout-AbC123', 'briefy-inspect-XyZ789']);
    expect(made.map((name) => existsSync(join(dir, name)))).toEqual([false, false, true, true]);
  });

  it('leaves one made within the day: a gate may still run in it', async () => {
    const dir = await tempDir();
    mkdirSync(join(dir, 'briefy-checkout-Now001', 'app'), { recursive: true });
    expect(await sweepTempLeftovers(dir)).toEqual([]);
    expect(existsSync(join(dir, 'briefy-checkout-Now001', 'app'))).toBe(true);
  });
});

describe('what a run keeps in the home while it lives', () => {
  it('preserves profile folders behind linked run and aged-cleanup roots', async () => {
    const home = await tempDir(), outside = await tempDir(), store = freshStore();
    const profiles = ['tmp', 'drops'].map((name) => join(outside, name, 'codex', 'briefy'));
    for (const [index, name] of ['tmp', 'drops'].entries()) {
      const profile = profiles[index];
      if (profile === undefined) throw new Error('missing synthetic profile');
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, 'auth.json'), 'synthetic sign-in');
      symlinkSync(join(profile, '..'), join(home, name));
    }
    try {
      await clearRunFiles(home);
      await afterBoot({ store, home, tmp: join(home, 'unused'), now: Date.now() + (WORKER.reclaimAfterDays + 1) * 86_400_000 });
      expect(profiles.map((profile) => existsSync(join(profile, 'auth.json')))).toEqual([true, true]);
      expect(profiles.map((profile) => readFileSync(join(profile, 'auth.json'), 'utf8'))).toEqual(['synthetic sign-in', 'synthetic sign-in']);
    } finally { store.close(); }
  });

  it('keeps the live holder’s hook answers, jail launchers and proxy bridges', async () => {
    const home = await tempDir();
    const files = ['answers/room-1/a.ans', 'jails/room-1.sh', 'bridge/egress-4100/s', 'tmp/room-1/kept', 'mcp/dead-token'];
    for (const file of files) { mkdirSync(join(home, file, '..'), { recursive: true }); writeFileSync(join(home, file), 'x'); }
    expect(await clearRunFiles(home, keeperFiles({ pids: [1], from: [], older: [], lost: [], blind: false }))).toBe(1);
    // A holder that did not answer the boot's probe may still use them all (scale step 3): kept as for a live one.
    expect(keeperFiles({ pids: [], from: [], older: [], lost: ['the room holder did not answer'], blind: true })).toEqual(keeperFiles({ pids: [1], from: [], older: [], lost: [], blind: false }));
    expect(files.map((file) => existsSync(join(home, file)))).toEqual([true, true, true, true, false]);
  });

  it('is cleared before this life makes any, and the folders themselves stay', async () => {
    const home = await tempDir();
    const made = ['ptys/room-1.fifo', 'ptys/room-1.tty', 'jails/codex-3.sh', 'mcp/token.json', 'bridge/4100/s', 'tmp/task-1/temp', 'shots/7/a.png'];
    for (const file of made) {
      mkdirSync(join(home, file, '..'), { recursive: true });
      writeFileSync(join(home, file), 'x');
    }
    expect(await clearRunFiles(home, keeperFiles({ pids: [], from: [], older: [], lost: [], blind: false }))).toBe(6);
    expect(made.map((file) => existsSync(join(home, file)))).toEqual([false, false, false, false, false, false, true]);
    expect(['ptys', 'jails', 'mcp', 'bridge', 'tmp'].every((dir) => existsSync(join(home, dir)))).toBe(true);
  });
});

describe('a log', () => {
  it('past its cap is cut back to its newest lines, whole; one under it is left as it is', async () => {
    const dir = await tempDir();
    const [big, small] = [join(dir, 'daemon.log'), join(dir, 'client.log')];
    writeFileSync(big, Array.from({ length: 100 }, (_, i) => `line ${String(i)}`).join('\n') + '\n');
    writeFileSync(small, 'one line\n');
    expect(trimLogs([big, small, join(dir, 'none.log')], { cap: 500, keep: 100 })).toEqual([big]);
    const kept = readFileSync(big, 'utf8');
    expect(kept.length).toBeLessThanOrEqual(100);
    expect(kept.startsWith('line ')).toBe(true);
    expect(kept.endsWith('line 99\n')).toBe(true);
    expect(readFileSync(small, 'utf8')).toBe('one line\n');
  });
});

describe('behind the boot', () => {
  it('removes a spent task’s screenshots, old drops and old copies of the chat’s edits, and keeps a task at work, a recent one and a folder no row names', async () => {
    const home = await tempDir();
    const store = freshStore();
    const ids = Object.fromEntries(['merged', 'done', 'running'].map((state) => [state, filedTask({ store }, state, { state })]));
    for (const id of Object.values(ids)) mkdirSync(join(home, 'shots', id), { recursive: true });
    mkdirSync(join(home, 'shots', 'nobody'), { recursive: true });
    mkdirSync(join(home, 'drops'), { recursive: true });
    writeFileSync(join(home, 'drops', '1-shot.png'), 'png');
    mkdirSync(join(home, 'shots', 'chat'), { recursive: true });
    writeFileSync(join(home, 'shots', 'chat', '1-page.jpg'), 'jpg');
    mkdirSync(join(home, 'edits'), { recursive: true });
    writeFileSync(join(home, 'edits', 'c0ffee'), 'README as it was');
    const weekOn = Date.now() + (WORKER.reclaimAfterDays + 1) * 86_400_000;
    expect(await afterBoot({ store, home, tmp: home, now: Date.now() })).toEqual([]);
    const lines = await afterBoot({ store, home, tmp: home, now: weekOn });
    expect(lines.some((l) => l.includes('screenshots of 2 tasks'))).toBe(true);
    expect(readdirSync(join(home, 'shots')).sort()).toEqual([ids['running'], 'chat', 'nobody'].sort());
    expect(readdirSync(join(home, 'shots', 'chat'))).toEqual([]);
    expect(readdirSync(join(home, 'drops'))).toEqual([]);
    // A copy of a file the chat changed (task row 99): a week on, nobody undoes that change.
    expect(lines.some((l) => l.includes('the copies of 1 file the chat changed'))).toBe(true);
    expect(readdirSync(join(home, 'edits'))).toEqual([]);
  });

  it('removes a check’s throwaway checkout a day old, and keeps one made within the day', async () => {
    const home = await tempDir(), store = freshStore(), cut = join(home, 'checks', 'briefy-checkout-AbC123');
    mkdirSync(join(cut, 'app'), { recursive: true });
    try {
      expect([await afterBoot({ store, home, tmp: home }), existsSync(cut)]).toEqual([[], true]);
      expect([await afterBoot({ store, home, tmp: home, now: dayOn() }), existsSync(cut)]).toEqual([['boot: removed 1 throwaway checkout an earlier daemon left (briefy-checkout-AbC123)'], false]);
    } finally { store.close(); }
  });

  it('removes one a daemon that has gone made at once, and says so', async () => {
    const home = await tempDir(), store = freshStore(), repo = await tempRepo(), maker = process.pid + 1, name = `briefy-checkout-${String(maker)}.AbC123`, cut = join(home, 'checks', name);
    mkdirSync(cut, { recursive: true });
    await noteRepo(cut, repo);
    gitIn(repo, ['worktree', 'add', '-q', '--detach', join(cut, 'app'), 'HEAD']);
    const table = vi.spyOn(THIS_FENCE, 'table').mockResolvedValue(ok([])), cwds = vi.spyOn(THIS_FENCE, 'cwdsOf').mockResolvedValue(new Map([[process.pid, '/']]));
    try {
      expect([await afterBoot({ store, home, tmp: home }), existsSync(cut)]).toEqual([[`boot: removed 1 throwaway checkout an earlier daemon left (${name})`], false]);
    } finally { table.mockRestore(); cwds.mockRestore(); store.close(); }
  });

  // Wave 5: a crash while a room holder lived kept all of `tmp` (`clearRunFiles`), and a worker's scratch with it.
  it('removes a worker’s scratch no task’s checkout holds, once made before this life, and keeps a live task’s', async () => {
    const home = await tempDir(), store = freshStore();
    const live = join(home, 'checkouts', 'live'), kept = scratchKey(live), spent = scratchKey(join(home, 'checkouts', 'gone'));
    filedTask({ store }, 'still at work', { state: 'running', worktree: live });
    for (const key of [kept, spent]) { mkdirSync(join(home, 'tmp', key, 's'), { recursive: true }); mkdirSync(join(home, 'shots', 'pages', key), { recursive: true }); }
    try {
      expect(await afterBoot({ store, home, tmp: home, now: Date.now() - 1000 })).toEqual([]);
      expect(await afterBoot({ store, home, tmp: home, now: dayOn() })).toEqual([`boot: removed 1 worker scratch folder no task holds (${spent})`, `boot: removed the page pictures of 1 checkout no task holds (${spent})`]);
      expect([readdirSync(join(home, 'tmp')), readdirSync(join(home, 'shots', 'pages'))]).toEqual([[kept], [kept]]);
    } finally { store.close(); }
  });

  /** A folder with a read-only one in it, as Go's module cache keeps each module. */
  const lockedIn = (dir: string): string => {
    const locked = join(dir, 'locked');
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, 'kept'), 'kept');
    chmodSync(locked, 0o555);
    return locked;
  };
  it('removes what could not be removed when it was set aside, read-only folders in it too, and nothing a link in it leads to', async () => {
    const home = await tempDir(), outside = await tempDir(), store = freshStore(), now = Date.now();
    const locked = lockedIn(outside), before = String(now - 1000), aside = join(home, 'installs', 'repo-1.aside', `task-2-${before}`);
    const trashed = join(home, 'trash', `task-1-node_modules-${before}`), later = `task-3-${String(now + 3_600_000)}`;
    for (const dir of [trashed, join(home, 'tmp', 'a0b1.spent')]) lockedIn(dir);
    for (const dir of [aside, join(home, 'trash', later), join(home, 'installs', 'repo-1', 'key')]) mkdirSync(dir, { recursive: true });
    symlinkSync(outside, join(trashed, 'out'));
    symlinkSync(outside, join(home, 'trash', `linked-${before}`));
    try {
      const lines = await afterBoot({ store, home, tmp: home, now: Date.now() + 1000 });
      expect(lines.map((line) => line.replace(/\((.*)\)$/u, (_, names: string) => `(${names.split(', ').sort().join(', ')})`))).toEqual(['boot: removed 1 worker scratch folder no task holds (a0b1.spent)', `boot: removed 2 folders Briefy had set aside (linked-${before}, task-1-node_modules-${before})`]);
      // One set aside in this life goes behind its own work; what a checkout held before an install, and a kept install, are no leftovers.
      expect([readdirSync(join(home, 'trash')), existsSync(aside), readdirSync(join(home, 'installs', 'repo-1'))]).toEqual([[later], true, ['key']]);
      expect([readFileSync(join(locked, 'kept'), 'utf8'), statSync(locked).mode & 0o777]).toEqual(['kept', 0o555]);
    } finally { chmodSync(locked, 0o755); store.close(); }
  });

  it('clears nothing through a link where its own trash stood', async () => {
    const home = await tempDir(), outside = await tempDir(), store = freshStore(), now = Date.now(), name = `mine-${String(now - 1000)}`;
    mkdirSync(join(outside, name), { recursive: true });
    symlinkSync(outside, join(home, 'trash'));
    try {
      expect(await afterBoot({ store, home, tmp: home, now })).toEqual([]);
      expect(existsSync(join(outside, name))).toBe(true);
    } finally { store.close(); }
  });
});
