// Which call ran last in a Kimi session, by the record Kimi keeps of it: one that Briefy's hook told nothing of shows that
// the hook is not loaded there any more.
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { recordOf } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { isThere } from './own-links.js';

/** A result that is no error: a call Kimi refuses before its hooks has a result too. */
const ran = z.object({ time: z.number(), event: z.object({ type: z.literal('tool.result'), toolCallId: z.string(), result: z.object({ isError: z.literal(false).optional() }) }) });
type Call = { readonly id: string; readonly at: number };
/** How much of a record that is already there is read: its last calls. */
const LAST_BYTES = 1_048_576;
const NEWLINE = 10;

type Follow = { offset: number | null; rest: Buffer };
/** The lines written since the last look, a line not yet whole left for the next. */
const newLines = async (path: string, follow: Follow): Promise<readonly string[]> => {
  const file = await open(path);
  try {
    const { size } = await file.stat(), from = follow.offset ?? Math.max(0, size - LAST_BYTES);
    if (size <= from) return [];
    const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(size - from), position: from });
    follow.offset = from + bytesRead;
    const all = Buffer.concat([follow.rest, buffer.subarray(0, bytesRead)]), end = all.lastIndexOf(NEWLINE) + 1;
    follow.rest = all.subarray(end);
    return all.subarray(0, end).toString('utf8').split('\n');
  } finally { await file.close(); }
};
const callIn = (line: string): Call | null => {
  const read = line.includes('"tool.result"') ? ran.safeParse(recordOf(line)) : null;
  return read?.success === true ? { id: read.data.event.toolCallId, at: read.data.time } : null;
};

const namesIn = async (folder: string): Promise<readonly string[]> => { const names = await tryCatch(() => readdir(folder)); return names.ok ? names.value : []; };
/** The folder of a session's agents, in the one of its project. */
const agentsOf = async (sessions: string, session: string): Promise<string | null> => {
  for (const project of await namesIn(sessions)) {
    const agents = join(sessions, project, session, 'agents');
    if (await isThere(agents)) return agents;
  }
  return null;
};

/** The id of the call that ran last since `since` in the session asked for, its subagents' too, or null. Kept between looks. */
export const lastRan = (sessions: string, since: number): ((session: string) => Promise<string | null>) => {
  const follows = new Map<string, Follow>(), found = new Map<string, string>();
  let last: Call = { id: '', at: since };
  const look = async (path: string): Promise<void> => {
    const follow = follows.get(path) ?? { offset: null, rest: Buffer.alloc(0) };
    follows.set(path, follow);
    const lines = await tryCatch(() => newLines(path, follow));
    for (const call of lines.ok ? lines.value.map(callIn) : []) if (call !== null && call.at >= last.at) last = call;
  };
  const agentsIn = async (session: string): Promise<string | null> => {
    const agents = found.get(session) ?? await agentsOf(sessions, session);
    if (agents !== null) found.set(session, agents);
    return agents;
  };
  return async (session) => {
    const agents = session === '' ? null : await agentsIn(session);
    if (agents !== null) for (const agent of await namesIn(agents)) await look(join(agents, agent, 'wire.jsonl'));
    return last.id === '' ? null : last.id;
  };
};
