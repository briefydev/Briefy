// The card of what an agent has left (task row 115): opened from the bar's gauge over an agent's tab, drawn as glass
// over the bar it came from, each row only where its CLI said it; its one act the switch, Esc the way out.
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame } from '../../evals/frame-fixture.js';
import { keyContext } from '../../evals/kit.js';
import { restoreTree } from '../tree.js';
import { NO_KEYS, routeKey } from '../keymap.js';
import { escapeKey } from '../keymap-escape.js';
import { cockpitFrom } from './cockpit-live.js';
import { cockpitScreen, type Modal } from './cockpit.js';
import { modalHit, modalRegion } from './cockpit-dialog.js';
import type { BoardRow, FrontListResult } from '../../core/rpc.js';
import type { HeardLimit, Meter } from '../../core/meter.js';
import type { FrameInput } from './frame.js';
import { usageModal, usageSwitchAllowed } from './usage-card.js';
import { cellsWide } from '../paint/lay.js';
type Front = FrontListResult['fronts'][number];

const MINUTE = 60_000;
const NOW = new Date(2026, 9, 10, 13, 5).getTime();
const STARTED = NOW - 18 * MINUTE;

const AFTER_ANSWER: Meter = {
  context: { used: 76_000, window: 200_000 },
  limits: [
    { used: 7, resets: new Date(2026, 9, 10, 15, 40).getTime(), minutes: 300 },
    { used: 20, resets: new Date(2026, 9, 13, 9, 0).getTime(), minutes: 10_080 },
  ],
  cache: { until: NOW + 4 * MINUTE },
  label: 'Model Three (200k context)',
};

const rowOf = (meter: Meter | undefined): BoardRow => ({ id: '159', at: STARTED, updatedAt: NOW, brief: 'an agent', mode: 'implement', state: 'running', workerId: 'w-159', adapter: 'codex', model: 'gpt-x', contextTokens: 76_000, costUsd: 0, lastAction: 'idle', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: '/w', branch: 'feat/159', report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: 's-1', name: '', ...(meter === undefined ? {} : { meter }) });

/** The diff the agent's pane already holds: two files, +142 −37 in all. */
const DIFF = { taskId: '159', hunks: [], files: [{ file: 'a.ts', added: 140, removed: 30 }, { file: 'b.ts', added: 2, removed: 7 }] };

/** An agent's tab with its card open: the tree off the board, as a client that connects reads it, and its diff in hand. */
const opened = (meter: Meter | undefined, taskId: string | null = '159'): FrameInput => {
  const base = wideFrame();
  const live = { ...base.live, tree: restoreTree([rowOf(meter)]), now: NOW };
  return { ...base, live, extra: { ...base.extra, diff: DIFF }, ui: { ...base.ui, usage: { taskId } } };
};

/** The card, as the frame builds it. */
const cardOf = (f: FrameInput): Modal | undefined => cockpitFrom(f).modals?.find((m) => m.id === 'usage');
const words = (m: Modal | undefined): readonly string[] => (m?.cells ?? []).map((row) => row.map((cell) => cell.text).join('').trimEnd());
/** The same rows with each bar left out and each gap one bar wide: what is read, not where it stands. */
const read = (m: Modal | undefined): readonly string[] => words(m).map((row) => row.replace(/ *━+ */gu, ' | ').replace(/ {2,}/gu, ' | '));
const expectOverviewKeys = (m: Modal | undefined): void => { expect(m?.keys?.map((k) => k.key)).toEqual(['w', 'm', 'd', '↑↓', 'esc']); };
const DAY = { spentUsd: 2.52, ceilingUsd: 20 };

