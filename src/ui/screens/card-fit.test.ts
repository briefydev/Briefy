// A card is never cut: whatever its room, its title and the answer Enter takes are drawn, and what is not is counted.
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import { modalHit, modalRegion } from './cockpit-dialog.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import type { FrameInput } from './frame.js';
import type { Question } from '../state.js';

const LONG = Array.from({ length: 40 }, (_, i) => `asked line ${String(i + 1)}.`).join('\n');
const WORDY = Array.from({ length: 6 }, (_, i) => `choice ${String(i + 1)} says at some length what it would do and what it would cost you to take it now, end ${String(i + 1)}`);
const ask = (text: string, options: readonly string[]): Question => ({ questionId: 'q1', text, options: [...options] });

const row = (rows: readonly string[], words: string): number => rows.findIndex((r) => r.includes(words));
const drawn = (f: FrameInput): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(f)));
const at = (question: Question, size: readonly [number, number], ui: Partial<FrameInput['ui']> = {}): FrameInput => {
  const base = wideFrame();
  const [columns, rows] = size;
  return { ...base, ui: { ...base.ui, ...ui }, size: { columns, rows }, question };
};

const SIZES = [[160, 44], [120, 30], [80, 24], [80, 16], [60, 12], [60, 10]] as const;
/** The height an answer of several rows no longer fits whole: its first is drawn. */
const SMALLEST = 10;

describe('a card in the room it has', () => {
  it('draws its title and the whole answer Enter takes, at every size and on every answer', () => {
    const cards = SIZES.flatMap((size) => ['Pick one.', LONG].flatMap((text) => WORDY.map((_, choice) => ({ size, text, choice }))));
    for (const { size, text, choice } of cards) {
      const rows = drawn(at(ask(text, WORDY), size, { choice }));
      const where = `${size.join('x')} answer ${String(choice + 1)}`;
      expect(row(rows, 'briefy asks'), where).toBeGreaterThan(0);
      expect(row(rows, `❯ ${String(choice + 1)}. choice`), where).toBeGreaterThan(0);
      if (size[1] > SMALLEST) expect(rows.join(' ').replace(/[│┃┐┌\s]+/gu, ' '), where).toContain(`end ${String(choice + 1)}`);
    }
  });

  it('keeps the question over two short answers on the smallest screen', () => {
    const rows = drawn(at(ask('Which colour?', ['red', 'blue']), [60, 12]));
    expect(row(rows, 'Which colour?')).toBeGreaterThan(row(rows, 'briefy asks'));
    expect(row(rows, '❯ 1. red')).toBeGreaterThan(row(rows, 'Which colour?'));
    expect(row(rows, '2. blue')).toBe(row(rows, '❯ 1. red') + 1);
  });

  it('counts what is out of the question’s window, and the wheel moves it under answers that stay', () => {
    const size = [80, 24] as const;
    const f = at(ask(LONG, ['yes', 'no']), size);
    const region = modalRegion(cockpitFrom(f), { cols: size[0], rows: size[1] });
    expect(region?.total).toBe(40);
    const out = 40 - (region?.shown ?? 0);
    expect(row(drawn(f), `${String(out)} more below`)).toBeGreaterThan(0);
    const down = drawn(at(ask(LONG, ['yes', 'no']), size, { modalScroll: 5 }));
    expect(row(down, `5 above · ${String(out - 5)} below`)).toBeGreaterThan(0);
    expect(row(down, '❯ 1. yes')).toBe(row(drawn(f), '❯ 1. yes'));
    expect(row(drawn(at(ask(LONG, ['yes', 'no']), size, { modalScroll: out })), `${String(out)} more above`)).toBeGreaterThan(0);
  });

  it('leaves a blank row between what is out of the window and the answers, where the card has the height', () => {
    const gapAt = (size: readonly [number, number]): string => {
      const rows = drawn(at(ask(LONG, ['yes', 'no']), size));
      const count = row(rows, 'more below');
      expect(count, size.join('x')).toBeGreaterThan(0);
      return (rows.slice(count + 1, row(rows, '❯ 1. yes')).at(0) ?? 'none').replace(/[─│┃┌┐└┘\s]/gu, '');
    };
    for (const size of [[150, 34], [80, 24]] as const) expect(gapAt(size), size.join('x')).toBe('');
  });

  it('counts only the answers drawn whole, and presses the answer drawn where it is pressed', () => {
    const f = at(ask('Pick one.', WORDY), [80, 13], { choice: 4 });
    const rows = drawn(f);
    expect(rows.some((r) => /answers? 5(?:–\d)? of 6/u.test(r))).toBe(true);
    const y = row(rows, '❯ 5. choice');
    const v = cockpitFrom(f);
    const hit = modalHit(v, { cols: 80, rows: 13 }, rows[y]?.indexOf('choice') ?? 0, y)?.hit;
    expect(hit?.kind === 'row' ? v.modals?.at(-1)?.picks?.[hit.index] : null).toBe(4);
  });

  it('stands under the top border where it has the row to spare, and over it where it has not', () => {
    const border = (f: FrameInput): string => drawn(f)[1] ?? '';
    expect(border(at(ask(LONG, ['yes', 'no']), [120, 30]))).not.toContain('╭');
    expect(border(at(ask('Pick one.', WORDY), [80, 16]))).toContain('╭');
  });

  it('gives up the legend before what a permission risks', () => {
    const risky = (height: number): readonly string[] => drawn(at({ ...ask('npm install dark-mode', ['allow', 'deny']), kind: 'permission', detail: { who: 'w5', run: 'npm install dark-mode', reach: 'this worktree', reversible: false } }, [60, height]));
    const drew = Array.from({ length: 12 }, (_, i) => risky(i + 9)).map((rows) => ({ risk: row(rows, 'this worktree ·') > 0, legend: row(rows, 'esc hide') > 0 }));
    expect(drew.some((d) => d.risk && !d.legend)).toBe(true);
    expect(drew.some((d) => d.legend && !d.risk)).toBe(false);
  });

  it('keeps a key’s field in sight on the smallest screen', () => {
    const rows = drawn(at({ ...ask(`Paste the key.\n${LONG}`, []), secret: true }, [60, 12]));
    expect(row(rows, 'briefy asks')).toBeGreaterThan(0);
    expect(row(rows, 'paste it here')).toBeGreaterThan(0);
  });
});
