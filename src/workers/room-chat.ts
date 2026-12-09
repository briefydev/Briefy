// **A switch is the same chat** (task row 122; the owner, 2026-10-10, on #N gone from Claude Code to Codex: "cant we just
// switch model instantly in the same chat ? i as a developer am not liking this visual"). A CLI draws the chat its own
// session file holds and sends it to its model as history, whoever wrote the file. So a room carried to Claude Code or
// Codex opens on a session Briefy writes in that CLI's own shape — your asks and the answers they got, from the room's
// turn ledger — taken up with the CLI's own resume: the chat goes on in the new CLI, with nothing pasted into it.
//
// Proven on this machine, 2026-10-10, each against a stand-in API that kept what it was sent: Codex 0.160.0's
// `codex resume` and Claude Code 2.1.296's `--resume` drew the turns as their own and sent them as the model's history.
// Claude Code says it when an answer names a model it does not run — "Session model gpt-6.1-sol could not be restored" —
// so no answer here names one. Only words cross: the work itself is the checkout, which the room's word says
// (`room-home.ts roomWord`).
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { RoomChat } from './adapter.js';
import { writeMade } from './room-home.js';

/** One line of a session file, each a JSON object. */
const jsonl = (rows: readonly object[]): string => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** A time as the CLIs stamp their rows. */
const stamp = (at: number): string => new Date(at).toISOString();

/** Two digits, as a date in a file name has them. */
const DIGITS = 2;
const two = (n: number): string => String(n).padStart(DIGITS, '0');

/** Where Codex keeps a session it began at `at` (0.160.0): `sessions/YYYY/MM/DD/rollout-YYYY-MM-DDThh-mm-ss-<id>.jsonl`,
 *  in local time — what `codex-room.ts sessionFile` looks a session up by. */
const rolloutPath = (home: string, session: string, at: number): string => {
  const d = new Date(at);
  const [y, m, day] = [String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate())];
  return join(home, 'sessions', y, m, day, `rollout-${y}-${m}-${day}T${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}-${session}.jsonl`);
};

/** **The chat as a Codex session** (0.160.0): its head, then each turn as Codex records one — the ask and the answer both
 *  as the model's input (`response_item`) and as what the screen draws (`item_completed`). The head's `history_mode` is
 *  what has the screen draw them at all: without it, measured, the session opened empty and sent the turns all the same.
 *  No turn names a model, so the session runs on the one the room chose (`codex-room.ts lastTurn` finds none). Its path. */
export const codexChat = (o: { readonly home: string; readonly session: string; readonly cwd: string; readonly version: string; readonly chat: RoomChat; readonly at: number }): string => {
  const rows: object[] = [];
  const put = (type: string, payload: object): void => {
    rows.push({ timestamp: stamp(o.at), ordinal: rows.length, type, payload });
  };
  put('session_meta', { session_id: o.session, id: o.session, timestamp: stamp(o.at), cwd: o.cwd, originator: 'codex-tui', cli_version: o.version, source: 'cli', history_mode: 'paginated' });
  for (const t of o.chat) {
    const turn = randomUUID();
    const item = (body: object): void => {
      put('event_msg', { type: 'item_completed', thread_id: o.session, turn_id: turn, item: { id: randomUUID(), ...body } });
    };
    put('event_msg', { type: 'task_started', turn_id: turn });
    put('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: t.asked }] });
    item({ type: 'UserMessage', content: [{ type: 'text', text: t.asked, text_elements: [] }] });
    if (t.said !== '') {
      item({ type: 'AgentMessage', content: [{ type: 'Text', text: t.said }], phase: 'final_answer' });
      put('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t.said }] });
    }
    put('event_msg', { type: 'task_complete', turn_id: turn, last_agent_message: t.said });
  }
  const file = rolloutPath(o.home, o.session, o.at);
  writeMade(file, jsonl(rows));
  return file;
};

/** **The chat as a Claude Code session** (2.1.296), at `file`: each ask and each answer a row, each row's parent the one
 *  before — the chain `--resume` reads back. */
export const claudeChat = (o: { readonly file: string; readonly session: string; readonly cwd: string; readonly version: string; readonly chat: RoomChat; readonly at: number }): void => {
  const rows: object[] = [];
  let parent: string | null = null;
  const put = (type: 'user' | 'assistant', message: object): void => {
    const uuid = randomUUID();
    rows.push({ parentUuid: parent, isSidechain: false, type, message, uuid, timestamp: stamp(o.at), userType: 'external', entrypoint: 'cli', cwd: o.cwd, sessionId: o.session, version: o.version });
    parent = uuid;
  };
  for (const t of o.chat) {
    put('user', { role: 'user', content: t.asked });
    if (t.said !== '') put('assistant', { id: `msg_${randomUUID().replaceAll('-', '')}`, type: 'message', role: 'assistant', content: [{ type: 'text', text: t.said }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } });
  }
  writeMade(o.file, jsonl(rows));
};
