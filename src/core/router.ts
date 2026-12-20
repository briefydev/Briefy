// What a line is, read only from its exact shape: a slash command named in the command table, or a `delegate:`
// filing. Everything else is the chat model's to read.
import type { TurnKind } from './events.js';
import { commandNamed, meantCommand } from './commands.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;

/** Whether a line is a command: its first word names one in the table, or a cut name or a typo of one, which
 *  `noSuchCommand` answers. Words after a command that takes none are about something else: `/export endpoint returns 500`. */
const isCommand = (line: string): boolean => {
  const [name = '', ...rest] = line.trim().split(/\s+/u);
  if (!name.startsWith('/')) return false;
  const spec = commandNamed(name);
  return spec === null ? meantCommand(name) : spec.args !== '' || rest.length === 0;
};

export const route = (input: string): Route => {
  const raw = input.trim();
  if (isCommand(raw)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  return { kind: 'chat', rule: 'default' };
};
