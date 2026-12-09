// A silent session is interrupted and replaced from its checkout. A turn-cap checkpoint still uses its session.
//
// The clocks are shortened (`vi.hoisted`, `turnMs`): the mechanism is the product's, the minutes the test's.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { ranLong } from '../core/words.js';
import { KILL } from '../core/budgets.js';
import { mustBoot, NO_AUTH } from '../evals/kit.js';
import { claudeCodeKeyAdapter } from './claude-code.js';
import { fixtureRepo, rawSpawn, tempDir } from './fixture.js';
import { CHECKPOINT_PROMPT, emptyCheckpoint } from './report.js';
import { ok } from '../core/result.js';
import * as spending from '../harness/spend.js';

const { FIRST_EVENT_MS, cli } = vi.hoisted(() => ({ FIRST_EVENT_MS: 2_000, cli: { sent: new Array<string>(), checkpoint: true, interrupts: 0, outOfTurns: 0, heard: (): void => undefined } }));
vi.mock('../core/budgets.js', async (importOriginal) => (await import('../core/budgets-fixture.js')).firstEventAt(await importOriginal(), FIRST_EVENT_MS));

const MODEL = 'claude-opus-5-5';
const USAGE = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/** What every result of the CLI carries: **its own id** (`uuid`, required on the SDK's result, 0.3.289 `sdk.d.ts`),
 *  the message it answers, its session and its usage. A result with no id of its own shares one key with every other
 *  (`claude-usage.ts resultKeyOf`), so the second is taken for a replay of the first and never ends its send — which
 *  is how two cases here hung once replays were fenced. */
const ownIds = (answers: string): Record<string, unknown> => ({ uuid: randomUUID(), user_message_uuid: answers, session_id: 'session-1', usage: USAGE, total_cost_usd: 0, modelUsage: {} });

/** The end of one turn, naming the message it answers, as the CLI's result does. */
const result = (uuid: string, said: unknown): Record<string, unknown> =>
  said === null
    ? { type: 'result', subtype: 'error_during_execution', errors: ['interrupted'], ...ownIds(uuid) }
    : { type: 'result', subtype: 'success', is_error: false, result: typeof said === 'string' ? said : '', ...(typeof said === 'string' ? {} : { structured_output: said }), ...ownIds(uuid) };

/** The CLI's session: every turn but a checkpoint ask makes one call and runs until it is interrupted; a checkpoint ask
 *  writes one (or, `cli.checkpoint` off, prose that is none). One turn at a time, as the CLI takes them. */
vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const real = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  const query = ({ prompt }: { readonly prompt: AsyncIterable<{ readonly uuid: string; readonly message: { readonly content: unknown } }> }) => {
    let interrupted = (): void => undefined;
    async function* turns(): AsyncGenerator<Record<string, unknown>> {
      for await (const m of prompt) {
        const input = String(m.message.content);
        cli.sent.push(input);
        cli.heard();
        if (input === CHECKPOINT_PROMPT) {
          yield result(m.uuid, cli.checkpoint ? emptyCheckpoint({ goal: 'make the proof', remaining: ['finish the proof'] }) : 'I was in the middle of something.');
          continue;
        }
        // `--max-turns` reached: the CLI ends the turn with `error_max_turns`, as #2188's and #2192's did (2026-10-27).
        if (cli.outOfTurns > 0) {
          cli.outOfTurns -= 1;
          yield { type: 'result', subtype: 'error_max_turns', errors: ['Reached maximum number of turns (80)'], ...ownIds(m.uuid) };
          continue;
        }
        // Heard from the turn's start, as the CLI hears it: an interrupt before the turn waits still ends it.
        const ended = new Promise<void>((resolve) => {
          interrupted = resolve;
        });
        yield { type: 'assistant', parent_tool_use_id: null, session_id: 'session-1', message: { id: `msg-${String(cli.sent.length)}`, model: MODEL, usage: USAGE, content: [{ type: 'tool_use', id: `call-${String(cli.sent.length)}`, name: 'Bash', input: { command: 'npm run check' } }] } };
        yield { type: 'user', parent_tool_use_id: null, session_id: 'session-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `call-${String(cli.sent.length)}`, content: 'check finished' }] } };
        await ended;
        yield result(m.uuid, null);
      }
    }
    const stream = turns();
    return Object.assign(stream, {
      interrupt: () => {
        cli.interrupts += 1;
        interrupted();
        return Promise.resolve();
      },
      close: () => undefined,
      applyFlagSettings: () => Promise.resolve(),
      setModel: () => Promise.resolve(),
    });
  };
  return { ...real, query };
});

const TURN_MS = 4_000;

/** What task 7 ended with, the daemon stopped after: '' where it ended well. */
const endedWith = async (s: { readonly b: { readonly stop: () => Promise<void> }; readonly running: Promise<{ readonly ok: boolean; readonly error?: string }> }): Promise<string> => {
  const outcome = await s.running;
  await s.b.stop();
  return outcome.ok ? '' : (outcome.error ?? '');
};

