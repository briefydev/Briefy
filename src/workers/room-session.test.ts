// An agent's session as a phone reads it (`room-session.ts`): your words, its words, each tool and what came back —
// from what Claude Code and Codex write, with their own wrappers and hook context left out.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RELAY_METHODS } from '../core/relay.js';
import { tempDir } from './fixture.js';
import { claudeEntries, codexEntries, sessionFile, sessionRead } from './room-session.js';

const at = '2026-12-01T19:39:19.000Z';
const line = (row: unknown): string => JSON.stringify(row);

const claude = [
  line({ type: 'user', timestamp: at, message: { role: 'user', content: 'Whts up' } }),
  line({ type: 'user', timestamp: at, isMeta: true, message: { role: 'user', content: 'hook context' } }),
  line({ type: 'user', timestamp: at, message: { role: 'user', content: '<command-name>/clear</command-name>' } }),
  line({ type: 'assistant', timestamp: at, message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Reading it.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
  line({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: '1 failed' }] }] } }),
  line({ type: 'cost-state' }),
  'not json',
].join('\n');

const codex = [
  line({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…' }] } }),
  line({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'fix it' }] } }),
  line({ type: 'response_item', timestamp: at, payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: '{"command":"ls src"}' } }),
  line({ type: 'response_item', timestamp: at, payload: { type: 'function_call_output', call_id: 'c1', output: 'a.ts' } }),
  line({ type: 'response_item', timestamp: at, payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new' } }),
  line({ type: 'response_item', timestamp: at, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } }),
  line({ type: 'event_msg', payload: { type: 'token_count' } }),
].join('\n');

describe('an agent’s session, read for a phone', () => {
  it('reads Claude Code’s words, tools and results, and leaves its wrappers and hook context out', () => {
    expect(claudeEntries(claude).map((e) => [e.kind, e.text, e.tool ?? '', e.failed ?? false])).toEqual([
      ['you', 'Whts up', '', false],
      ['said', 'Reading it.', '', false],
      ['tool', 'npm test', 'Bash', false],
      ['result', '1 failed', '', true],
    ]);
    expect(claudeEntries(claude)[0]?.at).toBe(Date.parse(at));
    expect(claudeEntries(claude)[2]?.input).toEqual({ command: 'npm test' });
  });

  it('reads Codex’s the same way', () => {
    expect(codexEntries(codex).map((e) => [e.kind, e.text, e.call ?? ''])).toEqual([
      ['you', 'fix it', ''],
      ['tool', 'ls src', 'c1'],
      ['result', 'a.ts', 'c1'],
      ['tool', 'src/a.ts', 'c2'],
      ['said', 'Done.', ''],
    ]);
    expect(codexEntries(codex).filter((e) => e.kind === 'tool').map((e) => e.input)).toEqual([
      { command: 'ls src' },
      { file_path: 'src/a.ts', patch: '*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new' },
    ]);
  });

  it('finds the room’s file by its session, and hands out only what the phone does not have yet', async () => {
    const home = await tempDir();
    mkdirSync(join(home, 'projects', 'room-7'), { recursive: true });
    writeFileSync(join(home, 'projects', 'room-7', 's1.jsonl'), claude);
    const found = await sessionFile('7', 's1', home);
    expect(found).toEqual({ file: join(home, 'projects', 'room-7', 's1.jsonl'), codex: false });
    expect(await sessionFile('7', 'other', home)).toBeNull();
    if (found === null) return;
    expect(await sessionRead(found)).toMatchObject({ from: 0, next: 4 });
    expect((await sessionRead(found, 3)).entries.map((e) => e.kind)).toEqual(['result']);
    expect([RELAY_METHODS.has('task.session'), RELAY_METHODS.has('task.keys')]).toEqual([true, false]);
  });
});
