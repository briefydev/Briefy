// The usage card's first screen: the model you are on, then one bar a row for its context, each of its plan's windows and
// the last 24 hours' money. A reading nobody gave is said in the bar's place, never drawn as an empty bar.
import { QUOTA } from '../../core/budgets.js';
import { plural } from '../../core/words.js';
import { openLimits, WHOLE, type HeardLimit, type Limit, type Meter } from '../../core/meter.js';
import { limitsDue, unmeasured, type Payment, type Unmeasured } from '../usage-readings.js';
import { ageDue } from '../paint/living.js';
import { bold, c, p, type Cell } from '../paint/model.js';
import { cellsWide, clipWords } from '../paint/lay.js';
import { usd } from '../paint/units.js';
import { asOfWords, levelOf, limitName, resetWords, sharePercent, type Fill, type Level } from '../usage.js';
import type { WorkerNode } from '../tree.js';
import { modelOf } from '../worker-model.js';
import { liveWorkers, wordFor } from './crew.js';
import { crewCounts } from './sidebar-crew.js';
import type { FrameInput } from './frame.js';

type Rows = readonly (readonly Cell[])[];

/** One reading: `used` from 0 to 100, or in `said` why there is none; at its right its count or its reset. */
export type Reading = { readonly name: string; readonly used: number | null; readonly said?: string; readonly level?: Level; readonly right?: string; readonly note?: string };

const NAME = 11;
const BAR = { most: 24, least: 6 };
const PERCENT = 5;
const GAP = 1;
export const NOT_REPORTED = 'not reported';

const wide = (text: string): number => cellsWide([p(text)]);
const spread = (left: readonly Cell[], right: string, width: number): readonly Cell[] =>
  right === '' ? left : [...left, p(' '.repeat(Math.max(1, width - cellsWide(left) - wide(right)))), c('t3', right)];
export const inkOf = (level: Level): 't1' | 'warn' | 'fail' => (level === 'ok' ? 't1' : level);

export const barOf = (used: number, cells: number): readonly Cell[] => {
  const lit = Math.max(0, Math.min(cells, Math.round((used / WHOLE) * cells))), level = levelOf(used);
  return [c(level === 'ok' ? 'accent' : level, '━'.repeat(lit)), c('track', '━'.repeat(cells - lit))].filter((x) => x.text !== '');
};

/** What every row shares, so the bars stand in one column: the names' width, the bar's, and whether the right side fits beside it. */
type Shape = { readonly width: number; readonly name: number; readonly bar: number; readonly beside: boolean };
const shapeOf = (rows: readonly Reading[], width: number): Shape => {
  const name = Math.min(width, Math.max(NAME, ...rows.map((r) => wide(r.name) + GAP)));
  const right = Math.max(0, ...rows.map((r) => (r.right === undefined ? 0 : wide(r.right) + GAP)));
  const room = width - name - PERCENT - GAP;
  const beside = room - right >= BAR.least;
  const bar = Math.min(BAR.most, beside ? room - right : room);
  return { width, name, bar: bar < BAR.least ? 0 : bar, beside };
};

const measured = (r: Reading, s: Shape): readonly Cell[] => {
  if (r.used === null) return [c(r.level === undefined || r.level === 'ok' ? 't3' : r.level, r.said ?? '')];
  return [...barOf(r.used, s.bar), bold(c(inkOf(levelOf(r.used)), sharePercent(r.used).padStart(PERCENT + GAP)))];
};

const readingRows = (r: Reading, s: Shape): Rows => {
  const name = c('t2', r.name.padEnd(s.name));
  const value = measured(r, s), right = r.right ?? '';
  const onOne = cellsWide([name, ...value]) <= s.width;
  const left: Rows = onOne ? [[name, ...value]] : [[c('t2', r.name)], value];
  const last = left.at(-1) ?? [];
  const fits = s.beside && cellsWide(last) + GAP + wide(right) <= s.width;
  const drawn: Rows = fits ? [...left.slice(0, -1), spread(last, right, s.width)] : [...left, ...(right === '' ? [] : [spread([], right, s.width)])];
  return r.note === undefined ? drawn : [...drawn, spread([], r.note, s.width)];
};

