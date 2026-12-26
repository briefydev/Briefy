// A session with no sandbox over its holder, on real processes: what a daemon that started again finds, what the session
// was started with, and what ends with it.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, vi } from 'vitest';
import { z } from 'zod';
import { createBus } from '../core/events.js';
import { digestsOf } from '../core/known-digests.js';
import { paths } from '../core/paths.js';
import { workerEnv } from './env.js';
import { rawSpawn, tempDir, until } from './fixture.js';
import { detectJailBackend, jailFor, type JailSpec } from './jail.js';
import { ended, onHost, signalPid } from './jail-fixture.js';
import { contactKeeper } from './keeper-contact.js';
import { claimed, endRooms, runAs } from './keeper-fixture.js';
import { KNOWN } from './keeper-known.js';
import { keeperPacket } from './keeper-packet.js';
import type { KeeperPeer } from './keeper-peer.js';
import { placeOf, PROTOCOL } from './keeper-place.js';
import { NO_ENVIRONMENT, NO_SANDBOX, STAYS_SANDBOXED } from './keeper-start.js';
import { BOUNDARY_CHANGED } from './keeper-wire.js';
import { heldTable, sessionMark, strays } from './owned.js';
import { TerminalEnvironment } from './terminal-env.js';

const WAIT_MS = 15_000;
const BEATS_MS = 3_000;
const VALUE = 'a-value-nobody-prints';
const wrote = z.object({ pid: z.number(), child: z.number(), beat: z.string(), file: z.string(), mark: z.string().nullable(), owner: z.string().nullable(), session: z.string().nullable(), proxy: z.string().nullable() });
type Started = z.infer<typeof wrote> & { readonly outside: boolean };
const answer = z.object({ open: z.boolean(), live: z.boolean(), news: z.array(z.looseObject({ kind: z.string(), said: z.string().optional() })) });

/** A process an agent CLI detached, as a dev server is: it writes on to `beat` until its test leaves `stop`. */
const server = (stop: string): string => `const fs = require('node:fs'), beat = process.argv[1]; setInterval(() => { if (fs.existsSync(${JSON.stringify(stop)})) process.exit(); fs.appendFileSync(beat, '.'); }, 50);`;
/** Starts it from a process that then ends, so no program of the session's is above it. */
const detaches = (stop: string): string => `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(server(stop))}, process.argv[1]], { detached: true, stdio: 'ignore' }); c.unref(); process.stdout.write(String(c.pid));`;
/** An agent CLI's stand-in: it detaches a process, then writes down that one and what it was started with itself, after trying
 *  to leave a file in Briefy's home, which a sandbox keeps from it. */
const program = (log: string, home: string): string => `#!${process.execPath}
const fs = require('node:fs'), env = process.env, id = require('node:crypto').randomUUID(), beat = ${JSON.stringify(`${log}.beat-`)} + id;
const child = Number(require('node:child_process').execFileSync(process.execPath, ['-e', ${JSON.stringify(detaches(`${log}.stop`))}, beat]));
const file = ${JSON.stringify(join(home, 'made-'))} + id; try { fs.writeFileSync(file, 'x'); } catch {}
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, child, beat, file, mark: env.DEPLOY_TOKEN ?? null, owner: env.BRIEFY_OWNER ?? null, session: env.BRIEFY_OPENED ?? null, proxy: env.HTTPS_PROXY ?? null }) + '\\n');
process.stdin.resume(); setInterval(() => {}, 1000);`;
const beatsOf = (beat: string): number => (existsSync(beat) ? statSync(beat).size : 0);
/** Whether the process it detached still runs, wherever its process id is known. */
const beats = ({ beat }: Started): Promise<boolean> => { const from = beatsOf(beat); return until(() => beatsOf(beat) > from, BEATS_MS); };
const gone = (pid: number): boolean => { try { signalPid(pid, 0); return false; } catch { return true; } };
const allText = (dir: string): string => readdirSync(dir).map((name) => join(dir, name)).map((path) => { const s = lstatSync(path); return s.isDirectory() ? allText(path) : s.isFile() && s.size > 0 ? readFileSync(path, 'utf8') : ''; }).join('\n');

