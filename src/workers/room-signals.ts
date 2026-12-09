// What a room is doing, read from what its program tells its terminal and its hooks — never from the words on its
// screen (rooms P1b, task row 4; the reference's "signals, not screen reading"). The rungs, first to last: the CLI's
// own hooks, then its title, then its bells and progress, then stillness — and "unknown" rather than a wrong guess.
// herdr reads the same CLI off its screen and fixed those rules ten times in two months (the reference's B4); a
// hook is the vendor's own statement, and a title is the one it keeps for the terminal's tab.
import { targetOf } from './describe.js';
import { withoutAnsi } from './filter.js';
import type { Hook } from './hooks.js';
import type { Signs } from './vt-thread.js';

/** `closed`: its program ended and nothing brings it back until you do (`rooms.ts ended`) — never a reading its CLI
 *  gives; the room sets it. */
export type RoomState = 'starting' | 'working' | 'needs you' | 'idle' | 'unknown' | 'closed';

/** A room's reading: its state and the line its row says under it. `hookAt`: when the last hook heard was written,
 *  0 before any — once one has spoken, the bells and the progress bar are the CLI's to use for its own ends and are
 *  not read. `by`: the rung that set the state — a question a hook raised is put down only by a hook. `at`: when a
 *  rung last spoke. */
export type Reading = { readonly state: RoomState; readonly line: string; readonly hookAt: number; readonly by: 'hook' | 'terminal'; readonly bells: number; readonly at: number };

/** A CLI's title as its state (dated, R23): the glyph it puts in front of the title while it works and while it
 *  waits for you — and, for a CLI whose title says so, while a question of its own waits on you. `hooksEndTurns`: its
 *  hooks say every turn's end, an interrupt too, so once one has spoken its title is read for a question alone — the
 *  other CLI spins its title while it names a thread after a turn (task row 5), which read as work. */
export type Titles = { readonly working: RegExp; readonly idle: RegExp; readonly blocked?: RegExp; readonly hooksEndTurns?: true };

/** How long a working room may say nothing — no hook, no title, no bell — before its row stops claiming it works. */
export const STILL_MS = 90_000;
const LINE_CHARS = 60;

export const firstReading = (at: number): Reading => ({ state: 'starting', line: '', hookAt: 0, by: 'terminal', bells: 0, at });

/** The row's words: the state, and what it is about. */
export const readingLine = (r: Pick<Reading, 'state' | 'line'>): string => (r.line === '' ? r.state : `${r.state} · ${r.line}`);

/** A line of the CLI's own, as a row has room for it: one line, no colours, cut short. */
const oneLine = (text: string): string => {
  const flat = withoutAnsi(text).replace(/\s+/gu, ' ').trim();
  return flat.length <= LINE_CHARS ? flat : `${flat.slice(0, LINE_CHARS)}…`;
};

const said = (r: Reading, state: RoomState, line: string, at: number): Reading => ({ ...r, state, line: oneLine(line), hookAt: at, by: 'hook', at: Math.max(r.at, at) });
const shown = (r: Reading, state: RoomState, line: string, at: number): Reading => ({ ...r, state, line, by: 'terminal', at });

/** One call, said the way a row has room for: the tool and what it touches. */
const callLine = (tool: string, input: unknown): string => {
  const target = targetOf(input);
  return target === '' ? tool : `${tool} ${target}`;
};

const YOUR_TURN = 'your turn';

const RESUMED = `resumed — ${YOUR_TURN}`;
const INTERRUPTED = `interrupted — ${YOUR_TURN}`;

type Call = Extract<Hook, { readonly tool_name: string }>;

/** A call: working on it, or — the moment its dialog is drawn — waiting on you to allow it. */
const heardCall = (r: Reading, h: Call, at: number): Reading => (h.hook_event_name === 'PermissionRequest' ? said(r, 'needs you', `allow ${callLine(h.tool_name, h.tool_input)}?`, at) : said(r, 'working', callLine(h.tool_name, h.tool_input), at));

/** The permission prompt six seconds late, or the idle one a minute after a stop; anything else it says is news. */
const notified = (r: Reading, h: Extract<Hook, { hook_event_name: 'Notification' }>, at: number): Reading => {
  if (h.notification_type === 'permission_prompt') return said(r, 'needs you', h.message, at);
  return h.notification_type === 'idle_prompt' ? said(r, 'idle', YOUR_TURN, at) : r;
};

/** What the CLI said, or these words where it said nothing. */
const orSaid = (text: string, otherwise: string): string => (text === '' ? otherwise : text);

