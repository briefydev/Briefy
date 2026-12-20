// A CLI's opening question the room has already answered (task row 6): Codex's "Folder access" screen, as 0.157.1
// draws it, gets the room's Enter — only while it is on the screen with open restricted under the cursor, again while
// a dropped Enter leaves it there (task row 36), and never after the room has opened.
import { describe, expect, it } from 'vitest';
import { PTY } from '../core/budgets.js';
import { ok } from '../core/result.js';
import type { ScreenView } from '../core/rpc.js';
import { FOLDER_ACCESS } from './codex-room.js';
import { openingAnswer } from './room-opening.js';
import { watchSignedOut } from './room-signed-out.js';
import { claudeCodeAdapter } from './claude-code.js';
import { codexAdapterFor } from './codex.js';
import { looked, screenOf, until } from './fixture.js';

const WAIT_MS = 2000;

const DIALOG = ['   Folder access  /Users/x/repo', '  Config, hooks, and exec policies from untrusted folders stay disabled.', ' › 1. Open restricted', '   2. Quit', '  enter continue · esc quit'];
const COMPOSER = ['╭──────────────────────────╮', '│ >_ OpenAI Codex (v0.157.1) │', '╰──────────────────────────╯', '  › Ask Codex to do anything'];

const view = (lines: readonly string[]): ScreenView => screenOf(lines);

/** Each of `screens` up in turn — `show` puts it there — and the screen moving `moves` times on each, every look
 *  answered (and the one a move during it asked for after it) before the next comes. */
const inTurn = async (screens: readonly (readonly string[])[], o: { readonly moves: number; readonly show: (screen: readonly string[]) => void; readonly look: () => void }): Promise<void> => {
  for (const screen of screens) {
    o.show(screen);
    for (let n = 0; n < o.moves; n += 1) o.look();
    await looked();
  }
};

/** The keys typed into a screen that shows each of `screens` in turn, looked at `moves` times on each — the room opened
 *  at 0, and the clock at `at` when it looks. */
const typedOver = async (screens: readonly (readonly string[])[], o: { readonly moves: number; readonly at?: number; readonly opening?: typeof FOLDER_ACCESS }): Promise<readonly string[]> => {
  const typed: string[] = [];
  let shown: readonly string[] = [];
  let clock = 0;
  const look = openingAnswer(o.opening, { view: () => Promise.resolve(ok(view(shown))), type: (keys) => typed.push(Buffer.from(keys).toString()) }, () => clock);
  clock = o.at ?? 0;
  await inTurn(screens, { moves: o.moves, show: (screen) => { shown = screen; }, look });
  return typed;
};

describe('an opening screen', () => {
  it('is answered once, only when it is on the screen', async () => {
    expect(await typedOver([COMPOSER.slice(0, 2), DIALOG, COMPOSER], { moves: 2, opening: FOLDER_ACCESS })).toEqual(['\r']);
  });

  it('looks again at a move that came during a look: a screen drawn in pieces is not missed', async () => {
    const typed: string[] = [];
    let shown: readonly string[] = DIALOG.slice(0, 2);
    const look = openingAnswer(FOLDER_ACCESS, { view: () => Promise.resolve(ok(view(shown))), type: (keys) => typed.push(Buffer.from(keys).toString()) });
    look();
    shown = DIALOG;
    look();
    expect(await until(() => typed.length > 0, WAIT_MS)).toBe(true);
    expect(typed).toEqual(['\r']);
  });

  it('types again while a dropped answer leaves the screen there, and is done once it has gone', async () => {
    const typed: string[] = [];
    let shown: readonly string[] = DIALOG;
    const look = openingAnswer(FOLDER_ACCESS, { view: () => Promise.resolve(ok(view(shown))), type: (keys) => typed.push(Buffer.from(keys).toString()) });
    look();
    look();
    expect(await until(() => typed.length === 2, WAIT_MS)).toBe(true);
    shown = COMPOSER;
    look();
    await new Promise((resolve) => setTimeout(resolve, PTY.openingRetryMs * 2));
    shown = DIALOG;
    look();
    await new Promise((resolve) => setTimeout(resolve, PTY.openingRetryMs * 2));
    expect(typed).toEqual(['\r', '\r']);
  });

  it('leaves a quit under the cursor alone, and stops looking once the room has opened', async () => {
    const quit = DIALOG.map((line) => line.replace('›', ' ')).map((line) => (line.includes('2. Quit') ? ' › 2. Quit' : line));
    expect(await typedOver([quit], { moves: 1, opening: FOLDER_ACCESS })).toEqual([]);
    expect(await typedOver([DIALOG], { moves: 1, at: PTY.openingMs + 1, opening: FOLDER_ACCESS })).toEqual([]);
  });

  it('is nothing for a CLI with no opening screen', async () => {
    expect(await typedOver([DIALOG], { moves: 1 })).toEqual([]);
  });
});

