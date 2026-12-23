// Usage is a work checkpoint: allowance first, conversation context second, diagnostics on demand.
import { openLimits, WHOLE, type HeardLimit, type Limit, type Meter } from '../../core/meter.js';
import { onKey } from '../../core/on-key.js';
import { allowanceFor, attentionOf, chatHeard, latestReadings, limitsDue, nativeConnection, sourceWords, unmeasured, withHeard, type Unmeasured } from '../usage-readings.js';
import { kOf, usd } from '../paint/units.js';
import { bold, c, p, type Cell } from '../paint/model.js';
import { clipWords, cellsWide } from '../paint/lay.js';
import { asOfWords, cacheWords, contextPercent, contextWords, lengthSince, lengthWords, levelOf, limitName, limitUsed, resetWords, type Level } from '../usage.js';
import { lastWorkerOf, type WorkerNode } from '../tree.js';
import { modelOf } from '../worker-model.js';
import type { FrameInput } from './frame.js';
import type { Modal } from './cockpit.js';
import type { Key } from './dialog.js';
import { GLASS_SIDE } from './glass.js';
import { telemetryRows } from './usage-facts.js';
import { wrapRuns } from './wrap.js';
import { isUnknown, wordOf } from '../../core/schema.js';

const SIDES = 2;
/** The widest the card's words run, and the fewest: the drawn card is this and its glass. */
const WIDEST = 50;
const NARROWEST = 28;
/** Where a fact's value starts on the rows under the hairline: `Cache      warm …`. */
const FACT_COLUMN = 11;
const TRACE_CELLS = 24;
const SMALL_COUNT = 1000;

type Rows = readonly (readonly Cell[])[];
const BLANK: readonly Cell[] = [];

/** A row with its label at the left and its value flush right, `width` wide. */
const spread = (label: readonly Cell[], value: readonly Cell[], width: number): readonly Cell[] => [...label, p(' '.repeat(Math.max(1, width - cellsWide(label) - cellsWide(value)))), ...value];

/** A share's ink by how full it is: the strong step while there is room, then the warn and fail inks. */
const inkOf = (level: Level, quiet: 't1' | 't2'): 't1' | 't2' | 'warn' | 'fail' => (level === 'ok' ? quiet : level);

/** A continuous meter line: the used part wears the level's ink, the rest the track. */
const capsule = (share: number, width: number, level: Level): readonly Cell[] => {
  const lit = Math.max(0, Math.min(width, Math.round(share * width)));
  return Array.from({ length: width }, (_, i) => c(i < lit ? (level === 'ok' ? 'accent' : level) : 'track', '━'));
};

/** The context as words: its share where both counts are known, and the counts. */
type ContextSaid = { readonly share: number | null; readonly used: string; readonly counts: string };

