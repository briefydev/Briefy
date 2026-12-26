// The hooks channel (M17 17.2): the shell a vendor CLI runs for each event, driven exactly as the CLI drives it
// (the event's JSON on stdin), against the daemon's watcher on the other side of the directory.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { linkSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fireHook as fire, keptHooks, tempDir, until } from './fixture.js';
import { WRITTEN_BYTES } from './jail-written.js';
import { saidInLog, stoodInPlace, workerFolders } from './jail-written-fixture.js';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { PTY, WORKER } from '../core/budgets.js';
import { sleep } from '../core/time.js';
import { answerJson, answersOf, hookSettings, LONGEST_S, roomHookCommand, roomHookSettings, watchHooks, writeWhole, type Hook, type HookAnswer, type HookDialect, type HookWatch } from './hooks.js';
import { ended, onHost, signalPid } from './jail-fixture.js';

const WAIT_MS = 5000;

const settingsSchema = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ command: z.string(), timeout: z.number() })) }))) });

const commandOf = (settings: string, event: string): string => settingsSchema.parse(JSON.parse(settings)).hooks[event]?.[0]?.hooks[0]?.command ?? '';


/** A watch that keeps each event's name, answered by `answer`. */
const recording = (dir: string, answer: (h: Hook) => HookAnswer | null, unanswered?: 'deny' | 'pass'): { readonly seen: string[]; readonly watch: HookWatch } => {
  const seen: string[] = [];
  const watch = watchHooks(
    dir,
    (h) => {
      seen.push(h.hook_event_name);
      return Promise.resolve(answer(h));
    },
    unanswered,
  );
  return { seen, watch };
};

/** A room whose permission dialog is a card too: its hooks' folder and settings. */
const asking = async (): Promise<{ readonly dir: string; readonly settings: string }> => {
  const dir = join(await tempDir(), 'h');
  return { dir, settings: roomHookSettings(dir, {}, [], { asks: true }) };
};

