// Discovery with the vendors' shapes as they answered on 2026-09-16 and the probes stubbed: which doors are asked,
// how each answer becomes a model list, and what a door that does not answer leaves behind.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { channel } from '../core/channel.js';
import { ClaudeProtocol } from './claude-protocol.js';
import * as binaries from './claude-binary.js';
import * as bins from './cli-bins.js';
import type { AuthStatus } from './auth.js';
import { EMPTY_CATALOG, keepCatalog, loadCatalog, setCatalog } from './catalog.js';
import { standIn, tempDir } from '../workers/fixture.js';
import { candidates } from './index.js';
import { chatModels, codexFacts, codexModels, discoverAll, liveMessagesKey, liveSession, sessionFacts, sessionModels, type Probes } from './discover.js';
import { stampOf } from './file-stamp.js';

const auth = (over: Partial<AuthStatus>): AuthStatus => ({ responsesKey: null, messagesKey: null, codexLogin: false, codexModel: null, sessionLogin: false, sessionHow: null, ollama: false, ollamaModels: [], endpoints: [], ...over });

/** The plan's picker rows, verbatim from a real `supportedModels()` (descriptions cut). */
const SESSION_ROWS: readonly ModelInfo[] = [
  { value: 'default', resolvedModel: 'claude-opus-5[1m]', displayName: 'Default (recommended)', description: '' },
  { value: 'opus[1m]', resolvedModel: 'claude-opus-5[1m]', displayName: 'Opus (1M context)', description: '' },
  { value: 'claude-fable-5[1m]', resolvedModel: 'claude-fable-5', displayName: 'Fable', description: '' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: '' },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: '' },
];

/** `codex debug models`, cut to the fields read — the path's 0.154.0. */
const catalog = (rows: readonly (readonly [string, string, number])[]): string => JSON.stringify({ models: rows.map(([slug, visibility, priority]) => ({ slug, display_name: slug, visibility, priority })) });
const OWN_CLI = catalog([['gpt-5.6-sol', 'list', 4], ['gpt-reserve', 'hide', 3], ['gpt-6-astra', 'list', 1], ['gpt-5.6-terra', 'list', 7], ['gpt-5.6-luna', 'list', 8], ['gpt-5.5', 'list', 12], ['codex-auto-review', 'hide', 43]]);

const never = (): Promise<never> => Promise.reject(new Error('not asked'));
/** Where the doors were asked, by CLI — what the pick handed each. */
const BINS = { claude: '/home/dev/.local/bin/claude', codex: '/home/dev/bin/codex' } as const;
const STUBS: Probes = { pick: (cli) => Promise.resolve(BINS[cli]), session: () => Promise.resolve(SESSION_ROWS), codex: () => Promise.resolve(OWN_CLI), messagesKey: never, responsesKey: never };
/** A machine whose one CLI is Codex at `bin`: the first vendor's CLI is always looked for, and is not there. */
const codexOnly = (bin: string | null = BINS.codex): Probes['pick'] => (cli) => Promise.resolve(cli === 'codex' ? bin : null);

const sdk = { loads: 0, options: [] as unknown[], closes: 0 };
vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  sdk.loads += 1;
  return { query: ({ options }: { readonly options: unknown }) => {
    sdk.options.push(options);
    return { supportedModels: () => Promise.resolve(SESSION_ROWS), close: () => { sdk.closes += 1; } };
  } };
});
afterEach(() => { vi.restoreAllMocks(); setCatalog(EMPTY_CATALOG); sdk.options.length = 0; sdk.closes = 0; });

const expectNoSdk = (loads: number): void => {
  expect({ loads: sdk.loads, queries: sdk.options }).toEqual({ loads, queries: [] });
};

