import { EMPTY_COMPLETE } from './screen-fixture.js';
import { describe, expect, it } from 'vitest';
import { frecency, noted, previewOf, rankFiles, rankMenu, type PreviewContext, type Recent } from './complete.js';
import { slashItems } from './menu.js';
import { popupOf } from './derive.js';
import { emptyEditor, reduceEditor } from './editor.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = 10 * DAY;
const context = (over: Partial<PreviewContext> = {}): PreviewContext => ({ selected: null, model: 'sonnet-5', profile: 'auto-edits', branch: 'main', running: 2, theme: 'clay', motion: true, details: false, ...over });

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
  expect(popupOf({ focus: 'input', editor, menuIndex: 0, files: ['src/a.ts'], deck: { open: false, rows: [] }, folders: [], search: null, complete: EMPTY_COMPLETE })?.kind ?? 'none').toBe(kind);
});

describe('frecency (T19 row 3)', () => {
  it('counts a line’s command and its file mentions, and weighs a use by how lately', () => {
    let r: Recent = {};
    r = noted(r, '/merge 12', NOW - 2 * DAY);
    r = noted(r, 'read @src/a.ts and @src/b.ts, not @5', NOW - HOUR / 2);
    r = noted(r, '/merge 13', NOW);
    expect(r['cmd:/merge']).toEqual({ n: 2, at: NOW });
    expect(r['file:src/a.ts']).toEqual({ n: 1, at: NOW - HOUR / 2 });
    expect(r['file:5']).toBeUndefined();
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
    expect(previewOf('/merge', context({ selected: { taskId: '12', state: 'running' } }))).toBe('#12 is running · only finished work can be merged');
    expect(previewOf('/merge', context())).toBeNull();
    expect(previewOf('/model', context())).toBe('Chat model: sonnet-5 · pick another, or one per role');
    expect(previewOf('/status', context())).toBe('sonnet-5 · auto-edits · 2 running');
    expect(previewOf('/motion', context({ motion: false }))).toBe('Motion is off · this turns it on');
    expect(previewOf('/budget', context())).toBeNull();
    // Never "continue" a row the resume door refuses a bare resume of (the fourth walk, 2026-11-29).
    const failed = (hold: 'word' | 'none' | null): string | null => previewOf('/resume', context({ selected: { taskId: '12', state: 'failed' }, holdOf: () => hold }));
    expect([failed(null), failed('word'), failed('none')]).toEqual(['Continue #12 from its last checkpoint', '#12 waits for your word: /resume 12 <what holds>', '#12 cannot continue from where it stopped · ask for the work again: it is filed as a new task']);
  });
  it('ranks a repeated command first, then the ones that act on the selected row, then the registry’s order', () => {
    const items = slashItems('/');
    const plain = rankMenu(items, { recent: {}, now: NOW, preview: context() });
    expect(plain.map((i) => i.label)).toEqual(items.map((i) => i.label));
    const used = rankMenu(items, { recent: noted(noted({}, '/status', NOW), '/status', NOW), now: NOW, preview: context() });
    expect(used[0]?.label).toBe('/status');
    expect(used[0]?.help).toBe('sonnet-5 · auto-edits · 2 running');
    const onRow = rankMenu(items, { recent: {}, now: NOW, preview: context({ selected: { taskId: '3', state: 'done' } }) });
    expect(onRow.slice(0, 2).map((i) => i.label)).toEqual(['/diff', '/merge']);
    expect(onRow.findIndex((i) => i.label === '/forget')).toBeGreaterThan(onRow.findIndex((i) => i.label === '/tell'));
    expect(onRow.find((i) => i.label === '/merge')?.help).toBe('Merge #3 into main');
    expect(onRow.find((i) => i.label === '/budget')?.help).toBe(items.find((i) => i.label === '/budget')?.help);
  });
});
