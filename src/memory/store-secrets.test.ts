import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openStore } from './store.js';
import { openedAt, tempDir } from '../workers/fixture.js';

const ORIGIN = 'https://app.example';
const LOGIN = { username: 'ada', password: 'hunter2 — a secret' };

describe('a login kept sealed (T43)', () => {
  it('keeps a site\'s login, gives it back in clear to the hand that asks, and forgets it', async () => {
    const s = await openedAt('secrets.sqlite');
    expect(s.loginOf(ORIGIN)).toBeNull();
    expect(s.keepLogin(ORIGIN, LOGIN, 1000).ok).toBe(true);
    expect(s.loginOf(ORIGIN)).toEqual(LOGIN);
    expect(s.loginOrigins()).toEqual([ORIGIN]);
    // A second /login replaces the first.
    expect(s.keepLogin(ORIGIN, { ...LOGIN, password: 'changed' }, 2000).ok).toBe(true);
    expect(s.loginOf(ORIGIN)?.password).toBe('changed');
    expect(s.forgetLogin(ORIGIN)).toEqual({ ok: true, value: true });
    expect(s.forgetLogin(ORIGIN)).toEqual({ ok: true, value: false });
    expect(s.loginOf(ORIGIN)).toBeNull();
    s.close();
  });

  it('writes no value in clear: the row is sealed, the key is beside the store for the owner alone, and another key opens nothing', async () => {
    const dir = await tempDir();
    const file = join(dir, 'store.sqlite');
    const a = openStore(file);
    if (!a.ok) throw a.error;
    expect(a.value.keepLogin(ORIGIN, LOGIN, 1000).ok).toBe(true);
    expect(a.value.keepDoor('slack.bot', 'xoxb-a-secret-token', 1000).ok).toBe(true);
    a.value.close();
    const bytes = readFileSync(file, 'latin1');
    expect(bytes.includes(LOGIN.password)).toBe(false);
    expect(bytes.includes('xoxb-a-secret-token')).toBe(false);
    // 'ada' is three letters SQLite's own text may hold; the password is the one that must not be there.
    const key = join(dirname(file), 'secrets.key');
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect([statSync(key).size, readdirSync(dir).filter((name) => name.startsWith('secrets.key'))]).toEqual([32, ['secrets.key']]);
    // The same store opened again reads the key from beside it.
    const b = openStore(file);
    if (!b.ok) throw b.error;
    expect(b.value.loginOf(ORIGIN)).toEqual(LOGIN);
    b.value.close();
    // The file copied next to another key: sealed for good.
    const other = join(await tempDir(), 'store.sqlite');
    const { copyFileSync } = await import('node:fs');
    copyFileSync(file, other);
    const c = openStore(other);
    if (!c.ok) throw c.error;
    expect(c.value.loginOf(ORIGIN)).toBeNull();
    c.value.close();
  });
});

// Plan step 2c: a door's token — Linear's key, Slack's two — sealed beside the logins, never listed among them.
describe('a door\'s token kept sealed', () => {
  it('keeps it, gives it back in clear, replaces it, forgets it — and the planner\'s list of logins never sees it', async () => {
    const s = await openedAt('doors.sqlite');
    expect(s.doorOf('linear')).toBeNull();
    expect(s.keepDoor('linear', 'lin_api_first', 1000).ok).toBe(true);
    expect(s.keepDoor('linear', 'lin_api_second', 2000).ok).toBe(true);
    expect(s.doorOf('linear')).toBe('lin_api_second');
    expect(s.loginOrigins()).toEqual([]);
    expect(s.forgetDoor('linear')).toEqual({ ok: true, value: true });
    expect(s.doorOf('linear')).toBeNull();
    s.close();
  });

  // The settings dialog says `connected` and nothing more (2026-10-01): the question never needs the token opened.
  it('says whether a door is kept without opening it', async () => {
    const s = await openedAt('has-door.sqlite');
    expect(s.hasDoor('slack.bot')).toBe(false);
    expect(s.keepDoor('slack.bot', 'xoxb-kept', 1000).ok).toBe(true);
    expect([s.hasDoor('slack.bot'), s.hasDoor('slack.app')]).toEqual([true, false]);
    expect(s.forgetDoor('slack.bot').ok).toBe(true);
    expect(s.hasDoor('slack.bot')).toBe(false);
    s.close();
  });
});
