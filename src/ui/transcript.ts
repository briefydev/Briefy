// Transcript mode as a pure model: the whole conversation, less-style keys, search with highlighted matches.
import type { Line } from './markdown.js';

export type TranscriptState = { readonly top: number; readonly query: string; readonly searching: boolean; readonly matches: readonly number[]; readonly match: number };

const HALF = 2;

export const emptyTranscript = (): TranscriptState => ({ top: 0, query: '', searching: false, matches: [], match: 0 });

const text = (l: Line): string => l.map((s) => s.text).join('');

const found = (lines: readonly Line[], query: string): number[] => (query === '' ? [] : lines.map((l, i) => (text(l).toLowerCase().includes(query.toLowerCase()) ? i : -1)).filter((i) => i >= 0));

const clamp = (top: number, lines: number, rows: number): number => Math.max(0, Math.min(Math.max(0, lines - rows), top));

export type TranscriptKey = 'up' | 'down' | 'pageUp' | 'pageDown' | 'halfUp' | 'halfDown' | 'top' | 'bottom' | 'next' | 'prev' | 'prevPrompt' | 'nextPrompt' | 'search' | 'accept' | 'cancel' | 'backspace' | { readonly type: 'char'; readonly char: string };

type Ctx = { readonly lines: readonly Line[]; readonly rows: number; readonly prompts: readonly number[] };

const jump = (s: TranscriptState, c: Ctx, index: number): TranscriptState => ({ ...s, match: index, top: clamp((s.matches[index] ?? 0) - Math.floor(c.rows / HALF), c.lines.length, c.rows) });

const move = (s: TranscriptState, c: Ctx, delta: number): TranscriptState => ({ ...s, top: clamp(s.top + delta, c.lines.length, c.rows) });

const promptJump = (s: TranscriptState, c: Ctx, dir: -1 | 1): TranscriptState => {
  const target = dir < 0 ? [...c.prompts].reverse().find((p) => p < s.top) : c.prompts.find((p) => p > s.top);
  return target === undefined ? s : { ...s, top: clamp(target, c.lines.length, c.rows) };
};

const typing = (s: TranscriptState, c: Ctx, k: TranscriptKey): TranscriptState => {
  if (k === 'accept') return s.matches.length > 0 ? jump({ ...s, searching: false }, c, 0) : { ...s, searching: false };
  if (k === 'cancel') return { ...s, searching: false, query: '', matches: [] };
  if (k === 'backspace') {
    const query = s.query.slice(0, -1);
    return { ...s, query, matches: found(c.lines, query) };
  }
  if (typeof k === 'object') {
    const query = s.query + k.char;
    return { ...s, query, matches: found(c.lines, query) };
  }
  return s;
};

const NAV: Readonly<Record<string, (s: TranscriptState, c: Ctx) => TranscriptState>> = {
  up: (s, c) => move(s, c, -1),
  down: (s, c) => move(s, c, 1),
  pageUp: (s, c) => move(s, c, -c.rows),
  pageDown: (s, c) => move(s, c, c.rows),
  halfUp: (s, c) => move(s, c, -Math.floor(c.rows / HALF)),
  halfDown: (s, c) => move(s, c, Math.floor(c.rows / HALF)),
  top: (s) => ({ ...s, top: 0 }),
  bottom: (s, c) => ({ ...s, top: clamp(Number.MAX_SAFE_INTEGER, c.lines.length, c.rows) }),
  next: (s, c) => (s.matches.length === 0 ? s : jump(s, c, (s.match + 1) % s.matches.length)),
  prev: (s, c) => (s.matches.length === 0 ? s : jump(s, c, (s.match - 1 + s.matches.length) % s.matches.length)),
  prevPrompt: (s, c) => promptJump(s, c, -1),
  nextPrompt: (s, c) => promptJump(s, c, 1),
  search: (s) => ({ ...s, searching: true, query: '' }),
};

export const reduceTranscript = (s: TranscriptState, c: Ctx, k: TranscriptKey): TranscriptState => {
  if (s.searching) return typing(s, c, k);
  return typeof k === 'object' ? s : (NAV[k]?.(s, c) ?? s);
};

/** Lines in view, matches highlighted. */
export const transcriptView = (s: TranscriptState, lines: readonly Line[], rows: number): readonly Line[] => {
  const hit = new Set(s.matches);
  return lines.slice(s.top, s.top + rows).map((l, i) => (hit.has(s.top + i) ? l.map((sp) => ({ ...sp, inverse: true })) : l));
};

type Flags = { readonly upArrow: boolean; readonly downArrow: boolean; readonly pageUp: boolean; readonly pageDown: boolean; readonly return: boolean; readonly escape: boolean; readonly backspace: boolean; readonly delete: boolean; readonly ctrl: boolean };

const CTRL: Readonly<Record<string, TranscriptKey>> = { u: 'halfUp', d: 'halfDown', b: 'pageUp', f: 'pageDown' };
const PLAIN: Readonly<Record<string, TranscriptKey>> = { j: 'down', k: 'up', g: 'top', G: 'bottom', n: 'next', N: 'prev', '{': 'prevPrompt', '}': 'nextPrompt', '/': 'search', ' ': 'pageDown', b: 'pageUp' };

const searchKey = (input: string, key: Flags): TranscriptKey | null => {
  if (key.return) return 'accept';
  if (key.backspace || key.delete) return 'backspace';
  return input === '' ? null : { type: 'char', char: input };
};

const arrowKey = (key: Flags): TranscriptKey | null => (key.upArrow ? 'up' : key.downArrow ? 'down' : key.pageUp ? 'pageUp' : key.pageDown ? 'pageDown' : null);

/** The less-style key for a keypress in transcript mode, or null. */
export const transcriptKey = (input: string, key: Flags, { searching }: { readonly searching: boolean }): TranscriptKey | null => {
  if (key.escape) return 'cancel';
  if (searching) return searchKey(input, key);
  const arrow = arrowKey(key);
  if (arrow) return arrow;
  return key.ctrl ? (CTRL[input] ?? null) : (PLAIN[input] ?? null);
};