describe('the card’s rows', () => {
  it('are the model in its CLI’s words, then a bar each for the context, the plan’s windows and the last 24 hours, then the workers', () => {
    const base = opened({ ...AFTER_ANSWER, limitsAt: NOW });
    const m = cardOf({ ...base, extra: { ...base.extra, day: DAY } });
    expect([m?.id, m?.glass, m?.tight]).toEqual(['usage', true, true]);
    expect(read(m)).toEqual(['Model Three (200k context) | task #159', 'Context | 38% | 76k of 200k', '5-hour | 7% | resets 3:40 pm', 'Weekly | 20% | resets Tue 9:00 am', 'Last 24h | 13% | $2.52 of $20.00', 'No workers running']);
    const bars = (m?.cells ?? []).slice(1, 5).map((row) => row.filter((cell) => cell.text.startsWith('━')).map((cell) => [cell.ink, cell.text.length]));
    expect(bars).toEqual([[['accent', 9], ['track', 15]], [['accent', 2], ['track', 22]], [['accent', 5], ['track', 19]], [['accent', 3], ['track', 21]]]);
    expectOverviewKeys(m);
  });

  it('counts the workers the sidebar calls working: not a CLI at rest, nor one that waits for you', () => {
    const f = opened(undefined);
    const last = (o: Partial<BoardRow>, waiting: ReadonlySet<string> = new Set()): string | undefined => words(cardOf({ ...f, live: { ...f.live, waiting, tree: restoreTree([{ ...rowOf(undefined), ...o }]) } })).at(-1);
    expect([last({ lastAction: 'idle' }), last({ room: '', lastAction: 'Editing a.ts' })]).toEqual(['No workers running', '1 worker running']);
    expect(last({ room: '', lastAction: 'Editing a.ts' }, new Set(['159']))).toBe('No workers running');
  });

  it('leaves the cache and the session to the details', () => {
    const detailed = words(cardOf({ ...opened(AFTER_ANSWER), ui: { ...opened(AFTER_ANSWER).ui, usage: { taskId: '159', page: 'details' } } }));
    expect(detailed).toContain('Cache      warm for 4 more min');
    expect(detailed).toContain('Session    18 min · +142 −37 lines');
    expect(words(cardOf(opened(AFTER_ANSWER))).join('\n')).not.toContain('Cache');
  });

  it('say the day’s money only once it is known: blank until the answer, never $0 for a ledger nobody could read', () => {
    const base = opened(undefined, null);
    const day = (d: FrameInput['extra']['day']): string | undefined => read(cardOf({ ...base, extra: { ...base.extra, day: d } })).find((row) => row.startsWith('Last 24h'));
    expect(day(undefined)).toBe('Last 24h');
    expect(day(null)).toBe('Last 24h | not reported');
    expect(day({ spentUsd: null, ceilingUsd: 20 })).toBe('Last 24h | not reported');
    expect(day({ spentUsd: 0, ceilingUsd: 20 })).toBe('Last 24h | 0% | $0.00 of $20.00');
    expect(day({ spentUsd: 0.05, ceilingUsd: 20 })).toBe('Last 24h | <1% | $0.05 of $20.00');
  });

  it('say when a plan’s reading was taken only once it is half an hour old', () => {
    const at = (age: number): readonly string[] => read(cardOf(opened({ ...AFTER_ANSWER, limitsAt: NOW - age })));
    expect(at(29 * MINUTE).join('\n')).not.toContain('as of');
    expect(at(30 * MINUTE).filter((row) => row === ' | as of 12:35 pm')).toHaveLength(2);
  });

  // A CLI signed in with an API key had its card read as a plan's, by its row's quota alone.
  it('have no plan row on a key, a local model or a CLI signed in with a key, and say nothing of it', () => {
    const keyed = { quota: 'plan' as const, login: { signedIn: true, billing: 'api' as const, plan: null } };
    for (const row of [{ quota: 'api' as const }, { quota: 'local' as const }, keyed]) {
      const base = opened({ ...AFTER_ANSWER, allowanceScope: 'default' }, null);
      const fronts = { chosen: true, roles: [], fronts: [{ id: base.conversation.screen.candidate, model: 'one', mark: '', short: 'One', ...row, priced: true, selected: true, paid: 'API key', allowanceAdapter: 'codex' }] };
      expect(read(cardOf({ ...base, fronts })).map((line) => line.split(' | ')[0]).slice(1)).toEqual(['Context', 'Last 24h', 'No workers running']);
    }
  });

  it('a CLI that tells Briefy nothing says so in the bar’s place — never an empty bar', () => {
    const m = cardOf(opened(undefined));
    expect(read(m)).toContain('Usage | not reported');
    expect(m?.cells.find((row) => row[0]?.text.startsWith('Usage'))?.some((cell) => cell.text.includes('━'))).toBe(false);
  });

  it('a window used up offers the switch, filled — the one way to keep working before it resets', () => {
    const out: Meter = { ...AFTER_ANSWER, limits: [{ used: 100, resets: NOW + 90 * MINUTE, minutes: 300 }] };
    const m = cardOf(opened(out));
    expect(words(m).at(-1)).toBe('  ⏎ Choose another agent');
    expect(read(m)).toContain('5-hour | 100% | resets 2:35 pm');
    expect(m?.picks?.at(-1)).toBe(0);
  });

  it('a task removed while its card was open is named by its number, never by the chat’s model', () => {
    const f = opened(AFTER_ANSWER, '404');
    expect(words(cardOf(f))[0]).toBe('#404');
  });

  it('the chat’s own card: its gauge alone, no switch to offer', () => {
    const m = cardOf(opened(undefined, null));
    expectOverviewKeys(m);
  });
});

// Task row 125: the chat's own card says what pays — its model's payer, each plan's windows as an agent last read them,
// what Briefy billed each key this month — and nothing of a key you never gave it.
describe('the chat’s own card, what pays', () => {
  const base = opened(AFTER_ANSWER);
  const fronts = {
    chosen: true,
    fronts: [{ id: 'f:one', model: 'one', mark: '◇', short: 'One', quota: 'api' as const, priced: true, selected: true, paid: 'API key' }],
    roles: [],
    workers: [{ id: 'codex', name: 'Agent X', mark: '◇', paid: 'Plan Y' }],
    keys: [
      { vendor: 'v1', name: 'First API key', state: 'on' as const, source: 'sealed' as const, spentUsd: 4.2 },
      { vendor: 'v2', name: 'Second API key', state: 'none' as const, source: '' as const },
    ],
  };
  const said = words(cardOf({ ...base, fronts, status: { ...base.status, model: '◇ One' }, ui: { ...base.ui, usage: { taskId: null, page: 'details' } } }));

  it('names what pays for the chat, each plan’s windows under its name, and what each key was billed', () => {
    expect(said[0]).toBe('◇ One · API key');
    const plan = said.indexOf('◇ Agent X · Plan Y');
    expect(plan).toBeGreaterThan(0);
    expect(said[plan + 2]).toMatch(/^5-hour +7% used/u);
    expect(said.some((l) => l.includes('≈$4.20 this month in Briefy'))).toBe(true);
    expect(said.some((l) => l.includes('Second API key'))).toBe(false);
  });
});