// Sign in on the fly (2026-10-05): a room's CLI on its own login screen is heard once each time it comes up — never for
// a screen that merely moves while it stays — so the row says `not signed in` and the bar offers the sign-in every room
// uses. The words are each CLI's own, as each drew them with no login on a real terminal (Codex 0.160.0, the first CLI
// 2.1.289; 2026-10-05).
const CODEX_LOGIN = ["  Welcome to Codex, OpenAI's command-line coding agent", '  › 1. Sign in with ChatGPT', '    2. Sign in with Device Code', '    3. Provide your own API key'];
const FIRST_LOGIN = [' Select login method:', ' › 1. Claude account with subscription · Pro, Max, Team, or Enterprise', '   2. Anthropic Console account · API usage billing'];

/** How often the login screen is heard over these screens, the screen moving twice on each. */
const heardOver = async (screen: RegExp | undefined, screens: readonly (readonly string[])[]): Promise<number> => {
  let shown: readonly string[] = [];
  let heard = 0;
  const look = watchSignedOut(screen, { view: () => Promise.resolve(ok(view(shown))) }, () => {
    heard += 1;
  });
  await inTurn(screens, { moves: 2, show: (s) => { shown = s; }, look });
  return heard;
};

describe('a room’s CLI on its own login screen', () => {
  const codex = codexAdapterFor(null).room?.signIn;
  const first = claudeCodeAdapter.room?.signIn;

  it('is heard once while it stays up, and again only after something else was shown', async () => {
    expect(await heardOver(codex?.screen, [COMPOSER, CODEX_LOGIN, CODEX_LOGIN])).toBe(1);
    expect(await heardOver(codex?.screen, [CODEX_LOGIN, COMPOSER, CODEX_LOGIN])).toBe(2);
    expect(await heardOver(first?.screen, [FIRST_LOGIN])).toBe(1);
  });

  it('is never heard on a CLI’s prompt, nor on a CLI with no login screen known', async () => {
    expect(await heardOver(codex?.screen, [COMPOSER, COMPOSER])).toBe(0);
    expect(await heardOver(first?.screen, [CODEX_LOGIN])).toBe(0);
    expect(await heardOver(undefined, [CODEX_LOGIN])).toBe(0);
  });

  // Task row 106: each sign-in its vendor's own way — Claude Code's own `claude auth login`, and for Codex Briefy's own Sign
  // in with ChatGPT, consented once in your browser (Codex's own `auth.json` is never read now).
  it('is signed in its vendor’s own way, as you: Claude Code’s own login, Briefy’s Sign in with ChatGPT for Codex', () => {
    expect([codex?.args.slice(-2), codex?.headless]).toEqual([['login', 'chatgpt'], undefined]);
    expect([first?.args, first?.headless]).toEqual([['auth', 'login'], undefined]);
  });

  // Task row 111: the screen said "Codex isn't signed in" to someone signed in to Codex — its sign-in names the plan instead.
  it('names the plan Codex’s sign-in asks your OK for; Claude Code’s own login names none', () => {
    expect([codex?.plan, first?.plan]).toEqual(['your ChatGPT plan', undefined]);
  });
});
