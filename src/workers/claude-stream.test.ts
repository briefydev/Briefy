import { randomUUID } from 'node:crypto';
// P1 — the worker runs headless and Briefy draws it. Three of the five accept lines are about what comes off
// the stream rather than what is on the screen, and this is where they are judged, against one recorded turn
// (`transcripts/headless-turn.ts`):
//
//  · a **question** with options arrives as a card from the stream, not from a hook: the vendor's own
//    `AskUserQuestion` never runs, its questions and its option labels reach the developer's channel, and the
//    answer goes back as words the model reads. On a terminal this was a wall — "nobody is at this terminal to
//    answer" — because the CLI would have drawn the question on a screen Briefy types into and never reads.
//  · a **permission** is answered on the permission channel and the worker carries on: no notification of any
//    kind is on the stream, because headless there is no hook to raise one.
//  · **usage** off the stream reaches the row: the fixture's numbers, through the tree the client reduces.
import { describe, expect, it, vi } from 'vitest';
import { reduceTree, emptyTree, type Tree } from '../ui/tree.js';
import type { Stamped } from '../core/events.js';
import { SESSION_ENDED } from '../core/fault.js';
import { fromMessage, permissionGate, questionsIn, sendOn, steerOn, ASK_TOOL, type Marks } from './claude-stream.js';
import { claudeSdkMessage } from '../providers/claude-messages.js';
import type { SpawnOptions, WorkerEvent } from './adapter.js';
import { createBus } from '../core/events.js';
import { fields } from '../core/json.js';
import { jailFor } from './jail.js';
import { recorded, tempDir } from './fixture.js';
import { join } from 'node:path';
import { openDb } from '../memory/db.js';
import type { Store } from '../memory/store.js';
import { freshStore } from '../harness/fixture.js';
import { rewind } from '../memory/fixture.js';
import { ALIVE_MS, recordedStream, stillest } from './stream-fixture.js';
import { cachedInputRatio, costUsd } from '../providers/models.js';
import { spentOf } from '../harness/spend.js';
import { VITEST_FAIL } from '../harness/test-run-fixture.js';
import type { ApiKeySource, CanUseTool, ModelUsage, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { channel } from '../core/channel.js';
import { ASK_USE_ID, CACHE_READ, CONTEXT_TOKENS, COST_USD, HEADLESS_TURN, INPUT_TOKENS, OUTPUT_TOKENS, RESUMED_TOTAL_USD, RESUMED_TURN, RESUMED_TURN_USD, SESSION_ID, TOOL_USE_ID } from './transcripts/headless-turn.js';

/** A recorded message the SDK would have handed over: an object that says its type (`stream-fixture.ts` reads JSON). */
const isSdkMessage = (m: unknown): m is SDKMessage => typeof m === 'object' && m !== null && 'type' in m && typeof m.type === 'string';

const recordedRequest = (): Extract<SDKMessage, { type: 'assistant' }> => {
  const request = HEADLESS_TURN.find((m) => m.type === 'assistant');
  if (request?.type !== 'assistant') throw new Error('the recording has no request');
  return request;
};
const usageRows = (store: Store) => {
  const read = store.usage({});
  if (!read.ok) throw read.error;
  return read.value;
};

const anySource: unknown = expect.any(String);
const interruptedSettlement = (id: string): unknown => expect.objectContaining({ final: false, requests: [id] });
const finalSettlement: unknown = expect.objectContaining({ final: true });
const remainderCost: unknown = expect.closeTo(0.15);

const TASK = '58';
const WORKER = 'claude-code-1';
const at = 1_757_000_000_000;

/** The whole recorded turn as worker events, and the marks it left on the way past. */
const played = (): { readonly events: readonly WorkerEvent[]; readonly marks: Marks } => {
  const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
  return { events: HEADLESS_TURN.flatMap((m) => fromMessage(m, marks)), marks };
};

/** A sub-agent's own end, as the stream says it after the call's launch result (measured 2026-09-13: a background
 *  sub-agent's result comes at launch, and this at its end, carrying the call's tool-use id). */
const notification = (toolUseId: string): SDKMessage => ({ type: 'system', subtype: 'task_notification', task_id: 'a1', tool_use_id: toolUseId, status: 'completed', output_file: '', summary: 'slept', uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID });

/** What the vendor hands its permission callback beside the call, and the two answers this file reads off it. */
const GATE_MS = 50;
const gateOptions = { signal: AbortSignal.timeout(GATE_MS), toolUseID: TOOL_USE_ID, requestId: 'req-1' };
const decide = async (gate: CanUseTool, tool: string, input: Record<string, unknown>): Promise<{ readonly behavior: string; readonly message: string }> => {
  const answer = await gate(tool, input, gateOptions);
  if (answer === null) return { behavior: 'none', message: '' };
  return { behavior: answer.behavior, message: answer.behavior === 'deny' ? answer.message : '' };
};

const recorder = recorded();
const { asked, cards } = recorder;

const spawnOptions = (): SpawnOptions => ({
  workerId: WORKER,
  cwd: '/tmp/wt',
  mode: 'implement',
  bus: createBus(),
  onPermission: recorder.onPermission,
  onAsk: recorder.onAsk,
  forbid: () => null,
  jail: jailFor({ backend: 'off', worktree: '/tmp/wt', writable: [], net: 'none', home: '/tmp', denied: [], guarded: [], vendor: [] }),
  vendorHome: null,
  port: 0,
  profile: 'auto-edits',
});

const WALLS = { reporting: new Set<string>(['TodoWrite']), own: '/tmp/home' };

describe('a headless turn, off the vendor’s own stream', () => {
  it('names the session, so a real terminal can be opened on this very conversation', () => {
    expect(played().marks.sessionId).toBe(SESSION_ID);
  });

  it('carries every tool call with its own id and the one line its answer came back as', () => {
    const events = played().events;
    expect(events).toContainEqual({ type: 'tool', id: TOOL_USE_ID, name: 'Bash', input: { command: 'npm run check' }, parent: null });
    expect(events).toContainEqual({ type: 'result', id: TOOL_USE_ID, tail: '874 tests / 160 files passed', ok: true, lines: ['874 tests / 160 files passed', '0 clones'] });
  });

  /** The recorded turn's answer, carrying one result of our own — and its structured twin, where one is given. */
  const answerWith = (id: string, content: string, o: { readonly error?: true; readonly twin?: unknown } = {}): SDKMessage => {
    const answered = HEADLESS_TURN.find((m) => m.type === 'user' && typeof m.message.content !== 'string');
    if (answered?.type !== 'user') throw new Error('the recorded turn has no tool result');
    return { ...answered, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(o.error === true ? { is_error: true } : {}) }] }, ...(o.twin === undefined ? {} : { tool_use_result: o.twin }) };
  };

  // As CLI 2.1.325 sent them: a deny rule, a folder it may not read, and a command that ran and failed.
  it('tells a call the CLI refused from one that ran and failed, with the CLI’s own reason', () => {
    const decided = (m: SDKMessage, id: string, decision: 'accept' | 'reject'): SDKMessage => Object.assign({}, m, { tool_result_meta: [{ id, permission_decision: { decision, source: 'config', reason_type: 'rule' } }] });
    const denied = (id: string, more: Readonly<Record<string, unknown>> = {}): SDKMessage => {
      const said = { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, message: 'denied', uuid: randomUUID(), session_id: SESSION_ID, ...more };
      if (!isSdkMessage(said)) throw new Error('not a message');
      return said;
    };
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const words = 'Permission to use Bash with command touch a has been denied.';
    expect(fromMessage(denied('t1', { decision_reason: 'your settings deny touch' }), marks)).toEqual([]);
    expect(fromMessage(answerWith('t1', words, { error: true }), marks)).toMatchObject([{ type: 'result', id: 't1', ok: false, refused: true, lines: [`${words} — your settings deny touch`] }]);
    const folder = 'File is in a directory that is denied by your permission settings.';
    expect(fromMessage(decided(answerWith('t2', `<tool_use_error>${folder}</tool_use_error>`, { error: true }), 't2', 'reject'), marks)).toMatchObject([{ ok: false, refused: true, lines: [folder] }]);
    const [ran] = fromMessage(decided(answerWith('t3', 'Exit code 1', { error: true }), 't3', 'accept'), marks);
    expect(ran).toMatchObject({ ok: false, lines: ['Exit code 1'] });
    expect(ran).not.toHaveProperty('refused');
    // A refusal whose result never comes, and one that names no call, are still said.
    expect(fromMessage(denied('t4'), marks)).toEqual([]);
    const end = HEADLESS_TURN.find((m) => m.type === 'result');
    if (end === undefined) throw new Error('the recorded turn has no end');
    expect(fromMessage(end, marks)).toContainEqual(expect.objectContaining({ type: 'unmodeled', kind: 'system/permission_denied' }));
    expect(fromMessage(denied('t5', { tool_use_id: undefined }), marks)).toMatchObject([{ type: 'unmodeled', kind: 'system/permission_denied' }]);
  });

  it('carries the test run a call’s whole output was, read before its lines are cut (design #286 slice 9)', () => {
    const ran = answerWith('toolu_vt', VITEST_FAIL, { error: true });
    const [result] = fromMessage(ran, { costSoFar: 0, sessionId: '', context: null });
    expect(result?.type === 'result' && result.tests).toMatchObject({ passed: 18, failed: 2, failures: [{ name: 'sample.test.ts > sum > carries a ten' }, { name: 'sample.test.ts > sum > keeps a sign' }] });
  });

  // The design (2026-10-22): an edit's hunk is numbered as the reference CLIs number it, off the CLI's own patch.
  it('carries where an edit’s change starts, before and after, off the CLI’s own patch', () => {
    const edited = (patch: unknown): SDKMessage => answerWith('toolu_ed', 'The file has been updated successfully.', { twin: { structuredPatch: patch } });
    const [one] = fromMessage(edited([{ oldStart: 40, oldLines: 7, newStart: 40, newLines: 8, lines: [' a', ' b', ' c', '-d', '+e', '+f', ' g'] }]), { costSoFar: 0, sessionId: '', context: null });
    expect(one).toMatchObject({ type: 'result', start: { old: 43, new: 43 } });
    // A change in two places, or no patch at all, has no one place to number from.
    const [two] = fromMessage(edited([{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }, { oldStart: 9, newStart: 9, lines: ['-c', '+d'] }]), { costSoFar: 0, sessionId: '', context: null });
    expect(two).not.toHaveProperty('start');
  });

  it('ends on the report the task is judged by, off the stream and not off a file', () => {
    const output = played().events.find((e) => e.type === 'output');
    expect(output?.type === 'output' && output.output.kind).toBe('report');
  });

  it('raises no notification of any kind: headless there is no hook to raise one', () => {
    // The terminal path's questions and permission prompts arrived as `Notification` hooks and reached the
    // conversation as text. Nothing of the sort is on this stream — a `permission_prompt` here would mean the
    // vendor had drawn a prompt somewhere, which is the whole thing P1 removes.
    const said = played().events.flatMap((e) => (e.type === 'text' ? [e.text] : []));
    expect(said.join('\n')).not.toContain('permission');
    expect(played().events.some((e) => e.type === 'error')).toBe(false);
  });

  it('says plainly a message kind it does not read, never dropping it, and still reads the kinds it does', () => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const unnamed: unknown = { type: 'brand_new', words: 'hello', uuid: '00000000-0000-0000-0000-000000000002', session_id: SESSION_ID };
    const [said] = fromMessage(claudeSdkMessage(unnamed), marks);
    expect(said).toMatchObject({ type: 'unmodeled', kind: 'brand_new' });
    expect(said?.type === 'unmodeled' ? said.text : '').toContain('hello');
    const compacted: SDKMessage = { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 9 }, uuid: '00000000-0000-0000-0000-000000000001', session_id: SESSION_ID };
    expect(fromMessage(compacted, marks)).toMatchObject([{ type: 'unmodeled', kind: 'system/compact_boundary' }]);
    expect(fromMessage(notification('toolu_bg'), marks)).toEqual([]);
  });

  it('marks the CLI’s bookkeeping as known and still yields each message, so the silence clocks hear it', () => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const known = (m: Record<string, unknown>): unknown => fromMessage(claudeSdkMessage({ uuid: '00000000-0000-0000-0000-000000000003', session_id: SESSION_ID, ...m }), marks).map((e) => [e.type, e.type === 'unmodeled' && e.known === true]);
    const status = { type: 'system', subtype: 'status' };
    for (const m of [{ type: 'command_lifecycle', command_uuid: 'c', state: 'queued' }, { type: 'system', subtype: 'background_tasks_changed', tasks: [] }, { type: 'system', subtype: 'commands_changed', commands: [] }, { type: 'system', subtype: 'vcs_state_changed' }, { ...status, status: 'requesting' }, { ...status, status: null, permissionMode: 'plan' }]) {
      expect(known(m)).toEqual([['unmodeled', true]]);
    }
    for (const m of [{ ...status, status: 'compacting' }, { ...status, status: 'resting' }, { ...status, status: null, permissionMode: 'plan', compact_result: 'failed' }, { type: 'brand_new' }]) {
      expect(known(m)).toEqual([['unmodeled', false]]);
    }
  });

  it("tells the pool when a sub-agent has ended, by the call's own tool-use id, and yields nothing for it (R20 pass 8)", () => {
    const ended: string[] = [];
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null, ended: (id) => ended.push(id) };
    expect(fromMessage(notification('toolu_bg'), marks)).toEqual([]);
    expect(ended).toEqual(['toolu_bg']);
  });

  // The estimate between is said too, for the pane to count up as the chat's row does. A sub-agent's thought is still
  // its own.
  it('says where its own thought opens, the estimate as it moves, and where it ends — nothing of a sub-agent’s', () => {
    const marks: Marks = { costSoFar: 0, sessionId: SESSION_ID, context: null };
    const base = { uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID } as const;
    const opened = (parent: string | null): SDKMessage => ({ ...base, type: 'stream_event', parent_tool_use_id: parent, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } } });
    const stream: readonly SDKMessage[] = [
      opened(null),
      { ...base, type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50 },
      { ...base, type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 0 },
      opened('toolu_sub'),
      { ...base, type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index: 0 } },
    ];
    const said = stream.map((m) => fromMessage(m, marks));
    expect(said).toEqual([
      [{ type: 'thinking', subject: '', ended: false, tokens: 0 }],
      [{ type: 'thinking', subject: '', ended: false, tokens: 50 }],
      [],
      [],
      [{ type: 'thinking', subject: '', ended: true, tokens: 50 }],
    ]);
  });

  // A file being written streams its input for many seconds (a 150-line one, 754 pieces over 25 s), and the pane must
  // not read `quiet` for them. A 60-line Write as the CLI streamed it (2.1.309, recorded), its clock the
  // recording's: the call is said from its first byte, named once its path is whole, its lines counted as they come —
  // and the pane never stands still much longer than the CLI's own longest gap.
  it('says the call its model is writing as the CLI streams it, from a recorded write', () => {
    const rec = recordedStream('claude-2.1.309-write.json').flatMap(({ t, m }) => (isSdkMessage(m) ? [{ t, m }] : []));
    const marks: Marks = { costSoFar: 0, sessionId: SESSION_ID, context: null };
    const said: { readonly t: number; readonly e: WorkerEvent }[] = [];
    vi.useFakeTimers();
    try {
      for (const { t, m } of rec) {
        vi.setSystemTime(t);
        for (const e of fromMessage({ ...m, uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID }, marks)) said.push({ t, e });
      }
    } finally {
      vi.useRealTimers();
    }
    const calls = said.flatMap((s) => (s.e.type === 'calling' ? [{ t: s.t, ...s.e }] : []));
    expect(calls[0]).toMatchObject({ name: 'Write', input: {}, lines: 0 });
    expect(calls.at(-1)).toMatchObject({ name: 'Write', input: { file_path: '/repo/notes.md' }, lines: 60 });
    const pieces = rec.filter((r) => r.m.type === 'stream_event' && r.m.event.type === 'content_block_delta' && r.m.event.delta.type === 'input_json_delta').map((r) => r.t);
    const from = pieces[0] ?? 0;
    const to = pieces.at(-1) ?? 0;
    expect(stillest(calls.map((c) => c.t), from, to)).toBeLessThanOrEqual(stillest(pieces, from, to) + ALIVE_MS);
  });

  // A worker writes a long script as one command, for minutes: its lines are what says the row is alive.
  it.each(['Bash', 'mcp__briefy__outside'])('counts the lines of a command as %s is written, before it is whole', (name) => {
    const from = recordedStream('claude-2.1.309-write.json').flatMap(({ m }) => (isSdkMessage(m) && m.type === 'stream_event' ? [m] : []))[0];
    if (from === undefined) throw new Error('the recorded write lacks a stream event');
    const marks: Marks = { costSoFar: 0, sessionId: SESSION_ID, context: null };
    const heard = (event: typeof from.event): readonly WorkerEvent[] => fromMessage({ ...from, event }, marks);
    const piece = (partial_json: string): readonly WorkerEvent[] => heard({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json } });
    heard({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'c1', name, input: {} } });
    expect(piece('{"command":"cat > a.sh <<E\\necho 1\\necho 2')).toEqual([{ type: 'calling', id: 'c1', name, input: {}, lines: 3 }]);
    expect(piece('\\necho 3')).toEqual([{ type: 'calling', id: 'c1', name, input: {}, lines: 4 }]);
  });

  // A command sent to the background answers at launch, and its notification is its end. The stream is the host's own,
  // in its order (Claude Code 2.1.300, a recorded run of `claude -p --output-format stream-json --verbose`). Its ids
  // and words are as quoted; a field the SDK type requires and the quote left out (uuid, session_id, description) is
  // filled, and the two turn results are the recorded turn's own. The quote elided the notification's summary, so
  // `SUMMARY` stands in for it.
  describe('a Bash call started in the background, as the host streams it', () => {
    const ID = 'toolu_01Wyaj8xSC1vCr9Zzr3rgiTi';
    const TASK_ID = 'b7js00dpy';
    const SUMMARY = 'Background command "sleep 3; echo hi" completed';
    const turn = HEADLESS_TURN.find((m) => m.type === 'assistant');
    const answer = HEADLESS_TURN.find((m) => m.type === 'user');
    const ended = HEADLESS_TURN.find((m) => m.type === 'result');
    if (turn?.type !== 'assistant' || answer?.type !== 'user' || ended === undefined) throw new Error('the recorded turn lacks a call, its answer or its end');
    const base = { uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID } as const;
    const bash = (id: string, input: Record<string, unknown>): SDKMessage => ({ ...turn, message: { ...turn.message, content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
    const notice = (o: { readonly id?: string; readonly status: 'completed' | 'failed' | 'stopped' }): SDKMessage => ({ ...base, type: 'system', subtype: 'task_notification', task_id: TASK_ID, ...(o.id === undefined ? {} : { tool_use_id: o.id }), status: o.status, output_file: `…/tasks/${TASK_ID}.output`, summary: SUMMARY });
    const stream = (status: 'completed' | 'failed' | 'stopped'): readonly SDKMessage[] => [
      bash(ID, { command: 'sleep 3; echo hi', run_in_background: true }),
      { ...base, type: 'system', subtype: 'task_started', task_id: TASK_ID, tool_use_id: ID, is_backgrounded: true, task_type: 'local_bash', description: 'sleep 3; echo hi' },
      { ...answer, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ID, content: `Command running in background with ID: ${TASK_ID}. Output is being written to: …/tasks/${TASK_ID}.output` }] } },
      ended,
      { ...base, type: 'system', subtype: 'task_updated', task_id: TASK_ID, patch: { status: 'completed' } },
      notice({ id: ID, status }),
      ended,
    ];
    const resultsOf = (messages: readonly SDKMessage[], marks: Marks = { costSoFar: 0, sessionId: SESSION_ID, context: null }): readonly WorkerEvent[] => messages.flatMap((m) => fromMessage(m, marks)).filter((e) => e.type === 'result');

    it('answers at launch, and its notification, by the same tool-use id, is its end', () => {
      const [launch, end, ...more] = resultsOf(stream('completed'));
      expect(launch).toMatchObject({ type: 'result', id: ID, ok: true, lines: [`Command running in background with ID: ${TASK_ID}. Output is being written to: …/tasks/${TASK_ID}.output`] });
      expect(end).toEqual({ type: 'result', id: ID, tail: SUMMARY, ok: true, lines: [SUMMARY] });
      expect(more).toEqual([]);
    });

    it('ends red on a failed or a stopped notification', () => {
      expect(resultsOf(stream('failed'))[1]).toMatchObject({ id: ID, ok: false });
      expect(resultsOf(stream('stopped'))[1]).toMatchObject({ id: ID, ok: false });
    });

    it('ends once, and a notification without a tool-use id ends nothing and the call runs on', () => {
      const marks: Marks = { costSoFar: 0, sessionId: SESSION_ID, context: null };
      expect(resultsOf([...stream('completed').slice(0, 5), notice({ status: 'completed' })], marks)).toHaveLength(1);
      expect(marks.background?.has(ID)).toBe(true);
      expect(resultsOf([notice({ id: ID, status: 'completed' }), notice({ id: ID, status: 'completed' })], marks)).toHaveLength(1);
    });

    it('gives a foreground call’s notification no second result', () => {
      expect(resultsOf([bash(ID, { command: 'sleep 3; echo hi' }), notice({ id: ID, status: 'completed' })])).toEqual([]);
    });

    // S136: a Bash call the CLI backgrounds by itself (timeout, Ctrl+B) gets no ⇣ mark: Claude Code's stream sends
    // `task_started` with `is_backgrounded: true` and the call's tool_use_id (proved on 2.1.300, 10-16), but
    // workers/claude-stream.ts:146 reads only the input flag.
    const OTHER = 'toolu_01OtherForegroundCall00';
    const started = (o: { readonly id: string; readonly task: string; readonly backgrounded: boolean }): SDKMessage => ({ ...base, type: 'system', subtype: 'task_started', task_id: o.task, tool_use_id: o.id, is_backgrounded: o.backgrounded, task_type: 'local_bash', description: 'npm run build' });
    const launch = (id: string): SDKMessage => ({ ...answer, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command running in background with ID: ${TASK_ID}` }] } });
    const twoCalls: SDKMessage = { ...turn, message: { ...turn.message, content: [{ type: 'tool_use', id: OTHER, name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', id: ID, name: 'Bash', input: { command: 'npm run build' } }] } };

    it('marks a call the CLI backgrounded by its own tool-use id, with no flag in its input: its launch says so, and its notification ends it', () => {
      const results = resultsOf([bash(ID, { command: 'npm run build' }), started({ id: ID, task: TASK_ID, backgrounded: true }), launch(ID), ended, notice({ id: ID, status: 'completed' })]);
      expect(results.map((e) => (e.type === 'result' ? [e.id, e.tail, e.background === true] : []))).toEqual([[ID, `Command running in background with ID: ${TASK_ID}`, true], [ID, SUMMARY, false]]);
    });

    it('marks only the call whose id the background event names, of several in flight', () => {
      const results = resultsOf([twoCalls, started({ id: OTHER, task: 'fg1', backgrounded: false }), started({ id: ID, task: TASK_ID, backgrounded: true }), launch(OTHER), launch(ID), notice({ id: OTHER, status: 'completed' })]);
      expect(results.map((e) => (e.type === 'result' ? [e.id, e.background === true] : []))).toEqual([[OTHER, false], [ID, true]]);
    });

    it('marks a call moved to the background later, which `task_updated` names by its task alone', () => {
      const moved: SDKMessage = { ...base, type: 'system', subtype: 'task_updated', task_id: TASK_ID, patch: { is_backgrounded: true } };
      const before = resultsOf([twoCalls, started({ id: OTHER, task: 'fg1', backgrounded: false }), started({ id: ID, task: TASK_ID, backgrounded: false }), launch(OTHER), moved, launch(ID)]);
      expect(before.map((e) => (e.type === 'result' ? [e.id, e.background === true] : []))).toEqual([[OTHER, false], [ID, true]]);
      // A move for a task the stream never started names no call, and marks none.
      expect(resultsOf([bash(ID, { command: 'npm run build' }), { ...moved, task_id: 'unknown' }, launch(ID)])).toEqual([expect.not.objectContaining({ background: true })]);
    });
  });
});

describe('a question the worker asks, with its options', () => {
  it('reads the questions and the labels out of the vendor’s own call', () => {
    expect(questionsIn({ questions: [{ question: 'which?', options: [{ label: 'a' }, { label: 'b' }] }] })).toEqual([{ question: 'which?', options: ['a', 'b'] }]);
    // A call shaped like nothing we know is not a silent allow: it answers with the wall instead (R23).
    expect(questionsIn({ nothing: true })).toEqual([]);
  });

  it('goes to the developer as a card with the worker’s own options, and the answer comes back as the tool’s own', async () => {
    // The recorder is this file's, and this is the only case in it that asks anything.
    const ask = HEADLESS_TURN.flatMap((m) => (m.type === 'assistant' ? m.message.content.filter((b) => b.type === 'tool_use' && b.name === ASK_TOOL) : []))[0];
    expect(ask?.type === 'tool_use' && ask.id).toBe(ASK_USE_ID);
    const decision = await permissionGate(spawnOptions(), WALLS)(ASK_TOOL, fields(ask?.type === 'tool_use' ? ask.input : {}), gateOptions);
    expect(asked).toEqual([{ question: 'Which limiter should the retry path use?', options: ['the shared token bucket', 'a per-route bucket'] }]);
    expect(decision).toEqual({ behavior: 'allow', updatedInput: { ...fields(ask?.type === 'tool_use' ? ask.input : {}), answers: { 'Which limiter should the retry path use?': 'a per-route bucket' } } });
    // A call it cannot read is never let through with no answer.
    expect(await decide(permissionGate(spawnOptions(), WALLS), ASK_TOOL, { nothing: true })).toMatchObject({ behavior: 'deny' });
  });

  // The CLI heads every one of the tool's `answers` "The user answered", also while the card is still up.
  it.each([['Which port?'], ['Which port?', 'Which host?']])('is not said to be answered while one is still open (%s)', async (...questions) => {
    const onAsk: SpawnOptions['onAsk'] = (question) => Promise.resolve(question === 'Which host?' ? { answer: 'localhost' } : 'The owner is being asked');
    const decision = await decide(permissionGate({ ...spawnOptions(), onAsk }, WALLS), ASK_TOOL, { questions: questions.map((question) => ({ question, options: [] })) });
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toContain('- Q: Which port?\n  A: The owner is being asked');
    expect(decision.message.includes('A: localhost')).toBe(questions.length > 1);
  });

  // Row 41: a pause cut the worker's turn under its question and the client cancelled the call, but the question had no
  // cancel to hear — its card stayed up to be answered into nothing. It gets the permission card's.
  it('says on its card where the question takes several, and hands the answer back whole', async () => {
    const hows: unknown[] = [];
    const onAsk: SpawnOptions['onAsk'] = (_question, _options, _signal, how) => { hows.push(how); return Promise.resolve({ answer: 'lint, types' }); };
    const options = [{ label: 'lint' }, { label: 'types' }];
    const input = { questions: [{ question: 'Which checks?', multiSelect: true, options }, { question: 'Which first?', multiSelect: false, options }] };
    const decision = await permissionGate({ ...spawnOptions(), onAsk }, WALLS)(ASK_TOOL, input, gateOptions);
    expect(hows).toEqual([{ several: true }, undefined]);
    expect(decision).toMatchObject({ behavior: 'allow', updatedInput: { answers: { 'Which checks?': 'lint, types' } } });
  });

  it('hands its card the call’s own abort signal, as a permission’s is', async () => {
    let handed: AbortSignal | undefined;
    const gate = permissionGate({ ...spawnOptions(), onAsk: (_question, _options, signal) => { handed = signal; return Promise.resolve('/v2'); } }, WALLS);
    await decide(gate, ASK_TOOL, { questions: [{ question: 'which limiter?', options: [] }] });
    expect(handed).toBe(gateOptions.signal);
  });
});

describe('a permission, answered on the permission channel', () => {
  it('asks the card and lets the worker carry on, with nothing drawn anywhere', async () => {
    cards.length = 0;
    const decision = await decide(permissionGate(spawnOptions(), WALLS), 'Bash', { command: 'npm run check' });
    expect(cards).toEqual(['run: npm run check']);
    expect(decision.behavior).toBe('allow');
  });

  // A live session, 2026-10-01: a tell interrupted the worker under its card, the client cancelled the call, and the
  // card stayed up to be answered into nothing. The cancel is the call's own signal, and the card has to hear it.
  it('hands the card the call’s own abort signal, which the client’s cancel fires', async () => {
    const heard: (AbortSignal | undefined)[] = [];
    const gate = permissionGate({ ...spawnOptions(), onPermission: (_req, signal) => { heard.push(signal); return Promise.resolve('allow'); } }, WALLS);
    await decide(gate, 'Bash', { command: 'npm run check' });
    expect(heard).toEqual([gateOptions.signal]);
  });

  it('allows a reporting tool without a card', async () => {
    cards.length = 0;
    const gate = permissionGate(spawnOptions(), WALLS);
    expect((await decide(gate, 'TodoWrite', {})).behavior).toBe('allow');
    expect(cards).toEqual([]);
  });
});

describe('what the stream spends reaches the row', () => {
  /** The bus events the runner relays a usage event as (`harness/legs.ts`), then the tree the client reduces. */
  const treeWith = (events: readonly WorkerEvent[]): Tree => {
    const started: readonly Stamped[] = [
      { type: 'task.created', taskId: TASK, brief: 'put the limiter on the retry path', compiled: null, seq: 1, at, repo: '' },
      { type: 'task.started', taskId: TASK, workerId: WORKER, adapter: 'claude-code', cwd: '/tmp/wt', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at, repo: '' },
    ];
    const usage: readonly Stamped[] = events.flatMap((e, i) =>
      e.type === 'usage' ? [{ type: 'worker.usage' as const, taskId: TASK, workerId: WORKER, usage: e.usage, contextTokens: e.contextTokens ?? 0, costUsd: e.costUsd, model: e.model, window: e.window, seq: 3 + i, at, repo: '' }] : [],
    );
    return [...started, ...usage].reduce(reduceTree, emptyTree());
  };

  it('puts the fixture’s own context and cost on the worker the row draws', () => {
    const tree = treeWith(played().events);
    expect(tree.workers[WORKER]?.contextTokens).toBe(CONTEXT_TOKENS);
    expect(tree.workers[WORKER]?.contextTokens).toBe(INPUT_TOKENS + CACHE_READ);
    expect(tree.workers[WORKER]?.costUsd).toBeCloseTo(COST_USD);
    // The turn made two requests of 260 output tokens each, and its result reports one request's 260: the result's
    // usage is the main loop's only (`sdk.d.ts` `SDKResultSuccess.usage`), so the row books the counted sum (S159).
    expect(tree.workers[WORKER]?.tokens.output).toBe(2 * OUTPUT_TOKENS);
  });

  /** The recorded turn's two requests, then its result with `usage` swapped for the one given. */
  const reporting = (usage: Partial<Record<'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens', number>>): readonly WorkerEvent[] => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    return HEADLESS_TURN.flatMap((m) => fromMessage(m.type === 'result' ? { ...m, usage: { ...m.usage, ...usage } } : m, marks));
  };
  const bookedOf = (events: readonly WorkerEvent[]) => events.flatMap((e) => (e.type === 'usage' ? [e.usage] : []));

  it('books a multi-request hand-over at least the sum of its requests on every counter, once (S159)', () => {
    // The result reports less than the two requests on every counter: each counter books the requests' sum.
    expect(bookedOf(reporting({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 }))).toEqual([{ input: 2 * INPUT_TOKENS, output: 2 * OUTPUT_TOKENS, cacheRead: 2 * CACHE_READ, cacheWrite: 0 }]);
    // It reports exactly the sum: booked as is, not the sum added to it.
    expect(bookedOf(reporting({ input_tokens: 2 * INPUT_TOKENS, output_tokens: 2 * OUTPUT_TOKENS, cache_read_input_tokens: 2 * CACHE_READ }))).toEqual([{ input: 2 * INPUT_TOKENS, output: 2 * OUTPUT_TOKENS, cacheRead: 2 * CACHE_READ, cacheWrite: 0 }]);
  });

  it('keeps the larger figure on each counter by itself: a reported one above the sum, the sum above a reported one (S159)', () => {
    const ABOVE = 50_000;
    expect(bookedOf(reporting({ input_tokens: ABOVE, output_tokens: OUTPUT_TOKENS, cache_read_input_tokens: CACHE_READ, cache_creation_input_tokens: 7 }))).toEqual([{ input: ABOVE, output: 2 * OUTPUT_TOKENS, cacheRead: 2 * CACHE_READ, cacheWrite: 7 }]);
  });

  it('says the context of the worker\'s own last request, never the turn\'s usage summed over every request and sub-agent', () => {
    // What the vendor's result really carries on a long turn (P15, measured 2026-09-13): every request's input added
    // up, a sub-agent's among them. Read as a context, a turn of ~35k requests was 323,197 and rotated its task.
    const SUBAGENT_CONTEXT = 90_000;
    const summed = HEADLESS_TURN.flatMap((m): readonly SDKMessage[] => {
      if (m.type === 'result') return [{ ...m, usage: { ...m.usage, input_tokens: 2 * m.usage.input_tokens + SUBAGENT_CONTEXT, cache_read_input_tokens: 2 * m.usage.cache_read_input_tokens } }];
      if (m.type !== 'assistant' || m.message.id !== 'msg_01') return [m];
      return [m, { ...m, uuid: '00000000-0000-4000-8000-000000000009', parent_tool_use_id: TOOL_USE_ID, message: { ...m.message, id: 'msg_sub', usage: { ...m.message.usage, input_tokens: SUBAGENT_CONTEXT, cache_read_input_tokens: 0 } } }];
    });
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const usage = summed.flatMap((m) => fromMessage(m, marks)).find((e) => e.type === 'usage');
    expect(usage?.type === 'usage' ? usage.contextTokens : -1).toBe(CONTEXT_TOKENS);
    // The bill is still the turn's: every token of every request, the sub-agent's included.
    expect(usage?.type === 'usage' ? usage.usage.input : -1).toBe(2 * INPUT_TOKENS + SUBAGENT_CONTEXT);
  });

  it('leaves the gauge and the model where they were on a message the CLI wrote itself', () => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    for (const m of HEADLESS_TURN) fromMessage(m, marks);
    const before = { model: marks.model, context: marks.context };
    const own = HEADLESS_TURN.find((m) => m.type === 'assistant' && m.parent_tool_use_id === null);
    if (own?.type !== 'assistant') throw new Error('no message of the worker’s own');
    expect(fromMessage({ ...own, message: { ...own.message, id: 'cli', model: '<synthetic>', usage: { ...own.message.usage, input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }, marks)).toEqual([]);
    expect({ model: marks.model, context: marks.context }).toEqual(before);
  });

  it('moves the gauge mid-turn as well, from each request rather than only at the end', () => {
    expect(played().events.filter((e) => e.type === 'context').map((e) => e.contextTokens)).toEqual([CONTEXT_TOKENS, CONTEXT_TOKENS]);
  });

  it('still kills a runaway task on the task budget, which sums what the turns spent and not one request’s context (R20 pass 8, B6)', () => {
    // Sixty requests of ~150k each in one leg: ~9M tokens spent, while the last request's context is ~150k. Summed as
    // context, twelve legs of this could never reach the budget, and a twelve-leg cap fired at leg 13 instead. The 150k is
    // sent fresh every request, none of it from the cache: a cache re-read is billed at a fraction and weighted so
    // (row 19, `harness/budget.test.ts`), and a worker that re-reads its context on every tool turn is healthy, not
    // a runaway. This one is.
    const REQUESTS = 60;
    const PER_REQUEST = 150_000;
    const first = HEADLESS_TURN.find((m) => m.type === 'assistant');
    const result = HEADLESS_TURN.find((m) => m.type === 'result');
    if (first?.type !== 'assistant' || result?.type !== 'result') throw new Error('the recorded turn has no request or no result');
    const each = { ...first.message.usage, input_tokens: PER_REQUEST, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const requests = Array.from({ length: REQUESTS }, (_, i): SDKMessage => ({ ...first, uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, message: { ...first.message, id: `msg_${String(i)}`, usage: each } }));
    const summed: SDKMessage = { ...result, usage: { ...result.usage, input_tokens: REQUESTS * PER_REQUEST, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const usage = [...requests, summed].flatMap((m) => fromMessage(m, marks)).find((e) => e.type === 'usage');
    if (usage?.type !== 'usage') throw new Error('the turn reported no usage');
    expect(usage.contextTokens).toBe(PER_REQUEST);
    expect(spentOf(usage.usage, cachedInputRatio(usage.model)).weighted).toBe(REQUESTS * PER_REQUEST);
  });
});

/** The recorded turn's result, answering the send whose uuid it names. */
const RESULT = HEADLESS_TURN.find((m) => m.type === 'result');
if (RESULT?.type !== 'result' || RESULT.subtype !== 'success') throw new Error('the recorded turn has no successful result');
const OK = RESULT;

it('keeps the reported model API time separate from total turn time', () => {
  const sample = { ...OK, duration_api_ms: 120, duration_ms: 900 };
  const events = fromMessage(sample, { costSoFar: 0, sessionId: SESSION_ID, context: null });
  expect(events).toContainEqual({ type: 'modelTime', source: 'api', sampleId: sample.uuid, ms: 120 });
});
type ResultMessage = Extract<SDKMessage, { type: 'result' }>;
const FAILED_KINDS = ['error_during_execution', 'error_max_turns', 'error_max_budget_usd', 'error_max_structured_output_retries', 'api-error'] as const;
const failedResult = (kind: typeof FAILED_KINDS[number] | 'success', base: typeof OK = OK): ResultMessage => kind === 'success' ? base : kind === 'api-error'
  ? { ...base, is_error: true, result: 'API request failed' }
  : { ...base, subtype: kind, is_error: true, errors: ['request stopped', 'retry unavailable'] };
// The CLI names the status its API answered a failed turn with: a 429 holds the route, the digits in its words do not.
it('says its route refused more usage where the failed result carries the API’s 429, and not for those words alone', () => {
  const marks = { costSoFar: 0, sessionId: SESSION_ID, context: null };
  const failed = (patch: Partial<typeof OK>): readonly WorkerEvent[] => fromMessage({ ...OK, is_error: true, result: 'API Error: 429 rate limited', ...patch }, { ...marks });
  expect(failed({ api_error_status: 429 }).filter((e) => e.type === 'quota')).toEqual([{ type: 'quota', status: 'rejected', utilization: null, resetsAt: null, window: 'rate limit' }]);
  for (const status of [undefined, null, 500]) expect([status, failed(status === undefined ? {} : { api_error_status: status }).filter((e) => e.type === 'quota')]).toEqual([status, []]);
});
const failureMessage = (kind: typeof FAILED_KINDS[number]): string => kind === 'api-error' ? 'API request failed' : `${kind}: request stopped; retry unavailable`;
const workerMarks = (o: { readonly cumulative: boolean }, patch: Partial<Marks> = {}): Marks => ({ costSoFar: 0, sessionId: '', context: null, ...(o.cumulative ? { modelTotals: {} } : {}), ...patch });
const answering = (uuid: string | undefined): SDKMessage => ({ ...OK, uuid: randomUUID(), ...(uuid === undefined ? {} : { user_message_uuid: uuid }) });
/** The turn the client starts by itself when a background sub-agent ends after its turn's result, as measured live
 *  (2026-09-14, SDK 0.3.246): it names no send, says it came from a task notification, and reads as prose. */
const SELF_TURN: readonly SDKMessage[] = [
  notification('toolu_bg'),
  { ...OK, origin: { kind: 'task-notification' }, result: 'The background sub-agent finished — it reported "slept".', structured_output: undefined },
];

/** A session whose stream holds, after each send, what `replies` gives for that send's uuid — and nothing is pulled
 *  between sends, so whatever a reply leaves after its own result waits in the buffer for the next one. */
const sessionOf = (replies: readonly ((uuid: string | undefined) => readonly SDKMessage[])[]) => {
  const buffered: SDKMessage[] = [];
  const sent: (string | undefined)[] = [];
  return {
    sent,
    costSoFar: 0,
    sessionId: SESSION_ID,
    context: null,
    q: { next: (): Promise<IteratorResult<SDKMessage, void>> => Promise.resolve(buffered.length === 0 ? { done: true, value: undefined } : { done: false, value: buffered.shift() ?? OK }) },
    inbox: {
      push: (m: { readonly uuid?: string }): void => {
        buffered.push(...(replies[sent.length]?.(m.uuid) ?? []));
        sent.push(m.uuid);
      },
    },
  };
};

const drained = async (events: AsyncGenerator<WorkerEvent>): Promise<readonly WorkerEvent[]> => {
  const seen: WorkerEvent[] = [];
  for await (const e of events) seen.push(e);
  return seen;
};

// The drive of 2026-12-10: a message to a worker at work cut its turn for a checkpoint. It now goes into the turn the CLI
// is running (`steerOn`), and the send ends only once every line it carries is answered — in one result, or in the turn
// the CLI runs the steered line as, whose report is the one the leg is judged by.
describe('a line steered into the send that is running', () => {
  const steering = (results: (first: string, steered: string) => readonly SDKMessage[]) => {
    let first = '', steered = '', pulled: SDKMessage[] | null = null;
    const took: boolean[] = [], back = vi.fn(), taken = vi.fn();
    const s = {
      costSoFar: 0, sessionId: SESSION_ID, context: null, took, back, taken,
      inbox: { push: (m: { readonly uuid?: string }): void => { first = m.uuid ?? ''; } },
      q: {
        next: (): Promise<IteratorResult<SDKMessage, void>> => {
          if (pulled === null) { took.push(steerOn(s, 'and add a test', { taken, back })); pulled = [...results(first, steered)]; }
          const m = pulled.shift();
          return Promise.resolve(m === undefined ? { done: true, value: undefined } : { done: false, value: m });
        },
        steer: (_text: string, uuid: string): boolean => { steered = uuid; return true; },
      },
    };
    return s;
  };
  const said = (events: readonly WorkerEvent[]) => [events.filter((e) => e.type === 'output').length, events.filter((e) => e.type === 'error').map((e) => e.message)];
  // The CLI's word that a stop cancelled a line no turn had begun, as 2.1.341 sends it (2026-12-10).
  const cancelled = (uuid: string): SDKMessage => claudeSdkMessage({ type: 'command_lifecycle', command_uuid: uuid, state: 'cancelled', uuid: randomUUID() });
  const begun = (uuid: string): SDKMessage => claudeSdkMessage({ type: 'command_lifecycle', command_uuid: uuid, state: 'started', uuid: randomUUID() });
  /** How often the line was said taken, and how often given back. */
  const ends = (s: ReturnType<typeof steering>): readonly number[] => [s.taken.mock.calls.length, s.back.mock.calls.length];

  it('ends at the one result that answers both its own line and the steered one', async () => {
    const s = steering((first, steered) => [{ ...answering(first), user_message_uuids: [first, steered] }]);
    const events = await drained(sendOn(s, 'a leg'));
    expect([s.took, said(events), ends(s), steerOn(s, 'after it', s)]).toEqual([[true], [1, []], [1, 0], false]);
  });

  // The review of 2026-12-10: a stop cleared the lines it waited on, and a steered line's own turn, stopped, ended in a
  // result the send no longer waited for — fifteen minutes to the leg's clock. A stop now cancels a line no turn has begun,
  // and the CLI names each one: the send waits on it no more, and its words go back to the runner.
  // Its own line answered, a send whose session then ends stops at that report, as it did before any line was steered.
  it.each([
    ['a stop cancelled after its own line’s result', (first: string, steered: string): readonly SDKMessage[] => [answering(first), cancelled(steered)]],
    ['a stop cancelled before it', (first: string, steered: string): readonly SDKMessage[] => [cancelled(steered), answering(first)]],
    ['no turn answered before its session ended', (first: string): readonly SDKMessage[] => [answering(first)]],
  ])('gives back a line %s, and reports from its own line', async (_when, results) => {
    const s = steering(results);
    const events = await drained(sendOn(s, 'a leg'));
    expect([said(events), ends(s)]).toEqual([[1, []], [0, 1]]);
  });

  // A daemon that stops mid-turn ends the send: a line the turn had begun is in the session's transcript, and is said
  // heard once, as it begins — never given back for a second leg to read again.
  it.each([
    ['its session ended before any result named it', (first: string, steered: string): readonly SDKMessage[] => [begun(steered), answering(first)]],
    ['a result then answered it', (first: string, steered: string): readonly SDKMessage[] => [answering(first), begun(steered), answering(steered)]],
  ])('says a line taken once a turn begins it, and never gives it back: %s', async (_when, results) => {
    const s = steering(results);
    await drained(sendOn(s, 'a leg'));
    expect(ends(s)).toEqual([1, 0]);
  });

  it('waits for the turn the steered line runs as, and reports from that one', async () => {
    const s = steering((first, steered) => [answering(first), { ...answering(steered), result: 'done with the test too' }]);
    const events = await drained(sendOn(s, 'a leg'));
    expect([said(events), events.filter((e) => e.type === 'usage').length, ends(s)]).toEqual([[1, []], 2, [1, 0]]);
  });
});

// A send waits for the places its words name before its message leaves (`mention-wall.ts readyInOrder`): one stopped or
// closed in that wait never reaches the CLI, so nothing works on after the stop with nobody reading.
describe('a send whose words’ places are still being asked', () => {
  /** `ready` held on its first call until `answer`, and nothing to wait for after it. */
  const held = () => {
    let answer = (): void => undefined;
    const gate = new Promise<void>((done) => { answer = done; });
    let calls = 0;
    return { answer: () => { answer(); }, ready: (): Promise<void> | null => { calls += 1; return calls === 1 ? gate : null; } };
  };
  const errors = (events: readonly WorkerEvent[]): readonly string[] => events.filter((e) => e.type === 'error').map((e) => e.message);

  it('sends the CLI nothing when stopped in that wait, ends as a stopped send, and the next send gets its own answer', async () => {
    const wait = held(), s = { ...sessionOf([(uuid) => [answering(uuid)]]), ready: wait.ready }, stop = new AbortController();
    const stopping = drained(sendOn(s, 'look at @slow/notes.md', stop.signal));
    stop.abort();
    wait.answer();
    const stopped = await stopping, plain = new AbortController();
    plain.abort();
    const asStopped = await drained(sendOn(sessionOf([]), 'no wait', plain.signal));
    expect([s.sent, errors(stopped)]).toEqual([[], errors(asStopped)]);
    const next = await drained(sendOn(s, 'and then this'));
    expect([s.sent.length, next.filter((e) => e.type === 'output').length, errors(next)]).toEqual([1, 1, []]);
  });

  it('sends the CLI nothing when its session closes in that wait', async () => {
    const wait = held(), inbox = channel<SDKUserMessage>(), s = { ...sessionOf([]), inbox, ready: wait.ready };
    const sending = drained(sendOn(s, 'look at @slow/notes.md'));
    inbox.close();
    wait.answer();
    const ended = await sending, reached: SDKUserMessage[] = [];
    for await (const m of inbox) reached.push(m);
    expect([reached, errors(ended)]).toEqual([[], ['worker session ended']]);
  });
});

describe('a turn the client starts by itself (p15-park find a)', () => {
  it('is not the answer to the next send: that send ends at its own result, with its own report', async () => {
    // The first send launches a background sub-agent and ends; the sub-agent ends later and the client answers
    // it with a turn of its own, which sits in the buffer because nothing pulls between sends.
    const s = sessionOf([(uuid) => [answering(uuid), ...SELF_TURN], (uuid) => [answering(uuid)]]);
    await drained(sendOn(s, 'launch it'));
    const second = await drained(sendOn(s, 'the next leg'));
    expect(second.filter((e) => e.type === 'error')).toEqual([]);
    expect(second.find((e) => e.type === 'output')).toBeDefined();
    // Its spend is still the task's: the vendor billed it, whoever started it.
    expect(second.filter((e) => e.type === 'usage')).toHaveLength(2);
    // Each send carries the key its own result echoes back, and no two share one.
    expect(new Set(s.sent.filter((uuid) => uuid !== undefined)).size).toBe(2);
  });

  it('is not the answer when it names a send other than this one', async () => {
    const s = sessionOf([(uuid) => [answering('00000000-0000-4000-8000-000000000001'), answering(uuid)]]);
    const events = await drained(sendOn(s, 'a leg'));
    expect(events.filter((e) => e.type === 'output')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(2);
  });

  it.each(['success', ...FAILED_KINDS] as const)('answers a consumed batch member on %s even when another message is last', async (kind) => {
    const session = sessionOf([(uuid) => [failedResult(kind, { ...OK, user_message_uuid: randomUUID(), user_message_uuids: [uuid ?? '', 'later-message'] })]]);
    const events = await drained(sendOn(session, 'batched send'));
    expect(events.filter((e) => e.type === 'usage')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'error').map((e) => e.message)).toEqual(kind === 'success' ? [] : [failureMessage(kind)]);
    expect(events.filter((e) => e.type === 'output')).toHaveLength(kind === 'success' ? 1 : 0);
  });

  it('is still answered by a client that names no send at all, rather than waiting for ever', async () => {
    const s = sessionOf([() => [answering(undefined)]]);
    expect((await drained(sendOn(s, 'a leg'))).find((e) => e.type === 'output')).toBeDefined();
  });
});

describe('the vendor’s own rate-limit signal', () => {
  // A recorded `resetsAt`, 1791277200, is in seconds. Read as milliseconds against `Date.now()` (`harness/quota.ts`), a
  // window the vendor shut would be over before it began, and no backoff would ever hold.
  it('says when the window reopens in milliseconds, as everything that reads it does', () => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const shut: SDKMessage = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_791_277_200, rateLimitType: 'seven_day', utilization: 1 }, uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID };
    expect(fromMessage(shut, marks)).toEqual([{ type: 'quota', status: 'rejected', utilization: 1, resetsAt: 1_791_277_200_000, window: 'seven_day' }]);
  });

  it('hands on every window listed beside it, as the chat’s own signal does', () => {
    const marks: Marks = { costSoFar: 0, sessionId: '', context: null };
    const info = { status: 'allowed' as const, resetsAt: 1_791_277_200, rateLimitType: 'five_hour' as const, unifiedWindows: { seven_day: { status: 'allowed', utilization: 0.91, resetsAt: 1_791_277_200 } } };
    const said: SDKMessage = { type: 'rate_limit_event', rate_limit_info: info, uuid: '00000000-0000-0000-0000-000000000000', session_id: SESSION_ID };
    expect(fromMessage(said, marks)).toEqual([{ type: 'quota', status: 'allowed', utilization: null, resetsAt: 1_791_277_200_000, window: 'five_hour', windows: [{ window: 'seven_day', status: 'allowed', utilization: 0.91, resetsAt: 1_791_277_200_000 }] }]);
  });
});

// A turn's dollars are booked only where they were billed. On a Max login the init said `apiKeySource: 'none'`, the
// rate limit `isUsingOverage: false`, and the result still priced the turn at list.
describe.each([false, true])('dollars only where they were billed (cumulative %s)', (cumulative) => {
  const ZERO = '00000000-0000-0000-0000-000000000000';
  const init = (apiKeySource: ApiKeySource): SDKMessage => ({ type: 'system', subtype: 'init', apiKeySource, claude_code_version: '2.1.291', cwd: '/tmp/wt', tools: [], mcp_servers: [], model: 'claude-opus-5', permissionMode: 'default', slash_commands: [], output_style: 'default', skills: [], plugins: [], uuid: ZERO, session_id: SESSION_ID });
  const extraUsage = (o: { readonly inUse: boolean }): SDKMessage => ({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', isUsingOverage: o.inUse }, uuid: ZERO, session_id: SESSION_ID });
  /** The recorded turn's result, at the running total the CLI would report after it. */
  const resultAt = (total: number): SDKMessage => {
    const recordedResult = HEADLESS_TURN.find((m) => m.type === 'result');
    if (recordedResult?.type !== 'result') throw new Error('the recorded turn ends in a result');
    return { ...recordedResult, uuid: randomUUID(), user_message_uuid: randomUUID(), total_cost_usd: total };
  };
  /** What these messages book, in dollars, on one session's marks. */
  const booked = (marks: Marks, messages: readonly SDKMessage[]): number => messages.flatMap((m) => fromMessage(m, marks)).reduce((n, e) => n + (e.type === 'usage' ? e.costUsd : 0), 0);

  it('books nothing for a plan’s own turns, and only its extra usage once it draws on that', () => {
    const marks = workerMarks({ cumulative });
    expect(booked(marks, [init('none'), extraUsage({ inUse: false }), resultAt(0.5)])).toBe(0);
    expect(booked(marks, [init('none'), resultAt(0.8)])).toBe(0);
    // The running total moved on through the turns nobody paid for: the first billed turn is its own share alone.
    expect(booked(marks, [extraUsage({ inUse: true }), init('none'), resultAt(1.1)])).toBeCloseTo(0.3);
    expect(booked(marks, [extraUsage({ inUse: false }), init('none'), resultAt(1.5)])).toBe(0);
  });

  it('books an API key’s turns at the price the CLI reports', () => {
    const marks = workerMarks({ cumulative });
    expect(booked(marks, [init('ANTHROPIC_API_KEY'), resultAt(0.5)])).toBeCloseTo(0.5);
    expect(booked(marks, [init('/login managed key'), resultAt(0.9)])).toBeCloseTo(0.4);
  });

  it('books a turn whose session never said what it runs on: a ceiling errs on money', () => {
    const marks = workerMarks({ cumulative });
    expect(booked(marks, [resultAt(0.5)])).toBeCloseTo(0.5);
  });

  // S161, #477: a parked worker reopened on its key booked $1.7312 where $0.2312 was due — its first result's running
  // total carried the $1.50 its transcript saved (`transcripts/headless-turn.ts` `RESUMED_TURN`).
  it('books a resumed session’s first result at its own turn alone, and each later result once', () => {
    const marks = workerMarks({ cumulative }, { resumed: true });
    expect(booked(marks, [init('ANTHROPIC_API_KEY'), ...RESUMED_TURN])).toBeCloseTo(RESUMED_TURN_USD, 6);
    expect(booked(marks, [resultAt(RESUMED_TOTAL_USD + 0.04)])).toBeCloseTo(0.04, 6);
    expect(booked(marks, [resultAt(RESUMED_TOTAL_USD + 0.1)])).toBeCloseTo(0.06, 6);
    // A session of its own still books the vendor's whole share: nothing before it was billed.
    expect(booked(workerMarks({ cumulative }), RESUMED_TURN)).toBeCloseTo(RESUMED_TOTAL_USD, 6);
  });

  // The S159 rule in dollars: the vendor's share and the turn's own requests, the larger of the two, never both added.
  it('books a turn the larger of the vendor’s share and its own requests', () => {
    const marks = workerMarks({ cumulative });
    expect(booked(marks, [...RESUMED_TURN.slice(0, 1), resultAt(0.1)])).toBeCloseTo(RESUMED_TURN_USD, 6);
    expect(marks.costSoFar).toBe(0.1);
    expect(booked(marks, [...RESUMED_TURN.slice(0, 1), resultAt(0.5)])).toBeCloseTo(0.4, 6);
  });

  it('books a plan’s resumed turns at $0', () => {
    const marks = workerMarks({ cumulative }, { resumed: true });
    expect(booked(marks, [init('none'), ...RESUMED_TURN])).toBe(0);
    expect(booked(marks, [init('none'), resultAt(RESUMED_TOTAL_USD + 0.04)])).toBe(0);
  });
});

// Step 4 (2026-10-13): a key worker read `$0.00` for its whole turn, and a turn cut short (#169, #174, #176) never had
// a figure at all — the vendor's comes with the result alone.
describe.each([false, true])('a key worker’s turn at list price while it runs (cumulative %s)', (cumulative) => {
  const RECORDED = HEADLESS_TURN.find((m) => m.type === 'assistant');
  if (RECORDED?.type !== 'assistant') throw new Error('the recorded turn makes a request');
  // On a model the built-in table prices: the fetched table is not on a test's disk.
  const REQUEST = { ...RECORDED, message: { ...RECORDED.message, model: 'claude-opus-5-5' } };
  const u = REQUEST.message.usage;
  const PRICE = costUsd(REQUEST.message.model, { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }) ?? 0;
  const estimates = (events: readonly WorkerEvent[]): readonly number[] => events.flatMap((e) => (e.type === 'context' && e.estimateUsd !== undefined ? [e.estimateUsd] : []));

  it('says the turn so far on each request, a message said once per block priced once, and lets the vendor’s figure replace it', () => {
    expect(PRICE).toBeGreaterThan(0);
    const marks = workerMarks({ cumulative });
    const mid = [REQUEST, REQUEST].flatMap((m) => fromMessage(m, marks));
    expect(estimates(mid)).toEqual([PRICE, PRICE]);
    const end = HEADLESS_TURN.filter((m) => m.type === 'result').flatMap((m) => fromMessage(m, marks));
    expect(end.find((e) => e.type === 'usage')).toMatchObject({ costUsd: COST_USD });
    expect(marks.turn).toBeUndefined();
  });

  it('says no estimate on a plan’s turn: nothing is billed', () => {
    const marks = workerMarks({ cumulative }, { key: false });
    expect(estimates(fromMessage(REQUEST, marks))).toEqual([]);
  });

  it('bills a turn cut short at its estimate, and a later result that includes it only what the estimate missed', async () => {
    const s = { ...sessionOf([() => [REQUEST]]), ...(cumulative ? { modelTotals: {} } : {}) };
    const events = await drained(sendOn(s, 'a leg'));
    expect(events.filter((e) => e.type === 'usage')).toEqual([{ type: 'usage', sourceKey: anySource, settlement: interruptedSettlement(REQUEST.message.id), usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }, contextTokens: CONTEXT_TOKENS, costUsd: PRICE, window: null, model: REQUEST.message.model }]);
    expect(events.at(-1)).toEqual({ type: 'error', message: 'worker session ended', fault: SESSION_ENDED });
    expect(s.costSoFar).toBeCloseTo(PRICE);
  });

  // Review of #448: a plan login's turn cancelled or failed before its result booked nothing, so the task and the
  // day lost the tokens it spent.
  it('books a plan’s turn cut short at its tokens and $0, and a turn that made no request not at all', async () => {
    const s = { ...sessionOf([() => [REQUEST]]), key: false, ...(cumulative ? { modelTotals: {} } : {}) };
    const events = await drained(sendOn(s, 'a leg'));
    expect(events.filter((e) => e.type === 'usage')).toEqual([{ type: 'usage', sourceKey: anySource, settlement: interruptedSettlement(REQUEST.message.id), usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 }, contextTokens: CONTEXT_TOKENS, costUsd: 0, window: null, model: REQUEST.message.model }]);
    expect(s.costSoFar).toBe(0);
    const idle = { ...sessionOf([() => []]), key: false, ...(cumulative ? { modelTotals: {} } : {}) };
    expect((await drained(sendOn(idle, 'a leg'))).filter((e) => e.type === 'usage')).toEqual([]);
  });
});

const modelUsage = (inputTokens: number, outputTokens: number, cacheReadInputTokens: number, cacheCreationInputTokens: number): ModelUsage => ({
  inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens,
  webSearchRequests: 0, costUSD: 0, contextWindow: 200_000, maxOutputTokens: 10_000,
});
const tokenEvents = (messages: readonly SDKMessage[], marks: Marks) => messages.flatMap((m) => fromMessage(m, marks)).flatMap((e) => e.type === 'usage' ? [e.usage] : []);

describe('installed-worker cumulative accounting', () => {
  it('includes auxiliary models, differences successive totals and never adds the main-loop report twice', () => {
    const marks = workerMarks({ cumulative: true });
    const first = { ...OK, modelUsage: { main: modelUsage(12, 4, 40, 5), helper: modelUsage(7, 6, 3, 2) }, usage: { ...OK.usage, input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 4 } };
    const second = { ...first, uuid: randomUUID(), user_message_uuid: randomUUID(), modelUsage: { main: modelUsage(20, 6, 55, 6), helper: modelUsage(9, 7, 4, 2) }, usage: { ...first.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: 15, cache_creation_input_tokens: 1 } };
    expect(tokenEvents([first, second], marks)).toEqual([
      { input: 19, output: 10, cacheRead: 43, cacheWrite: 7 },
      { input: 10, output: 3, cacheRead: 16, cacheWrite: 1 },
    ]);
    expect(tokenEvents([first], workerMarks({ cumulative: false }))).toEqual([{ input: 10, output: 3, cacheRead: 20, cacheWrite: 4 }]);
  });

  it('seeds resumed history without booking it, counts new models and handles a clear without subtracting history', () => {
    const marks = workerMarks({ cumulative: true }, { resumed: true });
    const first = { ...OK, modelUsage: { old: modelUsage(1000, 200, 3000, 40) }, usage: { ...OK.usage, input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } };
    const second = { ...first, uuid: randomUUID(), user_message_uuid: randomUUID(), modelUsage: { old: modelUsage(1002, 201, 3003, 40), new: modelUsage(7, 4, 5, 6) } };
    const cleared = { ...first, uuid: randomUUID(), user_message_uuid: randomUUID(), modelUsage: { old: modelUsage(10, 5, 20, 1) } };
    expect(tokenEvents([first, second, cleared], marks)).toEqual([
      { input: 2, output: 1, cacheRead: 3, cacheWrite: 0 },
      { input: 9, output: 5, cacheRead: 8, cacheWrite: 6 },
      { input: 10, output: 5, cacheRead: 20, cacheWrite: 1 },
    ]);
  });

  it('ignores changes to window, price and thinking metadata when differencing token counters', () => {
    const marks = workerMarks({ cumulative: true });
    const first = { ...OK, modelUsage: { main: { ...modelUsage(100, 20, 300, 40), contextWindow: 1_000_000, costUSD: 5, thinkingTokens: 10 } }, usage: { ...OK.usage, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 } };
    const second = { ...first, uuid: randomUUID(), user_message_uuid: randomUUID(), modelUsage: { main: { ...modelUsage(102, 23, 305, 47), thinkingTokens: 1 } } };
    tokenEvents([first], marks);
    expect(tokenEvents([second], marks)).toEqual([{ input: 2, output: 3, cacheRead: 5, cacheWrite: 7 }]);
  });

  it('books a cut request once despite duplicate message blocks, then only the remaining cumulative spend', async () => {
    const request = recordedRequest();
    const own = { ...request, message: { ...request.message, usage: { ...request.message.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: 30, cache_creation_input_tokens: 3 } } };
    const result = { ...OK, modelUsage: { [own.message.model]: modelUsage(9, 3, 32, 3), helper: modelUsage(4, 2, 7, 1) }, usage: { ...OK.usage, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 } };
    const s = { ...sessionOf([() => [own, own], (uuid) => [{ ...result, ...(uuid === undefined ? {} : { user_message_uuid: uuid }) }]]), key: false, modelTotals: {} };
    const cut = await drained(sendOn(s, 'cut the first leg'));
    expect(cut.filter((e) => e.type === 'usage')).toEqual([{ type: 'usage', sourceKey: anySource, settlement: interruptedSettlement(own.message.id), usage: { input: 8, output: 2, cacheRead: 30, cacheWrite: 3 }, contextTokens: 41, costUsd: 0, window: null, model: own.message.model }]);
    const next = await drained(sendOn(s, 'continue'));
    expect(next.filter((e) => e.type === 'usage')).toEqual([{ type: 'usage', sourceKey: JSON.stringify(['sdk-result', result.session_id, result.uuid]), settlement: finalSettlement, usage: { input: 5, output: 3, cacheRead: 9, cacheWrite: 1 }, contextTokens: 41, costUsd: 0, window: 200_000, model: own.message.model }]);
  });
});


describe.each([false, true])('missing worker cache counts (cumulative %s)', (cumulative) => {
  const request = recordedRequest();
  const missing = { ...request, message: { ...request.message, usage: { ...request.message.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: null, cache_creation_input_tokens: null } } };

  it('keeps missing request cache counts unknown when the result is booked', () => {
    expect(tokenEvents([missing, OK], workerMarks({ cumulative }))[0]).toMatchObject({ cacheKnown: false });
  });

  it('books interrupted requests once and leaves their missing cache counts unknown', async () => {
    const session = { ...sessionOf([() => [missing, missing]]), key: false, ...(cumulative ? { modelTotals: {} } : {}) };
    const events = await drained(sendOn(session, 'one leg'));
    expect(events.filter((e) => e.type === 'usage')).toMatchObject([{ usage: { input: 8, output: 2, cacheRead: 0, cacheWrite: 0, cacheKnown: false }, costUsd: 0 }]);
  });

  it('keeps explicit zero cache counts known and retains a measured cache half', () => {
    const zero = { ...OK, usage: { ...OK.usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, modelUsage: {} };
    const half = { ...missing, message: { ...missing.message, usage: { ...missing.message.usage, cache_read_input_tokens: 7 } } };
    expect(tokenEvents([zero], workerMarks({ cumulative }))[0]).not.toHaveProperty('cacheKnown');
    expect(tokenEvents([half, zero], workerMarks({ cumulative }))[0]).toMatchObject({ cacheRead: 7, cacheWrite: 0, cacheKnown: false });
  });
});


describe('durable headless result usage', () => {
  const result = HEADLESS_TURN.find((m) => m.type === 'result');
  const event = (patch: Partial<Pick<Extract<SDKMessage, { type: 'result' }>, 'uuid' | 'session_id'>> = {}) => {
    if (result?.type !== 'result') throw new Error('recording has no result');
    const message = { ...result, ...patch };
    const ev = fromMessage(message, { costSoFar: 0, sessionId: '', context: null }).find((e) => e.type === 'usage');
    if (ev?.type !== 'usage') throw new Error('result has no usage');
    return ev;
  };
  const book = (store: Store, ev: Extract<WorkerEvent, { type: 'usage' }>, workerId = 'headless-1') =>
    store.addUsage({ taskId: null, workerId, path: 'worker', role: 'builder', ...ev.usage, costUsd: ev.costUsd, model: ev.model ?? '', ...(ev.sourceKey === undefined ? {} : { sourceKey: ev.sourceKey }), ...(ev.settlement === undefined ? {} : { settlement: ev.settlement }) });
  const open = freshStore;
  const expectRows = (store: Store, expected: unknown): void => { expect(usageRows(store)).toEqual(expected); };
  const replayBooking = (store: Store, ev: Extract<WorkerEvent, { type: 'usage' }>): void => {
    expect(book(store, ev).ok).toBe(true);
    expect(book(store, ev).ok).toBe(true);
    expect(usageRows(store)).toHaveLength(1);
  };



  const batchFixture = async () => {
    const request = recordedRequest();
    const own = (id: string) => ({ ...request, message: { ...request.message, id, usage: { ...request.message.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: null, cache_creation_input_tokens: 3 } } });
    const session: Marks & ReturnType<typeof sessionOf> = { ...sessionOf([() => [own('cut-a')], () => [own('cut-b')]]), key: false, modelTotals: { history: modelUsage(1000, 200, 3000, 40) } };
    const cuts = [...await drained(sendOn(session, 'cut first')), ...await drained(sendOn(session, 'cut second'))].filter((e) => e.type === 'usage');
    const ids = session.sent.flatMap((id) => id === undefined ? [] : [id]);
    const last = ids[1];
    if (last === undefined) throw new Error('missing batch IDs');
    const message = { ...OK, uuid: randomUUID(), session_id: session.sessionId, user_message_uuid: last, user_message_uuids: [...ids, last],
      modelUsage: { history: modelUsage(1000, 200, 3000, 40), [request.message.model]: modelUsage(30, 10, 20, 8) },
      usage: { ...OK.usage, input_tokens: 30, output_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 8 } };
    return { session, cuts, ids, message };
  };
  const usageOf = (message: SDKMessage, marks: Marks) => {
    const ev = fromMessage(message, marks).find((e) => e.type === 'usage');
    if (ev === undefined) throw new Error('missing usage');
    return ev;
  };

  const reopenBookedResult = (path: string, store: Store, message: SDKMessage): Store => {
    expect(book(store, usageOf(message, workerMarks({ cumulative: true }))).ok).toBe(true);
    store.close();
    return open(path);
  };

  it.each(['cut', 'result'] as const)('fences saved request observations after reopening a %s booking', async (kind) => {
    const request = recordedRequest();
    const own = { ...request, message: { ...request.message, content: [], usage: { ...request.message.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 1 } } };
    const session = { ...sessionOf([(id) => [own, ...(kind === 'cut' ? [] : [answering(id)])]]), key: false };
    const events = await drained(sendOn(session, 'source'));
    const booked = events.find((ev) => ev.type === 'usage');
    if (booked?.type !== 'usage') throw new Error('source turn has no usage');
    const path = join(await tempDir(), 'request-replay.sqlite'), first = open(path);
    expect(book(first, booked).ok).toBe(true);
    first.close();
    const reopened = open(path);
    try {
      const marks = workerMarks({ cumulative: true }, { sessionId: SESSION_ID, usageSeen: reopened.workerUsageSeen, context: 11, model: 'active', resumed: true });
      const before = { ...marks };
      expect(fromMessage(own, marks)).toEqual([]);
      expect(marks).toEqual(before);
      fromMessage({ ...own, message: { ...own.message, id: 'fresh-request' } }, marks);
      expect(marks.turn?.usage).toEqual({ input: 8, output: 2, cacheRead: 3, cacheWrite: 1 });
      const active = marks.turn;
      expect(fromMessage(own, marks)).toEqual([]);
      expect(marks.turn).toBe(active);
      const other = workerMarks({ cumulative: true }, { sessionId: 'other-source-session', usageSeen: reopened.workerUsageSeen });
      fromMessage({ ...own, session_id: 'other-source-session' }, other);
      expect(other.turn?.seen.has(own.message.id)).toBe(true);
      expect(usageRows(reopened)).toHaveLength(1);
    } finally { reopened.close(); }
  });

  it('holds unreadable request receipts before changing the active context or usage', () => {
    const marks = workerMarks({ cumulative: true }, { sessionId: SESSION_ID, context: 11, model: 'active', usageSeen: () => ({ ok: false, error: new Error('request receipt unavailable') }) });
    const before = { ...marks };
    expect(() => fromMessage(recordedRequest(), marks)).toThrow('request receipt unavailable');
    expect(marks).toEqual(before);
  });

  it('deducts every interrupted batch member in memory and reuses any member on replay', async () => {
    const { session, message, ids } = await batchFixture();
    const ev = usageOf(message, session);
    expect(ev).toMatchObject({ usage: { input: 14, output: 6, cacheRead: 20, cacheWrite: 2, cacheKnown: false }, settlement: { usage: { input: 30, output: 10, cacheRead: 20, cacheWrite: 8, cacheKnown: false } } });
    expect(session.cutTurns?.size).toBe(0);
    session.turn = { usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, usd: 0, seen: new Set(['new-request']) };
    const turn = session.turn;
    expect(usageOf({ ...message, uuid: randomUUID(), user_message_uuid: ids[0] ?? '', user_message_uuids: [] }, session)).toBe(ev);
    expect(session.turn).toBe(turn);
  });

  it.each(['success', 'error_max_turns'] as const)('settles every saved batch member after reopening on %s', async (kind) => {
    const { session, cuts, ids, message } = await batchFixture();
    const path = join(await tempDir(), 'batch.sqlite');
    const first = open(path);
    for (const cut of cuts) expect(book(first, cut).ok).toBe(true);
    first.close();
    const reopened = open(path);
    try {
      const final = usageOf(failedResult(kind, message), workerMarks({ cumulative: true }, { resumed: true, key: false }));
      expect(book(reopened, final).ok).toBe(true);
      for (const id of ids) expect(book(reopened, usageOf({ ...message, uuid: randomUUID(), user_message_uuid: id, user_message_uuids: [] }, workerMarks({ cumulative: true }))).ok).toBe(true);
      for (const cut of cuts) expect(book(reopened, { ...cut, sourceKey: randomUUID() }).ok).toBe(true);
      const rows = usageRows(reopened);
      expect(rows.map((row) => row.input)).toEqual([8, 8, 14]);
      expect(rows.map((row) => row.cacheKnown)).toEqual([false, false, false]);
      expect(session.sent).toHaveLength(2);
    } finally { reopened.close(); }
  });

  it('deducts the combined booked cost and rolls back every batch member on a receipt failure', async () => {
    const path = join(await tempDir(), 'batch-rollback.sqlite');
    const store = open(path), db = openDb(path);
    const base = { taskId: null, workerId: 'batch', path: 'worker' as const, role: 'builder' as const, input: 5, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.1, model: 'main' };
    const cut = (key: string) => ({ ...base, sourceKey: key, settlement: { key, final: false, usage: base, costUsd: 0.1 } });
    const final = { ...base, sourceKey: 'batch-final', settlement: { key: 'a', keys: ['a', 'b', 'b'], final: true, usage: { ...base, input: 20 }, costUsd: 0.5 } };
    try {
      expect(store.addUsage(cut('a')).ok).toBe(true);
      expect(store.addUsage(cut('b')).ok).toBe(true);
      db.exec("CREATE TRIGGER reject_batch BEFORE INSERT ON worker_usage_receipts BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END");
      expect(store.addUsage(final).ok).toBe(false);
      expect(db.prepare('SELECT final FROM worker_usage_turns').all()).toEqual([{ final: 0 }, { final: 0 }]);
      db.exec('DROP TRIGGER reject_batch');
      expect(store.addUsage(final).ok).toBe(true);
      const rows = usageRows(store);
      expect(rows.map((row) => row.input)).toEqual([5, 5, 10]);
      expect(rows.map((row) => row.costUsd)).toEqual([0.1, 0.1, 0.3]);
      expect(db.prepare('SELECT final FROM worker_usage_turns').all()).toEqual([{ final: 1 }, { final: 1 }]);
    } finally { store.close(); db.close(); }
  });

  it.each(FAILED_KINDS)('books %s usage once after reopening and keeps the next delta separate', async (kind) => {
    const path = join(await tempDir(), 'failed.sqlite');
    const marks = workerMarks({ cumulative: true });
    const failed = failedResult(kind, { ...OK, uuid: randomUUID(), user_message_uuid: randomUUID(), total_cost_usd: 0.4,
      modelUsage: { main: modelUsage(10, 3, 20, 4), helper: modelUsage(5, 2, 7, 1) },
      usage: { ...OK.usage, input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 4 } });
    const events = fromMessage(failed, marks);
    expect(events.map((ev) => ev.type)).toEqual(['usage', 'modelTime', 'error']);
    const [usage, time, failure] = events;
    expect(time).toEqual({ type: 'modelTime', source: 'api', sampleId: failed.uuid, ms: failed.duration_api_ms });
    expect(failure).toEqual({ type: 'error', message: failureMessage(kind) });
    if (usage?.type !== 'usage') throw new Error('failed result has no usage');
    expect(usage).toMatchObject({ usage: { input: 15, output: 5, cacheRead: 27, cacheWrite: 5 }, costUsd: 0.4, settlement: { final: true } });
    const first = open(path);
    expect(book(first, usage).ok).toBe(true);
    first.close();
    const reopened = open(path);
    try {
      const replay = fromMessage(failed, workerMarks({ cumulative: true }))[0];
      if (replay?.type !== 'usage') throw new Error('replay has no usage');
      expect(book(reopened, replay).ok).toBe(true);
      const next = fromMessage({ ...OK, uuid: randomUUID(), user_message_uuid: randomUUID(), total_cost_usd: 0.6,
        modelUsage: { main: modelUsage(12, 4, 23, 5), helper: modelUsage(6, 3, 8, 2) },
        usage: { ...OK.usage, input_tokens: 2, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 1 } }, marks)[0];
      if (next?.type !== 'usage') throw new Error('next result has no usage');
      expect(next.usage).toEqual({ input: 3, output: 2, cacheRead: 4, cacheWrite: 2 });
      expect(next.costUsd).toBeCloseTo(0.2);
      expect(book(reopened, next).ok).toBe(true);
      expect(usageRows(reopened)).toHaveLength(2);
    } finally { reopened.close(); }
  });

  it.each(FAILED_KINDS)('counts an unsolicited %s result without failing the active send', async (kind) => {
    const session = { ...sessionOf([(uuid) => [
      { ...failedResult(kind), uuid: randomUUID(), user_message_uuid: randomUUID(), origin: { kind: 'task-notification' } },
      { ...OK, uuid: randomUUID(), ...(uuid === undefined ? {} : { user_message_uuid: uuid }) },
    ]]), modelTotals: {} };
    const events = await drained(sendOn(session, 'continue the task'));
    expect(events.filter((ev) => ev.type === 'usage')).toHaveLength(2);
    expect(events.filter((ev) => ev.type === 'error')).toEqual([]);
    expect(events.filter((ev) => ev.type === 'output')).toHaveLength(1);
  });

  it.each([false, true])('keeps stale replay from changing the next delta or active turn (cumulative %s)', (cumulative) => {
    const store = open(':memory:');
    const marks = workerMarks({ cumulative });
    const resultAt = (n: number) => ({ ...OK, uuid: randomUUID(), user_message_uuid: randomUUID(), total_cost_usd: n,
      modelUsage: { main: modelUsage(10 * n, 2 * n, 3 * n, n), helper: modelUsage(n, n, n, n) },
      usage: { ...OK.usage, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 1 } });
    const deliver = (message: SDKMessage) => {
      const ev = fromMessage(message, marks).find((e) => e.type === 'usage');
      if (ev?.type !== 'usage') throw new Error('result has no usage');
      expect(book(store, ev).ok).toBe(true);
      return ev;
    };
    const first = resultAt(1), second = resultAt(2);
    try {
      const original = deliver(first);
      deliver(second);
      const baseline = marks.modelTotals;
      const turn: NonNullable<Marks['turn']> = { usd: 0.1, usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0 }, seen: new Set(['active-request']) };
      marks.turn = turn;
      marks.resumed = true;
      marks.cutTurns = new Map([['waiting-cut', { usage: turn.usage, usd: turn.usd, seen: turn.seen }]]);
      expect(deliver(first)).toEqual(original);
      expect(deliver({ ...first, uuid: randomUUID() })).toEqual(original);
      expect(marks.modelTotals).toBe(baseline);
      expect(marks.costSoFar).toBe(2);
      expect(marks.turn).toBe(turn);
      expect(marks.resumed).toBe(true);
      expect(marks.cutTurns.has('waiting-cut')).toBe(true);
      delete marks.resumed;
      const fresh = deliver(resultAt(3));
      expect(fresh).toMatchObject({ costUsd: 1, usage: cumulative
        ? { input: 11, output: 3, cacheRead: 4, cacheWrite: 2 }
        : { input: 2, output: 1, cacheRead: 1, cacheWrite: 1 } });
      expect(usageRows(store)).toHaveLength(3);
    } finally { store.close(); }
  });

  const replayResult = (n: number) => ({ ...OK, uuid: randomUUID(), user_message_uuid: randomUUID(), total_cost_usd: n,
    modelUsage: { main: modelUsage(10 * n, 2 * n, 3 * n, n) },
    usage: { ...OK.usage, input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 1, cache_creation_input_tokens: 1 } });

  it.each(['success', ...FAILED_KINDS] as const)('fences saved %s replays before changing reopened accounting', async (kind) => {
    const path = join(await tempDir(), 'replay.sqlite'), store = open(path);
    const first = { ...failedResult(kind, replayResult(1)), user_message_uuids: ['batch-first', 'batch-last'] };
    const reopened = reopenBookedResult(path, store, first);
    const marks = workerMarks({ cumulative: true }, { usageSeen: reopened.workerUsageSeen, resumed: true });
    const turn: NonNullable<Marks['turn']> = { usd: 0.1, usage: { input: 2, output: 1, cacheRead: 0, cacheWrite: 0 }, seen: new Set(['active']) };
    marks.turn = turn;
    const baseline = marks.modelTotals;
    try {
      for (const message of [first, { ...first, uuid: randomUUID(), user_message_uuid: 'batch-first', user_message_uuids: [] }]) {
        expect(book(reopened, usageOf(message, marks)).ok).toBe(true);
        expect(marks.modelTotals).toBe(baseline);
        expect(marks.costSoFar).toBe(0);
        expect(marks.resumed).toBe(true);
        expect(marks.turn).toBe(turn);
      }
      expect(book(reopened, usageOf(replayResult(2), marks)).ok).toBe(true);
      const current = marks.modelTotals;
      expect(book(reopened, usageOf(first, marks)).ok).toBe(true);
      expect(marks.modelTotals).toBe(current);
      const next = usageOf(replayResult(3), marks);
      expect(next).toMatchObject({ usage: { input: 10, output: 2, cacheRead: 3, cacheWrite: 1 }, costUsd: 1 });
      expect(book(reopened, next).ok).toBe(true);
      expect(usageRows(reopened)).toHaveLength(3);
    } finally { reopened.close(); }
  });

  it('keeps reading past a saved result without prompt IDs to the active answer', async () => {
    const path = join(await tempDir(), 'send-replay.sqlite'), store = open(path);
    const stale: ResultMessage = { ...OK, uuid: randomUUID(), total_cost_usd: 1 };
    delete stale.user_message_uuid;
    const reopened = reopenBookedResult(path, store, stale);
    const session = { ...sessionOf([(uuid) => [stale, { ...replayResult(2), ...(uuid === undefined ? {} : { user_message_uuid: uuid }) }]]), usageSeen: reopened.workerUsageSeen, modelTotals: {}, resumed: true };
    try {
      const events = await drained(sendOn(session, 'active'));
      expect(events.filter((e) => e.type === 'usage')).toHaveLength(2);
      expect(session.costSoFar).toBe(2);
    } finally { reopened.close(); }
  });

  it('leaves accounting untouched when saved receipts cannot be read', () => {
    const marks = workerMarks({ cumulative: true }, { resumed: true, usageSeen: () => ({ ok: false, error: new Error('receipt read unavailable') }) });
    const before = { ...marks };
    expect(() => usageOf(replayResult(1), marks)).toThrow('receipt read unavailable');
    expect(marks.modelTotals).toBe(before.modelTotals);
    expect(marks.costSoFar).toBe(0);
    expect(marks.resumed).toBe(true);
  });

  it.each(['success', ...FAILED_KINDS] as const)('settles a late %s final after reopening with saved requests and auxiliary calls', async (kind) => {
    const request = recordedRequest();
    const own = { ...request, message: { ...request.message, usage: { ...request.message.usage, input_tokens: 8, output_tokens: 2, cache_read_input_tokens: null, cache_creation_input_tokens: 3 } } };
    let sent: string | undefined;
    const session = { ...sessionOf([(uuid) => { sent = uuid; return [own, own]; }]), key: false, modelTotals: { history: modelUsage(1000, 200, 3000, 40) } };
    const cut = (await drained(sendOn(session, 'interrupted'))).find((e) => e.type === 'usage');
    if (cut?.type !== 'usage' || sent === undefined) throw new Error('interruption has no usage');
    const path = join(await tempDir(), 'late.sqlite');
    const first = open(path);
    expect(book(first, cut).ok).toBe(true);
    first.close();
    const late = { ...OK, user_message_uuid: sent, session_id: session.sessionId, modelUsage: { history: modelUsage(1000, 200, 3000, 40), main: modelUsage(9, 3, 32, 3), helper: modelUsage(4, 2, 7, 1) }, usage: { ...OK.usage, input_tokens: 9, output_tokens: 3, cache_read_input_tokens: 32, cache_creation_input_tokens: 3 } };
    const final = fromMessage(failedResult(kind, late), workerMarks({ cumulative: true }, { resumed: true, key: false })).find((e) => e.type === 'usage');
    if (final?.type !== 'usage') throw new Error('late result has no usage');
    const reopened = open(path), other = open(path);
    try {
      expect(book(reopened, final).ok).toBe(true);
      expect(book(other, final).ok).toBe(true);
      expect(book(other, cut).ok).toBe(true);
      expectRows(reopened, [
        expect.objectContaining({ input: 8, output: 2, cacheRead: 0, cacheWrite: 3, cacheKnown: false, costUsd: 0 }),
        expect.objectContaining({ input: 5, output: 3, cacheRead: 39, cacheWrite: 1, cacheKnown: false, costUsd: 0 }),
      ]);
      const db = openDb(path);
      try { expect(db.prepare('SELECT request_ids FROM worker_usage_turns WHERE final = 1').get()?.['request_ids']).toBe(JSON.stringify([own.message.id])); }
      finally { db.close(); }
    } finally { reopened.close(); other.close(); }
  });

  it('deducts a saved interrupted estimate once on the same connection and fences late cuts', () => {
    const store = open(':memory:');
    const base = event();
    const cut = { ...base, sourceKey: 'cut', settlement: { key: 'source-turn', final: false, usage: { input: 8, output: 2, cacheRead: 3, cacheWrite: 1 }, costUsd: 0.25, requests: ['request'] } };
    const final = { ...base, sourceKey: 'final', settlement: { key: 'source-turn', final: true, usage: { input: 10, output: 5, cacheRead: 7, cacheWrite: 2 }, costUsd: 0.4 } };
    try {
      expect(book(store, cut).ok).toBe(true);
      expect(book(store, final).ok).toBe(true);
      expect(book(store, { ...cut, sourceKey: 'late-cut' }).ok).toBe(true);
      expect(book(store, { ...final, sourceKey: 'alternate-final' }).ok).toBe(true);
      expectRows(store, [
        expect.objectContaining({ input: 8, output: 2, costUsd: 0.25 }),
        expect.objectContaining({ input: 2, output: 3, cacheRead: 4, cacheWrite: 1, costUsd: remainderCost }),
      ]);
    } finally { store.close(); }
  });

  it('rolls back interrupted evidence together with a failed ledger receipt', async () => {
    const path = join(await tempDir(), 'cut-rollback.sqlite');
    const store = open(path), db = openDb(path);
    const base = event();
    const cut = { ...base, sourceKey: 'cut', settlement: { key: 'cut-turn', final: false, usage: base.usage, costUsd: base.costUsd, requests: ['request'] } };
    try {
      db.exec("CREATE TRIGGER refuse_cut BEFORE INSERT ON worker_usage_receipts BEGIN SELECT RAISE(ABORT, 'cut receipt unavailable'); END");
      const failed = book(store, cut);
      expect(!failed.ok && failed.error.message).toContain('cut receipt unavailable');
      expect(db.prepare('SELECT * FROM worker_usage_turns').all()).toEqual([]);
      expect(store.usage({})).toEqual({ ok: true, value: [] });
      db.exec('DROP TRIGGER refuse_cut');
      replayBooking(store, cut);
    } finally { store.close(); db.close(); }
  });

  it('books the same source result once across delivery, other connections and reopening', async () => {
    const path = join(await tempDir(), 'usage.sqlite');
    const first = open(path), other = open(path);
    const ev = event();
    expect(ev.sourceKey).toBeDefined();
    try {
      expect(book(first, ev).ok).toBe(true);
      expect(book(first, ev).ok).toBe(true);
      // Attribution is a consumer fact, never part of the producer's replay identity.
      expect(book(other, ev, 'reopened-worker').ok).toBe(true);
    } finally { first.close(); other.close(); }
    const reopened = open(path);
    try {
      expect(book(reopened, event()).ok).toBe(true);
      expectRows(reopened, [expect.objectContaining({ workerId: 'headless-1', ...ev.usage, costUsd: ev.costUsd })]);
    } finally { reopened.close(); }
  });

  it('keeps separate result IDs and separate source sessions, even with identical counters', () => {
    const store = open(':memory:');
    try {
      const events = [event(), event({ uuid: '00000000-0000-4000-8000-000000000099' }), event({ session_id: 'another-session' })];
      for (const ev of events) expect(book(store, ev).ok).toBe(true);
      expect(usageRows(store)).toHaveLength(3);
    } finally { store.close(); }
  });

  it('keeps unknown cache evidence on a deduplicated row and leaves unkeyed calls additive', () => {
    const store = open(':memory:');
    try {
      const ev = event();
      const partial = { ...ev, usage: { ...ev.usage, cacheKnown: false as const } };
      expect(book(store, partial).ok).toBe(true);
      expect(book(store, ev).ok).toBe(true);
      const unkeyed: Extract<WorkerEvent, { type: 'usage' }> = { type: 'usage', usage: ev.usage, costUsd: ev.costUsd, contextTokens: ev.contextTokens, window: ev.window, model: ev.model };
      expect(book(store, unkeyed).ok).toBe(true);
      expect(book(store, unkeyed).ok).toBe(true);
      const rows = usageRows(store);
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ cacheKnown: false });
    } finally { store.close(); }
  });

  it('migrates an existing store without inventing source IDs for old ledger rows', async () => {
    const path = join(await tempDir(), 'old.sqlite');
    const before = open(path);
    const ev = event();
    expect(book(before, ev).ok).toBe(true);
    before.close();
    const db = openDb(path);
    try { rewind(db, 62); } finally { db.close(); }
    const after = open(path);
    try {
      // The old row has no source evidence. Preserve it; only newly keyed writes can deduplicate.
      expect(book(after, ev).ok).toBe(true);
      expect(book(after, ev).ok).toBe(true);
      expect(usageRows(after)).toHaveLength(2);
    } finally { after.close(); }
  });

  it('rolls back the usage row if saving its durable receipt fails', async () => {
    const path = join(await tempDir(), 'receipt-failure.sqlite');
    const store = open(path), db = openDb(path);
    try {
      db.exec("CREATE TRIGGER refuse_receipt BEFORE INSERT ON worker_usage_receipts BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END");
      const failed = book(store, event());
      expect(failed.ok).toBe(false);
      expect(!failed.ok && failed.error.message).toContain('receipt unavailable');
      expect(store.usage({})).toEqual({ ok: true, value: [] });
      db.exec('DROP TRIGGER refuse_receipt');
      replayBooking(store, event());
    } finally { store.close(); db.close(); }
  });
});
