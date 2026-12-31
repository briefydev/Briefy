// The chat's Stop hook only reads the CLI's list of timers: it answers at once with no decision, masks each prompt
// as stored words are masked, says a list once, and passes over an input it cannot read.
import { describe, expect, it } from 'vitest';
import type { ChatTimer } from '../core/chat-timers.js';
import type { BinaryControls } from './claude-protocol.js';
import { timersHeard, withTimers } from './claude-timers.js';

const TOKEN = `npm_${'a'.repeat(36)}`;
const stop = (crons: unknown): unknown => ({ hook_event_name: 'Stop', session_id: 's1', transcript_path: '/t', cwd: '/w', stop_hook_active: false, session_crons: crons });
const cron = { id: 'c1', schedule: '0 9 1 1 *', recurring: false, prompt: `publish with ${TOKEN}` };

const fire = async (heard: ReturnType<typeof timersHeard>, input: unknown): Promise<unknown> => {
  const callbacks = heard.hooks['Stop']?.[0]?.callbacks ?? {};
  const [callback] = Object.values(callbacks);
  return callback?.(input, new AbortController().signal);
};

describe('the chat timers Stop hook', () => {
  it('answers with no decision and hears each list once, its prompts masked', async () => {
    const heard = timersHeard(), lists: (readonly ChatTimer[])[] = [], sessions: string[] = [];
    heard.listen((session, timers) => { sessions.push(session); lists.push(timers); });
    expect(await fire(heard, stop([cron]))).toEqual({});
    expect(await fire(heard, stop([cron]))).toEqual({});
    expect(await fire(heard, stop([]))).toEqual({});
    expect(sessions).toEqual(['s1', 's1']);
    expect(lists).toEqual([[{ ...cron, prompt: 'publish with [secret hidden]' }], []]);
  });

  it('passes over an input it cannot read and still answers', async () => {
    const heard = timersHeard(), lists: (readonly ChatTimer[])[] = [];
    heard.listen((_session, timers) => { lists.push(timers); });
    expect(await fire(heard, { hook_event_name: 'Stop', session_id: 's1' })).toEqual({});
    expect(await fire(heard, stop([{ id: 'c1' }]))).toEqual({});
    expect(lists).toHaveLength(0);
  });

  it('stands beside the hooks the controls already carry, a Stop hook of theirs included', () => {
    const before = { PreToolUse: [{ callbacks: { mine: () => Promise.resolve({}) } }], Stop: [{ callbacks: { theirs: () => Promise.resolve({}) } }] };
    const controls: BinaryControls = { hooks: before };
    const joined = withTimers(controls, timersHeard()).hooks ?? {};
    expect(Object.keys(joined)).toEqual(['PreToolUse', 'Stop']);
    expect(joined['Stop']?.flatMap((m) => Object.keys(m.callbacks))).toEqual(['theirs', 'briefy-timers']);
    expect(withTimers(controls, undefined)).toBe(controls);
  });
});
