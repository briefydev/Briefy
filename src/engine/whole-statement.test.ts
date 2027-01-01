// A decision at the end of the chat keeps its question and its options on screen in a short dock: its facts fold to a
// line each first, by their declared role. An option key takes only an option the reader can see; scrolled out of
// sight, the press brings the offer back and takes nothing.
import { describe, expect, it } from 'vitest';
import { mount, settle, type Mounted } from './drive-fixture.js';
import { boardRow } from '../evals/board-fixture.js';
import { asStamped } from '../core/events.js';

const R = '/r/triage';
const at = (e: Record<string, unknown>, seq: number): ReturnType<typeof asStamped> => asStamped(e, { seq, at: 1, repo: R });
const USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const TAIL = [
  at({ type: 'task.done', taskId: '1', summary: 'Trim spaces in slugs', confidence: 0.9, workerId: 'w1', branch: 'feat/slug-trim', changed: 3 }, 1),
  at({ type: 'task.reviewed', taskId: '1', reviewTaskId: '', adapter: 'one call', blockers: 0, blocking: 0, fixTaskId: '', findings: [{ path: 'src/slug.ts', line: 8, severity: 'nit', claim: 'rounds', unasked: 'changes-behaviour', effect: 'slugify("a  b") was "a--b", is "a-b"' }] }, 2),
  at({ type: 'merge.red', taskId: '1', into: 'main', checks: ['test', 'lint'] }, 3),
  at({ type: 'turn.started', turnId: 'n1', kind: 'event', input: '#1 finished', news: [{ taskId: '1' }] }, 4),
  at({ type: 'turn.delta', turnId: 'n1', text: '#1 trimmed the spaces in slugs and is ready to merge.' }, 5),
  at({ type: 'turn.done', turnId: 'n1', usage: USAGE, ttftMs: 1, totalMs: 1 }, 6),
];
const SAID = 'it conflicts with main in src/slug.ts and src/url.ts · /merge files a task that brings main into it and keeps both sides';
const answer = (method: string): unknown => method === 'task.hunks'
  ? { checkout: '/w', files: [{ file: 'src/slug.ts', added: 30, removed: 2 }, { file: 'src/url.ts', added: 8, removed: 0 }, { file: 'test/slug.test.ts', added: 2, removed: 0 }], hunks: [{ index: 0, file: 'src/slug.ts', added: 1, removed: 1, at: 1, lines: ['-old', '+new'] }], findings: [], reviewer: '' }
  : method === 'task.conflicts' ? { said: SAID } : null;

const merging = async (cols: number, rows: number): Promise<Mounted> => {
  const m = mount({ size: { cols, rows }, board: [{ ...boardRow(0, 'done'), id: '1', state: 'done' }], tail: TAIL, answer });
  for (let i = 0; i < 4; i++) {
    await settle();
    m.frame();
  }
  return m;
};
/** `run` on the decision at this size; the client quits after, pass or fail. */
const onMerge = async (cols: number, rows: number, run: (m: Mounted) => Promise<void> | void): Promise<void> => {
  const m = await merging(cols, rows);
  try {
    await run(m);
  } finally {
    m.app.quit();
  }
};
const drawn = (m: Mounted, text: string): boolean => m.frame().some((r) => r.includes(text));
const press = async (m: Mounted, keys: string): Promise<void> => {
  m.term.feed(keys);
  await settle();
  await settle();
};
const PAGE_UP = '\x1b[5~';
const CTRL_O = '\x0f';
const OPTIONS = ['1. Merge', '2. Diff', '3. Not now'];
const NOT_NOW = '3. Not now';
const allDrawn = (m: Mounted, texts: readonly string[]): readonly string[] => texts.filter((t) => !drawn(m, t));
const folds = (m: Mounted): number => m.frame().filter((r) => r.includes('▸ ctrl+o')).length;
/** `3` takes "Not now": the offer goes. */
const notNow = async (m: Mounted): Promise<void> => {
  await press(m, '3');
  expect(drawn(m, NOT_NOW)).toBe(false);
};

