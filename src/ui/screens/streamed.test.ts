// A reply while it streams (task row 81): what is drawn stays as it was drawn — whole words, no raw mark, a list's
// marks its own, a table drawn once whole, and an answer's fold decided as it streams.
import { describe, expect, it } from 'vitest';
import { replyRows, withCursor } from './reply.js';
import { blocksOf } from './blocks.js';
import { flowStep, foldAt, shownOf, streamedBlocks, writtenFold } from './streamed.js';
import { textOf } from '../paint/model.js';
import { transcriptRows } from '../conversation.js';
import { tailLines } from '../screen-fixture.js';
import { initial, reduce, type Screen } from '../state.js';
import { emptyTree } from '../tree.js';
import { advance, inFlight, moved, SETTLED, targetsOf, type Motion } from '../../engine/motion.js';
import { stamper } from '../../evals/frame-fixture.js';

const WIDTH = 60;
/** The streamed reply's rows as text, as the conversation lays them: its blocks so far, the cursor on the last row. */
const drawn = (source: string): readonly string[] => withCursor(replyRows(streamedBlocks(source), { prose: WIDTH, full: WIDTH })).map((r) => textOf(r).trimEnd());

describe('words arrive whole', () => {
  it('draws as far as the flow reached, cut back to its last whole word — a word still being written never', () => {
    expect(shownOf('Nothing is failing', 13)).toBe('Nothing is ');
    expect(shownOf('Nothing is failing', 10)).toBe('Nothing is');
    expect(shownOf('Nothing is fail', 99)).toBe('Nothing is ');
    expect(shownOf('Nothing', 99)).toBe('');
    // A newline ends a word as a blank does.
    expect(shownOf('one\ntwo', 5)).toBe('one\n');
  });

  it('never holds back a script written without blanks: each character wraps on its own', () => {
    expect(shownOf('没有失败的任务', 5)).toBe('没有失败的');
  });

  it('lays a burst out over a few frames, never fewer than a few characters a frame', () => {
    expect(flowStep(0, 400)).toBe(100);
    expect(flowStep(100, 400)).toBe(175);
    expect(flowStep(396, 400)).toBe(400);
    expect(flowStep(0, 3)).toBe(3);
  });
});

describe('no mark is drawn raw', () => {
  it('draws an open bold or code span as what it opens, and a mark with nothing after it not at all', () => {
    expect(drawn('Nothing is failing. **')).toEqual(['  Nothing is failing.▍']);
    expect(drawn('waits on `')).toEqual(['  waits on▍']);
    expect(drawn('waits on `/merge')).toEqual(['  waits on /merge▍']);
    expect(drawn('**#142** add **login')).toEqual(['  #142 add login▍']);
    expect(drawn('see [the docs](https://example.com/do')).toEqual(['  see the docs (https://example.com/do)▍']);
  });

  it('draws a link being written as its words, then its address as far as it has come', () => {
    expect(drawn('see [the docs')).toEqual(['  see the docs▍']);
    expect(drawn('see [the docs](')).toEqual(['  see the docs▍']);
  });

  it('holds an ideograph until the character after it, which may be the mark that wraps with it', () => {
    expect(shownOf('已完成，等待', 3)).toBe('已完');
    expect(shownOf('已完成，等待', 4)).toBe('已完成，');
    expect(shownOf('打开「', 3)).toBe('打开');
  });

  it('draws a line that is only a mark — a list’s, a heading’s, a fence half typed, a rule — with its first word', () => {
    // The cursor waits at the paragraph's end; the next block is drawn under it with its first word.
    for (const mark of ['-', '12.', '## ', '```t', '--']) expect(drawn(`Two things.\n\n${mark}`)).toEqual(['  Two things.▍']);
    expect(drawn('Two things.\n\n- fix ')).toEqual(['  Two things.', '', '  • fix▍']);
    // A mark set in under an item waits for its words as one at the margin does.
    for (const mark of ['  -', '  3.', '  ```s']) expect(drawn(`- one\n${mark}`)).toEqual(['  • one▍']);
    expect(drawn('- one\n  - two ')).toEqual(['  • one', '    • two▍']);
  });

  it('keeps the cursor at a line’s end when the line has just ended — the next word begins the row under it', () => {
    expect(drawn('one')).toEqual(['  one▍']);
    expect(drawn('one\n')).toEqual(['  one▍']);
    expect(drawn('one\ntwo')).toEqual(['  one', '  two▍']);
  });
});

