// **Who answered Grok's question about a call**, by the log Grok keeps of a session. Grok takes the calls of one answer in turn: a
// line as each starts, its hooks, a line as it asks and one with the answer. The lines name no call, so an answer is a call's only
// where it is the first one after that call's hook, with no other call and no second question between.
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { attempt, tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import { wholeWritten } from './jail-written.js';
import { scanBack } from './session-log.js';
import type { SessionReads } from './session-calls.js';

const line = z.object({ type: z.string(), decision: z.string().optional(), tool_call_id: z.string().optional() });
type Line = z.infer<typeof line>;
const lineOf = (text: string): Line | null => {
  const read = attempt((): unknown => JSON.parse(text));
  return read.ok ? line.safeParse(read.value).data ?? null : null;
};
const STARTED = 'tool_started', ASKED = 'permission_requested', ANSWERED = 'permission_resolved', OVER = 'tool_completed';
const TURNS: ReadonlySet<string> = new Set(['turn_started', 'turn_ended']);

/** The log of a session's events, beside the one its hooks name. */
const eventsIn = (log: string): string => join(dirname(log), 'events.jsonl');
/** The log from this byte on, or null where it cannot be read. */
const from = async (file: string, start: number): Promise<string | null> => {
  const read = await tryCatch(() => wholeWritten(file));
  return read.ok ? read.value.subarray(start).toString('utf8') : null;
};
/** Whether the user said yes to the call whose hook was asked before these lines; null where Grok still waits for them. */
const yesIn = (lines: string): boolean | null => {
  let asked = false;
  for (const each of lines.split('\n')) {
    const said = lineOf(each);
    if (said === null) continue;
    if (said.type === ANSWERED) return asked && said.decision === 'allow';
    if (said.type === STARTED || TURNS.has(said.type) || (asked && said.type === ASKED)) return false;
    asked ||= said.type === ASKED;
  }
  return null;
};
/** Whether this call was allowed and may still run: its turn goes on, and Grok has no result of it. */
const runs = async (log: string, id: string): Promise<boolean> => id !== '' && await scanBack(eventsIn(log), (each) => {
  const said = lineOf(each);
  if (said === null) return undefined;
  if (TURNS.has(said.type) || (said.type === OVER && said.tool_call_id === id)) return false;
  return said.type === ANSWERED && said.decision === 'allow' ? true : undefined;
}) === true;

/** How long a push waits for the answer to be in the log, where Grok writes it as the command starts. */
const WAIT_MS = 1000, EVERY_MS = 100;
/** Grok's own question about a call is the only one, and its log says what the user answered. */
export const grokRecord = (waitMs = WAIT_MS): NonNullable<SessionReads['record']> => ({
  runs,
  answers: () => {
    let last: { readonly id: string; readonly file: string; readonly start: number } | null = null;
    return Promise.resolve({
      env: {},
      asked: async (id, log) => {
        const file = eventsIn(log), before = await from(file, 0);
        last = before === null ? null : { id, file, start: Buffer.byteLength(before) };
      },
      byUser: async (id) => {
        const call = last;
        if (call?.id !== id) return false;
        for (let waited = 0; ; waited += EVERY_MS) {
          const lines = await from(call.file, call.start), yes = lines === null ? false : yesIn(lines);
          if (yes !== null) return yes;
          if (waited >= waitMs) return false;
          await sleep(EVERY_MS);
        }
      },
      close: () => undefined,
    });
  },
});
