// The codex CLI's warm process (task row 81), against a stand-in that speaks its line protocol: the handshake, answers
// matched to their requests, notifications to their thread's listener, a request the server makes refused at once, and
// a process that stops failing what waited on it — and started again on the next use.
import { describe, expect, it, vi } from 'vitest';
import { connectCodex, endSilent, GONE, releaseServer, warmServer, type AppServer, type Notice } from './codex-app.js';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unjailed } from '../workers/jail.js';
import { onHost } from '../workers/jail-fixture.js';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import * as childProcess from 'node:child_process';
import * as plan from '../workers/openai-plan.js';
import { isObject } from '../core/schema.js';

vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>();
  // A spy on an existing vi.fn is not restored by restoreAllMocks.
  return { ...real };
});

const STAND = `#!${process.execPath}
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '', mute = false;
const started = Date.now();
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\\n'); i >= 0; i = buf.indexOf('\\n')) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (mute) continue;
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'stand', at: started } });
    else if (m.method === 'initialized') out({ method: 'test/initialized', params: { threadId: 'T' } });
    else if (m.method === 'mute') mute = true;
    else if (m.method === 'config/read') out({ id: m.id, result: {} });
    else if (m.method === 'echo') out({ id: m.id, result: m.params });
    else if (m.method === 'argv') out({ id: m.id, result: { argv: process.argv.slice(2) } });
    else if (m.method === 'refuse') out({ id: m.id, error: { code: -32000, message: 'not that' } });
    else if (m.method === 'thread/start') { out({ id: m.id, result: { thread: { id: 'T' } } }); out({ id: 900, method: 'item/tool/requestUserInput', params: { threadId: 'T' } }); }
    else if (m.id === 900) out({ method: 'test/refused', params: { threadId: 'T', code: m.error.code, other: 'U' } });
    else if (m.method === 'die') { process.stderr.write('boom\\n'); process.exit(3); }
  }
});
`;

const standIn = (): string => {
  const file = join(mkdtempSync(join(tmpdir(), 'briefy-app-')), 'codex');
  writeFileSync(file, STAND);
  chmodSync(file, 0o755);
  return file;
};

/** A warm process on a fresh stand-in, and its binary. */
const serverOf = (r: Awaited<ReturnType<typeof warmServer>>): AppServer => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

const up = async (): Promise<{ readonly bin: string; readonly app: AppServer; readonly first: Awaited<ReturnType<typeof warmServer>> }> => {
  const bin = standIn();
  const first = await warmServer(bin);
  return { bin, app: serverOf(first), first };
};

