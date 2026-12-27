// Keyless rooms (task row 26): a door that masks its login hands the room a placeholder and the daemon's forwarder, and
// never the key you gave its rooms — in no variable it is started with, and in no file of the room's home.
// Cursor's masks none: its CLI is started with the key itself, which is still in no file of the home.
import { describe, expect, it, vi } from 'vitest';
import { request } from 'node:http';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { aiderHome } from './aider-room.js';
import { ampHome } from './amp-room.js';
import { codexBilling, codexOnToken, configFlags, openaiMasks, useOpenaiToken } from './openai-plan.js';
import { copilotHome } from './copilot-room.js';
import { cursorHome } from './cursor-room.js';
import { rawSpawn, tempDir } from './fixture.js';
import { geminiHome } from './gemini-room.js';
import { opencodeHome } from './opencode-room.js';
import { kiloHome } from './kilo-room.js';
import { piHome } from './pi-room.js';
import { droidHome } from './droid-room.js';
import { qwenHome } from './qwen-room.js';
import { kimiHome } from './kimi-room.js';
import { grokHome } from './grok-room.js';
import { crushHome } from './crush-room.js';
import { gooseHome } from './goose-room.js';
import type { Masked } from './login-mask.js';
import { capabilityNamed } from '../evals/kit.js';
import { authoritiesOf, onwardOf, sendOnward } from './onward.js';
import { variablesOf } from './pty.js';
import { roomAuthority } from './room-authority.js';
import { asGiven, bundleLogin, doorLogin, roomDoor, type Readied } from './room-door.js';
import * as terminal from './room-terminal.js';

const SEALED = 'the-sealed-key-0123456789abcdef';
const MASKED: Masked = { url: 'http://127.0.0.1:4100', placeholder: 'briefy-masked-0123', forget: () => undefined };
/** A room authority's certificate, as the door hands one to a room met at a TLS door. */
const CA = '-----BEGIN CERTIFICATE-----\nroom\n-----END CERTIFICATE-----\n';

/** Every file under `dir`, as one text: what a process in the room could read of its home. */
const allText = (dir: string): string =>
  readdirSync(dir)
    .map((name) => join(dir, name))
    .map((path) => (statSync(path).isDirectory() ? allText(path) : readFileSync(path, 'utf8')))
    .join('\n');

/** Nothing the room starts with or can read of its home holds the sealed key. */
const holdsNoKey = (env: Readonly<Record<string, string>>, home: string): void => {
  expect([JSON.stringify(env), allText(home)].join('\n')).not.toContain(SEALED);
};

/** A room's home, readied as the door readies it, with a sealed key and the given mask. */
const readied = async (masked: Masked | null): Promise<Readied> => {
  const home = await tempDir();
  return { home, facts: join(home, 'facts'), cwd: await tempDir(), token: SEALED, masked };
};