/** A holder with one session's packet for it, asked as each daemon asks. */
const holding = async () => {
  const backend = detectJailBackend();
  if (!backend.ok) throw new Error(backend.error);
  const root = await tempDir(), home = join(root, 'home'), cwd = join(root, 'repo'), vendorHome = join(home, 'vendor', 'room-1'), log = join(cwd, 'starts'), cli = join(cwd, 'stand-in');
  mkdirSync(home); mkdirSync(cwd);
  writeFileSync(cli, program(log, home)); chmodSync(cli, 0o700);
  const { file, args } = runAs('keeper'), child = spawn(file, [...args], { cwd: home, env: { ...workerEnv(), BRIEFY_HOME: home, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (bytes: Buffer) => { printed += bytes.toString(); });
  const jail: JailSpec = { backend: backend.value, worktree: cwd, home, writable: [], guarded: [], denied: [], vendor: [vendorHome], net: 'proxied' };
  const options = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId: 'room-1', bus: createBus(), vendorHome, jail: jailFor(jail) };
  // A CLI that starts in either way with no key given and no hook waited for.
  const packet = (open?: { readonly environment: TerminalEnvironment | undefined }) => keeperPacket(options, { session: 's-1', resume: false, cli: { file: cli, version: '1.0.89', note: '' }, token: null, told: () => undefined, ...(open === undefined ? {} : { open }) }, { adapter: 'droid', jail, protocol: PROTOCOL });
  expect(await until(() => existsSync(placeOf(PROTOCOL, home).socket), WAIT_MS), printed).toBe(true);
  let peer: KeeperPeer = (await claimed(home, () => null)).peer;
  const answers: unknown[] = [];
  const call = async (method: string, value: unknown) => { const said = await peer.call(method, value); answers.push(said); return said; };
  /** `outside`: its file is in the home as this process sees it, not in a copy its sandbox showed it. */
  const starts = (): readonly Started[] =>
    (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => wrote.parse(JSON.parse(line))) : []).map((said) => ({ ...said, outside: existsSync(said.file) }));
  const ask = async (open?: { readonly environment: TerminalEnvironment | undefined }) => {
    const said = await call('open', packet(open));
    if (!said.ok) return { refused: said.error };
    const { open: runs, live, news } = answer.parse(said.value);
    return { open: runs, live, row: news.filter((n) => n.kind === 'setup').map((n) => n.said) };
  };
  /** What the program wrote down of its `n`th start. */
  const begun = async (n: number) => {
    expect(await until(() => starts().length >= n, WAIT_MS), printed).toBe(true);
    const start = starts()[n - 1];
    if (start === undefined) throw new Error(`the program did not start ${String(n)} times`);
    return start;
  };
  return {
    child, call, starts, ask, begun, home, backend: backend.value,
    /** The session started open in its terminal's environment: what its program wrote down. */
    openFirst: async () => { await ask({ environment: terminal() }); return begun(1); },
    /** The daemon goes, and the next one claims the holder. */
    restart: async () => { peer.close(); peer = (await claimed(home, () => null)).peer; },
    /** Asked on a connection of its own, as `briefy stop` asks: a stop closes the daemon's. Its token is the last file it removes. */
    stop: async () => {
      const said = await contactKeeper(placeOf(PROTOCOL, home), 'stop', { force: true });
      answers.push(said);
      expect(said.ok).toBe(true);
      expect(await until(() => !existsSync(placeOf(PROTOCOL, home).token), WAIT_MS)).toBe(true);
    },
    everythingSaid: () => [printed, JSON.stringify(answers), allText(home)].join('\n'),
    end: async () => {
      peer.close();
      await endRooms(home, { children: [child], clis: [cli] });
      writeFileSync(`${log}.stop`, '');
    },
  };
};
const run = async (test: (h: Awaited<ReturnType<typeof holding>>) => Promise<void>): Promise<void> => { const h = await holding(); try { await test(h); } finally { await h.end(); } };
const terminal = (token = VALUE): TerminalEnvironment | undefined => TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DEPLOY_TOKEN: token, HTTPS_PROXY: 'http://proxy.test:3128' });

/** Closed, the session starts open a third time with no environment on either side, which its row says. */
const startsWithNone = async (h: Awaited<ReturnType<typeof holding>>): Promise<void> => {
  await h.call('close', { workerId: 'room-1' });
  expect(await h.ask({ environment: undefined })).toEqual({ open: true, live: true, row: [`${NO_SANDBOX} · ${NO_ENVIRONMENT}`] });
  expect(await h.begun(3)).toMatchObject({ outside: true, mark: null });
};

