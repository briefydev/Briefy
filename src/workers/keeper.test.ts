// Real processes, real hooks and the OS jail: disconnect and reattach without replacing the CLI.
import { z } from 'zod';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import { request as httpRequest } from 'node:http';
import { chmodSync, statSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createBus } from '../core/events.js';
import { describe, expect, it, vi } from 'vitest';
import { basename, join } from 'node:path';
import { ok } from '../core/result.js';
import { self } from '../core/runtime.js';
import { screenResult } from '../core/rpc.js';
import { keeperPeer, type KeeperPeer } from './keeper-peer.js';
import { cliPid, endRooms, holderAt, keeperOwner } from './keeper-fixture.js';
import { keeperPacket } from './keeper-packet.js';
import { claimOf, GENERATION, placeOf, PROTOCOL, type Place } from './keeper-place.js';
import { holderCommand } from './keeper-snapshot.js';
import { BORN } from './owner-mark.js';
import { environmentsOf } from './process-env.js';
import { contactKeeper } from './keeper-contact.js';
import { workerEnv } from './env.js';
import { rawSpawn, tempDir, until } from './fixture.js';
import { standInCli } from './room-fixture.js';
import { detectJailBackend, jailFor } from './jail.js';
import { onHost, signalPid } from './jail-fixture.js';
import { answersOf, watchHooks, writeWhole, type HookWatch } from './hooks.js';

vi.mock(import('node:fs'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});

const fs = await vi.importActual<typeof import('node:fs')>('node:fs');

const WAIT_MS = 15_000;
const STEP_MS = 20;
const runAs = (verb: 'keeper' | 'daemon'): { readonly file: string; readonly args: readonly string[] } => {
  const command = self(verb);
  const binary = process.env['BRIEFY_KEEPER_BINARY'];
  return binary === undefined ? command : { file: binary, args: [verb] };
};
/** A claim on `home`'s holder, as `claim` says it — the daemon's, by default — and what the holder answered. */
const claimed = (home: string, forbidden: () => string | null, claim?: Readonly<Record<string, unknown>>): Promise<{ readonly peer: KeeperPeer; readonly ok: boolean }> => new Promise((resolve, reject) => {
  const place = placeOf(PROTOCOL, home);
  const socket = createConnection(place.socket);
  socket.once('error', reject);
  socket.once('connect', () => {
    const peer = keeperPeer(socket, (method) => Promise.resolve(ok(method === 'token' ? { token: null, held: false, lapsed: false } : method === 'judge' ? forbidden() : null)), () => undefined);
    void peer.call('claim', claim ?? claimOf(PROTOCOL, readFileSync(place.token, 'utf8'))).then((answer) => { resolve({ peer, ok: answer.ok }); });
  });
});
/** A holder over the checkout, or from a bundle made under `holders` — and that bundle's folder. */
const holderFrom = async (from: 'checkout' | 'bundle', holders: string): Promise<{ readonly command: { readonly file: string; readonly args: readonly string[] }; readonly bundle: string | null }> => {
  if (from === 'checkout') return { command: runAs('keeper'), bundle: null };
  const made = await holderCommand({ bundle: true, at: holders });
  if (!made.ok) throw new Error(made.error);
  return { command: made.value, bundle: made.value.from };
};
/** What the holder says it runs from, and the bundles there once the same code is bundled again. */
const runsFrom = async (place: Place, holders: string): Promise<readonly unknown[]> => {
  const said = await contactKeeper(place, 'identity');
  const from = said.ok ? z.object({ from: z.string().nullable() }).parse(said.value).from : said.error;
  if (from === null) return [null, []];
  await holderCommand({ bundle: true, at: holders });
  return [from, readdirSync(holders)];
};
const connect = async (home: string, forbidden: () => string | null): Promise<KeeperPeer> => (await claimed(home, forbidden)).peer;

