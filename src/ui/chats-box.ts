// `/chats`: the folder's chats in a dialog, newest spoken in first, the bar on the newest other one. Enter goes on with
// the chat under the bar (`chat.open`), a last row asks for older chats, and Esc closes. The daemon's two calls are the
// engine's (`engine/chats-open.ts`); what is drawn and what each key asks is here.
import type { ChatList, ChatRow } from '../core/rpc-chats.js';
import { wrapPlain } from './markdown.js';
import { widthOf, type Cell } from './paint/model.js';
import { clipWords } from './paint/lay.js';
import { about, ABOUT_INDENT, BLANK, indented, OPTION_INDENT, options, type Key, type Option } from './screens/dialog.js';
import type { Modal } from './screens/cockpit.js';
import { OPTION_DIGITS } from './keys.js';
import type { Command, KeyContext } from './keymap.js';

/** The dialog's state: the list once read, how many it asked for, the bar, a call under way, and the last refusal. */
export type ChatsBox = { readonly list: ChatList | null; readonly limit: number; readonly at: number; readonly busy?: true; readonly refused?: string };
/** What a key asks the daemon for: older chats, or going on with one. */
export type ChatsAsk = { readonly kind: 'more' } | { readonly kind: 'open'; readonly id: number };

/** How many chats a read asks for, and how many more "Show older" adds. */
export const CHATS_PAGE = 50;
/** The box as `/chats` opens it, before the list is read. */
export const CHATS_OPENING: ChatsBox = { list: null, limit: CHATS_PAGE, at: 0, busy: true };

/** Where the bar starts: on the newest chat that is not the open one. */
export const firstAt = (list: ChatList): number => Math.max(0, list.rows.findIndex((r) => !r.open));
/** The rows the bar walks: every chat, then "Show older" where the limit left some out. */
const choices = (list: ChatList): number => list.rows.length + (list.older > 0 ? 1 : 0);

/** What Enter on choice `i` does: nothing while a call is under way, close on the open chat, else ask the daemon. */
const act = (box: ChatsBox, i: number): Command[] => {
  const list = box.list;
  if (box.busy === true || list === null || i >= choices(list)) return [];
  const row = list.rows[i];
  if (row === undefined) return [{ type: 'chats', ask: { kind: 'more' } }];
  return row.open ? [{ type: 'patch', patch: { chats: null } }] : [{ type: 'chats', ask: { kind: 'open', id: row.id } }];
};

/** The dialog's keys: ↑↓ move the bar, Enter or a row's digit takes it. Any other key is not the dialog's, so a letter
 *  begins a line (`keymap-stack.ts lineBegun`). */
