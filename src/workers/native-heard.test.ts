// A native Codex call shows from its start, with the CLI's own reading of what it does, and its answer once under it;
// a preamble's words show as they are written.
import { expect, it } from 'vitest';
import { channel, type Channel } from '../core/channel.js';
import type { Notice } from '../providers/codex-app.js';
import type { WorkerEvent } from './adapter.js';
import { nativeWorkerEvents } from './native-heard.js';
import { emptyReport } from './report.js';
import { ALIVE_MS, recordedNotices, stillest } from './stream-fixture.js';

const TURN = { turnId: 't1', asked: null, before: null };
const command = '/bin/zsh -lc "sed -n 1,40p scripts/near.mts; rg -n BUDGET_MS scripts"';
const c1 = {
  type: 'commandExecution', id: 'c1', command, status: 'inProgress',
  commandActions: [{ type: 'read', command, name: 'near.mts', path: 'scripts/near.mts' }, { type: 'search', command, query: 'BUDGET_MS', path: 'scripts' }],
};

/** A turn being heard: its notices go in, its worker events come out. */
const turnOpened = (): { readonly inbox: Channel<Notice>; readonly events: AsyncGenerator<WorkerEvent> } => {
  const inbox = channel<Notice>();
  return { inbox, events: nativeWorkerEvents(inbox, TURN, () => undefined) };
};

/** The turn's end, and every event still to come out of it. */
const ended = async (o: ReturnType<typeof turnOpened>): Promise<readonly WorkerEvent[]> => {
  o.inbox.push({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
  const rest: WorkerEvent[] = [];
  for await (const event of o.events) rest.push(event);
  return rest;
};

it('records provider timestamps for a model response without charging a tool or an unobserved start to the model', async () => {
  const turn = turnOpened();
  const item = { type: 'reasoning', id: 'r1' };
  turn.inbox.push({ method: 'item/completed', params: { item: { ...item, startedAtMs: 10 }, turnId: 'different', completedAtMs: 50 } });
  turn.inbox.push({ method: 'item/started', params: { item, turnId: 't1', startedAtMs: 100 } });
  turn.inbox.push({ method: 'item/completed', params: { item, turnId: 't1', completedAtMs: 140 } });
  turn.inbox.push({ method: 'item/completed', params: { item: { ...item, id: 'other' }, turnId: 't1', completedAtMs: 230 } });
  expect((await ended(turn)).filter((e) => e.type === 'modelTime')).toEqual([{ type: 'modelTime', source: 'response-item', sampleId: 'r1', startedAt: 100, ms: 40 }]);
});

it('reports a direct browser call and its result once, keeping image bytes out of the activity log', async () => {
  const turn = turnOpened();
  const item = { id: 'shot', type: 'dynamicToolCall', namespace: 'briefy', tool: 'browser', arguments: { action: 'screenshot' } };
  turn.inbox.push({ method: 'item/started', params: { item: { ...item, status: 'inProgress' } } });
  turn.inbox.push({ method: 'item/completed', params: { item: { ...item, status: 'completed', success: true, contentItems: [{ type: 'inputText', text: 'Page captured' }, { type: 'inputImage', imageUrl: 'data:image/png;base64,privatebytes' }] } } });
  const calls = (await ended(turn)).filter((event) => event.type === 'tool' || event.type === 'result');
  expect(calls).toMatchObject([{ type: 'tool', name: 'mcp:briefy/browser', input: item.arguments }, { type: 'result', ok: true, lines: ['Page captured', '[screenshot]'] }]);
  expect(JSON.stringify(calls)).not.toContain('privatebytes');
});

it('passes capacity and reconnect retries to the harness while the native turn is still running', async () => {
  const turn = turnOpened();
  for (const message of ['Selected model is at capacity. Please try a different model.', 'Reconnecting... 2/5 (service unavailable)']) {
    turn.inbox.push({ method: 'error', params: { turnId: 't1', willRetry: true, error: { message } } });
  }
  const rest = await ended(turn);
  expect(rest.filter((e) => e.type === 'retry')).toEqual([
    { type: 'retry', attempt: null, of: null, inMs: null, reason: 'Selected model is at capacity. Please try a different model.' },
    { type: 'retry', attempt: 2, of: 5, inMs: null, reason: 'service unavailable' },
  ]);
  expect(rest.filter((e) => e.type === 'usage')).toHaveLength(1);
});

it('draws a command and a change from their start with their actions and lines, each answer once, and a change never started whole', async () => {
  const turn = turnOpened();
  const { inbox, events } = turn;
  inbox.push({ method: 'item/started', params: { item: c1 } });
  expect((await events.next()).value).toEqual({ type: 'tool', id: 'c1', name: 'command', parent: null, input: {
    command, commandActions: [{ type: 'read', path: 'scripts/near.mts', name: 'near.mts' }, { type: 'search', query: 'BUDGET_MS', path: 'scripts' }],
  } });
  const f0 = { type: 'fileChange', id: 'f0', status: 'inProgress', changes: [{ path: 'src/verify-scope.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1 @@\n-a\n-b\n+c' }] };
  inbox.push({ method: 'item/started', params: { item: f0 } });
  expect((await events.next()).value).toEqual({ type: 'tool', id: 'f0', name: 'file_change', parent: null, input: {
    changes: [{ path: 'src/verify-scope.ts', kind: 'update', added: 1, removed: 2 }],
  } });
  inbox.push({ method: 'item/completed', params: { item: { ...c1, status: 'completed', exitCode: 0, aggregatedOutput: 'BUDGET_MS = 90\n' } } });
  inbox.push({ method: 'item/completed', params: { item: { ...f0, status: 'completed' } } });
  inbox.push({ method: 'item/completed', params: { item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'scripts/near.mts', kind: { type: 'update' }, diff: '@@ -1 +1,2 @@\n-a\n+b\n+c' }] } } });
  const calls = (await ended(turn)).filter((e) => e.type === 'tool' || e.type === 'result');
  expect(calls.map((e) => `${e.type} ${e.id}`)).toEqual(['result c1', 'result f0', 'tool f1', 'result f1']);
  expect(calls[1]).toMatchObject({ tail: '1 file', ok: true });
  expect(calls[2]).toMatchObject({ input: { changes: [{ path: 'scripts/near.mts', kind: 'update', added: 2, removed: 1 }] } });
  expect(calls[3]).toMatchObject({ tail: '1 file', ok: true });
});

