import { describe, expect, it } from 'vitest';
import { frameInput } from '../../evals/frame-fixture.js';
import { transcriptLines } from '../conversation.js';
import { initial, reduce } from '../state.js';
import { planReader } from './reader.js';
import type { Stamped } from '../../core/events.js';

const at = new Date(2026, 8, 16, 11, 35).getTime();
const look = { depth: 'truecolor', theme: 'clay' } as const;

describe('the reader speaks a glyph by the row it stands on (R11, R29, E62)', () => {
  it('says a reply as briefy, a call as tool, and the finished turn as finished — never "tool Hi" or "working 8s"', () => {
    const turn: readonly Stamped[] = [
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why', seq: 1, at, repo: '' },
      { type: 'tool.called', turnId: 't1', callId: 'c1', name: 'read_file', input: { path: 'a.ts' }, seq: 2, at, repo: '' },
      { type: 'tool.result', turnId: 't1', callId: 'c1', name: 'read_file', output: '12 lines', ms: 1400, seq: 3, at, repo: '' },
      { type: 'turn.delta', turnId: 't1', text: 'Hi there, the limiter is skipped.', seq: 4, at, repo: '' },
      // Twelve seconds: a turn long enough to end on a line of its own, which the reader says as finished, and who answered.
      { type: 'turn.done', turnId: 't1', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 }, ttftMs: 300, totalMs: 12_200, model: 'qwen3:8b', seq: 5, at, repo: '' },
    ];
    const wrapped = transcriptLines(turn.reduce(reduce, initial('x')), 80, [], { look });
    const said = planReader(frameInput({ wrapped }), null).map((r) => r.line.map((span) => span.text).join(''));
    expect(said).toContain('you why');
    // The look-up is one folded line in the reference CLI's past tense (2026-10-22), its result inside the fold.
    expect(said).toContain('Read a.ts , 1.4s more');
    expect(said).toContain('briefy Hi there, the limiter is skipped.');
    expect(said).toContain('finished 12s , done 11:35 , answered by qwen3:8b');
    expect(said.join('\n')).not.toMatch(/tool Hi|working 12s/u);
  });
});

// The settings dialog, read out (2026-10-01): which tab and how to move, every row with its value and the choices it
// could be, which row is selected, and what that row is for — what the dialog says in colour and place, in order.
describe('the reader reads the settings dialog', () => {
  it('says the tab, the keys, every row with its value, the selected one, and what it is for', () => {
    const base = frameInput({});
    const f = { ...base, ui: { ...base.ui, settings: { tab: 0, row: 2, search: null, input: null } } };
    // The reader wraps at the frame's width; what is asserted is what is said, read end to end.
    const said = planReader(f, null).map((r) => r.line.map((span) => span.text).join('')).join(' ').replace(/\s+/gu, ' ');
    expect(said).toContain('settings, Work tab, 1 of 6. Tab moves between tabs, left and right change, Enter acts, slash searches, Escape closes.');
    expect(said).toContain('1. Mode: auto-edits, one of manual, auto-edits, full-auto, plan');
    expect(said).toContain('2. Send to GitHub: not read yet, one of ask, open PRs, merge, keep local');
    expect(said).toContain('3. Effort: not read yet, one of low, medium, high, extra high, max (selected)');
    expect(said).toContain('5. Tasks at once: not read yet');
    expect(said).toContain('How deeply the models reason and review. Higher uses more tokens.');
  });
});
