// Claude Code's own word on its login (task row 106): `claude auth status --json`, read for two facts and nothing else.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as processes from 'node:child_process';
import { claudeLogin, cliLogin, readClaudeAccount, readClaudeLogin, readCliLogin } from './claude-status.js';

vi.mock('node:child_process', { spy: true });

afterEach(() => vi.mocked(processes.execFile).mockReset());

const answers = (rows: readonly { readonly stdout: string; readonly stderr?: string; readonly error?: processes.ExecException }[]) => {
  let at = 0;
  return vi.mocked(processes.execFile).mockImplementation((_bin, _args, _options, callback) => {
    const row = rows[at++];
    if (row === undefined) throw new Error('unexpected status call');
    callback?.(row.error ?? null, row.stdout, row.stderr ?? '');
    return new processes.ChildProcess();
  });
};

describe('what Claude Code says of its login', () => {
  it('reads signed in, and how, from its answer — the email and organisation dropped (2.1.295’s own shape)', () => {
    const said = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'you@example.com', orgId: 'o', orgName: 'Yours', subscriptionType: 'max' });
    expect(readClaudeLogin(said)).toEqual({ signedIn: true, how: 'claude.ai · max', plan: 'max' });
  });

  it('reads signed out as it says it, with nothing more to say', () => {
    expect(readClaudeLogin(JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', subscriptionType: null }))).toEqual({ signedIn: false, how: null, plan: null });
  });

  it('accepts nullable status metadata and preserves the reported subscription for every auth method', () => {
    expect(readClaudeLogin('{"loggedIn":true,"authMethod":"api_key","subscriptionType":null}')).toEqual({ signedIn: true, how: 'api_key', plan: null });
    expect(readClaudeLogin('{"loggedIn":true,"authMethod":"console","subscriptionType":"max"}')).toEqual({ signedIn: true, how: 'console · max', plan: 'max' });
    expect(readClaudeLogin('{"loggedIn":true,"authMethod":null,"subscriptionType":null}')).toEqual({ signedIn: true, how: null, plan: null });
    expect(readClaudeLogin('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"none"}')).toEqual({ signedIn: true, how: 'claude.ai', plan: 'none' });
  });

  it('is no answer where the CLI said something else, or nothing', async () => {
    expect(readClaudeLogin('error: unknown command auth')).toBeNull();
    expect(readClaudeLogin('')).toBeNull();
    expect(readClaudeLogin('{"loggedIn":"false"}')).toBeNull();
    expect(readClaudeLogin('{"loggedIn":true,"subscriptionType":3}')).toBeNull();
    const run = answers([{ stdout: '', error: Object.assign(new Error('missing executable'), { cmd: 'status', code: 'ENOENT' }) }, { stdout: 'error: unknown command auth' }]);
    expect(await claudeLogin('/selected/claude')).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  });

  // 10-15, load ~40: a boot's one ask said no login on a signed-in machine, and the boot had no worker.
  it('asks once more before it believes signed out, and once where it is signed in', async () => {
    const out = { stdout: '{"loggedIn":false}', error: Object.assign(new Error('signed out'), { cmd: 'status', code: 1 }) };
    const run = answers([out, { stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }, out, out, { stdout: '{"loggedIn":true}' }]);
    const env = { CLAUDE_CONFIG_DIR: '/stand-in/login' };
    expect(await claudeLogin('/selected/claude', env)).toEqual({ signedIn: true, how: 'claude.ai', plan: null });
    expect(run).toHaveBeenCalledTimes(2);
    expect(await claudeLogin('/selected/claude', env)).toEqual({ signedIn: false, how: null, plan: null });
    expect(run).toHaveBeenCalledTimes(4);
    expect(await claudeLogin('/selected/claude', env)).toEqual({ signedIn: true, how: null, plan: null });
    expect(run).toHaveBeenCalledTimes(5);
    expect(run.mock.calls.map((call) => call.slice(0, 3))).toEqual(Array.from({ length: 5 }, () => ['/selected/claude', ['auth', 'status', '--json'], { timeout: 10_000, env }]));
  });

  it.each([
    { stdout: '{"loggedIn":true}', error: Object.assign(new Error('failed'), { cmd: 'status', code: 2 }) },
    { stdout: '{"loggedIn":false}', error: Object.assign(new Error('killed'), { cmd: 'status', code: 1, killed: true }) },
    { stdout: '{"loggedIn":false}', error: Object.assign(new Error('signal'), { cmd: 'status', code: 1, signal: 'SIGTERM' as const }) },
    { stdout: 'malformed' },
  ])('keeps a failed confirmation unknown: $error.message $stdout', async (failed) => {
    const run = answers([{ stdout: '{"loggedIn":false}' }, failed]);
    expect(await claudeLogin('/stand-in/claude')).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('returns unknown when the process cannot be started', async () => {
    const run = vi.mocked(processes.execFile).mockImplementation(() => { throw new TypeError('invalid executable'); });
    expect(await claudeLogin('')).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
    expect(await cliLogin('cursor', '', {})).toEqual({ signedIn: null, billing: null, plan: null });
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe('public installed CLI login facts', () => {
  const unknown = { signedIn: null, billing: null, plan: null };
  it.each([
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","token":"NON_SECRET_STAND_IN"}', args: ['auth', 'status', '--json'], expected: { signedIn: true, billing: 'plan', plan: 'max' } },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"none"}', args: ['auth', 'status', '--json'], expected: { signedIn: true, billing: 'plan', plan: 'none' } },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"console","subscriptionType":"max"}', args: ['auth', 'status', '--json'], expected: { signedIn: true, billing: 'api', plan: 'max' } },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":"api_key","subscriptionType":null}', args: ['auth', 'status', '--json'], expected: { signedIn: true, billing: 'api', plan: null } },
    { cli: 'claude-code', stdout: '{"loggedIn":true,"authMethod":null}', args: ['auth', 'status', '--json'], expected: { signedIn: true, billing: null, plan: null } },
    { cli: 'codex', stdout: 'Logged in using ChatGPT\n', args: ['login', 'status'], expected: { signedIn: true, billing: 'plan', plan: 'ChatGPT' } },
    { cli: 'codex', stdout: 'Logged in using an API key - NON_SECRET_PREVIEW', args: ['login', 'status'], expected: { signedIn: true, billing: 'api', plan: null } },
    { cli: 'cursor', stdout: '{"authenticated":true,"email":"unused@example.com","token":"NON_SECRET_STAND_IN"}', args: ['status', '--format', 'json'], expected: { signedIn: true, billing: null, plan: null } },
  ])('asks only the selected $cli and drops account details and previews', async ({ cli, stdout, args, expected }) => {
    const run = answers([{ stdout }]);
    const env = { PATH: '/stand-in/bin' };
    expect(readCliLogin(cli, stdout)).toEqual(expected);
    expect(await cliLogin(cli, '/selected/cli', env)).toEqual(expected);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.slice(0, 3)).toEqual(['/selected/cli', args, { env, timeout: 10_000, ...(cli === 'claude-code' ? {} : { maxBuffer: 16_384 }) }]);
  });

  it.each([
    ['claude-code', '{"loggedIn":false}'],
    ['codex', 'Not logged in\n'],
    ['cursor', '{"authenticated":false}'],
  ])('keeps confirmed sign-out distinct from failure for %s', async (cli, stdout) => {
    const out = { stdout, error: Object.assign(new Error('signed out'), { cmd: 'status', code: 1 }) };
    const run = answers([out, out]);
    expect(await cliLogin(cli, '/selected/cli', {})).toEqual({ signedIn: false, billing: null, plan: null });
    expect(run).toHaveBeenCalledTimes(cli === 'claude-code' ? 2 : 1);
  });

  it.each([
    ['claude-code', '{"loggedIn":"true"}'],
    ['codex', 'Could not load login: Not logged in'],
    ['codex', 'Logged in using an API key\nerror'],
    ['cursor', '{"authenticated":"false"}'],
    ['cursor', '{'],
  ])('returns unknown for malformed %s output: %s', async (cli, stdout) => {
    const run = answers([{ stdout }, { stdout }]);
    expect(readCliLogin(cli, stdout)).toEqual(unknown);
    expect(await cliLogin(cli, '/selected/cli', {})).toEqual(unknown);
    expect(run).toHaveBeenCalledTimes(cli === 'claude-code' ? 2 : 1);
  });

  it('returns unknown for unsupported identifiers without spawning any executable', async () => {
    const run = answers([]);
    for (const cli of ['gemini', 'unsupported', '']) {
      expect(readCliLogin(cli, '{"loggedIn":true}')).toEqual(unknown);
      expect(await cliLogin(cli, '/never/run', {})).toEqual(unknown);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('reads status on stderr without exposing an API key preview', async () => {
    const run = answers([{ stdout: '', stderr: 'Logged in using an API key - NON_SECRET_PREVIEW\n' }]);
    expect(await cliLogin('codex', '/selected/cli', {})).toEqual({ signedIn: true, billing: 'api', plan: null });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    { stdout: 'Not logged in', error: Object.assign(new Error('failed'), { cmd: 'status', code: 2 }) },
    { stdout: 'Not logged in', error: Object.assign(new Error('killed'), { cmd: 'status', code: 1, killed: true }) },
    { stdout: 'Not logged in', error: Object.assign(new Error('signal'), { cmd: 'status', code: 1, signal: 'SIGTERM' as const }) },
    { stdout: 'Logged in using ChatGPT', error: Object.assign(new Error('failed'), { cmd: 'status', code: 1 }) },
    { stdout: '', error: Object.assign(new Error('missing'), { cmd: 'status', code: 'ENOENT' }) },
    { stdout: 'error: unknown command status' },
  ])('leaves a failed status command unknown: $error.message $stdout', async (row) => {
    const run = answers([row]);
    expect(await cliLogin('codex', '/selected/cli', {})).toEqual(unknown);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('whose sign-in a CLI runs on', () => {
  const said = (o: Readonly<Record<string, unknown>>): string => JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'one@example.com', orgId: 'org-1', ...o });

  it('tells two accounts and two organisations apart, and holds neither name', () => {
    const one = readClaudeAccount(said({}));
    expect(readClaudeAccount(said({ subscriptionType: 'max' }))).toBe(one);
    expect(new Set([one, readClaudeAccount(said({ email: 'two@example.com' })), readClaudeAccount(said({ orgId: 'org-2' }))]).size).toBe(3);
    expect(one).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('is nobody’s where the CLI is signed out, names no account, or gives no answer', () => {
    for (const text of [said({ loggedIn: false }), said({ email: null, orgId: null }), 'error: unknown command auth', '']) expect(readClaudeAccount(text)).toBeNull();
  });
});