/** A daemon on one Claude Code adapter, task 7's failures heard, and task 7 started. */
const started = async (adapter: typeof claudeCodeKeyAdapter, checkpoint = true, files: Readonly<Record<string, string>> = {}, run: { readonly answer?: true } = {}) => {
  cli.sent.length = 0;
  cli.checkpoint = checkpoint;
  const cwd = await fixtureRepo({ 'a.txt': 'a\n', ...files }, 'base');
  // A task on your key is the old way, said off at boot: it follows the chat onto the key (task row 125), and with own
  // calls on, the default since the owner's decision 1 (2026-11-16), no chat runs on a key, so the key takes no task.
  // The dial is said, with someone there to answer: a folder nobody dialled is on full-auto (`shadow.ts DEFAULT_PROFILE`,
  // 2026-12-04), where the first task on a CLI version Briefy was not shipped tested on waits for Briefy's own check
  // of its controls (`route-proof.ts`). This SDK stand-in ends a turn only on an interrupt, so that check ran its whole
  // two minutes before task 7's first turn — past every case's time here.
  const b = await mustBoot({ adapters: [adapter], turnMs: TURN_MS, cwd, db: ':memory:', auth: { ...NO_AUTH, messagesKey: 'sk-ant-test' }, preferred: null, workers: 'cold', tests: 'off', ownCalls: 'off', dial: 'auto-edits' });
  const failed: string[] = [];
  b.bus.subscribe((e: Stamped) => {
    if (e.type === 'task.failed' && e.taskId === '7') failed.push(e.message);
  });
  const runner = b.runner;
  if (runner === null) throw new Error('this boot has no runner');
  const investigation = run.answer === true;
  return { b, failed, running: runner.run('7', investigation ? 'inspect the proof' : 'keep the proof', investigation ? 'investigate' : 'implement', run) };
};

/** The checkpoint was asked of the session that ran long, and the next turn continued from it. */
const carriedOn = (): boolean => {
  const asked = cli.sent.indexOf(CHECKPOINT_PROMPT);
  return asked > 0 && cli.sent.findIndex((input) => input.startsWith('Continue.')) > asked;
};

/** Settles the moment the CLI hears the input that carries on: it says so as each one arrives, never a poll. */
const carryingOn = (fresh = false, turns = 2): Promise<void> =>
  new Promise((resolve) => {
    cli.heard = () => {
      if (fresh ? cli.sent.length >= turns : carriedOn()) resolve();
    };
  });

/** A completed or held runner cannot produce the continuation this case requires. */
const awaitCarry = async (s: Awaited<ReturnType<typeof started>>, carried: Promise<void>): Promise<void> => {
  try {
    await Promise.race([carried, s.running.then((outcome) => {
      throw new Error(`task 7 ended before continuation: ${outcome.ok ? 'success' : outcome.error}; failures: ${s.failed.join('; ')}`);
    })]);
  } catch (cause) {
    await s.b.stop();
    throw cause;
  }
};

/** These cases isolate clocks from spend admission. The fake SDK cannot certify complete usage;
 *  bypassing this dependency proves no real-route spend compatibility. Recorded evidence is unchanged.
 *  The hold case below uses real admission, including invocation issues and unresolved reservations. */
const isolateSpendForClock = async (work: () => Promise<void>): Promise<void> => {
  const watch = spending.taskWatch;
  const day = vi.spyOn(spending, 'dayAllowance').mockReturnValue(ok(''));
  const rows = vi.spyOn(spending, 'allowanceRows').mockImplementation((store, filter) => store.usage(filter));
  const admission = vi.spyOn(spending, 'reserveDayTokens').mockReturnValue(ok({ held: '', id: null }));
  // Keep real recorded tokens and watch counters; suppress only the incomplete-invocation admission refusal.
  const watches = vi.spyOn(spending, 'taskWatch').mockImplementation((o, taskId) => watch({ ...o, store: { ...o.store, invocationIssues: () => ok([]) } }, taskId));
  try { await work(); expect(admission).toHaveBeenCalled(); } finally {
    watches.mockRestore(); admission.mockRestore(); rows.mockRestore(); day.mockRestore();
  }
};

/** Task 7 goes on in `turns` fresh sessions, never asked for a checkpoint and never failed, until it is killed. */
const replaced = async (adapter: typeof claudeCodeKeyAdapter, o: { readonly checkpoint: boolean; readonly turns: number; readonly files?: Readonly<Record<string, string>> }): Promise<void> => isolateSpendForClock(async () => {
  const carried = carryingOn(true, o.turns);
  const s = await started(adapter, o.checkpoint, o.files);
  await awaitCarry(s, carried);
  expect(s.failed).toEqual([]);
  expect(cli.sent).not.toContain(CHECKPOINT_PROMPT);
  const row = s.b.store.tasks();
  expect(row.ok ? row.value.find((r) => r.id === '7')?.state : null).toBe('running');
  s.b.tasks.kill('7');
  const error = await endedWith(s);
  expect(error).toContain('killed by you');
  expect(error).not.toContain(ranLong(TURN_MS));
});

