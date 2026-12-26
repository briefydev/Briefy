// T18 row 2: one renderer per kind of tool in a worker's pane — a read is a line with its duration, a command a
// block with its first lines, a sub-agent's calls nest, the call a card waits on wears the warn ink, a failed
// call opens on a press — in the agent CLI's grammar (the owner, 2026-10-13: `⏺ Bash(npm test)`), its held-back lines
// `… +N lines · ctrl+o` — every cut names what it holds back and the key that shows it (the design, 2026-10-22).
// Changed on purpose (the design, 2026-10-22): the running dot blinks in the working hue, and a call said in phrases has
// its verbs bold and bright in the call's tense, its outcome on its dot.
// Each case fails on a one-line revert of the rule it is about.
import { describe, expect, it } from 'vitest';
import { UI } from '../../core/budgets.js';
import { widest } from '../paint/lay.js';
import { c, type Row } from '../paint/model.js';
import { callRows, type Call } from './chat.js';
import { questionRows, runningClock, type ToolRow } from './tool-rows.js';

const text = (r: Row): string => r.cells.map((cell) => cell.text).join('');
const inks = (r: Row): readonly string[] => r.cells.filter((cell) => cell.ink !== 'plain' && cell.text.trim() !== '').map((cell) => cell.ink);

const tool = (over: Partial<ToolRow> = {}): ToolRow => ({ kind: 'inline', state: 'done', lines: [], depth: 0, expanded: false, ...over });
const read = (over: Partial<Call> = {}): Call => ({ verb: 'read', subject: [c('t3', 'src/a.ts')], fact: { kind: 'none' }, id: 'r1', result: [c('t3', '184 lines')], ...over });
const LINES = Array.from({ length: 12 }, (_, i) => `line ${String(i)}`);
const bash = (over: Partial<Call> = {}, t: Partial<ToolRow> = {}): Call => ({ verb: 'bash', subject: [c('t3', 'npm test')], fact: { kind: 'none' }, id: 'b1', result: [c('t3', 'line 0')], tool: tool({ kind: 'block', lines: LINES, ...t }), ...over });
/** The block as a press shut it: `callOf` drops the result and marks it folded. */
const shutBash = (): Call => ({ verb: 'bash', subject: [c('t3', 'npm test')], fact: { kind: 'none' }, id: 'b1', folded: true, tool: tool({ kind: 'block', lines: LINES }) });

describe('an inline call', () => {
  it('is one line with its duration at the right, and its one result line under it', () => {
    const rows = callRows(read({ tool: tool({ took: '0.4s' }) }));
    expect(rows).toHaveLength(2);
    expect(text(rows[0] ?? { surface: 'base', cells: [] })).toMatch(/^⏺ Read\(src\/a\.ts\) +0\.4s$/u);
    expect(text(rows[1] ?? { surface: 'base', cells: [] })).toContain('⎿  184 lines');
  });

  it('says how it ended on its dot — working hue while it runs, green done — in the text step, warn while a card waits, red failed', () => {
    const head = (state: ToolRow['state']): Row => callRows(read({ tool: tool({ state }) }))[0] ?? { surface: 'base', cells: [] };
    const dot = (state: ToolRow['state']): string | undefined => head(state).cells.find((cell) => cell.text === '⏺')?.ink;
    expect([dot('running'), dot('done'), dot('waiting'), dot('failed')]).toEqual(['busy', 'ok', 'warn', 'fail']);
    // Said in phrases, its verb is bold and bright and what it is done to in the text step, whatever the outcome.
    const said = callRows(read({ tool: tool({ state: 'failed', said: [{ doing: 'Ran', on: 'tests · a.test.ts' }] }) }))[0] ?? { surface: 'base', cells: [] };
    expect(said.cells.filter((cell) => cell.text.trim() !== '' && cell.text !== '⏺').map((cell) => `${cell.ink}${cell.paint?.bold === true ? '!' : ''}:${cell.text}`)).toEqual(['t1!:Ran', 't2: tests · a.test.ts']);
    expect(new Set(inks(head('done')).slice(1))).toEqual(new Set(['t2']));
    // A held call says `held` dim where its clock was (the design, 2026-10-22).
    expect(new Set(inks(head('waiting')))).toEqual(new Set(['warn', 't4']));
    expect(new Set(inks(head('failed')))).toEqual(new Set(['fail']));
    // The CLI's name is bold, what it was called on is not.
    expect(head('done').cells.find((cell) => cell.text === 'Read')?.paint?.bold).toBe(true);
  });

  it('goes by the CLI’s own name: an edit is Update, a grep or a glob Search, and a call on nothing has no brackets', () => {
    const named = (verb: string, subject = 'x'): string => text(callRows({ verb, subject: [c('t3', subject)], fact: { kind: 'none' }, tool: tool() })[0] ?? { surface: 'base', cells: [] });
    expect([named('edit'), named('grep'), named('list'), named('find'), named('check', 'test')].map((r) => r.trimEnd())).toEqual(['⏺ Update(x)', '⏺ Search(x)', '⏺ Search(x)', '⏺ Web Search(x)', '⏺ Check(test)']);
    expect(named('plan', '').trimEnd()).toBe('⏺ Plan');
  });

  it('keeps the conversation’s plain line where no tool reading is set: the goldens do not move', () => {
    const rows = callRows(read());
    expect(rows[0]?.cells.find((cell) => cell.text === '⏺')?.ink).toBe('accent');
    expect(rows[0]?.hit).toEqual({ kind: 'call', id: 'r1', open: true });
  });
});

