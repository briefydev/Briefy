// Cursor owns API-key authentication. Stand-ins replace only the transport and process, so the room's real
// environment, terminal interpreter and hooks can be checked inside a jail without an account.
import { request } from 'node:https';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { roomKey, roomLogins } from '../harness/room-login.js';
import { openStore } from '../memory/store.js';
import type { RoomNews } from './adapter.js';
import { cursorRoom } from './cursor-room.js';
import { rawSpawn, screenText, tempDir } from './fixture.js';
import { watchHooks } from './hooks.js';
import type { RealToken } from './login-mask.js';
import { spawnPty, variablesOf } from './pty.js';
import { roomOnlyAdapter } from './room-only.js';
import { unjailed } from './jail.js';

const upstream = vi.hoisted((): { readonly readers: RealToken[] } => ({ readers: [] }));
vi.mock('node:https', { spy: true });
vi.mock('./pty.js', { spy: true });
vi.mock('./hooks.js', { spy: true });
vi.mock('./egress-link.js', async (original) => ({
  ...await original<typeof import('./egress-link.js')>(),
  createLoginMask: () => ({
    ready: () => Promise.resolve(),
    mask: (real: RealToken) => {
      upstream.readers.push(real);
      return { url: 'http://localhost', placeholder: 'briefy-masked-test', forget: () => undefined };
    },
    leases: () => [],
    revoke: () => 0,
  }),
}));

const KEY = 'crsr_synthetic-room-key-0123456789';
const MASK = '*'.repeat(KEY.length);

afterEach(() => {
  upstream.readers.length = 0;
  vi.restoreAllMocks();
});

/** Open the real door with a process stand-in: no terminal, server or nested sandbox is started. */
const openRoom = async (token: string | null = KEY) => {
  vi.mocked(spawnPty).mockReturnValue(ok({ pid: 42, write: () => undefined, kill: () => Promise.resolve(), resize: () => true, pause: () => undefined, resume: () => undefined }));
  vi.mocked(watchHooks).mockReturnValue({ close: () => undefined });
  const requestSpy = vi.mocked(request).mockImplementation(() => { throw new Error('fake upstream received a request'); });
  const adapter = roomOnlyAdapter('cursor', 'AGENTS.md', cursorRoom);
  const door = adapter.room;
  if (door === undefined) throw new Error('missing Cursor room');
  const home = await tempDir();
  await door.prepare?.({ home, cwd: '/w', file: '/cli', jail: unjailed(), reads: () => true });
  const tape: string[] = [];
  const news: RoomNews[] = [];
  const room = door.open({ ...rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') }), vendorHome: home, tape: (bytes) => { tape.push(bytes); } }, {
    cli: { file: '/stand-in-agent', version: '2026.09.28', note: '' }, token, session: '', resume: false,
    told: (n) => { news.push(n); return undefined; },
  });
  const program = vi.mocked(spawnPty).mock.calls.at(-1)?.[0];
  if (program === undefined || room.screen === undefined) throw new Error('Cursor did not open its terminal');
  return { room, screen: room.screen, program: { ...program, env: variablesOf(program.env) }, home, tape, news, requestSpy };
};