// Task row 125: the sidebar names an agent and what pays for it, as the daemon says them — never a bare adapter id.
describe('an agent in the sidebar', () => {
  it('is its name and what pays for its work', () => {
    const base = opened(undefined);
    const fronts = { chosen: true, fronts: [], roles: [], workers: [{ id: 'codex', name: 'Agent X', mark: '◇', paid: 'Plan Y' }] };
    const drawn = rowTexts(cockpitScreen(cockpitFrom({ ...base, fronts })));
    expect(drawn.some((l) => l.includes('◇ Agent X · Plan Y'))).toBe(true);
  });

  it('is paid by a key where its meter says so, whatever its CLI’s other agents run on, there and on its card', () => {
    const fronts = { chosen: true, fronts: [], roles: [], workers: [{ id: 'codex', name: 'Agent X', mark: '◇', paid: 'Plan Y' }] };
    const paidBy = (billing: Meter['billing']): readonly string[] => {
      const f = { ...opened({ ...AFTER_ANSWER, billing }), fronts };
      const side = rowTexts(cockpitScreen(cockpitFrom(f))).join('\n');
      return ['◇ Agent X · Plan Y', '◇ Agent X · key'].filter((name) => side.includes(name)).concat(words(cardOf(f))[0]?.includes('· key') === true ? ['card: key'] : [], words(cardOf(f))[0]?.includes('· Plan Y') === true ? ['card: Plan Y'] : []);
    };
    expect(paidBy('api')).toEqual(['◇ Agent X · key', 'card: key']);
    expect(paidBy('plan')).toEqual(['◇ Agent X · Plan Y', 'card: Plan Y']);
  });
});

/** The rows the glass's lit rim and its foot are drawn on. */
const glassAt = (drawn: readonly string[]): { readonly rim: number; readonly foot: number } => ({ rim: drawn.findIndex((l) => /╭─{10,}╮/u.test(l)), foot: drawn.findIndex((l) => /╰─{10,}╯/u.test(l)) });

// Task row 125: in the chat's own tab the dock fills the pane, so the room above it was none and the card drew as a sliver
// on the top row. There it stands over the conversation, its foot on the composer.
describe('the chat’s own card in its own tab', () => {
  it('stands whole over the conversation, its foot above the line you type on', () => {
    const base = opened(undefined, null);
    const f: FrameInput = { ...base, status: { ...base.status, ctx: { share: 0.12, used: '24k', window: '200k' } }, ui: { ...base.ui, cockpit: { ...base.ui.cockpit, front: true } } };
    const drawn = rowTexts(cockpitScreen(cockpitFrom(f)));
    const { rim, foot } = glassAt(drawn);
    expect(rim).toBeGreaterThan(0);
    expect(foot - rim).toBeGreaterThan(3);
    expect(drawn.slice(rim, foot).some((l) => l.includes('Context '))).toBe(true);
    expect(drawn.findIndex((l) => l.includes('❯ '))).toBeGreaterThan(foot);
  });
});

describe('a card longer than the pane it stands over', () => {
  it.each([[120, 24], [80, 24], [50, 24]])('leaves the pane its top line and scrolls the rest, at %i by %i', (columns, rows) => {
    const base = opened(undefined, null);
    const used = Array.from({ length: 14 }, (_, i) => ({ path: `api:m${String(i)}`, model: `m${String(i)}`, mine: true, calls: 1, untold: 0, sent: 12_000, cached: 240_000, output: 3_000, costUsd: 1, listUsd: null }));
    for (const front of [true, false]) {
      const closed: FrameInput = { ...base, size: { columns, rows }, extra: { ...base.extra, chat: { rows: used, newest: null } }, ui: { ...base.ui, usage: null, cockpit: { ...base.ui.cockpit, front } } };
      const view = cockpitFrom({ ...closed, ui: { ...closed.ui, usage: { taskId: null, page: 'chat' } } });
      const before = rowTexts(cockpitScreen(cockpitFrom(closed))), drawn = rowTexts(cockpitScreen(view));
      const { rim, foot } = glassAt(drawn);
      const border = before.findIndex((l) => /[┌╭┏].*─{3,}/u.test(l));
      expect(border).toBeGreaterThanOrEqual(0);
      expect(rim).toBeGreaterThan(border);
      expect(foot).toBeGreaterThan(rim);
      expect(drawn[border]).toBe(before[border]);
      const region = modalRegion(view, { cols: columns, rows });
      expect(region?.total).toBeGreaterThan(region?.shown ?? Infinity);
    }
  });
});

describe('the card, drawn and pointed at', () => {
  const f = opened({ ...AFTER_ANSWER, limits: [{ used: 100, resets: NOW + 90 * MINUTE, minutes: 300 }] });
  const v = cockpitFrom(f);
  const size = { cols: f.size.columns, rows: f.size.rows };
  const drawn = rowTexts(cockpitScreen(v));
  const { rim, foot } = glassAt(drawn);

  it('glass: a lit rim, a foot, each side half a cell in, flush over the bar it opened from', () => {
    expect(rim).toBeGreaterThan(0);
    expect(foot).toBeGreaterThan(rim);
    const left = drawn[rim]?.indexOf('╭') ?? -1;
    expect(drawn[foot]?.indexOf('╰')).toBe(left);
    for (let y = rim + 1; y < foot; y += 1) expect(drawn[y]?.[left]).toBe('│');
    // Its foot stands right over the dock: the line you type on is never under it.
    expect(drawn.slice(foot + 1).some((l) => l.includes('Choose another agent'))).toBe(false);
  });

  it('a press on the button or the legend’s key is that key; on the rest it is swallowed; outside it is Esc', () => {
    const y = drawn.findIndex((l) => l.includes('Choose another agent'));
    const x = drawn[y]?.indexOf('Choose') ?? -1;
    expect(modalHit(v, size, x, y)).toEqual({ id: 'usage', hit: { kind: 'key', key: '↵' } });
    const legend = drawn.findIndex((l) => l.includes('esc close'));
    expect(modalHit(v, size, drawn[legend]?.indexOf('esc close') ?? -1, legend)).toEqual({ id: 'usage', hit: { kind: 'key', key: 'esc' } });
    const title = drawn.findIndex((l) => l.includes('Model Three'));
    expect(modalHit(v, size, drawn[title]?.indexOf('Model') ?? -1, title)?.hit).toEqual({ kind: 'chrome' });
    expect(modalHit(v, size, 1, 1)?.hit).toEqual({ kind: 'away' });
  });
});

