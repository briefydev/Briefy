// Task Checks is a pane renderer, independent of the /checks repository declaration dialog.
// Like a check list and its log, the selected verdict stays beside its evidence; no frame performs IO.
import { stripVTControlCharacters } from 'node:util';
import { taskParams } from '../../core/rpc.js';
import { graphemes } from '../../engine/grid.js';
import type { Look } from '../caps.js';
import { clipWords, takeCells } from '../paint/lay.js';
import { c, widthOf, type Cell, type Ink, type Surface } from '../paint/model.js';
import { surfaceSheen } from '../paint/paint.js';
import { CHECK_MARK, checkStatus, redMergeOf, type CheckStatus, type Verification, type VerifiedCheck } from '../verification.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';
import { wrapRuns } from './wrap.js';
import { redSaid } from '../proved.js';

export type ChecksPane = {
  readonly taskId: string;
  readonly verification?: Verification;
  readonly selected?: number;
  /** Only a SHA recorded for this verification, never the branch's current tip or its base. */
  readonly sha?: string;
};

const BODY = 3;
const GAP = 4;
const GLYPH_AT = 1;
const BLANK_PADDING = 2;
const MIN_INSPECTOR = 3;
const SHORT_WORDS = 18;
const MARK = CHECK_MARK;
const INK: Readonly<Record<CheckStatus, Ink>> = { ok: 'ok', noted: 'warn', fail: 'fail', 'not run': 't4' };
const FOOT = [['↑↓', 'check'], ['[ ]', 'tabs'], ['esc', 'back']] as const;

const clean = (text: string): string => stripVTControlCharacters(text).replace(/\r/gu, '').replace(/\t/gu, '    ');
const regular = (ink: Ink, text: string): Cell => ({ ...c(ink, text), paint: { bold: false } });

const keyRows = (pairs: readonly (readonly [string, string])[], width: number): readonly (readonly Cell[])[] => {
  const rows: Cell[][] = [[]];
  let used = 0;
  for (const [key, word] of pairs) {
    const size = widthOf(`${key} ${word}`);
    if (used > 0 && used + GAP + size > width) { rows.push([]); used = 0; }
    const row = rows.at(-1);
    if (row === undefined) continue;
    if (used > 0) { row.push(regular('t4', ' '.repeat(GAP))); used += GAP; }
    row.push(regular('t2', key), regular('t4', ` ${word}`));
    used += size;
  }
  return rows;
};

type Draw = {
  readonly put: (x: number, y: number, cells: readonly Cell[]) => void;
  readonly band: (y: number, height: number, surface: 'pick' | 'inspect') => void;
};

/** All positions are relative to the supplied interior. The pen keeps the sheen under letters as well as spaces. */
const drawIn = (canvas: Canvas, rect: Rect, look: Look): Draw => {
  const bands = new Map<number, { readonly surface: Surface; readonly shades: readonly string[] }>();
  return {
    band: (y, height, surface) => {
      const shades = surfaceSheen(surface, rect.w, look);
      for (let at = y; at < Math.min(rect.h, y + height); at += 1) {
        bands.set(at, { surface, shades });
        for (let x = 0; x < rect.w; x += 1) {
          const bg = shades[x];
          canvas.glyph(rect.x + x, rect.y + at, { text: ' ', ink: 't3', surface, ...(bg === undefined ? {} : { paint: { bg } }) });
        }
      }
    },
    put: (x, y, cells) => {
      if (y < 0 || y >= rect.h) return;
      const band = bands.get(y);
      let col = x;
      for (const cell of cells) {
        for (const text of graphemes(takeCells(cell.text, Math.max(0, rect.w - 1 - col)))) {
          const bg = band?.shades[col];
          canvas.glyph(rect.x + col, rect.y + y, { ink: cell.ink, text, surface: band?.surface ?? 'none', paint: { ...cell.paint, ...(bg === undefined ? {} : { bg }) } });
          col += widthOf(text);
        }
      }
    },
  };
};

