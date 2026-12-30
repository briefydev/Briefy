// The usage card: a few rows of what is used now (`usage-now.ts`), and the diagnostics on a page of their own.
import { openLimits, WHOLE, type HeardLimit, type Limit, type Meter } from '../../core/meter.js';
import { allowanceFor, chatHeard, hasPlan, latestReadings, limitsDue, nativeConnection, sourceWords, withHeard, workerPayment, type Payment } from '../usage-readings.js';
import { kOf, usd } from '../paint/units.js';
import { bold, c, p, type Cell } from '../paint/model.js';
import { clipWords, cellsWide } from '../paint/lay.js';
import { asOfWords, cacheWords, lengthSince, lengthWords, levelOf, limitName, limitUsed, resetWords, workerFill, type Level } from '../usage.js';
import { lastWorkerOf, type WorkerNode } from '../tree.js';
import type { FrameInput } from './frame.js';
import type { FrontListResult } from '../../core/rpc.js';
import type { Modal } from './cockpit.js';
import { faceSaid, paidOn } from './worker-name.js';
import { keyPaid, loginOf } from './model-words.js';
import type { Key } from './dialog.js';
import { GLASS_SIDE } from './glass.js';
import { telemetryRows } from './usage-facts.js';
import { contextReading, dayReading, NOT_REPORTED, nowRows, planReadings, titleRow, workerName, type Reading, type Title } from './usage-now.js';
import { chatRows } from './usage-chat.js';
import { workersRows } from './usage-workers.js';
import { wrapRuns } from './wrap.js';

const SIDES = 2;
/** The widest the card's words run, and the fewest: the drawn card is this and its glass. */
const WIDEST = 62;
const NARROWEST = 28;
/** Where a fact's value starts on the rows under the hairline: `Cache      warm …`. */
const FACT_COLUMN = 11;
const TRACE_CELLS = 24;
const SMALL_COUNT = 1000;

type Rows = readonly (readonly Cell[])[];

/** A row with its label at the left and its value flush right, `width` wide. */
const spread = (label: readonly Cell[], value: readonly Cell[], width: number): readonly Cell[] => [...label, p(' '.repeat(Math.max(1, width - cellsWide(label) - cellsWide(value)))), ...value];

/** A share's ink by how full it is: the strong step while there is room, then the warn and fail inks. */
const inkOf = (level: Level, quiet: 't1' | 't2'): 't1' | 't2' | 'warn' | 'fail' => (level === 'ok' ? quiet : level);

/** A continuous meter line: the used part wears the level's ink, the rest the track. */
const capsule = (share: number, width: number, level: Level): readonly Cell[] => {
  const lit = Math.max(0, Math.min(width, Math.round(share * width)));
  return Array.from({ length: width }, (_, i) => c(i < lit ? (level === 'ok' ? 'accent' : level) : 'track', '━'));
};

/** Stack the value when a narrow pane cannot hold both. Never cut off a reset or a number. */
const paired = (name: string, value: string, width: number, level: Level = 'ok'): Rows =>
  cellsWide([p(name), p(value)]) + 1 <= width
    ? [spread([c('t2', name)], [c(inkOf(level, 't1'), value)], width)]
    : [[c('t2', name)], [c(inkOf(level, 't1'), value)]];

const reportedAt = (at: number | undefined, now: number): string =>
  at === undefined ? 'Report time unknown' : asOfWords(at, now);

const limitRows = (l: Limit, now: number, width: number, readingAt: number | undefined): Rows => [
  ...paired(l.name ?? limitName(l.minutes).replace(' limit', ''), limitUsed(l), width, levelOf(l.used)),
  capsule(l.used / WHOLE, Math.min(TRACE_CELLS, width), levelOf(l.used)),
  [c('t2', resetWords(l.resets, now).replace('resets ', 'Resets '))],
  ...(l.at !== undefined && reportedAt(l.at, now) !== reportedAt(readingAt, now) ? [[c('t3', reportedAt(l.at, now))]] : []),
];

const heading = (text: string): readonly Cell[] => [bold(c('t1', text))];

/** A fact under the hairline: its name quiet, its value from one column. */
const fact = (name: string, value: readonly Cell[]): readonly Cell[] => [c('t3', name.padEnd(FACT_COLUMN)), ...value];

/** What the card is about: the task the bar was on when you pressed (null: the chat's own model), and its worker. */
type About = { readonly taskId: string | null; readonly w: WorkerNode | null };

