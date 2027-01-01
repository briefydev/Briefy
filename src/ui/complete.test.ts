import { EMPTY_COMPLETE } from './screen-fixture.js';
import { describe, expect, it } from 'vitest';
import { frecency, noted, previewOf, rankFiles, rankMenu, type PreviewContext, type Recent } from './complete.js';
import type { PreviewTask } from './task-previews.js';
import { slashItems } from './menu.js';
import { popupOf } from './derive.js';
import { emptyEditor, reduceEditor } from './editor.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = 10 * DAY;
/** The selected task as a task of its own with a branch, in the state the test names. */
const own = (row: string): PreviewTask => ({ row, goal: '', mode: 'implement', branch: 'briefy/t', room: false, reviewing: '', reviewed: false });
const context = (over: Partial<PreviewContext> = {}): PreviewContext => ({
  selected: null, model: 'sonnet-5', profile: 'auto-edits', branch: 'main', running: 2, theme: 'clay', motion: true, details: false,
  task: (id) => (over.selected?.taskId === id ? own(over.selected.state) : null), ...over,
});

// F-e61 ledger: E61/M13.6 SIGILS, e61-sigils/sigils, original popupOf seam.
// "@ mentions a file": @sr/cursor 3, files=[src/a.ts] -> files.
// "! completes from the shell lines you ran": !np/history=[!npm test] -> history.
// ": is an emoji at two characters": :sm/cursor 3 -> emoji, 14:02/cursor 5 -> none.
// Every other context field below is unchanged from E61; no rendered-text proxy.
it.each([
  { chord: '@ mentions a file', text: '@sr', cursor: 3, history: [], kind: 'files' },
  { chord: '! completes from the shell lines you ran', text: '!np', cursor: 3, history: ['!npm test'], kind: 'history' },
  { chord: ': is an emoji at two characters', text: ':sm', cursor: 3, history: [], kind: 'emoji' },
  { chord: ': is an emoji at two characters (time negative twin)', text: '14:02', cursor: 5, history: [], kind: 'none' },
])('e61-sigils / $chord', ({ text, cursor, history, kind }) => {
  const editor = { ...reduceEditor(emptyEditor(), { type: 'set', text }), cursor, history };
  expect(popupOf({ focus: 'input', editor, menuIndex: 0, files: ['src/a.ts'], commands: [], deck: { open: false, rows: [] }, folders: [], search: null, complete: EMPTY_COMPLETE })?.kind ?? 'none').toBe(kind);
});

describe('frecency (T19 row 3)', () => {
  it('counts a line’s command and its file mentions, and weighs a use by how lately', () => {
    let r: Recent = {};
    r = noted(r, '/merge 12', NOW - 2 * DAY);
    r = noted(r, 'read @src/a.ts and @src/b.ts, not @5', NOW - HOUR / 2);
    r = noted(r, 'see @"docs/my notes.md"', NOW - HOUR / 2);
    r = noted(r, '/merge 13', NOW);
    expect(r['cmd:/merge']).toEqual({ n: 2, at: NOW });
    expect(r['file:src/a.ts']).toEqual({ n: 1, at: NOW - HOUR / 2 });
    expect(r['file:5']).toBeUndefined();
    expect(r['file:docs/my notes.md']).toEqual({ n: 1, at: NOW - HOUR / 2 });
    expect(frecency(r, 'cmd:/merge', NOW)).toBe(2);
    expect(frecency({ 'cmd:/diff': { n: 4, at: NOW - 2 * DAY } }, 'cmd:/diff', NOW)).toBe(1);
    expect(frecency(r, 'cmd:/never', NOW)).toBe(0);
    expect(noted(r, 'hello', NOW)).toBe(r);
  });
});

describe('`@` completes files (T19 row 3)', () => {
  const files = ['src/zz/long/path/limit.ts', 'src/a.ts', 'src/limit.ts', 'docs/limits.md'];
  it('offers this worker’s touched files first, then the repo’s, each by use and then by length', () => {
    const recent = noted({}, '@src/zz/long/path/limit.ts', NOW);
    expect(rankFiles('lim', files, { touched: ['src/limit.ts'], recent: {}, now: NOW, limit: 5 })).toEqual(['src/limit.ts', 'docs/limits.md', 'src/zz/long/path/limit.ts']);
    // The worker's own order, never the shorter path first: its newest edit is what you are naming.
    expect(rankFiles('', files, { touched: ['src/zz/long/path/limit.ts', 'src/a.ts'], recent: {}, now: NOW, limit: 2 })).toEqual(['src/zz/long/path/limit.ts', 'src/a.ts']);
    expect(rankFiles('lim', files, { touched: [], recent, now: NOW, limit: 5 })).toEqual(['src/zz/long/path/limit.ts', 'src/limit.ts', 'docs/limits.md']);
    expect(rankFiles('', files, { touched: ['src/a.ts'], recent: {}, now: NOW, limit: 2 })).toEqual(['src/a.ts', 'src/limit.ts']);
  });
});

