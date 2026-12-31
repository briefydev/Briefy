import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import type { ChatList } from '../core/rpc-chats.js';
import { chatsDialog, chatsKey, firstAt, whenWords, type ChatsBox } from './chats-box.js';
import { routeKey, type KeyContext } from './keymap.js';

const NOW = new Date(2026, 11, 31, 12, 0).getTime();
const MIN = 60_000;
const row = (id: number, first: string, o: { readonly open?: boolean; readonly from?: string; readonly last?: number } = {}): ChatList['rows'][number] => ({ id, first, at: 0, last: o.last ?? NOW, open: o.open ?? false, ...(o.from === undefined ? {} : { from: o.from }) });
const MANY: ChatList = { rows: [row(9, 'what is left on the readme?', { open: true }), row(7, 'why does the upload test hang?', { last: NOW - 2 * 60 * MIN }), row(4, 'rename the flags', { from: 'phone', last: NOW - 3 * 24 * 60 * MIN })], older: 0 };
const box = (list: ChatList | null, o: Partial<ChatsBox> = {}): ChatsBox => ({ list, limit: 50, at: list === null ? 0 : firstAt(list), ...o });
const drawn = (b: ChatsBox, o: { readonly running?: boolean; readonly wide?: number } = {}): { readonly text: readonly string[]; readonly at: number; readonly keys: string } => {
  const m = chatsDialog(b, { wide: o.wide ?? 76, folder: 'alpha', running: o.running ?? false, now: NOW });
  return { text: m.cells.map((r) => r.map((c) => c.text).join('').trimEnd()), at: m.at ?? -1, keys: (m.keys ?? []).map((k) => `${k.key} ${k.word}`).join(' · ') };
};
/** The dialog's words in reading order, every run of spaces and line breaks folded to one space. */
const said = (text: readonly string[]): string => text.join(' ').replace(/\s+/gu, ' ');
const key = (b: ChatsBox, over: Partial<KeyContext>): ReturnType<typeof chatsKey> => chatsKey(keyContext(over), b);

describe('the chats dialog', () => {
  it('starts the bar on the newest other chat, ticks the open one, and keeps time and sender on the row', () => {
    const d = drawn(box(MANY));
    expect(said(d.text)).toContain('The chats in alpha, newest first. Enter goes on with one; the one you leave is kept.');
    expect(d.text[d.at]).toMatch(/❯ 2\. why does the upload test hang\? +2h ago$/u);
    expect(d.text.find((t) => t.includes('1. what is left'))).toMatch(/what is left on the readme\? ✔ +now$/u);
    expect(d.text.find((t) => t.includes('3. rename the flags'))).toMatch(/3\. rename the flags +from phone +Mon$/u);
    expect(d.keys).toBe('↵ go on · ↑↓ move · 1-9 pick · esc close');
  });

  it('warns that a running answer stops only where there is another chat to go to', () => {
    const RUNNING = 'An answer is running. Going to another chat stops it; what it said so far is kept.';
    expect(drawn(box(MANY), { running: true, wide: 120 }).text.join('\n')).toContain(RUNNING);
    const one = drawn(box({ rows: [row(9, 'what is left on the readme?', { open: true })], older: 0 }), { running: true, wide: 120 });
    expect(one.text.join(' ')).toContain('This is the only chat in alpha so far. /clear starts a new one, and this one stays here.');
    expect(one.text.join(' ')).not.toContain('An answer is running');
    expect(one.keys).toBe('esc close');
  });

  it('cuts a long first line to two lines, and ends the list with the older chats to show', () => {
    const long = 'rename the parser flags so they match the docs, and keep the old names working for one release, then tell the users in the notes and the guide';
    const d = drawn(box({ rows: [row(1, 'now', { open: true }), row(2, long)], older: 12 }), { wide: 60 });
    const at = d.text.findIndex((t) => t.includes('rename the parser'));
    expect(d.text[at + 1]).toMatch(/…/u);
    // The label's own words, both lines, without the time column's padding: one space between each two.
    const label = `${(d.text[at] ?? '').trim()} ${(d.text[at + 1] ?? '').trim().split('…')[0] ?? ''}`;
    expect(label).toBe('❯ 2. rename the parser flags so they match the docs, and keep the old names working for one');
    expect(d.text[at + 2]).toMatch(/3\. Show 12 older$/u);
  });

  it('puts the sender under a first line that fills the row, the time still on the row', () => {
    const d = drawn(box({ rows: [row(1, 'now', { open: true }), row(2, 'rename the parser flags so they match the docs and keep the old names', { from: 'phone' })], older: 0 }));
    const at = d.text.findIndex((t) => t.includes('rename the parser'));
    expect(d.text[at]).not.toContain('from phone');
    expect(d.text[at + 1]).toMatch(/^ +names +now$/u);
    expect(d.text[at + 2]).toMatch(/^ +from phone$/u);
  });

  it('says the daemon’s refusal in its own words, and says it reads before the list is in', () => {
    expect(drawn(box(MANY, { refused: 'This folder has no chat by that id: /chats lists them.' })).text.join(' ')).toContain('This folder has no chat by that id: /chats lists them.');
    expect(drawn(box(null, { busy: true })).text.join(' ')).toContain('Reading the chats in alpha…');
  });

  it('keeps the bar in view: the row it marks is the bar’s, however far down', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(i, `chat ${String(i)}`, { open: i === 0 }));
    const d = drawn(box({ rows, older: 0 }, { at: 25 }));
    expect(d.text[d.at]).toContain('❯');
    expect(d.text[d.at]).toContain('chat 25');
  });
});