describe('the codex CLI as one warm process', () => {
  onHost('starts a process of its own in the environment it is given, its login counted for the one it is started for', async () => {
    const login = vi.spyOn(plan, 'codexOnToken').mockReturnValue({ config: {}, env: { BRIEFY_TEST_LOGIN: 'stand-in' }, forget: vi.fn() });
    const spawn = vi.spyOn(childProcess, 'spawn'), bin = standIn(), owner = {}, env = { PATH: process.env['PATH'] ?? '', MARK: 'mine' };
    try {
      const [own, shared] = [await warmServer(bin, {}, { owner, confined: { key: 'w1', who: 'w1', jail: unjailed(), env, program: bin } }), await warmServer(bin)];
      expect([own.ok, shared.ok, own === shared]).toEqual([true, true, false]);
      expect(login.mock.calls).toEqual([['w1'], ['your chat']]);
      expect(spawn.mock.calls[0]?.[2]?.env).toEqual({ ...env, BRIEFY_TEST_LOGIN: 'stand-in' });
    } finally { releaseServer(owner); login.mockRestore(); spawn.mockRestore(); }
  });

  it('shares the own-login connection without handling credentials, and keeps the legacy forwarder separate', async () => {
    const children: EventEmitter[] = [];
    const hellos: unknown[] = [];
    const stopped = vi.fn();
    const forget = vi.fn();
    const login = vi.spyOn(plan, 'codexOnToken').mockReturnValue({ config: { model_provider: 'stand-in' }, env: { BRIEFY_TEST_LOGIN: 'stand-in' }, forget });
    const spawn = vi.spyOn(childProcess, 'spawn').mockImplementation(() => {
      const events = new EventEmitter();
      children.push(events);
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdin.on('data', (raw: Buffer) => {
        const message: unknown = JSON.parse(raw.toString('utf8'));
        if (isObject(message) && message['method'] === 'initialize') {
          hellos.push(message['params']);
          stdout.write(`${JSON.stringify({ id: message['id'], result: {} })}\n`);
        }
      });
      return Object.assign(events, { stdin, stdout, stderr: new PassThrough(), kill: () => { stopped(); events.emit('exit', 0, null); return true; } }) as unknown as childProcess.ChildProcessWithoutNullStreams;
    });
    try {
      const firstOwner = {};
      const secondOwner = {};
      const first = await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: firstOwner });
      expect(first.ok).toBe(true);
      expect(await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: secondOwner })).toBe(first);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(login).not.toHaveBeenCalled();
      expect(spawn.mock.calls[0]?.[1]).toEqual(['app-server']);
      expect(spawn.mock.calls[0]?.[2]?.env).toEqual(process.env);
      expect(hellos[0]).toMatchObject({ capabilities: { experimentalApi: true } });
      const legacy = await warmServer('/stand-in/own-cli');
      expect(legacy.ok).toBe(true);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(login).toHaveBeenCalledExactlyOnceWith('your chat');
      expect(spawn.mock.calls[1]?.[1]).toEqual(['app-server', '-c', 'model_provider="stand-in"']);
      expect(spawn.mock.calls[1]?.[2]?.env?.['BRIEFY_TEST_LOGIN']).toBe('stand-in');
      expect(hellos[1]).toMatchObject({ capabilities: { experimentalApi: true } });
      releaseServer(firstOwner);
      expect(stopped).not.toHaveBeenCalled();
      releaseServer(secondOwner);
      releaseServer(secondOwner);
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(serverOf(first).alive()).toBe(false);
      expect(serverOf(legacy).alive()).toBe(true);
      expect((await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: firstOwner })).ok).toBe(true);
      expect(spawn).toHaveBeenCalledTimes(3);
      const third = {}, named = await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: third, name: 'apart' });
      expect([named === await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: firstOwner }), named === await warmServer('/stand-in/own-cli', {}, { ownLogin: true, owner: third, name: 'apart' })]).toEqual([false, true]);
      expect(spawn).toHaveBeenCalledTimes(4);
      expect(login).toHaveBeenCalledTimes(1);
    } finally {
      for (const child of children) child.emit('exit', 0, null);
      vi.restoreAllMocks();
    }
    expect(forget).toHaveBeenCalledTimes(1);
    expect(childProcess.spawn).toBe((await vi.importActual<typeof import('node:child_process')>('node:child_process')).spawn);
  });

  onHost('ends a process that answers nothing while a stopped turn waits for it, and none that answers or is not waited for', async () => {
    const { app } = await up(), waits = new Promise<void>(() => undefined);
    await endSilent(app, waits);
    expect(await app.call('echo', { a: 1 })).toMatchObject({ ok: true });
    const stuck = app.call('mute', {});
    await endSilent(app, Promise.resolve());
    expect(app.alive()).toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const ending = endSilent(app, waits);
      await vi.advanceTimersByTimeAsync(10_000);
      await ending;
    } finally { vi.useRealTimers(); }
    expect([(await stuck).ok, app.alive()]).toEqual([false, false]);
  });

  it('closes a stalled native control wire and settles every pending request once', async () => {
    vi.useFakeTimers();
    try {
      const settled: unknown[] = [];
      let closed = 0;
      const app = connectCodex({ send: () => undefined, receive: () => undefined }, () => { closed += 1; }, 10);
      void app.call('config/read', {}).then((r) => { settled.push(r); });
      void app.call('thread/start', {}).then((r) => { settled.push(r); });
      await vi.advanceTimersByTimeAsync(10);
      expect(settled).toHaveLength(2);
      expect(settled.every((r) => typeof r === 'object' && r !== null && 'ok' in r && r.ok === false)).toBe(true);
      expect(closed).toBe(1);
      expect(app.alive()).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('tells account observers when a shared transport is lost and settles pending calls once', async () => {
    let lost: (why: string) => void = () => undefined;
    const told: Notice[] = [];
    const app = connectCodex({ send: () => undefined, receive: (_line, gone) => { lost = gone; } }, () => undefined);
    app.watch((notice) => { told.push(notice); });
    const pending = app.call('account/rateLimits/read', {});
    lost('transport closed');
    lost('duplicate close');
    expect(await pending).toEqual({ ok: false, error: 'transport closed' });
    expect(told).toEqual([{ method: GONE, params: { reason: 'transport closed' } }]);
  });

  onHost('shakes hands, answers each request with its own answer, and routes notifications to their thread', async () => {
    const { bin, app, first } = await up();
    expect(await warmServer(bin)).toBe(first);
    const heard: Notice[] = [];
    const off = app.listen('T', (n) => { heard.push(n); });
    const [a, b] = await Promise.all([app.call('echo', { n: 1 }), app.call('echo', { n: 2 })]);
    expect([a, b]).toEqual([{ ok: true, value: { n: 1 } }, { ok: true, value: { n: 2 } }]);
    expect(await app.call('refuse', {})).toEqual({ ok: false, error: 'not that' });
    // The server asks something of its client: refused at once, never left waiting on an answer nobody sends.
    await app.call('thread/start', {});
    await new Promise((r) => setTimeout(r, 50));
    expect(heard.map((n) => n.method)).toEqual(['test/initialized', 'test/refused']);
    expect(heard[1]?.params).toMatchObject({ code: -32601 });
    off();
    await app.call('echo', {});
  });

  onHost('fails what waited on a process that stopped, tells its threads, and starts a new one on the next use', async () => {
    const { bin, app, first } = await up();
    const told: Notice[] = [];
    app.listen('T', (n) => { told.push(n); });
    const died = await app.call('die', {});
    expect(died.ok ? 'answered' : died.error).toMatch(/^codex app-server stopped \(3\): boom$/u);
    expect(app.alive()).toBe(false);
    expect(told.at(-1)).toMatchObject({ method: GONE });
    expect(await app.call('echo', {})).toMatchObject({ ok: false });
    const again = await warmServer(bin);
    expect(again).not.toBe(first);
    expect(again.ok && again.value.alive()).toBe(true);
    expect(again.ok ? await again.value.call('echo', { back: true }) : null).toEqual({ ok: true, value: { back: true } });
  });

  // S147: a sealed aside's catalog is read where the process starts, so its process is its own.
  onHost('starts a process of its own for a process config, with it on the command line, and shares it after', async () => {
    const { bin, app } = await up();
    const sealed = await warmServer(bin, { model_catalog_json: '/tmp/m.json' });
    expect(sealed.ok && sealed.value !== app).toBe(true);
    expect(await warmServer(bin, { model_catalog_json: '/tmp/m.json' })).toBe(sealed);
    expect(sealed.ok ? await sealed.value.call('argv', {}) : null).toEqual({ ok: true, value: { argv: ['app-server', '-c', 'model_catalog_json="/tmp/m.json"'] } });
    expect(await app.call('argv', {})).toEqual({ ok: true, value: { argv: ['app-server'] } });
  });

  onHost('says why a binary that is not there gave no process', async () => {
    const missing = await warmServer('/nowhere/codex');
    expect(missing.ok ? 'started' : missing.error).toMatch(/ENOENT/u);
  });
});
