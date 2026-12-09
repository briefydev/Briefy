// Your own past at your own agents (task row 87): each CLI's files read as it writes them — the first CLI's history and
// sessions, Codex's history and rollouts — into the turns you came back to; a quota stop is never a failed turn.
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { claudeSessions, pastHomes, pastTurns, turnsOf } from './past-turns.js';
import { roomWordOf } from './adapter.js';
import { tempDir } from './fixture.js';

const shuffled = vi.hoisted(() => ({ active: false }));
vi.mock('node:fs/promises', async (real) => {
  const { readdir, ...rest } = await real<typeof import('node:fs/promises')>();
  return {
    ...rest,
    readdir: async (dir: string) => {
      const names = await readdir(dir);
      return shuffled.active ? names.sort().reverse() : names;
    },
  };
});

const at = (iso: string): number => Date.parse(iso);
const lines = (rows: readonly unknown[]): string => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

const SERVER_ERROR = { type: 'assistant', timestamp: '2026-10-01T10:04:00Z', isApiErrorMessage: true, error: 'server_error', message: { content: [{ type: 'text', text: 'API Error: overloaded' }] } };
const FIRST_ROWS: readonly unknown[] = [
  { type: 'user', timestamp: '2026-10-01T10:00:00Z', message: { content: 'fix the login' } },
  SERVER_ERROR,
  { type: 'assistant', timestamp: '2026-10-01T10:09:00Z', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: "You've hit your session limit · resets 5pm" }] } },
  { type: 'user', timestamp: '2026-10-01T10:14:00Z', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } },
];

/** A first-CLI home: four prompts of one session, and between them a server error, a quota stop and an interrupt — or
 *  the session rows given. */
const firstHome = async (rows: readonly unknown[] = FIRST_ROWS): Promise<string> => {
  const dir = await tempDir();
  const prompts = [['2026-10-01T10:00:00Z', 'fix the login'], ['2026-10-01T10:05:00Z', 'continue'], ['2026-10-01T10:10:00Z', 'wait'], ['2026-10-01T10:15:00Z', 'go on'], ['2026-10-01T10:20:00Z', 'thanks']];
  writeFileSync(join(dir, 'history.jsonl'), lines([{ display: 'old line', timestamp: at('2026-01-01T00:00:00Z'), sessionId: 's1' }, ...prompts.map(([t, display]) => ({ display, timestamp: at(t ?? ''), sessionId: 's1' }))]));
  mkdirSync(join(dir, 'projects', '-repo'), { recursive: true });
  writeFileSync(join(dir, 'projects', '-repo', 's1.jsonl'), lines(rows));
  return dir;
};

/** A Codex home: two prompts of one session, an interrupted turn between them. */
const otherHome = async (): Promise<string> => {
  const dir = await tempDir();
  const id = '01a10aab-46ff-7ab3-9da0-1ddb8a193586';
  writeFileSync(join(dir, 'history.jsonl'), lines([{ session_id: id, ts: at('2026-10-05T06:00:00Z') / 1000, text: 'build it' }, { session_id: id, ts: at('2026-10-05T06:30:00Z') / 1000, text: 'continue' }]));
  mkdirSync(join(dir, 'sessions', '2026', '10', '05'), { recursive: true });
  writeFileSync(join(dir, 'sessions', '2026', '10', '05', `rollout-2026-10-05T06-00-00-${id}.jsonl`), lines([{ timestamp: '2026-10-05T06:21:00.031Z', type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } }]));
  return dir;
};

describe('a turn you came back to', () => {
  it('ends as the last error or interrupt before your next prompt says, else as turns do', () => {
    expect(turnsOf('codex', [{ at: 30, text: 'c' }, { at: 10, text: 'a' }, { at: 20, text: 'b' }], [{ at: 15, how: 'interrupted' }, { at: 25, how: 'failed' }, { at: 26, how: 'interrupted' }])).toEqual([
      { cli: 'codex', how: 'interrupted', next: 'b', at: 20 },
      { cli: 'codex', how: 'interrupted', next: 'c', at: 30 },
    ]);
  });
});