describe('a session and the daemon that started again', () => {
  onHost('goes on with no sandbox where it is asked for open again, in whatever environment', () => run(async (h) => {
    expect(await h.ask({ environment: terminal() })).toEqual({ open: true, live: true, row: [NO_SANDBOX] });
    const first = await h.begun(1);
    expect(first).toMatchObject({ outside: true, mark: VALUE, proxy: 'http://proxy.test:3128' });
    for (const environment of [terminal('another-value'), undefined]) {
      await h.restart();
      expect(await h.ask({ environment })).toEqual({ open: true, live: true, row: [NO_SANDBOX] });
    }
    expect(h.starts()).toEqual([first]);
  }));

  onHost('ends where one with no sandbox is asked for in one, and starts again in it without the environment', () => run(async (h) => {
    const first = await h.openFirst();
    await h.restart();
    expect((await h.ask()).refused).toContain(BOUNDARY_CHANGED);
    expect(gone(first.pid)).toBe(true);
    expect(await h.ask()).toEqual({ open: false, live: true, row: [] });
    expect(await h.begun(2)).toMatchObject({ outside: false, mark: null });
    // Dropped with the sandboxed start, so the next open one has none to start with.
    await startsWithNone(h);
  }));

  onHost('stays in its sandbox where it is asked for open, which its row says once', () => run(async (h) => {
    expect(await h.ask()).toEqual({ open: false, live: true, row: [] });
    const first = await h.begun(1);
    await h.restart();
    expect(await h.ask({ environment: terminal() })).toEqual({ open: false, live: true, row: [STAYS_SANDBOXED] });
    await h.restart();
    expect(await h.ask({ environment: terminal() })).toEqual({ open: false, live: true, row: [] });
    expect(h.starts()).toEqual([first]);
  }));

  onHost('goes on in its sandbox where it is asked for in one', () => run(async (h) => {
    await h.ask();
    const first = await h.begun(1);
    await h.restart();
    expect(await h.ask()).toEqual({ open: false, live: true, row: [] });
    expect(h.starts()).toEqual([first]);
    expect(first).toMatchObject({ outside: false, mark: null });
  }));

  onHost('starts open again in the environment the holder kept, where the daemon has none, and says so where neither has', () => run(async (h) => {
    const first = await h.openFirst();
    signalPid(first.pid, 'SIGKILL');
    await h.restart();
    // Started again by the first ask after the holder heard that end.
    const rows: unknown[] = [];
    await vi.waitFor(async () => {
      rows.push(await h.ask({ environment: undefined }));
      expect(h.starts().length).toBe(2);
    }, { timeout: WAIT_MS });
    // It says that it has no sandbox to every daemon that asks, whichever ask starts it again.
    for (const row of rows) expect(row).toEqual({ open: true, live: true, row: [NO_SANDBOX] });
    expect(await h.begun(2)).toMatchObject({ outside: true, mark: VALUE });
    await startsWithNone(h);
    expect(await h.ask({ environment: undefined })).toEqual({ open: true, live: true, row: [NO_SANDBOX] });
  }));
});

describe('the known secrets of a holder', () => {
  onHost('are taken from its daemon alone and for a session with no sandbox alone, and written nowhere', () => run(async (h) => {
    const list = digestsOf([{ said: 'the value of THEIR_WORD', value: 'a-value-of-the-persons' }], ['THEIR_WORD'], 'the-digest-key-of-this-case');
    await h.ask();
    expect((await h.call(KNOWN, list)).ok).toBe(false);
    await h.call('close', { workerId: 'room-1' });
    await h.ask({ environment: terminal() });
    const stray = await claimed(h.home, () => null, { protocol: PROTOCOL, token: 'not-the-token', generation: 0 });
    try {
      expect([(await h.call(KNOWN, list)).ok, stray.ok, (await stray.peer.call(KNOWN, list)).ok]).toEqual([true, false, false]);
    } finally { stray.peer.close(); }
    for (const part of [list.key, 'THEIR_WORD', ...list.values.map(({ digest }) => digest)]) expect(h.everythingSaid()).not.toContain(part);
  }));
});

describe('an open session’s processes and environment', () => {
  onHost.each(['open', 'sandboxed'] as const)('run on where the session detached them: through a daemon’s restart, a close and a reopening of an %s one, and past its holder', (kind) => run(async (h) => {
    const ask = () => h.ask(kind === 'open' ? { environment: terminal() } : undefined);
    await ask();
    const first = await h.begun(1), seen: boolean[] = [];
    // The task's mark is an open session's alone, and neither carries the holder's own, which a sweep of strays would read.
    expect(first).toMatchObject({ session: kind === 'open' ? sessionMark('room-1').replace(paths.home, h.home) : null, owner: kind === 'open' ? null : workerEnv()['BRIEFY_OWNER'] ?? null });
    await h.restart();
    seen.push(await beats(first));
    expect((await h.call('close', { workerId: 'room-1' })).ok).toBe(true);
    seen.push(await beats(first));
    await ask();
    await h.begun(2);
    const holder = h.child.pid;
    signalPid(holder, 'SIGKILL');
    expect(await until(() => ended(holder), WAIT_MS)).toBe(true);
    seen.push(await beats(first));
    // Bubblewrap ends every process of a sandbox with the program that holds it, as it did before.
    const lives = kind === 'open' || h.backend === 'seatbelt';
    expect(seen).toEqual([true, lives, lives]);
    const table = await heldTable();
    if (!table.ok) throw new Error(table.error);
    if (lives) expect(strays(table.value).map((p) => p.pid)).not.toContain(first.child);
  }));

  onHost('are in nothing the holder answers, prints or writes', () => run(async (h) => {
    await h.ask({ environment: terminal() });
    await h.begun(1);
    await h.call('view', { workerId: 'room-1' });
    await h.call('nothing-it-knows', { workerId: 'room-1', value: null });
    expect(await h.ask()).toHaveProperty('refused');
    await h.stop();
    const said = h.everythingSaid();
    expect(said).toContain(BOUNDARY_CHANGED);
    expect([VALUE, 'DEPLOY_TOKEN'].filter((text) => said.includes(text))).toEqual([]);
  }));
});