/** Context is information in use, not a countdown to a stopped conversation. */
const contextRows = (ctx: ContextSaid, width: number): Rows => {
  const fill = ctx.share === null ? ctx.used : `${contextPercent(ctx.share)} used`;
  return [
    ...paired('Chat context', fill, width),
    [c('t2', ctx.counts === 'capacity unknown' ? 'Context capacity not reported' : `${ctx.counts} tokens`)],
    [c('t3', 'Messages, files and instructions in use.')],
  ];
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

/** A window the CLI spoke of without its share: the state in words, never a guessed bar. */
const STATES: Readonly<Record<string, readonly [string, Level]>> = { allowed: ['not reached', 'ok'], allowed_warning: ['close to the limit', 'warn'], rejected: ['limit reached', 'fail'] };
const unmeasuredRows = (u: Unmeasured, now: number, width: number): Rows => {
  const [state, level] = STATES[u.status] ?? [wordOf(u.status), 'ok'];
  return [...paired(u.name, state, width, level), ...(u.resets === null ? [] : [[c('t2', resetWords(u.resets, now).replace('resets ', 'Resets '))]]), [c('t3', `${asOfWords(u.at, now)} · share not reported`)]];
};

const heading = (text: string): readonly Cell[] => [bold(c('accent', text))];

/** A fact under the hairline: its name quiet, its value from one column. */
const fact = (name: string, value: readonly Cell[]): readonly Cell[] => [c('t3', name.padEnd(FACT_COLUMN)), ...value];

/** The context: the CLI's own reading where it gave one, else the counts the bar draws its gauge from (R7). */
const contextOf = (f: FrameInput, w: WorkerNode | null): ContextSaid | null => {
  if (w === null) {
    const ctx = f.status.ctx;
    if (ctx.used === '') return ctx.window === '' ? null : { share: null, used: 'Waiting for the next context reading', counts: `— / ${ctx.window}` };
    return ctx.share === null ? { share: null, used: `${ctx.used} used`, counts: 'capacity unknown' } : { share: ctx.share, used: `${contextPercent(ctx.share)} used`, counts: `${ctx.used} / ${ctx.window}` };
  }
  const said = w.meter?.context;
  if (said !== undefined) return reportedContext(said);
  if (w.window > 0) return reportedContext({ ...(w.contextTokens > 0 ? { used: w.contextTokens } : {}), window: w.window });
  return w.contextTokens > 0 ? { share: null, used: `${kOf(w.contextTokens)} used`, counts: 'capacity unknown' } : null;
};

const reportedContext = (context: NonNullable<Meter['context']>): ContextSaid => ({
  ...contextWords(context), ...(context.used === undefined ? { used: 'Waiting for the next context reading' } : {}),
});

/** What the card is about: the task the bar was on when you pressed (null: the chat's own model), and its worker. */
type About = { readonly taskId: string | null; readonly w: WorkerNode | null };

const missingUsage = (meter: Meter | undefined, now: number): string => {
  if (meter?.limits.some((limit) => limit.resets <= now) === true) return 'Reset passed. Waiting for a new report.';
  return meter?.allowanceState === 'awaiting' ? 'Waiting for the first usage report' : 'Unknown: this connection has not reported usage';
};

/** Absence remains visible, including the interval after a reported reset. */
const planRows = (meter: Meter | undefined, now: number, width: number, more: readonly Unmeasured[] = []): Rows => [...measuredRows(meter, { now, width, more: more.length > 0 }), ...more.flatMap((u) => unmeasuredRows(u, now, width))];
const measuredRows = (meter: Meter | undefined, { now, width, more }: { readonly now: number; readonly width: number; readonly more: boolean }): Rows => {
  if (meter !== undefined) limitsDue(meter, now);
  const open = meter === undefined ? [] : openLimits(meter, now);
  const rows = open.length === 0 && !more
    ? [[c('t2', missingUsage(meter, now))]]
    : open.flatMap((l) => limitRows(l, now, width, meter?.limitsAt));
  const expired = meter?.limits.some((l) => l.resets <= now) === true;
  return [...rows, ...(open.length > 0 && expired ? [[c('t3', 'Some limits are waiting for a new report')]] : []), ...(open.length === 0 ? [] : [[c('t3', reportedAt(meter?.limitsAt, now))]])];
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

/** The chat's model and what pays for it (task row 125): `✳ Opus 5.5 · API key`. */
const chatTitle = (f: FrameInput): string => {
  const paid = f.fronts?.fronts.find((x) => x.selected)?.paid ?? '';
  return paid === '' ? f.status.model : `${f.status.model} · ${paid}`;
};

/** Latest provider observations, with the task they came from. These are never added together. */
const plansSeen = (f: FrameInput, width: number): Rows => {
  const seen = latestReadings(f.live.tree);
  if (seen.length === 0) return [[c('t3', 'No reports from workers yet')]];
  return seen.flatMap(({ worker, meter }): Rows => {
    const face = f.fronts?.workers?.find((x) => x.id === worker.adapter);
    const name = face === undefined ? worker.adapter : `${face.mark} ${face.name}${face.paid === '' ? '' : ` · ${face.paid}`}`;
    return [[c('t2', clipWords(name, width))], [c('t4', `Reported by task #${worker.taskId}`)], ...planRows(meter, f.live.now, width), BLANK];
  });
};
const keysBilled = (f: FrameInput, width: number): Rows =>
  (f.fronts?.keys ?? []).filter((k) => k.state !== 'none').flatMap((k) => paired(k.name, k.state === 'off' ? 'off' : k.spentUsd === undefined ? 'Spend not reported' : `≈${usd(k.spentUsd)} this month in Briefy`, width));

/** The title: the model in its CLI's own words where it gave some, its effort beside it. */
const titleRow = (f: FrameInput, a: About, width: number): readonly Cell[] => {
  const w = a.w;
  // A task removed while its card was open is named by its number, never by the chat's model.
  const model = w?.meter?.label ?? (w !== null ? (w.model === '' ? w.adapter : modelOf(w)) : a.taskId === null ? chatTitle(f) : `#${a.taskId}`);
  return [bold(c('t1', clipWords(model, width)))];
};

/** The session identity stays visible even when two workers run the same model. */
const identityRow = (f: FrameInput, a: About): readonly Cell[] => {
  if (a.taskId === null) return [c('accent', 'Briefy'), c('t3', ' · conversation')];
  const face = f.fronts?.workers?.find((x) => x.id === a.w?.adapter);
  return [c('accent', `Task #${a.taskId}`), c('t3', ` · ${face?.name ?? a.w?.adapter ?? 'session unavailable'}${a.w?.effort ? ` · ${a.w.effort} effort` : ''}`)];
};

/** The button a used-up window offers, filled with the accent across whole cells: the switch; another agent may still share this account limit. */
const MOVE = ' ⏎ Choose another agent ';
const moveButton: readonly Cell[] = [{ ...bold(c('onaccent', ` ${MOVE} `)), surface: 'spot' }];
const usedUp = (meter: Meter | undefined, now: number): boolean => {
  if (meter === undefined) return false;
  limitsDue(meter, now);
  return openLimits(meter, now).some((l) => l.used >= WHOLE);
};

/** The legend: the switch where the card is about a task, and the way out. */
const usageKeys = (o: { readonly switching: boolean; readonly details: boolean | undefined }): readonly Key[] => [...(o.switching ? [{ key: '↵', word: 'choose agent' }] : []), { key: 'd', word: o.details === true ? 'overview' : 'details' }, { key: 's', word: 'full status' }, { key: '↑↓', word: 'scroll' }, { key: 'esc', word: 'close' }];

/** Billing is explicit when known. Unknown CLI billing is never assumed to be a subscription. */
const paymentOf = (f: FrameInput, a: About): 'api' | 'local' | 'unknown' | 'plan' => {
  if (a.taskId === null) return f.fronts?.fronts.find((x) => x.selected)?.quota ?? 'unknown';
  return a.w === null ? 'unknown' : workerPayment(a.w);
};

const workerPayment = (w: WorkerNode): ReturnType<typeof paymentOf> => {
  if (w.meter?.billing !== undefined) return isUnknown(w.meter.billing) ? 'unknown' : w.meter.billing;
  if (onKey(w.adapter)) return 'api';
  return w.adapter === 'raw-ollama' ? 'local' : 'unknown';
};

const allowanceOf = (f: FrameInput, a: About): Meter | undefined => {
  const front = f.fronts?.fronts.find((x) => x.id === f.conversation.screen.candidate);
  const adapter = a.taskId === null ? front?.allowanceAdapter : undefined;
  return withHeard(allowanceFor(f.live.tree, a.w, adapter, nativeSelected(f, a) ? f.fronts?.nativeUsage : undefined), heardOf(f, a));
};
/** What the chat's CLI said of its plan: the chat's card alone shows it. */
const heardOf = (f: FrameInput, a: About): readonly HeardLimit[] => (a.taskId === null ? chatHeard(f.fronts, f.conversation.screen.candidate) : []);

const checkpoint = (f: FrameInput, a: About): Rows => {
  const payment = paymentOf(f, a);
  const attention = attentionOf(allowanceOf(f, a), f.live.now, null);
  if (attention.level !== 'ok') return [[bold(c(attention.level, attention.text))], BLANK];
  if (payment === 'api') return [[c('t2', 'Paid per token · API key')], BLANK];
  return payment === 'local' ? [[c('t2', 'Runs on this machine')], BLANK] : [];
};

const apiSpendRows = (f: FrameInput, a: About, width: number): Rows => {
  const task = a.taskId === null ? null : f.live.tree.tasks[a.taskId];
  const taskCost = task === null || task === undefined ? 0 : task.costUsd + task.estimateUsd;
  // A meter that says 0 has not priced anything yet: the task's own (its turn under way included) says more.
  const metered = a.w?.meter?.costUsd;
  const cost = metered !== undefined && metered > 0 ? metered : taskCost > 0 ? taskCost : metered;
  return [heading('API spend'), ...paired('Session estimate', cost === undefined ? 'Not reported' : `≈${usd(cost)}`, width)];
};

const allowanceRows = (f: FrameInput, a: About, width: number): Rows => {
  const payment = paymentOf(f, a);
  if (payment === 'api') return a.taskId === null ? [] : apiSpendRows(f, a, width);
  if (payment === 'local') return [];
  return [heading('Account usage'), ...planRows(allowanceOf(f, a), f.live.now, width, unmeasured(allowanceOf(f, a), heardOf(f, a), f.live.now)), [c('t3', 'Includes account usage outside Briefy.')]];
};

/** The card's rows, the last blank trimmed. */
const trimmed = (rows: Rows): Rows => (rows.at(-1)?.length === 0 ? trimmed(rows.slice(0, -1)) : rows);

const overviewRows = (f: FrameInput, about: About, width: number): Rows => {
  const ctx = about.taskId !== null && about.w === null ? null : contextOf(f, about.w);
  return [...checkpoint(f, about), ...allowanceRows(f, about, width), BLANK, ...conversationRows(about, ctx, width)];
};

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
    [c('t3', 'These totals do not show how much of your plan is left.')], BLANK];
};

