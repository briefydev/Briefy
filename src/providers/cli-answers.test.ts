import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { cliAnswers, cliSaid } from './cli-answers.js';

type Print = NonNullable<NonNullable<Parameters<typeof cliSaid>[3]>['print']>;
/** A print seam that answers `out` with `code`, and keeps the arguments and stdin it was run with. */
const printing = (code: number | null, out: string, said = ''): { readonly print: Print; readonly runs: [readonly string[], string][] } => {
  const runs: [readonly string[], string][] = [];
  return { runs, print: (_bin, args, prompt) => { runs.push([args, prompt]); return Promise.resolve({ code, out, err: said }); } };
};
const find = (): Promise<string> => Promise.resolve('/bin/claude');

describe('one question to the installed CLI on its own login', () => {
  it('gives back its whole result, asked with no tools, one turn, the system prompt given and the question on stdin', async () => {
    const p = printing(0, JSON.stringify({ result: '{"asked": true}' }));
    expect(await cliSaid('haiku', { system: 'Answer in JSON.', prompt: 'the task' }, 1000, { find, print: p.print })).toEqual(ok('{"asked": true}'));
    const [args, stdin] = p.runs[0] ?? [[], ''];
    expect(stdin).toBe('the task');
    expect(args.join(' ')).toContain('-p --model haiku --tools  --max-turns 1 --no-session-persistence --output-format json --system-prompt Answer in JSON.');
  });

  it('says what the CLI said where it failed, and that it is not installed where it is not', async () => {
    const out = JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' });
    expect(await cliSaid(null, { system: 's', prompt: 'q' }, 1000, { find, print: printing(1, out).print })).toEqual(err('Not logged in · Please run /login'));
    expect(await cliSaid(null, { system: 's', prompt: 'q' }, 1000, { find: () => Promise.resolve(null) })).toEqual(err('CLI not installed'));
    expect((await cliAnswers(null, 1000, { find, print: printing(0, JSON.stringify({ result: 'ok' })).print })).ok).toBe(true);
  });
});