describe('a door that masks its login', () => {
  it('starts Cursor with its documented API-key environment, never writing the key into its home', async () => {
    const r = await readied(MASKED);
    writeFileSync(join(r.home, 'cli-config.json'), JSON.stringify({ model: 'yours', network: { keep: 1 } }));
    const env = cursorHome(r);
    expect(env).toMatchObject({ CURSOR_API_KEY: SEALED, AGENT_CLI_CREDENTIAL_STORE: 'memory' });
    expect(env).not.toHaveProperty('CURSOR_AUTH_TOKEN');
    expect(env).not.toHaveProperty('CURSOR_API_ENDPOINT');
    expect(JSON.parse(readFileSync(join(r.home, 'cli-config.json'), 'utf8'))).toEqual({ model: 'yours', network: { keep: 1, useHttp1ForAgent: true } });
    expect(allText(r.home)).not.toContain(SEALED);
  });

  it('starts Gemini on a placeholder and the forwarder as its base URL, on the key path', async () => {
    const r = await readied(MASKED);
    const env = geminiHome(r);
    expect(env).toMatchObject({ GEMINI_API_KEY: MASKED.placeholder, GOOGLE_GEMINI_BASE_URL: MASKED.url });
    expect(JSON.parse(readFileSync(join(r.home, '.gemini', 'settings.json'), 'utf8'))).toMatchObject({ security: { auth: { selectedType: 'gemini-api-key' } } });
    holdsNoKey(env, r.home);
  });

  it('starts Amp and OpenCode on a placeholder, trusting their own authority for the TLS door (P6, traced on fakes)', async () => {
    const ca = '-----BEGIN CERTIFICATE-----\nroom\n-----END CERTIFICATE-----\n';
    const amp = await readied({ ...MASKED, ca });
    const ampEnv = ampHome(amp);
    expect(ampEnv).toMatchObject({ AMP_API_KEY: MASKED.placeholder, NODE_EXTRA_CA_CERTS: join(amp.home, 'briefy-room-ca.pem') });
    holdsNoKey(ampEnv, amp.home);
    const open = await readied({ ...MASKED, ca });
    const openEnv = opencodeHome(open);
    expect(openEnv).toMatchObject({ OPENCODE_API_KEY: MASKED.placeholder, NODE_EXTRA_CA_CERTS: join(open.home, 'briefy-room-ca.pem') });
    holdsNoKey(openEnv, open.home);
  });

  it('starts Kilo on a placeholder, trusting its own authority for the TLS door, its config the room’s alone', async () => {
    const r = await readied({ ...MASKED, ca: CA });
    const env = kiloHome(r);
    expect(env).toMatchObject({ KILO_API_KEY: MASKED.placeholder, NODE_EXTRA_CA_CERTS: join(r.home, 'briefy-room-ca.pem'), KILO_TELEMETRY_LEVEL: 'off' });
    expect(JSON.parse(readFileSync(join(r.home, 'config', 'kilo.json'), 'utf8'))).toEqual({ autoupdate: false, share: 'disabled' });
    holdsNoKey(env, r.home);
  });

  it('starts Pi, Droid, Qwen and Kimi on a placeholder, trusting their own authority for the TLS door', async () => {
    for (const [home, key] of [[piHome, 'ANTHROPIC_API_KEY'], [droidHome, 'FACTORY_API_KEY'], [qwenHome, 'OPENAI_API_KEY'], [kimiHome, 'KIMI_API_KEY']] as const) {
      const r = await readied({ ...MASKED, ca: CA });
      const env = home(r);
      expect(env).toMatchObject({ [key]: MASKED.placeholder, NODE_EXTRA_CA_CERTS: join(r.home, 'briefy-room-ca.pem') });
      holdsNoKey(env, r.home);
    }
  });

  it('starts Grok on a placeholder, trusting a bundle of the public roots with its own authority after them', async () => {
    const r = await readied({ ...MASKED, ca: CA });
    const env = grokHome(r);
    expect(env).toMatchObject({ XAI_API_KEY: MASKED.placeholder, SSL_CERT_FILE: join(r.home, 'briefy-room-ca-bundle.pem') });
    const bundle = readFileSync(join(r.home, 'briefy-room-ca-bundle.pem'), 'utf8');
    expect(bundle.endsWith(CA)).toBe(true);
    expect(bundle.startsWith(rootCertificates[0] ?? 'none')).toBe(true);
    holdsNoKey(env, r.home);
  });

  it.each([['NODE_EXTRA_CA_CERTS', doorLogin], ['SSL_CERT_FILE', bundleLogin]] as const)('gives an open session the user’s own authorities beside the room’s, in %s', async (name, login) => {
    const yours = roomAuthority(['corp.test'], 'yours').pem.trim(), file = join(await tempDir(), 'corp.pem'), started = vi.spyOn(terminal, 'roomTerminal').mockImplementation(() => { throw new Error('nothing is started here'); });
    writeFileSync(file, yours);
    const masks = { ready: () => Promise.resolve(), mask: () => ({ ...MASKED, ca: CA }), leases: () => [], revoke: () => 0 };
    const door = roomDoor({ cli: 'stand-in', versions: { oldest: '1.0.0', proven: '1.0.0' }, update: '', home: (r) => login(r, 'A_KEY'), args: () => [], titles: null, floor: 'ask', masked: asGiven(masks) })(capabilityNamed('amp', 'api', []));
    const trusted = async (workerId: string): Promise<string> => {
      const cwd = await tempDir();
      expect(() => door.open({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId, vendorHome }, { session: '', resume: false, cli: { file: '/stand-in', version: '1.0.0', note: '' }, token: SEALED, told: () => undefined })).toThrow('nothing is started');
      return readFileSync(variablesOf(started.mock.lastCall?.[0].env ?? {})[name] ?? '', 'utf8');
    };
    const vendorHome = await tempDir(), stop = sendOnward('w-open', onwardOf({}, await authoritiesOf({ REQUESTS_CA_BUNDLE: file }, '/')));
    try {
      expect(await trusted('w-open')).toContain(`${yours}\n${CA}`);
      expect(await trusted('w-sandboxed')).not.toContain(yours);
    } finally { stop(); started.mockRestore(); }
  });

  it('starts Goose on a placeholder and the forwarder as its Anthropic host', async () => {
    const r = await readied(MASKED);
    const env = gooseHome(r);
    expect(env).toMatchObject({ ANTHROPIC_API_KEY: MASKED.placeholder, ANTHROPIC_HOST: MASKED.url });
    holdsNoKey(env, r.home);
  });

  it('starts Aider on a placeholder and the forwarder as its Anthropic base URL (P6, traced on fakes)', async () => {
    const r = await readied(MASKED);
    const env = aiderHome(r);
    expect(env).toEqual({ ANTHROPIC_API_KEY: MASKED.placeholder, ANTHROPIC_BASE_URL: MASKED.url });
    holdsNoKey(env, r.home);
  });

  it('gives Amp, OpenCode, Aider and the later rooms no login at all where the room holds no mask', async () => {
    const r = await readied(null);
    for (const env of [ampHome(r), opencodeHome(r), aiderHome(r), kiloHome(r), piHome(r), droidHome(r), qwenHome(r), kimiHome(r), grokHome(r), crushHome(r), gooseHome(r)]) expect(Object.keys(env).filter((k) => /(?:API_KEY|TOKEN)$|CA_CERTS|CERT_FILE|BASE_URL/u.test(k))).toEqual([]);
    holdsNoKey({}, r.home);
  });

  // Task row 106: Codex runs on a token Briefy holds — its plan, or your key — never on Codex's own `auth.json`. The
  // process is given OpenAI's provider setup, the daemon's forwarder as its address and a placeholder for the token.
  it('gives Codex a placeholder on Briefy’s own token: the forwarder as its provider, the token in no file and no env', async () => {
    useOpenaiToken({ token: () => Promise.resolve(SEALED), held: () => true, lapsed: () => false });
    await openaiMasks.ready();
    const home = await tempDir();
    const login = codexOnToken('w-codex');
    const flags = configFlags(login.config).join(' ');
    expect(flags).toContain('model_provider="briefy_openai"');
    expect(flags).toMatch(/model_providers\.briefy_openai\.base_url="http:\/\/127\.0\.0\.1:\d+\/v1"/u);
    expect(flags).toContain('model_providers.briefy_openai.requires_openai_auth=false');
    expect(flags).toContain('model_providers.briefy_openai.wire_api="responses"');
    expect(Object.keys(login.env)).toEqual(['BRIEFY_OPENAI_TOKEN']);
    holdsNoKey(login.env, home);
    expect(flags).not.toContain(SEALED);
    expect(openaiMasks.leases().map((l) => l.who)).toContain('w-codex');
    login.forget();
    useOpenaiToken(null);
  });

  // Task row 125: a plan Briefy holds that lapsed fell to your key without a word. Held, it never does: the call is refused
  // with the way back, while a key sits in the shell.
  it('never moves Codex to your key while a plan is held — a lapsed one is refused with the way back', async () => {
    const was = process.env['OPENAI_API_KEY'];
    process.env['OPENAI_API_KEY'] = 'sk-your-own-0123456789abcdef';
    useOpenaiToken(null);
    expect(codexBilling()).toBe('api');
    useOpenaiToken({ token: () => Promise.resolve(null), held: () => true, lapsed: () => true });
    expect(codexBilling()).toBe('plan');
    await openaiMasks.ready();
    const login = codexOnToken('w-codex-lapsed');
    const base = /base_url="([^"]+)"/u.exec(configFlags(login.config).join(' '))?.[1] ?? '';
    const said = await new Promise<string>((resolve) => {
      request(new URL(`${base}/responses`), { method: 'POST', headers: { authorization: `Bearer ${login.env['BRIEFY_OPENAI_TOKEN'] ?? ''}` } }, (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
        res.on('end', () => { resolve(`${String(res.statusCode)} ${body}`); });
      }).end('{}');
    });
    expect(said).toMatch(/^403 .*sign-in lapsed/u);
    login.forget();
    useOpenaiToken(null);
    if (was === undefined) delete process.env['OPENAI_API_KEY'];
    else process.env['OPENAI_API_KEY'] = was;
  });

  it('starts Copilot on a placeholder, trusting its own authority for the TLS door — no address, the proxy finds it', async () => {
    const r = await readied({ ...MASKED, ca: '-----BEGIN CERTIFICATE-----\nroom\n-----END CERTIFICATE-----\n' });
    const env = copilotHome(r);
    expect(env).toMatchObject({ COPILOT_GITHUB_TOKEN: MASKED.placeholder, NODE_EXTRA_CA_CERTS: join(r.home, 'briefy-room-ca.pem') });
    expect(readFileSync(join(r.home, 'briefy-room-ca.pem'), 'utf8')).toContain('room');
    holdsNoKey(env, r.home);
  });

  it('gives the room no login at all where no placeholder could be made — never the key instead', async () => {
    const cursor = cursorHome({ ...await readied(null), token: null });
    const gemini = geminiHome(await readied(null));
    const copilot = copilotHome(await readied(null));
    expect([JSON.stringify(cursor), JSON.stringify(gemini), JSON.stringify(copilot)].join('\n')).not.toContain(SEALED);
    expect(Object.keys(cursor)).not.toContain('CURSOR_AUTH_TOKEN');
    expect(Object.keys(gemini)).not.toContain('GEMINI_API_KEY');
    expect(Object.keys(copilot)).not.toContain('COPILOT_GITHUB_TOKEN');
  });
});