describe('`/` previews and ranks (T19 row 3)', () => {
  it('says what a command would do now, on the row selected and the state the client knows', () => {
    expect(previewOf('/merge', context({ selected: { taskId: '12', state: 'done' } }))).toBe('Merge #12 into main');
    expect(previewOf('/merge', context({ selected: { taskId: '12', state: 'running' } }))).toBe('#12 is running. Only finished work can be merged');
    expect(previewOf('/merge', context())).toBeNull();
    expect(previewOf('/model', context())).toBe('Chat model: sonnet-5. Pick another, or one per role');
    expect(previewOf('/status', context())).toBe('sonnet-5, auto-edits, 2 running');
    expect(previewOf('/motion', context({ motion: false }))).toBe('Motion is off. This turns it on');
    expect(previewOf('/budget', context())).toBeNull();
    expect(previewOf('/resume', context({ selected: { taskId: '12', state: 'failed' } }))).toBe('Continue #12 from its last checkpoint');
  });
  it('ranks a repeated command first, then the ones that act on the selected row, then the registry’s order', () => {
    const items = slashItems('/');
    const plain = rankMenu(items, { recent: {}, now: NOW, preview: context() });
    expect(plain.map((i) => i.label)).toEqual(items.map((i) => i.label));
    const used = rankMenu(items, { recent: noted(noted({}, '/status', NOW), '/status', NOW), now: NOW, preview: context() });
    expect(used[0]?.label).toBe('/status');
    expect(used[0]?.help).toBe('sonnet-5, auto-edits, 2 running');
    const onRow = rankMenu(items, { recent: {}, now: NOW, preview: context({ selected: { taskId: '3', state: 'done' } }) });
    expect(onRow.slice(0, 2).map((i) => i.label)).toEqual(['/diff', '/merge']);
    const at = (name: string): number => onRow.findIndex((i) => i.label === name);
    expect(at('/why')).toBeLessThan(at('/memory'));
    expect(onRow.findIndex((i) => i.label === '/forget')).toBeGreaterThan(onRow.findIndex((i) => i.label === '/tell'));
    expect(onRow.find((i) => i.label === '/merge')?.help).toBe('Merge #3 into main');
    expect(onRow.find((i) => i.label === '/budget')?.help).toBe(items.find((i) => i.label === '/budget')?.help);
  });

  // A preview reads the picker's table: what the command takes, takes though the picker leaves it out, or refuses.
  it('says what a command does with the task you are on, in the same answer as its picker', () => {
    const on = (command: string, state: string, task: Partial<PreviewTask> = {}): string | null =>
      previewOf(command, context({ selected: { taskId: '12', state }, task: (id) => (id === '12' ? { ...own(state), ...task } : null) }));
    expect([on('/resume', 'paused'), on('/resume', 'dropped'), on('/resume', 'done'), on('/resume', 'queued'), on('/resume', 'running'), on('/resume', 'verifying')]).toEqual([
      'Continue #12 from its last checkpoint', 'Queue #12 again', '#12 is done. /resume 12 starts it again',
      '#12 is queued. /resume 12 starts it only if nothing is starting it yet',
      '#12 is running already. /resume 12 does nothing until its run has ended',
      '#12 is verifying already. /resume 12 does nothing until its run has ended',
    ]);
    expect([on('/kill', 'queued'), on('/kill', 'blocked'), on('/kill', 'done')]).toEqual([
      'Take #12 out of the queue', 'Close #12 for good. Its checkout stays', '#12 is already done. Nothing is left to stop; /remove 12 clears its row',
    ]);
    expect([on('/tell', 'paused'), on('/tell', 'failed'), on('/tell', 'failed', { room: true })]).toEqual([
      'Send #12 a message for its next leg. It stays paused', '#12 is failed. It cannot take a message', 'Send your words to #12\'s terminal',
    ]);
    expect([on('/remove', 'dropped'), on('/remove', 'failed'), on('/remove', 'running')]).toEqual([
      'Remove #12 from the board. /report 12 still knows it', 'Remove #12 from the board, with the work that waits on it', '#12 is running. /kill stops it first',
    ]);
    expect([on('/pause', 'queued'), on('/pause', 'blocked'), on('/pause', 'done')]).toEqual([
      'Keep #12 from starting until you /resume it', 'Keep #12 paused until you /resume it, as your pause', '#12 is done. Nothing is left to pause',
    ]);
    expect([on('/into', 'merged'), on('/merge', 'done', { goal: 'g1' }), on('/merge', 'merged'), on('/diff', 'queued', { branch: '' })]).toEqual([
      '#12 is merged. /into 12 says where it landed', '#12 is a task of g1. /merge g1 merges the goal', '#12 is already merged', '#12 has no work on a branch yet',
    ]);
  });

  // A review on record is read, not bought again (`harness/findings.ts reviewRead`); the client knows only part of that.
  it('says a review is bought only as far as the client can tell', () => {
    const review = (task: Partial<PreviewTask>): string | null => previewOf('/review', context({ selected: { taskId: '12', state: 'done' }, task: () => ({ ...own('done'), ...task }) }));
    expect([review({ reviewing: '13' }), review({ reviewed: true }), review({})]).toEqual([
      '#12 is being reviewed now, as task #13',
      'Show the review of #12 on record. If its branch moved since, /review 12 buys a new one',
      'Show the review of #12, or buy one where none is on record',
    ]);
  });
});
