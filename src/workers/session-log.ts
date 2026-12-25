// The vendor's own session log as the second source of facts (M17 17.2, plan.md 7.8 D3): a CLI on a terminal
// tells nobody its tokens, but it writes every assistant message — model, usage, text — to a JSONL file under
// its config directory, and the SessionStart hook names that file. This follows it as it grows: the context
// gauge moves from the usage, the row's model from the record, the worker's words from the text blocks. Tool
// calls are the hooks' to report; here they would be a second copy.
import type { FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { recordOf } from '../core/schema.js';
import { vendorUsage, type Usage } from '../providers/types.js';
import { lastWritten, openWritten } from './jail-written.js';

const usageSchema = z.object({ input_tokens: z.number().default(0), output_tokens: z.number().default(0), cache_read_input_tokens: z.number().default(0), cache_creation_input_tokens: z.number().default(0) });
const assistantSchema = z.object({
  type: z.literal('assistant'),
  /** One line per content block of one message, all carrying that message's usage: the id that says which. */
  requestId: z.string().default(''),
  /** A subagent's turn: its usage is spent, but it is not the main thread's context. */
  isSidechain: z.boolean().default(false),
  /** The effort the turn ran at, where the CLI writes one (the first CLI, from 2.1.286 at least). */
  effort: z.string().default(''),
  message: z.object({ model: z.string().default(''), usage: usageSchema.prefault({}), content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]) }),
});

export type LogRecord = { readonly requestId: string; readonly model: string; readonly usage: Usage; /** What the request carried: input plus everything cached — the window's fill. */ readonly contextTokens: number; readonly text: string; readonly main: boolean; /** '' where the CLI writes none. */ readonly effort: string };

/** One line of the log as a record, or null for every line that is not an assistant message. */
export const parseAssistant = (line: string): LogRecord | null => {
  const json = recordOf(line);
  const parsed = json === null ? null : assistantSchema.safeParse(json);
  if (parsed?.success !== true) return null;
  const u = parsed.data.message.usage;
  return {
    requestId: parsed.data.requestId,
    model: parsed.data.message.model,
    ...vendorUsage(u),
    text: parsed.data.message.content.flatMap((b) => (b.type === 'text' && b.text !== undefined ? [b.text] : [])).join('\n'),
    main: !parsed.data.isSidechain,
    effort: parsed.data.effort,
  };
};

export type LogTail = { /** Flush landed prose before a tool or stop, without waiting for the poll or blocking the loop. */ readonly readNow: () => Promise<void>; readonly close: () => Promise<void> };

/** The newest line near the end of a log that `pick` makes something of, or undefined: a resume reads what the session
 *  last ran on from here, the whole log never. */
export const lastOf = <T>(path: string, pick: (line: string) => T | undefined): T | undefined => {
  const bytes = lastWritten(path, PTY.effortTailBytes);
  for (const line of bytes === null ? [] : bytes.toString('utf8').split('\n').reverse()) {
    const found = pick(line);
    if (found !== undefined) return found;
  }
  return undefined;
};

/** Walk complete records backwards in bounded async reads, stopping as soon as the caller has its turn.
 * A turn's start may be arbitrarily far from its final counter. Keep byte fragments until a newline so a
 * chunk boundary cannot split a UTF-8 character or a JSON record. */
const READ_BYTES = 65_536;
const NEWLINE = 10;
const previousLines = <T>(buffer: Buffer, parts: Buffer[], pick: (line: string) => T | undefined): { readonly found: T | undefined; readonly parts: Buffer[] } => {
  let end = buffer.length;
  for (let at = buffer.lastIndexOf(NEWLINE, end - 1); at >= 0; at = at === 0 ? -1 : buffer.lastIndexOf(NEWLINE, at - 1)) {
    const found = pick(Buffer.concat([buffer.subarray(at + 1, end), ...parts]).toString('utf8'));
    if (found !== undefined) return { found, parts: [] };
    parts = []; end = at;
  }
  return { found: undefined, parts: [buffer.subarray(0, end), ...parts] };
};
export const scanBack = async <T>(path: string, pick: (line: string) => T | undefined): Promise<T | undefined> => {
  const scanned = await tryCatch(async () => {
    const file = await openWritten(path);
    try {
      let position = (await file.stat()).size;
      let parts: Buffer[] = [];
      while (position > 0) {
        const length = Math.min(position, READ_BYTES);
        position -= length;
        const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(length), position });
        if (bytesRead !== length) return undefined;
        const prior = previousLines(buffer, parts, pick);
        if (prior.found !== undefined) return prior.found;
        parts = prior.parts;
      }
      return pick(Buffer.concat(parts).toString('utf8'));
    } finally { await file.close(); }
  });
  return scanned.ok ? scanned.value : undefined;
};

