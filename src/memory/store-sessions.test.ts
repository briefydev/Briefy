import { describe, expect, it } from 'vitest';
import { openedAt } from '../workers/fixture.js';
import { SESSIONS_PER_APP, type SessionInput } from './store-sessions.js';
import type { Store } from './store.js';

const opened = (): Promise<Store> => openedAt('sessions.sqlite');

const session = (hash: string, events = '[{"type":4,"data":{"href":"http://127.0.0.1:5173/list"},"timestamp":1}]'): SessionInput => ({ origin: 'http://127.0.0.1', repo: '/home/me/app', hash, href: 'http://127.0.0.1:5173/list', steps: 3, events });

describe('recordings on disk (T7)', () => {
  it('keeps a recording compressed, lists it without its events, and gives the events back as they were', async () => {
    const s = await opened();
    const events = JSON.stringify(Array.from({ length: 200 }, (_, i) => ({ type: 3, data: { source: 0, adds: [], texts: [{ id: i, value: 'the same words again and again' }] }, timestamp: i })));
    expect(s.keepSession(session('h1', events), 1000)).toEqual({ ok: true, value: 1 });
    const rows = s.sessionsOf('http://127.0.0.1', '/home/me/app');
    expect(rows.ok && rows.value).toEqual([{ id: 1, at: 1000, origin: 'http://127.0.0.1', repo: '/home/me/app', hash: 'h1', href: 'http://127.0.0.1:5173/list', steps: 3, bytes: rows.ok && rows.value[0] !== undefined ? rows.value[0].bytes : -1 }]);
    expect(rows.ok && rows.value[0] !== undefined && rows.value[0].bytes < events.length / 5).toBe(true);
    expect(s.sessionEvents(1)).toEqual({ ok: true, value: events });
    expect(s.sessionEvents(2)).toEqual({ ok: true, value: null });
    s.close();
  });

  it('keeps one row per hash — the newer — and another app apart', async () => {
    const s = await opened();
    s.keepSession(session('h1'), 1000);
    expect(s.keepSession(session('h1'), 2000).ok).toBe(true);
    const rows = s.sessionsOf('http://127.0.0.1', '/home/me/app');
    expect(rows.ok && rows.value.map((r) => r.at)).toEqual([2000]);
    s.keepSession({ ...session('h1'), repo: '/home/me/other' }, 3000);
    const count = (repo: string): number => {
      const r = s.sessionsOf('http://127.0.0.1', repo);
      return r.ok ? r.value.length : -1;
    };
    expect([count('/home/me/app'), count('/home/me/other')]).toEqual([1, 1]);
    s.close();
  });

  it(`never holds more than ${String(SESSIONS_PER_APP)} of one app: the twenty-first drops the oldest`, async () => {
    const s = await opened();
    for (let i = 1; i <= SESSIONS_PER_APP + 1; i += 1) s.keepSession(session(`h${String(i)}`), i * 1000);
    const rows = s.sessionsOf('http://127.0.0.1', '/home/me/app');
    expect(rows.ok && rows.value.length).toBe(SESSIONS_PER_APP);
    expect(rows.ok && rows.value.map((r) => r.hash)).not.toContain('h1');
    expect(rows.ok && rows.value[0]?.hash).toBe(`h${String(SESSIONS_PER_APP + 1)}`);
    expect(s.dropSession(2).ok).toBe(true);
    const left = s.sessionsOf('http://127.0.0.1', '/home/me/app');
    expect(left.ok && left.value.length).toBe(SESSIONS_PER_APP - 1);
    s.close();
  });
});