describe('the card’s keys', () => {
  const ui = { ...keyContext().ui, usage: { taskId: '159' } };
  it('Enter opens the switch only when the current view offers it; a letter the card does not name begins a line', () => {
    expect(routeKey(keyContext({ ui, usageSwitch: true, key: { ...NO_KEYS, return: true } }))).toEqual(expect.arrayContaining([{ type: 'patch', patch: { usage: null } }, { type: 'open-switch', taskId: '159' }]));
    expect(routeKey(keyContext({ ui, input: 'x' }))).toEqual([{ type: 'patch', patch: { usage: null, focus: 'input' } }, { type: 'edit', action: { type: 'insert', text: 'x' } }]);
  });

  it('keeps Enter quiet in the overview and follows live limit changes', () => {
    const frames = [opened(AFTER_ANSWER), opened({ ...AFTER_ANSWER, limits: [{ used: 100, resets: NOW + MINUTE, minutes: 300 }] }), opened({ ...AFTER_ANSWER, limits: [{ used: 100, resets: NOW, minutes: 300 }] })];
    for (const frame of frames) {
      const offered = cardOf(frame)?.keys?.some((key) => key.key === '↵') === true;
      const commands = routeKey(keyContext({ ui: frame.ui, usageSwitch: usageSwitchAllowed(frame), key: { ...NO_KEYS, return: true } }));
      expect(commands.some((command) => command.type === 'open-switch')).toBe(offered);
    }
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, return: true } }))).toEqual([]);
    expect(usageSwitchAllowed({ ...opened(AFTER_ANSWER, '404'), ui: { ...ui, usage: { taskId: '404', page: 'details' } } })).toBe(false);
    expect(usageSwitchAllowed({ ...opened(AFTER_ANSWER), ui: { ...ui, usage: { taskId: '159', page: 'details' } } })).toBe(true);
  });

  it('Esc closes it', () => {
    expect(escapeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'patch', patch: { usage: null } }]);
  });

  it('d toggles diagnostics without opening the switch or typing into the terminal', () => {
    expect(routeKey(keyContext({ ui, input: 'd' }))).toEqual([{ type: 'patch', patch: { usage: { taskId: '159', page: 'details' }, modalScroll: 0 } }]);
    expect(routeKey(keyContext({ ui: { ...ui, usage: { taskId: '159', page: 'details' } }, input: 'd' }))).toEqual([{ type: 'patch', patch: { usage: { taskId: '159' }, modalScroll: 0 } }]);
  });

  it('arrows and page keys scroll the card rather than the terminal beneath it', () => {
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, downArrow: true } }))).toEqual([{ type: 'scroll-modal', by: 1, unit: 'rows' }]);
    expect(routeKey(keyContext({ ui, key: { ...NO_KEYS, pageUp: true } }))).toEqual([{ type: 'scroll-modal', by: -1, unit: 'pages' }]);
  });
});

describe('useful telemetry without invented readings', () => {
  it('derives headroom and cache reuse, and keeps session totals separate from context', () => {
    const m: Meter = { ...AFTER_ANSWER, request: { input: 76000, cached: 38000, output: 1000, reasoning: 500 }, totals: { input: 900000, output: 10000 }, costUsd: 1.25, contextAt: NOW - MINUTE };
    const frame = opened(m);
    const said = words(cardOf({ ...frame, ui: { ...frame.ui, usage: { taskId: '159', page: 'details' } } }));
    expect(said).toContain('Headroom   124k tokens');
    expect(said).toContain('Reuse      50% of last input cached');
    expect(said).toContain('Last call  76k in · 1.0k out');
    expect(said).toContain('Tokens     900k in · 10k out');
    expect(said).toContain('Thinking   0.5k tokens in last output');
    expect(said).toContain('Cost       ≈$1.25 session estimate');
    expect(said).toContain('Reading    1 min ago · last request');
  });

  it('does not turn unknown post-compaction context into zero or fake headroom', () => {
    const said = words(cardOf(opened({ limits: [], context: { window: 200000 } })));
    expect(said.some((l) => /^Context +not reported$/u.test(l))).toBe(true);
    expect(said.some((l) => l.startsWith('Headroom'))).toBe(false);
  });

  it('a removed worker never borrows the chat context', () => {
    const f = opened(undefined, '404');
    expect(words(cardOf({ ...f, status: { ...f.status, ctx: { share: 0.5, used: '100k', window: '200k' } } })).some((l) => l.startsWith('Context'))).toBe(false);
  });

  it('a different worker has only its own model and readings', () => {
    const f = opened(AFTER_ANSWER);
    const other = { ...rowOf({ limits: [], label: 'Opus 5.5', context: { used: 100000, window: 1000000 } }), id: '160', workerId: 'w-160', adapter: 'other-adapter', model: 'opus-5-5' };
    const said = words(cardOf({ ...f, live: { ...f.live, tree: restoreTree([rowOf(AFTER_ANSWER), other]) }, ui: { ...f.ui, usage: { taskId: '160' } } }));
    expect(said[0]).toMatch(/^Opus 5\.5 /u);
    expect(said.some((l) => l.includes('10%'))).toBe(true);
    expect(said.some((l) => l.includes('Model Three') || l.includes('5-hour'))).toBe(false);
  });
});