describe('a list’s item wears its own mark from its first word', () => {
  it('gives a second item its own number while it is still being written — never 1 first and 2 after', () => {
    const rows = drawn('Two things:\n\n1. fix the test\n2. dev ser');
    expect(rows).toContain('  1. fix the test');
    expect(rows.at(-1)).toBe('  2. dev ser▍');
    expect(drawn('Two things:\n\n- fix the test\n- dev ser').slice(2)).toEqual(['  • fix the test', '  • dev ser▍']);
  });

  it('never moves the items above when the list reaches ten: a mark is as wide as itself', () => {
    const nine = Array.from({ length: 9 }, (_, i) => `${String(i + 1)}. step`).join('\n');
    expect(drawn(`${nine}\n10. ten `).slice(0, 9)).toEqual(drawn(`${nine}\n`).map((r) => r.replace('▍', '')));
    expect(drawn(`${nine}\n10. ten `).at(-1)).toBe('  10. ten▍');
  });

  it('draws a note under its name once its first line is whole, never the mark that names it', () => {
    expect(drawn('Careful.\n\n> ')).toEqual(['  Careful.▍']);
    expect(drawn('Careful.\n\n> [!WARNING]\n')).toEqual(['  Careful.▍']);
    expect(drawn('- [x')).toEqual(['▍'.padStart(3)]);
    expect(drawn('- one\n- [ ] ')).toEqual(['  • one▍']);
    expect(drawn('Careful.\n\n> [!WARNING]\n> It deletes ')).toEqual(['  Careful.', '', '  ▏ Warning', '  ▏ It deletes▍']);
  });
});

describe('a table is drawn once, whole', () => {
  it('stands as one row that counts it until a line after it says it is done, then draws whole', () => {
    expect(drawn('Two options:\n\n| name | co')).toEqual(['  Two options:', '', '  table▍']);
    expect(drawn('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |')).toEqual(['  Two options:', '', '  table · 1 row▍']);
    expect(drawn('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n| bb |')).toEqual(['  Two options:', '', '  table · 2 rows▍']);
    expect(drawn('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n| bb | $10 |\n')).toEqual(['  Two options:', '', '  table · 2 rows▍']);
    const whole = drawn('Two options:\n\n| name | cost |\n| --- | --- |\n| a | $1 |\n| bb | $10 |\n\nThe');
    expect(whole).toEqual(['  Two options:', '', '  name  cost', '  ────  ────', '  a       $1', '  bb     $10', '', '  The▍']);
  });

  it('leaves a pipe inside a fence as code', () => {
    expect(drawn('```sh\nls | wc -l\n| x')).toEqual(['  sh', expect.stringContaining('ls | wc -l'), expect.stringContaining('| x▍')]);
  });
});

