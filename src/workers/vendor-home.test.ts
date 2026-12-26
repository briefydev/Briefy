import { execFile, execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { paths } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { parse } from 'smol-toml';
import { sandboxCopy, seeAdministered } from './codex-copy.js';
import { tableOf } from './codex-own.js';
import { chatHomeFor, forgetWorkerPlugins, vendorHomeFor } from './vendor-home.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(), execFile: vi.fn() }));
// paths.ts calls homedir at module load time.
vi.mock('node:os', async (real) => ({ ...(await real<typeof import('node:os')>()), homedir: vi.fn(() => '/home/test') }));

// The developer's own homes, as a machine that moved neither CLI's has them: the run's walls (`vitest.config.ts`) unset.
beforeEach(() => { vi.stubEnv('CLAUDE_CONFIG_DIR', ''); vi.stubEnv('CODEX_HOME', ''); });
afterEach(() => { vi.unstubAllEnvs(); vi.mocked(homedir).mockReturnValue('/home/test'); });

/** A developer's home holding each CLI's own sign-in, as the CLIs write them. */
const signedInEverywhere = (): string => {
  const own = mkdtempSync(join(tmpdir(), 'own-'));
  const files: Readonly<Record<string, string>> = {
    '.claude/.credentials.json': JSON.stringify({ claudeAiOauth: { accessToken: 'claude-live', refreshToken: 'claude-one' } }),
    '.codex/auth.json': JSON.stringify({ tokens: { access_token: 'codex-live', refresh_token: 'codex-one' } }),
    '.codex/config.toml': 'model = "gpt-test"\n',
    '.copilot/config.json': JSON.stringify({ github_token: 'gho_yourownlogin00000000000000000000000' }),
    '.cursor/cli-config.json': JSON.stringify({ authInfo: { email: 'you@example.com' } }),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(own, path, '..'), { recursive: true });
    writeFileSync(join(own, path), text);
  }
  vi.mocked(homedir).mockReturnValue(own);
  return own;
};

/** Every file under a folder, by its path in it. */
const filesIn = (dir: string): readonly string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1));

