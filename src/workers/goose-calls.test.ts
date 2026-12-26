// The calls of a Goose session with no sandbox as Briefy weighs them, and what the user is asked or told of the rest.
import { describe, expect, it } from 'vitest';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../memory/db.js';
import { tempDir } from './fixture.js';
import { GOOSE_READS } from './goose-calls.js';
import { isApi, providerSaid } from './goose-providers.js';
import { written } from './own-fixture.js';
import { callsAt, type HandOver, type SessionAt } from './session-calls.js';

/** Words that hold `text`. */
const holding = (text: string): unknown => expect.stringContaining(text);
const CALL = { id: '', log: '', cwd: '' };
/** The user's Goose, with these files in its folder, and conversations by their id and provider. */
const theirs = async (files: Readonly<Record<string, string>> = {}, kept: Readonly<Record<string, string>> = {}): Promise<SessionAt & { readonly on: (id: string, provider: string | null) => void }> => {
  const root = realpathSync(await tempDir()), cwd = join(root, 'checkout');
  mkdirSync(join(root, 'data', 'sessions'), { recursive: true });
  written(root, { 'checkout/README.md': '', ...files });
  const db = openDb(join(root, 'data', 'sessions', 'sessions.db'));
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, provider_name TEXT)');
  const on = (id: string, provider: string | null): void => { db.prepare('INSERT OR REPLACE INTO sessions VALUES (?, ?, ?)').run(id, id, provider); };
  for (const [id, provider] of Object.entries(kept)) on(id, provider);
  return { cwd, env: { GOOSE_PATH_ROOT: root }, on };
};
const handed = async (tool: string, input: unknown, at: SessionAt): Promise<HandOver | null> => await GOOSE_READS.handsTo?.({ ...CALL, tool, input }, at) ?? null;

describe('its calls', () => {
  it.each([
    ['shell', { command: 'git push' }, [{ kind: 'shell', command: 'git push', asYou: true }]], ['developer__shell', { command: 'ls' }, [{ kind: 'shell', command: 'ls', asYou: true }]], ['shell', null, []],
    ['write', { path: '/a', content: '' }, [{ kind: 'edit', path: '/a' }]], ['edit', { path: '.env', before: 'a', after: 'b' }, [{ kind: 'edit', path: '/w/.env' }]],
    ['read_image', { source: 'a.png' }, [{ kind: 'read', path: '/w/a.png' }]], ['read_image', { source: 'https://a.test/a.png' }, []], ['analyze', { path: '.env' }, [{ kind: 'read', path: '/w/.env' }]],
    ['tree', { path: '.' }, []], ['mine__shell', { command: 'ls' }, []],
  ])('by %s with %j are read as what they do', (tool, input, read) => {
    expect(callsAt(GOOSE_READS, { ...CALL, tool, input, cwd: '/w' })).toEqual(read.map((call) => ({ from: '/w', ...call })));
  });
});

describe('a provider of its', () => {
  it('is a model API by Goose’s own name for it or by the user’s definition, and any other is not', async () => {
    const { env } = await theirs({ 'config/custom_providers/custom_mine.json': '{"engine":"openai"}', 'config/custom_providers/codex.json': '{"engine":"openai"}', 'config/custom_providers/odd.json': '{"engine":"other"}' });
    expect(['anthropic', 'openai', 'custom_mine', 'codex', 'claude-code', 'cursor-agent', 'gemini-cli', 'new-acp', 'odd', '../custom_providers/custom_mine'].filter((name) => isApi(name, env))).toEqual(['anthropic', 'openai', 'custom_mine']);
  });

  it('that the conversation changed to is named before Goose calls it, once for each change, and one that cannot be read is said too', async () => {
    const { env, on } = await theirs({}, { '1': 'openai' }), said = providerSaid(env);
    const row = async (id = '1'): Promise<string> => await said(id) ?? '';
    expect(await row()).toBe('');
    on('1', 'codex');
    expect([await row(), await row()]).toEqual([expect.stringMatching(/provider codex\. Briefy does not hear that provider’s own calls/u), '']);
    on('1', 'openai');
    expect(await row()).toBe('');
    on('1', 'codex');
    expect(await row()).toMatch(/provider codex/u);
    on('1', null);
    expect([await row(), await row(), await row('2'), await row('2')]).toEqual([expect.stringMatching(/could not read/u), '', expect.stringMatching(/could not read/u), '']);
  });
});

