// What a line is, read only from its exact shape: a slash command from the command table that takes all its words, or
// a `delegate:` filing. Everything else is the chat model's to read.
import type { TurnKind } from './events.js';
import { commandNamed, wordsTaken } from './commands.js';

export type Route = { readonly kind: TurnKind; readonly rule: string };

/** `delegate: …` is the composer's `+` typed out: file it, ask no model. `core/intent.ts` strips the prefix. */
const DELEGATE = /^delegate:\s*\S/iu;

/** Whether a line is a command: its first word names one in the table, and that command takes every word after it. */
export const isCommand = (line: string): boolean => {
  const [name = '', ...rest] = line.trim().split(/\s+/u);
  const spec = name.startsWith('/') ? commandNamed(name) : null;
  return spec !== null && rest.length <= wordsTaken(spec);
};

export const route = (input: string): Route => {
  const raw = input.trim();
  if (isCommand(raw)) return { kind: 'command', rule: 'slash' };
  if (DELEGATE.test(raw)) return { kind: 'task', rule: 'delegate-prefix' };
  return { kind: 'chat', rule: 'default' };
};
