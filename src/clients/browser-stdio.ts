import type { Readable, Writable } from 'node:stream';
import { onAbort, withAbort } from '../core/abort.js';
import { HOST } from '../core/budgets.js';
import { mapErr, tryCatch, type Result } from '../core/result.js';
import { lineSplitter } from '../core/rpc.js';

type Act = (line: string, signal: AbortSignal) => Promise<Result<string, string>>;
const TOO_LONG = 'The browser action exceeds the maximum line size. This action was not sent.';

const writeReply = (output: Writable, reply: Result<string, string>): Promise<void> => new Promise((resolve, reject) => {
  output.write(`${JSON.stringify(reply)}\n`, (error) => { if (error) reject(error); else resolve(); });
});

/** The final newline commits an action. Wait for each reply to be written before taking another action. */
const exchange = async (input: Readable, output: Writable, act: Act, signal: AbortSignal): Promise<void> => {
  const split = lineSplitter();
  signal.throwIfAborted();
  for await (const chunk of input.setEncoding('utf8')) {
    const { lines, overflowed } = split(String(chunk));
    for (const line of lines) {
      if (line.length > HOST.lineChars) throw new Error(TOO_LONG);
      signal.throwIfAborted();
      const reply = await act(line, signal);
      signal.throwIfAborted();
      await withAbort(writeReply(output, reply), signal);
    }
    if (overflowed) throw new Error(TOO_LONG);
  }
  signal.throwIfAborted();
  if (split('\n').lines.length > 0) throw new Error('The last browser action was missing its newline. That action was not sent.');
};

/** A closed reader revokes even an action still awaiting its task. Normal input EOF drains complete lines. */
export const streamActions = async (input: Readable, output: Writable, act: Act, signal: AbortSignal): Promise<Result<void, string>> => {
  const gone = new AbortController();
  const active = AbortSignal.any([signal, gone.signal]);
  const stop = (): void => { gone.abort(new Error('The browser command stream closed.')); };
  const inputClosed = (): void => { if (!input.readableEnded) stop(); };
  input.once('close', inputClosed);
  input.once('error', stop);
  output.once('error', stop);
  output.once('close', stop);
  output.once('finish', stop);
  const detach = onAbort(active, () => { input.destroy(); });
  try {
    if (output.destroyed || output.writableEnded) stop();
    return mapErr(await tryCatch(() => exchange(input, output, act, active)), (error) => error.message);
  } finally {
    detach();
    input.off('close', inputClosed);
    input.off('error', stop);
    output.off('error', stop);
    output.off('close', stop);
    output.off('finish', stop);
  }
};
