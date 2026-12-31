// The fourth 17-job matrix, 2026-12-01: 23 empty folders the agent CLI made stayed in temp after the runs. They go only
// once Briefy ended their session, or a day on where a stopped daemon left them and the CLI lists no such session.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyCliSession, emptyCliTemp, liveCliSessions, sweepCliTemp } from './cli-temp.js';
import { tempDir } from './fixture.js';

const DAY_MS = 86_400_000;
/** Session folders under one working folder's, `files` among them holding a file. */
const made = (at: string, sessions: readonly string[], files: readonly string[] = []): void => {
  for (const one of sessions) mkdirSync(join(at, one, 'started'), { recursive: true });
  for (const one of files) { mkdirSync(join(at, one, 'scratchpad'), { recursive: true }); writeFileSync(join(at, one, 'scratchpad', 'notes.txt'), 'kept'); }
};

describe('what the agent CLI left empty in temp', () => {
  it('removes, with a checkout, every session folder of it that holds no file, and its folder once empty', async () => {
    const root = await tempDir();
    const at = join(root, '-private-tmp-wt-1');
    made(at, ['s1', 's2', 's3'], ['s3']);
    made(join(root, '-private-tmp-wt-2'), ['s4']);
    expect(await emptyCliTemp('/private/tmp/wt-1', root)).toBe(2);
    expect(['s1', 's2', 's3/started', 's3/scratchpad/notes.txt'].map((p) => existsSync(join(at, p)))).toEqual([false, false, true, true]);
    expect(existsSync(join(root, '-private-tmp-wt-2', 's4', 'started'))).toBe(true);
    made(join(root, '-p-x'), ['s5']);
    expect([await emptyCliTemp('/p/x', root), existsSync(join(root, '-p-x'))]).toEqual([1, false]);
  });

  it('removes, with a closed session, its folders alone: another session of the same folder is left as it is', async () => {
    const root = await tempDir();
    const at = join(root, '-p-project');
    made(at, ['closed', 'running']);
    expect(await emptyCliSession('/p/project', 'closed', root)).toBe(1);
    expect([existsSync(join(at, 'closed')), existsSync(join(at, 'running', 'started'))]).toEqual([false, true]);
  });

  it('sweeps at start only what is a day old, holds no file and whose session the CLI does not list as running', async () => {
    const root = await tempDir();
    const at = join(root, '-p-project');
    made(at, ['old', 'live', 'new'], ['kept']);
    const now = Date.now();
    for (const one of ['old', 'live', 'kept']) utimesSync(join(at, one), (now - 2 * DAY_MS) / 1000, (now - 2 * DAY_MS) / 1000);
    expect(await sweepCliTemp({ root, live: new Set(['live']), now })).toBe(1);
    expect(['old', 'live', 'new', 'kept'].map((one) => existsSync(join(at, one)))).toEqual([false, true, true, true]);
  });

  // A working folder the sweep took no session from is left, even empty: it may be one the CLI made a moment ago.
  it('takes a working folder away only where it took a session out of it', async () => {
    const root = await tempDir(), now = Date.now(), fresh = join(root, '-p-fresh'), spent = join(root, '-p-spent');
    mkdirSync(fresh, { recursive: true });
    made(spent, ['old']);
    utimesSync(join(spent, 'old'), (now - 2 * DAY_MS) / 1000, (now - 2 * DAY_MS) / 1000);
    expect(await sweepCliTemp({ root, live: new Set(), now })).toBe(1);
    expect([existsSync(fresh), existsSync(spent)]).toEqual([true, false]);
    // The same where Briefy ends a checkout or a session and none of its folders was there.
    expect([await emptyCliTemp('/p/fresh', root), await emptyCliSession('/p/fresh', 'closed', root), existsSync(fresh)]).toEqual([0, 0, true]);
  });

  it('reads as running the sessions whose process is there', async () => {
    const dir = await tempDir();
    writeFileSync(join(dir, `${String(process.pid)}.json`), JSON.stringify({ pid: process.pid, sessionId: 'mine' }));
    writeFileSync(join(dir, '999999999.json'), JSON.stringify({ pid: 999_999_999, sessionId: 'gone' }));
    writeFileSync(join(dir, 'notes.txt'), 'x');
    expect([...await liveCliSessions(dir)]).toEqual(['mine']);
  });
});