describe('an honest work checkpoint', () => {
  it('shows a nearly spent week in its own ink beside a nearly empty context, with no promise of more work', () => {
    const m = cardOf(opened({ ...AFTER_ANSWER, limitsAt: NOW, context: { used: 19000, window: 1000000 }, limits: [{ used: 99, resets: NOW + 60 * MINUTE, minutes: 10080 }] }));
    expect(read(m)).toEqual(expect.arrayContaining(['Weekly | 99% | resets 2:05 pm', 'Context | 2% | 19k of 1M']));
    expect(m?.cells.flat().filter((cell) => cell.ink === 'fail').map((cell) => cell.text.trim())).toEqual(['━'.repeat(24), '99%']);
    expect(words(m).join('\n')).not.toMatch(/room to continue|available|model room/u);
  });

  it('says not reported for a plan never read and for a window past its reset, and why on the details', () => {
    const page = (meter: Meter, usage: { readonly page?: 'details' } = {}): readonly string[] => { const f = opened(meter); return read(cardOf({ ...f, ui: { ...f.ui, usage: { taskId: '159', ...usage } } })); };
    const past: Meter = { limits: [{ used: 100, resets: NOW, minutes: 300 }] };
    expect(page({ limits: [], allowanceState: 'awaiting' })).toContain('Usage | not reported');
    expect(page(past)).toContain('5-hour | not reported');
    expect(page(past).join('\n')).not.toMatch(/0%|limit reached/u);
    expect(page({ limits: [], allowanceState: 'awaiting' }, { page: 'details' })).toContain('Waiting for the first usage report');
    expect(page({ limits: [], allowanceState: 'unavailable' }, { page: 'details' })).toContain('Unknown: this connection has not reported usage');
    expect(page(past, { page: 'details' })).toContain('Reset passed. Waiting for a new report.');
  });

  it('does not round a near-limit observation into a reached limit or a switch button', () => {
    const modal = cardOf(opened({ limits: [{ used: 99.6, resets: NOW + MINUTE, minutes: 300 }] }));
    expect(words(modal).join('\n')).toContain('>99%');
    expect(words(modal).join('\n')).not.toContain('100%');
    expect(modal?.picks?.every((pick) => pick === null)).toBe(true);
  });

  it('uses the latest allowance from the shared connection without borrowing its context', () => {
    const first = { ...AFTER_ANSWER, allowanceScope: 'default', limitsAt: NOW - MINUTE };
    const newer = { ...rowOf({ ...first, limitsAt: NOW, context: { used: 19000, window: 1000000 }, limits: [{ used: 99, resets: NOW + MINUTE, minutes: 10080 }] }), id: '160', workerId: 'w-160' };
    const base = opened(first);
    const said = words(cardOf({ ...base, live: { ...base.live, tree: restoreTree([rowOf(first), newer]) } }));
    expect(said.join('\n')).toContain('99%');
    expect(said.join('\n')).toContain('38%');
    expect(said.join('\n')).not.toContain(' 2%');
  });

  it('does not invent zero spend for a key with no ledger reading', () => {
    const base = opened(undefined, null);
    const fronts = { chosen: true, fronts: [], roles: [], keys: [{ vendor: 'v1', name: 'First API key', state: 'on' as const, source: 'sealed' as const }] };
    const said = words(cardOf({ ...base, fronts, ui: { ...base.ui, usage: { taskId: null, page: 'details' } } })).join('\n');
    expect(said).toContain('Spend not reported');
    expect(said).not.toContain('$0.00');
  });

  it('keeps a key’s cost on the details, as an estimate, and never shows it a plan’s windows', () => {
    // A resumed log can still contain a previous plan's limits. They do not belong to the API connection.
    const f = opened({ billing: 'api', costUsd: 1.25, limits: [{ used: 100, resets: NOW + MINUTE, minutes: 300 }] });
    const now = words(cardOf(f)).join('\n'), details = words(cardOf({ ...f, ui: { ...f.ui, usage: { taskId: '159', page: 'details' } } })).join('\n');
    expect(details).toContain('≈$1.25');
    expect(now).not.toMatch(/5-hour|Plan|100%|Choose another agent/u);
  });

  it('wraps long diagnostics and missing-data explanations within narrow panes', () => {
    const base = opened({ ...AFTER_ANSWER, totals: { input: 900000, output: 10000 }, request: { input: 76000, output: 1000, reasoning: 500 } });
    for (const page of [{}, { page: 'details' }, { page: 'workers' }, { page: 'chat' }] as const) {
      const frame = { ...base, ui: { ...base.ui, usage: { taskId: '159', ...page } } };
      const modal = usageModal(frame, { dock: 32 });
      expect(modal?.cells.every((row) => cellsWide(row) <= 28)).toBe(true);
    }
  });

  it('keeps every reading reachable on a short screen, with the legend still clickable', () => {
    const base = opened({ ...AFTER_ANSWER, context: { used: 19000, window: 1000000 } });
    const frame = { ...base, size: { columns: 80, rows: 14 } };
    const size = { cols: 80, rows: 14 };
    const initial = cockpitFrom(frame);
    const region = modalRegion(initial, size);
    expect(region?.total).toBeGreaterThan(region?.shown ?? 0);
    const bottom = cockpitFrom({ ...frame, ui: { ...frame.ui, modalScroll: 10000 } });
    expect(rowTexts(cockpitScreen(initial)).some((row) => row.includes('19k of 1M'))).toBe(true);
    const drawn = rowTexts(cockpitScreen(bottom));
    expect(drawn.some((row) => row.includes('Last 24h'))).toBe(true);
    const y = drawn.findIndex((row) => row.includes('d details'));
    const x = drawn[y]?.indexOf('d details') ?? -1;
    expect(modalHit(bottom, size, x, y)).toEqual({ id: 'usage', hit: { kind: 'key', key: 'd' } });
  });
});