/** Real control router, recorded initialize response; no process, user prompt or account. */
const binaryCatalog = (models: unknown = SESSION_ROWS, rowsFor?: (bin: string | undefined) => unknown) => {
  const launched: (readonly string[])[] = [], sent: unknown[] = [];
  let binary: string | undefined;
  const lines = channel<string>(), exit = Promise.withResolvers<{ readonly code: number; readonly error: string }>();
  const protocol = new ClaudeProtocol({
    lines, ended: exit.promise,
    send: (text) => {
      const frame = JSON.parse(text) as { readonly request_id: string };
      sent.push(JSON.parse(text) as unknown);
      lines.push(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: { models: rowsFor === undefined ? models : rowsFor(binary) } } }));
    },
    stop: () => { lines.close(); exit.resolve({ code: 0, error: '' }); },
  }, {}, { spawns: 0, sentBytes: 0, receivedBytes: 0 }, { session: () => undefined });
  const close = vi.fn(() => protocol.close());
  const driver = vi.spyOn(binaries, 'claudeBinaryDriver').mockImplementation((options) => {
    binary = options.binary;
    return {
      open: (args) => { launched.push(args(null)); return Promise.resolve(protocol); },
      sessionId: () => null, protocolStats: () => ({ spawns: 1, sentBytes: 0, receivedBytes: 0 }), signal: new AbortController().signal, close,
    };
  });
  return { launched, sent, close, driver };
};

describe('live Claude discovery on the folder switch', () => {
  it('keeps the shared catalog and candidate rows on the newer binary when discovery runs again', async () => {
    const recorded = binaryCatalog(SESSION_ROWS, (bin) => bin === '/sdk/claude' ? SESSION_ROWS : [{ value: 'older-model', displayName: 'Older model', description: '' }]);
    const newest = vi.spyOn(bins, 'pickNewest').mockResolvedValue('/sdk/claude');
    vi.spyOn(bins, 'onPathAsync').mockResolvedValue(BINS.claude);
    const signedIn = auth({ sessionLogin: true });
    const ctx = { prefix: 'p', cwd: '/repo/off', tools: [], dispatch: never };
    const loads = sdk.loads;
    const off = await discoverAll(signedIn, undefined, EMPTY_CATALOG);
    setCatalog(off.catalog);
    const before = JSON.stringify(candidates(signedIn, ctx));
    const on = await discoverAll(signedIn, undefined, EMPTY_CATALOG);
    setCatalog(on.catalog);
    expect(on.failed).toEqual([]);
    expect(on.catalog.bins).toEqual({ claude: '/sdk/claude' });
    expect(on.catalog.families).toEqual(off.catalog.families);
    expect(on.catalog.facts).toEqual(off.catalog.facts);
    expect(JSON.stringify(candidates(signedIn, ctx))).toBe(before);
    expect(newest).toHaveBeenCalledTimes(2);
    expect(recorded.driver).toHaveBeenCalledTimes(2);
    expect(recorded.driver).toHaveBeenNthCalledWith(1, { binary: '/sdk/claude', binarySource: 'catalog', cwd: homedir(), persist: false });
    expect(recorded.driver).toHaveBeenNthCalledWith(2, { binary: '/sdk/claude', binarySource: 'catalog', cwd: homedir(), persist: false });
    expectNoSdk(loads);
  });

  it.each([true, false])('asks the binary without an SDK load or user turn, then closes it: plan login %s', async (sessionLogin) => {
    const recorded = binaryCatalog();
    const lookup = vi.spyOn(bins, 'pickNewest').mockResolvedValue(BINS.claude);
    const loads = sdk.loads;
    const landed = await discoverAll(auth({ sessionLogin }), undefined, EMPTY_CATALOG);
    expect(landed.failed).toEqual([]);
    expect(landed.catalog.families['claude-session']).toEqual(['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5']);
    expect(landed.catalog.bins).toEqual({ claude: BINS.claude });
    expect(lookup).toHaveBeenCalledExactlyOnceWith('claude');
    expect(recorded.driver).toHaveBeenCalledExactlyOnceWith({ binary: BINS.claude, binarySource: 'catalog', cwd: homedir(), persist: false });
    expect(recorded.launched).toHaveLength(1);
    expect(recorded.launched[0]?.join(' ')).toBe('--print --verbose --input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool stdio --tools  --setting-sources  --strict-mcp-config --no-session-persistence');
    expect(recorded.sent).toEqual([{ type: 'control_request', request_id: 'briefy-1', request: { subtype: 'initialize', hooks: {} } }]);
    expect(recorded.close).toHaveBeenCalledTimes(1);
    expectNoSdk(loads);
  });

  it.each([{ rows: [] }, { rows: [{ value: 7 }] }])('reports empty or malformed initialize rows and closes the binary: $rows', async ({ rows }) => {
    const recorded = binaryCatalog(rows);
    vi.spyOn(bins, 'pickNewest').mockResolvedValue(BINS.claude);
    const previous = { at: 'before', families: { 'claude-session': ['claude-opus-5-5'] }, bins: { claude: '/kept/claude' } };
    const landed = await discoverAll(auth({}), undefined, previous);
    expect(landed.catalog.families['claude-session']).toEqual(previous.families['claude-session']);
    expect(landed.catalog.bins).toEqual(previous.bins);
    expect(landed.answered).toEqual([]);
    expect(landed.failed).toHaveLength(1);
    expect(landed.failed[0]).toMatch(/claude-session: (it listed no model|.*Invalid)/su);
    expect(recorded.close).toHaveBeenCalledTimes(1);
  });

  it('refuses a missing plan binary and preserves liveSession rows', async () => {
    const recorded = binaryCatalog();
    const loads = sdk.loads;
    await expect(liveSession(null)).rejects.toThrow('The installed claude binary is unavailable.');
    expect(recorded.driver).not.toHaveBeenCalled();
    expect(await liveSession(BINS.claude)).toEqual(SESSION_ROWS);
    expect(recorded.close).toHaveBeenCalledTimes(1);
    expectNoSdk(loads);
  });

  it('keeps API-key discovery on the SDK with the user key', async () => {
    const driver = vi.spyOn(binaries, 'claudeBinaryDriver').mockImplementation(() => { throw new Error('API-key discovery must use the SDK.'); });
    const landed = await discoverAll(auth({ sessionLogin: true, messagesKey: 'stand-in-key' }), {
      ...STUBS, session: liveSession, messagesKey: () => Promise.resolve([{ id: 'claude-key-model', maxOutput: null }]),
    }, EMPTY_CATALOG);
    expect([landed.failed, landed.catalog.families]).toEqual([[], {
      'claude-session': ['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5'],
      'anthropic-api': ['claude-key-model'],
    }]);
    expect(sdk.options).toEqual([expect.objectContaining({
      pathToClaudeCodeExecutable: BINS.claude, cwd: homedir(), tools: [], settingSources: [], strictMcpConfig: true, persistSession: false, permissionMode: 'default',
    })]);
    const options = sdk.options[0] as { readonly env?: Readonly<Record<string, string | undefined>> };
    expect([options.env?.['ANTHROPIC_API_KEY'], options.env?.['ANTHROPIC_AUTH_TOKEN'], options.env?.['PATH']]).toEqual(['stand-in-key', '', process.env['PATH']]);
    expect(sdk.closes).toBe(1);
    expect(driver).not.toHaveBeenCalled();
  });
});