const conversationRows = (about: About, ctx: ContextSaid | null, width: number): Rows => {
  if (ctx !== null) return [...contextRows(ctx, width), BLANK];
  return about.taskId !== null && about.w === null ? [] : [...paired('Chat context', 'Not reported yet', width), BLANK];
};

const detailsRows = (f: FrameInput, about: About, width: number): Rows => {
  const facts = [...telemetryRows(f, about), ...factRows(f, about)];
  const accounts = about.taskId === null ? [heading('Account reports in Briefy'), ...plansSeen(f, width), ...keysBilled(f, width), BLANK] : [];
  return [heading('Details'), ...(facts.length === 0 ? [[c('t3', 'No detailed readings yet')]] : facts), BLANK,
    ...nativeWeeklyRows(f, about, width), ...accounts,
    [c('t3', sourceWords(allowanceOf(f, about), f.live.now))],
    [c('t3', 'Older messages may be summarised as the chat grows.')],
    [c('t3', 'Cost estimates are not subscription charges.')]];
};

/** Keyboard and pointer actions follow the same current account state. */
export const usageSwitchAllowed = (f: FrameInput): boolean => {
  const taskId = f.ui.usage?.taskId;
  if (typeof taskId !== 'string') return false;
  const worker = lastWorkerOf(f.live.tree, taskId);
  if (worker === null) return false;
  return f.ui.usage?.details === true || usedUp(allowanceOf(f, { taskId, w: worker }), f.live.now);
};

