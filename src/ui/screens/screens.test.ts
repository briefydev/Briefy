import { describe, expect, test } from 'vitest';
import { screenIds, screenOf } from './index.js';
import { c, row, textOf, widthOf, type Row } from '../paint/model.js';
import { wrapRuns } from './wrap.js';
import { DEFAULT_THEME, THEMES } from '../../core/theme.js';
import type { Stamped } from '../../core/events.js';
import { tailLines, transcriptLines } from '../conversation.js';
import { paintRow } from '../paint/paint.js';
import { foldGroups, liveTasks } from './live.js';
import { tasksScreen } from './tasks.js';
import { initial, reduce } from '../state.js';
import { GLYPH } from '../../core/glyphs.js';
import { emptyTree, reduceTree } from '../tree.js';
import { ADAPTER } from './adapter.js';
import { diff, loadSpec, movedLine, spacing, SPEC, where } from '../../evals/shared/screens/compare.js';
import { COCKPIT_COLUMNS, isCockpit } from './cockpit.js';
import { MOBILE_MAX } from './layout.js';
import type { Line } from '../markdown.js';
import { screenFromEvent } from './from-events.js';
import { planFrame, type FrameInput } from './frame.js';
import type { Depth } from '../caps.js';
import { CHAT_TURN, frameInput } from '../../evals/frame-fixture.js';
import { keyContext } from '../../evals/kit.js';