const NO_LIMITS: Pick<Meter, 'limits'> = { limits: [] };
const missingUsage = (meter: Meter | undefined, now: number): string => {
  if (meter?.limits.some((limit) => limit.resets <= now) === true) return 'Reset passed. Waiting for a new report.';
  return meter?.allowanceState === 'awaiting' ? 'Waiting for the first usage report' : 'Unknown: this connection has not reported usage';
};

/** A connection's reported windows, and when they were read. */
const planRows = (meter: Meter, now: number, width: number): Rows => {
  const waits = meter.limits.some((l) => l.resets <= now);
  return [...openLimits(meter, now).flatMap((l) => limitRows(l, now, width, meter.limitsAt)), ...(waits ? [[c('t3', 'Some limits are waiting for a new report')]] : []), [c('t3', reportedAt(meter.limitsAt, now))]];
};

/** How long it has run and what it changed, off the task's clock and the diff its pane already holds. */
const sessionRow = (f: FrameInput, taskId: string | null): readonly Cell[] | null => {
  const task = taskId === null ? undefined : f.live.tree.tasks[taskId];
  if (task === undefined) return null;
  const files = f.extra.diff?.taskId === taskId ? (f.extra.diff.files ?? []) : [];
  const added = files.reduce((n, file) => n + file.added, 0);
  const removed = files.reduce((n, file) => n + file.removed, 0);
  const changed = files.length === 0 ? [] : [c('t4', ' · '), c('ok', `+${String(added)}`), p(' '), c('fail', `−${String(removed)}`), c('t3', ' lines')];
  return fact('Session', [c('t2', task.endedAt === null ? lengthSince(task.startedAt, f.live.now) : lengthWords(task.endedAt - task.startedAt)), ...changed]);
};

/** The facts under the hairline, each where it is known. */
const factRows = (f: FrameInput, a: About): Rows => {
  const cache = a.w?.meter?.cache;
  const session = sessionRow(f, a.taskId);
  return [...(cache === undefined ? [] : [fact('Cache', [c('t2', cacheWords(cache, f.live.now))])]), ...(session === null ? [] : [session])];
};

/** The chat's row in the list: the one it runs on now. A switch says so before the list is read again. */
const chatFront = (f: FrameInput): FrontListResult['fronts'][number] | undefined => {
  const rows = f.fronts?.fronts ?? [];
  return rows.find((x) => x.id === f.conversation.screen.candidate) ?? rows.find((x) => x.selected);
};

/** Why another connection has no window to show, in the words the card's own rows use. */
const unread = (meter: Meter, now: number): string => {
  if (meter.limits.some((limit) => limit.resets <= now)) return 'reset passed';
  return meter.allowanceState === 'awaiting' ? 'no report yet' : NOT_REPORTED;
};

/** Latest provider observations, with the task they came from. These are never added together. A connection with none is
 *  one row, once, however many workers run on it, and none where the chat has said it of its own. */
const plansSeen = (f: FrameInput, about: About, width: number): Rows => {
  const seen = latestReadings(f.live.tree), now = f.live.now;
  if (seen.length === 0) return [[c('t3', 'No reports from workers yet')]];
  const own = missingRows(f, about).length > 0 ? chatFront(f)?.allowanceAdapter : undefined, said = new Set<string>();
  return seen.flatMap(({ worker, meter }): Rows => {
    limitsDue(meter, now);
    const name = faceSaid(f, worker);
    if (openLimits(meter, now).length > 0) return [[c('t2', clipWords(name, width))], [c('t3', `Reported by task #${worker.taskId}`)], ...planRows(meter, now, width)];
    if (said.has(name) || worker.adapter === own) return [];
    said.add(name);
    return [spread([c('t2', clipWords(name, width))], [c('t3', unread(meter, now))], width)];
  });
};
const keysBilled = (f: FrameInput, width: number): Rows =>
  (f.fronts?.keys ?? []).filter((k) => k.state !== 'none').flatMap((k) => paired(k.name, k.state === 'off' ? 'off' : k.spentUsd === undefined ? 'Spend not reported' : `≈${usd(k.spentUsd)} this month in Briefy`, width));

/** The session identity stays visible even when two workers run the same model. */
const identityRows = (f: FrameInput, a: About): Rows => {
  if (a.taskId === null) return [];
  const face = f.fronts?.workers?.find((x) => x.id === a.w?.adapter);
  return [[c('t3', `Task #${a.taskId} · ${face?.name ?? a.w?.adapter ?? 'session unavailable'}${a.w?.effort ? ` · ${a.w.effort} effort` : ''}`)]];
};