describe('each door’s answer as a model list', () => {
  it('the plan session: canonical ids, bare, once each, and the alias row dropped', () => {
    expect(sessionModels(SESSION_ROWS)).toEqual(['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5']);
  });

  it('the second CLI: only what it would list itself, in its priority order', () => {
    expect(codexModels(OWN_CLI)).toEqual(['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5']);
    expect(codexModels('{"nothing":true}')).toEqual([]);
  });

  it('a responses key: the chat families only, not the embeddings, speech and image models the key can also call', () => {
    expect(chatModels(['gpt-5.6-luna', 'text-embedding-3-large', 'o4-mini', 'whisper-1', 'dall-e-3', 'gpt-7-x'])).toEqual(['gpt-5.6-luna', 'o4-mini', 'gpt-7-x']);
  });
});

describe('discoverAll — the user’s machine: two plan logins, no key', () => {
  it('asks only the doors that are signed in, and dates what it found', async () => {
    const landed = await discoverAll(auth({ sessionLogin: true, codexLogin: true }), STUBS, EMPTY_CATALOG);
    expect(landed.failed).toEqual([]);
    expect(landed.catalog.families).toEqual({
      'claude-session': ['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5'],
      'codex-thread': ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'],
    });
    expect(Date.parse(landed.catalog.at)).not.toBeNaN();
  });

  it('asks each CLI on the binary the pick chose, and keeps that binary with the list — every spawn after runs it (row 63)', async () => {
    const asked: (string | null)[] = [];
    const probes: Probes = { ...STUBS, session: (bin) => { asked.push(bin); return Promise.resolve(SESSION_ROWS); }, codex: (bin) => { asked.push(bin); return Promise.resolve(OWN_CLI); } };
    const landed = await discoverAll(auth({ sessionLogin: true, codexLogin: true }), probes, EMPTY_CATALOG);
    expect(asked.sort()).toEqual([BINS.codex, BINS.claude].sort());
    expect(landed.catalog.bins).toEqual(BINS);
  });

  it('the first vendor’s CLI is always looked for, Codex where its list is wanted, and a machine with neither keeps no binary', async () => {
    const picks: string[] = [];
    const landed = await discoverAll(auth({ codexLogin: true }), { ...STUBS, pick: (cli) => { picks.push(cli); return Promise.resolve(null); }, codex: (bin) => (bin === null ? Promise.reject(new Error('no codex')) : Promise.resolve(OWN_CLI)) }, EMPTY_CATALOG);
    expect(picks).toEqual(['claude', 'codex']);
    expect(landed.catalog.bins).toBeUndefined();
    expect(landed.failed).toEqual(['codex-thread: no codex']);
  });

  // 2026-11-16: a key's worker spawns the first vendor's CLI too, and with no pick it ran the SDK's 2.1.289.
  it('a key speaks for its vendor’s CLI: a binary is picked and kept for it, and that CLI lists its own models beside the key’s', async () => {
    const picks: string[] = [];
    const probes: Probes = { ...STUBS, pick: (cli) => { picks.push(cli); return Promise.resolve(BINS[cli]); }, messagesKey: () => Promise.resolve([{ id: 'claude-key-model', maxOutput: null }]) };
    const landed = await discoverAll(auth({ messagesKey: 'stand-in-key' }), probes, { at: 'yesterday', families: {}, bins: { claude: '/sdk/claude' } });
    expect(picks).toEqual(['claude']);
    expect([landed.failed, landed.catalog.families, landed.catalog.bins]).toEqual([[], { 'claude-session': ['claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-4-5'], 'anthropic-api': ['claude-key-model'] }, { claude: BINS.claude }]);
  });

  it('a door that lists nothing has not answered: the last list stands (row 63 review)', async () => {
    const before = { at: 'yesterday', families: { 'codex-thread': ['gpt-5.6-sol'] } };
    const landed = await discoverAll(auth({ codexLogin: true }), { ...STUBS, pick: codexOnly(), codex: () => Promise.resolve('{"models":[]}') }, before);
    expect(landed.catalog.families['codex-thread']).toEqual(['gpt-5.6-sol']);
    expect(landed.answered).toEqual([]);
    expect(landed.failed).toEqual(['codex-thread: it listed no model']);
  });

  it('a door that did not answer keeps the binary its kept list came from, never the new pick (row 63 review)', async () => {
    const before = { at: 'yesterday', families: { 'codex-thread': ['gpt-6.1-sol'] }, bins: { codex: '/home/dev/bin/codex' } };
    const landed = await discoverAll(auth({ codexLogin: true }), { ...STUBS, pick: codexOnly('/sdk/vendor/bin/codex'), codex: () => Promise.reject(new Error('timed out')) }, before);
    expect(landed.catalog.families['codex-thread']).toEqual(['gpt-6.1-sol']);
    expect(landed.catalog.bins).toEqual({ codex: '/home/dev/bin/codex' });
  });

  // 2026-11-16: a CLI updates itself where it stands, and its list is cut per version (`cli-bins.ts movedBins`).
  it('keeps the file each binary was when its list was asked, and the last one where its door did not answer', async () => {
    const home = mkdtempSync(join(tmpdir(), 'discover-'));
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }); });
    const bin = join(home, 'codex');
    writeFileSync(bin, 'as it was asked');
    const probes: Probes = { ...STUBS, pick: codexOnly(bin) };
    const asked = await discoverAll(auth({ codexLogin: true }), probes, EMPTY_CATALOG);
    expect(asked.catalog.stamps).toEqual({ codex: stampOf(bin)?.stamp });
    writeFileSync(bin, 'updated since, and its door is slow');
    const unanswered = await discoverAll(auth({ codexLogin: true }), { ...probes, codex: () => Promise.reject(new Error('timed out')) }, asked.catalog);
    expect([unanswered.catalog.bins, unanswered.catalog.stamps]).toEqual([{ codex: bin }, asked.catalog.stamps]);
    expect(stampOf(bin)?.stamp).not.toBe(asked.catalog.stamps?.codex);
    // A binary that is not on the disk is kept by its name alone, as before.
    expect((await discoverAll(auth({ codexLogin: true }), { ...STUBS, pick: codexOnly() }, EMPTY_CATALOG)).catalog.stamps).toBeUndefined();
  });

  it('a door that does not answer keeps what the last refresh said, and says so for the log', async () => {
    const before = { at: 'yesterday', families: { 'codex-thread': ['gpt-5.6-sol'] } };
    const landed = await discoverAll(auth({ sessionLogin: true, codexLogin: true }), { ...STUBS, codex: () => Promise.reject(new Error('spawn codex ENOENT')) }, before);
    expect(landed.catalog.families['codex-thread']).toEqual(['gpt-5.6-sol']);
    expect(landed.catalog.families['claude-session']).toHaveLength(4);
    expect(landed.failed).toEqual(['codex-thread: spawn codex ENOENT']);
  });

  it('a login that lapsed is not asked, and what it used to offer goes with it', async () => {
    const before = { at: 'yesterday', families: { 'codex-thread': ['gpt-6-astra'], 'claude-session': ['claude-opus-5'] } };
    const landed = await discoverAll(auth({ sessionLogin: true }), STUBS, before);
    expect(Object.keys(landed.catalog.families)).toEqual(['claude-session']);
  });

  it('the daemon asks Codex its own list wherever Codex is installed, on no token: the `+` form had one placeholder row (row 111)', async () => {
    const landed = await discoverAll(auth({ live: true }), { ...STUBS, pick: codexOnly() }, EMPTY_CATALOG);
    expect(landed.catalog.families).toEqual({ 'codex-thread': ['gpt-6-astra', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'] });
    expect(landed.catalog.bins).toEqual({ codex: BINS.codex });
  });

  it('on no token, a machine without Codex asks nothing and logs nothing (row 111)', async () => {
    const landed = await discoverAll(auth({ live: true }), { ...STUBS, pick: () => Promise.resolve(null), codex: never }, EMPTY_CATALOG);
    expect([landed.failed, landed.catalog.families]).toEqual([[], {}]);
  });

  it('a key lists through its SDK, with the key it was given', async () => {
    const seen: string[] = [];
    const probes: Probes = { ...STUBS, pick: codexOnly(null), messagesKey: (k) => { seen.push(k); return Promise.resolve([{ id: 'claude-x-9-20260901', maxOutput: null }]); }, responsesKey: (k) => { seen.push(k); return Promise.resolve(['gpt-7', 'tts-1']); } };
    const landed = await discoverAll(auth({ messagesKey: 'ant', responsesKey: 'oai' }), probes, EMPTY_CATALOG);
    expect(seen.sort()).toEqual(['ant', 'oai']);
    expect(landed.catalog.families).toEqual({ 'anthropic-api': ['claude-x-9-20260901'], 'openai-api': ['gpt-7'] });
  });

  it('keeps the most one answer may write, as the key’s own list says it, through a refresh that does not answer and through the file', async () => {
    const row = { type: 'model', created_at: '2026-01-01T00:00:00Z', display_name: 'X', max_input_tokens: 1_000_000, capabilities: null };
    const stand = await standIn(() => ({ status: 200, type: 'application/json', body: JSON.stringify({ data: [{ ...row, id: 'claude-x-9-20260901', max_tokens: 128_000 }, { ...row, id: 'claude-y-1', max_tokens: null }], has_more: false, first_id: null, last_id: null }) }));
    vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
    const probes: Probes = { ...STUBS, pick: codexOnly(null), messagesKey: liveMessagesKey };
    const landed = await discoverAll(auth({ messagesKey: 'ant' }), probes, EMPTY_CATALOG);
    stand.close();
    vi.unstubAllEnvs();
    expect([landed.catalog.families, landed.catalog.outputs]).toEqual([{ 'anthropic-api': ['claude-x-9-20260901', 'claude-y-1'] }, { 'claude-x-9': 128_000 }]);
    // A key's list says nothing of effort, so it says no fact of the model.
    expect(landed.catalog.facts).toBeUndefined();
    const silent = await discoverAll(auth({ messagesKey: 'ant' }), { ...probes, messagesKey: never }, landed.catalog);
    expect(silent.catalog.outputs).toEqual({ 'claude-x-9': 128_000 });
    const file = join(await tempDir(), 'models.json');
    await keepCatalog(file, landed.catalog);
    expect((await loadCatalog(file)).outputs).toEqual({ 'claude-x-9': 128_000 });
  });

  it('an endpoint of the developer’s own is a door of its own, on its url with its key, its list taken whole (D18)', async () => {
    const asked: string[] = [];
    const probes: Probes = { ...STUBS, pick: codexOnly(null), responsesKey: (key, url) => { asked.push(`${key} ${url}`); return Promise.resolve(url.includes('local') ? ['qwen3:8b', 'nomic-embed'] : ['gpt-7', 'tts-1']); } };
    const endpoints = [{ name: 'local', url: 'http://local:8080/v1', key: 'none' }];
    const landed = await discoverAll(auth({ responsesKey: 'oai', endpoints }), probes, EMPTY_CATALOG);
    // The vendor's own root is named, never left to the environment; the endpoint keeps every model it listed.
    expect(asked.sort()).toEqual(['none http://local:8080/v1', 'oai https://api.openai.com/v1']);
    expect(landed.catalog.families).toEqual({ 'openai-api': ['gpt-7'], 'openai-compat:local': ['qwen3:8b', 'nomic-embed'] });
  });
});

describe('what each model can do, as its provider said it', () => {
  /** `supportedModels()` on CLI 2.1.282, on a plan: Opus 5.5 is the default, Haiku takes no effort. */
  const ROWS_282: readonly ModelInfo[] = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsFastMode: true },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsFastMode: true },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5', description: '', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', description: '' },
  ];

  it('the plan session: each model’s effort levels and fast mode, keyed by its bare name, the alias row dropped', () => {
    expect(sessionFacts(ROWS_282)).toEqual({
      'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fast: true },
      'claude-sonnet-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fast: false },
      'claude-haiku-4-5': { efforts: [], fast: false },
    });
  });

  it('the other vendor: each listed model’s reasoning levels off `debug models`, hidden rows left out', () => {
    const out = JSON.stringify({ models: [
      { slug: 'gpt-5.6-sol', visibility: 'list', priority: 4, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }] },
      { slug: 'gpt-reserve', visibility: 'hide', priority: 3, supported_reasoning_levels: [{ effort: 'low' }] },
    ] });
    expect(codexFacts(out)).toEqual({ 'gpt-5.6-sol': { efforts: ['low', 'medium', 'high', 'xhigh'], fast: false } });
  });

  it('a retirement the vendor dates, and the model it names instead (0.160.0, 2026-10-04); a bare suggestion is none', () => {
    const out = JSON.stringify({ models: [
      { slug: 'gpt-5.5', visibility: 'list', priority: 13, supported_reasoning_levels: [{ effort: 'low' }], upgrade: { model: 'gpt-6.1-sol', migration_markdown: 'GPT-5.5 retires on October 14, 2026. Switch to GPT-6.1 Sol to continue working in Codex.', retirement_at: '2026-10-14T19:00:00Z' } },
      { slug: 'gpt-6-sol', visibility: 'list', priority: 3, upgrade: { model: 'gpt-6.1-sol' } },
      { slug: 'gpt-6.1-sol', visibility: 'list', priority: 1, upgrade: null },
    ] });
    const facts = codexFacts(out);
    expect(facts['gpt-5.5']?.retires).toEqual({ at: '2026-10-14T19:00:00Z', to: 'gpt-6.1-sol', by: 'codex-thread' });
    expect(facts['gpt-6-sol']?.retires).toBeUndefined();
    expect(facts['gpt-6.1-sol']?.retires).toBeUndefined();
  });

  it('the Codex that answers the chat lists its models before it has answered once, by its own binary, and an old one leaves what stands', async () => {
    const asked: (string | null)[] = [];
    const listing = (bin: string | null): Promise<string> => { asked.push(bin); return bin === '/home/dev/bin/codex' ? Promise.resolve(JSON.stringify({ models: [{ slug: 'gpt-own', visibility: 'list' }, { slug: 'gpt-hidden', visibility: 'hide' }] })) : STUBS.codex(bin); };
    const probes: Probes = { ...STUBS, pick: codexOnly('/sdk/vendor/bin/codex'), codex: listing, installedCodex: () => Promise.resolve('/home/dev/bin/codex') };
    const landed = await discoverAll(auth({ live: true }), probes, EMPTY_CATALOG);
    expect(landed.catalog.families['acp:codex']).toEqual(['gpt-own']);
    expect(landed.catalog.families['codex-thread']).toContain('gpt-6-astra');
    expect([...asked].sort()).toEqual(['/home/dev/bin/codex', '/sdk/vendor/bin/codex']);

    const told = { at: 'yesterday', families: { 'acp:codex': ['gpt-told'] } };
    const old = await discoverAll(auth({ live: true }), { ...probes, codex: () => Promise.reject(new Error('unrecognized subcommand')) }, told);
    expect(old.catalog.families['acp:codex']).toEqual(['gpt-told']);
    expect((await discoverAll(auth({ live: true }), { ...probes, installedCodex: () => Promise.resolve(null) }, EMPTY_CATALOG)).catalog.families['acp:codex']).toBeUndefined();
    // Only the daemon's own look asks it: a boot that names its logins starts no CLI beside them.
    asked.length = 0;
    await discoverAll(auth({ codexLogin: true }), probes, EMPTY_CATALOG);
    expect(asked).toEqual(['/sdk/vendor/bin/codex']);
  });

  it('a retirement in a shape this build does not read is none, and the catalog still lists every row (row 63 review)', () => {
    const out = JSON.stringify({ models: [
      { slug: 'gpt-5.5', visibility: 'list', priority: 13, upgrade: { model: 'gpt-6.1-sol', retirement_at: null } },
      { slug: 'gpt-6-sol', visibility: 'list', priority: 3, upgrade: { to: 'somewhere' } },
      { slug: 'gpt-6.1-sol', visibility: 'list', priority: 1 },
    ] });
    expect(codexModels(out)).toEqual(['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.5']);
    expect(Object.values(codexFacts(out)).map((f) => f.retires)).toEqual([undefined, undefined, undefined]);
  });

  it('says which doors answered — only theirs can say a model is gone', async () => {
    const landed = await discoverAll(auth({ sessionLogin: true, codexLogin: true }), { ...STUBS, session: never }, EMPTY_CATALOG);
    expect(landed.answered).toEqual(['codex-thread']);
  });

  it('a refresh keeps the facts next to the lists, and a door that did not answer keeps what it last said', async () => {
    const first = await discoverAll(auth({ sessionLogin: true }), { ...STUBS, session: () => Promise.resolve(ROWS_282) }, EMPTY_CATALOG);
    expect(first.catalog.facts?.['claude-haiku-4-5']).toEqual({ efforts: [], fast: false });
    const second = await discoverAll(auth({ sessionLogin: true }), { ...STUBS, session: never }, first.catalog);
    expect(second.catalog.facts?.['claude-opus-5-5']?.fast).toBe(true);
  });
});
