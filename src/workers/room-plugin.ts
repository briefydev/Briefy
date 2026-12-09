// The hooks channel of a CLI whose hooks are code it loads into itself — a plugin (OpenCode and its fork Kilo) or an
// extension (Pi) — rather than commands it runs (rooms P3, task row 19). The module the room writes for it opens with
// this: each event written whole into the room's facts folder, named by the room's event as a hook command's request is
// (`hooks.ts roomHookCommand`), and the answer waited on for as long as a hook command would wait — read, as a hook
// command reads it, where the jail cannot write, and only for the request it wrote (task row 116). What follows it is
// each CLI's own: which of its events is which of the room's, and how a refused call is refused.
import { PTY } from '../core/budgets.js';
import { answersOf, HELD, JUDGED } from './hooks.js';

const MS_PER_S = 1000;
const POLL_MS = 10;

/** The opening of the module a room writes for its CLI: `tell(event, body)`, the room's answer as text — for a tool call
 *  the room's refusal (`HELD`) where its request was changed, taken or not answered in time, '' for any other event — and
 *  `refusal(answer)`, the reason a never-rule refused the call, or null. */
export const pluginTell = (facts: string): string => `// Written by Briefy for this room: its events, told to the room.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const FACTS = ${JSON.stringify(facts)};
const ANSWERS = ${JSON.stringify(answersOf(facts))};
const WAIT_MS = ${String(PTY.roomHookS * MS_PER_S)};
let n = 0;
const held = (event) => {
  if (event !== 'PreToolUse') return '';
  try {
    return readFileSync(join(ANSWERS, ${JSON.stringify(HELD)}), 'utf8');
  } catch {
    return JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'briefy held this call back' } });
  }
};
const tell = async (event, body) => {
  n += 1;
  const name = event + '.' + process.pid + '-' + Date.now() + '-' + n;
  const stem = join(FACTS, name);
  const asked = JSON.stringify({ hook_event_name: event, ...body });
  writeFileSync(stem + '.tmp', asked);
  renameSync(stem + '.tmp', stem + '.req');
  const answered = join(ANSWERS, name);
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    if (existsSync(answered + '.ans')) {
      const answer = readFileSync(answered + '.ans', 'utf8');
      const judged = readFileSync(answered + ${JSON.stringify(JUDGED)}, 'utf8');
      rmSync(stem + '.req', { force: true });
      return judged === asked ? answer : held(event);
    }
    if (!existsSync(stem + '.req')) return held(event);
    await new Promise((resolve) => setTimeout(resolve, ${String(POLL_MS)}));
  }
  rmSync(stem + '.req', { force: true });
  return held(event);
};
const refusal = (answer) => {
  const said = answer === '' ? null : JSON.parse(answer).hookSpecificOutput;
  return said?.permissionDecision === 'deny' ? said.permissionDecisionReason || 'refused by a rule of yours' : null;
};
`;
