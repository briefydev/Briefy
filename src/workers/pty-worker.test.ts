// The terminal worker's ordinary prose comes from its log, before the next tool and without the display cap.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PTY, WORKER } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { SCRIPTED } from '../evals/scripted.js';
import { blankScreen, rawSpawn, tempDir } from './fixture.js';
import { emptyCheckpoint, emptyReport, NO_REPORT } from './report.js';
import { ptyWorker } from './pty-worker.js';
import type { Worker, WorkerEvent } from './adapter.js';
import * as hooks from './hooks.js';
import * as terminal from './terminal-open.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const relayTurn = async (o: { readonly transcript: string; readonly onHook: Parameters<typeof hooks.watchHooks>[1]; readonly tools: boolean; readonly file: boolean; readonly reportPath: string }): Promise<string> => {
  const log = (text: string): Promise<void> => appendFile(o.transcript, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })}\n`);
  await log('I will read the files first.');
  if (o.tools) await o.onHook({ hook_event_name: 'PreToolUse', transcript_path: '/log', tool_name: 'Read', tool_input: { file_path: 'src/a.ts' } }, 0);
  const spec = `${'context '.repeat(WORKER.relayedTextChars)}\nFiles: src/a.ts\nAccept: WHEN asked, THE SYSTEM SHALL work\nInterface: none`;
  await log(spec);
  if (o.tools) await o.onHook({ hook_event_name: 'PreToolUse', transcript_path: '/log', tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' } }, 0);
  if (o.file) await writeFile(o.reportPath, JSON.stringify(emptyReport({ summary: 'File report' })));
  return spec;
};

const reviewerPrompt = (worker: Worker): string | undefined => worker.capability.render?.({ intent: { task: 'review retries', mode: 'review', constraints: [], doneWhen: [] }, prefix: [], context: [], rules: [], contract: '' });

describe('ordinary reply prose on the terminal worker path', () => {
  it.each([
    { name: 'legacy file report', lean: false, said: JSON.stringify(emptyReport()), expected: { type: 'output', output: { kind: 'report', summary: 'File report' } } },
    { name: 'lean final prose', lean: true, said: 'Completed retry handling.', expected: { type: 'output', source: 'final-message', output: { kind: 'report', summary: 'Completed retry handling.', brief: 'current.signed' } } },
    { name: 'lean wrong identity', lean: true, said: JSON.stringify(emptyReport({ summary: 'Added retries', brief: 'wrong.signed' })), expected: { type: 'error' } },
    { name: 'lean checkpoint', lean: true, said: JSON.stringify(emptyCheckpoint({ goal: 'finish retries', remaining: ['check upload'] })), expected: { type: 'output', source: 'final-message', output: { kind: 'checkpoint', goal: 'finish retries', remaining: ['check upload'] } } },
    { name: 'requested checkpoint prose', lean: true, checkpoint: true, said: 'Stopped with checks remaining.', expected: { type: 'error', message: NO_REPORT } },
    { name: 'requested checkpoint with leading text', lean: true, checkpoint: true, said: 'Here is the handoff:\n{"kind":"checkpoint","goal":"finish retries","remaining":["check upload"]}', expected: { type: 'output', source: 'final-message', output: { kind: 'checkpoint', goal: 'finish retries', remaining: ['check upload'] } } },
    { name: 'lean final message without files or tools', lean: true, tools: false, file: false, said: 'Completed retry handling.', expected: { type: 'output', source: 'final-message', output: { kind: 'report', summary: 'Completed retry handling.', brief: 'current.signed' } } },
    { name: 'lean malformed final message over a stale file', lean: true, tools: false, said: '{"summary":', expected: { type: 'error', message: NO_REPORT } },
    { name: 'lean empty final message over a stale file', lean: true, tools: false, said: '', expected: { type: 'error', message: NO_REPORT } },
    { name: 'legacy final prose without a file', lean: false, tools: false, file: false, said: 'Completed retry handling.', expected: { type: 'error', message: NO_REPORT } },
  ])('relays complete prose and reads $name at stop', async ({ lean, checkpoint, said, expected, tools, file }) => {
    vi.useFakeTimers();
    const screen = blankScreen();
    const write = vi.fn();
    const close = vi.fn(() => Promise.resolve());
    vi.spyOn(terminal, 'openTerminal').mockReturnValue({
      pty: ok({ pid: 12, write, resize: () => true, pause: () => undefined, resume: () => undefined, kill: close }),
      vt: { ...screen, read: () => undefined, typed: () => undefined, paste: () => false, into: () => undefined, close },
      screen, moves: () => 0, close,
    });
    let onHook: Parameters<typeof hooks.watchHooks>[1] = () => Promise.resolve(null);
    vi.spyOn(hooks, 'watchHooks').mockImplementation((_dir, on) => {
      onHook = on;
      return { close: () => undefined };
    });
    const cwd = await tempDir(), transcript = join(cwd, 'session.jsonl'), reportPath = join(cwd, 'report.json');
    const worker = ptyWorker({
      ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }),
      capability: SCRIPTED, file: 'stand-in', args: [], env: {}, factsDir: '/task/facts',
      reportPath, reporting: new Set(), asksDeveloper: new Map(),
      windowOf: () => null, dialFile: '/task/facts/dial', dialLine: (profile) => profile,
    });
    const seen: WorkerEvent[] = [];
    try {
      await onHook({ hook_event_name: 'SessionStart', transcript_path: transcript, source: '' }, 0);
      const report = lean ? { brief: 'current.signed', ...(checkpoint === true ? { checkpoint: true } : {}) } : undefined;
      const rendered = worker.capability.render?.({ intent: { task: 'fix retries', mode: 'implement', constraints: [], doneWhen: [] }, prefix: [], context: [], rules: [], contract: '', ...(report === undefined ? {} : { report }) });
      expect(rendered?.includes('with the Write tool')).toBe(!lean);
      expect(rendered).not.toContain('review_check');
      expect(reviewerPrompt(worker)).toContain('review_check');
      const running = (async () => { for await (const event of worker.send('brief', undefined, report)) seen.push(event); })();
      await vi.advanceTimersByTimeAsync(PTY.readyQuietMs);
      const spec = await relayTurn({ transcript, onHook, tools: tools !== false, file: file !== false, reportPath });
      await onHook({ hook_event_name: 'Stop', transcript_path: '/log', last_assistant_message: said }, 0);
      await running;
      expect(seen.filter((e) => e.type === 'text').map((e) => e.text)).toEqual(['I will read the files first.', spec]);
      expect(seen.filter((e) => e.type === 'text' || e.type === 'tool').map((e) => e.type === 'tool' ? e.name : e.text)).toEqual(tools === false ? ['I will read the files first.', spec] : ['I will read the files first.', 'Read', spec, 'Edit']);
      expect(seen.at(-1)).toMatchObject(expected);
      expect(existsSync(reportPath)).toBe(false);
      expect(write).toHaveBeenCalledExactlyOnceWith('brief\r');
    } finally { await worker.close(); }
  });
});