describe('the hooks channel', () => {
  it('a tool-call hook waits for the card and prints the answer the daemon wrote; the directory is clean after', async () => {
    const dir = join(await tempDir(), 'h');
    const settings = hookSettings(dir, { disableRemoteControl: true });
    const { seen, watch } = keptHooks(dir, (h) => (h.hook_event_name === 'PreToolUse' ? { permissionDecision: 'deny', permissionDecisionReason: 'not on this branch' } : null));
    const out = await fire(commandOf(settings, 'PreToolUse'), { hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/t', cwd: '/w', tool_name: 'Write', tool_input: { file_path: 'a.ts' }, tool_use_id: 'u1' });
    expect(JSON.parse(out)).toEqual(JSON.parse(answerJson({ permissionDecision: 'deny', permissionDecisionReason: 'not on this branch' })));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a.ts' } });
    expect(await readdir(dir)).toEqual([]);
    expect(JSON.parse(settings)).toMatchObject({ disableRemoteControl: true });
    watch.close();
  });

  it('reads no request through a link or a second name, so no other file is copied beside the answers', async () => {
    const dir = join(await tempDir(), 'h');
    const secret = join(await tempDir(), 'key');
    writeFileSync(secret, JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/t', cwd: '/w', tool_name: 'Read', tool_input: {}, tool_use_id: 'u1' }));
    const { seen, watch } = recording(dir, () => ({ permissionDecision: 'deny', permissionDecisionReason: 'no' }));
    symlinkSync(secret, join(dir, 'PreToolUse.aaaaaa.req'));
    linkSync(secret, join(dir, 'PreToolUse.bbbbbb.req'));
    await sleep(400);
    expect(seen).toEqual([]);
    // Its standing refusals alone.
    expect((await readdir(answersOf(dir))).sort()).toEqual(['held', 'silent', 'unanswered', 'unread']);
    watch.close();
  });

  /** A tool call's request as its hook writes it. */
  const request = (tool: string): string => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/t', cwd: '/w', tool_name: tool, tool_input: {}, tool_use_id: 'u1' });
  /** The worker's own next request, written into its folder, and whether the watch heard one. */
  const ownHeard = (dir: string, seen: readonly Hook[]): Promise<boolean> => {
    writeFileSync(join(dir, 'PreToolUse.bbbbbb.req'), request('Own'));
    return until(() => seen.length > 0, WAIT_MS);
  };
  const toolsOf = (seen: readonly Hook[]): readonly string[] => seen.flatMap((h) => (h.hook_event_name === 'PreToolUse' ? [h.tool_name] : []));

  it('leaves a worker’s folder alone while it, or its home, is a link: nothing there is read, and it reads on once the folder is its own', async () => {
    for (const linked of ['facts', 'home'] as const) {
      const at = workerFolders('hooks');
      const { seen, watch } = keptHooks(at.dir, () => ({ permissionDecision: 'deny', permissionDecisionReason: 'no' }));
      const { left } = await stoodInPlace(linked, at, { name: 'PreToolUse.aaaaaa.req', text: request('Other') });
      const answered = await ownHeard(at.dir, seen);
      watch.close();
      const copied = (await readdir(answersOf(at.dir))).filter((name) => name.includes('aaaaaa'));
      rmSync(at.home, { recursive: true });
      expect([linked, left, answered, toolsOf(seen), copied]).toEqual([linked, true, true, ['Own'], []]);
    }
  });

  it('reads no request past its bound, and copies none of it beside the answers', async () => {
    const dir = join(await tempDir(), 'h');
    const { seen, watch } = keptHooks(dir, () => ({ permissionDecision: 'deny', permissionDecisionReason: 'no' }));
    const refused = await saidInLog('PreToolUse.aaaaaa.req is', () => {
      writeFileSync(join(dir, 'PreToolUse.aaaaaa.req'), request('Large'));
      truncateSync(join(dir, 'PreToolUse.aaaaaa.req'), WRITTEN_BYTES + 1);
    });
    const answered = await ownHeard(dir, seen);
    watch.close();
    expect([refused, answered, toolsOf(seen), (await readdir(answersOf(dir))).filter((name) => name.includes('aaaaaa'))]).toEqual([true, true, ['Own'], []]);
  });

  it('writes a file whole without following a link left at its old pending name', async () => {
    const dir = await tempDir();
    const yours = join(dir, 'yours');
    writeFileSync(yours, 'kept');
    const at = join(dir, 'x.ans');
    symlinkSync(yours, `${at}.tmp`);
    writeWhole(at, 'answer');
    expect([readFileSync(yours, 'utf8'), readFileSync(at, 'utf8')]).toEqual(['kept', 'answer']);
  });

  it('a stop and a notification are recorded and removed; a file that is not an event is dropped', async () => {
    const dir = join(await tempDir(), 'h');
    const settings = hookSettings(dir);
    const { seen, watch } = recording(dir, () => null);
    await fire(commandOf(settings, 'Stop'), { hook_event_name: 'Stop', session_id: 's1', transcript_path: '/t', cwd: '/w', stop_hook_active: false, last_assistant_message: 'done' });
    await fire(commandOf(settings, 'Notification'), { hook_event_name: 'Notification', session_id: 's1', transcript_path: '/t', cwd: '/w', message: 'waiting', notification_type: 'idle_prompt' });
    await fire(commandOf(settings, 'SessionStart'), { not: 'an event' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(seen.sort()).toEqual(['Notification', 'Stop']);
    expect(await readdir(dir)).toEqual([]);
    watch.close();
  });

  it('a room’s hooks are each waited on and answered with nothing, but a rule that answers ask', async () => {
    const dir = join(await tempDir(), 'h');
    const settings = roomHookSettings(dir, { disableRemoteControl: true });
    const shape = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ async: z.boolean().optional(), timeout: z.number() })) }))) }).parse(JSON.parse(settings));
    expect(Object.values(shape.hooks).flatMap((e) => e.flatMap((h) => h.hooks)).every((h) => h.async === undefined)).toBe(true);
    const { seen, watch } = recording(dir, (h) => (h.hook_event_name === 'PreToolUse' && h.tool_name === 'Bash' ? { permissionDecision: 'ask', permissionDecisionReason: 'refused by Briefy: never push' } : null), 'pass');
    const call = { hook_event_name: 'PreToolUse', session_id: 's1', transcript_path: '/t', cwd: '/w', tool_use_id: 'u1' };
    expect(await fire(commandOf(settings, 'PreToolUse'), { ...call, tool_name: 'Read', tool_input: { file_path: 'a.ts' } })).toBe('');
    expect(JSON.parse(await fire(commandOf(settings, 'PreToolUse'), { ...call, tool_name: 'Bash', tool_input: { command: 'git push' } }))).toEqual(JSON.parse(answerJson({ permissionDecision: 'ask', permissionDecisionReason: 'refused by Briefy: never push' })));
    // Something no schema reads is passed, never refused: it is the developer's own agent asking.
    expect(await fire(commandOf(settings, 'PreToolUse'), { not: 'an event' })).toBe('');
    expect(await fire(commandOf(settings, 'UserPromptSubmit'), { hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: '/t', cwd: '/w', prompt: 'add a test' })).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(seen.sort()).toEqual(['PreToolUse', 'PreToolUse', 'UserPromptSubmit']);
    expect(await readdir(dir)).toEqual([]);
    watch.close();
  });

  it.each([['a tab', roomHookSettings], ['a worker', hookSettings]] as const)('the hook of a call in %s is ended by its own clock and by no limit of the CLI, and refuses the call where it fails', async (_where, written) => {
    const { hooks } = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ timeout: z.number(), onFailure: z.string().optional() })) }))) }).parse(JSON.parse(written(join(await tempDir(), 'h'))));
    const blocking = Object.entries(hooks).filter(([, entries]) => entries.some((e) => e.hooks.some((h) => h.onFailure === 'block' && h.timeout === LONGEST_S)));
    expect(blocking.map(([event]) => event)).toEqual(['PreToolUse']);
  });

  // Owner 2026-12-02, "in agent mode i dont get cards to approve in mobile": the dialog's hook waits for the card, and its
  // decision is the CLI's own shape for it (Claude Code 2.1.333 closed its dialog on it, measured).
  it('a room’s permission dialog that is a card waits for it and prints the CLI’s decision; nothing else waits longer', async () => {
    const { dir, settings } = await asking();
    const shape = settingsSchema.parse(JSON.parse(settings));
    expect(shape.hooks['PermissionRequest']?.[0]?.hooks[0]?.timeout).toBe(Math.ceil(WORKER.askTimeoutMs / 1000) + PTY.hookSlackS);
    expect(Object.entries(shape.hooks).filter(([event]) => event !== 'PermissionRequest' && event !== 'PreToolUse').every(([, e]) => e.every((h) => h.hooks.every((x) => x.timeout <= PTY.roomHookS)))).toBe(true);
    expect(settingsSchema.parse(JSON.parse(roomHookSettings(dir))).hooks['PermissionRequest']?.[0]?.hooks[0]?.timeout).toBe(PTY.roomHookS);
    const watch = watchHooks(dir, async (h) => {
      await sleep(300);
      return h.hook_event_name === 'PermissionRequest' ? { permission: 'allow' } : null;
    }, 'pass');
    const out = await fire(commandOf(settings, 'PermissionRequest'), { hook_event_name: 'PermissionRequest', session_id: 's1', transcript_path: '/t', tool_name: 'Read', tool_input: { file_path: '/elsewhere/shot.jpg' } });
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    watch.close();
  });

  // Answered at the Mac first, the CLI ends the dialog's hook (measured on 2.1.333: a signal its trap heard): the request
  // goes with it, and whatever was deciding it — the card — is told.
  onHost('a permission hook its CLI ends takes its request back, and the card deciding it is stopped', { timeout: 20_000 }, async () => {
    const { dir, settings } = await asking();
    const state = { stopped: false };
    let heard = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      heard = resolve;
    });
    const watch = watchHooks(dir, (_h, _at, waiting) => new Promise((resolve) => {
      heard();
      waiting?.signal.addEventListener('abort', () => {
        state.stopped = true;
        resolve(null);
      });
    }), 'pass');
    const hook = spawn('/bin/sh', ['-c', commandOf(settings, 'PermissionRequest')], { stdio: ['pipe', 'ignore', 'ignore'] });
    hook.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 's1', transcript_path: '/t', tool_name: 'Bash', tool_input: { command: 'touch x' } }));
    await asked;
    hook.kill('SIGTERM');
    await once(hook, 'exit');
    for (let waited = 0; waited < 5000 && !state.stopped; waited += 50) await sleep(50);
    expect(state.stopped).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    watch.close();
  });

  it('reads another CLI’s own hook shape as the room’s, and answers in that CLI’s words (rooms P3)', async () => {
    const dir = join(await tempDir(), 'h');
    const dialect: HookDialect = {
      read: (event, raw) => (isObject(raw) ? { hook_event_name: event, session_id: raw['sessionId'], tool_name: raw['toolName'], tool_input: raw['toolArgs'] } : raw),
      answer: (a) => JSON.stringify({ decision: a.permissionDecision, why: a.permissionDecisionReason }),
    };
    const { seen, watch } = keptHooks(dir, (h) => (h.hook_event_name === 'PreToolUse' ? { permissionDecision: 'deny', permissionDecisionReason: 'never push' } : null), 'pass', dialect);
    expect(JSON.parse(await fire(roomHookCommand(dir, 'PreToolUse'), { sessionId: 's9', toolName: 'shell', toolArgs: { command: 'git push' } }))).toEqual({ decision: 'deny', why: 'never push' });
    expect(seen).toEqual([expect.objectContaining({ hook_event_name: 'PreToolUse', session_id: 's9', tool_name: 'shell', tool_input: { command: 'git push' } })]);
    watch.close();
  });
});

