// A room's CLI out of quota (task row 52), read where each CLI says it — never off a word that merely shows up in a
// file or a command's output. The screens are the CLIs' own, captured 2026-10-03 against a stand-in API that answered
// 429 (Codex 0.157.1: usage_limit_reached; Gemini 0.62.0: a daily QuotaFailure), no model called.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import { screenResult, type ScreenView } from '../core/rpc.js';
import { ROOM_REFUSAL } from './claude-room.js';
import { USAGE_LIMIT } from './codex-room.js';
import { QUOTA_DIALOG } from './gemini-room.js';
import type { Hook } from './hooks.js';
import { REFUSAL_STILL_MS, refusedIn, watchRefusals, type Refusal } from './room-refusal.js';

const T = { transcript_path: '' } as const;
const failed = (error: string, said: string): Hook => ({ ...T, hook_event_name: 'StopFailure', error, error_details: '', last_assistant_message: said });

describe('the first CLI out of quota, by its hook', () => {
  it('is its stop that failed on its rate limit, in its own words', () => {
    const said = "You've hit your session limit · resets 5pm (Asia/Calcutta)";
    expect(refusedIn(ROOM_REFUSAL, failed('rate_limit', said))).toBe(said);
    expect(refusedIn(ROOM_REFUSAL, failed('rate_limit', "You're out of usage credits. /model to switch models."))).toBe("You're out of usage credits. /model to switch models.");
  });

  it('is never its server’s own throttle, another failure, or a turn that ended well quoting the words', () => {
    expect(refusedIn(ROOM_REFUSAL, failed('rate_limit', 'API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited'))).toBeNull();
    expect(refusedIn(ROOM_REFUSAL, failed('server_error', "You've hit your session limit · resets 5pm"))).toBeNull();
    expect(refusedIn(ROOM_REFUSAL, { ...T, hook_event_name: 'Stop', last_assistant_message: "You've hit your session limit · resets 5pm" })).toBeNull();
    expect(refusedIn(USAGE_LIMIT, failed('rate_limit', "You've hit your session limit"))).toBeNull();
  });
});

/** A screen of these rows, under `kept` rows of scrollback, `retired` of them ever scrolled off. */
const screenOf = (rows: readonly string[], o: { readonly kept?: number; readonly retired?: number } = {}): ScreenView =>
  screenResult.parse({ rows: [...Array.from({ length: o.kept ?? 0 }, () => ''), ...rows].map((t) => [{ t }]), size: { cols: 78, rows: rows.length }, cursor: { row: 0, col: 0, visible: true }, last: '', retired: o.retired ?? 0 });

const CODEX = ['› hello', '', '■ You’ve hit your usage limit. Upgrade to Pro', '(https://chatgpt.com/explore/pro), visit', 'https://chatgpt.com/codex/settings/usage to purchase more credits or try again', 'at 2:20 PM.', '', '› Ask Codex to do anything'];
const BOX = '╭────────────────────────────────────────────────────────────────────────────╮';
const GEMINI = [BOX, '│                                                                            │', '│ Usage limit reached for gemini-3.5-flash-lite.                             │', '│ /stats model for usage details                                             │', '│ /model to switch models.                                                   │', '│ ● 1. Switch to gemini-3.1-pro-preview-customtools                          │', '│   2. Stop                                                                  │', BOX.replace('╭', '╰').replace('╮', '╯')];

/** A watch over a screen that shows `shown()`: what it said, and the watch. */
const watching = (refusal: Refusal, shown: () => ScreenView): { readonly said: string[]; readonly watch: ReturnType<typeof watchRefusals> } => {
  const said: string[] = [];
  return { said, watch: watchRefusals(refusal, { view: () => Promise.resolve(ok(shown())) }, (words) => said.push(words)) };
};

/** What a room at work says of these rows once its screen has gone still long enough, `looks` times over. */
const stillAtWork = async (refusal: Refusal, rows: readonly string[], looks = 1): Promise<readonly string[]> => {
  const { said, watch } = watching(refusal, () => screenOf(rows));
  for (let n = 0; n < looks; n += 1) {
    watch.moved('working');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS);
  }
  return said;
};

describe('a CLI out of quota, off its own screen', () => {
  // The watch's own clock alone: its still screen is a timeout.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is Codex’s error cell and Gemini’s quota dialog, once each, once the screen of a room at work goes still', async () => {
    expect(await stillAtWork(USAGE_LIMIT, CODEX, 2)).toEqual(['You’ve hit your usage limit. Upgrade to Pro']);
    expect(await stillAtWork(QUOTA_DIALOG, GEMINI, 2)).toEqual(['Usage limit reached for gemini-3.5-flash-lite.']);
    // Not before the screen has been still that long: a turn at work moves it sooner.
    const early = watching(USAGE_LIMIT, () => screenOf(CODEX));
    early.watch.moved('working');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS - 1);
    early.watch.moved('working');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS - 1);
    expect(early.said).toEqual([]);
    early.watch.close();
  });

  it('never reads a room at rest, or words in a command’s output, the agent’s reply or a file it showed', async () => {
    const quoted = ['  └ ■ You’ve hit your usage limit. Upgrade to Pro', '• You’ve hit your usage limit.', '│ Usage limit reached for gemini-3.5-flash-lite.                             │', '│ cat notes.md                                                               │'];
    for (const refusal of [USAGE_LIMIT, QUOTA_DIALOG]) expect(await stillAtWork(refusal, quoted)).toEqual([]);
    const resting = watching(USAGE_LIMIT, () => screenOf(CODEX));
    resting.watch.moved('idle');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS * 2);
    expect(resting.said).toEqual([]);
  });

  it('takes a refusal on the screen at your prompt for an old one, and says the next one, wherever it scrolled to', async () => {
    let shown = screenOf(CODEX);
    const { said, watch } = watching(USAGE_LIMIT, () => shown);
    watch.asked();
    await vi.advanceTimersByTimeAsync(0);
    watch.moved('working');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS);
    expect(said).toEqual([]);
    // Two rows on, the old line has scrolled up by two and a new one is drawn under it.
    shown = screenOf([...CODEX.slice(2), '› again', '■ You’ve hit your usage limit for gpt-6-astra. Switch to another model now'], { kept: 2, retired: 2 });
    watch.moved('working');
    await vi.advanceTimersByTimeAsync(REFUSAL_STILL_MS);
    expect(said).toEqual(['You’ve hit your usage limit for gpt-6-astra. Switch to another model now']);
  });

  it('reads nothing for a CLI that says it by its hook', async () => {
    expect(await stillAtWork(ROOM_REFUSAL, CODEX)).toEqual([]);
  });
});
