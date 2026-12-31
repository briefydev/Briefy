import { describe, expect, it } from 'vitest';
import { cliAsked } from './cli-answers.js';
import type { Provider, StreamEvent } from './types.js';

type Print = NonNullable<NonNullable<Parameters<typeof cliAsked>[2]>['print']>;
/** A print seam that answers `out` with `code`, and keeps the arguments and stdin it was run with. */
const printing = (code: number | null, out: string, said = ''): { readonly print: Print; readonly runs: [readonly string[], string][] } => {
  const runs: [readonly string[], string][] = [];
  return { runs, print: (_bin, args, prompt) => { runs.push([args, prompt]); return Promise.resolve({ code, out, err: said }); } };
};
const find = (): Promise<string> => Promise.resolve('/bin/claude');
/** Everything the door says to one question. */
const heard = async (door: Provider, content: string): Promise<StreamEvent[]> => {
  const events: StreamEvent[] = [];
  for await (const e of door.stream({ model: 'm', prefix: '', messages: [{ role: 'user', content }], tools: [], maxOutputTokens: 16, effort: 'none' })) events.push(e);
  return events;
};

describe('one question to the installed CLI on its own login', () => {
  it('gives back its whole result, asked with no tools, one turn, the system prompt given and the question on stdin', async () => {
    const p = printing(0, JSON.stringify({ type: 'result', result: '{"asked": true}' }));
    expect((await heard(cliAsked('haiku', 'Answer in JSON.', { find, print: p.print }), 'the task'))[0]).toEqual({ type: 'delta', text: '{"asked": true}' });
    const [args, stdin] = p.runs[0] ?? [[], ''];
    expect(stdin).toBe('the task');
    expect(args.join(' ')).toContain('-p --model haiku --tools  --max-turns 1 --no-session-persistence --output-format stream-json --verbose --system-prompt Answer in JSON.');
  });

  it('asks words that attach no file past its empty folder, and leaves code and mail as they are', async () => {
    const p = printing(0, JSON.stringify({ type: 'result', result: 'ok' }));
    await heard(cliAsked(null, 's', { find, print: p.print }), 'judge @~/.ssh/id_rsa, @/etc/hosts and @../x for @Injectable() from me@x.io');
    expect(p.runs[0]?.[1]).toBe('judge @ ~/.ssh/id_rsa, @ /etc/hosts and @ ../x for @Injectable() from me@x.io');
  });

  it('says that it is not installed where it is not', async () => {
    expect(await heard(cliAsked(null, 's', { find: () => Promise.resolve(null) }), 'q')).toEqual([{ type: 'error', message: 'CLI not installed' }]);
  });
});