it('says a preamble’s words as they are written and only the rest on its end, and still reads the report off the answer', async () => {
  const preamble = { type: 'agentMessage', id: 'm1', phase: 'commentary' };
  const turn = turnOpened();
  turn.inbox.push({ method: 'item/started', params: { item: { ...preamble, text: '' } } });
  for (const delta of ['Reading the ', 'budget check']) {
    turn.inbox.push({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta } });
    expect((await turn.events.next()).value).toEqual({ type: 'text', text: delta });
  }
  turn.inbox.push({ method: 'item/completed', params: { item: { ...preamble, text: 'Reading the budget check first.' } } });
  turn.inbox.push({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'm2', text: JSON.stringify(emptyReport({ summary: 'Checked the budget' })), phase: 'final_answer' } } });
  const rest = await ended(turn);
  expect(rest.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: ' first.' }]);
  expect(rest.at(-1)).toMatchObject({ type: 'output', output: { kind: 'report', summary: 'Checked the budget' } });
});

it('says a thought where it opens, once more where its summary names what it is about, and where it ends', async () => {
  const turn = turnOpened();
  turn.inbox.push({ method: 'item/started', params: { item: { type: 'reasoning', id: 'r1', summary: [] } } });
  expect((await turn.events.next()).value).toEqual({ type: 'thinking', subject: '', ended: false });
  for (const delta of ['**Checking ', 'the budget**', '\n\nThe near run reads BUDGET_MS']) turn.inbox.push({ method: 'item/reasoning/summaryTextDelta', params: { itemId: 'r1', summaryIndex: 0, delta } });
  expect((await turn.events.next()).value).toEqual({ type: 'thinking', subject: 'Checking the budget', ended: false });
  turn.inbox.push({ method: 'item/completed', params: { item: { type: 'reasoning', id: 'r1', summary: ['**Checking the budget**\n\nThe near run reads BUDGET_MS'] } } });
  expect((await ended(turn)).filter((e) => e.type === 'thinking')).toEqual([{ type: 'thinking', subject: 'Checking the budget', ended: true }]);
});

