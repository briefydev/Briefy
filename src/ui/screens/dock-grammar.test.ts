// The dock's text, in the reference CLI's grammar (the owner, 2026-09-16: "follow the font, spacing of words and
// lines what the reference CLI uses"; "refer the reference CLI for modal and text, font and cleanliness"). Two
// golden frames typed from that grammar, not recorded from the renderer: your line `❯ text` on a faint ground,
// one blank row between every block, a tool's rows dim with the count bold, the reply `⏺ text` wrapped under
// the glyph's column, the finished turn's `✳ 8s · done 11:35` line, the composer between two dim rules,
// and the status line under it at a two-space indent — our words, the reference's ink and spacing.
import { describe, expect, it } from 'vitest';
import { CHAT_TURN, rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import { cockpitFrom, dockFieldOf } from './cockpit-live.js';
import { talkCols } from './cockpit-dock.js';
import { cockpitScreen } from './cockpit.js';
import { layout } from './layout.js';
import { transcriptRows } from '../conversation.js';
import { initial, reduce } from '../state.js';
import { paintOf, paintRow } from '../paint/paint.js';
import type { FrameInput } from './frame.js';
import type { Look } from '../caps.js';
import type { Stamped } from '../../core/events.js';

const LOOK: Look = { depth: 'truecolor', theme: 'clay' };
/** Rows enough for the whole turn and the composer at both sizes: the dock is dragged past its default. */
const DOCK = 20;
/** The border and the column of air inside it, each side of the dock. */
const CHROME = 2;
/** The turn ended at 11:35, having taken 8.2 s and 1.2k tokens — the three facts the finished line carries. */
const DONE_AT = new Date(2026, 8, 16, 11, 35).getTime();
/** `held` and `window`: what the vendor said of the turn's last request — the bar's gauge reads these and nothing else. */
const TURN: readonly Stamped[] = [...CHAT_TURN, { type: 'turn.done', turnId: 't1', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, ttftMs: 400, totalMs: 8200, held: 24_000, window: 1_000_000, seq: 5, at: DONE_AT, repo: '' }];
const PLACEHOLDER = 'Ask Briefy, or / for commands';
/** The empty line's own hint at its right end (the design, 2026-10-22): the two ways in. */
const WAYS_IN = /^❯ Ask Briefy, or \/ for commands {3,}@ files · \/ commands$/u;

/** The frame at a size, its dock holding the turn — wrapped to the dock's own field, as the client wraps it. */
const framed = (columns: number, rows: number): FrameInput => {
  const screen = TURN.reduce(reduce, initial('front'));
  // The turn is in the frame the bar's line is derived from, so the gauge reads what the turn said.
  const base = wideFrame({ conversation: { ...wideFrame().conversation, screen } });
  const f = { ...base, size: { columns, rows }, ui: { ...base.ui, cockpitAt: { ...base.ui.cockpitAt, dock: DOCK } }, look: LOOK, placeholder: PLACEHOLDER };
  const talk = transcriptRows(screen, talkCols(dockFieldOf({ columns, rows, ui: f.ui })), [], { look: LOOK });
  return { ...f, talk, conversation: { ...f.conversation, screen, look: LOOK } };
};

/** The dock's inner rows — between its borders and their columns of air — with the trailing air trimmed. The
 *  conversation sits on the composer (P6), so a turn shorter than the box is padded above: the rows are read
 *  from the bottom, and the air above the turn is the pane's. */
const dockRows = (f: FrameInput): readonly string[] => {
  const view = cockpitFrom(f);
  const at = layout(f.size.columns, f.size.rows, { ...view.geometry }).dock;
  return rowTexts(cockpitScreen(view))
    .slice(at.y + 1, at.y + at.h - 1)
    .map((row) => row.slice(at.x + CHROME, at.x + at.w - CHROME).trimEnd());
};

/** The glass's edges span the dock's own field between its sides (the owner, 2026-10-13): the work area less the
 *  dock's border and its column of air each side, where the glass's rounded corners stand — a thin line since
 *  2026-10-14, top and foot alike. */
const RIM_120 = '─'.repeat(90);
const FOOT_120 = '─'.repeat(90);
const textOf = (l: readonly { readonly text: string }[]): string => l.map((s) => s.text).join('');
const RIM_80 = '─'.repeat(50);
const FOOT_80 = '─'.repeat(50);

describe('the dock in the reference CLI’s grammar', () => {
  it('at 120x40: your line, the tool, the reply, the finished turn, the composer between its rules, the bar', () => {
    const rows = dockRows(framed(120, 40));
    // The turn, then the composer: a dim rule, the line you type on — `❯`, the reference's prompt glyph — centred
    // between the rules, a second rule, and the status line from the same column as `❯`, our words on it.
    // An eight-second turn ends on its answer (the glass chat, 2026-10-14): the reply sits on the glass's lit edge.
    // Changed on purpose (the design, 2026-10-22): Briefy's look-up folds to one dim line, past tense, its time and `▸`.
    expect(rows.slice(-14, -1)).toEqual([
      '',
      '',
      '',
      '',
      '❯ why does the upload route bypass the limiter on retries?',
      '',
      expect.stringMatching(/^ {2}Read src\/routes\/upload\.ts · 3 ms ▸$/u),
      '',
      // One column short of the field: the scrollbar's, which a row laid to the whole field lost its last cell
      // to whenever the conversation outgrew the dock (task row 62).
      '⏺ Because the retry path calls handle() directly — a sentence long enough to be wrapped',
      '  at eighty columns and then some more so it wraps twice.',
      RIM_120,
      expect.stringMatching(WAYS_IN),
      FOOT_120,
    ]);
    // The bar is the dock's last row (the owner, 2026-11-26): no row of air under it.
    const bar = rows.at(-1) ?? '';
    // Facts (slice 6a): the dial, where you are, the gauge and the model — and the dial's key beside its word (the design,
    // 2026-10-22, as the reference CLIs' footers say it).
    expect(bar.startsWith('▸ auto-edits · shift+tab  p-map  ')).toBe(true);
    expect(bar.endsWith('ctx ━━━━━━ 2% 24k/1M · front')).toBe(true);
    expect(bar).toHaveLength(90);
  });

  it('at 80x24: the same grammar, the reply wrapped under the glyph’s column', () => {
    const rows = dockRows(framed(80, 24));
    // Your line wraps under its words too, and keeps its ground on the second row.
    expect(rows.slice(-16, -1)).toEqual([
      '',
      '',
      '',
      '❯ why does the upload route bypass the limiter on',
      '  retries?',
      '',
      expect.stringMatching(/^ {2}Read src\/routes\/upload\.ts · 3 ms ▸$/u),
      '',
      '⏺ Because the retry path calls handle() directly',
      '  — a sentence long enough to be wrapped at',
      '  eighty columns and then some more so it wraps',
      '  twice.',
      RIM_80,
      // Too narrow for the hint beside the words: the words alone.
      `❯ ${PLACEHOLDER}`,
      FOOT_80,
    ]);
    expect((rows.at(-1) ?? '').startsWith('▸ auto-edits')).toBe(true);
  });

  /** The painted talk of the 120x40 frame, and a row of it found by the text it opens with. */
  const talkOf = (f: FrameInput): readonly (readonly { readonly text: string; readonly color?: string; readonly bg?: string; readonly bold?: boolean }[])[] => f.talk.map((r) => paintRow(r, LOOK));
  const rowStarting = (talk: ReturnType<typeof talkOf>, head: string): ReturnType<typeof talkOf>[number] => talk.find((l) => textOf(l).startsWith(head)) ?? [];
  const inked = (l: ReturnType<typeof talkOf>[number]): readonly (string | undefined)[] => l.filter((span) => span.text.trim() !== '').map((span) => span.color);

  it('your line: `❯` in the structure step on the raised ground, the words bright and not bold, the ground the whole row', () => {
    const you = rowStarting(talkOf(framed(120, 40)), '❯');
    expect(you[0]).toMatchObject({ text: '❯ ', color: '#545a57', bg: '#1f1e2e' });
    expect(you[1]).toMatchObject({ text: 'why does the upload route bypass the limiter on retries?', color: '#ebf9f2', bg: '#1f1e2e' });
    expect(you[1]?.bold).not.toBe(true);
    expect(you.every((span) => span.bg === '#1f1e2e')).toBe(true);
  });

  it('the tool’s rows dim, the reply’s glyph in the accent and its words in the bright prose step', () => {
    const talk = talkOf(framed(120, 40));
    // The count's bold is `conversation.test.ts`'s; here every word of both tool rows is the one dim ink.
    expect(new Set(inked(rowStarting(talk, '  Read')))).toEqual(new Set(['#848c88']));
    // Briefy's mark in the accent, its words bright and not bold (the glass chat, 2026-10-14): grey prose read as vague.
    const reply = rowStarting(talk, '⏺ Because');
    expect(reply[0]?.color).toBe(paintOf(LOOK, 'accent').color);
    expect(reply[1]).toMatchObject({ color: '#e4ebe6' });
    expect(reply[1]?.bold).not.toBe(true);
  });

  // No ground of its own (the owner, 2026-12-11): its lines run through the middle of their rows, so a fill under the
  // whole box stood half a row past both lines on a darker room. Here the room is the terminal's own: nothing painted.
  it.each([[120, 40], [80, 24]])('draws the composer\'s edges on the room\'s own ground at %ix%i', (columns, rows) => {
    const view = cockpitFrom(framed(columns, rows));
    const painted = cockpitScreen(view).rows.flatMap((row) => paintRow(row, LOOK));
    for (const corner of ['╭', '╰']) {
      const edge = painted.find((span) => span.text.includes(`${corner}─`));
      expect(edge).toBeDefined();
      expect(edge?.bg).toBeUndefined();
    }
  });

  it('the composer on glass: its thin top line lit, its foot a step off its raised line, the placeholder dim; the bar dim, its dial, gauge and model warm', () => {
    const f = framed(120, 40);
    const view = cockpitFrom(f);
    const at = layout(120, 40, { ...view.geometry }).dock;
    const painted = cockpitScreen(view).rows.slice(at.y + 1, at.y + at.h - 1).map((r) => paintRow(r, LOOK));
    const edgeOf = (run: string): (typeof painted)[number][number] | undefined => painted.flat().find((span) => span.text.includes(run));
    expect(edgeOf(`╭${RIM_120}`)?.color).toBe(paintOf(LOOK, 'sheen').color);
    // The foot in the glass's `track`, never the body's own ink, where it was there and invisible (the owner, 2026-10-14).
    expect(edgeOf(`╰${FOOT_120}`)?.color).toBe(paintOf(LOOK, 'track').color);
    expect(edgeOf(`╰${FOOT_120}`)?.color).not.toBe(paintOf(LOOK, 'raised').color);
    const hint = painted.find((l) => l.some((span) => span.text.includes(PLACEHOLDER))) ?? [];
    expect(hint.find((span) => span.text.includes(PLACEHOLDER))).toMatchObject({ color: '#848c88' });
    expect(hint.filter((span) => span.text.includes(PLACEHOLDER)).map((span) => span.bg)).toEqual([undefined]);
    const bar = (painted.at(-1) ?? []).filter((span) => span.text.trim() !== '' && !'│└┘'.includes(span.text.trim()));
    // The owner, 2026-09-24: the mode and the model in the theme's own colour; every other word the one dim step.
    const warm = paintOf(LOOK, 'accent').color;
    expect(bar.find((span) => span.text.includes('auto-edits'))?.color).toBe(warm);
    expect(bar.find((span) => span.text.includes('front'))?.color).toBe(warm);
    expect(bar.find((span) => span.text.includes('p-map'))?.color).toBe('#848c88');
    expect(new Set(bar.map((span) => span.color))).toEqual(new Set(['#848c88', warm, paintOf(LOOK, 't4').color]));
  });
});
