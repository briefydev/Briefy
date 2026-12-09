// Front-door E5: the merge queue sent #2051 back on 2026-10-27 and Briefy heard only "sent back"; it sat done until its
// resume was typed with the red lines pasted in by hand. The runner's own note and log carry them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sentBackWhy } from './queue-out.js';
import { tempDir } from '../workers/fixture.js';

const SHA = '3cc6fe3d1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const RED = [
  ' FAIL  src/engine/chat-live.test.ts > every work in progress moves > draws a merge in the merge queue moving',
  'AssertionError: expected false to be true // Object.is equality',
  ' ❯ src/engine/chat-live.test.ts:184:7',
].join('\n');

describe('why the queue sent work back', () => {
  it('reads the runner\'s note for the entry and the red lines of the log it names', async () => {
    const state = await tempDir();
    mkdirSync(join(state, 'logs'));
    const log = join(state, 'logs', 'full-3cc6fe3d1.log');
    writeFileSync(log, `noise\n${RED}\nmore noise\n`);
    writeFileSync(join(state, 'queue'), [
      '2026-10-27 12:25 landed queue/task-2042 772dcc7e 9m',
      `2026-10-27 12:52 out queue/task-2051 3cc6fe3d main's full run went red with it: src/engine/chat-live.test.ts (${log})`,
    ].join('\n'));
    const why = await sentBackWhy({ entry: 'task-2051', sha: SHA, state });
    expect(why).toContain('The merge queue sent this back: main\'s full run went red with it: src/engine/chat-live.test.ts\nRed lines:');
    expect(why).not.toContain(log);
    expect(why).toContain('FAIL  src/engine/chat-live.test.ts > every work in progress moves > draws a merge in the merge queue moving');
    expect(why).toContain('src/engine/chat-live.test.ts:184:7');
    expect(why).toContain(`Log tail:\nnoise\n${RED}\nmore noise`);
  });

  it('says the runner\'s words alone where its note names no log, and nothing where it noted no send-back', async () => {
    const state = await tempDir();
    writeFileSync(join(state, 'queue'), '2026-10-27 16:29 out queue/g169 5242b69a does not merge with main and the entries ahead of it\n');
    expect(await sentBackWhy({ entry: 'g169', sha: '5242b69a00', state })).toBe('The merge queue sent this back: does not merge with main and the entries ahead of it');
    expect(await sentBackWhy({ entry: 'task-7', sha: SHA, state })).toBeNull();
    expect(await sentBackWhy({ entry: 'task-7', sha: SHA, state: join(state, 'none') })).toBeNull();
  });
});

/** The send-back of `g7` whose note names `name` under the state folder; `body` null leaves the log unwritten. */
const evidence = async (body: string | null, name = 'logs/full.log'): Promise<{ readonly why: string | null; readonly log: string }> => {
  const state = await tempDir(), log = join(state, name);
  mkdirSync(dirname(log), { recursive: true });
  if (body !== null) writeFileSync(log, body);
  writeFileSync(join(state, 'queue'), `2026-10-28 12:52 out queue/g7 abcdef12 checks failed (${log})\n`);
  return { why: await sentBackWhy({ entry: 'g7', sha: 'abcdef1234', state }), log };
};

// #2556, #2496 and #2526 were filed to `grep` the queue's log under ~/.local/state, which no worker's jail reaches:
// the brief carries the evidence itself, and every way the log can fail says so in it.
describe('the queue evidence a repair brief carries', () => {
  it('keeps early red lines and only the last twenty log lines, without terminal escapes', async () => {
    const red = '\u001b[31m FAIL  src/early.test.ts > broke\u001b[0m\nAssertionError: early failure\n ❯ src/early.test.ts:4:7';
    const rows = Array.from({ length: 30 }, (_, i) => `output ${String(i)}`);
    const { why, log } = await evidence(`${red}\n${rows.join('\n')}\n`);
    expect(why).toContain('Red lines:\nFAIL  src/early.test.ts > broke\n  AssertionError: early failure\n  ❯ src/early.test.ts:4:7');
    expect(why?.split('Log tail:\n')[1]).toBe(rows.slice(-20).join('\n'));
    expect(why).not.toContain('\u001b');
    expect(why).not.toContain(log);
  });

  it('says an empty log is empty, and a missing one could not be read, without its path', async () => {
    const empty = await evidence(' \n');
    expect(empty.why).toContain('Queue log is empty; no red lines or log tail were recorded.');
    const missing = await evidence(null);
    expect(missing.why).toContain('Queue log could not be read:');
    expect(missing.why).toContain('ENOENT');
    expect(empty.why).not.toContain(empty.log);
    expect(missing.why).not.toContain(missing.log);
  });

  it('reads a log named with a space and gives its tail where no test failure was parsed', async () => {
    const { why, log } = await evidence('typecheck exited 2\n', 'logs/full run.log');
    expect(why).toContain('No structured red lines were recorded.\nLog tail:\ntypecheck exited 2');
    expect(why).not.toContain(log);
  });

  it('takes the host log path out of the tail itself', async () => {
    const state = await tempDir(), log = join(state, 'full.log');
    writeFileSync(log, `Details: ${log}\n`);
    writeFileSync(join(state, 'queue'), `2026-10-28 12:52 out queue/g7 abcdef12 checks failed (${log})\n`);
    const why = await sentBackWhy({ entry: 'g7', sha: 'abcdef12', state });
    expect(why).toContain('Log tail:\nDetails: [queue log]');
    expect(why).not.toContain(log);
  });

  it('refuses a relative log path instead of reading it relative to the daemon', async () => {
    const state = await tempDir();
    writeFileSync(join(state, 'queue'), '2026-10-28 12:52 out queue/g7 abcdef12 checks failed (logs/full.log)\n');
    expect(await sentBackWhy({ entry: 'g7', sha: 'abcdef12', state })).toBe(
      'The merge queue sent this back: checks failed\nQueue log unavailable: the runner did not name an absolute log path.',
    );
  });
});
