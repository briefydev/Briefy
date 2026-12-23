// A conversation of your own taken into a room: found by the CLI's own list, copied under the room's session, yours only
// ever read.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TakenChat } from './adapter.js';
import { projectKey } from './claude-memory.js';
import { tempDir, tempRepo } from './fixture.js';
import { chatChoices, sessionLog, shutChats, takeChat } from './own-chats.js';
import { roomWord } from './room-home.js';

const row = (session: string, cwd: string, text: string): string => `${JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid: null, isSidechain: false, sessionId: session, cwd, timestamp: '2026-12-01T10:00:00.000Z', version: '2.1.357', entrypoint: 'cli', gitBranch: 'main', message: { role: 'user', content: text } })}\n`;

let w: { readonly yours: string; readonly repo: string; readonly id: string; readonly file: string; readonly home: string };
beforeEach(async () => {
  const [yours, repo] = [await tempDir(), await tempRepo()];
  vi.stubEnv('CLAUDE_CONFIG_DIR', yours);
  const id = randomUUID(), folder = join(yours, 'projects', projectKey(repo)), file = join(folder, `${id}.jsonl`);
  mkdirSync(folder, { recursive: true });
  // Its last line is cut short, as one still being written is.
  writeFileSync(file, `${row(id, repo, 'fix the login page')}{"type":"user","mess`);
  w = { yours, repo, id, file, home: join(await tempDir(), 'room-7') };
});
afterEach(() => { vi.unstubAllEnvs(); });

const yoursTaken = async (): Promise<TakenChat> => {
  const taken = await takeChat({ repo: w.repo, id: w.id });
  if (!taken.ok) throw new Error(taken.error);
  return taken.value;
};

describe('a conversation of yours, taken into a room', () => {
  it('is listed by its title for this repo, and for a CLI that can take one', async () => {
    const listed = await chatChoices('claude', w.repo);
    expect(listed).toMatchObject({ ok: true, value: [{ value: w.id, label: 'fix the login page' }] });
    expect(await chatChoices('claude', await tempRepo())).toEqual({ ok: true, value: [] });
    expect(await chatChoices('gemini', w.repo)).toEqual({ ok: false, error: 'gemini cannot open on a conversation of yours yet' });
  });

  it('is copied under the room’s own session, and yours is the same bytes after, whatever the room adds', async () => {
    const before = { text: readFileSync(w.file, 'utf8'), at: statSync(w.file).mtimeMs };
    const taken = await yoursTaken();
    expect(existsSync(w.home)).toBe(false);
    const session = randomUUID(), copy = sessionLog(w.home, 'room-7', session);
    expect(await taken.copy(w.home, session)).toEqual({ ok: true, value: undefined });
    expect(readFileSync(copy, 'utf8')).toBe(before.text);
    appendFileSync(copy, 'the room goes on');
    expect({ text: readFileSync(w.file, 'utf8'), at: statSync(w.file).mtimeMs }).toEqual(before);
    expect(taken.note).toContain('a copy of your conversation “fix the login page” · yours is not changed');
    expect(roomWord(w.home)).toContain('This conversation is a copy');
  });

  it('closes its transcripts to the room’s commands, which no other room does', async () => {
    const session = randomUUID();
    expect(shutChats(w.home, basename(w.home), session)).toBeUndefined();
    const taken = await yoursTaken();
    // The way in is closed before the words are there: a copy that fails leaves a room that says less, never more.
    rmSync(w.file);
    expect(await taken.copy(w.home, session)).toMatchObject({ ok: false });
    expect(shutChats(w.home, 'room-7', session)?.folder).toBe(join(w.home, 'projects', 'room-7'));
  });

  it('is refused where it is another repo’s, or a link in place of a transcript', async () => {
    const refused = { ok: false, error: 'no conversation of yours by that id in this repo' };
    expect(await takeChat({ repo: await tempRepo(), id: w.id })).toEqual(refused);
    expect(await takeChat({ repo: w.repo, id: '../../settings' })).toEqual(refused);
    const id = randomUUID(), kept = join(w.yours, 'elsewhere');
    writeFileSync(kept, row(id, w.repo, 'linked'));
    symlinkSync(kept, join(w.file, '..', `${id}.jsonl`));
    expect(await takeChat({ repo: w.repo, id })).toEqual(refused);
  });
});
