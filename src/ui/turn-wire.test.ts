// A line's task is the one its own turn filed (row 41, 2026-10-01). With lines queued at the daemon, a `say` — or a
// `+` line — waiting behind another hears that line's `task.created` on its own stream, and `--wait` then waited on
// somebody else's task. The daemon names what each turn filed in the turn's answer; the stream is read only for a
// daemon older than that, which names nothing.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import type { Client } from './client.js';
import { runTurn } from './turn-wire.js';

/** What a line's turn comes to when the daemon answers it with `answer`, after the line ahead of this one filed
 *  task 7 — which this client heard, as every client on the repo does. `sent` keeps what went out. */
const said = (answer: Record<string, unknown>, sent: unknown[] = []): ReturnType<typeof runTurn> => {
  const bus = createBus();
  const client: Client = {
    call: (method, params) => {
      sent.push(params);
      if (method === 'turn.run') bus.emit({ type: 'task.created', taskId: '7', brief: 'the line ahead', compiled: null });
      return Promise.resolve(ok(method === 'turn.run' ? answer : {}));
    },
    attach: () => undefined,
    onEvent: (l) => bus.subscribe(l),
    close: () => undefined,
  };
  return runTurn(client, { input: 'the line', kind: 'task' });
};

describe("a line's task", () => {
  it('is the one the daemon says this turn filed, never one heard while the line waited', async () => {
    expect(await said({ text: 'answered', filed: [] })).toEqual(ok({ text: 'answered', task: null }));
    expect(await said({ text: '→ implement #8', filed: ['8'] })).toEqual(ok({ text: '→ implement #8', task: '8' }));
  });

  it('is the last of several, each the daemon says to wait on named beside it', async () => {
    expect(await said({ text: 'both', filed: ['7', '9', '8'], tasks: ['7', '8'] })).toEqual(ok({ text: 'both', task: '8', tasks: ['7', '8'] }));
    expect(await said({ text: 'a race', filed: ['7', '8'] })).toEqual(ok({ text: 'a race', task: '8' }));
  });

  it('is read off the stream, as before, from a daemon that names none', async () => {
    expect(await said({ text: '→ implement #7' })).toEqual(ok({ text: '→ implement #7', task: '7' }));
  });

  it('goes out as the line was asked for: `+` sends it as work', async () => {
    const sent: unknown[] = [];
    await said({ text: '' }, sent);
    expect(sent).toMatchObject([{ input: 'the line', kind: 'task' }]);
    expect(sent[0]).toHaveProperty('toolOwner', expect.stringMatching(/^[\da-f-]{36}$/u));
    await said({ text: '' }, sent);
    expect(sent[1]).not.toEqual(sent[0]);
  });
});