// F-e40 ledger: e40-01 / "degradation matrix", §12 complaint 6 (bd94abcd3, 2026-08-28).
// run.ts checkAt's four predicates → the eight cases below, with the original six tasks, two adapters,
// usage, waiting/selection, width=100, fold=3, window=200000 and two conversation events unchanged.
// Every state names itself / has a glyph / no glyph is wide or astral / colour matches the depth
// stay separate assertions on the actual task and conversation rendering. Only duplicate execution retires.
const ADAPTERS = ['raw-openai', 'raw-ollama'];
const WIDE = /[\u{10000}-\u{10FFFF}\u{1100}-\u{115F}\u{2E80}-\u{A4CF}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE30}-\u{FE6F}\u{FF00}-\u{FF60}\u{FFE0}-\u{FFE6}]/u;
const degradationTree = () => ['running', 'done', 'failed', 'queued', 'running', 'merged'].flatMap((state, i): Stamped[] => {
  const taskId = String(i + 1), workerId = `w${taskId}`;
  const stamp = { taskId, seq: 0, at: i, repo: '' };
  return [
    { ...stamp, type: 'task.created', compiled: null, brief: `task ${taskId} with a brief long enough to need clipping in a narrow pane` },
    ...(state === 'queued' ? [] : [
      { ...stamp, type: 'task.started' as const, workerId, adapter: ADAPTERS[i % ADAPTERS.length] ?? 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: 'headroom 80%', light: false },
      { ...stamp, type: 'worker.usage' as const, workerId, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 1000, costUsd: 0, model: null },
    ]),
    ...(['done', 'merged'].includes(state) ? [{ ...stamp, type: 'task.done' as const, workerId, summary: 'did it', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null }] : []),
    ...(state === 'merged' ? [{ ...stamp, type: 'task.merged' as const, branch: `briefy/task-${taskId}`, files: [], auto: false }] : []),
    ...(state === 'failed' ? [{ ...stamp, type: 'task.failed' as const, message: 'died' }] : []),
  ];
}).reduce(reduceTree, emptyTree());
const DEGRADATION_CHAT: readonly Stamped[] = [
  { seq: 1, at: 1, type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what changed?' },
  { seq: 2, at: 2, type: 'turn.delta', turnId: 't1', text: 'The **router** changed, see `src/core/router.ts`.' },
];

describe('e40-01 — degradation matrix (§12 complaint 6)', () => {
  test.each(THEMES.flatMap((theme) => (['truecolor', '256', '16', 'mono'] as const).map((depth) => ({ theme, depth }))))('$theme/$depth: state words, glyphs, width and colour depth', (look) => {
    const tasks = liveTasks({ tree: degradationTree(), waiting: new Set(['1']), stopping: new Set(), now: 6, selected: '1', windowTokens: 200_000, repo: 'p-map', adapters: ADAPTERS });
    const chat = DEGRADATION_CHAT.reduce(reduce, initial('front'));
    const lines = [...tasksScreen(foldGroups({ ...tasks, width: 100 }, 3)).rows.map((r) => paintRow(r, look)),
      ...transcriptLines(chat, 100, [], { look }), ...tailLines({ screen: chat, width: 100, now: 0, turnStartedAt: null, queue: [], welcome: [], look })];
    const texts = lines.map((line) => line.map((span) => span.text).join(''));
    const all = texts.join('\n');
    for (const word of ['needs you', 'working', 'queued', 'ready', 'failed', 'done']) expect(all, `every state names itself: ${word}`).toContain(word);
    for (const [id, glyph] of [['1', GLYPH.needsYou], ['5', GLYPH.working], ['4', GLYPH.queued], ['2', GLYPH.take], ['3', GLYPH.failed], ['6', GLYPH.done]] as const) {
      expect(texts.find((line) => line.includes(`#${id}`)), `every state has a glyph: #${id}`).toContain(glyph);
    }
    expect(all, 'no glyph is wide or astral').not.toMatch(WIDE);
    const colours = lines.flatMap((line) => line.flatMap((span) => span.color === undefined || span.color === '' ? [] : [span.color]));
    if (look.depth === 'mono') {
      expect(colours, 'colour matches the depth: mono').toEqual([]);
      expect(lines.flat().filter((span) => span.bg !== undefined)).toEqual([]);
    } else {
      expect(colours.length, 'colour matches the depth: nonempty').toBeGreaterThan(0);
      for (const colour of colours) expect(colour.startsWith('#'), 'colour matches the depth').toBe(look.depth !== '16');
    }
  });
});

// F-e44 ledger: E44 "the screens, exactly" (§4a), src/evals/e44/run.ts over its own set src/evals/sets/e44.jsonl.
// Every row of that set is below with its id and input unchanged, and is the case `<id> — <spec title>`. The fixture
// is that id's row of src/evals/shared/screens/spec.jsonl with {a0} filled from ADAPTER, as run.ts filled it. The predicate is
// run.ts's own: drawn by a renderer, and diff() empty — every row's content and ink, the gate, with movedLine's
// re-record advice when it fails. spacing(), the columns, stays reported and never gated, as run.ts's header has it:
// an annotation on the case. run.ts:44's "drawn, but not in the spec" is the equality in the test after it. The 27
// reference captures and their masked design exceptions stay in src/evals/shared/screens/states.test.ts, untouched. Only the
// duplicate execution retires: run.ts, sets/e44.jsonl and their registrations.
const E44_SET = [
  { id: 'e44-c1', input: 'C1' }, { id: 'e44-c2', input: 'C2' }, { id: 'e44-c3', input: 'C3' },
  { id: 'e44-p1', input: 'P1' }, { id: 'e44-p2', input: 'P2' }, { id: 'e44-p3', input: 'P3' }, { id: 'e44-p4', input: 'P4' },
  { id: 'e44-s1', input: 'S1' }, { id: 'e44-s2', input: 'S2' }, { id: 'e44-s3', input: 'S3' }, { id: 'e44-s4', input: 'S4' },
  { id: 'e44-s5', input: 'S5' }, { id: 'e44-s6', input: 'S6' }, { id: 'e44-s7', input: 'S7' }, { id: 'e44-s8', input: 'S8' },
  { id: 'e44-s9', input: 'S9' }, { id: 'e44-s10', input: 'S10' }, { id: 'e44-d1', input: 'D1' },
  { id: 'e44-k1', input: 'K1' }, { id: 'e44-k2', input: 'K2' }, { id: 'e44-k3', input: 'K3' }, { id: 'e44-k4', input: 'K4' },
  { id: 'e44-k5', input: 'K5' }, { id: 'e44-k6', input: 'K6' }, { id: 'e44-k7', input: 'K7' }, { id: 'e44-k8', input: 'K8' },
  { id: 'e44-k9', input: 'K9' }, { id: 'e44-k10', input: 'K10' },
] as const;
const SPECS = await loadSpec(SPEC, ADAPTER);

describe('e44 — the screens, exactly (§4a)', () => {
  // `for`, not `each`: only `for` hands a case its context, and the column notes go out through its `annotate`.
  test.for(E44_SET.map((c) => ({ ...c, title: SPECS.find((s) => s.id === c.input)?.title ?? 'not in the spec' })))('$id — $title', async ({ input }, { annotate }) => {
    const spec = SPECS.find((s) => s.id === input);
    const drawn = screenOf(input);
    expect({ inSpec: spec !== undefined, drawn: drawn !== null }, `${input}: in the spec and drawn by a renderer`).toEqual({ inSpec: true, drawn: true });
    if (spec === undefined || drawn === null) return;
    const bad = diff(spec, drawn.rows);
    expect(bad, movedLine(bad.map(where))).toEqual([]);
    const gaps = spacing(spec, drawn.rows);
    if (gaps.length > 0) await annotate(`${String(gaps.length)} column notes over ${String(spec.rows.length)} rows, reported and not gated:\n${gaps.join('\n')}`, 'columns');
  });
});

// F-e60 file ledger (M13.7, plan §0f/§4a):
// sets/e60.jsonl → the exact [corpus id, input] rows below → "%s — eight forbidden-frame scans".
// e60/run.ts judge/CHECKS → that case, with the same TASK/FILES/PREVIEW/REPOS/CHAT_TURN fixtures,
// four depths and WIDTHS (including the repeated 120 entry now supplied by COCKPIT_COLUMNS).
// room=62 and L6=80 (31.10), cockpit's MOBILE_MAX filter, margin=2, height=40 and wait=6000 stay.
// task row 81's no-spend chat spinner, task row 98's stars, 17.9's single border, 31.3's bar and
// 31.7b's away mark keep their exemptions. Every proxy has its own assertion; none uses a score.
// Only the duplicate run, corpus and registrations retire after these receiving cases pass.
const NEVER_SHOW = [
  ['e60-c1', 'C1'], ['e60-c2', 'C2'], ['e60-c3', 'C3'],
  ['e60-p1', 'P1'], ['e60-p2', 'P2'], ['e60-p3', 'P3'], ['e60-p4', 'P4'],
  ['e60-s1', 'S1'], ['e60-s2', 'S2'], ['e60-s3', 'S3'], ['e60-s4', 'S4'], ['e60-s5', 'S5'],
  ['e60-s6', 'S6'], ['e60-s7', 'S7'], ['e60-s8', 'S8'], ['e60-s9', 'S9'], ['e60-s10', 'S10'],
  ['e60-d1', 'D1'], ['e60-room', 'room'], ['e60-f1', 'F1'], ['e60-g1', 'G1'], ['e60-r1', 'R1'],
] as const;
const WIDTHS = [80, 100, 120, COCKPIT_COLUMNS, 160];
const DEPTHS: readonly Depth[] = ['truecolor', '256', '16', 'mono'];
const widthsFor = (id: string): readonly number[] => {
  if (id === 'room') return [62];
  if (id === 'L6') return [80];
  return WIDTHS.filter((width) => width > (isCockpit(id) ? MOBILE_MAX : 0));
};
type Frame = { readonly lines: readonly Line[]; readonly rows: readonly Row[]; readonly width: number; readonly height: number };
const planned = (f: FrameInput, width: number): Frame => {
  const drawn = planFrame(f);
  return { lines: drawn.map((r) => r.line), rows: drawn.flatMap((r) => (r.row === undefined ? [] : [r.row])), width, height: 40 };
};
const roomAt = (width: number, depth: Depth): Frame => {
  const screen = CHAT_TURN.reduce(reduce, initial('front'));
  const look = { depth, theme: DEFAULT_THEME };
  const wrapped = transcriptLines(screen, width - 2, [], { look });
  return planned(frameInput({ size: { rows: 40, columns: width }, look, wrapped, conversation: { screen, width: width - 2, now: 6000, turnStartedAt: 0, queue: [], welcome: [], look } }), width);
};
const TASK: readonly Stamped[] = [
  { type: 'task.created', taskId: '7', brief: 'extract the rate limiter', compiled: null, seq: 0, at: 0 },
  { type: 'task.started', taskId: '7', workerId: 'w7', adapter: 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: '', light: false, seq: 0, at: 0 },
  { type: 'worker.usage', taskId: '7', workerId: 'w7', usage: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0 }, contextTokens: 1000, costUsd: 0.02, model: 'm', seq: 0, at: 0 },
];
const FILES = ['src/ui/app.tsx', 'src/limit.ts', 'README.md'];
const PREVIEW = { path: 'src/limit.ts', bytes: 96, text: 'export const limit = 3;\nconst x = "y";', lines: 2, truncated: false, image: null };
const REPOS = [{ repo: '/a/p-map', name: 'p-map', attached: true, tasks: 3, counts: { inbox: 1, running: 1, 'needs you': 0, ready: 1, done: 0, failed: 0 }, branch: 'main', parent: '', git: 'repo' as const }, { repo: '/a/p-limit', name: 'p-limit', attached: false, tasks: 1, counts: { failed: 1 }, branch: 'main', parent: '', git: 'repo' as const }];
const extraAt = (id: string, width: number, depth: Depth): Frame => {
  const tree = TASK.reduce(reduceTree, emptyTree());
  const ui = { ...keyContext().ui, focus: id === 'F1' ? ('files' as const) : id === 'G1' ? ('graph' as const) : ('repos' as const), files: id === 'F1' ? { query: 'li', index: 0, top: 0, from: 'input' as const } : null };
  return planned(frameInput({ size: { rows: 40, columns: width }, look: { depth, theme: DEFAULT_THEME }, ui, live: { ...frameInput().live, tree }, extra: { files: FILES, preview: PREVIEW, previewFailed: null, repos: REPOS, prs: [], replay: null, screens: {}, diff: null, outcomes: [] } }), width);
};
const specAt = (id: string, width: number, depth: Depth): Frame => {
  const s = screenOf(id);
  if (s === null) throw new Error(`E60 screen disappeared: ${id}`);
  return { lines: s.rows.map((r) => paintRow(r, { depth, theme: DEFAULT_THEME })), rows: s.rows, width, height: s.rows.length };
};
const lineText = (l: Line): string => l.map((s) => s.text).join('');
const rawJson = (f: Frame): boolean => f.lines.some((l) => /\{\s*"\w+"\s*:/u.test(lineText(l)));
const wordCut = (f: Frame): boolean => f.lines.some((l) => lineText(l).length > f.width);
const SPINNER = /[✢✳✶✻✽]/u;
const ELAPSED = /\d+\s?(s|m\d+s)\b/u;
const SAID = /\$|tokens|ctx|\b\d+(?:\.\d)?k\b|\b[A-Za-z][a-z]{3,}ing\b/u;
const spinnerWithoutFacts = (f: Frame): boolean => f.lines.some((l) => SPINNER.test(lineText(l)) && !(ELAPSED.test(lineText(l)) && SAID.test(lineText(l))));
const STATE_INKS: ReadonlySet<string> = new Set(['fail', 'ok', 'warn']);
const CARRIES = new RegExp(`[\\p{L}\\p{N}${GLYPH.needsYou}${GLYPH.working}${GLYPH.ready}${GLYPH.take}${GLYPH.failed}⚠✓✗×+−>_⏺▪▌⚑✢✳✻✽✶⣷]`, 'u');
const colourOnly = (f: Frame): boolean => f.rows.some((r) => r.cells.some((cell) => STATE_INKS.has(cell.ink) && cell.text.trim() !== '' && !CARRIES.test(cell.text)));
const BOX_EDGE = /[╭┌][─ ]*[╮┐]|[╰└][─ ]*[╯┘]/gu;
const boxInBox = (f: Frame): boolean => {
  // The old same-line comparison could never find containment: matchAll's matches do not overlap.
  // Pair top/bottom edges across rows before checking both axes. Overlays remain outside this proxy.
  const edges = f.lines.flatMap((l, y) => [...lineText(l).matchAll(BOX_EDGE)].map((m) => ({ from: m.index, to: m.index + m[0].length, y, top: /^[╭┌]/u.test(m[0]) })));
  const boxes = edges.filter((e) => e.top).flatMap((top) => edges
    .filter((bottom) => !bottom.top && bottom.from === top.from && bottom.to === top.to && bottom.y > top.y)
    .map((bottom) => ({ ...top, end: bottom.y })));
  return boxes.some((a) => boxes.some((b) => b.from > a.from && b.to < a.to && b.y > a.y && b.end < a.end));
};
const overwrites = (f: Frame): boolean => f.lines.length > f.height;
const claimAsResult = (): boolean => {
  const failed: Stamped = { type: 'task.verified', taskId: '1', passed: false, checks: [{ name: 'npm test', ok: false, evidence: '1 failing', rule: 'keep the tests green' }], seq: 1, at: 0 };
  return screenFromEvent(failed)?.kind !== 'gate';
};
const monoNamesColour = (f: Frame): boolean => f.rows.some((r) => paintRow(r, { depth: 'mono', theme: DEFAULT_THEME }).some((s) => s.color !== undefined));
const CHECKS: readonly (readonly [string, (f: Frame) => boolean])[] = [
  ['raw JSON', rawJson],
  ['a word cut mid-token (a row wider than the terminal)', wordCut],
  ['a claim rendered as a result', claimAsResult],
  ['a bare spinner: no elapsed time, or nothing said of what it waits on', spinnerWithoutFacts],
  ['colour as the only signal', colourOnly],
  ['a box inside a box', boxInBox],
  ['a pane overwriting the line above', overwrites],
  ['mono still naming a colour', monoNamesColour],
];
const frameOf = (texts: readonly string[], over: Partial<Frame> = {}): Frame => ({
  lines: texts.map((text) => [{ text }]), rows: [], width: 80, height: 40, ...over,
});

describe('the screens', () => {
  test('every screen in the spec is drawn by a renderer', () => {
    // The room's eighteen and the cockpit's ten (M17 17.5, §C11's browser, T62's scrolled conversation, T64's report).
    expect(screenIds()).toHaveLength(28);
    expect(screenIds().every((id) => screenOf(id) !== null)).toBe(true);
    // E44's set, the spec and the registry name the same 28: nothing drawn outside the spec, no case left unchecked.
    const ids = E44_SET.map((c) => c.input);
    expect([...screenIds()].sort()).toEqual([...ids].sort());
    expect(SPECS.map((s) => s.id).sort()).toEqual([...ids].sort());
  });


  test.each(NEVER_SHOW)('%s — eight forbidden-frame scans', (id, input) => {
    for (const width of widthsFor(input)) {
      for (const depth of DEPTHS) {
        const f = input === 'room' ? roomAt(width, depth) : ['F1', 'G1', 'R1'].includes(input) ? extraAt(input, width, depth) : specAt(input, width, depth);
        expect(f.lines.length, `${id}/${String(width)}/${depth}`).toBeGreaterThan(0);
        for (const [name, bad] of CHECKS) expect(bad(f), `${id}/${String(width)}/${depth}: ${name}`).toBe(false);
      }
    }
  });

  test('nothing raw reaches the screen', () => {
    const all = screenIds().flatMap((id) => screenOf(id)?.rows ?? []);
    expect(all.some((r) => textOf(r).includes('{"'))).toBe(false);
  });

  test('a wrapped paragraph keeps the runs own spacing, and invents none', () => {
    const lines = wrapRuns([c('t2', 'sketched in '), c('accent', '#11'), c('t2', '.')], 40);
    expect(lines.map((l) => l.map((cell) => cell.text).join(''))).toEqual(['sketched in #11.']);
  });

  test('a paragraph breaks at a space, never inside a word', () => {
    const lines = wrapRuns([c('t2', 'one two three four five')], 9);
    expect(lines.map((l) => l.map((cell) => cell.text).join(''))).toEqual(['one two', 'three', 'four five']);
  });

  test.each([
    { text: '中文，Latin', width: 8, want: ['中文，', 'Latin'] },
    { text: '中文，e\u0301clair', width: 8, want: ['中文，', 'e\u0301clair'] },
    { text: 'ab,cd', width: 4, want: ['ab,c', 'd'] },
  ])('keeps CJK closing marks behind their characters without absorbing the next word: $text', ({ text, width, want }) => {
    expect(wrapRuns([c('t2', text)], width).map((line) => line.map((cell) => cell.text).join(''))).toEqual(want);
  });

  // Wave 6: Thai is written without blanks, so a line breaks between the words `Intl.Segmenter` finds; a Hindi conjunct,
  // a vowel sign and a joined emoji are one grapheme each, and a line never breaks inside one.
  test.each([
    { text: 'สวัสดีชาวโลก ภาษาไทยไม่มีช่องว่างระหว่างคำ', width: 10, want: ['สวัสดีชาวโลก', 'ภาษาไทยไม่มี', 'ช่องว่าง', 'ระหว่างคำ'] },
    { text: 'नमस्ते दुनिया क्षत्रिय', width: 6, want: ['नमस्ते', 'दुनिया', 'क्षत्रिय'] },
    { text: 'क्षत्रिय', width: 4, want: ['क्ष', 'त्रिय'] },
    { text: '👩‍👩‍👧‍👦 🇮🇳 👍🏽', width: 4, want: ['👩‍👩‍👧‍👦', '🇮🇳', '👍🏽'] },
    { text: '👩‍👩‍👧‍👦🇮🇳👍🏽', width: 4, want: ['👩‍👩‍👧‍👦🇮🇳', '👍🏽'] },
    { text: '日本語のテキストを折り返す', width: 9, want: ['日本語の', 'テキスト', 'を折り返', 'す'] },
  ])('wraps between words, never inside a grapheme, each line within its cells: $text at $width', ({ text, width, want }) => {
    const lines = wrapRuns([c('t2', text)], width).map((line) => line.map((cell) => cell.text).join(''));
    expect(lines).toEqual(want);
    expect(lines.join('')).toBe(text.replaceAll(' ', ''));
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(width);
  });

  test('e60 — raw JSON and terminal overflow scans reject their negative twins', () => {
    expect(rawJson(frameOf(['{"tool":"read"}']))).toBe(true);
    expect(rawJson(frameOf(['read tool']))).toBe(false);
    expect(wordCut(frameOf(['x'.repeat(81)]))).toBe(true);
    expect(wordCut(frameOf(['x'.repeat(80)]))).toBe(false);
    expect(overwrites(frameOf(['above', 'pane'], { height: 1 }))).toBe(true);
    expect(overwrites(frameOf(['above', 'pane'], { height: 2 }))).toBe(false);
  });

  test('e60 — task row 81 allows words instead of spend beside every working star', () => {
    for (const mark of ['✢', '✳', '✶', '✻', '✽']) {
      expect(spinnerWithoutFacts(frameOf([`${mark} thinking`]))).toBe(true);
      expect(spinnerWithoutFacts(frameOf([`${mark} 6s`]))).toBe(true);
      expect(spinnerWithoutFacts(frameOf([`${mark} thinking 6s`]))).toBe(false);
      expect(spinnerWithoutFacts(frameOf([`${mark} $0.02 6s`]))).toBe(false);
    }
    const waiting = roomAt(62, '16').lines.map(lineText).filter((line) => SPINNER.test(line));
    expect(waiting.length).toBeGreaterThan(0);
    for (const line of waiting) {
      expect(line).toMatch(ELAPSED);
      expect(line).toMatch(SAID);
      expect(line).not.toMatch(/\$|tokens|ctx/u);
    }
    expect(widthsFor('L6')).toEqual([80]);
  });

  test('e60 — state marks carry their meaning without colour', () => {
    for (const ink of ['fail', 'ok', 'warn'] as const) {
      expect(colourOnly(frameOf([], { rows: [row('base', [c(ink, '...')])] }))).toBe(true);
      for (const text of [' ', 'failed', '1', '×', '▌', '⚑', '✳']) {
        expect(colourOnly(frameOf([], { rows: [row('base', [c(ink, text)])] })), text).toBe(false);
      }
    }
  });

  test('e60 — a nested closed border fails while single, adjacent and open borders pass (17.9 / §12)', () => {
    expect(boxInBox(frameOf(['┌────────┐', '│ ┌────┐ │', '│ └────┘ │', '└────────┘']))).toBe(true);
    expect(boxInBox(frameOf(['╭────────╮', '│ ╭────╮ │', '│ ╰────╯ │', '╰────────╯']))).toBe(true);
    expect(boxInBox(frameOf(['┌────────┐', '│ words  │', '└────────┘']))).toBe(false);
    expect(boxInBox(frameOf(['┌──┐ ┌──┐', '└──┘ └──┘']))).toBe(false);
    expect(boxInBox(frameOf(['┌────────┐', '└────────┘', '  ┌────┐', '  └────┘']))).toBe(false);
    expect(boxInBox(frameOf(['╭ words', '╰ words']))).toBe(false);
  });
});
