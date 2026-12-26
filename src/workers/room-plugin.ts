// The hooks channel of a CLI whose hooks are code it loads into itself — a plugin (OpenCode and its fork Kilo) or an
// extension (Pi) — rather than commands it runs (rooms P3, task row 19). The module the room writes for it opens with
// this: each event written whole into the room's facts folder, named by the room's event as a hook command's request is
// (`hooks.ts roomHookCommand`), and the answer waited on for as long as a hook command would wait — read, as a hook
// command reads it, where the jail cannot write, and only for the request it wrote (task row 116). What follows it is
// each CLI's own: which of its events is which of the room's, and how a refused call is refused.
import { PTY } from '../core/budgets.js';
import { answersOf, ASKED, HELD, JUDGED, QUIET_S, roomWaitFor, UNTAKEN, type RoomAsks } from './hooks.js';

/** Which process is the CLI of the tab, for the commands it starts. */
const TAB_CLI = 'BRIEFY_TAB_CLI';
const MS_PER_S = 1000;
const POLL_MS = 10;
/** After this long it looks less often. */
const QUICK_MS = 1000;
const SLOW_MS = 250;

/** The opening of the module a room writes for its CLI: `tell(event, body)`, the room's answer as text — for a tool call
 *  the room's refusal (`HELD`) where its request was changed, taken or not answered in time, '' for any other event — and
 *  `refusal(answer)`, the reason a never-rule refused the call, or null.
 *
 *  `reads`, for a session with no sandbox: a call waits a short time for a sign that Briefy has taken it, and with one for as
 *  long as a question may take. With no sign, or no answer by then, it is refused. `stopped(session)` ends the waits of a
 *  session whose turn is over, which takes their cards down. */
export const pluginTell = (facts: string, { reads }: Pick<RoomAsks, 'reads'> = {}): string => `// Written by Briefy for this room: its events, told to the room.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const FACTS = ${JSON.stringify(facts)};
const ANSWERS = ${JSON.stringify(answersOf(facts))};
const WAIT_MS = ${String(PTY.roomHookS * MS_PER_S)};
const CARDS = ${JSON.stringify(reads === undefined ? null : { quietMs: QUIET_S * MS_PER_S, askMs: roomWaitFor('PreToolUse', { reads }) * MS_PER_S, ...UNTAKEN })};
// A CLI that a command of the tab starts loads this module too. Its calls are asked about as the tab's are, and say so;
// its other events are not the tab's.
if (!(process.env.${TAB_CLI} ?? '').startsWith(FACTS + ':')) process.env.${TAB_CLI} = FACTS + ':' + process.pid;
const tabs = process.env.${TAB_CLI} === FACTS + ':' + process.pid;
let n = 0;
const deny = (why) => JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: why } });
const waits = new Map();
const stopped = (session) => {
  for (const [stem, of] of waits) if (of === session) rmSync(stem + '.req', { force: true });
};
const held = (event, why) => {
  if (event !== 'PreToolUse') return '';
  if (why !== undefined) return deny(why);
  try {
    return readFileSync(join(ANSWERS, ${JSON.stringify(HELD)}), 'utf8');
  } catch {
    return deny('briefy held this call back');
  }
};
const tell = async (event, body) => {
  if (!tabs && event !== 'PreToolUse') return '';
  n += 1;
  const name = event + '.' + process.pid + '-' + Date.now() + '-' + n;
  const stem = join(FACTS, name);
  const asked = JSON.stringify({ hook_event_name: event, ...body, ...(tabs ? {} : { nested: true }) });
  writeFileSync(stem + '.tmp', asked);
  renameSync(stem + '.tmp', stem + '.req');
  const answered = join(ANSWERS, name);
  const cards = event === 'PreToolUse' ? CARDS : null, began = Date.now();
  let until = began + (cards === null ? WAIT_MS : cards.quietMs), taken = false;
  const over = (answer) => {
    waits.delete(stem);
    return answer;
  };
  waits.set(stem, body.session_id);
  while (Date.now() < until) {
    if (existsSync(answered + '.ans')) {
      const answer = readFileSync(answered + '.ans', 'utf8');
      const judged = readFileSync(answered + ${JSON.stringify(JUDGED)}, 'utf8');
      rmSync(stem + '.req', { force: true });
      return over(judged === asked ? answer : held(event, cards?.unread));
    }
    if (cards !== null && !taken && existsSync(answered + ${JSON.stringify(ASKED)})) {
      taken = true;
      until = began + cards.askMs;
    }
    if (!existsSync(stem + '.req')) return over(held(event, cards?.unread));
    await new Promise((resolve) => setTimeout(resolve, Date.now() - began < ${String(QUICK_MS)} ? ${String(POLL_MS)} : ${String(SLOW_MS)}));
  }
  rmSync(stem + '.req', { force: true });
  return over(held(event, taken ? cards?.unanswered : cards?.silent));
};
const refusal = (answer) => {
  const said = answer === '' ? null : JSON.parse(answer).hookSpecificOutput;
  return said?.permissionDecision === 'deny' ? said.permissionDecisionReason || 'refused by Briefy' : null;
};
`;