describe('where an answer folds is decided as it streams', () => {
  const at = (source: string): number | null => foldAt(blocksOf(source));
  const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${String(i + 1)}`).join('\n');
  // An answer's table, list and code are the answer, and do not stand behind `why ▸`.
  it('shows an answer whole — its list, its table, its code — and folds only what follows twenty-four lines of it', () => {
    expect(at('The answer.\n\n- a reason')).toBeNull();
    expect(at('The answer.\n\nOne more sentence.\n\n- a list\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```sh\nls\n```')).toBeNull();
    expect(at(`The answer.\n\n${lines(22)}\n\n- a reason`)).toBeNull();
    expect(at(`The answer.\n\n${lines(23)}\n\n- a reason`)).toBe(2);
    expect(at(`| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(23)}\n\`\`\`sh\nls\n\`\`\``)).toBe(1);
    // At a block's start, never inside one: a long block is drawn whole, and what follows it folds.
    expect(at(`The answer.\n\n${lines(40)}`)).toBeNull();
    expect(at(`The answer.\n\n${lines(40)}\n\nafter`)).toBe(2);
    // What a list's items hold is counted with it.
    expect(at(`The answer.\n\n${Array.from({ length: 12 }, () => '- an item\n  and its second line').join('\n')}\n\nafter`)).toBe(2);
  });

  it('never folds straight after a lead-in, nor a reply that opens with a heading, a list or several lines', () => {
    expect(at('The answer.\n\nBug found: SAVE20 twice.\n\nWant me to file a fix?')).toBeNull();
    expect(at('Yes, two bugs:\n\n1. a\n2. b')).toBeNull();
    // A lead-in (task row 107): the files it names are what it promised, so the fold waits for the block after them.
    expect(at(`You're on Node 24.\n\n${lines(22)}\n\nThe root has these:\n\n- a\n\nWhy it matters.\n\n- a reason`)).toBe(4);
    expect(at(`## Heading\n\n${lines(40)}\n\ntext`)).toBeNull();
    expect(at(`one\ntwo\n\n${lines(40)}\n\nthree`)).toBeNull();
    expect(at(`- one\n\n${lines(40)}\n\nthree`)).toBeNull();
    expect(at('just one line')).toBeNull();
  });

  // What a reply ends on — a question it needs answered, an offer — is never behind the fold once it is written, nor is a
  // heading left standing with what it names folded away. While it streams the fold is `foldAt`'s, so the ending only
  // opens when the reply is written: nothing drawn shuts again.
  const QUESTIONS = '**What I need from you**\n1. What was the opening balance?\n2. What are the right dates?\n3. Can you check a statement?';
  const written = (source: string): { readonly at: number; readonly until: number } | null => writtenFold(blocksOf(source));
  it('keeps the ending a written reply ends on, and the heading over it, out of the fold', () => {
    const t5 = `The answer.\n\n${lines(23)}\n\n${QUESTIONS}`;
    expect([at(t5), written(t5)]).toEqual([2, null]);
    // Folded in the middle, the ending stands after `why ▸`.
    expect(written(`The answer.\n\n${lines(23)}\n\nMore.\n\n${QUESTIONS}`)).toEqual({ at: 2, until: 3 });
    // A bold run inside a sentence is no heading: the list alone is the ending.
    expect(written(`The answer.\n\n${lines(23)}\n\nSee **this** first.\n\n- a\n- b`)).toEqual({ at: 2, until: 3 });
    expect(written(`The answer.\n\n${lines(23)}\n\n**See this first.**\n\n- a\n- b`)).toBeNull();
  });

  it('still folds a long last block, such as a huge table, with its heading', () => {
    const table = `**Totals**\n\n| a | b |\n|---|---|\n${'| 1 | 2 |\n'.repeat(30)}`;
    expect(written(`The answer.\n\n${lines(23)}\n\n${table}`)).toEqual({ at: 2, until: 4 });
  });
});