/** Scrolled a page back, out of sight of the options, `key` brings back the frame before the scroll: nothing taken. */
const backAgainOn = async (m: Mounted, key: string): Promise<void> => {
  const live = m.frame();
  await press(m, PAGE_UP);
  expect(drawn(m, NOT_NOW)).toBe(false);
  await press(m, key);
  expect(m.frame()).toEqual(live);
};

describe('a decision in a short dock', () => {
  it('keeps the question, each warning and every option at 60x20', async () => {
    await onMerge(60, 20, (m) => {
      expect(allDrawn(m, ['Merge #1?', 'it conflicts with main', 'checks ✕ test, lint', 'changes behaviour nobody asked for', ...OPTIONS])).toEqual([]);
      // What a fact folds says how much is behind it and the key that opens it.
      expect(folds(m)).toBe(2);
    });
  });

  it('draws the statement whole where it fits, as before', async () => {
    await onMerge(80, 24, (m) => {
      expect(folds(m)).toBe(0);
      expect(drawn(m, 'press a number to choose, twice for 1')).toBe(true);
    });
  });

  it('opens with ctrl+o, says the question again over the options, and folds again', async () => {
    await onMerge(60, 20, async (m) => {
      await press(m, CTRL_O);
      const frame = m.frame();
      const ask = frame.findLastIndex((r) => r.includes('Merge #1?'));
      expect(ask).toBeGreaterThan(-1);
      expect(frame[ask + 1]).toContain(OPTIONS[0]);
      await press(m, CTRL_O);
      expect(folds(m)).toBe(2);
    });
  });

  it('folds again after a resize there and back', async () => {
    await onMerge(80, 24, async (m) => {
      const wide = m.frame();
      m.term.resize({ cols: 60, rows: 20 });
      await press(m, '');
      expect(folds(m)).toBe(2);
      m.term.resize({ cols: 80, rows: 24 });
      await press(m, '');
      expect(m.frame()).toEqual(wide);
    });
  });

  it('keeps the question and the options at 60x14', async () => {
    await onMerge(60, 14, (m) => {
      expect(allDrawn(m, ['Merge #1?', ...OPTIONS])).toEqual([]);
    });
  });
});

describe('an option key', () => {
  it('brings options scrolled out of sight back and takes nothing, then takes the next press', async () => {
    await onMerge(80, 24, async (m) => {
      await backAgainOn(m, '3');
      await notNow(m);
    });
  });

  it('brings them back on ↓ with nothing chosen: the frame is the one before the scroll', async () => {
    await onMerge(80, 24, (m) => backAgainOn(m, '\x1b[B'));
  });

  it('acts at once while every option is on screen, scrolled back or not', async () => {
    // At 100x32 the conversation is one row taller than the dock, so a page back is one row: the legend goes, the
    // options stay.
    await onMerge(100, 32, async (m) => {
      await press(m, PAGE_UP);
      expect(drawn(m, 'press a number to choose')).toBe(false);
      expect(drawn(m, NOT_NOW)).toBe(true);
      await notNow(m);
    });
  });
});

describe('ctrl+o in a chat read back through', () => {
  it('keeps the reader on the line they were reading', async () => {
    let seq = 0;
    const tail = Array.from({ length: 12 }, (_, n) => [
      at({ type: 'turn.started', turnId: `t${String(n)}`, kind: 'chat', input: `question ${String(n)}` }, ++seq),
      at({ type: 'turn.error', turnId: `t${String(n)}`, message: 'push failed', fault: { what: `Fault ${String(n)}`, why: Array.from({ length: 12 }, (_, i) => `line ${String(i)} of fault ${String(n)}`).join('. '), next: 'Send it again.', fix: { again: true } } }, ++seq),
    ]).flat();
    const m = mount({ size: { cols: 80, rows: 30 }, tail });
    try {
      await press(m, '');
      await press(m, PAGE_UP + PAGE_UP);
      const top = m.frame().find((r) => r.includes('of fault')) ?? '';
      const fault = /of fault \d+/u.exec(top)?.[0] ?? '';
      expect(fault).not.toBe('');
      await press(m, CTRL_O);
      expect(m.frame().find((r) => r.includes('of fault'))).toContain(fault);
    } finally {
      m.app.quit();
    }
  });
});