/** Whether `pid` is still a process, looked at every 50 ms for up to `ms`. */
const goneWithin = async (pid: number, ms: number): Promise<boolean> => {
  for (let waited = 0; waited < ms; waited += 50) {
    if (ended(pid)) return true;
    await sleep(50);
  }
  return false;
};

// A room's CLI killed under a hook left that hook's wait polling for ever, handed to launchd: one was found 7 h 41 min
// old, starting 100 `sleep`s a second (row 41, 2026-10-01). The wait ends with the CLI that started it.
describe('a hook whose CLI has gone', () => {
  onHost('stops waiting, and takes its request back, once the process that ran it is gone', { timeout: 20_000 }, async () => {
    const dir = join(await tempDir(), 'h');
    await mkdir(dir, { recursive: true });
    // The CLI: a shell that runs the hook as its child and is gone long before any answer comes.
    const cli = spawn('/bin/sh', ['-c', 'sh -c "$HOOK" </dev/null >/dev/null 2>&1 & echo $!; sleep 0.3'], { env: { ...process.env, HOOK: roomHookCommand(dir, 'PreToolUse') }, stdio: ['ignore', 'pipe', 'ignore'] });
    const hook = await new Promise<number>((resolve) => {
      cli.stdout.once('data', (said: Buffer) => {
        resolve(Number(said.toString().trim()));
      });
    });
    await once(cli, 'exit');
    // The hook's own clock ends it before `PTY.roomHookS`, whether or not its CLI is there.
    const gone = await goneWithin(hook, (PTY.roomHookS + 5) * 1000);
    if (!gone) attempt(() => signalPid(hook, 'SIGKILL'));
    expect(gone).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });

  it('still reads an answer that comes after its first quick looks', async () => {
    const dir = join(await tempDir(), 'h');
    const watch = watchHooks(dir, async () => {
      await sleep(1500);
      return { permissionDecision: 'allow' };
    });
    const out = await fire(roomHookCommand(dir, 'PreToolUse'), { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(JSON.parse(out)).toEqual(JSON.parse(answerJson({ permissionDecision: 'allow' })));
    watch.close();
  });
});