describe('Cursor CLI owns its API-key authentication', () => {
  it('passes the key in the environment and makes no exchange request, masking terminal output and hook news', async () => {
    const r = await openRoom();
    try {
      // Exercise any token reader the old room registered, as its first authenticated API call did. The fake
      // upstream records requests without opening a socket; today's daemon exchange fails this assertion.
      await Promise.allSettled(upstream.readers.map((read) => read()));
      expect.soft(r.requestSpy).not.toHaveBeenCalled();
      expect.soft(r.program.env['CURSOR_API_KEY']).toBe(KEY);
      expect.soft(r.program.env).not.toHaveProperty('CURSOR_AUTH_TOKEN');
      expect.soft(r.program.env).not.toHaveProperty('CURSOR_API_ENDPOINT');
      expect.soft(r.program.args).not.toContain('--agent-endpoint');
      expect(readFileSync(join(r.home, 'cli-config.json'), 'utf8')).not.toContain(KEY);

      r.program.onData(`key=${KEY.slice(0, 9)}`);
      expect(r.tape.join('')).toBe('key=');
      expect(await screenText(r.screen)).not.toContain(KEY.slice(0, 9));
      r.program.onData(`${KEY.slice(9)}\r\nready> `);
      expect(r.tape.join('')).toBe(`key=${MASK}\r\nready> `);
      const view = await screenText(r.screen);
      expect(view).toContain(MASK);
      expect(view).toContain('ready>');
      expect(view).not.toContain(KEY);
      const frame = await r.screen.frame(null);
      if (!frame.ok) throw new Error(frame.error);
      expect(JSON.stringify(frame.value)).not.toContain(KEY);
      expect(JSON.stringify(frame.value)).toContain(MASK);

      const hear = vi.mocked(watchHooks).mock.calls.at(-1)?.[1];
      if (hear === undefined) throw new Error('missing room hook watcher');
      await hear({ hook_event_name: 'Stop', transcript_path: '', last_assistant_message: `key=${KEY}` }, Date.now());
      expect(r.news).toContainEqual({ kind: 'claimed', text: `key=${MASK}` });
      r.program.onExit(1, `rejected ${KEY}`);
      expect(r.news).toContainEqual({ kind: 'exit', code: 1, said: `rejected ${MASK}` });
      expect(JSON.stringify(r.news)).not.toContain(KEY);
    } finally {
      await r.room.close();
    }
  });

  it('starts without a key, leaving authentication to the CLI without an empty API-key variable', async () => {
    const r = await openRoom(null);
    try {
      expect(r.program.env).not.toHaveProperty('CURSOR_API_KEY');
      r.program.onData('Sign in with your API key');
      expect(r.tape.join('')).toBe('Sign in with your API key');
      expect(await screenText(r.screen)).toContain('Sign in with your API key');
    } finally {
      await r.room.close();
    }
  });

  it('validates the key through the existing login gate and keeps it sealed across a reopen', async () => {
    const file = join(await tempDir(), 'cursor.sqlite');
    const stored = openStore(file);
    if (!stored.ok) throw stored.error;
    const door = roomOnlyAdapter('cursor', 'AGENTS.md', cursorRoom).room;
    const logins = roomLogins({ store: stored.value, asker: { ask: () => Promise.resolve(KEY), answer: vi.fn() } }, () => door, () => []);
    try {
      expect(await logins.gate('cursor', 'bad key!')).toEqual({ ok: false, error: 'not kept — that is not a token cursor makes' });
      expect(roomKey(stored.value, door, 'cursor')).toBeNull();
      expect(await logins.login('cursor')).toEqual({ ok: true, value: 'kept sealed on this machine — every cursor agent opened from now runs on it' });
      expect(roomKey(stored.value, door, 'cursor')).toBe(KEY);
    } finally {
      stored.value.close();
    }
    expect(readFileSync(file, 'latin1')).not.toContain(KEY);
    const reopened = openStore(file);
    if (!reopened.ok) throw reopened.error;
    try {
      const r = await openRoom(roomKey(reopened.value, door, 'cursor'));
      try {
        expect(r.program.env['CURSOR_API_KEY']).toBe(KEY);
      } finally {
        await r.room.close();
      }
    } finally {
      reopened.value.close();
    }
  });

  it('masks a key in a terminal startup failure and reports the failure to the caller', async () => {
    vi.mocked(spawnPty).mockReturnValueOnce(err(`could not start ${KEY}`));
    const r = await openRoom();
    try {
      const failures = r.news.filter((news) => news.kind === 'exit');
      expect(failures).toEqual([{ kind: 'exit', code: null, said: `could not start ${MASK}` }]);
    } finally {
      await r.room.close();
    }
  });
});