/** What the CLI writes as a tool call it was allowed to make starts, before the call does anything. */
const startedSchema = z.object({ type: z.literal('call-started'), toolUseId: z.string() });
const resultsSchema = z.object({ message: z.object({ content: z.array(z.object({ tool_use_id: z.string().optional() })) }) });
/** Whether the log's last word of this tool call is that it was allowed and started, by whatever allowed it. A call whose
 *  prompt is still up has no such record, and one that was refused or is over has a result. The record may be written before
 *  the call's own. */
export const callRuns = async (path: string, id: string): Promise<boolean> => id !== '' && await scanBack(path, (line) => {
  const record = line.includes(id) ? recordOf(line) : null, started = startedSchema.safeParse(record), read = resultsSchema.safeParse(record);
  if (started.success && started.data.toolUseId === id) return true;
  return read.success && read.data.message.content.some((b) => b.tool_use_id === id) ? false : undefined;
}) === true;

/** **The effort the session last ran at**, from the end of its log, or undefined (task row 27, measured 2026-10-01 on
 *  2.1.286): `--resume` brings a session's model back but not its effort — a room begun at `--effort low` crashed,
 *  came back with none, and its next turn ran at `medium`. What the log's last main-thread turn says is what the
 *  session was on, a `/effort` typed inside it included, so a resume passes that, never the form's first choice. */
export const lastEffort = (path: string): string | undefined =>
  lastOf(path, (line) => {
    const record = parseAssistant(line);
    return record?.main === true && record.effort !== '' ? record.effort : undefined;
  });

/** **What the session's last turn ran on** — the model and the effort its last main-thread record names — or nothing:
 *  read at each turn's end, so a room's row says the model its CLI is on, `/model` and `/effort` typed inside it
 *  included (`room-chosen.ts`). */
export const lastChosen = (path: string): { readonly model?: string; readonly effort?: string } =>
  lastOf(path, (line) => {
    const record = parseAssistant(line);
    return record?.main === true && record.model !== '' ? { model: record.model, ...(record.effort === '' ? {} : { effort: record.effort }) } : undefined;
  }) ?? {};

/** Follows the log from its start, one assistant record at a time, until closed. Bytes are counted as bytes:
 *  a poll landing inside a multi-byte character keeps its head for the next one (R20 review — a decoded length
 *  mis-advanced the offset and corrupted the line). */
export const tailLog = (path: string, onRecord: (r: LogRecord) => void): LogTail => {
  let offset = 0;
  let partial = '';
  let file: FileHandle | undefined;
  let pending = Promise.resolve();
  let closed = false;
  const decoder = new StringDecoder('utf8');
  const poll = async (): Promise<void> => {
    if (closed) return;
    const bytes = await tryCatch(async () => {
      file ??= await openWritten(path);
      const size = (await file.stat()).size;
      if (size <= offset) return null;
      const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(size - offset), position: offset });
      return buffer.subarray(0, bytesRead);
    });
    if (!bytes.ok || bytes.value === null) return;
    offset += bytes.value.length;
    const text = decoder.write(bytes.value);
    const lines = (partial + text).split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) {
      const record = parseAssistant(line);
      if (record !== null) onRecord(record);
    }
  };
  // A hook and the existing poll may flush together: advance the byte cursor only once for either.
  const readNow = (): Promise<void> => (pending = pending.then(poll));
  const timer = setInterval(() => { void readNow(); }, PTY.logPollMs);
  timer.unref();
  return {
    readNow,
    close: async () => {
      clearInterval(timer);
      await readNow();
      closed = true;
      await file?.close();
    },
  };
};
