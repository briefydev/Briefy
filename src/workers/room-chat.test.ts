// Task row 122: a switch to Claude Code or Codex is the same chat — the room's asks and answers written as the CLI's own
// session, which it draws and sends on as history (proven live against both CLIs, 2026-10-10: `room-chat.ts`). These
// read the files back in the shapes those CLIs were proven on.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isObject } from '../core/schema.js';
import { lastTurn, sessionFile } from './codex-room.js';
import { tempDir } from './fixture.js';
import { claudeChat, codexChat } from './room-chat.js';

const CHAT = [
  { asked: 'are you running under any harness', said: 'Yes — Briefy.' },
  { asked: 'tell me did you like it ?', said: '' },
  { asked: 'should i shut it down ?', said: 'No.' },
];
const AT = Date.UTC(2026, 9, 10, 8, 14, 12);

/** A session file's rows. */
const rowsOf = (file: string): readonly Readonly<Record<string, unknown>>[] =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line): unknown => JSON.parse(line))
    .filter(isObject);
const field = (o: unknown, key: string): unknown => (isObject(o) ? o[key] : undefined);

describe('a chat carried to Codex', () => {
  it('is a session Codex finds by its id, drawn whole, each ask and answer sent on, on no model of its own', async () => {
    const home = await tempDir();
    const session = '6f1c2a8e-9b1d-4c1e-8d2a-3b4c5d6e7f80';
    const file = codexChat({ home, session, cwd: '/w', version: '0.160.0', chat: CHAT, at: AT });
    expect(sessionFile(home, session)).toBe(file);
    const rows = rowsOf(file);
    // Without `history_mode` Codex opened the session empty (measured): the head is what has it draw the turns.
    expect(rows[0]).toMatchObject({ type: 'session_meta', payload: { id: session, cwd: '/w', cli_version: '0.160.0', history_mode: 'paginated' } });
    const sent = rows.filter((r) => r['type'] === 'response_item').map((r) => `${String(field(r['payload'], 'role'))}: ${JSON.stringify(field(r['payload'], 'content'))}`);
    expect(sent).toHaveLength(5);
    expect(sent[0]).toContain('user: [{"type":"input_text","text":"are you running under any harness"}]');
    expect(sent[1]).toContain('assistant: [{"type":"output_text","text":"Yes — Briefy."}]');
    // An ask whose answer was never kept runs on into the next.
    expect([sent[2], sent[3]].map((s) => s?.split(':')[0])).toEqual(['user', 'user']);
    const drawn = rows.map((r) => field(field(r['payload'], 'item'), 'type')).filter((t) => t !== undefined);
    expect(drawn).toEqual(['UserMessage', 'AgentMessage', 'UserMessage', 'UserMessage', 'AgentMessage']);
    expect(lastTurn(file)).toEqual({});
  });
});

describe('a chat carried to Claude Code', () => {
  it('is one chain of rows, each the parent of the next, naming no model it could not restore', async () => {
    const file = join(await tempDir(), 'projects', 'room-3', 's-1.jsonl');
    claudeChat({ file, session: 's-1', cwd: '/w', version: '2.1.296', chat: CHAT, at: AT });
    const rows = rowsOf(file);
    expect(rows.map((r) => r['type'])).toEqual(['user', 'assistant', 'user', 'user', 'assistant']);
    expect(rows.map((r) => r['parentUuid'])).toEqual([null, ...rows.slice(0, -1).map((r) => r['uuid'])]);
    expect(rows.every((r) => r['sessionId'] === 's-1' && r['cwd'] === '/w')).toBe(true);
    expect(rows.map((r) => field(r['message'], 'model'))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(field(rows[1]?.['message'], 'content')).toEqual([{ type: 'text', text: 'Yes — Briefy.' }]);
  });
});
