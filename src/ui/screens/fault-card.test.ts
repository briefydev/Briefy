import { describe, expect, it } from 'vitest';
import { cardWords, faultCard, faultRows } from './fault-card.js';
import { widthOf, type Cell } from '../paint/model.js';
import { taskFailed } from '../../harness/fault.js';
import { tryAgain } from '../../core/fault.js';

const text = (row: readonly Cell[]): string => row.map((cell) => cell.text).join('');
const wide = (row: readonly Cell[]): number => row.reduce((n, cell) => n + widthOf(cell.text), 0);
const PUSH = "push failed: 'origin' does not appear to be a git repository";

describe('an error on glass (task row 117)', () => {
  it('is one sheet: a rim, the words on the tinted glass and a foot — no shadow beside it', () => {
    const rows = faultCard(PUSH, 100);
    expect(rows.map(text)).toEqual([
      `╭${'─'.repeat(96)}╮`,
      `│  ✕  Couldn’t push the branch${' '.repeat(67)}│`,
      `│     This repo has no remote named origin.${' '.repeat(54)}│`,
      `│     → git remote add origin <url>, then try again${' '.repeat(46)}│`,
      `╰${'─'.repeat(96)}╯`,
    ]);
  });

  it('wears the failure’s tint, its one red mark, and the accent on what you type', () => {
    const rows = faultCard(PUSH, 100);
    // Top and foot are one ink, the glass's own, as its sides are: a lit top over a foot of the glass read as two sheets.
    for (const o of [{}, { corner: true }]) {
      const card = faultCard(PUSH, 100, o);
      expect([card[0], card.at(-1)].map((r) => r?.map((cell) => cell.ink))).toEqual([['blushed'], ['blushed']]);
    }
    // The body keeps the pane's ground (2026-12-11: a fill of its own stopped half a cell inside the line on all four
    // sides), the rim is its last cell, and the one red thing is the mark.
    const title = rows[1] ?? [];
    expect(rows.filter((r) => r.some((cell) => cell.surface !== undefined))).toEqual([]);
    expect(title.at(-1)).toMatchObject({ text: '│', ink: 'blushed' });
    expect(title.find((cell) => cell.text === '✕')?.ink).toBe('fail');
    // What you type is in the accent, without its backticks.
    expect((rows[3] ?? []).find((cell) => cell.text === 'git remote add origin <url>')?.ink).toBe('accent');
  });

  // In the conversation a card fills the pane but for its 2-column margin, however few its words: a 76-column card in a
  // 120-column pane stood short of every row around it.
  it('fills the pane but for a 2-column margin however few its words, and never runs past it', () => {
    expect(faultCard('Not logged in', 120).map(wide)).toEqual([118, 118, 118]);
    expect(faultCard('rejected: no worker here goes by twilio', 100).map(wide)).toEqual([98, 98, 98]);
    expect(faultCard('Not logged in', 80).map(wide)).toEqual([78, 78, 78]);
    expect(faultCard('Not logged in', 60).map(wide)).toEqual([58, 58, 58]);
    expect(faultCard(`could not open your editor: ${'word '.repeat(60)}`, 120).map(wide)).toEqual(Array.from({ length: 6 }, () => 118));
    expect(Math.max(...faultCard(PUSH, 40).map(wide))).toBe(38);
  });

  it('casts no shadow: no sunk cell beside the rim, in the conversation or the corner, at any width', () => {
    for (const room of [26, 40, 80, 120]) {
      for (const o of [{}, { corner: true }]) {
        for (const row of faultCard(PUSH, room, o)) expect(row.filter((cell) => cell.surface === 'sink')).toEqual([]);
        expect(faultCard(PUSH, room, o).map((row) => text(row).at(-1))).toEqual(['╮', ...Array.from({ length: faultCard(PUSH, room, o).length - 2 }, () => '│'), '╯']);
      }
    }
  });

  it('never runs past a narrow pane, however long a word the error holds', () => {
    const refused = 'rejected: 418 {"type":"error","error":{"type":"some_error","message":"x"},"request_id":"req_011CfzdzkM6KfgE1234567890"}';
    for (const room of [30, 40, 60]) for (const row of faultCard(refused, room)) expect(wide(row)).toBeLessThanOrEqual(room - 2);
  });

  it('keeps the corner short: the reason and the step in two rows each', () => {
    const message = `could not open your editor: ${'the editor said something long again and again '.repeat(4)}; /resume 3 and then ${'more words '.repeat(12)}`;
    const corner = faultCard(message, 60, { corner: true });
    const whole = faultCard(message, 60);
    expect(corner.length).toBe(1 + 1 + 2 + 2 + 1);
    expect(whole.length).toBeGreaterThan(corner.length);
    // What runs past its rows folds behind slice 4's `+N ▸`, never a line cut with `…` (design #286, slice 3).
    expect(text(corner[3] ?? [])).toMatch(/^│ {5}\+\d+ ▸ +│$/u);
    expect(corner.map(text).join('\n')).not.toContain('…');
    // The corner takes the conversation's width: WIDEST for a short error, the margin's limit in a narrow pane.
    expect(faultCard('Not logged in', 120, { corner: true }).map(wide)).toEqual([76, 76, 76]);
    expect(corner.map(wide)).toEqual(Array.from({ length: corner.length }, () => 58));
  });

  it('counts the same failure said again, and below a card’s width says the same rows bare', () => {
    expect(text(faultCard(PUSH, 100, { times: 3 })[1] ?? [])).toContain('×3');
    expect(faultCard(PUSH, 20).map(text).slice(0, 2)).toEqual(['✕  Couldn’t push the', '   branch']);
    // A card is 24 columns at the least: 26 still holds one, 25 says its rows bare.
    expect(faultCard('Not logged in', 26).map(wide)).toEqual([24, 24, 24]);
    expect(faultCard('Not logged in', 25).map(text)).toEqual(['✕  Not logged in']);
    // Bare, the corner still keeps a card short.
    expect(faultCard(`could not open your editor: ${'word '.repeat(80)}`, 20, { corner: true }).length).toBeLessThanOrEqual(2 + 2 + 2);
  });

  // The reviewer's case (row 117): a long line with its colon late lost its reason to a cut title.
  it('wraps a long title rather than cutting it, and keeps the reason a late colon leads', () => {
    const rows = faultCard('could not open https://github.com/owner/repository/pull/12345: spawn xdg-open ENOENT', 60).map(text);
    expect(rows.join(' ')).toContain('Spawn xdg-open ENOENT.');
    expect(rows.join(' ')).not.toContain('…');
  });

  it('keeps markup that is not code, and says code without its backticks', () => {
    expect(faultCard('import failed: No module named __main__', 100).map(text).join(' ')).toContain('No module named __main__.');
    expect(cardWords(`rejected: ${PUSH}`)).toBe('✕ Couldn’t push the branch This repo has no remote named origin.');
  });
});

