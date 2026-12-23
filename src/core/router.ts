// What a line is, read only from its exact shape: a slash command named in the command table whose words fit what that
// command takes, or a `delegate:` filing. Everything else is the chat model's to read.
import type { TurnKind } from './events.js';
import { commandNamed, formOf, keptSaid, NOBODY, wasCut, type Known } from './commands.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;

/** Whether a line names a command and reads as something else: `/export endpoint returns 500`, `/tell me why it fails`,
 *  `/publish the release notes`. No client opens a screen on one, and the daemon hands it to the chat. */
export const misfit = (line: string, known: Known = NOBODY): boolean => {
  const [name = '', ...rest] = line.trim().split(/\s+/u);
  const spec = commandNamed(name);
  return spec !== null && formOf(spec, rest, known) === null;
};

/** Whether a line is a command: its first word is exactly a name in the table and its words fit that command, or it is
 *  a cut name or one of the CLI's a chat keeps back, which `noSuchCommand` answers. A near miss is chat. */
const isCommand = (line: string, known: Known): boolean => {
  const [name = ''] = line.trim().split(/\s+/u);
  if (!name.startsWith('/')) return false;
  return commandNamed(name) === null ? wasCut(name) || keptSaid(line) !== null : !misfit(line, known);
};

/** `known`: the workers' names on the board, which stand where a command takes a task. */
export const route = (input: string, known: Known = NOBODY): Route => {
  const raw = input.trim();
  if (isCommand(raw, known)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  return { kind: 'chat', rule: 'default' };
};
