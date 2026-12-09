// T18 row 7: a `path:line` in a reply or a change is a link to the file — its own cell, the folder made into
// a URL, the prose around it untouched.
import { describe, expect, it } from 'vitest';
import { c } from './paint/model.js';
import { fileUrl, linkedCells } from './links.js';
import { transcriptRows } from './conversation.js';
import { initial, reduce } from './state.js';
import type { Stamped } from '../core/events.js';
import { diffDoc } from './screens/diff.js';

const REPO = '/r/demo';
const LOOK = { depth: 'truecolor', theme: 'clay' } as const;

describe('links', () => {
  it('makes a file URL with the line as its fragment, and splits a path:line out of prose as its own cell', () => {
    expect(fileUrl(REPO, 'src/a.ts', 22)).toBe('file:///r/demo/src/a.ts#L22');
    expect(fileUrl(REPO, 'src/a.ts')).toBe('file:///r/demo/src/a.ts');
    const cells = linkedCells([c('t2', 'the limiter is in src/limit.ts:22 and src/routes/upload.ts:31.')], REPO);
    expect(cells.map((cell) => cell.text)).toEqual(['the limiter is in ', 'src/limit.ts:22', ' and ', 'src/routes/upload.ts:31', '.']);
    expect(cells[1]?.link).toBe('file:///r/demo/src/limit.ts#L22');
    expect(cells[3]?.link).toBe('file:///r/demo/src/routes/upload.ts#L31');
    expect(cells[0]?.link).toBeUndefined();
    expect(cells.every((cell) => cell.ink === 't2')).toBe(true);
    // A time, a URL and a version are not paths; a cell that already links is left as it is.
    expect(linkedCells([c('t2', 'at 14:02 see https://x.y/a.ts:1 v1.2')], REPO)).toHaveLength(1);
    expect(linkedCells([{ ...c('t2', 'a.ts:1'), link: 'x' }], REPO)[0]?.link).toBe('x');
  });

  it('a reply carries its links, and only where the folder is known', () => {
    const events: readonly Stamped[] = [
      { type: 'turn.started', turnId: 't1', kind: 'chat', input: 'where?', seq: 1, at: 1 },
      { type: 'turn.delta', turnId: 't1', text: 'It is in src/limit.ts:22.', seq: 2, at: 2 },
      { type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 3, at: 3 },
    ];
    const screen = events.reduce(reduce, initial('front'));
    const linked = transcriptRows(screen, 80, [], { look: LOOK, repoPath: REPO }).flatMap((r) => r.cells).find((cell) => cell.link !== undefined);
    expect(linked?.text).toBe('src/limit.ts:22');
    expect(linked?.link).toBe('file:///r/demo/src/limit.ts#L22');
    expect(transcriptRows(screen, 80, [], { look: LOOK }).flatMap((r) => r.cells).some((cell) => cell.link !== undefined)).toBe(false);
  });

  it('a hunk’s head in the diff pane links to the file at that line', () => {
    const hunks = [{ index: 0, file: 'src/a.ts', added: 1, removed: 0, at: 7, lines: ['+x'] }];
    const doc = diffDoc(hunks, { width: 60, task: '1', folds: { '1:src/a.ts': true }, repoPath: REPO });
    const head = doc.lines.slice(0, doc.lines.length).flat().find((cell) => cell.text === 'a.ts:7');
    expect(head?.link).toBe('file:///r/demo/src/a.ts#L7');
  });
});