/** The card, or null while it is closed. Details gets its own page so diagnostics stay readable. */
export const usageModal = (f: FrameInput, o: { readonly dock: number }): Modal | null => {
  const usage = f.ui.usage ?? null;
  if (usage === null) return null;
  const width = Math.max(NARROWEST, Math.min(WIDEST, o.dock - SIDES * GLASS_SIDE));
  const about: About = { taskId: usage.taskId, w: usage.taskId === null ? null : lastWorkerOf(f.live.tree, usage.taskId) };
  const rows = usage.details === true ? detailsRows(f, about, width) : overviewRows(f, about, width);
  const body = trimmed([heading('Usage & context'), BLANK, titleRow(f, about, width), identityRow(f, about), BLANK, ...rows]).flatMap((row) => wrapRuns(row, width));
  const button = about.w !== null && about.taskId !== null && usedUp(allowanceOf(f, about), f.live.now);
  const cells = button ? [...body, BLANK, [c('t3', 'Other agents may share this account limit.')], moveButton] : body;
  return { id: 'usage', kind: 'opened', title: '', cells, keys: usageKeys({ switching: usageSwitchAllowed(f), details: usage.details }), picks: cells.map((_, i) => (button && i === cells.length - 1 ? 0 : null)), scroll: f.ui.modalScroll, glass: true };
};