// Task row 106: Anthropic's terms — "developers may not collect, store, or intermediate Claude.ai credentials or session
// tokens" — and every other vendor's own way: no home is given a copy of a sign-in, and nothing asks the Keychain.
describe('an agent’s home holds no login of yours', () => {
  it.each(['vendor', 'nested'])('never clears a native sign-in through a linked %s directory while seeding', (alias) => {
    const root = mkdtempSync(join(tmpdir(), 'native-seed-'));
    vi.stubEnv('BRIEFY_HOME', join(root, 'briefy'));
    const profile = join(root, 'private-profile');
    mkdirSync(profile);
    writeFileSync(join(profile, 'auth.json'), 'synthetic native sign-in');
    if (alias === 'vendor') {
      mkdirSync(join(root, 'briefy'));
      symlinkSync(root, join(root, 'briefy', 'vendor'));
      mkdirSync(join(root, 'opencode-7', 'data'), { recursive: true });
      symlinkSync(profile, join(root, 'opencode-7', 'data', 'opencode'));
    } else {
      const home = join(root, 'briefy', 'vendor', 'opencode-7');
      mkdirSync(join(home, 'data'), { recursive: true });
      symlinkSync(profile, join(home, 'data', 'opencode'));
    }
    vendorHomeFor('opencode-7', 'opencode');
    expect(readFileSync(join(profile, 'auth.json'), 'utf8')).toBe('synthetic native sign-in');
  });

  it.each(['claude-code', 'codex', 'copilot', 'cursor'] as const)('%s: nothing of your sign-in is copied in, and the Keychain is never asked', (cli) => {
    signedInEverywhere();
    const home = vendorHomeFor(`${cli}-row106-test`, cli) ?? '';
    const there = filesIn(home);
    for (const secret of ['claude-live', 'claude-one', 'codex-live', 'codex-one', 'gho_yourownlogin', 'you@example.com']) {
      expect(there.map((f) => readFileSync(join(home, f), 'utf8')).some((text) => text.includes(secret))).toBe(false);
    }
    expect(there).not.toContain('.credentials.json');
    expect(there).not.toContain('auth.json');
    expect(execFileSync).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('copies your Codex settings file, which is no login — your model and servers, as you set them', () => {
    signedInEverywhere();
    const home = vendorHomeFor('codex-settings-test', 'codex') ?? '';
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('model = "gpt-test"\n');
  });

  // Task row 26 (owner 2026-10-01): Gemini's copy kept your Google refresh token; Google no longer takes the CLI's own
  // sign-in, so none of it is copied, and a copy an older Briefy left in a home is taken away.
  it("takes away the Gemini sign-in an older Briefy left in a home", () => {
    const home = vendorHomeFor('gemini-old-test', 'gemini') ?? '';
    mkdirSync(join(home, '.gemini'), { recursive: true });
    writeFileSync(join(home, '.gemini', 'oauth_creds.json'), 'a copy an older Briefy wrote');
    vendorHomeFor('gemini-old-test', 'gemini');
    expect(existsSync(join(home, '.gemini', 'oauth_creds.json'))).toBe(false);
  });

  // Task row 49: OpenCode's `auth.json` and Amp's `secrets.json` are every key you signed each in with.
  it.each([
    ['opencode', join('data', 'opencode', 'auth.json')],
    ['amp', join('data', 'amp', 'secrets.json')],
  ] as const)("takes away the copy of %s's keys a home was given before", (cli, copied) => {
    const home = vendorHomeFor(`${cli}-old-test`, cli) ?? '';
    mkdirSync(join(home, copied, '..'), { recursive: true });
    writeFileSync(join(home, copied), 'a copy an older Briefy wrote');
    vendorHomeFor(`${cli}-old-test`, cli);
    expect(existsSync(join(home, copied))).toBe(false);
  });
});

describe('your Codex settings in a sandboxed home', () => {
  const SERVERS = '[mcp_servers.notes]\ncommand = "notes"\ntool_timeout_sec = 1.0\nstartup_timeout_sec = 20\n[mcp_servers.notes.env]\nNOTES_KEY = "stays"\n';
  const PROVIDERS = '[model_providers.acme]\nname = "Acme"\nbase_url = "https://user:secret-a@llm.acme.test/v1"\nenv_key = "ACME_KEY"\nwire_api = "responses"\nexperimental_bearer_token = "secret-b"\n[model_providers.acme.http_headers]\nx-key = "secret-c"\n[model_providers.acme.query_params]\nkey = "secret-d"\n[model_providers.acme.auth]\ncommand = "sign"\nargs = ["secret-e"]\n';
  const YOURS = `model = "gpt-test"\nmodel_provider = "acme"\n${PROVIDERS}${SERVERS}`;
  /** Your own settings file, holding `text`. */
  const yours = (text: string): string => {
    const file = join(signedInEverywhere(), '.codex', 'config.toml');
    writeFileSync(file, text);
    return file;
  };
  const copyIn = (home: string | null): string => readFileSync(join(home ?? '', 'config.toml'), 'utf8');

  it.each([
    ['a worker', () => Promise.resolve(vendorHomeFor('codex-providers-test', 'codex'))],
    ['a chat', async () => { const made = await chatHomeFor('chat-codex', 'codex'); return made.ok ? made.value : null; }],
  ] as const)('hold nothing that signs %s in to a provider of yours, and all the rest as you set it', async (_who, homeOf) => {
    const file = yours(YOURS), copy = copyIn(await homeOf());
    expect(copy).not.toContain('secret-');
    expect(parse(copy)).toEqual({ ...parse(`model = "gpt-test"\nmodel_provider = "acme"\n${SERVERS}`), model_providers: { acme: { name: 'Acme', env_key: 'ACME_KEY', wire_api: 'responses' } } });
    expect(copy).toMatch(/tool_timeout_sec = 1\.0\nstartup_timeout_sec = 20\n/u);
    expect(readFileSync(file, 'utf8')).toBe(YOURS);
  });

  it('are your own file, letter for letter, where the CLI runs with no sandbox', () => {
    yours(YOURS);
    expect(copyIn(vendorHomeFor('codex-open-test', 'codex', undefined, { open: true }))).toBe(YOURS);
  });

  it.each(['requirements.toml', 'managed_config.toml'])('keep whole the provider that an administrator’s %s puts Codex on, and no other', async (name) => {
    const system = mkdtempSync(join(tmpdir(), 'system-'));
    writeFileSync(join(system, name), 'model_provider = "acme"\n');
    await seeAdministered(system);
    const copy = parse(sandboxCopy(`${YOURS}[model_providers.other]\nname = "Other"\nexperimental_bearer_token = "secret-f"\n`));
    await seeAdministered();
    expect(copy['model_providers']).toEqual({ ...tableOf(parse(YOURS)['model_providers']), other: { name: 'Other' } });
  });

  it('start nothing where they cannot be read, and the reason says so', async () => {
    // The fault is on the line of a token, with others around it.
    yours('[model_providers.acme]\nexperimental_bearer_token = "secret-a" "secret-b"\nenv_key = "secret-c"\n');
    const reason = /^your Codex config\.toml could not be read \(line 2, column \d+\), so no sandboxed Codex starts on it$/u;
    const seeded = attempt(() => vendorHomeFor('codex-unread-test', 'codex'));
    expect(seeded.ok ? '' : seeded.error.message).toMatch(reason);
    expect(inspect(seeded)).not.toContain('secret-');
    const made = await chatHomeFor('chat-codex', 'codex');
    expect(made.ok ? '' : made.error).toContain('config.toml could not be read (line 2, column ');
    expect(inspect(made)).not.toContain('secret-');
  });
});

// The chat's Codex writes its home from inside the sandbox: what it leaves there takes no write of the daemon's elsewhere.
describe('a chat’s own home', () => {
  /** A folder of yours holding a file by the settings' name, the chat's home under a fresh Briefy home, and your settings. */
  const planted = (): { readonly yours: string; readonly home: string } => {
    signedInEverywhere();
    const yours = join(mkdtempSync(join(tmpdir(), 'chat-home-')), 'yours');
    mkdirSync(yours, { mode: 0o755 });
    writeFileSync(join(yours, 'config.toml'), 'your own file\n');
    const home = join(paths.home, 'vendor', 'chat-codex');
    rmSync(home, { recursive: true, force: true });
    mkdirSync(dirname(home), { recursive: true });
    return { yours, home };
  };
  const untouched = (yours: string): void => {
    expect(readFileSync(join(yours, 'config.toml'), 'utf8')).toBe('your own file\n');
    expect(statSync(yours).mode & 0o777).toBe(0o755);
  };

  it('is made a folder of its own where a link stood in its place, and nothing it pointed at is written', async () => {
    const { yours, home } = planted();
    symlinkSync(yours, home);
    expect(await chatHomeFor('chat-codex', 'codex')).toEqual({ ok: true, value: home });
    untouched(yours);
    expect(lstatSync(home).isDirectory()).toBe(true);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('model = "gpt-test"\n');
  });

  it.each([
    ['a link', (file: string, to: string): void => { symlinkSync(to, file); }],
    ['a second name', (file: string, to: string): void => { linkSync(to, file); }],
  ])('writes your settings over %s left in their place, never through it', async (_kind, plant) => {
    const { yours, home } = planted();
    mkdirSync(home);
    plant(join(home, 'config.toml'), join(yours, 'config.toml'));
    expect((await chatHomeFor('chat-codex', 'codex')).ok).toBe(true);
    untouched(yours);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('model = "gpt-test"\n');
  });
});

// Task row 86: the plugins a worker's CLI fetched before it was told not to, kept in a home its id uses for good.
describe('a worker home’s plugin downloads', () => {
  it.each(['vendor', 'home'])('leaves a profile’s files intact through a linked %s directory', async (alias) => {
    const root = mkdtempSync(join(tmpdir(), 'native-plugins-'));
    const profile = join(root, 'codex-3');
    mkdirSync(join(profile, 'plugins'), { recursive: true });
    const sentinel = join(profile, 'plugins', 'kept');
    writeFileSync(sentinel, 'native profile data');
    const vendor = join(root, 'vendor');
    if (alias === 'vendor') symlinkSync(root, vendor);
    else {
      mkdirSync(vendor);
      symlinkSync(profile, join(vendor, 'codex-3'));
    }
    expect(await forgetWorkerPlugins(vendor)).toEqual([]);
    expect(readFileSync(sentinel, 'utf8')).toBe('native profile data');
  });

  it('go from every worker’s home, and from no room’s, and nothing else of the home goes', async () => {
    const vendor = mkdtempSync(join(tmpdir(), 'vendor-'));
    const made = ['codex-3/plugins/cache', 'codex-3/cache/remote_plugin_catalog', 'codex-3/sessions', 'claude-code-2/plugins/marketplaces', 'claude-code-2/projects', 'room-9/plugins/cache', 'codex/plugins'];
    for (const dir of made) mkdirSync(join(vendor, dir), { recursive: true });
    expect([...(await forgetWorkerPlugins(vendor))].sort()).toEqual(['claude-code-2', 'codex-3']);
    expect(made.map((dir) => existsSync(join(vendor, dir)))).toEqual([false, false, true, false, true, true, true]);
    expect(await forgetWorkerPlugins(vendor)).toEqual([]);
  });
});
