// What a line is, read only from its exact shape: a slash command named in the command table, or a `delegate:`
// filing. Everything else is the chat model's to read.
import type { TurnKind } from './events.js';
import { commandNamed, wasCut } from './commands.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;

/** Whether a line is a command: its first word is exactly a name in the table, or a cut name, which `noSuchCommand`
 *  answers. A near miss is chat. More words than the command reads are about something else: `/export endpoint returns
 *  500`, `/kill 3 processes still hang after tests`. */
const isCommand = (line: string): boolean => {
  const [name = '', ...rest] = line.trim().split(/\s+/u);
  if (!name.startsWith('/')) return false;
  const spec = commandNamed(name), most = spec?.args === '' ? 0 : spec?.most;
  return spec === null ? wasCut(name) : most === undefined || rest.length <= most;
};

export const route = (input: string): Route => {
  const raw = input.trim();
  if (isCommand(raw)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  return { kind: 'chat', rule: 'default' };
};
