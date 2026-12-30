import { describe, expect, it } from 'vitest';
import { frameInput, frontList } from '../../evals/frame-fixture.js';
import { SHOWN_ROLES } from '../../core/roles.js';
import { transcriptLines } from '../conversation.js';
import { initial, reduce } from '../state.js';
import { planReader } from './reader.js';
import type { Stamped } from '../../core/events.js';

const at = new Date(2026, 8, 16, 11, 35).getTime();
/** The reader's lines, as one is heard. */
const heard = (f: Parameters<typeof planReader>[0]): readonly string[] => planReader(f, null).map((r) => r.line.map((span) => span.text).join(''));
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
    const said = heard(frameInput({ wrapped }));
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
    const said = heard(f).join(' ').replace(/\s+/gu, ' ');
    expect(said).toContain('settings, Work tab, 1 of 6. Tab moves between tabs, left and right change, Enter acts, slash searches, Escape closes.');
    expect(said).toContain('1. Mode: auto-edits, one of manual, auto-edits, full-auto, plan');
    expect(said).toContain('2. Send to GitHub: not read yet, one of ask, open PRs, merge, keep local');
    expect(said).toContain('3. Effort: not read yet, one of own, low, medium, high, xhigh, max (selected)');
    expect(said).toContain('5. Tasks at once: not read yet');
    expect(said).toContain('How deeply the models reason. Higher uses more tokens.');
  });
});

describe('the reader reads the model picker', () => {
  it('says the rows of the tab it is on, as its digits take them: a task row on the worker’s alone, with the sign-in it waits on', () => {
    const base = frameInput({}), list = frontList();
    const chat = { id: 'codex-native-thread:cli', model: 'default', mark: '', short: 'Codex · installed CLI', quota: 'plan' as const, priced: false, selected: false };
    const cursor = { ...chat, id: 'acp:cursor', short: 'Cursor · installed CLI', login: { signedIn: null, billing: null, plan: null } };
    const fronts = { ...list, fronts: [chat, cursor, ...list.fronts, { ...chat, id: 'codex-thread:cli', model: 'cli', short: 'Codex', taskOnly: 'sign-in' as const, login: { signedIn: false, billing: 'plan' as const, plan: 'ChatGPT' } }] };
    const said = (pickFor: number): string => heard({ ...base, fronts, ui: { ...base.ui, picking: true, pickFor, pick: -1 } }).join(' ').replace(/\s+/gu, ' ');
    const worker = said(SHOWN_ROLES.indexOf('worker')), own = said(SHOWN_ROLES.indexOf('front'));
    expect(worker).toMatch(/1\. small.*2\. big.*3\. Codex.*needs a ChatGPT sign-in to run tasks/u);
    expect(worker).toContain('Cursor answers the chat only');
    expect(worker).not.toContain('installed CLI');
    expect(own).toMatch(/1\. Codex.*installed CLI.*2\. Cursor.*3\. small.*4\. big/u);
    expect(own).not.toContain('the chat only');
    expect(own).not.toContain('sign-in to run tasks');
  });

  it('says a key pays an installed CLI signed in with one, and its models, never its plan', () => {
    const base = frameInput({}), list = frontList();
    const cli = { id: 'codex-native-thread:cli', model: 'default', mark: '', short: 'Codex · installed CLI', quota: 'plan' as const, priced: false, selected: true, login: { signedIn: true, billing: 'api' as const, plan: null } };
    // The chat is on the CLI, so its models are listed under it, not folded away.
    const fronts = { ...list, fronts: [cli, { ...cli, id: 'codex-native-thread:gpt-6-luna', model: 'gpt-6-luna', short: 'gpt-6-luna', selected: false, login: undefined }] };
    const said = heard({ ...base, fronts, ui: { ...base.ui, picking: true, pickFor: SHOWN_ROLES.indexOf('front'), pick: -1 } }).join(' ').replace(/\s+/gu, ' ');
    expect(said).toMatch(/1\. Codex.*api key, per token.*2\. gpt-6-luna.*api key, per token/u);
    expect(said).not.toContain('your plan sign-in');
  });
});