export const chatsKey = (c: KeyContext, box: ChatsBox): Command[] => {
  const count = box.list === null ? 0 : choices(box.list);
  if (c.key.upArrow || c.key.downArrow) return count === 0 ? [] : [{ type: 'patch', patch: { chats: { ...box, at: Math.max(0, Math.min(count - 1, box.at + (c.key.upArrow ? -1 : 1))) } } }];
  return c.key.return ? act(box, box.at) : picked(c, box, count);
};
/** A row's digit: the bar on it, and Enter taken there. */
const picked = (c: KeyContext, box: ChatsBox, count: number): Command[] => {
  const digit = c.key.ctrl || c.key.meta ? -1 : OPTION_DIGITS.indexOf(c.input);
  return digit < 0 || digit >= count ? [] : [{ type: 'patch', patch: { chats: { ...box, at: digit } } }, ...act({ ...box, at: digit }, digit)];
};

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WEEK = 604_800_000;
const DAYS: readonly string[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS: readonly string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/** When a chat was last spoken in, in the fewest words: now, minutes or hours ago today, yesterday, the weekday within a
 *  week, else the day and month, and the year where it is not this one. */
export const whenWords = (at: number, now: number): string => {
  const ago = now - at, day = new Date(at), today = startOfDay(now);
  if (ago < MINUTE) return 'now';
  if (at >= today && ago < HOUR) return `${String(Math.floor(ago / MINUTE))} min ago`;
  if (at >= today) return `${String(Math.floor(ago / HOUR))}h ago`;
  if (at >= today - DAY) return 'yesterday';
  if (at >= today - WEEK) return DAYS[day.getDay()] ?? '';
  const date = `${String(day.getDate())} ${MONTHS[day.getMonth()] ?? ''}`;
  return day.getFullYear() === new Date(now).getFullYear() ? date : `${date} ${String(day.getFullYear())}`;
};

/** How many lines a row's first line may take in the list: a long one cannot fill the dialog. */
const ROW_LINES = 2;
/** The row's words cut to `ROW_LINES` lines of `room`, the last cut by its width in cells with `…`. */
const cutTo = (text: string, room: number): string => {
  // A wrapped line keeps its trailing space; trimmed here so the join leaves one space between words.
  const lines = wrapPlain(text, room).map((line) => line.trimEnd());
  return lines.length <= ROW_LINES ? text : [...lines.slice(0, ROW_LINES - 1), clipWords(lines.slice(ROW_LINES - 1).join(' '), room)].join(' ');
};

/** One chat as a row: its first line, the time at the right, and who sent the line where it was not this composer. */
const rowOf = (row: ChatRow, o: { readonly room: number; readonly now: number }): Option => {
  const when = whenWords(row.last, o.now);
  return { label: cutTo(row.first, o.room - OPTION_INDENT - widthOf(when) - KEY_ROOM), current: row.open, key: when, ...(row.from === undefined ? {} : { description: `from ${row.from}` }) };
};
/** The columns a row's time and the air before it take. */
const KEY_ROOM = 3;

const WALK_KEYS: readonly Key[] = [{ key: '↵', word: 'go on' }, { key: '↑↓', word: 'move' }, { key: '1-9', word: 'pick' }, { key: 'esc', word: 'close' }];
const CLOSE_KEYS: readonly Key[] = [{ key: 'esc', word: 'close' }];

/** What the dialog says above its rows. */
const said = (list: ChatList | null, folder: string): string => {
  if (list === null) return `Reading the chats in ${folder}…`;
  if (list.rows.length === 0) return `No chat in ${folder} has a line sent to it yet.`;
  return list.rows.length === 1 && list.older === 0 ? `This is the only chat in ${folder} so far. /clear starts a new one, and this one stays here.` : `The chats in ${folder}, newest first. Enter goes on with one; the one you leave is kept.`;
};
const RUNNING = 'An answer is running. Going to another chat stops it; what it said so far is kept.';

/** The words above the rows: what the dialog is for, the running answer's warning where there is another chat to go
 *  to, and a refusal in the daemon's own words. */
const headOf = (box: ChatsBox, o: { readonly room: number; readonly folder: string; readonly running: boolean }): readonly (readonly Cell[])[] => [
  ...about(said(box.list, o.folder), { room: o.room }),
  ...(o.running && (box.list?.rows.length ?? 0) > 1 ? about(RUNNING, { room: o.room, ink: 'yellow' }) : []),
  ...(box.refused === undefined ? [] : about(box.refused, { room: o.room, ink: 'red' })),
];
/** The choices: each chat, then "Show older" where the limit left some out. */
const itemsOf = (list: ChatList | null, o: { readonly room: number; readonly now: number }): readonly Option[] =>
  list === null ? [] : [...list.rows.map((row) => rowOf(row, o)), ...(list.older > 0 ? [{ label: `Show ${String(list.older)} older`, words: true }] : [])];

/** The `/chats` dialog: what it is for, the running answer's warning, a refusal in its own words, then the rows with
 *  the bar kept in view. */
export const chatsDialog = (box: ChatsBox, o: { readonly wide: number; readonly folder: string; readonly running: boolean; readonly now: number }): Modal => {
  const room = o.wide - ABOUT_INDENT;
  const head = headOf(box, { ...o, room });
  const items = itemsOf(box.list, { room, now: o.now });
  const rows = items.length === 0 ? [] : options(items, { bar: box.at, room, kind: 'opened' });
  const above = head.length + (rows.length === 0 ? 0 : 1);
  const picks = [...Array.from({ length: above }, () => null), ...rows.flatMap((r, i) => r.map(() => i))];
  return { id: 'chats', kind: 'opened', title: 'chats', cells: indented([...head, ...(rows.length === 0 ? [] : [BLANK]), ...rows.flat()]), picks, at: Math.max(0, picks.indexOf(box.at)), keys: items.length > 1 ? WALK_KEYS : CLOSE_KEYS };
};
