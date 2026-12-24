// The selected row's facts and inspector, using the client's existing question, plan, spend and named surfaces.
import { plural } from '../../core/words.js'; import { fillSaid, workerFill } from '../usage.js'; import type { TaskNode, WorkerNode } from '../tree.js';
import { answersOf } from '../card-model.js';
import { modelOf } from '../worker-model.js';
import { kOf, moneyOf, spanStart, spanWords, type Spend } from '../paint/units.js';
import { bold, c, p, unbold, widthOf, type Cell } from '../paint/model.js';
import { between, clipWords } from '../paint/lay.js';
import { bandCells } from '../paint/band.js';
import type { PlanItem } from '../../core/worker-plan.js';
import type { FrameInput } from './frame.js';
import type { Board, BoardKind, BoardRow } from './board-model.js';
import { boardIndex, landedWords } from './board-index.js';
import { clockDue, heldDue } from '../paint/living.js';
import { wrapRuns } from './wrap.js';
import { evidenceCells, evidenceSplit } from '../verification.js';
import { modelName } from './model-words.js';
import { boardAgentDisplay } from './board-cells.js';
import { markOf } from './cockpit-sidebar.js';
import { detailFacts, discloseDetails, inspectorHeading } from './board-details.js';
import { sectionsOf } from './board-lanes.js';

type Line = readonly Cell[];
export type InspectorShape = { readonly air: boolean; readonly full: boolean; readonly expanded?: boolean; readonly bodyRows?: number };
/** Only one row's immutable values cross into deferred presentation. */
export type InspectorTask = Pick<TaskNode, 'taskId' | 'startedAt' | 'endedAt' | 'paused' | 'inQueue'>;
export type InspectorInput = {
  readonly now: number;
  readonly agent: string;
  readonly identity: string;
  readonly context: string; /** Its share, or the count alone where the window is not known; '' where neither is. */
  readonly spend: Spend;
  readonly tokensSpent: TaskNode['tokensSpent'];
  readonly change: TaskNode['change'];
  readonly answers: readonly string[];
  readonly steps: readonly PlanItem[];
};
const PAD = 3;
const WIDE = 50;
const AIR_ROWS = 2;
const BOTH = 2;
const PEEK_PADDING = 5;
const KEY_GAP = 4;
const NARROW_GAP = 2;
const TITLE_FLOOR = 8;
const MINUTE_MS = 60_000;
const HOUR_MINUTES = 60;
const EMPTY: readonly never[] = [];
export const boardAgent = (f: FrameInput, w: WorkerNode | undefined): string =>
  f.fronts?.workers?.find((face) => face.id === w?.adapter)?.name.toLowerCase() ?? w?.adapter ?? '';
