// The line Briefy puts before an open Codex worker's commands: gone from what is shown, and only that line.
import type { ThreadEvent } from '@openai/codex-sdk';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { WorkerEvent } from './adapter.js';
import { workerEvents } from './codex-events.js';
import { codexCommands, type CodexCommands } from './codex-commands.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';

const REPORTED: ThreadEvent = { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'done' } };
/** What a turn that ran `commands`, each as Codex says it, shows. */
const shown = async (o: CodexCommands, commands: readonly string[]): Promise<readonly WorkerEvent[]> => {
  const turn = async function* (): AsyncGenerator<ThreadEvent> {
    for (const [n, command] of commands.entries()) {
      yield await Promise.resolve<ThreadEvent>({ type: 'item.started', item: { id: String(n), type: 'command_execution', command, aggregated_output: '', status: 'in_progress' } });
      yield { type: 'item.completed', item: { id: String(n), type: 'command_execution', command, aggregated_output: 'ok', exit_code: 0, status: 'completed' } };
    }
    yield REPORTED;
  };
  const events: WorkerEvent[] = [];
  for await (const e of workerEvents(o.asWritten(turn()))) events.push(e);
  return events;
};
const calls = (events: readonly WorkerEvent[]): readonly unknown[] => events.flatMap((e) => (e.type === 'tool' ? [e.input] : []));

describe('the commands of an open Codex worker', () => {
  const VALUE = 'a-value-nobody-keeps', open = codexCommands({ workerId: 'w1', terminal: terminalWith({ OPENAI_API_KEY: VALUE }) }), first = open.first ?? '';

  it('start with one line that reads a script of names, and holds no value', () => {
    expect(first).toMatch(/^\. \S+\n$/u);
    const script = readFileSync(first.slice(2).trimEnd(), 'utf8');
    expect([script.includes('OPENAI_API_KEY'), script.includes(VALUE)]).toEqual([true, false]);
  });

  it('are shown as the model wrote them, one that itself begins with a line like Briefy’s included', async () => {
    const similar = [`${first}ls`, `${first.trimEnd()}.bak\nls`, `. ./env.sh\nls`, 'ls'];
    const events = await shown(open, similar.map((command) => `/bin/zsh -c '${first}${command}'`));
    expect(calls(events)).toEqual(similar.map((command) => `/bin/zsh -c '${command}'`));
    expect(events.filter((e) => e.type === 'unmodeled')).toEqual([]);
  });

  it('say once that one run in PowerShell does not get the terminal’s own variables', async () => {
    const line = `/opt/pwsh -NoProfile -Command '${first}ls'`, events = await shown(open, [line, line]);
    expect(calls(events)).toEqual(Array.from({ length: 2 }, () => "/opt/pwsh -NoProfile -Command 'ls'"));
    expect(events.flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []))).toEqual([expect.stringContaining('not given to a command run in PowerShell')]);
  });

  it('are not given what Briefy sets for the CLI alone where no terminal’s environment is held', () => {
    const none = codexCommands({ workerId: 'w3', terminal: undefined, asYou: launchWith({ start: () => Promise.reject(new Error('nothing is started')) }) });
    expect(readFileSync((none.first ?? '').slice(2).trimEnd(), 'utf8')).toMatch(/^unset .*\bBRIEFY_OPENAI_TOKEN\b/mu);
    expect(none.said({})).toEqual([]);
  });

  it('are left as they come for a sandboxed one', async () => {
    const none = codexCommands({ workerId: 'w2', terminal: undefined }), line = `/bin/zsh -c '${first}ls'`;
    expect([none.first, none.said({}), calls(await shown(none, [line]))]).toEqual([undefined, [], [line]]);
  });
});