describe('a Claude Code turn past its clock', () => {
  // The root cause (`claude-stream.ts sendOn`): the signal raced only the read of the stream, so the CLI's turn ran on.
  it('on claude-code-key is stopped by the leg’s signal, and a signal that fires after its turn ended stops nothing', async () => {
    cli.sent.length = 0;
    cli.interrupts = 0;
    cli.checkpoint = true;
    const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
    const worker = claudeCodeKeyAdapter.spawn({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: await tempDir() });
    const clock = new AbortController();
    for await (const ev of worker.send('keep the proof', clock.signal)) if (ev.type !== 'text') clock.abort();
    expect(cli.interrupts).toBe(1);
    const late = new AbortController();
    const kinds: string[] = [];
    for await (const ev of worker.send(CHECKPOINT_PROMPT, late.signal)) kinds.push(ev.type);
    late.abort();
    await worker.close();
    expect(kinds).toContain('output');
    expect(cli.interrupts).toBe(1);
  }, 30_000);

  // The key's route books its own usage (network `self`), so each leg's claim is settled by the rows it booked under its
  // dispatch (v66, `spend-reservations.ts`). Before, no proof could ever settle one, and the first replacement was held.
  it('with compiler bypassed an investigation settles each turn’s claim by the usage it booked, so its replacements run', async () => {
    cli.outOfTurns = 0;
    // The compiler's sizing uses a separate front aside, even with mustBoot's supervisor ladder empty.
    // Its unknown invocation can hold the task before this SDK runs. An investigate answer isolates that dependency;
    // real worker admission, the adapter and reservations remain intact. This proves no initial-route parity.
    const s = await started(claudeCodeKeyAdapter, true, {}, { answer: true });
    try {
      const outcome = await s.running;
      expect(s.b.store.invocationIssues({ taskId: '7', allowReservedPending: true })).toEqual(ok([]));
      // Each silent session was replaced, none held on a claim, until the silent-session bound paused it.
      const said = outcome.ok ? '' : outcome.error;
      expect(said).toContain(`paused ${String(KILL.silentSessions)} sessions in a row`);
      expect(said).not.toContain('prior dispatch spending remains unresolved');
      expect(cli.sent).toHaveLength(KILL.silentSessions);
      expect(s.failed).toEqual([]);
      // Every leg booked its usage under its dispatch: nothing is left open, and nothing is unknown.
      expect([s.b.store.spendReservations(), s.b.store.unknownReservations()]).toEqual([ok([]), ok([])]);
    } finally { await s.b.stop(); }
  }, 60_000);

  // The SDK stand-in is the key's route alone: a plan worker runs the installed CLI (the owner, 2026-10-29), whose
  // interrupt and replacement `claude-code.test.ts` drives on its own process stand-in.
  it('on claude-code-key replaces a silent session from its checkout, asking it for no checkpoint', async () => {
    await replaced(claudeCodeKeyAdapter, { checkpoint: true, turns: 2 });
  }, 60_000);

  // 2026-10-28: #2585, #2624 and #2572 failed "no checkpoint came" while the vendor could not connect.
  it('on claude-code-key never fails for "no checkpoint came" where the ask would write none', async () => {
    await replaced(claudeCodeKeyAdapter, { checkpoint: false, turns: 2 });
  }, 60_000);

  // A silent leg is charged as an ask, never a leg (`legs.ts charged`): a vendor stall is no step toward the leg cap.
  // The third session is past the cap, and the last before the silent-session bound pauses (`rotation.ts silenced`).
  it('on claude-code-key keeps replacing a silent session past a 2-leg cap', async () => {
    await replaced(claudeCodeKeyAdapter, { checkpoint: true, turns: KILL.silentSessions, files: { '.briefy.json': JSON.stringify({ checks: [], limits: { legs: 2 } }) } });
  }, 60_000);

  // 2026-10-27: #2188 and #2192 failed at the 80-turn cap with their work half done, each waiting on a person's /resume.
  it('on claude-code-key that ran out of turns is checkpointed on its own session, and the task goes on — never failed', () => isolateSpendForClock(async () => {
    cli.outOfTurns = 1;
    const carried = carryingOn();
    const s = await started(claudeCodeKeyAdapter);
    await awaitCarry(s, carried);
    expect(s.failed).toEqual([]);
    s.b.tasks.kill('7');
    expect(await endedWith(s)).not.toContain('error_max_turns');
  }), 60_000);

});
