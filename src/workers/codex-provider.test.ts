// Which model provider a Codex tab is started on, and what its row says of it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { providerSaid, theirsPays } from './codex-provider.js';
import { codexRoom } from './codex-room.js';
import { codexAdapterFor } from './codex.js';
import { rawSpawn, tempDir } from './fixture.js';
import { openaiMasks } from './openai-plan.js';
import { OWN, written } from './own-fixture.js';
import * as terminal from './room-terminal.js';

const THEIRS = 'model_provider = "acme"\n[model_providers.acme]\nname = "Acme"\nbase_url = "https://llm.acme.test/v1"\nenv_key = "ACME_KEY"\n';
const SIGNS_IN = `${THEIRS}requires_openai_auth = true\n`;
type Tab = { readonly token: string | null; readonly own?: typeof OWN; /** The provider that the conversation it takes up again began on. */ readonly began?: string };
const OPEN: Tab = { token: null, own: OWN }, BOXED: Tab = { token: null };

/** The conversation a tab takes up again, with the provider it began on kept in it. */
const conversation = (home: string, began: string | undefined): { readonly session: string; readonly resume: boolean } => {
  if (began === undefined) return { session: '', resume: false };
  const lines = [{ type: 'session_meta', payload: { id: 'thread-1', model_provider: began } }, { type: 'turn_context', payload: { model: 'their-model' } }];
  written(join(home, 'sessions'), { 'rollout-thread-1.jsonl': lines.map((line) => JSON.stringify(line)).join('\n') });
  return { session: 'thread-1', resume: true };
};

/** What a tab's Codex is started with where the user's own config, and the checkout's, are these. */
const started = async (config: string, { began, ...tab }: Tab, project = '') => {
  const user = await tempDir(), cwd = await tempDir(), home = await tempDir();
  vi.stubEnv('CODEX_HOME', user);
  written(user, { 'config.toml': config });
  written(cwd, { [join('.codex', 'config.toml')]: project });
  vi.spyOn(openaiMasks, 'mask').mockReturnValue({ url: 'https://127.0.0.1:1', placeholder: 'placeholder', forget: () => undefined });
  const session = conversation(home, began);
  const start = vi.spyOn(terminal, 'roomTerminal').mockImplementation(() => { throw new Error('nothing is started here'); });
  const open = (): unknown => codexRoom(codexAdapterFor(null).capability).open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), vendorHome: home }, { cli: { file: '/stand-in/codex', version: '0.166.0', note: '', modelCatalog: '{"models":[]}' }, ...session, told: () => undefined, ...tab });
  expect(open).toThrow('nothing is started here');
  const given = start.mock.calls[0]?.[0], env = typeof given?.env === 'function' ? given.env() : given?.env;
  return { given, line: (given?.args ?? []).join(' '), token: env?.['BRIEFY_OPENAI_TOKEN'], said: providerSaid(tab) };
};
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('a Codex tab whose user has a model provider in their own config', () => {
  it('runs on it with no sandbox: its command line gives its name and nothing else of it, and its row names it once', async () => {
    const { line, token, said } = await started(THEIRS, OPEN);
    expect(line).toContain('-c model_provider="acme"');
    expect(line).not.toMatch(/model_providers|model_catalog_json|briefy_openai|llm\.acme|ACME_KEY/u);
    expect([token, said]).toEqual([undefined, ['runs on the provider `acme` in your Codex config']]);
  });

  it.each([
    ['the user’s provider, begun on Briefy’s login', 'briefy_openai', OPEN, 'acme'],
    ['Briefy’s login, begun on the user’s provider', 'acme', BOXED, 'briefy_openai'],
  ] as const)('goes on in a conversation on %s', async (_what, began, tab, on) => {
    const { line } = await started(THEIRS, { ...tab, began });
    expect(line).toMatch(/\bresume\b.*thread-1|thread-1.*\bresume\b/u);
    expect(line.match(/model_provider="[^"]*"/gu)).toEqual([`model_provider="${on}"`]);
    expect(line).toContain('their-model');
  });

  it('has no limit and no lost sign-in it shows taken for those of the plan', async () => {
    const { given } = await started(THEIRS, OPEN);
    expect([given?.refusal, given?.signedOut]).toEqual([undefined, undefined]);
  });

  it.each([
    ['in the sandbox', THEIRS, BOXED, /used in a tab with no sandbox/u],
    ['on the key given to its tabs', THEIRS, { ...OPEN, token: 'sk-given' }, /^runs on the key you gave Briefy for Codex/u],
    ['where it takes the sign-in of Codex', SIGNS_IN, OPEN, /takes Codex’s own OpenAI sign-in/u],
    ['in the sandbox, where it takes the sign-in of Codex', SIGNS_IN, BOXED, /takes Codex’s own OpenAI sign-in/u],
  ] as const)('runs on what Briefy gives it %s, and its row says so', async (_where, config, tab, row) => {
    const { line, token, said } = await started(config, tab);
    expect(line).toContain('model_provider="briefy_openai"');
    expect([token, said]).toEqual(['placeholder', [expect.stringMatching(row)]]);
  });

  it.each([['the checkout’s config', '', THEIRS], ['no config', '', ''], ['their config, as OpenAI itself', 'model_provider = "openai"\n', '']])('runs on Briefy’s login where only %s names one', async (_who, config, project) => {
    const { line, said } = await started(config, OPEN, project);
    expect(line).toContain('model_provider="briefy_openai"');
    expect(said).toEqual([]);
  });

  it.each([['it takes no OpenAI sign-in', THEIRS, true], ['it takes Codex’s own', SIGNS_IN, false], ['the config names none', '', false], ['the config cannot be read', 'model_provider = [', false]])('needs no login of Briefy’s with no sandbox only where it can run without one: %s', async (_what, config, pays) => {
    await started(config, OPEN);
    expect([theirsPays(), codexRoom(codexAdapterFor(null).capability).ownLogin?.()]).toEqual([pays, pays]);
  });
});
