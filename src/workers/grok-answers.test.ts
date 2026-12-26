// What the log of a Grok session says of the user's answers. The lines are as Grok 1.0.116 writes them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './fixture.js';
import { grokRecord } from './grok-answers.js';

afterEach(() => { vi.useRealTimers(); });

const SHELL = { tool_name: 'run_terminal_command' };
const BEGINS = [{ type: 'turn_started', turn_number: 0 }, { type: 'phase_changed', phase: 'tool_execution' }];
const starts = { type: 'tool_started', ...SHELL };
const asks = [{ type: 'phase_changed', phase: 'permission_prompt' }, { type: 'permission_requested', ...SHELL }];
const answered = (decision: string): object => ({ type: 'permission_resolved', ...SHELL, decision, wait_ms: 1 });
const over = (id: string): object => ({ type: 'tool_completed', ...SHELL, outcome: 'success', tool_call_id: id });
const ENDS = { type: 'turn_ended', outcome: 'cancelled' };

/** A session's log, and the answers read from it. */
const session = async (waitMs = 0) => {
  const at = await tempDir(), log = join(at, 'updates.jsonl'), file = join(at, 'events.jsonl'), record = grokRecord(waitMs), answers = await record.answers({});
  if ('unheard' in answers) throw new Error(answers.unheard);
  const says = (...lines: readonly object[]): void => { appendFileSync(file, lines.map((each) => `${JSON.stringify(each)}\n`).join('')); };
  writeFileSync(file, '');
  says(...BEGINS);
  return { file, says, byUser: answers.byUser, runs: (id: string) => record.runs(log, id), hooked: async (id: string): Promise<void> => { says(starts); await answers.asked?.(id, log); } };
};

describe('the user’s answer to Grok’s question', () => {
  it.each([['allow', true], ['deny', false]])('is the call’s own: %s', async (decision, yes) => {
    const s = await session();
    await s.hooked('c-1');
    s.says(...asks, answered(decision));
    expect([await s.byUser('c-1'), await s.runs('c-1'), await s.byUser('c-2')]).toEqual([yes, yes, false]);
  });

  it('is for one call: where the first is refused the second has its own, and the other way round', async () => {
    const refusedFirst = await session(), allowedFirst = await session();
    await refusedFirst.hooked('c-1');
    refusedFirst.says(...asks, answered('deny'), ENDS, ...BEGINS);
    await refusedFirst.hooked('c-2');
    expect(await refusedFirst.byUser('c-2')).toBe(false);
    refusedFirst.says(...asks, answered('allow'));
    expect([await refusedFirst.byUser('c-1'), await refusedFirst.byUser('c-2')]).toEqual([false, true]);
    await allowedFirst.hooked('c-1');
    allowedFirst.says(...asks, answered('allow'));
    expect(await allowedFirst.byUser('c-1')).toBe(true);
    await allowedFirst.hooked('c-2');
    allowedFirst.says(...asks, answered('deny'));
    expect([await allowedFirst.byUser('c-1'), await allowedFirst.byUser('c-2')]).toEqual([false, false]);
  });

  it.each([
    ['another call starts before the question', [starts, ...asks, answered('allow')]], ['a second question comes before the answer', [...asks, ...asks, answered('allow')]],
    ['the turn ends at the question', [...asks, ENDS, answered('allow')]], ['there was no question', [answered('allow')]], ['the log holds no answer', asks],
  ])('is not taken for one where %s', async (_what, lines) => {
    const s = await session();
    await s.hooked('c-1');
    s.says(...lines);
    expect(await s.byUser('c-1')).toBe(false);
  });

  it('is waited for where the log has it a little later', async () => {
    const s = await session(1000);
    await s.hooked('c-1');
    s.says(...asks);
    const yes = s.byUser('c-1');
    s.says(answered('allow'));
    expect(await yes).toBe(true);
  });

  it('ends with the call’s result and with its turn', async () => {
    const s = await session();
    await s.hooked('c-1');
    s.says(...asks, answered('allow'), over('c-0'));
    expect(await s.runs('c-1')).toBe(true);
    s.says(over('c-1'));
    expect(await s.runs('c-1')).toBe(false);
    s.says(answered('allow'), ENDS);
    expect([await s.runs('c-2'), await s.runs('')]).toEqual([false, false]);
  });
});
