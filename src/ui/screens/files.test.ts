// F1's two columns are a measurement, not a guess (bugs.md open #10, 2026-09-05). Both halves of this were
// reproduced on the real screen before they were written down:
//
//   · `src/文档/日本語のとても長いファイル名前でありますここまで.ts` drew a tree entry 62 columns wide in a
//     37-column tree, so the preview began at column 63 on that row and at 40 on the rows above it, and the whole
//     row came to 88 columns of an 80-column terminal. The cuts were `String.slice` — code units — while the room
//     they were cut to is counted in terminal cells.
//   · A named pipe, a symlink that leaves the repo, a file the daemon may not open and a file that is not there
//     each made `repo.read` answer a different sentence, and all four drew the same `nothing under the cursor`.
import { describe, expect, it } from 'vitest';
import { PREVIEW_AT, filesScreen, type Files } from './files.js';
import { planFrame } from './frame.js';
import type { PreviewResult } from '../../core/rpc.js';
import { textOf, widthOf, type Row } from '../paint/model.js';
import { frameInput } from '../../evals/frame-fixture.js';
import { keyContext } from '../../evals/kit.js';

const WIDTH = 80;
const NOTHING = 'nothing under the cursor';
const CJK = 'src/文档/日本語のとても長いファイル名前でありますここまで.ts';
const DEEP = 'src/very/deep/日本語のディレクトリ名前でありますが/here/router.ts';
const EMPTY: Row = { surface: 'base', cells: [] };

/** The client's own way to F1 — the repo's files, the cursor on the first of them, at eighty columns — so the
 *  cut is exercised through `filesView` and the frame planner rather than through a hand-built view model. */
const drawn = (files: readonly string[], preview: PreviewResult | null = null): readonly string[] => {
  const f = frameInput();
  return planFrame({
    ...f,
    size: { rows: 20, columns: WIDTH },
    ui: { ...keyContext().ui, focus: 'files', files: { query: '', index: 0, top: 0, from: 'input' } },
    extra: { ...f.extra, files, preview },
  }).map((r) => r.line.map((s) => s.text).join(''));
};

/** Where the preview's half of a row begins, in cells. The builder always leaves one space, so a tree entry that
 *  fills its column lands the preview one past `PREVIEW_AT` — never twenty past it. */
const headAt = (line: string, head: string): number => widthOf(line.slice(0, line.indexOf(head)));

/** F1's view model with only what a case is about, and the head it draws: the failure half of the head has no
 *  wire behind it yet (see this screen's own note), so it is fed here the way `filesView` will feed it. */
const head = (over: Partial<Files>): string => {
  const v: Files = { repo: '/r', query: '', matches: ['src/pipe.ts'], total: 1, index: 0, preview: null, width: WIDTH, rows: 6, ...over };
  return textOf(filesScreen(v).rows[1] ?? EMPTY);
};

describe('the files screen measures its columns in terminal cells', () => {
  it('keeps a path inside the tree column whatever script it is written in', () => {
    for (const path of ['src/core/router.ts', 'src/a-very-long-english-file-name-goes-here.ts', CJK, 'docs/한국어/설명서와아주긴파일이름입니다여기까지.md', 'art/🚀🚀🚀-launch-notes-for-the-whole-quarter.md']) {
      const line = drawn([path])[1] ?? '';
      expect(headAt(line, NOTHING)).toBeGreaterThanOrEqual(PREVIEW_AT);
      expect(headAt(line, NOTHING)).toBeLessThanOrEqual(PREVIEW_AT + 1);
      expect(widthOf(line)).toBeLessThanOrEqual(WIDTH);
    }
  });

  it('loses the head of the directory and never the name that says which file it is', () => {
    const line = drawn([DEEP])[1] ?? '';
    expect(line).toContain('router.ts');
    expect(line).toContain('…');
  });

  it('never lets a wide-glyph preview line push the row past the terminal', () => {
    const text = '一二三四五六七八九十'.repeat(6);
    const line = drawn(['a.ts'], { path: 'a.ts', bytes: 180, text, lines: 1, truncated: false, image: null })[2] ?? '';
    expect(line).toContain('一二三');
    expect(widthOf(line)).toBeLessThanOrEqual(WIDTH);
  });
});

describe('the head above the preview', () => {
  it('says which file could not be read and why, rather than one blank sentence for all of them', () => {
    const says = ['is a named pipe, not a file to read', 'points outside the repo', 'no such file: src/gone.ts'];
    const heads = says.map((s) => head({ failure: { path: 'src/pipe.ts', says: s } }));
    for (const [i, drawnHead] of heads.entries()) {
      expect(drawnHead).toContain(says[i] ?? '');
      expect(drawnHead).not.toContain(NOTHING);
    }
    expect(new Set(heads).size).toBe(says.length);
  });

  it('names the file beside the reason wherever the preview has the room for both', () => {
    const line = head({ failure: { path: 'src/pipe.ts', says: 'is a named pipe, not a file to read' }, width: 120 });
    expect(line).toContain('src/pipe.ts');
    expect(line).toContain('is a named pipe, not a file to read');
  });

  it('still says nothing under the cursor when there is nothing under it', () => {
    expect(head({ matches: [], total: 0 })).toContain(NOTHING);
  });

  it('cuts a long reason to the preview’s own room rather than running off the terminal', () => {
    const says = 'is a named pipe, not a file to read, and no amount of waiting on it will ever make it one';
    const line = head({ failure: { path: CJK, says } });
    expect(widthOf(line)).toBeLessThanOrEqual(WIDTH);
    expect(line).toContain('is a named pipe');
  });
});
