// A file of the diff fetched when its row is opened (2026-09-24, #83), and a poll that never blanks an open file.
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import type { Extra, DiffView } from '../ui/live.js';
import type { ReviewHunk } from '../ui/review.js';
import { foldKey } from '../ui/screens/diff.js';
import type { Client } from '../ui/client.js';
import type { Asked } from './attached-reads.js';
import { diffFilesEffect, diffFromAnswer } from './diff-files.js';

const hunk = (file: string, line: string): ReviewHunk => ({ index: 0, file, added: 1, removed: 0, at: 1, lines: [`+${line}`] });
const FILES = [
  { file: 'a.ts', added: 1, removed: 0 },
  { file: 'b.ts', added: 1, removed: 0 },
];
const OPEN = { [foldKey('1', 'a.ts')]: true, [foldKey('1', 'b.ts')]: true };
const LIST = diffFromAnswer(null, '1', { hunks: [hunk('a.ts', 'a')], files: FILES });

type Held = Pick<Extra, 'diff'>;
/** The effect over task 1's list with both files open, on an attachment `move` leaves; `route` is the session's router. */
const rig = (call: Pick<Client, 'call'>['call'], route?: (from: number, now: () => number, set: (f: (x: Held) => Held) => void) => Asked<Held>, diff = LIST) => {
  let seq = 1;
  let extra: Held = { diff };
  const set = (f: (x: Held) => Held): void => { extra = f(extra); };
  const run = diffFilesEffect({ client: { call }, state: () => ({ attached_seq: seq, ui: { diffFolds: OPEN }, extra }), setExtra: set, changed: () => undefined, ...(route === undefined ? {} : { asked: () => route(seq, () => seq, set) }) });
  return { run, extra: () => extra, move: () => { seq += 1; } };
};

describe('the diff pane’s change, a file at a time', () => {
  it('keeps a file fetched before across a new list, shown until its own fetch replaces it', () => {
    const first = diffFromAnswer(null, '1', { hunks: [hunk('a.ts', 'a')], files: FILES });
    expect(first).toMatchObject({ loaded: ['a.ts'], seq: 1 });
    const withB: DiffView = { ...first, hunks: [...first.hunks, hunk('b.ts', 'b')], loaded: ['a.ts', 'b.ts'] };
    const polled = diffFromAnswer(withB, '1', { hunks: [hunk('a.ts', 'a2')], files: FILES });
    expect(polled.hunks.map((h) => h.lines[0])).toEqual(['+a2', '+b']);
    expect(polled).toMatchObject({ loaded: ['a.ts'], seq: 2 });
    // Another task's list starts clean; an older daemon's answer is the whole change, as before.
    expect(diffFromAnswer(withB, '2', { hunks: [], files: FILES }).hunks).toEqual([]);
    expect(diffFromAnswer(null, '1', { hunks: [hunk('a.ts', 'a')] })).toEqual({ taskId: '1', hunks: [hunk('a.ts', 'a')] });
  });

  it('asks for an open file it holds no hunks for, once, and puts its answer in', async () => {
    const calls: unknown[] = [];
    const r = rig((method, params) => { calls.push({ method, params }); return Promise.resolve(ok({ hunks: [hunk('b.ts', 'b')] })); }, undefined, { ...LIST, fileErrors: { 'b.ts': 'previous read failed' } });
    r.run();
    r.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([{ method: 'task.hunks', params: { taskId: '1', file: 'b.ts' } }]);
    expect(r.extra().diff?.hunks.map((h) => h.file)).toEqual(['a.ts', 'b.ts']);
    expect(r.extra().diff?.loaded).toEqual(['a.ts', 'b.ts']);
    expect(r.extra().diff?.fileErrors).toEqual({});
  });

  it.each([err('branch unavailable'), ok({ hunks: 'malformed' })])('shows a partial-file read failure to the caller: %o', async (answer) => {
    const r = rig(() => Promise.resolve(answer));
    r.run();
    await new Promise((done) => setTimeout(done, 0));
    expect(r.extra().diff).toMatchObject({ fileErrors: { 'b.ts': `could not load b.ts: ${answer.ok ? 'the answer was not a diff' : 'branch unavailable'}` } });
    expect(r.extra().diff?.unread).toBeUndefined();
    expect(r.extra().diff?.hunks.map((h) => h.lines[0])).toEqual(['+a']);
  });

  it('keeps an answer asked before a switch off the project moved to, which asks its own for the same list', async () => {
    const cached: (DiffView | null)[] = [];
    const open: ((line: string) => void)[] = [];
    // The session's router: on screen while its attachment is, else into the left project's cache.
    const r = rig(() => new Promise((go) => { open.push((line) => { go(ok({ hunks: [hunk('b.ts', line)] })); }); }), (from, now, set) => ({
      folder: String(from),
      here: () => now() === from,
      put: (f) => {
        if (now() === from) set(f);
        else cached.push(f({ diff: LIST }).diff);
        return now() === from;
      },
    }));
    r.run();
    r.move();
    r.run();
    expect(open).toHaveLength(2);
    open[0]?.('left');
    await new Promise((done) => setTimeout(done, 0));
    expect([r.extra().diff?.loaded, cached.map((d) => d?.hunks.map((h) => h.lines[0]))]).toEqual([['a.ts'], [['+a', '+left']]]);
    open[1]?.('here');
    await new Promise((done) => setTimeout(done, 0));
    expect(r.extra().diff?.hunks.map((h) => h.lines[0])).toEqual(['+a', '+here']);
  });
});