/** A turn's own events: it began, it asked, it ended — or failed, or was cut short. */
const heardTurn = (r: Reading, h: Exclude<Hook, Call>, at: number): Reading => {
  switch (h.hook_event_name) {
    case 'SessionStart':
      return said(r, 'idle', h.source === 'resume' ? RESUMED : YOUR_TURN, at);
    case 'UserPromptSubmit':
      return said(r, 'working', h.prompt, at);
    case 'Notification':
      return notified(r, h, at);
    case 'Stop':
      return said(r, 'idle', YOUR_TURN, at);
    case 'StopFailure':
      return said(r, 'idle', `stopped: ${orSaid(h.error_details, 'a model call failed')}`, at);
    case 'SessionEnd':
      return said(r, 'unknown', `its session ended${h.reason === '' ? '' : ` (${h.reason})`}`, at);
    case 'Interrupt':
      return said(r, 'idle', INTERRUPTED, at);
  }
};

/** Its CLI said it is out of quota (task row 52, `room-refusal.ts`): the turn ended on it, said as the CLI's own word
 *  is — a hook's, which a title no longer talks over where the CLI's hooks end its turns, nor a bell or a progress bar. */
export const outOfQuota = (r: Reading, words: string, at: number): Reading => said(r, 'idle', `out of quota: ${words}`, at);

/** A hook: the first rung, and the one that decides whenever it speaks. `at` is when the hook wrote its event; the
 *  CLI waits on each of a room's hooks, so they arrive in the order it made them (`hooks.ts ROOM_EVENTS`). */
export const heardHook = (r: Reading, hook: Hook, at: number): Reading => ('tool_name' in hook ? heardCall(r, hook, at) : heardTurn(r, hook, at));

/** The title's own reading, or null where it says nothing this CLI's table knows — or nothing it is read for now. */
const titledOf = (titles: Titles | null, title: string, r: Reading): RoomState | null => {
  if (titles === null) return null;
  if (titles.blocked?.test(title) === true) return 'needs you';
  if (titles.hooksEndTurns === true && r.hookAt > 0) return null;
  return titles.working.test(title) ? 'working' : titles.idle.test(title) ? 'idle' : null;
};

/** What the terminal was told: the title, then — only where no hook ever spoke — a new bell and the progress bar.
 *  The title is read even with hooks, because the one gap they leave is the interrupt: the vendor's stop hook does
 *  not fire when you press Esc (the reference's A4), and its title turns idle at once. A question a hook raised is
 *  never talked over by the title, which keeps spinning while the dialog is up. */
export const heardSigns = (r: Reading, signs: Signs, titles: Titles | null, at: number): Reading => {
  const next = { ...r, bells: signs.bells };
  if (r.state === 'needs you' && r.by === 'hook') return next;
  const titled = titledOf(titles, signs.title, r);
  if (titled !== null) return titledAs(next, titled, at);
  return r.hookAt > 0 ? next : rungOfBells(next, { rang: signs.bells > r.bells, progress: signs.progress }, at);
};

/** The title's word, where it changes the state. A spinner before the session's first word is its start, not work: a
 *  CLI loads its servers and its folder check under one (the other CLI spins for ~8 s, task row 5). */
const titledAs = (r: Reading, titled: RoomState, at: number): Reading => {
  if (titled === r.state || (titled === 'working' && r.state === 'starting')) return r;
  return shown(r, titled, TITLE_LINES[titled] ?? (r.state === 'working' ? r.line : ''), at);
};

/** What a title says on the row: its own words for the states it names, the last line kept for "working". */
const TITLE_LINES: Partial<Record<RoomState, string>> = { idle: YOUR_TURN, 'needs you': 'asks you something' };

/** OSC 9;4's states that mean it is going: toward a known end, or with none known. */
const TOWARD_AN_END = 1;
const NO_END_KNOWN = 3;
const GOING: readonly number[] = [TOWARD_AN_END, NO_END_KNOWN];

/** The third rung, for a CLI no hook speaks for: a new bell is a question, a progress bar that goes is work. */
const rungOfBells = (r: Reading, heard: { readonly rang: boolean; readonly progress: number }, at: number): Reading => {
  if (heard.rang) return shown(r, 'needs you', 'it rang', at);
  return GOING.includes(heard.progress) && r.state !== 'working' ? shown(r, 'working', '', at) : r;
};

/** The last rung: a room that claimed to work and has said nothing since, by any rung, is not claimed to. */
export const stillness = (r: Reading, now: number): Reading => (r.state === 'working' && now - r.at >= STILL_MS ? { ...r, state: 'unknown', line: 'quiet — no signal says why', at: now } : r);