const minuteWords = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  return minutes < HOUR_MINUTES ? `${String(minutes)}m` : `${String(Math.floor(minutes / HOUR_MINUTES))}h ${String(minutes % HOUR_MINUTES)}m`;
};
/** Board typography uses whole minutes; only the glyph breathes between readings. */
export const boardClock = (from: number, now: number): string => {
  clockDue(from + (Math.max(0, Math.floor((now - from) / MINUTE_MS)) + 1) * MINUTE_MS);
  return minuteWords(now - from);
};
export const boardTime = (t: InspectorTask, now: number, o: { readonly landing: boolean }): string => {
  const from = o.landing ? t.inQueue : spanStart(t);
  return from === null ? spanWords(t, now, minuteWords) || '0m' : boardClock(from, now);
};
const identity = (f: FrameInput, w: WorkerNode | undefined): string => {
  const agent = boardAgentDisplay(boardAgent(f, w));
  const front = f.fronts?.fronts.find((face) => face.model === w?.model);
  const model = (front === undefined ? w?.model ?? '' : modelName(front)).toLowerCase();
  return [agent, model === agent ? '' : modelOf({ model, unnamed: w?.unnamed === true })].filter(Boolean).join(' ');
};
export const inspectorInput = (f: FrameInput, t: TaskNode, worker: WorkerNode | undefined): InspectorInput => ({
  now: f.live.now, agent: boardAgent(f, worker), identity: identity(f, worker),
  context: worker === undefined ? '' : fillSaid(workerFill(worker)),
  spend: { costUsd: t.costUsd, estimateUsd: t.estimateUsd, contextTokens: worker?.contextTokens ?? 0 },
  tokensSpent: t.tokensSpent, change: t.change, answers: f.question?.taskId === t.taskId ? answersOf(f.question) : EMPTY,
  steps: f.watched.plans?.[t.taskId]?.items ?? EMPTY,
});
/** Only the row or inspector actually drawn asks for the next minute. */
export const inspectorHead = (input: InspectorInput, t: InspectorTask, o: { readonly landing: boolean }): Pick<BoardRow, 'head' | 'headDue'> => {
  const { now, identity: agent } = input;
  const head = heldDue(() => {
    const span = t.startedAt === 0 && !o.landing ? '' : boardTime(t, now, o);
    return [c('t3', `#${t.taskId}${agent === '' ? '' : ` · ${agent}`}${span === '' ? '' : ` · ${span}`}`)];
  });
  return Number.isFinite(head.asked) ? { head: head.value, headDue: head.asked } : { head: head.value };
};
export const inspectorFacts = (input: InspectorInput): Pick<BoardRow, 'answers' | 'steps' | 'numbers' | 'facts'> => {
  const { change, context, spend, tokensSpent, answers, steps } = input;
  const facts = [
    ...(change === undefined ? [] : [{ label: 'Changes', value: `+${String(change.added)} −${String(change.removed)} in ${plural(change.files, 'file')}` }]),
    { label: 'Context', value: context },
    { label: 'Spent', value: moneyOf(spend) },
    // Its watch's own lifetime count (Dependable, part 15): unknown until a leg has spent.
    ...(tokensSpent === undefined ? [] : [{ label: 'Tokens', value: kOf(tokensSpent) }]),
  ].filter((fact) => fact.value !== '');
  // **The short line says one thing a number each** (walk 3, 2026-11-28: "context 2%  23k of 3M tokens" read as two counts
  // of one thing): the task's tokens are the expanded details' own row, by its label, never a bare number beside the context.
  const numbers = facts.filter((f) => f.label !== 'Tokens').map(({ label, value }) => [c('t3', label === 'Context' ? `context ${value}` : value)]);
  return { answers, steps, numbers: spaced(numbers, NARROW_GAP), facts };
};

const spaced = (groups: readonly Line[], gap: number): Line => groups.flatMap((group, i) => i === 0 ? group : [p(' '.repeat(gap)), ...group]);
/** Keep a key with its word, a step with its mark, and a number with its unit when wrapping. */
const packed = (groups: readonly Line[], w: number, gap: number): readonly Line[] => {
  const lines: Line[] = [];
  let line: Cell[] = [], used = 0;
  for (const group of groups) {
    const width = group.reduce((n, cell) => n + widthOf(cell.text), 0);
    if (used > 0 && used + gap + width > w) { lines.push(line); line = []; used = 0; }
    if (width > w) { lines.push(...wrapRuns(group, w)); continue; }
    line.push(...(used === 0 ? [] : [p(' '.repeat(gap))]), ...group);
    used += (used === 0 ? 0 : gap) + width;
  }
  if (line.length > 0) lines.push(line);
  return lines.length === 0 ? [[]] : lines;
};
const answerLines = (answers: readonly string[], w: number): readonly Line[] => {
  const groups = [...answers.map((text, i) => ({ key: String(i + 1), text })), { key: 't', text: 'your own words' }];
  if (w < WIDE) return groups.flatMap(({ key, text }) => wrapRuns([bold(c('t1', key)), p(' '), c('t2', text)], Math.max(1, w - PAD)));
  return packed(groups.map(({ key, text }) => [{ ...bold(c('t1', ` ${key} `)), surface: 'chip' }, p(' '), c('t2', text)]), w - PAD, PAD);
};
const STEP_MARKS: Readonly<Record<PlanItem['state'], Cell>> = { done: c('ok', '✓'), doing: markOf('working'), todo: c('t4', '○') };
const stepLines = (steps: readonly PlanItem[], w: number): readonly Line[] => packed(steps.map((step) => {
  return [STEP_MARKS[step.state], p(' '), c(step.state === 'todo' ? 't4' : 't2', step.text)];
}), w - PAD, PAD);

