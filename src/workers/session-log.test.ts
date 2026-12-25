// The vendor's session log as facts (M17 17.2): an assistant record becomes model, usage, context and text; a
// file that grows while it is followed yields each record once, and a line cut across two writes lands whole.
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { slowTail } from '../harness/speed-fixture.js';
import { tempDir } from './fixture.js';
import { callRuns, lastChosen, lastEffort, parseAssistant, tailLog, type LogRecord } from './session-log.js';

const record = (text: string, over: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'assistant', message: { model: 'm-1', usage: { input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 10 }, content: [{ type: 'text', text }, { type: 'tool_use', name: 'Read', input: {} }] }, ...over });

describe('the session log', () => {
  it('parses an assistant record and nothing else', () => {
    expect(parseAssistant(record('hi'))).toEqual({ requestId: '', model: 'm-1', usage: { input: 2, output: 5, cacheRead: 100, cacheWrite: 10 }, contextTokens: 112, text: 'hi', main: true, effort: '' });
    expect(parseAssistant(record('sub', { isSidechain: true }))?.main).toBe(false);
    expect(parseAssistant(JSON.stringify({ type: 'user', message: {} }))).toBeNull();
    expect(parseAssistant('not json')).toBeNull();
  });

  it('tells a call that was allowed and runs from one whose prompt is up, that was refused or is over, and says no where it cannot tell', async () => {
    const path = join(await tempDir(), 'session.jsonl'), block = (type: string, block: object): string => `${JSON.stringify({ type, message: { content: [block] } })}\n`;
    expect(await callRuns(path, 'c-1')).toBe(false);
    await appendFile(path, block('assistant', { type: 'tool_use', id: 'c-1', name: 'Bash', input: {} }));
    expect(await callRuns(path, 'c-1')).toBe(false);
    await appendFile(path, `${JSON.stringify({ type: 'call-started', toolUseId: 'c-1', name: 'Bash', input: {} })}\n`);
    // Text that quotes the call's id is no result of it.
    await appendFile(path, `${JSON.stringify({ type: 'user', message: { content: 'what is c-1?' } })}\n`);
    expect([await callRuns(path, 'c-1'), await callRuns(path, 'c-2'), await callRuns(path, '')]).toEqual([true, false, false]);
    await appendFile(path, block('user', { type: 'tool_result', tool_use_id: 'c-1', is_error: true }));
    expect(await callRuns(path, 'c-1')).toBe(false);
    await appendFile(path, block('assistant', { type: 'tool_use', id: 'c-2', name: 'Bash', input: { command: '{"type":"call-started","toolUseId":"c-2"}' } }));
    expect(await callRuns(path, 'c-2')).toBe(false);
    // The record may come before the call's own.
    await appendFile(path, `${JSON.stringify({ type: 'call-started', toolUseId: 'c-3' })}\n${block('assistant', { type: 'tool_use', id: 'c-3', name: 'Bash', input: {} })}`);
    expect(await callRuns(path, 'c-3')).toBe(true);
  });

  it('reads the effort the session last ran at, a subagent’s aside, a line with none and a missing file aside', async () => {
    const path = join(await tempDir(), 'session.jsonl');
    expect(lastEffort(path)).toBeUndefined();
    await appendFile(path, [record('a', { effort: 'low' }), record('b', { effort: 'high' }), record('c', { effort: 'max', isSidechain: true }), record('d'), JSON.stringify({ type: 'user', message: {} })].join('\n'));
    expect(lastEffort(path)).toBe('high');
  });

  it('reads the model and effort the last main turn ran on — a /model and /effort typed inside counted — a subagent’s aside', async () => {
    const path = join(await tempDir(), 'session.jsonl');
    expect(lastChosen(path)).toEqual({});
    const on = (model: string, over: Record<string, unknown> = {}): string => JSON.stringify({ type: 'assistant', message: { model, usage: {}, content: [] }, ...over });
    await appendFile(path, [on('claude-sonnet-5-5', { effort: 'medium' }), on('claude-fable-5-1', { effort: 'high' }), on('claude-haiku-4-5', { isSidechain: true })].join('\n'));
    expect(lastChosen(path)).toEqual({ model: 'claude-fable-5-1', effort: 'high' });
    await appendFile(path, `\n${on('claude-fable-5-1')}`);
    expect(lastChosen(path)).toEqual({ model: 'claude-fable-5-1' });
  });

  it('flushes a growing log once across concurrent reads and split UTF-8, including its final bytes on close', async () => {
    const path = join(await tempDir(), 'session.jsonl');
    const seen: LogRecord[] = [];
    const tail = tailLog(path, (r) => seen.push(r));
    try {
      await tail.readNow();
      expect(seen).toEqual([]);
      const first = Buffer.from(record('oné'));
      const split = first.indexOf(Buffer.from('é')) + 1;
      await appendFile(path, first.subarray(0, split));
      await Promise.all([tail.readNow(), tail.readNow()]);
      expect(seen).toEqual([]);
      await appendFile(path, Buffer.concat([first.subarray(split), Buffer.from(`\n${JSON.stringify({ type: 'progress' })}\n${record('two')}\n`)]));
      await Promise.all([tail.readNow(), tail.readNow()]);
      expect(seen.map((r) => r.text)).toEqual(['oné', 'two']);
      await appendFile(path, `${record('three')}\n`);
    } finally { await tail.close(); }
    expect(seen.map((r) => r.text)).toEqual(['oné', 'two', 'three']);
  });
});

// A room's resume reads its session's last effort off the log's tail, and every line was handed to the parser with
// its throw caught: a tail of lines that hold no record held the loop for a tenth of a second and more (row 41).
describe('the session log, read past lines that hold no record', () => {
  it('to the same effort, and a tail of them in time', async () => {
    const file = join(await tempDir(), 'session.jsonl');
    writeFileSync(file, [record('hi', { effort: 'high' }), '', '  ', 'x', '{', ''].join('\n'));
    expect(lastEffort(file)).toBe('high');
    expect(slowTail(file, lastEffort)).toEqual([]);
  }, 300_000);
});
