// The chat judge's door on the person's own installed CLI (`cli-judge.ts`): one print call, no tools, one turn, nothing
// kept, the prompt on stdin, the verdict read off its structured output. The spawn is scripted; no CLI runs.
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { cliJudge, judgeArgs, type Printed } from './cli-judge.js';

const PROMPT = 'the owner asked for: convert report.docx to pdf\nthe call about to run: soffice --convert-to pdf report.docx';
const said = (verdict: unknown, extra: Record<string, unknown> = {}): Printed => ({ code: 0, err: '', out: JSON.stringify({ is_error: false, structured_output: verdict, duration_ms: 2933, usage: { input_tokens: 2, output_tokens: 280, cache_read_input_tokens: 0, cache_creation_input_tokens: 4997 }, ...extra }) });

/** A door whose spawn answers each call with the next of `answers`, every call's argv and stdin kept. */
const door = (answers: readonly Printed[], version = '2.1.332') => {
  const calls: { readonly args: readonly string[]; readonly stdin: string }[] = [];
  const judge = cliJudge({ find: () => Promise.resolve('/bin/cli'), version: () => Promise.resolve(ok(version)), print: (_bin, args, stdin) => { calls.push({ args, stdin }); return Promise.resolve(answers[calls.length - 1] ?? { code: null, out: '', err: 'killed' }); } });
  return { judge, calls };
};

describe('the judge on the installed CLI', () => {
  it('asks once with no tools, one turn and nothing kept, the prompt on stdin only, and reads the verdict and its spend', async () => {
    const d = door([said({ verdict: 'ordinary' })]);
    expect(await d.judge.ask({ system: 'policy', prompt: PROMPT, ms: 20_000 })).toEqual(ok('ordinary'));
    expect(d.calls).toHaveLength(1);
    const args = d.calls[0]?.args ?? [];
    expect(args).toEqual(judgeArgs('haiku', 'policy'));
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('policy');
    for (const flag of ['-p', '--no-session-persistence', '--json-schema']) expect(args).toContain(flag);
    expect([args[args.indexOf('--tools') + 1], args[args.indexOf('--max-turns') + 1], args[args.indexOf('--output-format') + 1]]).toEqual(['', '1', 'json']);
    expect(args).not.toContain('--bare');
    expect(args.join(' ')).not.toContain('report.docx');
    expect(d.calls[0]?.stdin).toBe(PROMPT);
    expect(d.judge.spent()).toEqual({ input: 2, output: 280, cacheRead: 0, cacheWrite: 4997, ms: 2933 });
  });

  it('gives no verdict for garbage, a missing structured output, an error, a failed exit or a kill', async () => {
    const bad: readonly Printed[] = [{ code: 0, out: 'ordinary', err: '' }, said(undefined), said({ verdict: 'ordinary' }, { is_error: true }), { ...said({ verdict: 'ordinary' }), code: 1 }, { code: null, out: '', err: 'killed' }, said({ verdict: 'fine' })];
    for (const answer of bad) expect((await door([answer]).judge.ask({ system: 'policy', prompt: PROMPT, ms: 20_000 })).ok, answer.out).toBe(false);
  });

  it('asks the CLI’s default model once more where the alias is refused, and never a CLI too old for the schema', async () => {
    const d = door([{ code: 1, out: '', err: 'invalid model: haiku' }, said({ verdict: 'sensitive' })]);
    expect(await d.judge.ask({ system: 'policy', prompt: PROMPT, ms: 20_000 })).toEqual(ok('sensitive'));
    expect(d.calls.map((c) => c.args.includes('--model'))).toEqual([true, false]);
    const late = door([{ code: 1, out: '', err: 'invalid model: haiku' }, said({ verdict: 'ordinary' })]);
    expect((await late.judge.ask({ system: 'policy', prompt: PROMPT, ms: 0 })).ok).toBe(false);
    expect(late.calls).toHaveLength(1);
    const old = door([said({ verdict: 'ordinary' })], '2.1.200');
    expect((await old.judge.ask({ system: 'policy', prompt: PROMPT, ms: 20_000 })).ok).toBe(false);
    expect(old.calls).toHaveLength(0);
  });
});
