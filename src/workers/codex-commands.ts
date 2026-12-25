// The commands of an open Codex worker, each with the variables of the terminal its work was typed in that its CLI is started
// without (`terminal-env.ts CliNames`), and none of what Briefy sets for that CLI alone. Codex takes no prefix for its commands, and its settings can set a variable only by a
// value on disk, so Briefy's call hook (`codex-hooks.ts`), once it lets a command run, puts one line before it that reads a
// script of names. The line is Briefy's, not the model's: it is taken off again before the call is shown or kept.
import type { ThreadEvent } from '@openai/codex-sdk';
import type { AppServer, Notice } from '../providers/codex-app.js';
import { list } from '../providers/command-actions.js';
import { isObject } from '../core/schema.js';
import type { SpawnOptions } from './adapter.js';
import type { Relayed } from './codex-events.js';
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
  /** The script that line reads. */
  readonly script?: string;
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

type Params = Notice['params'];
/** `item` with that line off its command, and off Codex's reading of it. */
const itemAsWritten = (item: Params, added: string): Params => {
  const plain = (at: Params): Params => (typeof at['command'] === 'string' ? { ...at, command: at['command'].replace(added, '') } : at);
  return { ...plain(item), ...(Array.isArray(item['commandActions']) ? { commandActions: list(item['commandActions']).map(plain) } : {}) };
};
/** An app-server whose notices and asks say each command as the model wrote it. */
export const serverAsWritten = (server: AppServer, added: string | undefined): AppServer => {
  if (added === undefined) return server;
  const written = (n: Notice): Notice => (isObject(n.params['item']) ? { ...n, params: { ...n.params, item: itemAsWritten(n.params['item'], added) } } : n);
  return {
    ...server,
    listen: (threadId, on) => server.listen(threadId, (n) => { on(written(n)); }),
    watch: (on) => server.watch((n) => { on(written(n)); }),
    asks: (threadId, on) => server.asks(threadId, (method, p) => on(method, itemAsWritten(p, added))),
  };
};

export const codexCommands = (o: Pick<SpawnOptions, 'terminal' | 'asYou' | 'workerId'>): CodexCommands => {
  const { terminal, workerId } = o, lines = openFirst(o, CODEX_NAMES);
  if (lines === undefined) return AS_THEY_COME;
  const script = scriptFile(`${workerId}-commands`);
  if (!ONE_WORD.test(script)) return { ...AS_THEY_COME, said: (env) => [...apartSaid(terminal, CODEX_NAMES, env, { back: false }), `${WITHOUT} its commands: Briefy’s home, ${script}, has a character a shell reads as its own`] };
  const first = `. ${writeScript(script, lines)}\n`;
  return { first, script, said: (env) => apartSaid(terminal, CODEX_NAMES, env), asWritten: shownAsWritten(first) };
};