// A failed task says the same thing everywhere, in the card's words.
describe('a failed task, in the one set of words', () => {
  const LINES = Array.from({ length: 12 }, (_, i) => `stderr line ${String(i + 1)}`);
  const VENDOR = `Codex Exec exited with code 1: Reading prompt from stdin...\n${LINES.join('\n')}`;
  /** …and what the Codex worker says of it where it catches it (`workers/codex.ts`): its program's own first lines. */
  const fault = tryAgain('Codex stopped', ['Its program quit with code 1:', ...LINES].join('\n'));
  const said = (rows: readonly (readonly Cell[])[]): readonly string[] => rows.map((r) => text(r).replace(/^│|│$/gu, '').trim());

  it('says the mark and what failed, why from the failing checks, and the step with what you type in the accent', () => {
    const rows = faultCard(taskFailed('7', 'verifier: npm test, lint failed'), 80);
    expect(said(rows).slice(1, -1)).toEqual(['✕  #7 failed', 'The work didn’t pass its checks. Npm test, lint failed.', '→ /report 7 says what failed']);
    expect(rows[3]?.find((cell) => cell.text === '/report 7')?.ink).toBe('accent');
    const resumed = faultCard('it stopped — /resume 3, or /switch 3 to another model', 80);
    expect(['/resume 3', '/switch 3'].map((typed) => resumed.flat().find((cell) => cell.text === typed)?.ink)).toEqual(['accent', 'accent']);
    // A maker's "send it again", on a task's card, is the task's own `/resume`, in the accent.
    const quit = faultCard(taskFailed('3', VENDOR), 80, { fault });
    expect(said(quit).at(-2)).toBe('→ /resume 3 takes it up again');
    expect(quit.flat().find((cell) => cell.text === '/resume 3')?.ink).toBe('accent');
    // A kept line's id, `m2` (walk 6), is part of what you type.
    expect(faultCard('your rule says merge into staging — make it, or /forget m2', 80).flat().find((cell) => cell.text === '/forget m2')?.ink).toBe('accent');
  });

  it('says why in the program’s own first lines, and folds the rest behind `+N ▸` — every line where there is no fold to press', () => {
    const chat = faultCard(taskFailed('3', VENDOR), 80, { fault });
    expect(said(chat).slice(1, 4)).toEqual(['✕  #3 failed', 'Codex stopped. Its program quit with code 1:', 'stderr line 1']);
    const fold = chat.find((r) => r.some((cell) => cell.text === '▸')) ?? [];
    expect(fold.filter((cell) => cell.text.trim() !== '' && cell.ink !== 'blushed').map((cell) => [cell.text, cell.ink])).toEqual([['+6 ', 't4'], ['▸', 't3']]);
    expect(said(faultCard(taskFailed('3', VENDOR), 80, { corner: true, fault })).slice(2, 4)).toEqual(['Codex stopped. Its program quit with code 1:', '+12 ▸']);
    const whole = said(faultCard(taskFailed('3', VENDOR), 80, { whole: true, fault }));
    expect(whole).toContain('stderr line 12');
    expect(whole.join('\n')).not.toMatch(/▸|…/u);
  });

  it('keeps a list its maker made to choose from whole in the conversation, a row each and nothing to press, and short in the corner', () => {
    const ways = Array.from({ length: 12 }, (_, i) => `· way ${String(i + 1)}`);
    const list = { what: 'No chat here yet', why: ways.join('\n'), next: 'Then send your line again', fix: null, whole: true } as const;
    for (const room of [80, 120]) {
      expect(said(faultCard('no chat', room, { fault: list })).slice(1, -1)).toEqual(['✕  No chat here yet', ...ways, '→ Then send your line again']);
    }
    // A way that runs on goes on under its own words, so each dot starts one.
    const long = faultCard('no chat', 40, { fault: { ...list, why: '· a local model on this computer, once it is pulled' } }).map(text);
    expect(long.slice(2, 4).map((r) => r.slice(1, -1).trimEnd())).toEqual(['     · a local model on this', '       computer, once it is pulled']);
    expect(faultRows('no chat', 80, { id: 'fault:4', open: false, fault: list }).every((r) => r.hit === undefined)).toBe(true);
    expect(said(faultCard('no chat', 80, { corner: true, fault: list }))).toContain('+11 ▸');
  });

  it('opens and shuts its `+N ▸` with one press: every row of a card that folds is the fold’s hit, open or shut', () => {
    const fold = { id: 'fault:4', open: false, fault };
    const shut = faultRows(taskFailed('3', VENDOR), 80, fold);
    expect(shut.map((r) => r.hit)).toEqual(shut.map(() => ({ kind: 'call', id: 'fault:4', open: false })));
    // In the chat the fold names the key that opens it, which the corner's does not (`ctrl+o`, `ui.details`).
    expect(said(shut.map((r) => r.cells))).toContain('+6 ▸ ctrl+o');
    const mark = shut.find((r) => r.cells.some((cell) => cell.text === '▸ ctrl+o'))?.cells ?? [];
    expect(mark.filter((cell) => cell.text.trim() !== '' && cell.ink !== 'blushed').map((cell) => [cell.text, cell.ink])).toEqual([['+6 ', 't4'], ['▸ ctrl+o', 't3']]);
    const open = faultRows(taskFailed('3', VENDOR), 80, { ...fold, open: true });
    expect(said(open.map((r) => r.cells))).toEqual(said(faultCard(taskFailed('3', VENDOR), 80, { whole: true, fault })));
    expect(new Set(open.map((r) => JSON.stringify(r.hit)))).toEqual(new Set([JSON.stringify({ kind: 'call', id: 'fault:4', open: true })]));
    // A card that folds nothing has nothing to press.
    expect(faultRows(taskFailed('7', 'verifier: npm test failed'), 80, { id: 'fault:4', open: false }).every((r) => r.hit === undefined)).toBe(true);
  });

  it('keeps a failed task’s `#N` on its title a press on that task, beside the fold’s press on the other rows', () => {
    const rows = faultRows(taskFailed('3', VENDOR), 80, { id: 'fault:4', open: false, task: '3', fault });
    const title = rows.findIndex((r) => text(r.cells).includes('#3 failed'));
    const at = text(rows[title]?.cells ?? []).indexOf('#3');
    expect(rows[title]?.hit).toEqual({ kind: 'task', id: '3', span: { from: at, to: at + 2 } });
    expect(rows.filter((_, i) => i !== title).map((r) => r.hit)).toEqual(rows.slice(1).map(() => ({ kind: 'call', id: 'fault:4', open: false })));
    // A card that folds nothing still opens its task; a task named in its words is not its title.
    const short = faultRows(taskFailed('7', 'verifier: npm test failed, see #12'), 80, { id: 'fault:4', open: false, task: '7' });
    expect(short.flatMap((r) => (r.hit === undefined ? [] : [r.hit]))).toEqual([{ kind: 'task', id: '7', span: { from: 6, to: 8 } }]);
  });

  // The plan's wave 6: words that came with no fault are drawn as they came, the head and then the rest.
  it('draws words that came with no fault as they came, and a card’s words are its maker’s', () => {
    const asCame = said(faultCard(taskFailed('3', VENDOR), 80, { whole: true }));
    expect(asCame[1]).toBe('✕  #3 failed');
    expect(asCame.slice(2, -1).join(' ')).toBe(`Codex Exec exited with code 1. Reading prompt from stdin... ${LINES.join(' ')}.`);
    expect(cardWords(taskFailed('3', VENDOR), fault)).toBe('✕ #3 failed Codex stopped. Its program quit with code 1:');
  });

  it('draws a failure that said nothing as a titled card, never a blank on glass', () => {
    expect(said(faultCard(taskFailed('7', ''), 80)).slice(1, -1)).toEqual(['✕  #7 failed']);
    expect(said(faultCard('', 80)).slice(1, -1)).toEqual(['✕  It failed without saying why']);
  });
});