/** The button a used-up window offers, filled with the accent across whole cells: the switch; another agent may still share this account limit. */
const MOVE = ' ⏎ Choose another agent ';
const moveButton: readonly Cell[] = [{ ...bold(c('onaccent', ` ${MOVE} `)), surface: 'spot' }];
const usedUp = (meter: Meter | undefined, now: number): boolean => {
  if (meter === undefined) return false;
  limitsDue(meter, now);
  return openLimits(meter, now).some((l) => l.used >= WHOLE);
};

/** What pays: for the chat, its row by the sign-in of the CLI it runs on, as the reader reads it (`keyPaid`); a sign-in
 *  that does not say how it pays is unknown, never a plan. */
const paymentOf = (f: FrameInput, a: About): Payment => {
  if (a.taskId !== null) return a.w === null ? 'unknown' : workerPayment(a.w);
  const front = chatFront(f), fronts = f.fronts?.fronts ?? [];
  if (front === undefined) return 'unknown';
  if (keyPaid(front, fronts)) return 'api';
  const login = loginOf(front, fronts);
  return front.quota === 'plan' && login !== undefined && login.billing !== 'plan' ? 'unknown' : front.quota;
};

const allowanceOf = (f: FrameInput, a: About): Meter | undefined => {
  const front = chatFront(f);
  const adapter = a.taskId === null ? front?.allowanceAdapter : undefined;
  return withHeard(allowanceFor(f.live.tree, a.w, adapter, nativeSelected(f, a) ? f.fronts?.nativeUsage : undefined), heardOf(f, a));
};
/** What the chat's CLI said of its plan: the chat's card alone shows it. */
const heardOf = (f: FrameInput, a: About): readonly HeardLimit[] => (a.taskId === null ? chatHeard(f.fronts, f.conversation.screen.candidate) : []);

const nativeSelected = (f: FrameInput, about: About): boolean =>
  (about.taskId === null || about.w !== null) && nativeConnection(about.w, f.conversation.screen.candidate);

/** Recorded native activity belongs only to that connection's Details page. */
const nativeWeeklyRows = (f: FrameInput, about: About, width: number): Rows => {
  if (!nativeSelected(f, about)) return [];
  const use = f.fronts?.nativeUsage;
  if (use === undefined || use === null) return [];
  const count = (n: number): string => n < SMALL_COUNT ? String(n) : kOf(n);
  return [heading('Recorded in Briefy · Codex'), [c('t3', use.weekReset === null ? 'Last 7 days' : 'Current account week')],
    ...paired('Input', `${count(use.input)} tokens`, width), ...paired('Output', `${count(use.output)} tokens`, width),
    ...(use.stopAt === null ? [] : paired('Stop new turns at', `${String(use.stopAt)}% weekly usage`, width)),
    [c('t3', 'These totals do not show how much of your plan is left.')]];
};

/** Why a plan has no reading to show: not asked yet, never said, or its reset has passed. */
const missingRows = (f: FrameInput, a: About): Rows => {
  const meter = allowanceOf(f, a);
  return hasPlan(paymentOf(f, a)) && openLimits(meter ?? NO_LIMITS, f.live.now).length === 0 ? [[c('t3', missingUsage(meter, f.live.now))]] : [];
};

const detailsRows = (f: FrameInput, about: About, width: number): Rows => {
  const facts = [...telemetryRows(f, about), ...factRows(f, about)];
  const accounts = about.taskId === null ? [heading('Account reports in Briefy'), ...plansSeen(f, about, width), ...keysBilled(f, width)] : [];
  return [...(facts.length === 0 ? [[c('t3', 'No detailed readings yet')]] : facts),
    ...missingRows(f, about), [c('t3', sourceWords(allowanceOf(f, about), f.live.now))],
    ...nativeWeeklyRows(f, about, width), ...accounts,
    [c('t3', 'Older messages may be summarised as the chat grows.')],
    [c('t3', 'Cost estimates are not subscription charges.')]];
};

/** Keyboard and pointer actions follow the same current account state. */
export const usageSwitchAllowed = (f: FrameInput): boolean => {
  const taskId = f.ui.usage?.taskId;
  if (typeof taskId !== 'string' || f.ui.usage?.page === 'workers' || f.ui.usage?.page === 'chat') return false;
  const worker = lastWorkerOf(f.live.tree, taskId);
  if (worker === null) return false;
  return f.ui.usage?.page === 'details' || usedUp(allowanceOf(f, { taskId, w: worker }), f.live.now);
};

