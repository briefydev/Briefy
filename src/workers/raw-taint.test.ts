// §25.66, the raw adapter's half — R20 review, 2026-09-12.
//
// The finding: `raw-tools.ts` gives `read_file` and `list_files` `card: null`, so `callRawTool` never calls
// `onPermission` for them (`raw-tools.test.ts` already pins that: its `asked` list holds only the edit and the
// two shell commands). Split 1 armed taint from the permission gate alone, so a raw worker could `read_file
// .env` and stay clean — and the outward call after it would read `outward`, not `taint`. Harmless on `dev`
// only because no classifier was wired and every outward call was a card anyway; live the moment split 2 lands.
//
// What makes it a non-issue rather than a fix owed: the raw loop **announces** every call before it runs it, so
// the arming feed split 2 moved taint onto (`harness/legs.ts` → `worker.tool`) sees the read the gate never did.
// This file proves that announcement exists and that the gate really is never asked, which is the pair of facts
// the whole argument rests on. That the announcement then taints is `judge-verdicts.test.ts`.
import { describe, expect, it } from 'vitest';
import { rawSpawn, tempDir } from './fixture.js';
import { rawAdapter } from './raw.js';
import type { WorkerEvent } from './adapter.js';
import type { Provider, StreamEvent } from '../providers/types.js';

const REPORTED = { kind: 'report', summary: 'read it', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };

/** A model that reads `.env` and then reports. Two rounds, because the loop asks again after a round that did
 *  not call `report`. */
const saying = (rounds: readonly (readonly { readonly name: string; readonly input: unknown }[])[]): Provider => {
  let round = 0;
  return {
    id: 'openai',
    toolMode: 'dispatch',
    keepsHistory: false,
    // eslint-disable-next-line @typescript-eslint/require-await
    async *stream(): AsyncIterable<StreamEvent> {
      const calls = rounds[round] ?? [];
      round += 1;
      for (const [i, call] of calls.entries()) yield { type: 'tool_call', call: { id: `c${String(i)}`, name: call.name, input: call.input } };
      yield { type: 'done', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, finish: 'stop', providerTtftMs: null };
    },
    close: () => Promise.resolve(),
  };
};

const ran = async (cwd: string, asked: string[], rounds: readonly (readonly { readonly name: string; readonly input: unknown }[])[]): Promise<readonly WorkerEvent[]> => {
  const o = rawSpawn({
    cwd,
    onPermission: (req) => {
      asked.push(req.what);
      return Promise.resolve('allow');
    },
  });
  const worker = rawAdapter({ id: 'raw-openai', model: 'm', window: 1000, quota: 'api', open: () => saying(rounds) }).spawn(o);
  const events: WorkerEvent[] = [];
  for await (const e of worker.send('go')) events.push(e);
  await worker.close();
  return events;
};

describe('a raw worker’s read of a secret', () => {
  it('never reaches the permission gate — the tool carries no card at all', async () => {
    const asked: string[] = [];
    await ran(await tempDir(), asked, [[{ name: 'read_file', input: { path: '.env' } }], [{ name: 'report', input: REPORTED }]]);
    // This is the finding, stated as a test rather than as a worry: arming taint here would never have fired.
    expect(asked).toEqual([]);
  });

  it('is announced before it runs, which is the feed taint actually arms on', async () => {
    const events = await ran(await tempDir(), [], [[{ name: 'read_file', input: { path: '.env' } }], [{ name: 'report', input: REPORTED }]]);
    // `harness/legs.ts` turns every one of these into `worker.tool`, for every adapter and with no new wire —
    // which is why the arming point moved here rather than onto a callback threaded through the pool.
    expect(events.find((e) => e.type === 'tool')).toMatchObject({ name: 'read_file', input: { path: '.env' }, parent: null });
    // And it is announced *before* the call is made, so a read that fails still taints — there is no `.env` in
    // an empty worktree, and a task that tried to read a secret is not one to give the benefit of the doubt to.
    expect(events.filter((e) => e.type === 'tool')).toHaveLength(2);
  });

  it('still raises a card for the tools that do carry one, so nothing was traded away', async () => {
    const asked: string[] = [];
    await ran(await tempDir(), asked, [[{ name: 'write_file', input: { path: 'a.ts', content: 'x' } }], [{ name: 'report', input: REPORTED }]]);
    expect(asked).toEqual(['Write a.ts']);
  });
});