/** When a plan's reading was taken, once it is old enough to mislead. */
const ageNote = (at: number | undefined, now: number): Pick<Reading, 'note'> => {
  if (at === undefined) return { note: 'time not reported' };
  if (now - at >= QUOTA.oldReadingMs) return { note: asOfWords(at, now).replace('As of', 'as of') };
  ageDue(at + QUOTA.oldReadingMs);
  return {};
};

export const contextReading = (fill: Fill): Reading => {
  if (fill.share !== null) return { name: 'Context', used: fill.share * WHOLE, right: `${fill.used} of ${fill.window}` };
  return { name: 'Context', used: null, said: NOT_REPORTED, ...(fill.used === '' ? {} : { right: `${fill.used} tokens` }) };
};

const windowName = (l: Limit): string => l.name ?? limitName(l.minutes).replace(' limit', '');
/** A window past its reset holds no share any more, and one the CLI only spoke of in words never had one. */
const STATES: Readonly<Record<HeardLimit['status'], Pick<Reading, 'said' | 'level'>>> = { allowed: { said: NOT_REPORTED }, allowed_warning: { said: 'close to the limit', level: 'warn' }, rejected: { said: 'limit reached', level: 'fail' } };
const spoken = (u: Unmeasured, now: number): Reading => ({ name: u.name, used: null, ...STATES[u.status], ...(u.resets === null ? {} : { right: resetWords(u.resets, now) }), ...ageNote(u.at, now) });

/** The plan's windows, each as last reported; one row that says so where none was. */
/** With no window read, the row is named by what pays: a plan's, or usage where that is not known. */
export const planReadings = (meter: Meter | undefined, heard: readonly HeardLimit[], now: number, payment: Payment): readonly Reading[] => {
  if (meter !== undefined) limitsDue(meter, now);
  const open = new Set(meter === undefined ? [] : openLimits(meter, now));
  const words = unmeasured(meter, heard, now);
  const shares = (meter?.limits ?? []).flatMap((l): readonly Reading[] => {
    if (open.has(l)) return [{ name: windowName(l), used: l.used, right: resetWords(l.resets, now), ...ageNote(l.at ?? meter?.limitsAt, now) }];
    return words.some((u) => u.name === windowName(l)) ? [] : [{ name: windowName(l), used: null, said: NOT_REPORTED }];
  });
  const all = [...shares, ...words.map((u) => spoken(u, now))];
  return all.length === 0 ? [{ name: payment === 'plan' ? 'Plan' : 'Usage', used: null, said: NOT_REPORTED }] : all;
};

/** The last 24 hours' billed money against its ceiling; nothing beside the name until the first answer is in. */
export const dayReading = (day: FrameInput['extra']['day']): Reading => {
  if (day === undefined) return { name: 'Last 24h', used: null };
  const spent = day?.spentUsd ?? null;
  if (day === null || spent === null) return { name: 'Last 24h', used: null, said: NOT_REPORTED };
  return { name: 'Last 24h', used: (spent / day.ceilingUsd) * WHOLE, right: `${usd(spent)} of ${usd(day.ceilingUsd)}` };
};

/** A worker's model in its CLI's own words where it gave some. */
export const workerName = (w: WorkerNode): string => w.meter?.label ?? (w.model === '' ? w.adapter : modelOf(w));

export type Title = { readonly model: string; readonly paid: string; readonly task: string };
export const titleRow = (t: Title, width: number): readonly Cell[] => {
  const name = clipWords(t.model, width), paid = t.paid === '' ? '' : ` · ${t.paid}`;
  const left = [bold(c('t1', name)), ...(wide(name) + wide(paid) > width ? [] : [c('t3', paid)])];
  return cellsWide(left) + GAP + wide(t.task) > width ? left : spread(left, t.task, width);
};

/** The workers the sidebar counts as working: not a CLI at rest in its tab, nor one that waits for you. */
export const runningWorkers = (f: FrameInput): readonly WorkerNode[] => liveWorkers(f).filter((w) => crewCounts([wordFor(f, w)]).working > 0);

/** The whole card: its title, its readings in one shape, and how many workers run. */
export const nowRows = (f: FrameInput, o: { readonly title: Title; readonly readings: readonly Reading[]; readonly width: number }): Rows => {
  const shape = shapeOf(o.readings, o.width), running = runningWorkers(f).length;
  return [titleRow(o.title, o.width), ...o.readings.flatMap((r) => readingRows(r, shape)), [c('t3', running === 0 ? 'No workers running' : `${plural(running, 'worker')} running`)]];
};