/** Publish whole, as a CLI hook does: the keeper may read a request the instant its name exists. */
const offlineRequest = (facts: string): void => {
  mkdirSync(facts, { recursive: true });
  writeWhole(join(facts, 'PreToolUse.offline.req'), JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo offline' } }));
};

describe('resident room containment', () => {
  it('publishes a complete offline request even if the keeper looks between file creation and writing', async () => {
    const facts = join(await tempDir(), 'briefy');
    const request = join(facts, 'PreToolUse.offline.req');
    const answer = join(answersOf(facts), 'PreToolUse.offline.ans');
    let watch: HookWatch | undefined;
    // Another process can sweep after open(O_CREAT), before write, even during writeFileSync.
    const writing = vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
      if (typeof file !== 'string' || !file.startsWith(request)) {
        fs.writeFileSync(file, data, options);
        return;
      }
      fs.writeFileSync(file, '', options);
      watch = watchHooks(facts, () => Promise.resolve({ permissionDecision: 'deny', permissionDecisionReason: 'the owner daemon is gone' }), 'pass');
      fs.writeFileSync(file, data);
    });
    try {
      offlineRequest(facts);
      expect(await until(() => existsSync(answer), WAIT_MS)).toBe(true);
      expect(readFileSync(answer, 'utf8')).toContain('"permissionDecision":"deny"');
    } finally {
      watch?.close();
      writing.mockImplementation(fs.writeFileSync);
    }
  });

  // Over the checkout, and from the frozen bundle a holder runs from now (scale step 3): the same room, every call.
  onHost.each(['checkout', 'bundle'] as const)('keeps the CLI, refuses disconnected tool calls and reads the new daemon’s rules (%s)', async (from) => {
    const root = await tempDir();
    const home = join(root, 'home');
    const cwd = join(root, 'repo');
    mkdirSync(home); mkdirSync(cwd);
    // A skill of yours with a key file in it, in the folder your CLI is told to use: the holder lays it out before the CLI starts, and says what stays out.
    mkdirSync(join(home, 'own-config', 'skills', 'deploy'), { recursive: true });
    writeFileSync(join(home, 'own-config', 'skills', 'deploy', 'SKILL.md'), '# deploy');
    writeFileSync(join(home, 'own-config', 'skills', 'deploy', '.env'), 'KEY=k');
    const cli = standInCli(root);
    const starts = join(root, 'starts');
    writeFileSync(cli, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(starts)}, String(process.pid) + '\\n'); require('node:fs').writeFileSync(${JSON.stringify(join(root, 'proxy'))}, process.env.HTTPS_PROXY);\n${readFileSync(cli, 'utf8')}`);
    chmodSync(cli, 0o700);
    const { command, bundle } = await holderFrom(from, join(root, 'holders'));
    const child = spawn(command.file, [...command.args], { cwd: home, env: { ...workerEnv(), BRIEFY_HOME: home, HOME: home, CLAUDE_CONFIG_DIR: join(home, 'own-config'), CODEX_HOME: join(home, 'own-codex') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (bytes: Buffer) => { errors += bytes.toString(); });
    let peer: KeeperPeer | null = null;
    let owner: ChildProcess | null = null;
    let maskedPid = 0;
    let firstHostPid = 0;
    const maskedCli = join(cwd, 'masked-cli');
    try {
      const place = placeOf(PROTOCOL, home);
      expect(await until(() => existsSync(place.socket), WAIT_MS), errors).toBe(true);
      const backend = detectJailBackend();
      if (!backend.ok) throw new Error(backend.error);
      const jail = { backend: backend.value, worktree: cwd, home, writable: [], guarded: [], denied: [], vendor: [join(home, 'vendor', 'room-1')], net: 'proxied' as const, doors: [21001] };
      const options = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId: 'room-1', bus: createBus(), vendorHome: join(home, 'vendor', 'room-1'), jail: jailFor(jail) };
      const packet = keeperPacket(options, { session: 'the-session', resume: false, cli: { file: cli, version: '2.1.296', note: '' }, token: null, first: 'write allowed.txt first', told: () => undefined }, { adapter: 'claude-code', jail });
      const record = join(cwd, 'login-record.json');
      const maskedHome = join(home, 'vendor', 'room-2');
      // Written beside it and renamed: the test reads the record the instant its name exists.
      writeFileSync(maskedCli, `#!${process.execPath}\nconst fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(`${record}.part`)}, JSON.stringify({pid:process.pid,stamp:require('node:crypto').randomUUID(),token:process.env.COPILOT_GITHUB_TOKEN,proxy:process.env.HTTPS_PROXY,ca:fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS,'utf8')})); fs.renameSync(${JSON.stringify(`${record}.part`)}, ${JSON.stringify(record)}); process.stdin.resume(); setInterval(()=>{},1000);`);
      chmodSync(maskedCli, 0o700);
      const maskedPacket = { ...packet, adapter: 'copilot', workerId: 'room-2', vendorHome: maskedHome, jail: { ...packet.jail, vendor: [maskedHome] }, room: { ...packet.room, cli: { file: maskedCli, version: '1.0.89', note: '' }, token: 'github_pat_test_holder', first: null } };
      owner = keeperOwner(home, [packet, maskedPacket]);
      owner.stderr?.on('data', (bytes: Buffer) => { errors += bytes.toString(); });
      const seen = async (words: string): Promise<boolean> => {
        const answer = await peer?.call('view', { workerId: 'room-1' });
        if (answer?.ok !== true) return false;
        const screen = screenResult.parse(answer.value);
        return screen.rows.map((row) => row.map((c) => c.t).join('')).join('\n').includes(words);
      };
      const waitFor = (words: string): Promise<void> =>
        vi.waitFor(async () => {
          expect(await seen(words), errors).toBe(true);
        }, { timeout: WAIT_MS, interval: STEP_MS });
      expect([statSync(place.socket).mode & 0o777, statSync(place.token).mode & 0o777]).toEqual([0o600, 0o600]);
      expect(await until(() => existsSync(join(cwd, 'allowed.txt')), WAIT_MS)).toBe(true);
      expect(errors).toContain('told the daemon: your skill deploy comes without .env: the sandbox does not read them where they are kept');
      const recorded = await until(() => existsSync(record), WAIT_MS);
      if (!recorded) {
        peer = await connect(home, () => null);
        errors += JSON.stringify(await peer.call('view', { workerId: 'room-2' }));
      }
      expect(recorded, errors).toBe(true);
      const loginShape = z.object({ pid: z.number(), stamp: z.string(), token: z.string(), proxy: z.string(), ca: z.string() });
      const login = loginShape.parse(JSON.parse(readFileSync(record, 'utf8')));
      expect(login.token).not.toBe(maskedPacket.room.token);
      expect(login.ca).toContain('BEGIN CERTIFICATE');
      const firstPid = readFileSync(starts, 'utf8');
      firstHostPid = cliPid(cli);
      maskedPid = cliPid(maskedCli);
      expect(firstHostPid).toBeGreaterThan(0); expect(maskedPid).toBeGreaterThan(0);
      const lost = new Promise<void>((resolve) => { owner?.once('exit', () => { resolve(); }); });
      owner.kill('SIGKILL'); await lost;
      // The room says Briefy started it with no daemon left above it: in its own environment, or its holder's where that is kept back.
      expect([...(await environmentsOf([firstHostPid, child.pid].filter((pid) => pid !== undefined), [BORN])).values()].some((said) => said.has(BORN))).toBe(true);
      // The CLI is driven directly while its authority is absent, as a still-running turn would be.
      const facts = join(home, 'vendor', 'room-1', 'briefy');
      offlineRequest(facts);
      const answer = join(home, 'answers', 'room-1', 'PreToolUse.offline.ans');
      expect(await until(() => existsSync(answer), WAIT_MS)).toBe(true);
      expect(readFileSync(answer, 'utf8')).toContain('\"deny\"');
      const proxy = new URL(readFileSync(join(root, 'proxy'), 'utf8'));
      const refused = await new Promise<number>((resolve, reject) => {
        const call = httpRequest({ host: proxy.hostname, port: proxy.port, method: 'CONNECT', path: 'not-allowed.example:443', headers: { 'proxy-authorization': 'Basic ' + Buffer.from('room-1:x').toString('base64') } });
        call.once('connect', (res, socket) => { socket.destroy(); resolve(res.statusCode ?? 0); });
        call.once('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); });
        call.once('error', reject); call.end();
      });
      expect(refused).toBe(403);
      // The profile must be built in the holder's home, as it is in production, not the test runner's other home.
      const probe = `import {jailFor} from ${JSON.stringify(new URL('./jail.ts', import.meta.url).pathname)};
import {spawnSync} from 'node:child_process';
const p=jailFor(${JSON.stringify(jail)}).wrap(process.execPath,['-e',${JSON.stringify(`const s=require('node:net').connect(${JSON.stringify(place.socket)}); s.on('connect',()=>process.exit(0)); s.on('error',()=>process.exit(1));`)}]);
process.exit(spawnSync(p.file,p.args,{cwd:${JSON.stringify(cwd)}}).status ?? 1);`;
      expect(spawnSync(process.execPath, ['-e', probe], { cwd, env: { ...workerEnv(), BRIEFY_HOME: home }, timeout: WAIT_MS }).status).not.toBe(0);
      peer = await connect(home, () => 'never do this');
      // It says what it runs from — the bundle's folder, which the same code bundled again is (named by its bytes).
      expect(await runsFrom(place, join(root, 'holders'))).toEqual(bundle === null ? [null, []] : [bundle, [basename(bundle)]]);
      // A stray process does not take the holder from its daemon (scale step 3): not without its token, not on the claim
      // before it (protocol 1's), and not as a daemon older than the one holding it — each refused, the owner kept.
      const token = readFileSync(place.token, 'utf8');
      const strays = [{ protocol: PROTOCOL, token: 'not-the-token', generation: GENERATION + 1 }, { protocol: 1 }, { ...claimOf(PROTOCOL, token), generation: GENERATION - 1 }];
      const refusals = await Promise.all(strays.map(async (claim) => { const s = await claimed(home, () => null, claim); s.peer.close(); return s.ok; }));
      expect(refusals).toEqual([false, false, false]);
      expect((await peer.call('view', { workerId: 'room-1' })).ok).toBe(true);
      // The next daemon's own door numbers are not the last one's: the holder holds the jail to its own, so the room is
      // the same process (scale step 3; a restart read them as a new boundary and closed it).
      // …and what its home was made ready without is read back with its news, for the next daemon to say on its row.
      const again = await peer.call('open', { ...packet, jail: { ...packet.jail, doors: [21002] } });
      const setup = again.ok ? z.looseObject({ news: z.array(z.looseObject({ kind: z.string(), said: z.string().optional() })) }).parse(again.value).news.filter((n) => n.kind === 'setup') : [];
      expect(setup.map((n) => n.said?.includes('your skill deploy comes without .env')), again.ok ? '' : again.error).toEqual([true]);
      expect(readFileSync(starts, 'utf8')).toBe(firstPid);
      const reattached = await peer.call('open', maskedPacket);
      expect(reattached.ok && z.object({ live: z.literal(true) }).safeParse(reattached.value).success).toBe(true);
      expect(loginShape.parse(JSON.parse(readFileSync(record, 'utf8')))).toEqual(login);
      expect(() => signalPid(maskedPid, 0)).not.toThrow();
      // The current holder takes keys as bytes; the text an older daemon types is the same keys.
      await peer.call('keys', { workerId: 'room-1', value: Buffer.from('write denied.txt ').toString('base64') });
      await peer.call('type', { workerId: 'room-1', value: 'second\r' });
      await waitFor('Hook requires confirmation');
      expect(existsSync(join(cwd, 'denied.txt'))).toBe(false);
      const drafted = await peer.call('draft', { workerId: 'room-1', value: { ask: 'a draft', evidence: '' } });
      expect(drafted.ok).toBe(true);
      const other = { ...packet, room: { ...packet.room, session: 'another-session' } };
      expect((await peer.call('open', other)).ok).toBe(false);
      expect(readFileSync(starts, 'utf8')).toBe(firstPid);
      const changed = { ...packet, jail: { ...packet.jail, denied: [join(cwd, 'allowed.txt')] } };
      expect((await peer.call('open', changed)).ok).toBe(false);
      expect(() => signalPid(firstHostPid, 0)).toThrow();
      expect((await peer.call('view', { workerId: 'room-1' })).ok).toBe(false);
      const closeRefused = await peer.call('stop', { force: false });
      expect(closeRefused.ok).toBe(false);
      const controller = createConnection(place.socket);
      await new Promise<void>((resolve, reject) => { controller.once('connect', () => { resolve(); }); controller.once('error', reject); });
      const control = keeperPeer(controller, () => Promise.resolve(ok(null)), () => undefined);
      expect((await control.call('stop', { force: true })).ok).toBe(true);
      control.close();
      expect(() => signalPid(maskedPid, 0)).toThrow();
    } finally {
      peer?.close();
      await endRooms(home, { children: [owner, child], clis: [cli, maskedCli] });
    }
  });
  // A holder that takes the connection and never says who it is (scale step 3): the boot goes on, the holder marked lost,
  // and what it may still use is kept. The switch off is the boot before: it stops, and keeps them too.
  onHost.each([{ tolerant: true }, { tolerant: false }])('boots past a holder that will not identify itself, keeping its files (tolerant $tolerant)', async ({ tolerant }) => {
    // The daemon validates its full worker socket reservation, so its home cannot sit under the run's TMPDIR.
    const root = await mkdtemp('/tmp/bk-');
    const home = join(root, 'home');
    const live = join(home, 'answers', 'room-1', 'live.ans');
    mkdirSync(join(live, '..'), { recursive: true }); writeFileSync(live, 'live');
    writeFileSync(placeOf(PROTOCOL, home).lock, String(process.pid));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ scale: { holderTolerant: tolerant } }));
    const server = await holderAt(home, (socket) => { socket.resume(); });
    const command = runAs('daemon');
    const daemon = spawn(command.file, [...command.args], { cwd: root, env: { ...workerEnv(), BRIEFY_HOME: home, HOME: home, CLAUDE_CONFIG_DIR: join(home, 'own-config'), CODEX_HOME: join(home, 'own-codex') }, stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => { daemon.once('exit', (code) => { resolve(code); }); });
    try {
      const booted = await until(() => existsSync(join(home, 'briefy.sock')) || daemon.exitCode !== null, WAIT_MS);
      expect([booted, existsSync(join(home, 'briefy.sock'))]).toEqual([true, tolerant]);
      if (!tolerant) expect(await exited).not.toBe(0);
      expect(readFileSync(live, 'utf8')).toBe('live');
    } finally { daemon.kill('SIGKILL'); await exited; server.close(); await rm(root, { recursive: true, force: true }); }
  });
});
