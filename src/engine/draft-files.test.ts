// `^V` in the composer puts the clipboard's picture in the draft, the way a dropped file is; the clipboard is faked.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { fromHome } from '../core/repo.js';
import { pngOf } from '../evals/png-fixture.js';
import type { Clipped } from '../ui/client.js';
import { emitted, mount, settle, typeLine, type Mounted, type Stand } from './drive-fixture.js';

const png = pngOf(6, 4, () => [0, 128, 255]);
const PICTURE: Clipped = { kind: 'picture', png };
const CTRL_V = '\u0016';
const OWNER_ONLY = 0o600, MODE = 0o777;

/** A client whose clipboard answers when the test says so, and how often it was read. */
const standing = (o: Stand = {}): { readonly m: Mounted; readonly answer: (c: Clipped) => Promise<void>; readonly reads: () => number; readonly draft: () => string } => {
  const waiting: ((c: Clipped) => void)[] = [];
  const m = mount({ clipboard: () => new Promise((resolve) => { waiting.push(resolve); }), ...o });
  return { m, reads: () => waiting.length, draft: () => m.app.state().editor.text, answer: async (c) => { waiting.at(-1)?.(c); await settle(); } };
};
const said = (m: Mounted): string => m.frame().join('\n');

describe('ctrl+v in the composer', () => {
  it('puts the picture in the draft where the cursor is, kept for this account alone', async () => {
    const { m, answer, reads, draft } = standing();
    m.term.feed('look at ');
    m.term.feed(CTRL_V);
    m.term.feed(CTRL_V);
    expect(reads()).toBe(1);
    await answer(PICTURE);
    const path = fromHome(/^look at @(\S+-paste\.png) $/u.exec(draft())?.[1] ?? '', homedir());
    expect(readFileSync(path)).toEqual(png);
    expect(statSync(path).mode & MODE).toBe(OWNER_ONLY);
    m.app.quit();
  });

  it('is shown once it is in the draft, with no other key pressed', async () => {
    const { m, answer } = standing();
    m.term.feed(CTRL_V);
    // The client's own first frames are past, so what is written next is the picture's.
    await settle();
    await settle();
    m.app.flush();
    m.term.written.length = 0;
    await answer(PICTURE);
    await vi.waitFor(() => { expect(m.term.written.join('')).toContain('-paste.png'); });
    m.app.quit();
  });

  it('keeps what is typed while it reads', async () => {
    const { m, answer, draft } = standing();
    m.term.feed(CTRL_V);
    m.term.feed('what is this ');
    await answer(PICTURE);
    expect(draft()).toMatch(/^what is this @\S+-paste\.png $/u);
    m.app.quit();
  });

  it('puts the picture in the row of a card for your own words, from any of its answers, and leaves your line as it was', async () => {
    const { m, answer, draft } = standing();
    m.term.feed('look');
    emitted(m, { type: 'question.asked', questionId: 'q1', text: 'Which one?', options: ['red', 'blue'], kind: 'question', seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    m.term.feed(CTRL_V);
    await answer(PICTURE);
    expect(m.app.state().aside).toMatchObject({ row: true, draft: { text: 'look' } });
    expect(draft()).toContain('.png');
    m.term.feed('\r');
    await settle();
    expect(m.fake.asked.filter((a) => a.method === 'question.answer')).toHaveLength(1);
    expect(draft()).toBe('look');
    m.app.quit();
  });

  it.each(['look', ''])('puts the picture in your line, %j, at a card with set answers only, and answers nothing', async (line) => {
    const { m, answer } = standing();
    if (line !== '') m.term.feed(line);
    emitted(m, { type: 'question.asked', questionId: 'q1', text: 'run it?', options: ['y', 'n'], seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    said(m);
    m.term.feed(CTRL_V);
    await answer(PICTURE);
    expect(said(m)).toContain('draft kept');
    expect(said(m)).toContain('1. Yes');
    m.term.feed('\r');
    expect(m.fake.asked.filter((a) => a.method === 'question.answer')).toEqual([]);
    m.term.feed('2');
    said(m);
    expect(m.app.state().editor.text).toMatch(/^(?:look)?\s?@\S+-paste\.png $/u);
    m.app.quit();
  });

  const secret = (m: Mounted): void => { emitted(m, { type: 'question.asked', questionId: 'q1', text: 'Paste the key', options: [], secret: true, seq: 1, at: Date.now(), repo: '/r/triage' }); };
  it.each([
    { where: 'there is none', meanwhile: () => undefined, got: { kind: 'none', why: 'no picture on the clipboard' }, left: 'look', why: 'no picture on the clipboard' },
    { where: 'its line was sent', meanwhile: (m: Mounted) => { typeLine(m, ' at this'); }, got: PICTURE, left: '', why: 'so it was not added' },
    // The secret's own line is empty: the draft it came over is put aside, and the picture is in neither.
    { where: 'a secret is asked for', meanwhile: secret, got: PICTURE, left: '', why: 'so it was not added' },
  ] as const)('adds nothing and says why where, as it reads, $where', async ({ meanwhile, got, left, why }) => {
    const { m, answer, draft } = standing();
    m.term.feed('look');
    m.term.feed(CTRL_V);
    meanwhile(m);
    await answer(got);
    expect([draft(), said(m).includes(why)]).toEqual([left, true]);
    m.app.quit();
  });

  it('reads nothing with the daemon on another machine, and says where the picture has to be', () => {
    const { m, reads } = standing({ there: { target: 'studio', home: '/home/me', run: (p) => p, edit: () => ({ command: 'vi', args: [] }) } });
    m.term.feed(CTRL_V);
    expect([reads(), said(m).includes('the daemon runs on studio')]).toEqual([0, true]);
    m.app.quit();
  });

  it('is not read for a secret’s answer', () => {
    const { m, reads, draft } = standing();
    secret(m);
    m.term.feed(CTRL_V);
    expect([reads(), draft()]).toEqual([0, '']);
    m.app.quit();
  });
});