describe('work handed to a subagent', () => {
  const RECIPE = (provider: string): string => `title: a\ninstructions: b\nsettings:\n  goose_provider: ${provider}\n`;
  it.each([
    ['the conversation’s own', { instructions: 'a' }, {}, {}], ['a model API', { provider: 'openai' }, {}, {}],
    ['the variable’s, over the call’s', { provider: 'codex' }, {}, { GOOSE_SUBAGENT_PROVIDER: 'openai' }],
    ['a recipe’s, over the variable’s', { source: 'fix' }, { 'checkout/.goose/recipes/fix.yaml': RECIPE('openai') }, { GOOSE_SUBAGENT_PROVIDER: 'codex' }],
    ['the conversation’s own, for an agent', { source: 'reviewer' }, { 'checkout/.agents/agents/a.md': '---\nname: reviewer\nmodel: m\n---\nread\n' }, {}],
    ['the one it had, taken up again', { resume: 'was-api' }, {}, {}],
  ])('goes on where its provider is %s', async (_, input, files, env) => {
    const at = await theirs(files, { 'was-api': 'openai' });
    expect(await handed('delegate', input, { cwd: at.cwd, env: { ...at.env, ...env } })).toBeNull();
  });

  it.each([
    ['the call', { provider: 'codex' }, {}, {}], ['the variable', { provider: 'openai' }, {}, { GOOSE_SUBAGENT_PROVIDER: 'codex' }], ['the user’s config', {}, { 'config/config.yaml': 'GOOSE_SUBAGENT_PROVIDER: codex\n' }, {}],
    ['a recipe', { source: 'fix' }, { 'checkout/fix.json': JSON.stringify({ title: 'a', settings: { goose_provider: 'codex' } }) }, {}], ['the conversation it takes up again', { resume: 'was-codex' }, {}, {}],
  ])('is asked about where %s names one that runs another CLI', async (_, input, files, env) => {
    const at = await theirs(files, { 'was-codex': 'codex' });
    expect(await handed('delegate', input, { cwd: at.cwd, env: { ...at.env, ...env } })).toMatchObject({ agent: 'subagent on codex', why: holding('provider codex') });
  });

  it.each([
    ['a recipe that is filled in first', { source: 'fix' }, { 'checkout/.agents/recipes/fix.yaml': RECIPE('"{{ provider }}"') }], ['a recipe that cannot be read', { source: 'fix' }, { 'config/recipes/fix.yaml': '"a' }],
    ['a name that no file has', { source: 'nobody' }, {}], ['a conversation that is not kept', { resume: 'gone' }, {}], ['a config that cannot be read', {}, { 'config/config.yaml': '"a' }],
  ])('is asked about, once for each call, where the provider cannot be told: %s', async (_, input, files) => {
    expect(await handed('summon__delegate', input, await theirs(files))).toMatchObject({ once: true, why: holding('cannot tell') });
  });
});

it('asks before a script that calls tools itself and before a scheduled run, and not before the scheduler’s other steps', async () => {
  const at = await theirs(), asks = async (tool: string, input: unknown): Promise<boolean> => (await handed(tool, input, at)) !== null;
  expect(await Promise.all([asks('execute_javascript', { code: 'a' }), asks('code_execution__execute_typescript', { code: 'a' }), asks('execute_bash', {}), asks('scheduler__manage_schedule', { action: 'create' }), asks('scheduler__manage_schedule', { action: 'run_now' })])).toEqual(Array(5).fill(true));
  expect(await Promise.all([asks('scheduler__manage_schedule', { action: 'list' }), asks('get_function_details', {}), asks('shell', { command: 'ls' })])).toEqual(Array(3).fill(false));
});