/** The model the card is about, what pays for it, and the task it runs. */
const titleOf = (f: FrameInput, a: About): Title => {
  if (a.taskId === null) return { model: f.status.model, paid: chatFront(f)?.paid ?? '', task: '' };
  return a.w === null ? { model: `#${a.taskId}`, paid: '', task: '' } : { model: workerName(a.w), paid: paidOn(f, a.w), task: `task #${a.taskId}` };
};

/** What is used now: only the model you are on and the plan it runs on. */
const readingsOf = (f: FrameInput, a: About): readonly Reading[] => {
  const gone = a.taskId !== null && a.w === null, now = f.live.now, payment = paymentOf(f, a);
  const plan = gone || !hasPlan(payment) ? [] : planReadings(allowanceOf(f, a), heardOf(f, a), now, payment);
  return [...(gone ? [] : [contextReading(a.w === null ? f.status.ctx : workerFill(a.w))]), ...plan, dayReading(f.extra.day)];
};

const STATUS: Key = { key: 's', word: 'full status' };
const SWITCH_KEY: Key = { key: '↵', word: 'choose agent' };
const NOW_KEYS: readonly Key[] = [{ key: 'w', word: 'workers' }, { key: 'm', word: 'models' }, { key: 'd', word: 'details' }, { key: '↑↓', word: 'scroll' }, { key: 'esc', word: 'close' }];
const nowModal = (f: FrameInput, a: About, room: number): Pick<Modal, 'cells' | 'keys' | 'picks' | 'tight'> => {
  const width = Math.max(NARROWEST, Math.min(WIDEST, room)), button = usageSwitchAllowed(f);
  const rows = nowRows(f, { title: titleOf(f, a), readings: readingsOf(f, a), width }).flatMap((row) => (cellsWide(row) <= width ? [row] : wrapRuns(row, width)));
  const cells = button ? [...rows, ...wrapRuns([c('t3', 'Other agents may share this account limit.')], width), moveButton] : rows;
  return { cells, keys: [...(button ? [SWITCH_KEY] : []), ...NOW_KEYS], picks: cells.map((_, i) => (button && i === cells.length - 1 ? 0 : null)), tight: true };
};

const detailsModal = (f: FrameInput, a: About, room: number): Pick<Modal, 'cells' | 'keys' | 'picks' | 'tight'> => {
  const width = Math.max(NARROWEST, Math.min(WIDEST, room));
  const cells = [titleRow(titleOf(f, a), width), ...identityRows(f, a), ...detailsRows(f, a, width)].flatMap((row) => wrapRuns(row, width));
  return { cells, keys: [...(usageSwitchAllowed(f) ? [SWITCH_KEY] : []), { key: 'd', word: 'overview' }, STATUS, { key: '↑↓', word: 'scroll' }, { key: 'esc', word: 'close' }], picks: cells.map(() => null), tight: true };
};

const pageOf = (rows: (f: FrameInput, width: number) => Rows) => (f: FrameInput, _a: About, room: number): Pick<Modal, 'cells' | 'keys' | 'picks' | 'tight'> => {
  const cells = rows(f, Math.max(NARROWEST, Math.min(WIDEST, room)));
  return { cells, keys: [{ key: '↑↓', word: 'scroll' }, { key: 'esc', word: 'back' }], picks: cells.map(() => null), tight: true };
};

const PAGES = { card: nowModal, details: detailsModal, workers: pageOf(workersRows), chat: pageOf(chatRows) } as const;

/** The card, or null while it is closed. */
export const usageModal = (f: FrameInput, o: { readonly dock: number }): Modal | null => {
  const usage = f.ui.usage ?? null;
  if (usage === null) return null;
  const about: About = { taskId: usage.taskId, w: usage.taskId === null ? null : lastWorkerOf(f.live.tree, usage.taskId) }, room = o.dock - SIDES * GLASS_SIDE;
  const page = PAGES[usage.page ?? 'card'](f, about, room);
  // `s` was pressed: ↵ is the full status until another key is.
  const status = usage.status === true ? { keys: [{ key: '↵', word: STATUS.word }, ...(page.keys ?? []).filter((k) => k.key !== '↵' && k.key !== STATUS.key)] } : {};
  return { id: 'usage', kind: 'opened', title: '', ...page, ...status, scroll: f.ui.modalScroll, glass: true };
};
