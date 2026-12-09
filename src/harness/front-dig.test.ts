// Front-door E3: on 2026-10-27 a chat read `act trace/diff 1911` 37 times for 26 min on a line nobody waited on. Such a
// line reads six times, and one thing twice; a line the person typed is the agent's to read as it judges (the 17-job
// matrix, 2026-11-30); acting, showing, filing and asking are never digging.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { digging } from './front-dig.js';
import { toolCtx } from '../tools/fixture.js';
import { defineTool, toolOk, type Tool, type ToolContext } from '../tools/types.js';

const tool = (name: string): Tool => defineTool({ name, description: name, schema: z.object({}), permission: 'read', cost: 'free', handler: () => Promise.resolve(toolOk('')) });
const base = toolCtx();
const on = (turnId: string, kind: ToolContext['turnKind'] = 'event'): ToolContext => ({ ...base, turnId, turnKind: kind });
const refusal = (d: 'allow' | { readonly refused: string }): string => (d === 'allow' ? '' : d.refused);
const trace = { verb: 'trace', id: '1911' };
/** The budget over permits that allow everything: and every call that reached them. */
const counted = (): { readonly permits: ReturnType<typeof digging>; readonly asked: readonly string[] } => {
  const asked: string[] = [];
  return { permits: digging((t, input) => { asked.push(`${t.name} ${JSON.stringify(input)}`); return Promise.resolve('allow'); }), asked };
};

describe('the chat\'s digging budget', () => {
  it('lets a line nobody typed read six times and one thing twice, then refuses with the way on', async () => {
    const { permits, asked } = counted();
    const turn = on('t1');
    expect(await permits(tool('act'), trace, turn)).toBe('allow');
    expect(await permits(tool('act'), trace, turn)).toBe('allow');
    expect(refusal(await permits(tool('act'), trace, turn))).toContain('delegate the digging as a task');
    for (const n of [1, 2, 3, 4]) expect(await permits(tool('read_file'), `src/${String(n)}.ts`, turn)).toBe('allow');
    expect(refusal(await permits(tool('git'), 'log', turn))).toContain('read 6 times');
    // A refused read is no read, and none reached the permit beneath.
    expect(asked).toHaveLength(6);
    // The next line starts with a budget of its own.
    expect(await permits(tool('act'), trace, on('t2'))).toBe('allow');
    // A line a script or another agent sent is held to the same budget.
    const sent = { ...on('t3', 'chat'), turnFrom: 'script' };
    for (const n of [1, 2, 3, 4, 5, 6]) expect(await permits(tool('shell'), `ls ${String(n)}`, sent)).toBe('allow');
    expect(refusal(await permits(tool('shell'), 'ls 7', sent))).toContain('read 6 times');
  });

  it('never caps a line the person typed: 40 reads and runs, one thing 10 times, all reach the permit', async () => {
    const { permits, asked } = counted();
    const typed = on('t1', 'chat');
    for (const n of Array.from({ length: 10 }, (_, i) => i)) {
      for (const name of ['read_file', 'shell', 'list_files']) expect(await permits(tool(name), `f${String(n)}`, typed)).toBe('allow');
      expect(await permits(tool('act'), trace, typed)).toBe('allow');
    }
    expect(asked).toHaveLength(40);
  });

  it('never counts acting, showing, filing or asking, on any line', async () => {
    const { permits, asked } = counted();
    for (const n of Array.from({ length: 10 }, (_, i) => i)) {
      for (const name of ['browser', 'device', 'delegate', 'ask_user', 'remember']) expect(await permits(tool(name), String(n), on('t1'))).toBe('allow');
      // "Showing it in your file manager … failed — this line has read 6 times" (the 17-job matrix): act show is no read.
      expect(await permits(tool('act'), { verb: 'show', text: 'deck.pptx' }, on('t1'))).toBe('allow');
    }
    expect(asked).toHaveLength(60);
  });
});