const KEY_WORDS: Readonly<Record<string, string>> = { m: 'merge', d: 'changes', r: 'try again', p: 'pause' };
const KEY_ORDER: Readonly<Partial<Record<BoardKind, readonly string[]>>> = {
  working: ['t', '␣', 'd', 'p'], failed: ['r', 't', 'd'], merge: ['m', 'd', '␣'], ready: ['m', 'd'],
  answer: ['␣', 'd'], asks: ['␣', 'd'], card: ['␣', 'd'], elsewhere: ['o'],
};
const keysOf = (r: BoardRow, w: number): readonly Line[] => {
  const labels = new Map(r.chips.map((chip) => [chip.key, chip.label === 'Report' ? 'report' : (chip.key === 'm' && r.redOnMerge === true ? 'merge again' : KEY_WORDS[chip.key]) ?? chip.label.toLowerCase()]));
  labels.set('␣', 'peek');
  if (r.kind === 'working' || r.kind === 'failed') labels.set('t', 'tell');
  if (r.kind === 'answer' || r.kind === 'asks' || r.kind === 'card' || r.kind === 'landing' && r.section !== 'done today') labels.set('d', 'changes');
  return packed((KEY_ORDER[r.kind] ?? ['d', '␣']).flatMap((key) => {
    const word = labels.get(key);
    return word === undefined ? [] : [[c('t2', key), p(' '), c('t4', word)]];
  }), w - PAD, w < WIDE ? NARROW_GAP : KEY_GAP);
};

type Content = { readonly actions: readonly Line[]; readonly numbers: readonly Line[]; readonly keys: readonly Line[] };
const contents = new WeakMap<BoardRow, { readonly width: number; readonly value: Content }>();
const contentOf = (r: BoardRow, w: number): Content => {
  const was = contents.get(r);
  if (was?.width === w) return was.value;
  const answers = r.answers ?? [];
  const actions = (answers.length > 0 ? answerLines(answers, w) : stepLines(r.steps ?? [], w)).filter((line) => line.length > 0);
  const numbers = packed((r.numbers ?? []).filter((cell) => cell.text.trim() !== '').map((cell) => [cell]), Math.max(1, w - PAD), NARROW_GAP).filter((line) => line.length > 0);
  const value = { actions, numbers, keys: keysOf(r, w) };
  contents.set(r, { width: w, value });
  return value;
};
export const inspectorRows = (r: BoardRow | undefined, w: number, shape: InspectorShape, b?: Board): number => {
  if (b !== undefined && (b.view?.marked?.length ?? 0) > 0) return batchLines(b, w, shape).length;
  if (r === undefined) return placeholder(w, shape, b).length;
  if (shape.expanded === true) return rowLines(r, w, shape).length;
  const content = contentOf(r, w);
  const parts = [content.actions, ...(shape.full ? [content.numbers] : []), content.keys];
  return (shape.air ? AIR_ROWS : 0) + 1 + bodyLines(r, w, shape).length
    + parts.reduce((n, lines) => n + lines.length + (shape.full && lines.length > 0 ? 1 : 0), 0);
};
const cache = new WeakMap<BoardRow, { readonly key: string; readonly lines: readonly Line[] }>();
const placeholders = new WeakMap<ReturnType<typeof boardIndex>, { readonly key: string; readonly lines: readonly Line[] }>();
const calmWords = (b: Board): string => {
  const index = boardIndex(b.rows);
  const working = (index.kinds.get('working') ?? 0) + (index.kinds.get('starting') ?? 0) + (index.kinds.get('planning') ?? 0);
  const last = index.landed.at(-1);
  const minutes = Math.max(0, Math.floor(((b.now ?? 0) - (last ?? 0)) / MINUTE_MS));
  if (last !== undefined) clockDue(last + (minutes + 1) * MINUTE_MS);
  return `${String(working)} working · ${landedWords(index)}${last === undefined ? '' : `, the last one ${String(minutes)} min ago`}`;
};
const placeholderLayout = (w: number, words: string, o: { readonly calm: boolean }): readonly Line[] => {
  const { calm } = o;
  const head = calm ? [p(' '), bold(c('ok', '✓')), p(' '), unbold(c('t1', 'Nothing needs you'))] : [p(' '.repeat(PAD)), unbold(c('t1', 'No tasks yet'))];
  const body = wrapRuns([c('t3', words)], Math.max(1, w - PAD));
  return [head, ...body.map((line) => [p(' '.repeat(PAD)), ...line])];
};
const noMatch = (b: Board | undefined): boolean => b?.view?.query !== undefined && b.rows.length === 0;
const allFolded = (b: Board | undefined): boolean =>
  b !== undefined && b.rows.length > 0 && sectionsOf(b).every((s) => s.folded || s.positions.length === 0);