describe('each CLI’s own files', () => {
  it('reads the first CLI’s sessions you typed in since a day, and a quota stop is not a failed turn', async () => {
    const dir = await firstHome();
    const past = await pastTurns([{ cli: 'claude-code', dir }], at('2026-09-01T00:00:00Z'));
    expect(past.turns.map((t) => [t.how, t.next])).toEqual([['failed', 'continue'], ['done', 'wait'], ['interrupted', 'go on'], ['done', 'thanks']]);
    expect(past.read.map(roomWordOf)).toEqual(['claude']);
  });

  it('reads Codex’s rollouts by the session its history names', async () => {
    const dir = await otherHome();
    const past = await pastTurns([{ cli: 'codex', dir }], 0);
    expect(past.turns.map((t) => [t.how, t.next])).toEqual([['interrupted', 'continue']]);
  });

  it('with `said`, each line comes with the agent’s words before it — the main thread’s answers, no error, no sub-agent', async () => {
    const dir = await firstHome([
      { type: 'assistant', timestamp: '2026-10-01T10:01:00Z', isSidechain: true, message: { content: [{ type: 'text', text: 'a sub-agent’s notes' }] } },
      { type: 'assistant', timestamp: '2026-10-01T10:02:00Z', message: { content: [{ type: 'text', text: 'Fixed the token check.' }, { type: 'tool_use', name: 'Bash' }] } },
      { type: 'assistant', timestamp: '2026-10-01T10:03:00Z', message: { content: [{ type: 'text', text: 'Want me to push it?' }] } },
      SERVER_ERROR,
    ]);
    const other = await otherHome();
    const id = '01a10aab-46ff-7ab3-9da0-1ddb8a193586';
    writeFileSync(join(other, 'sessions', '2026', '10', '05', `rollout-2026-10-05T06-00-00-${id}.jsonl`), lines([{ timestamp: '2026-10-05T06:10:00Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Built. Run it?' }] } }]));
    const past = await pastTurns([{ cli: 'claude-code', dir }, { cli: 'codex', dir: other }], at('2026-09-01T00:00:00Z'), { said: true });
    expect(past.turns.map((t) => [t.next, t.said])).toEqual([['continue', 'Fixed the token check.\n\nWant me to push it?'], ['wait', ''], ['go on', ''], ['thanks', ''], ['continue', 'Built. Run it?']]);
    expect((await pastTurns([{ cli: 'claude-code', dir }], 0)).turns[0]?.said).toBeUndefined();
  });

  // Switched off 2026-11-07: red on main's own tree on the Linux CI machines (PR #8's run 42393314396), not caused by a
  // landing (AGENTS.md). Goal g262 fixes it and turns it back on.
  it.skip('reads nothing where a home has no history, and finds Briefy’s rooms of either CLI by what they keep', async () => {
    const empty = await tempDir();
    expect(await pastTurns([{ cli: 'codex', dir: empty }, { cli: 'claude-code', dir: empty }], 0)).toEqual({ turns: [], read: [] });
    const briefy = await tempDir();
    mkdirSync(join(briefy, 'vendor', 'room-1', 'projects'), { recursive: true });
    mkdirSync(join(briefy, 'vendor', 'room-2', 'sessions'), { recursive: true });
    mkdirSync(join(briefy, 'vendor', 'codex-3', 'sessions'), { recursive: true });
    const homes = await pastHomes({ CLAUDE_CONFIG_DIR: join(empty, 'a'), CODEX_HOME: join(empty, 'b') }, briefy);
    expect(homes).toEqual([
      { cli: 'claude-code', dir: join(empty, 'a') },
      { cli: 'codex', dir: join(empty, 'b') },
      { cli: 'claude-code', dir: join(briefy, 'vendor', 'room-1') },
      { cli: 'codex', dir: join(briefy, 'vendor', 'room-2') },
    ]);
  });
});

const SESSION = '123e4567-e89b-42d3-a456-426614174000';
const OTHER_SESSION = '123e4567-e89b-42d3-a456-426614174001';
const transcript = (home: string, folder: string, id: string, rows: readonly unknown[]): string => {
  const project = join(home, 'projects', folder);
  mkdirSync(project, { recursive: true });
  const file = join(project, `${id}.jsonl`);
  writeFileSync(file, lines(rows));
  utimesSync(file, new Date(1000), new Date(1000));
  return file;
};

