// What becomes of a chat's reminders is said from the lists the store kept: a one-shot that came due while the chat was
// closed is said at the opening, with no turn; one a new conversation leaves behind is said left; and a resumed
// chat's first list says only what is gone and did not come due since. Each is said once.
import { describe, expect, it } from 'vitest';
import type { ChatTimer } from '../core/chat-timers.js';
import { asStamped, type Event, type Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { pendingTimers, timersHolding, timersOn, type TimersFolder } from './timers-said.js';

const FOLDER = '/w/app';
const HOUR = 3_600_000;
const SEEN = Date.UTC(2027, 5, 1, 10, 0);
const local = (hours: number): string => {
  const d = new Date(SEEN + hours * HOUR);
  return `${String(d.getMinutes())} ${String(d.getHours())} ${String(d.getDate())} ${String(d.getMonth() + 1)} *`;
};
const once = (id: string, hours: number): ChatTimer => ({ id, schedule: local(hours), recurring: false, prompt: `reminder ${id}` });
const every: ChatTimer = { id: 'r', schedule: '0 9 * * 1-5', recurring: true, prompt: 'stand-up notes' };

/** A folder whose store holds the lists given, and keeps what is said after them, oldest first as the store gives them. */
const folderWith = (lists: readonly { readonly session: string; readonly timers: readonly ChatTimer[] }[], now: number) => {
  const rows: Stamped[] = lists.map((l, i) => asStamped({ type: 'chat.timers', session: l.session, timers: l.timers }, { seq: i + 1, at: SEEN, repo: FOLDER }));
  const said: Event[] = [];
  const o: TimersFolder = {
    folder: FOLDER, now: () => now,
    store: { recent: (_types, _limit, repo) => ok(rows.filter((r) => repo === undefined || r.repo === repo)) },
    bus: { emit: (e) => {
      said.push(e);
      const row = asStamped(e, { seq: rows.length + 1, at: now, repo: FOLDER });
      rows.push(row);
      return row;
    } },
  };
  return { o, said, lines: () => said.flatMap((e) => (e.type === 'chat.timer' ? [`${e.said} ${e.prompt}${e.why === undefined ? '' : ` · ${e.why}`}`] : [])) };
};

describe('the chat reminders said at an opening', () => {
  it('says a one-shot that came due while the chat was closed, at the opening and once', () => {
    const at = folderWith([{ session: 's1', timers: [once('a', 2), once('b', 5)] }], SEEN + 3 * HOUR);
    [1, 2].forEach(() => timersOn(at.o, { resume: 's1' }, 'reopened'));
    expect(at.lines()).toEqual(['missed reminder a']);
  });

  it('says left what a new conversation leaves behind, once, and treats that chat as any resumed one when it opens again', () => {
    let now = SEEN + HOUR;
    const at = folderWith([{ session: 's1', timers: [once('a', 2), every] }], now);
    const o = { ...at.o, now: () => now };
    timersOn(o, { resume: null }, 'a new conversation');
    expect(at.lines()).toEqual(['left reminder a · a new conversation', 'left stand-up notes · a new conversation']);
    timersOn(o, { resume: 's2' }, 'another chat gone back to');
    expect(at.lines()).toHaveLength(2);
    expect(pendingTimers(o.store, now)).toEqual([]);
    now = SEEN + 3 * HOUR;
    timersOn(o, { resume: 's1' }, 'another chat gone back to');
    expect(at.lines().slice(2)).toEqual(['missed reminder a']);
    expect(pendingTimers(o.store, now).map((t) => t.prompt)).toEqual(['stand-up notes']);
  });

  it('stores no first list of a new session that holds nothing', () => {
    const at = folderWith([], SEEN);
    const heard = timersOn(at.o, { resume: null }, 'a new conversation');
    heard('s9', []);
    expect(at.said).toEqual([]);
    heard('s9', [every]);
    heard('s9', []);
    expect(at.said.map((e) => (e.type === 'chat.timers' ? e.timers.length : -1))).toEqual([1, 0]);
  });

  it('on a resumed chat\'s first list, says no longer set only what is gone and did not come due since', () => {
    let now = SEEN + HOUR;
    const at = folderWith([{ session: 's1', timers: [once('a', 2), once('b', 5), every] }], now);
    const heard = timersOn({ ...at.o, now: () => now }, { resume: 's1' }, 'reopened');
    expect(at.lines()).toEqual([]);
    now = SEEN + 3 * HOUR;
    heard('s1', []);
    expect(at.lines()).toEqual(['unset reminder b', 'unset stand-up notes']);
    heard('s1', [once('c', 6)]);
    expect(at.lines()).toHaveLength(2);
  });

  it('names for a stop what is still to come in every folder', () => {
    const at = folderWith([{ session: 's1', timers: [once('a', 2), once('b', 5), every] }], SEEN);
    expect(pendingTimers(at.o.store, SEEN + 3 * HOUR).map((t) => [t.prompt, t.repo])).toEqual([['reminder b', 'app'], ['stand-up notes', 'app']]);
    expect(pendingTimers(at.o.store, SEEN + 2 * HOUR + 2 * 60_000).map((t) => t.prompt)).toEqual(['reminder a', 'reminder b', 'stand-up notes']);
  });

  it('holds for one-shots due within the hour or a few minutes late, never for a recurring one or a left list', () => {
    const at = folderWith([{ session: 's1', timers: [once('a', 0.5), once('b', 2), once('c', -2), every] }], SEEN);
    expect(timersHolding(at.o.store, { folder: FOLDER, now: SEEN })).toBe(1);
    expect(timersHolding(at.o.store, { now: SEEN + 0.5 * HOUR + 3 * 60_000 })).toBe(1);
    expect(timersHolding(at.o.store, { now: SEEN + HOUR })).toBe(1);
    timersOn(at.o, { resume: null }, 'a new conversation');
    expect(timersHolding(at.o.store, { now: SEEN })).toBe(0);
  });
});