/** With every lane folded no row is there to read: where the rows are. */
const laneHint = (w: number): readonly Line[] =>
  wrapRuns([c('t3', 'Open a lane heading to see its tasks.')], Math.max(1, w - PAD)).map((line) => [p(' '.repeat(PAD)), ...line]);
const placeholderNotice = (w: number, b: Board | undefined): readonly Line[] | undefined => {
  if (noMatch(b)) return [[p(' '.repeat(PAD)), c('t3', 'No matching tasks')]];
  // A folded lane may hold what needs you: only a calm board has its summary to say.
  return b !== undefined && allFolded(b) && boardIndex(b.all ?? b.rows).loud > 0 ? laneHint(w) : undefined;
};
const foldedHint = (w: number, b: Board | undefined): readonly Line[] => (allFolded(b) ? laneHint(w) : []);
const placeholder = (w: number, shape: InspectorShape, b?: Board): readonly Line[] => {
  const notice = placeholderNotice(w, b);
  if (notice !== undefined) return notice;
  const calm = b?.hasTasks === true;
  const words = calm ? calmWords(b) : 'Tell Briefy in the chat what to build; each task shows here.';
  const index = b === undefined ? undefined : boardIndex(b.rows);
  const hint = foldedHint(w, b);
  const key = `${String(w)}:${String(shape.air)}:${String(hint.length)}:${words}`;
  const was = index === undefined ? undefined : placeholders.get(index);
  if (was?.key === key) return was.lines;
  const lines = [...placeholderLayout(w, words, { calm }), ...hint];
  const value = shape.air ? [[], ...lines, []] : lines;
  if (index !== undefined) placeholders.set(index, { key, lines: value });
  return value;
};
const bodies = new WeakMap<BoardRow, { readonly width: number; readonly clipped: readonly Line[]; readonly wrapped: readonly Line[]; readonly evidence: readonly Line[] }>();
const bodyLines = (r: BoardRow, w: number, shape: InspectorShape): readonly Line[] => {
  let kept = bodies.get(r);
  if (kept?.width !== w) {
    const { said, evidence } = evidenceSplit(r.body), body = said.replace(/\s+/gu, ' '), width = Math.max(1, w - PAD);
    // Wrapped, each of its lines is laid by itself: a card's brief puts `Done when:`, `Limits:` and every item on its own
    // line (the owner, 2026-10-14), and laid as one run the details read it as one block (the first-time walk, 2026-11-28).
    kept = { width: w, clipped: [[c('prose', clipWords(body, Math.max(0, w - PAD)))]], wrapped: said.split('\n').map((line) => line.replace(/\s+/gu, ' ').trim()).filter((line) => line !== '').flatMap((line) => wrapRuns([c('prose', line)], width)), evidence: evidence.flatMap((line) => wrapRuns(evidenceCells(line), width)) };
    bodies.set(r, kept);
  }
  const bodyRows = shape.bodyRows ?? 1;
  return [...(bodyRows <= 1 ? kept.clipped : kept.wrapped.slice(0, bodyRows)), ...kept.evidence];
};
const rowLines = (r: BoardRow, w: number, shape: InspectorShape): readonly Line[] => {
  const line = (cells: Line): Line => [p(' '.repeat(PAD)), ...between(cells, 0, Math.max(0, w - PAD))];
  const { actions, numbers, keys } = contentOf(r, w);
  const meta = shape.expanded === true ? detailFacts([
    { label: 'Item', value: r.head.map((cell) => cell.text).join('') }, { label: 'State', value: r.word.text },
  ], w) : [];
  const metrics = shape.expanded === true && r.facts !== undefined ? detailFacts(r.facts, w) : numbers.map(line);
  return [
    ...(shape.air ? [[]] : []), ...inspectorHeading(r, w, shape), ...meta, ...bodyLines(r, w, shape).map(line),
    ...[actions.map(line), ...(shape.full ? [metrics] : []), keys.map(line)].flatMap((part) => part.length === 0 ? [] : [...(shape.full ? [[]] : []), ...part]),
    ...(shape.air ? [[]] : []),
  ];
};
const actionRows = new WeakMap<BoardRow, number>();
export const inspectorActionAt = (r: BoardRow): number => actionRows.get(r) ?? -1;
const lookKey = (b: Board): string => `${b.look?.theme ?? ''}:${b.look?.depth ?? ''}`;
const batchTitle = (count: number, ready: number): string =>
  `${String(count)} marked, ${ready === count ? count === BOTH ? 'both ready' : 'all ready' : `${String(ready)} ready`}`;