it('keeps small observed counts and the existing context-refresh policy on Details', () => {
  const f = opened(undefined, null);
  const screen = { ...f.conversation.screen, held: 19000, window: 1000000, contextPolicy: { kind: 'checkpoint' as const, limit: 120000 }, tokens: { input: 72, output: 300, cacheRead: 4000000 } };
  const frame = { ...f, conversation: { ...f.conversation, screen }, status: { ...f.status, ctx: { share: 0.019, used: '19k', window: '1M' } } };
  expect(words(cardOf(frame)).some((row) => row.includes(' 2%'))).toBe(true);
  const said = words(cardOf({ ...frame, ui: { ...frame.ui, usage: { taskId: null, page: 'details' } } }));
  expect(said).toContain('Briefy     fresh thread after 120k');
  expect(said).toContain('Handoff    101k tokens until refresh');
  expect(said).toContain('Seen usage 72 in · 300 out');
  expect(said).toContain('Cache read 4M tokens in seen turns');
});

describe('a focused usage overview', () => {
  const nativeUsage = { input: 72, output: 0, since: NOW - MINUTE, weekReset: null, accountUsed: null, observed: null, stopAt: null, stopped: false, enabled: true };
  const fronts = { chosen: true, fronts: [], roles: [], nativeUsage };

  it('has no heading, source or unrelated total on it', () => {
    const frame = { ...opened({ ...AFTER_ANSWER, limitsAt: NOW - 3 * MINUTE }), fronts };
    expect(words(cardOf(frame)).join('\n')).not.toMatch(/Usage & context|Account usage|Recorded in Briefy|CLI status line|Includes/u);
    const details = cardOf({ ...frame, ui: { ...frame.ui, usage: { taskId: '159', page: 'details' } } });
    expect(words(details).join('\n')).not.toContain('Recorded in Briefy');
  });

  it('keeps native records in its own Details page and names the actual period', () => {
    const base = opened(AFTER_ANSWER);
    const frame = { ...base, fronts, live: { ...base.live, tree: restoreTree([{ ...rowOf(AFTER_ANSWER), adapter: 'codex-native' }]) } };
    expect(words(cardOf(frame)).join('\n')).not.toContain('Recorded in Briefy');
    const detailed: FrameInput = { ...frame, ui: { ...frame.ui, usage: { taskId: '159', page: 'details' } } };
    const said = words(cardOf(detailed)).join('\n');
    expect(said).toContain('Recorded in Briefy · Codex');
    expect(said).toContain('Last 7 days');
    expect(said).toMatch(/Input +72 tokens/u);
    expect(said).toMatch(/Output +0 tokens/u);
    expect(said).not.toContain('Stop new turns');
    const stopped = words(cardOf({ ...detailed, fronts: { ...fronts, nativeUsage: { ...nativeUsage, weekReset: NOW + MINUTE, stopAt: 85 } } })).join('\n');
    expect(stopped).toContain('Current account week');
    expect(stopped).toMatch(/Stop new turns at +85% weekly usage/u);
  });

  it('keeps the native account report in the overview when no worker meter is available', () => {
    const base = opened(undefined);
    const usage = { ...nativeUsage, accountUsed: 42, weekReset: NOW + MINUTE, observed: NOW };
    const frame = { ...base, fronts: { ...fronts, nativeUsage: usage }, live: { ...base.live, tree: restoreTree([{ ...rowOf(undefined), adapter: 'codex-native' }]) } };
    const said = read(cardOf(frame)).join('\n');
    expect(said).toContain('Weekly | 42% | resets 1:06 pm');
    expect(said).not.toContain('Recorded in Briefy');
    const other = read(cardOf({ ...frame, live: base.live })).join('\n');
    expect(other).not.toContain('42%');
    expect(other).toContain('Usage | not reported');
  });

  it('says the age of an old window alone beside a new one', () => {
    const said = read(cardOf(opened({ ...AFTER_ANSWER, limitsAt: NOW, limits: AFTER_ANSWER.limits.map((l) => (l.minutes === 300 ? { ...l, at: NOW - 45 * MINUTE } : l)) })));
    expect(said.slice(2, 5)).toEqual(['5-hour | 7% | resets 3:40 pm', ' | as of 12:20 pm', 'Weekly | 20% | resets Tue 9:00 am']);
  });

  it('only shows the scroll hint when needed and keeps the visible footer clickable', () => {
    for (const rows of [40, 9]) {
      const base = opened(AFTER_ANSWER);
      const frame = { ...base, size: { columns: 100, rows } };
      const view = cockpitFrom(frame);
      const drawn = rowTexts(cockpitScreen(view));
      expect(drawn.some((line) => line.includes('↑↓ scroll'))).toBe(rows === 9);
      const y = drawn.findIndex((line) => line.includes('d details'));
      expect(modalHit(view, { cols: 100, rows }, drawn[y]?.indexOf('d details') ?? -1, y)).toEqual({ id: 'usage', hit: { kind: 'key', key: 'd' } });
    }
  });
});