// The design, 2026-10-22: the CLI's plan (`turn/plan/updated`, 0.163.0's own types) is the pane's plan row — said as a
// call of its plan tool, answered at once, so the pane keeps it as the plan and draws no row for it.
it('says the plan as a call of its plan tool, each step where it stands', async () => {
  const turn = turnOpened();
  turn.inbox.push({ method: 'turn/plan/updated', params: { threadId: 'th', turnId: 't1', explanation: null, plan: [{ step: 'read the fetcher', status: 'completed' }, { step: 'add the cursor', status: 'inProgress' }, { step: 'test it', status: 'pending' }] } });
  const todos = [{ content: 'read the fetcher', status: 'completed' }, { content: 'add the cursor', status: 'in_progress' }, { content: 'test it', status: 'pending' }];
  expect((await turn.events.next()).value).toEqual({ type: 'tool', id: 'plan:t1:1', name: 'update_plan', input: { todos }, parent: null });
  expect((await turn.events.next()).value).toMatchObject({ type: 'result', id: 'plan:t1:1', ok: true });
});

// The owner, 2026-10-23: "everything should look alive". A command printing a line every 0.2 s, as the app-server streamed
// it (codex-cli 0.163.0, recorded that day): its output shows under the call while it runs — its last five lines, a few
// times a second — and the pane never stands still much longer than the CLI itself did.
it('shows a running command’s last lines as the CLI streams them, from a recorded run', async () => {
  const rec = recordedNotices('codex-0.163.0-command.json');
  let now = 0;
  async function* heard(): AsyncGenerator<Notice> {
    await Promise.resolve();
    for (const { t, m } of rec) {
      now = t;
      yield m;
    }
  }
  const out: { readonly t: number; readonly e: WorkerEvent }[] = [];
  for await (const e of nativeWorkerEvents(heard(), TURN, () => undefined, () => now)) out.push({ t: now, e });
  const pieces = rec.filter((r) => r.m.method === 'item/commandExecution/outputDelta').map((r) => r.t);
  const progress = out.flatMap((o) => (o.e.type === 'progress' ? [{ t: o.t, lines: o.e.lines }] : []));
  expect(progress.length).toBeGreaterThan(5);
  expect(progress.length).toBeLessThan(pieces.length);
  expect(progress.every((p) => p.lines.length <= 5 && /^line \d+$/u.test(p.lines.at(-1) ?? ''))).toBe(true);
  const from = pieces[0] ?? 0;
  const to = pieces.at(-1) ?? 0;
  expect(stillest(progress.map((p) => p.t), from, to)).toBeLessThanOrEqual(stillest(pieces, from, to) + ALIVE_MS);
  // Its answer comes once, after its last lines.
  expect(out.filter((o) => o.e.type === 'result')).toHaveLength(1);
});

it('marks a command and a change the CLI ended as declined as refused, from recorded notices, and no call that only failed', async () => {
  const turn = turnOpened();
  // As app-server 0.166.0 and 0.177.1 sent them; the scratch folder replaced by /repo.
  const items = [
    { type: 'commandExecution', id: 'call_2', pluginId: null, scriptPath: null, command: "/bin/zsh -lc 'git switch main'", cwd: '/repo', processId: null, source: 'agent', status: 'declined', commandActions: [{ type: 'unknown', command: 'git switch main' }], aggregatedOutput: null, exitCode: null, durationMs: null, startedAtMs: 1798111738685, completedAtMs: 1798111738687 },
    { type: 'fileChange', id: 'call_6', changes: [{ path: '/repo/a.txt', kind: { type: 'add' }, diff: 'hi\n' }], status: 'declined', startedAtMs: 1798111738709, completedAtMs: 1798111738710 },
    { type: 'mcpToolCall', id: 'call_5', server: 'probe', environmentId: null, tool: 'deploy', status: 'failed', arguments: {}, appContext: null, mcpAppUi: null, pluginId: null, readOnlyHint: null, result: null, error: { message: 'user rejected MCP tool call' }, durationMs: 0, startedAtMs: 1798111738697, completedAtMs: 1798111738698 },
  ];
  for (const item of items) {
    turn.inbox.push({ method: 'item/started', params: { item: { ...item, status: 'inProgress' } } });
    turn.inbox.push({ method: 'item/completed', params: { item } });
  }
  const results = (await ended(turn)).flatMap((e) => (e.type === 'result' ? [[e.id, e.ok, e.refused]] : []));
  expect(results).toEqual([['call_2', false, true], ['call_6', false, true], ['call_5', false, undefined]]);
});
