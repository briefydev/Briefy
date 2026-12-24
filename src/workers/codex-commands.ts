// The commands of an open Codex worker, each with the variables of the terminal its work was typed in that its CLI is started
// without (`terminal-env.ts CliNames`), and none of what Briefy sets for that CLI alone. Codex takes no prefix for its commands, and its settings can set a variable only by a
// value on disk, so Briefy's call hook (`codex-hooks.ts`), once it lets a command run, puts one line before it that reads a
// script of names. The line is Briefy's, not the model's: it is taken off again before the call is shown or kept.
import type { ThreadEvent } from '@openai/codex-sdk';
import type { SpawnOptions } from './adapter.js';
import type { Relayed } from './codex.js';
import { scriptFile, writeScript } from './jail-prefix.js';
import { CODEX_NAMES } from './openai-plan.js';
import { setupRow } from './setup-said.js';
import { apartSaid, openFirst } from './terminal-env.js';

/** A path every shell takes as one word as it is, and Codex quotes in one way as it says a command. */
const ONE_WORD = /^[\w./@%+=:,\-\u{80}-\u{10ffff}]+$/u;
/** How Codex says a command of sh, bash or zsh, up to the command itself; PowerShell's reads otherwise. */
const IN_SH = /^\S+ -l?c ['"]$/u;
const WITHOUT = 'the login, address and proxy variables of the terminal this task was typed in are not given to';

export type CodexCommands = {
  /** The line before each command; undefined where there is none. */
  readonly first: string | undefined;
  /** What the first turn says of them, of a CLI started with `env`. */
  readonly said: (env: Readonly<Record<string, string>>) => readonly string[];
  /** A turn's events, each command as the model wrote it. */
  readonly asWritten: (events: AsyncIterable<ThreadEvent | Relayed>) => AsyncIterable<ThreadEvent | Relayed>;
};

const AS_THEY_COME: CodexCommands = { first: undefined, said: () => [], asWritten: (events) => events };

/** Codex runs a command in zsh, bash or sh whatever the login shell is, but for PowerShell, where that is the login shell or
 *  the model names it: there the line runs the script by itself, which changes nothing, and the row says so once. */
const shownAsWritten = (added: string): CodexCommands['asWritten'] => {
  let told = false;
  return async function* asWritten(events) {
    for await (const ev of events) {
      if (!('item' in ev) || ev.item.type !== 'command_execution') { yield ev; continue; }
      // Every command has the line, so the first is Briefy's: before it is only how Codex starts the shell.
      const { command } = ev.item, at = command.indexOf(added);
      if (at < 0) { yield ev; continue; }
      if (!told && !IN_SH.test(command.slice(0, at))) {
        told = true;
        yield { type: 'relayed', events: [setupRow([`${WITHOUT} a command run in PowerShell`])] };
      }
      yield { ...ev, item: { ...ev.item, command: `${command.slice(0, at)}${command.slice(at + added.length)}` } };
    }
  };
};

export const codexCommands = (o: Pick<SpawnOptions, 'terminal' | 'asYou' | 'workerId'>): CodexCommands => {
  const { terminal, workerId } = o, lines = openFirst(o, CODEX_NAMES);
  if (lines === undefined) return AS_THEY_COME;
  const script = scriptFile(`${workerId}-commands`);
  if (!ONE_WORD.test(script)) return { ...AS_THEY_COME, said: (env) => [...apartSaid(terminal, CODEX_NAMES, env, { back: false }), `${WITHOUT} its commands: Briefy’s home, ${script}, has a character a shell reads as its own`] };
  const first = `. ${writeScript(script, lines)}\n`;
  return { first, said: (env) => apartSaid(terminal, CODEX_NAMES, env), asWritten: shownAsWritten(first) };
};