describe('the chat’s plan, as its own CLI said it while it worked', () => {
  const at = NOW - 45 * MINUTE;
  const resetsAt = new Date(2026, 9, 10, 15, 40).getTime();
  const said = (heard: readonly HeardLimit[], o: { readonly meter?: Meter; readonly taskId?: string; readonly login?: Front['login'] } = {}): readonly string[] => {
    const base = opened(o.meter, o.taskId ?? null);
    const front = { id: base.conversation.screen.candidate, model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'codex', heard: [...heard], ...(o.login === undefined ? {} : { login: o.login }) };
    return read(cardOf({ ...base, fronts: { chosen: true, fronts: [front], roles: [] } }));
  };
  const five = (over: Partial<HeardLimit> = {}): HeardLimit => ({ status: 'allowed', utilization: null, resetsAt, window: 'five_hour', at, ...over });
  /** The plan’s rows alone: between the context and the day. */
  const from = (rows: readonly string[]): readonly string[] => rows.slice(rows.findIndex((r) => r.startsWith('Context')) + 1, rows.findIndex((r) => r.startsWith('Last 24h')));

  it('draws the share where the CLI gave one, with its reset and when it was said', () => {
    expect(from(said([five({ status: 'allowed_warning', utilization: 0.8 })]))).toEqual(['5-hour | 80% | resets 3:40 pm', ' | as of 12:20 pm']);
  });

  it('gives each window its own state and age', () => {
    expect(from(said([five({ utilization: 0.8 }), five({ window: 'seven_day', status: 'allowed_warning', at: NOW })]))).toEqual(['5-hour | 80% | resets 3:40 pm', ' | as of 12:20 pm', 'Weekly | close to the limit | resets 3:40 pm']);
  });

  it('draws a window it has no name for by its share too', () => {
    expect(from(said([five({ window: 'monthly_pool', utilization: 0.8 })]))).toEqual(['monthly_pool | 80% | resets 3:40 pm', ' | as of 12:20 pm']);
  });

  it('says the state in words where the CLI gave no share, and never a guessed one', () => {
    expect(from(said([five()]))).toEqual(['5-hour | not reported | resets 3:40 pm', ' | as of 12:20 pm']);
    expect(from(said([five({ status: 'rejected', resetsAt: null })]))).toEqual(['5-hour | limit reached', ' | as of 12:20 pm']);
  });

  it('shows a window it has no name for as the CLI sent it', () => {
    expect(from(said([five({ window: 'monthly_pool' })]))[0]).toBe('monthly_pool not reported | resets 3:40 pm');
  });

  it('keeps a share a room reported when the chat only says the window is open, and takes a newer one', () => {
    const meter: Meter = { limits: [{ used: 40, resets: resetsAt, minutes: 300 }], limitsAt: NOW - 60 * MINUTE, allowanceScope: 'default' };
    expect(from(said([five()], { meter }))[0]).toBe('5-hour | 40% | resets 3:40 pm');
    expect(from(said([five({ utilization: 0.8 })], { meter }))[0]).toBe('5-hour | 80% | resets 3:40 pm');
    expect(from(said([five({ utilization: 0.1, at: NOW - 90 * MINUTE })], { meter }))[0]).toBe('5-hour | 40% | resets 3:40 pm');
  });

  it('is unknown before the CLI says anything and once the reset has passed, and is never put on a task’s card', () => {
    expect(from(said([]))).toEqual(['Plan | not reported']);
    expect(from(said([five({ resetsAt: NOW - 1 })]))).toEqual(['Plan | not reported']);
    expect(from(said([five({ utilization: 0.8, resetsAt: NOW - 1 })]))).toEqual(['5-hour | not reported']);
    expect(from(said([five({ utilization: 0.8 })], { taskId: '159' }))).toEqual(['Usage | not reported']);
    expect(from(said([], { login: { signedIn: true, billing: null, plan: null } }))).toEqual(['Usage | not reported']);
  });
});

