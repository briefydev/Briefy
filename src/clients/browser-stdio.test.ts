import { PassThrough, Readable, Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { HOST } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { streamActions } from './browser-stdio.js';

it('finishes an accepted action before reading the next and preserves split UTF-8', async () => {
  const bytes = Buffer.from('{"text":"牛奶"}\nnext\n');
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const act = vi.fn(async (line: string) => { started.resolve(undefined); await release.promise; return ok(line); });
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => { chunks.push(chunk); });
  const input = Readable.from([bytes.subarray(0, 10), bytes.subarray(10)], { objectMode: false });
  const done = streamActions(input, output, act, new AbortController().signal);
  await started.promise;
  expect(act).toHaveBeenCalledTimes(1);
  release.resolve(undefined);
  expect(await done).toEqual(ok(undefined));
  expect(Buffer.concat(chunks).toString().trimEnd().split('\n').map((line): unknown => JSON.parse(line))).toEqual([ok('{"text":"牛奶"}'), ok('next')]);
});

it.each(['reader closes', 'caller interrupts'])('cancels an in-flight action and drops the queued click when the %s', async (reason) => {
  const started = Promise.withResolvers<AbortSignal>();
  const act = vi.fn(async (_line: string, signal: AbortSignal) => {
    started.resolve(signal);
    await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve(); }, { once: true }); });
    return ok('ended');
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const stop = new AbortController();
  const done = streamActions(input, output, act, stop.signal);
  input.write('first\nsecond\n');
  const active = await started.promise;
  if (reason === 'reader closes') output.destroy();
  else stop.abort();
  expect((await done).ok).toBe(false);
  expect(active.aborted).toBe(true);
  expect(act).toHaveBeenCalledTimes(1);
});

it.each([
  ['a last action without a newline', ['{"action":"click"}']],
  ['an oversized complete action', ['x'.repeat(HOST.lineChars + 1) + '\nnext\n']],
  ['an oversized partial action', ['x'.repeat(HOST.lineChars), 'x', 'next\n']],
] as const)('refuses %s before dispatch', async (_reason, chunks) => {
  const act = vi.fn(() => Promise.resolve(ok('unused')));
  const sink = new Writable({ write: (_chunk, _encoding, callback) => { callback(); } });
  const result = await streamActions(Readable.from(chunks), sink, act, new AbortController().signal);
  expect(result.ok).toBe(false);
  expect(act).not.toHaveBeenCalled();
});