describe('its keys', () => {
  const DOWN = { ...NO_KEYS, downArrow: true }, UP = { ...NO_KEYS, upArrow: true }, ENTER = { ...NO_KEYS, return: true };
  it('walk the bar within the rows and the older row', () => {
    const b = box({ ...MANY, older: 5 });
    expect(key({ ...b, at: 3 }, { key: DOWN })).toEqual([{ type: 'patch', patch: { chats: { ...b, at: 3 } } }]);
    expect(key({ ...b, at: 0 }, { key: UP })).toEqual([{ type: 'patch', patch: { chats: { ...b, at: 0 } } }]);
  });

  it('go on with the chat under the bar, close on the open one, and ask for older chats on the last row', () => {
    const b = box({ ...MANY, older: 5 });
    expect(key(b, { key: ENTER })).toEqual([{ type: 'chats', ask: { kind: 'open', id: 7 } }]);
    expect(key({ ...b, at: 0 }, { key: ENTER })).toEqual([{ type: 'patch', patch: { chats: null } }]);
    expect(key({ ...b, at: 3 }, { key: ENTER })).toEqual([{ type: 'chats', ask: { kind: 'more' } }]);
    expect(key(b, { input: '3' })).toEqual([{ type: 'patch', patch: { chats: { ...b, at: 2 } } }, { type: 'chats', ask: { kind: 'open', id: 4 } }]);
  });

  it('do nothing on a second Enter while a call is under way', () => {
    expect(key(box(MANY, { busy: true }), { key: ENTER })).toEqual([]);
    expect(key(box(null, { busy: true }), { key: ENTER })).toEqual([]);
  });

  it('close the dialog on Esc, and a typed letter closes it into a line in the composer', () => {
    const ui = { ...keyContext().ui, chats: box(MANY) };
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toContainEqual({ type: 'patch', patch: { chats: null } });
    expect(routeKey(keyContext({ ui, input: 'h' }))).toEqual([{ type: 'patch', patch: { chats: null, focus: 'input' } }, { type: 'edit', action: { type: 'insert', text: 'h' } }]);
  });
});

describe('when a chat was last spoken in', () => {
  it('is said in the fewest words', () => {
    const at = (d: number, h = 12, m = 0): number => new Date(2026, 11, d, h, m).getTime();
    expect([NOW - 20_000, NOW - 5 * MIN, NOW - 2 * 60 * MIN, at(30, 9), at(28), at(12), new Date(2025, 10, 3).getTime()].map((t) => whenWords(t, NOW))).toEqual(['now', '5 min ago', '2h ago', 'yesterday', 'Mon', '12 Dec', '3 Nov 2025']);
  });
});
