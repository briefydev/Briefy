// The agents a Qwen session with no sandbox asks about before it hands work to them.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { z } from 'zod';
import { ok, type Result } from '../core/result.js';
import { tempDir } from './fixture.js';
import { written } from './own-fixture.js';
import { QWEN_READS } from './qwen-own.js';
import { ON_CARD, sessionCalls } from './session-calls.js';

const EXECUTOR = 'executor:\n  kind: acp\n  command: another';
const agent = (name: string, more = ''): string => `---\nname: ${name}\ndescription: looks\n${more}\n---\nexecutor: in its text\n`;
type Files = Readonly<Record<string, string>>;
const NO = 'not run: the user said no to it.';
const cardAsked = z.object({ call: z.object({ handOver: z.object({ agent: z.string(), by: z.string(), why: z.string() }) }) });
/** What is said of a call that hands work over where the user says no, and what each question about it was. */
const handed = async (input: unknown, { user = {}, project = {}, elsewhere = {} }: { readonly user?: Files; readonly project?: Files; readonly elsewhere?: Files } = {}): Promise<{ readonly said: unknown; readonly asked: readonly z.infer<typeof cardAsked>['call']['handOver'][] }> => {
  const home = await tempDir(), cwd = await tempDir(), folder = await tempDir(), asked: z.infer<typeof cardAsked>['call']['handOver'][] = [];
  written(home, user);
  written(join(cwd, '.qwen'), project);
  written(join(folder, '.qwen'), elsewhere);
  const ask = (method: string, value: unknown): Promise<Result<unknown, string>> => {
    if (method === ON_CARD) asked.push(cardAsked.parse(value).call.handOver);
    return Promise.resolve(ok(method === ON_CARD ? { refused: NO } : null));
  };
  const calls = sessionCalls({ workerId: 'room-1', ask, reads: QWEN_READS, at: { cwd, env: { QWEN_HOME: home } }, weigh: () => Promise.resolve(null), whole: () => false, slow: () => undefined, asks: () => undefined });
  return { said: await calls({ tool: 'agent', input, id: 'c-1', log: '', cwd: folder }), asked };
};
const GOES = { said: null, asked: [] };
const askedFor = (agent: string): object => ({
  said: { refused: `${NO} Open that CLI in a tab of its own, or use this agent from a Qwen tab in the sandbox.` },
  asked: [expect.objectContaining({ agent, why: `Qwen runs its agent ${agent} through another CLI, and Briefy cannot see what that CLI does there, so it cannot ask you before a publish, a read of a secret or a deletion of your files` })],
});

describe('an agent that Qwen hands work to', () => {
  it.each(['codex', 'claude-code', 'Codex'])('is asked about once, with why, and a no says what works instead, where Qwen has it run by another CLI: %s', async (name) => {
    expect(await handed({ subagent_type: name, prompt: 'look' })).toEqual(askedFor(name));
  });

  it.each([{ subagent_type: 'Explore' }, { subagent_type: 'general-purpose' }, { subagent_type: 'fork' }, { prompt: 'look' }])('goes on where Qwen runs it itself: %j', async (input) => {
    expect(await handed(input)).toEqual(GOES);
  });

  it.each([
    ['the user’s', { user: { 'agents/a.md': agent('helper', EXECUTOR) } }],
    ['the project’s', { project: { 'agents/a.md': agent('Helper', EXECUTOR) } }],
    ['the folder’s that the call is made in', { elsewhere: { 'agents/a.md': agent('helper', EXECUTOR) } }],
    ['an extension’s', { user: { 'extensions/one/agents/a.md': agent('helper', EXECUTOR) } }],
    ['that of a version of an extension', { user: { 'extension-versions/one/v1/agents/a.md': agent('helper', EXECUTOR) } }],
    ['one whose description holds the mark of a head', { user: { 'agents/a.md': agent('helper', `color: a---b\n${EXECUTOR}`) } }],
    ['one whose head does not parse', { user: { 'agents/a.md': agent('helper', `color: [\n${EXECUTOR}`) } }],
  ])('is asked about where its file has another CLI run it: %s', async (_whose, files) => {
    expect(await handed({ subagent_type: 'helper' }, files)).toEqual(askedFor('helper'));
  });

  it('is asked about where a linked extension’s file has another CLI run it', async () => {
    const source = await tempDir();
    written(source, { 'agents/a.md': agent('helper', EXECUTOR) });
    expect(await handed({ subagent_type: 'helper' }, { user: { 'extensions/one/.qwen-extension-install.json': JSON.stringify({ type: 'link', source }) } })).toEqual(askedFor('helper'));
  });

  it('is asked about where a call names no agent and a file has another CLI run the one it then goes to', async () => {
    expect(await handed({ prompt: 'look' }, { project: { 'agents/a.md': agent('general-purpose', EXECUTOR) } })).toEqual(askedFor('general-purpose'));
  });

  it('goes on where its file names no other CLI, also under a name that Qwen has one run by', async () => {
    const files = { user: { 'agents/a.md': agent('helper'), 'agents/b.md': agent('codex') } };
    expect([await handed({ subagent_type: 'helper' }, files), await handed({ subagent_type: 'codex' }, files)]).toEqual([GOES, GOES]);
  });

  it('is asked about where nothing says who would run it, with what works instead', async () => {
    const { said, asked } = await handed({ subagent_type: 'unheard-of' });
    expect(said).toEqual({ refused: `${NO} Use an agent that has a file or that Qwen runs itself, or use this one from a Qwen tab in the sandbox.` });
    expect(asked.map(({ why }) => why)).toEqual([expect.stringMatching(/^Briefy found no agent unheard-of and cannot tell whether another CLI would run it/u)]);
  });

  it('is told apart from itself once its file has changed, and not by where its file is', async () => {
    const by = async (files: Files): Promise<string | undefined> => (await handed({ subagent_type: 'helper' }, { user: files })).asked[0]?.by;
    const first = await by({ 'agents/a.md': agent('helper', EXECUTOR) });
    expect(first).toBeDefined();
    expect(await by({ 'extensions/one/agents/a.md': agent('helper', EXECUTOR) })).toBe(first);
    expect(await by({ 'agents/a.md': agent('helper', `${EXECUTOR}\n  args: [more]`) })).not.toBe(first);
  });
});