const batchHead = (marked: readonly string[], ready: number, w: number): Line => {
  const title = batchTitle(marked.length, ready);
  const ids = clipWords(marked.slice(0, w).map((key) => key.startsWith('#') ? key : `#${key}`).join(' · '), Math.max(0, w - PAD - Math.max(TITLE_FLOOR, widthOf(title)) - 1));
  const titleWidth = Math.max(0, w - PAD - widthOf(ids) - 1);
  return [p(' '), bold(c('accent', '■')), p(' '), bold(c('t1', clipWords(title, titleWidth))), p(' '.repeat(Math.max(1, w - PAD - Math.min(widthOf(title), titleWidth) - widthOf(ids)))), c('t3', ids)];
};
const batches = new WeakMap<readonly string[], { readonly rows: Board['rows']; readonly key: string; readonly lines: readonly Line[] }>();
const batchHints = (ready: number, count: number, w: number): readonly Line[] => {
  const merge = ready === 0 ? [] : [{ key: 'm', word: ready === BOTH && count === BOTH ? 'merge both' : `merge ${String(ready)}` }];
  const keys = [...merge, { key: 'x', word: 'unmark' }, { key: 'esc', word: 'clear marks' }];
  return packed(keys.map(({ key, word }) => [c('t2', key), p(' '), c('t4', word)]), Math.max(1, w - PAD), w < WIDE ? NARROW_GAP : KEY_GAP);
};
const batchLines = (b: Board, w: number, shape: InspectorShape): readonly Line[] => {
  const marked = b.view?.marked ?? [];
  const rows = b.all ?? b.rows;
  const key = `${String(w)}:${String(shape.air)}`;
  const was = batches.get(marked);
  if (was?.rows === rows && was.key === key) return was.lines;
  const index = boardIndex(rows);
  const ready = marked.reduce((n, key) => n + Number(rows[index.positions.get(key)?.pos ?? -1]?.kind === 'merge'), 0);
  // Only IDs that can fit the head are read; thousands of marks do not build a head thousands of cells long.
  const head = batchHead(marked, ready, w);
  const hints = batchHints(ready, marked.length, w);
  const lines = [...(shape.air ? [[]] : []), head, [], ...hints.map((line) => [p(' '.repeat(PAD)), ...line]), ...(shape.air ? [[]] : [])];
  batches.set(marked, { rows, key, lines });
  return lines;
};
const placeholderBands = new WeakMap<readonly Line[], { readonly look: string; readonly lines: readonly Line[] }>();
const heldBand = (lines: readonly Line[], b: Board, w: number): readonly Line[] => {
  const kept = placeholderBands.get(lines);
  if (kept?.look === lookKey(b)) return kept.lines;
  const value = lines.map((cells) => bandCells(cells, w, 'inspect', b.look));
  placeholderBands.set(lines, { look: lookKey(b), lines: value });
  return value;
};
export const inspectorLines = (r: BoardRow | undefined, w: number, shape: InspectorShape, b: Board): readonly Line[] => {
  if ((b.view?.marked?.length ?? 0) > 0) return heldBand(batchLines(b, w, shape), b, w);
  const key = `${String(w)}:${String(shape.air)}:${String(shape.full)}:${String(shape.expanded)}:${String(shape.bodyRows)}:${lookKey(b)}`;
  const was = r === undefined ? undefined : cache.get(r);
  if (was?.key === key) return was.lines;
  const band = (cells: Line): Line => bandCells(cells, w, 'inspect', b.look);
  if (r === undefined) return heldBand(placeholder(w, shape, b), b, w);
  const disclosure = discloseDetails(rowLines(r, w, shape), w, shape);
  const lines = disclosure.lines.map(band);
  actionRows.set(r, disclosure.at);
  cache.set(r, { key, lines });
  return lines;
};

