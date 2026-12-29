import { describe, expect, it, onTestFinished } from 'vitest';
import { channel } from '../core/channel.js';
import { err, ok } from '../core/result.js';
import { seedStore } from '../memory/fixture.js';
import type { Dispatch, Provider, StreamEvent } from '../providers/types.js';
import { goalSessions } from './goal-session.js';

const USED: StreamEvent = { type: 'done', usage: { input: 31, output: 7, cacheRead: 4, cacheWrite: 0 }, finish: 'stop', providerTtftMs: 1 };
/** The session of a goal, whose model answers every message with the same end; `last`: what its stopped turn says. */
const rig = (o: { readonly last?: StreamEvent; readonly binary?: string | null } = {}) => {
  const store = seedStore([]), opened: unknown[] = [], ended: string[] = [];
  onTestFinished(() => { store.close(); });
  const sessions = goalSessions({ store, cwd: '/repo', binary: () => (o.binary === undefined ? '/installed/cli' : o.binary), open: ({ dispatch, tools, model, effort, binary, cwd }): Provider => {
    opened.push({ model, effort, binary, cwd, tools: tools.map((t) => t.name) });
    const events = channel<StreamEvent>();
    const answer: Dispatch = dispatch;
    return {
      id: 'claude-session', toolMode: 'managed', keepsHistory: true,
      stream: () => { void answer('next', { message: 1, answer: { done: { answer: 'it is there' } } }); return events; },
      finish: () => { if (o.last !== undefined) events.push(o.last); events.close(); return Promise.resolve(); },
      close: () => { ended.push('closed'); return Promise.resolve(); },
    };
  } });
  const booked = () => { const rows = store.usage({ path: 'chat-browse:t1' }); return rows.ok ? rows.value.map((u) => [u.input, u.output, u.cacheKnown ?? true]) : rows; };
  return { sessions, opened, ended, booked };
};

describe('the small session of a browser goal', () => {
  it('takes the CLI on the user’s own sign-in alone, and only where it is installed', () => {
    expect(['claude-code', 'claude-code-key', 'codex'].map(rig().sessions.takes)).toEqual([true, false, false]);
    expect(rig({ binary: null }).sessions.takes('claude-code')).toBe(false);
  });

  it.each([['what its last turn used', USED, [[31, 7, true]]], ['a turn that said nothing as unknown', undefined, [[0, 0, false]]]] as const)('opens on the user’s model with one tool, and books %s', async (_what, last, rows) => {
    const r = rig(last === undefined ? {} : { last });
    const result = await r.sessions.hold({ turnId: 't1', model: 'chosen', effort: 'low' }, async (drive) => {
      const talk = await drive.converse?.();
      if (talk?.ok !== true) return err('no conversation');
      expect(await talk.value.say({ text: 'the page' })).toMatchObject({ ok: true, value: { move: { done: { answer: 'it is there' } } } });
      await talk.value.close();
      return ok('done');
    });
    expect(result).toEqual(ok('done'));
    expect(r.opened).toEqual([{ model: 'chosen', effort: 'low', binary: '/installed/cli', cwd: '/repo', tools: ['next'] }]);
    expect(r.booked()).toEqual(rows);
    expect(r.ended).toEqual(['closed']);
  });
});