/** Default to the first real failure; stale selections clamp after a new verdict replaces the list. */
export const selectedCheck = (v: Pick<ChecksPane, 'verification' | 'selected'>): number => {
  const checks = v.verification?.verdict?.checks ?? [];
  if (v.selected !== undefined) return Math.max(0, Math.min(checks.length - 1, v.selected));
  return Math.max(0, checks.findIndex((check) => checkStatus(check) === 'fail'));
};

const shortEvidence = (check: VerifiedCheck): string =>
  clean(check.evidence).split('\n').find((line) => line.trim() !== '')?.trim() ?? '';

const checkRow = (draw: Draw, check: VerifiedCheck, at: { readonly y: number; readonly width: number; readonly selected: boolean }): void => {
  if (at.selected) draw.band(at.y, 1, 'pick');
  const status = checkStatus(check);
  const room = Math.max(0, at.width - BODY - 1);
  const detail = clipWords(shortEvidence(check), Math.min(SHORT_WORDS, Math.floor(room / BLANK_PADDING)));
  const name = takeCells(clean(check.name).replace(/\n/gu, ' '), Math.max(0, room - widthOf(detail) - BLANK_PADDING));
  draw.put(GLYPH_AT, at.y, [{ ...c(INK[status], MARK[status]), paint: { bold: at.selected } }]);
  draw.put(BODY, at.y, [{ ...c('t1', name), paint: { bold: at.selected } }]);
  draw.put(at.width - 1 - widthOf(detail), at.y, [regular(status === 'not run' ? 't4' : 't3', detail)]);
};

const evidenceRows = (check: VerifiedCheck, width: number): readonly (readonly Cell[])[] => {
  const lines = clean(check.evidence).trim().split('\n');
  if (lines.length === 1 && lines[0] === '') return [[regular('t3', 'no evidence recorded')]];
  return lines.flatMap((line) => wrapRuns([regular(/^\s*(?:[✗✕✖]|FAIL\b|Error:)/u.test(line) ? 'fail' : 't3', line)], width));
};

const inspector = (draw: Draw, check: VerifiedCheck, box: { readonly y: number; readonly h: number; readonly w: number }): void => {
  if (box.h < MIN_INSPECTOR) return;
  const all = evidenceRows(check, Math.max(1, box.w - BODY - 1)), lines = all.slice(-(box.h - BLANK_PADDING));
  draw.band(box.y, lines.length + BLANK_PADDING, 'inspect');
  // The end is kept, where a failure is said. What is above it is counted in the blank row, which costs no line of it.
  if (lines.length < all.length) draw.put(BODY, box.y, [regular('t4', `↑ ${String(all.length - lines.length)} more · enlarge window`)]);
  draw.put(GLYPH_AT, box.y + 1, [regular(INK[checkStatus(check)], MARK[checkStatus(check)])]);
  lines.forEach((line, i) => { draw.put(BODY, box.y + 1 + i, line); });
};

const resultOf = (verdict: NonNullable<Verification['verdict']>): string => {
  const failed = verdict.checks.find((check) => checkStatus(check) === 'fail');
  if (failed !== undefined) return `failed at ${clean(failed.name)}`;
  if (!verdict.passed) return 'failed';
  return verdict.ungated === true || verdict.checks.length === 0 ? 'no project check ran' : 'passed';
};

const contextOf = (v: ChecksPane): string => {
  const verdict = v.verification?.verdict;
  const unavailable = v.verification?.error === undefined ? '' : `checks unavailable · ${v.verification.error}`;
  const red = redMergeOf(v.verification);
  const merged = red === null ? '' : clean(redSaid(red));
  const own = verdict === undefined || verdict === null ? '' : `${resultOf(verdict)}${red === null ? '' : ' on its branch'}${v.sha === undefined ? '' : ` · on ${v.sha}`}`;
  return [merged, own, unavailable].filter((part) => part !== '').join(' · ') || 'no verification recorded';
};