// Every answer streamed four ways (E164, moved here 2026-10-22): a token a delta as `codex app-server` sends it, three
// characters a delta, a few tokens a chunk as the session CLI sends them, and the whole answer at once as `codex exec`
// did. Each goes at three widths through the client's own reducer, flow and renderer, a frame every 33 ms between the
// deltas as the loop draws them; the cadence is input, never a speed gate. Before row 81 the recorded pane failed every
// rule: raw `**`, a backtick, a `-` and whole `|` rows drawn then restyled, a second item numbered `1.` then `2.`, a
// table re-aligned per row, a half word moved down a row, an answer folded to its first line when it ended, and no
// status row while the answer streamed.
const LOOK = { depth: 'truecolor', theme: 'clay' } as const;
const AT = Date.now();
const FRAME_MS = 33;
/** A wide dock, a half screen's, and a phone-narrow one. */
const WIDTHS = [96, 64, 44] as const;
/** Tokens a chunk of the session CLI's stream carries, and the notes a failing stream is described by. */
const CHUNK = 4;
const NOTES = 3;
const CURSOR = '▍';
/** The one row that may say something else a frame later: a table still being written, counted. */
const FORMING = /^\s*table(?: · \d+ rows?)?$/u;
/** Marks a reply's prose must never show as themselves. */
const RAW = [/\*\*/u, /`/u, /^\s*[-*+]\s*$/u, /^\s*\|/u, /\]\(/u, /\[!/u, /\[[ x]\]/u, /~~/u];
/** The status row's glyph, its words and its clock: `✶ Answering… (3s · $0.01)`. */
const STATUS = /^\S \S.* \(\d+s(?: · |\)|$)/u;

/** How a vendor sends an answer: the pieces, and the milliseconds between them. */
type Style = { readonly name: string; readonly every: number; readonly pieces: (text: string) => readonly string[] };
const tokens = (text: string): readonly string[] => text.match(/\s*(?:\*\*|`|\||-{3}|[^\s*`|]+)|\n/gu) ?? [];
const STYLES: readonly Style[] = [
  { name: 'token', every: 19, pieces: tokens },
  { name: 'subword', every: 12, pieces: (text) => text.match(/[\s\S]{1,3}/gu) ?? [] },
  { name: 'chunk', every: 70, pieces: (text) => tokens(text).reduce<string[]>((out, t, i) => (i % CHUNK === 0 ? [...out, t] : [...out.slice(0, -1), `${out.at(-1) ?? ''}${t}`]), []) },
  { name: 'burst', every: 0, pieces: (text) => [text] },
];

/** The answers, by E164's case ids: marks, lists and a table; a lead-in with a link; plain prose; slash lines; a fence;
 *  a list that runs past nine and wraps; a closing offer; and two scripts, Han without blanks and Devanagari. */
const STREAMS: readonly { readonly id: string; readonly input: string }[] = [
  { id: 'e164-answer', input: 'Nothing is failing. **#142** add login page is running.\n\n- #141 fix flaky test: done, waits on `/merge 141`\n- #140 dev server: running on http://localhost:56172/\n\n| task | state | since |\n|---|---|---|\n| #142 | running | 4m |\n| #141 | done | 12m |\n\nNext: `/merge 141` lands the fix.' },
  { id: 'e164-lead-in', input: 'Two things are open:\n\n- #141 fix flaky test: done, waits on `/merge 141`\n- #140 dev server: **running** on http://localhost:56172/ and serving the todo app\n\n| task | state | since |\n|---|---|---|\n| #142 | running | 4m |\n| #141 | done | 12m |\n\nNext: `/merge 141` lands the fix, then [the docs](https://example.com/docs/merge) say the rest.' },
  { id: 'e164-prose', input: 'The login page task is still running on its own checkout and should finish within a few minutes, after which the review starts automatically and you get the diff with a before and after video of the page itself.' },
  { id: 'e164-lines', input: '/merge 141 lands the fix\n/drop 140 throws the dev server away\n/report 142 says what the login page task did so far, step by step\n/why explains the last decision' },
  { id: 'e164-code', input: 'Run this before you push:\n\n```sh\nnpm run check && git push origin HEAD:dev\n```\n\nThen merge it from the board.' },
  { id: 'e164-steps', input: 'Eleven steps:\n\n1. one\n2. two\n3. three\n4. four\n5. five\n6. six\n7. seven\n8. eight\n9. nine\n10. ten, which is longer than the others so it wraps under its own words at a narrow width\n11. eleven' },
  { id: 'e164-offer', input: '`shop` is a tiny cart library.\n\nBug found: SAVE20 is applied twice, so 100 gives 64.\n\nWant me to delegate a fix?' },
  { id: 'e164-han', input: '没有失败的任务。#142 正在运行，#141 已完成，等待合并。' },
  { id: 'e164-mixed', input: '没有失败的任务。planned work 正在运行，Latin e\u0301clair 已完成。' },
  // The shapes of 2026-11-26: a list under an item, a second line and a task's box under one; steps with a command
  // between them and one under its step; a note; a table straight under its line, its cells styled and ruled to a side.
  { id: 'shapes-nested', input: 'Two parts:\n\n- Frontend\n  - React 19 and **Vite**\n- Backend\n  That part runs on Bun.\n  - [x] SQLite store\n  - [ ] sync, ~~later~~ next\n\nDone.' },
  { id: 'shapes-steps', input: 'Three steps:\n\n1. Install it:\n\n```sh\nnpm i briefy\n```\n\n2. Start it:\n   ```sh\n   briefy\n   ```\n3. Type a line.' },
  { id: 'shapes-note', input: 'This is safe to run.\n\n> [!WARNING]\n> It deletes the branch `fix/login`.\n> That cannot be undone.\n\nRun it with `/drop 141`.' },
  { id: 'shapes-table', input: 'Pick one:\n| option | cost | note |\n|:--|--:|:-:|\n| **A** | $2 | `fast` |\n| B | $10 | slow |\n\nA is cheaper.' },
  { id: 'e164-devanagari', input: 'कोई काम विफल नहीं है। #142 चल रहा है और #141 पूरा हो गया है, बस मर्ज बाकी है।' },
];

const ev = stamper(AT);

/** One frame as the client draws it: the conversation's rows (prose apart from code) and the status row. */
type Frame = { readonly rows: readonly { readonly text: string; readonly code: boolean }[]; readonly status: string | null };
const frameOf = (s: Screen, m: Motion, width: number): Frame => ({
  rows: transcriptRows(s, width, [], { look: LOOK, reveal: m.reveal, flow: m.flow }).map((r) => ({ text: textOf(r).replace(CURSOR, '').trimEnd(), code: r.surface === 'sink' })),
  status: s.busy ? (tailLines({ screen: s, width, now: AT, turnStartedAt: AT, queue: [], welcome: [], look: LOOK })[1] ?? []).map((sp) => sp.text).join('').trim() : null,
});

/** Rows a frame took back or rewrote: every row but the last must stand, and the last may only grow. */
const changedRows = (was: Frame, now: Frame): readonly string[] => {
  const bad: string[] = [];
  for (const [i, row] of was.rows.entries()) {
    const next = now.rows[i]?.text;
    const last = i === was.rows.length - 1;
    const kept = next === row.text || (last && next !== undefined && (next.startsWith(row.text) || FORMING.test(row.text)));
    if (!kept) bad.push(`row ${String(i)} ${JSON.stringify(row.text)} → ${JSON.stringify(next ?? '(gone)')}`);
  }
  return bad;
};

const rawIn = (f: Frame): readonly string[] => f.rows.filter((r) => !r.code && RAW.some((re) => re.test(r.text))).map((r) => r.text);

/** One answer streamed one way at one width: every frame judged, the first few faults named. */
const streamed = (answer: string, style: Style, width: number): { readonly frames: number; readonly changed: number; readonly raw: number; readonly unsaid: number; readonly notes: readonly string[] } => {
  let s = reduce(initial('codex-thread:gpt'), ev({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'is anything failing?' }));
  let m: Motion = SETTLED;
  const pieces = style.pieces(answer);
  const notes: string[] = [];
  let frames = 0;
  let changed = 0;
  let raw = 0;
  let unsaid = 0;
  let was = frameOf(s, m, width);
  const judge = (now: Frame): void => {
    frames += 1;
    const moves = changedRows(was, now);
    const marks = rawIn(now);
    changed += moves.length;
    raw += marks.length;
    if (now.status !== null && !STATUS.test(now.status)) unsaid += 1;
    if (notes.length < NOTES) notes.push(...moves.map((x) => `moved ${x}`), ...marks.map((x) => `raw ${JSON.stringify(x)}`));
    was = now;
  };
  const targets = (): Parameters<typeof advance>[1] => targetsOf(emptyTree(), { overlay: false, lines: s.lines, panel: false });
  // A frame every 33 ms, the deltas that came before it applied, until every piece is in and the flow has caught up.
  for (let t = 0, next = 0; next < pieces.length || inFlight(m, targets()); t += FRAME_MS) {
    for (; next < pieces.length && next * style.every <= t; next += 1) {
      const delta = ev({ type: 'turn.delta', turnId: 't1', text: pieces[next] });
      s = reduce(s, delta);
      m = moved(m, delta);
    }
    m = advance(m, targets());
    judge(frameOf(s, m, width));
  }
  s = reduce(s, ev({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }));
  judge(frameOf(s, advance(m, targets()), width));
  return { frames, changed, raw, unsaid, notes };
};

const MATRIX = STREAMS.flatMap((c) => STYLES.flatMap((style) => WIDTHS.map((width) => ({ id: `${c.id}:${style.name}:${String(width)}`, input: c.input, style, width }))));

describe('every frame of a streamed answer — fourteen answers, four ways, three widths', () => {
  // Nothing drawn ever changes but the row being written, which only grows; no mark is drawn raw outside code; the
  // status row keeps its words and its clock on every frame of the turn, and nothing is taken back when it ends.
  it.each(MATRIX)('$id', ({ input, style, width }) => {
    const { frames, ...judged } = streamed(input, style, width);
    expect(frames).toBeGreaterThan(1);
    expect(judged).toEqual({ changed: 0, raw: 0, unsaid: 0, notes: [] });
  });
});