/** Peek reuses the worker's held lines, clipping after its tail is selected. The foot remains outside the glass. */
export const peekLines = (r: BoardRow | undefined, b: Board, w: number, room: number): readonly Line[] => {
  const numbers = r === undefined ? [] : contentOf(r, w).numbers;
  const meta = r?.head.map((cell) => cell.text).join('').replace(/ · \d+(?:h \d+)?m$/u, '') ?? 'worker no longer available';
  const head = [p(' '.repeat(PAD)), bold(c('t1', clipWords(`${meta} · live`, Math.max(0, w - PAD))))];
  const available = Math.max(0, room - numbers.length - PEEK_PADDING);
  const output = b.output?.(Math.max(1, w - PAD), available) ?? [];
  const body = output.map((line) => [p(' '.repeat(PAD)), ...between(line, 0, Math.max(0, w - PAD))]);
  const lines = [[], head, [], ...body, ...Array.from({ length: Math.max(0, available - body.length) }, () => []), [], ...numbers.map((line) => [p(' '.repeat(PAD)), ...line]), []];
  return lines.slice(0, room).map((line) => bandCells(line, w, 'inspect', b.look));
};

type Hint = { readonly key: string; readonly word: string };
const modeFoot = (b: Board, w: number): readonly Hint[] | undefined => {
  if (b.view?.peek !== undefined) return [
    { key: '␣', word: 'close' }, { key: '⏎', word: w < WIDE ? 'open' : 'open the worker' }, { key: 't', word: 'tell' }, { key: 'esc', word: 'close' },
  ];
  if (b.view?.query !== undefined) return [
    { key: '', word: w < WIDE ? 'type' : 'type to narrow' }, { key: '↑↓', word: 'move' }, { key: '⏎', word: 'open' }, { key: 'esc', word: 'clear' },
  ];
  return undefined;
};
export const boardFoot = (b: Board, w: number): Line => {
  const groups = modeFoot(b, w) ?? (b.focused ? [
    { key: '↑↓', word: 'move' }, { key: '⏎', word: 'open' }, { key: '.', word: 'menu' },
    // Lane last, so a narrow board drops it first: the arrows already walk every row.
    ...(w < WIDE ? [] : [{ key: '/', word: 'filter' }, { key: 'x', word: 'mark' }]), { key: 'esc', word: 'back' }, ...(w < WIDE ? [] : [{ key: '⇧↑↓', word: 'lane' }]),
  ] : [{ key: 'tab', word: 'moves the keys here' }]);
  const gap = w < WIDE && b.view?.peek !== undefined ? 1 : w < WIDE ? NARROW_GAP : KEY_GAP;
  let used = 1;
  const fitted = groups.flatMap(({ key, word }, i) => {
    const width = widthOf(key === '' ? word : `${key} ${word}`) + (i === 0 ? 0 : gap);
    used += width;
    return used > w ? [] : [[...(key === '' ? [] : [c('t2', key), p(' ')]), c('t4', word)]];
  });
  return [p(' '), ...spaced(fitted, gap)];
};