const validRect = (canvas: Canvas, rect: Rect): boolean =>
  [rect.x, rect.y, rect.w, rect.h].every((n) => Number.isSafeInteger(n) && n >= 0) && rect.x + rect.w <= canvas.cols && rect.y + rect.h <= canvas.rows;

const validateTask = (v: ChecksPane): void => {
  if (!taskParams.safeParse(v).success) throw new TypeError('Checks needs a taskId');
  if (v.sha !== undefined && !/^[a-f0-9]{7,40}$/iu.test(v.sha)) throw new TypeError('Checks needs a recorded SHA');
  const taskId = v.verification?.verdict?.taskId ?? v.taskId;
  if (taskId !== v.taskId) throw new TypeError('Checks evidence belongs to another task');
};

const validate = (canvas: Canvas, rect: Rect, v: ChecksPane): void => {
  validateTask(v);
  if (v.selected !== undefined && !Number.isSafeInteger(v.selected)) throw new TypeError('Checks selection must be an integer');
  if (!validRect(canvas, rect)) throw new RangeError('Checks needs an interior rect inside the canvas');
};

const headOf = (v: ChecksPane): string => {
  const count = v.verification?.seqs.length ?? 0;
  if (count === 0) return `#${v.taskId} · checks`;
  const runs = v.verification?.loaded === true ? `run ${String(count)} of ${String(count)}` : `${String(count)} recorded runs`;
  return `#${v.taskId} · ${runs}`;
};

const drawChecks = (draw: Draw, v: ChecksPane, bounds: { readonly top: number; readonly keysAt: number; readonly width: number }): void => {
  const { top, keysAt, width } = bounds;
  const checks = v.verification?.verdict?.checks ?? [];
  if (checks.length === 0) {
    if (top < keysAt) draw.put(GLYPH_AT, top, [regular('t3', 'no checks recorded')]);
    return;
  }
  const slots = Math.max(0, keysAt - top - MIN_INSPECTOR - 1);
  const at = selectedCheck(v);
  const start = Math.max(0, at - slots + 1);
  const shown = checks.slice(start, start + slots);
  shown.forEach((check, i) => { checkRow(draw, check, { y: top + i, width, selected: start + i === at }); });
  const check = checks[at];
  const y = top + shown.length + 1;
  if (check !== undefined) inspector(draw, check, { y, h: keysAt - y, w: width });
};

/** Task 4's screen: only this interior changes. The second wave owns the tabs and key routing. */
export const checksPane = (canvas: Canvas, rect: Rect, v: ChecksPane, look: Look): void => {
  validate(canvas, rect, v);
  if (rect.w === 0 || rect.h === 0) return;
  canvas.ground(rect, 'none');
  // Clear yesterday's evidence as well as its ground when a caller reuses the canvas.
  for (let y = 0; y < rect.h; y += 1) canvas.put(rect.x, rect.y + y, [regular('t3', ' '.repeat(rect.w))], rect.w);
  const draw = drawIn(canvas, rect, look);
  const width = Math.max(1, rect.w - BLANK_PADDING);
  const foot = keyRows(FOOT, width);
  const footAt = Math.max(0, rect.h - foot.length);
  const keysAt = Math.max(0, footAt - 1);
  foot.forEach((line, i) => { draw.put(GLYPH_AT, footAt + i, line); });
  // The head stands in the column every row under it starts at: it sat one column out, against the pane's border.
  draw.put(GLYPH_AT, 0, [regular('t1', headOf(v))]);
  const context = wrapRuns([regular('t3', contextOf(v))], width);
  context.slice(0, Math.max(0, keysAt - 1)).forEach((line, i) => { draw.put(GLYPH_AT, 1 + i, line); });
  drawChecks(draw, v, { top: context.length + BLANK_PADDING, keysAt, width: rect.w });
};