describe('a command is a block', () => {
  it('shows its first three lines under the command and says how many more a press opens', () => {
    const rows = callRows(bash());
    const shown = rows.map(text);
    expect(shown[0]).toMatch(/^⏺ Bash\(npm test\)/u);
    expect(shown[1]).toContain('⎿  line 0');
    expect(shown.slice(2, 1 + UI.toolLines).map((row) => row.trim())).toEqual(['line 1', 'line 2']);
    expect(shown.at(-1)).toBe('     … +9 lines · ctrl+o');
    expect(shown.some((row) => /click|expand|lines \(/u.test(row))).toBe(false);
    expect(rows).toHaveLength(2 + UI.toolLines);
    // The head and the `+N ▸` row are the targets; a line of output promises nothing.
    expect(rows[0]?.hit).toEqual({ kind: 'call', id: 'b1', open: true, next: true });
    expect(rows.at(-1)?.hit).toEqual({ kind: 'call', id: 'b1', open: true, next: true });
    expect(rows[2]?.hit).toBeUndefined();
  });

  it('draws a tab as the spaces to its stop — raw, it was no cell and `cat -n` read `11}` (2026-09-24 drive)', () => {
    const shown = callRows(bash({}, { lines: ['    10\t  }', '    11\t}'] })).map(text);
    expect(shown.some((row) => row.includes('    11  }'))).toBe(true);
    expect(shown.join('').includes('\t')).toBe(false);
  });

  it('opens every line on a press, and a second press shuts it, and a third is the three again', () => {
    const open = callRows(bash({}, { expanded: true }));
    expect(open.map(text).some((row) => row.includes('line 11'))).toBe(true);
    expect(open.map(text).some((row) => row.includes('ctrl+o'))).toBe(false);
    expect(open[0]?.hit).toEqual({ kind: 'call', id: 'b1', open: true, next: false });
    const shut = callRows(shutBash());
    expect(shut).toHaveLength(1);
    expect(shut[0]?.hit).toEqual({ kind: 'call', id: 'b1', open: false, next: null });
  });

  it('a block with no more than four lines is shown whole — never `… +1 lines` — and a press shuts it', () => {
    const rows = callRows(bash({}, { lines: LINES.slice(0, 3) }));
    expect(rows).toHaveLength(4);
    expect(rows[0]?.hit).toEqual({ kind: 'call', id: 'b1', open: true, next: false });
    const four = callRows(bash({}, { lines: LINES.slice(0, UI.toolLines + 1) })).map(text);
    expect([four.length, four.some((row) => row.includes('ctrl+o'))]).toEqual([2 + UI.toolLines, false]);
  });
});

describe('a failed call, a nested call, a question', () => {
  it('a failed call keeps its one red line and opens the whole error on a press', () => {
    const call = read({ result: [c('fail', 'ENOENT')], tool: tool({ state: 'failed', lines: ['ENOENT', 'at fs.open', 'at main'] }) });
    const shut = callRows(call);
    // Three lines is short enough to show whole.
    expect(shut.map(text).some((row) => row.includes('at main'))).toBe(true);
    expect(shut[0]?.hit).toEqual({ kind: 'call', id: 'r1', open: true, next: false });
    // A long one shows its last three, where the error says why, under the fold row that stands for the rest.
    const long = callRows(read({ result: [c('fail', 'x')], tool: tool({ state: 'failed', lines: LINES }) }));
    expect(long.map(text).slice(1).map((row) => row.trim())).toEqual(['⎿  … +9 lines · ctrl+o', 'line 9', 'line 10', 'line 11']);
    expect(long[1]?.hit).toEqual({ kind: 'call', id: 'r1', open: true, next: true });
  });

  // Live, 2026-11-27: a red check's last three lines were stack frames, and `Cannot find module` stayed folded.
  it('a long failure leads with the lines that say what failed, and folds the rest under them', () => {
    const lines = ['node:internal/modules/cjs/loader:1228', '  throw err;', '  ^', "Error: Cannot find module './money.js'", ...Array.from({ length: 6 }, (_, i) => `    at frame${String(i)} (node:internal/x:${String(i)}:1)`)];
    const rows = callRows(read({ result: [c('fail', 'x')], tool: tool({ state: 'failed', lines }) })).map(text).slice(1).map((row) => row.trim());
    expect(rows).toEqual(["⎿  Error: Cannot find module './money.js'", '… +9 lines · ctrl+o']);
  });

  it('a sub-agent’s call is stepped in, and the agent’s own row spins while it runs', () => {
    const nested = callRows(read({ tool: tool({ depth: 1, took: '1.0s' }) }));
    expect(text(nested[0] ?? { surface: 'base', cells: [] })).toMatch(/^ {2}⏺ Read\(/u);
    const agent = callRows({ verb: 'agent', subject: [c('t3', 'find the callers')], fact: { kind: 'none' }, id: 'a1', tool: tool({ kind: 'agent', state: 'running' }) });
    expect(agent[0]?.hit).toEqual({ kind: 'call', id: 'a1', open: false, next: null, spin: true });
    // A plain read with nothing under it is still a row the pointer rests on (row 4); a press sets nothing.
    expect(callRows({ verb: 'read', subject: [c('t3', 'a.ts')], fact: { kind: 'none' }, id: 'r1', tool: tool() })[0]?.hit).toEqual({ kind: 'call', id: 'r1', open: false, next: null });
  });

  // Design #286 slice 10: a running call carries when it started, so the pane ticks its clock; `⇣` only on a call
  // whose input sent it to the background, never on one that has merely run long.
  it('a running call carries its start for the clock, and opens on `⇣` only where it was started in the background', () => {
    const running = (t: Partial<ToolRow>): Row => callRows({ verb: 'bash', subject: [c('t3', 'npm test')], fact: { kind: 'none' }, id: 'b1', tool: tool({ kind: 'block', state: 'running', lines: [], took: runningClock(15_000, 0), since: 1000, ...t }) })[0] ?? { surface: 'base', cells: [] };
    const long = running({});
    expect(text(long)).toMatch(/^⏺ Bash\(npm test\) +15s$/u);
    expect(long.hit).toEqual({ kind: 'call', id: 'b1', open: false, next: null, since: 1000, blink: true });
    expect(text(running({ background: true }))).toMatch(/^⇣ Bash\(npm test\) +15s$/u);
    // Once it has ended it is the plain call again: no mark, no start for the pane to tick.
    const ended = callRows(bash({}, { state: 'done', took: '61.0s', background: true, since: 1000 }))[0];
    expect(text(ended ?? { surface: 'base', cells: [] })).toMatch(/^⏺ Bash\(npm test\) +61\.0s$/u);
    expect(ended?.hit).not.toHaveProperty('since');
    expect([3000, 15_000, 3_599_000, 3_720_000].map((ms) => runningClock(ms, 0))).toEqual(['    3s', '   15s', '59m59s', ' 1h02m']);
  });

  // Changed on purpose (the design, 2026-10-22): `Waiting on you`, the question and the key that answers it — the card
  // holds the choices; and the call the card holds says `held` where its clock was, `waiting for your answer` under it.
  it('the question the worker holds on is one row, and the call it holds says so', () => {
    const rows = questionRows({ text: 'run the migration?', to: 76 });
    expect(rows.map(text)).toEqual([expect.stringMatching(/^◉ Waiting on you · run the migration\? +⏎ answer$/u)]);
    const held = callRows(bash({}, { state: 'waiting', lines: [], said: [{ doing: 'Running', on: 'migrate' }] })).map(text);
    expect(held[0]).toMatch(/^⏺ Running migrate +held$/u);
    expect(held[1]).toBe('  ⎿  waiting for your answer');
  });

  // T18 row 9: a picture under its call — a box where the terminal draws, one line where it does not.
  it('a picture takes a box of rows with its placement on the first, or one line saying its size', () => {
    const picture = { png: 'iVBORw0KGgo=', width: 800, height: 400 };
    const shotOn = (images: 'kitty' | 'none'): Call => ({ verb: 'read', subject: [c('t3', 'shot.png')], fact: { kind: 'none' }, id: 'r9', tool: tool({ picture, images }) });
    const rows = callRows(shotOn('kitty'));
    // Twelve rows at most: the box is cut to that and its columns follow the aspect.
    expect(rows[1]?.picture).toEqual({ png: picture.png, cols: 48, rows: 12, column: 5, height: 400, alone: true });
    expect(rows).toHaveLength(1 + 12);
    expect(rows.slice(1).every((r) => text(r).trim() === '')).toBe(true);
    const said = callRows(shotOn('none'));
    expect(said.map(text)).toEqual([expect.stringMatching(/^⏺ Read\(shot\.png\)/u), expect.stringContaining('⎿  picture, 800×400: cannot be shown here')]);
    // Folded away with the call's lines.
    expect(callRows({ ...shotOn('kitty'), folded: true })).toHaveLength(1);
  });
});

// Design #286 slice 9, block 5: a test run reads as one row of counts, the tests that failed open under it with
// each one's first assertion line, and what it printed behind `… +12 lines · ctrl+o`. The owner, on review #377: `+30 ▸`
// promised thirty tests, but a press opens the kept lines — a fold counts what it opens, as the unknown output's does.
// Changed on purpose (the design, 2026-10-22): the counts say themselves — `✕ 2 failed · 18 passed`, what failed first.
describe('a test run', () => {
  const LONG = 'src/ui/pane.test.ts > a suite with words > keeps every word of its name, however many there are';
  const RUN = { passed: 18, failed: 2, ms: 1400, failures: [{ name: 'a.test.ts > sum > carries a ten', why: 'AssertionError: expected 10 to be 11' }, { name: LONG, why: '' }] };
  const ran = (over: Partial<Call> = {}, t: Partial<ToolRow> = {}): Call => bash(over, { state: 'failed', tests: RUN, ...t });

  it('is its counts on the result row, each failed test open with why, and the lines a press opens behind their count', () => {
    const rows = callRows(ran({ to: 120 }));
    expect(rows.map(text).map((row) => row.trimEnd()).slice(1)).toEqual([
      '  ⎿  ✕ 2 failed · 18 passed · 1.4s',
      '     ✕ a.test.ts > sum > carries a ten',
      '       AssertionError: expected 10 to be 11',
      `     ✕ ${LONG}`,
      '     … +12 lines · ctrl+o',
    ]);
    expect(rows.at(-1)?.hit).toEqual({ kind: 'call', id: 'b1', open: true, next: true });
    const passing = callRows(ran({ to: 120 }, { state: 'done', tests: { passed: 30, failed: 0, ms: 60, failures: [] } })).map((row) => text(row).trimEnd());
    expect(passing.slice(1)).toEqual(['  ⎿  ✓ 30 passed · 60 ms', '     … +12 lines · ctrl+o']);
    expect(callRows(ran({ to: 120 }, { lines: [] })).some((row) => text(row).includes('ctrl+o'))).toBe(false);
  });

  it('opens what the run printed under its counts on a press, and a press shuts it to its row', () => {
    const open = callRows(ran({ to: 120 }, { expanded: true })).map(text);
    expect(open.some((row) => row.includes('line 11'))).toBe(true);
    expect(open.some((row) => row.includes('ctrl+o'))).toBe(false);
    expect(open[1]).toContain('✕ 2 failed · 18 passed');
    expect(callRows(ran({ folded: true }))).toHaveLength(1);
  });

  it('is counts alone where the pane is narrow, and a failed test’s name wraps instead of losing its middle', () => {
    const rows = callRows(ran({ to: 40 })).map((row) => text(row).trimEnd());
    expect(rows[1]).toBe('  ⎿  ✕ 2 failed · 18 passed');
    const named = rows.slice(rows.findIndex((row) => row.includes(`✕ ${LONG.slice(0, 10)}`)), -1);
    expect(named.length).toBeGreaterThan(1);
    expect(named.join(' ').replace(/\s+/gu, ' ')).toContain(LONG);
    expect(widest(rows)).toBeLessThanOrEqual(40);
  });

  // Review #377: a run that failed more tests than it names said `✕ 12` over eight names, and a file that failed to
  // load said `✕ 1` over nothing — the rest are counted under the names. The review of task #371: `✕ +4 ▸` promised
  // them behind a press, which opens only the call's last twenty lines — so the count is no fold, and stays open.
  it('says how many failed tests it does not name, as a count no press claims to open', () => {
    const twelve = { passed: 0, failed: 12, failures: Array.from({ length: 8 }, (_, i) => ({ name: `a.test.ts > case ${String(i)}`, why: '' })) };
    const rows = callRows(ran({ to: 120 }, { tests: twelve }));
    expect(rows.map((row) => text(row).trimEnd()).slice(-3)).toEqual(['     ✕ a.test.ts > case 7', '     ✕ +4', '     … +12 lines · ctrl+o']);
    expect(rows.at(-2)?.hit).toBeUndefined();
    const open = callRows(ran({ to: 120 }, { tests: twelve, expanded: true })).map((row) => text(row).trimEnd());
    expect(open.slice(9, 11)).toEqual(['     ✕ a.test.ts > case 7', '     ✕ +4']);
    expect(open.at(-1)).toContain('line 11');
    const unloaded = callRows(ran({ to: 120 }, { tests: { passed: 0, failed: 1, failures: [] } })).map((row) => text(row).trimEnd());
    expect(unloaded.slice(1)).toEqual(['  ⎿  ✕ 1 failed · 0 passed', '     ✕ +1', '     … +12 lines · ctrl+o']);
    expect(callRows(ran({ to: 120 })).map(text).some((row) => row.includes('✕ +'))).toBe(false);
  });

  it('leaves a call drawn as one line, as it was, whatever its output said', () => {
    expect(callRows(read({ tool: tool({ tests: RUN }) })).map(text)[1]).toContain('⎿  184 lines');
  });
});

// Task row 62, 2026-10-04: the dry run's sandbox refusal read `⎿ /bin/sh: /Users/you/.bsc/home/briefy-dry-run.txt:…`
// in the worker pane — the reason, `Operation not permitted`, was the part cut off. An error says why at its end.
describe('a row cut to its pane keeps what matters (task row 62)', () => {
  const REFUSAL = '/bin/sh: /Users/you/.bsc/home/briefy-dry-run.txt: Operation not permitted';
  const SHORT = '/bin/sh: /Users/…/briefy-dry-run.txt: Operation not permitted';
  /** `  ⎿  ` — what a result row spends before its words. */
  const LEAD = 5;
  const refused = (to: number, lines: readonly string[] = [REFUSAL]): readonly string[] =>
    callRows({ verb: 'bash', subject: [c('t3', 'echo dry run')], fact: { kind: 'none' }, id: 'b1', to, result: [c('fail', REFUSAL)], tool: tool({ state: 'failed', lines }) }).map(text);

  it('shortens a long path in its middle before it cuts a word: `/Users/…/briefy-dry-run.txt`, then `…/briefy-dry-run.txt`', () => {
    expect(refused(LEAD + SHORT.length)[1]).toBe(`  ⎿  ${SHORT}`);
    // Two cells short of that — the drive's worker pane at 140 columns — the path keeps its file alone.
    expect(refused(LEAD + SHORT.length - 2)[1]).toBe('  ⎿  /bin/sh: …/briefy-dry-run.txt: Operation not permitted');
  });

  // Changed on purpose (2026-11-27): the row kept the reason's end and cut its start, and a rule's refusal read
  // `…discount.js is disallowe…` on a live pane. A failure's one line is now said whole, wrapped under itself.
  it('says a failure’s reason whole where even the short path does not fit one row', () => {
    expect(refused(50).slice(1)).toEqual(['  ⎿  /bin/sh: …/briefy-dry-run.txt: Operation not', '     permitted']);
    expect(refused(40).slice(1)).toEqual(['  ⎿  /bin/sh: …/briefy-dry-run.txt:', '     Operation not permitted']);
  });

  it('keeps the end of every line of a failure that runs to more than one', () => {
    const rows = refused(50, [REFUSAL, `at ${REFUSAL}`]);
    expect(rows.slice(1).every((r) => r.endsWith('Operation not permitted'))).toBe(true);
  });

  it('leaves a row that fits as it was, and cuts a row that is no failure at its end as before', () => {
    expect(refused(LEAD + REFUSAL.length)[1]).toBe(`  ⎿  ${REFUSAL}`);
    const fine = callRows(read({ to: 30, result: [c('t3', 'read every line of the file and more')] })).map(text)[1] ?? '';
    expect(fine).toBe('  ⎿  read every line of the…');
    // A short path is a name read whole: `src/server.ts` is never `…/server.ts` (E66's live row).
    const short = callRows(read({ to: 36, result: [c('t3', 'read src/server.ts · 0m12s · 0k ctx')] })).map(text)[1] ?? '';
    expect(short).toBe('  ⎿  read src/server.ts · 0m12s ·…');
  });
});