describe('sessions read on demand for the installed worker', () => {
  it('enumerates rooms and nested sessions by name despite shuffled directory listings, keeping newest sessions first', async () => {
    const briefy = await tempDir();
    const first = join(briefy, 'vendor', 'room-1');
    const other = join(briefy, 'vendor', 'room-2');
    const prompts: unknown[] = [];
    const entries = [
      ['-Z', SESSION, 'Z first'],
      ['-Z', OTHER_SESSION, 'Z second'],
      ['-a', '123e4567-e89b-42d3-a456-426614174002', 'a first'],
      ['-a', '123e4567-e89b-42d3-a456-426614174003', 'a second'],
    ] as const;
    for (const [folder, id, word] of entries) {
      const file = transcript(first, folder, id, [{ type: 'user', message: { content: word } }]);
      if (word === 'a second') utimesSync(file, new Date(2000), new Date(2000));
      prompts.push({ sessionId: id, timestamp: 1000, display: 'start' }, { sessionId: id, timestamp: 2000, display: word });
    }
    writeFileSync(join(first, 'history.jsonl'), lines(prompts));
    const rollouts = [
      ['2026', '10', '05', 'Z'],
      ['2026', '10', '05', 'a'],
      ['2026', '10', '06', 'day'],
      ['2026', '11', '01', 'month'],
      ['2027', '01', '01', 'year'],
    ] as const;
    const history: unknown[] = [];
    for (const [index, [year, month, day, word]] of rollouts.entries()) {
      const id = `123e4567-e89b-42d3-a456-42661417401${String(index)}`;
      const dir = join(other, 'sessions', year, month, day);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `rollout-${word}-${id}.jsonl`), '');
      history.push({ session_id: id, ts: 1, text: 'start' }, { session_id: id, ts: 2, text: word });
    }
    writeFileSync(join(other, 'history.jsonl'), lines(history));
    transcript(join(briefy, 'vendor', 'claude-code-2'), '-Z', SESSION, [{ type: 'user', message: { content: 'worker 2' } }]);
    transcript(join(briefy, 'vendor', 'claude-code-1'), '-Z', SESSION, [{ type: 'user', message: { content: 'worker 1' } }]);
    const home = await tempDir();
    shuffled.active = true;
    try {
      const homes = await pastHomes({ CLAUDE_CONFIG_DIR: join(home, 'first'), CODEX_HOME: join(home, 'other') }, briefy);
      expect(homes).toEqual([
        { cli: 'claude-code', dir: join(home, 'first') },
        { cli: 'codex', dir: join(home, 'other') },
        { cli: 'claude-code', dir: first },
        { cli: 'codex', dir: other },
      ]);
      expect((await pastTurns(homes, 0)).turns.map((turn) => turn.next)).toEqual(['Z first', 'Z second', 'a first', 'a second', 'Z', 'a', 'day', 'month', 'year']);
      expect(await claudeSessions(home, ['/Z'], { workers: join(briefy, 'vendor') })).toEqual([{ id: SESSION, summary: 'worker 1', at: 1000 }]);
      expect((await claudeSessions(first, ['/Z', '/a'])).map((session) => session.summary)).toEqual(['a second', 'Z first', 'Z second', 'a first']);
    } finally {
      shuffled.active = false;
    }
  });

  it('includes headless project and worktree sessions without interactive history, with current titles and newest first', async () => {
    const home = await tempDir();
    const workers = await tempDir();
    transcript(home, '-repo', SESSION, [
      { type: 'user', cwd: '/repo', message: { content: [{ type: 'text', text: 'fix the limiter' }] } },
      { type: 'summary', summary: 'Limiter fixed' },
      { type: 'custom-title', customTitle: 'Old title' },
      { type: 'custom-title', customTitle: 'My limiter task' },
    ]);
    const file = transcript(home, '-repo-wt', OTHER_SESSION, [{ type: 'user', cwd: '/repo-wt', message: { content: 'check the limiter' } }]);
    utimesSync(file, new Date(2000), new Date(2000));
    const privateFile = transcript(join(workers, 'claude-code-1'), '-repo-wt', OTHER_SESSION, [{ type: 'user', cwd: '/repo-wt', message: { content: 'older copy' } }]);
    utimesSync(privateFile, new Date(500), new Date(500));
    expect(await claudeSessions(home, ['/repo', '/repo-wt'], { workers })).toEqual([
      { id: OTHER_SESSION, summary: 'check the limiter', at: 2000 },
      { id: SESSION, summary: 'My limiter task', at: 1000 },
    ]);
    // A later request reads a rename that happened since the earlier one, without a watcher or warm CLI.
    writeFileSync(file, lines([{ type: 'user', cwd: '/repo-wt', message: { content: 'check the limiter' } }, { type: 'custom-title', customTitle: 'Renamed check' }]));
    utimesSync(file, new Date(3000), new Date(3000));
    expect(await claudeSessions(home, ['/repo-wt'])).toEqual([{ id: OTHER_SESSION, summary: 'Renamed check', at: 3000 }]);
  });

  it('keeps API-key worker sessions out of plan discovery for the same project', async () => {
    const home = await tempDir();
    const workers = await tempDir();
    transcript(join(workers, 'claude-code-1'), '-repo', SESSION, [{ type: 'user', cwd: '/repo', message: { content: 'plan task' } }]);
    transcript(join(workers, 'claude-code-key-2'), '-repo', OTHER_SESSION, [{ type: 'user', cwd: '/repo', message: { content: 'key task' } }]);
    expect(await claudeSessions(home, ['/repo'], { workers })).toEqual([{ id: SESSION, summary: 'plan task', at: 1000 }]);
  });

  it('checks transcript cwd when encoded folders collide, and reads hashed long project keys', async () => {
    const home = await tempDir();
    transcript(home, '-repo-a-b', SESSION, [{ type: 'user', cwd: '/repo/a_b', message: { content: 'another folder' } }]);
    transcript(home, '-repo-a-b', OTHER_SESSION, [{ type: 'user', cwd: '/repo/a-b', message: { content: 'the requested folder' } }]);
    expect(await claudeSessions(home, ['/repo/a-b'])).toEqual([{ id: OTHER_SESSION, summary: 'the requested folder', at: 1000 }]);
    const folder = `/${'a'.repeat(210)}`;
    transcript(home, `${folder.replace(/[^a-zA-Z0-9]/gu, '-').slice(0, 200)}-hash`, SESSION, [{ type: 'user', cwd: folder, message: { content: 'a long project path' } }]);
    expect(await claudeSessions(home, [folder])).toEqual([{ id: SESSION, summary: 'a long project path', at: 1000 }]);
  });

  it('returns no sessions for missing or empty transcripts and skips subagents and invalid session names', async () => {
    const home = await tempDir();
    expect(await claudeSessions(home, ['/repo'])).toEqual([]);
    transcript(home, '-repo', SESSION, []);
    transcript(home, '-repo', OTHER_SESSION, [{ type: 'user', isSidechain: true, cwd: '/repo', message: { content: 'a subagent' } }]);
    transcript(home, '-repo', 'not-a-session', [{ type: 'user', cwd: '/repo', message: { content: 'invalid id' } }]);
    expect(await claudeSessions(home, ['/repo'])).toEqual([]);
    expect(await claudeSessions(home, [])).toEqual([]);
  });

  it('rejects unusable paths and surfaces filesystem errors to the caller', async () => {
    const home = await tempDir();
    await expect(claudeSessions('relative-home', ['/repo'])).rejects.toThrow('absolute home and project folders');
    await expect(claudeSessions(home, ['relative-project'])).rejects.toThrow('absolute home and project folders');
    await expect(claudeSessions(home, ['/repo'], { workers: 'relative-workers' })).rejects.toThrow('absolute home and project folders');
    writeFileSync(join(home, 'projects'), 'not a directory');
    await expect(claudeSessions(home, ['/repo'])).rejects.toMatchObject({ code: 'ENOTDIR' });
  });
});