describe('the workers page', () => {
  const task = (id: string, o: Partial<BoardRow>): BoardRow => ({ ...rowOf(undefined), id, workerId: `w-${id}`, name: `job ${id}`, model: 'model-a', room: '', lastAction: 'Editing a.ts', contextTokens: 0, costUsd: 0, ...o });
  const page = (rows: readonly BoardRow[]): FrameInput => {
    const f = opened(undefined, null);
    return { ...f, live: { ...f.live, tree: restoreTree(rows) }, ui: { ...f.ui, usage: { taskId: null, page: 'workers' } } };
  };
  const ROWS = [
    task('1', { contextTokens: 100_000, meter: { limits: [], billing: 'api', context: { used: 100_000, window: 200_000 } }, costUsd: 0.48 }),
    task('2', { meter: { limits: [], billing: 'plan' } }),
    task('3', { meter: { limits: [], billing: 'local', context: { used: 31_000, window: 0 } } }),
    task('4', {}),
    task('5', { state: 'done' }),
    task('6', { room: 's-6', lastAction: 'idle' }),
  ];

  it('says each running worker’s model, context and cost, and why where there is none — never a nought', () => {
    const m = cardOf(page(ROWS));
    expect(read(m)).toEqual(['Workers', 'job 1 | model-a | 50% | $0.48', 'job 2 | model-a | not reported | on your plan', expect.stringMatching(/^job 3 \| model-a \| .*no charge$/u), 'job 4 | model-a | not reported | not reported']);
    expect(m?.keys?.map((k) => `${k.key} ${k.word}`)).toEqual(['↑↓ scroll', 'esc back']);
    expect(read(cardOf(page([])))).toEqual(['Workers', 'No workers running']);
  });

  it('says what plan work is worth, marked ≈, beside billed money and never in it', () => {
    const plan = { meter: { limits: [], billing: 'plan' as const } };
    const costs = read(cardOf(page([
      task('1', { ...plan, listUsd: 1.37 }), task('2', { ...plan, listUsd: 1.37, costUsd: 0.5 }), task('3', { ...plan, listUsd: null }), task('4', { ...plan, listUsd: 0 }),
      task('5', { meter: { limits: [], billing: 'local' }, listUsd: 1.37 }),
    ])));
    expect(costs.slice(1, -1).map((row) => row.split(' | ').at(-1))).toEqual(['≈$1.37', '$0.50 · ≈$1.37', 'not priced', 'on your plan', 'no charge']);
    expect(costs.at(-1)).toBe('≈ is plan work at API prices, not billed.');
  });

  it('gives a name its own row in a narrow pane, and cuts no reading', () => {
    const m = usageModal(page(ROWS), { dock: 48 });
    expect(m?.cells.every((row) => cellsWide(row) <= 44)).toBe(true);
    expect(read(m ?? undefined).slice(1, 3)).toEqual(['job 1', 'model-a | 50% | $0.48']);
  });

  it('opens on w, goes back to the card on w or Esc, and offers no switch', () => {
    const ui = page(ROWS).ui, back = { usage: { taskId: null }, modalScroll: 0 };
    expect(routeKey(keyContext({ ui: { ...ui, usage: { taskId: null } }, input: 'w' }))).toEqual([{ type: 'patch', patch: { usage: { taskId: null, page: 'workers' }, modalScroll: 0 } }]);
    expect(routeKey(keyContext({ ui, input: 'w' }))).toEqual([{ type: 'patch', patch: back }]);
    expect(escapeKey(keyContext({ ui, key: { ...NO_KEYS, escape: true } }))).toEqual([{ type: 'patch', patch: back }]);
    const full = opened({ limits: [{ used: 100, resets: NOW + MINUTE, minutes: 300 }] });
    expect([usageSwitchAllowed(full), usageSwitchAllowed({ ...full, ui: { ...full.ui, usage: { taskId: '159', page: 'workers' } } })]).toEqual([true, false]);
  });
});

describe('one shape for every page', () => {
  const PAGES = [{}, { page: 'details' }, { page: 'workers' }, { page: 'chat' }] as const;
  const pageAt = (base: FrameInput, page: (typeof PAGES)[number], taskId: string | null = null): FrameInput => ({ ...base, ui: { ...base.ui, usage: { taskId, ...page } } });

  it.each(PAGES)('draws nothing outside the chat at eighty columns: %o', (page) => {
    const base = { ...opened(AFTER_ANSWER), size: { columns: 80, rows: 24 } };
    const shut = rowTexts(cockpitScreen(cockpitFrom({ ...base, ui: { ...base.ui, usage: null } })));
    const drawn = rowTexts(cockpitScreen(cockpitFrom(pageAt(base, page))));
    const chat = shut.findLast((row) => row.includes('╭'))?.lastIndexOf('╭') ?? 0;
    expect(chat).toBeGreaterThan(0);
    expect(drawn).not.toEqual(shut);
    expect(drawn.map((row) => row.slice(0, chat))).toEqual(shut.map((row) => row.slice(0, chat)));
  });

  it('starts each page on its own title, with no blank row and no heading in the accent', () => {
    for (const page of PAGES) {
      const modal = cardOf(pageAt(opened(AFTER_ANSWER), page));
      expect(modal?.tight).toBe(true);
      expect(modal?.cells[0]?.[0]).toMatchObject({ ink: 't1', paint: { bold: true } });
      expect(modal?.cells.every((row) => row.length > 0)).toBe(true);
      expect(modal?.cells.flat().filter((cell) => cell.ink === 'accent' && !/^━+$/u.test(cell.text))).toEqual([]);
    }
  });

  it('says a connection has not reported once, however many workers run on it', () => {
    const silent: Meter = { limits: [] };
    const worker = (id: string, adapter: string): BoardRow => ({ ...rowOf(silent), id, workerId: `w-${id}`, adapter });
    const base = opened(undefined, null);
    const tree = restoreTree([worker('1', 'agent-x'), worker('2', 'agent-x'), worker('3', 'agent-y')]);
    const said = read(cardOf(pageAt({ ...base, live: { ...base.live, tree } }, { page: 'details' })));
    // The chat's own connection says why; each other one is a row.
    expect(said.filter((row) => row.includes('not reported'))).toEqual(['Unknown: this connection has not reported usage', 'agent-x | not reported', 'agent-y | not reported']);
    expect(said.join('\n')).not.toContain('Reported by task');
    // The chat on that same connection has said it already.
    const front = { id: base.conversation.screen.candidate, model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, paid: 'Plan Y', allowanceAdapter: 'agent-x' };
    const shared = read(cardOf(pageAt({ ...base, live: { ...base.live, tree }, fronts: { chosen: true, fronts: [front], roles: [] } }, { page: 'details' })));
    expect(shared.filter((row) => row.includes('not reported'))).toEqual(['Unknown: this connection has not reported usage', 'agent-y | not reported']);
  });
});
