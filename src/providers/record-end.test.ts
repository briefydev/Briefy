import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { recordEnd } from './record-end.js';

type Block = { readonly type: 'text'; readonly text: string } | { readonly type: 'tool_use'; readonly id: string; readonly name: string };
const said = (id: string, ...content: Block[]): SDKMessage => JSON.parse(JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id, content: content.map((b) => (b.type === 'tool_use' ? { ...b, input: {} } : b)) } })) as never;
const text = (t: string): Block => ({ type: 'text', text: t });
const call = (id: string, name: string): Block => ({ type: 'tool_use', id, name: `mcp__briefy__${name}` });

// Run 8 of the 17-job matrix (2026-12-03, Opus 5.5): the installed CLI asked the model once more after the ledger, on
// 15 of 17 turns. The turn now ends where Briefy's own loop ends it (`turn.ts endsOn`).
describe('a turn on the installed CLI ends on its bookkeeping', () => {
  const end = () => recordEnd(new Set(['record_ledger', 'suggest_next']));
  const answer = async (e: ReturnType<typeof end>, tool: string): Promise<unknown> => e.hook({ hook_event_name: 'PostToolUse', tool_name: `mcp__briefy__${tool}` } as never, undefined, { signal: new AbortController().signal });

  it('stops after the last recording of a message that holds recordings alone, its reply written', async () => {
    const e = end();
    e.heard(said('m1', text('Done: the chapter is 1,510 words.')));
    e.heard(said('m2', call('a', 'record_ledger')));
    e.heard(said('m2', call('b', 'suggest_next')));
    expect([await answer(e, 'record_ledger'), await answer(e, 'suggest_next')]).toEqual([{}, { continue: false, stopReason: '' }]);
  });

  it('goes on where a recording comes before any reply, or beside a call that works, or in a new turn', async () => {
    const early = end();
    early.heard(said('m1', call('a', 'record_ledger')));
    expect(await answer(early, 'record_ledger')).toEqual({});
    const mixed = end();
    mixed.heard(said('m1', text('Here it is.'), call('a', 'record_ledger'), { type: 'tool_use', id: 'b', name: 'Bash' }));
    expect(await answer(mixed, 'record_ledger')).toEqual({});
    const next = end();
    // A reply, then Esc: that turn may end with no result heard; the next turn still starts with no reply.
    next.heard(said('m1', text('Looking…')));
    next.began();
    next.heard(said('m2', call('a', 'record_ledger')));
    expect(await answer(next, 'record_ledger')).toEqual({});
  });

  it('goes on where words came before work and only the guess follows it: those words were progress, not the reply', async () => {
    const e = end();
    e.heard(said('m1', text('The styles are in. Now I am taking screenshots.'), { type: 'tool_use', id: 'a', name: 'Bash' }));
    e.heard(said('m2', call('b', 'suggest_next')));
    expect(await answer(e, 'suggest_next')).toEqual({});
    e.heard(said('m3', text('Done: the page fits a phone.')));
    e.heard(said('m4', call('c', 'suggest_next')));
    expect(await answer(e, 'suggest_next')).toEqual({ continue: false, stopReason: '' });
  });

  // The CLI runs no Stop hook after a hook ended its turn (CLI 2.1.335, 2026-12-03): the turn's tests settle first, and a
  // failure goes back to the model instead of the end.
  it('settles the turn before it ends it: a reason goes back to the model, none ends the turn', async () => {
    const reasons = ['npm test failed: 1 of 3', null];
    const e = recordEnd(new Set(['record_ledger']), () => Promise.resolve(reasons.shift() ?? null));
    e.heard(said('m1', text('Fixed the rounding.'), call('a', 'record_ledger')));
    expect(await answer(e, 'record_ledger')).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'npm test failed: 1 of 3' } });
    e.heard(said('m2', text('Fixed again.'), call('b', 'record_ledger')));
    expect(await answer(e, 'record_ledger')).toEqual({ continue: false, stopReason: '' });
  });
});
