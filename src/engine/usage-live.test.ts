// The usage card while it is open: what the chat's CLI says of its plan is drawn as it is said, by no key of yours.
import { afterEach, describe, expect, it } from 'vitest';
import type { Event } from '../core/events.js';
import { click, mount, settle, type Mounted } from './drive-fixture.js';

const front = { id: 'fake:model', model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'agent-x' };
const keyFront = { ...front, id: 'fake:key', model: 'key-model', short: 'key-model', quota: 'api' as const, selected: false, paid: 'API key', allowanceAdapter: undefined };
type Said = Omit<Extract<Event, { type: 'worker.quota' }>, 'type' | 'adapter' | 'chat'>;

describe('the open usage card', () => {
  let m: Mounted | undefined;
  /** The day's money as the daemon stands, and how often it was asked. */
  let spentUsd = 2.52, asked = 0, askedChat = 0;
  const answer = (method: string): unknown => {
    if (method === 'chat.usage') {
      askedChat += 1;
      return { rows: [{ path: 'fake:model', model: 'front-model', mine: true, calls: askedChat, untold: 0, sent: askedChat * 12_000, cached: 0, output: 3_000, costUsd: 0, listUsd: 0.42 }], newest: null };
    }
    if (method !== 'status') return null;
    asked += 1;
    return { candidate: 'fake:model', prefixHash: '', busy: false, pending: [], day: { spentUsd, ceilingUsd: 20 } };
  };
  afterEach(() => {
    m?.app.quit();
    spentUsd = 2.52;
  });

  const open = async (on: Mounted): Promise<void> => {
    const bar = on.frame().findIndex((row) => row.includes('▸ auto-edits')), row = on.frame()[bar] ?? '';
    click(on, Math.max(row.lastIndexOf('model'), row.lastIndexOf('ctx ')), bar);
    await settle();
  };

  /** The card opened from the bar, and what it shows once the chat's CLI said this. */
  const drawnAfter = async (said: Said): Promise<string> => {
    m = mount({ answer, fronts: { chosen: true, fronts: [front], roles: [] } });
    await settle();
    await open(m);
    expect(m.app.frame().join('\n')).toMatch(/Plan +not reported/u);
    m.fake.emit({ type: 'worker.quota', adapter: 'agent-x', chat: true, ...said, seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    return m.app.frame().join('\n');
  };
  const resetsAt = Date.now() + 3_600_000;
  /** One turn of the chat ended, and what is drawn after it. */
  const turn = async (seq: number): Promise<string> => {
    m?.fake.emit({ type: 'turn.done', turnId: `t${String(seq)}`, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq, at: Date.now(), repo: '/r/triage' });
    await settle();
    return m?.app.frame().join('\n') ?? '';
  };

  it('draws the chat’s plan as its CLI says it', async () => {
    const drawn = await drawnAfter({ status: 'allowed_warning', utilization: 0.8, resetsAt, window: 'five_hour' });
    expect(drawn).toMatch(/5-hour .*80%/u);
    expect(drawn).not.toContain('not reported │');
    expect(drawn).not.toMatch(/Plan +not reported/u);
  });

  it('draws every window that signal lists, and keeps the state it said of its own', async () => {
    const listed = (window: string, utilization: number) => ({ window, utilization, resetsAt, status: 'allowed' as const });
    const drawn = await drawnAfter({ status: 'rejected', utilization: null, resetsAt, window: 'seven_day', windows: [listed('seven_day', 0.4), listed('five_hour', 0.2), listed('monthly_pool', 0.8)] });
    expect(drawn).toMatch(/Weekly +limit reached/u);
    expect(drawn).toMatch(/5-hour .*20%/u);
    expect(drawn).toMatch(/monthly_pool .*80%/u);
  });

  it('draws the newest word on the plan in the next frame, a worker’s as the chat’s own', async () => {
    const weekly = (): string | undefined => /Weekly +\S+ +(\d+)%/u.exec(m?.app.frame().join('\n') ?? '')?.[1];
    const worker = async (seq: number, said: Partial<Said>): Promise<string | undefined> => {
      m?.fake.emit({ type: 'worker.quota', adapter: 'agent-x', status: 'allowed_warning', utilization: null, resetsAt, window: 'seven_day', ...said, seq, at: Date.now(), repo: '/r/other' });
      await settle();
      return weekly();
    };
    await drawnAfter({ status: 'allowed_warning', utilization: 0.86, resetsAt, window: 'seven_day' });
    expect(weekly()).toBe('86');
    expect(await worker(2, { utilization: 0.91 })).toBe('91');
    // A room's refusal and a key's own spend limit say nothing of the plan's windows.
    expect(await worker(3, { status: 'rejected', resetsAt: null, window: 'unknown' })).toBe('91');
    expect(await worker(4, { status: 'rejected', window: 'api usage limit' })).toBe('91');
    expect(m?.app.frame().join('\n')).not.toContain('limit reached');
    expect(await worker(5, { utilization: 0.92, windows: [{ window: 'five_hour', status: 'allowed', utilization: 0.3, resetsAt }] })).toBe('92');
    expect(m?.app.frame().join('\n')).toMatch(/5-hour .*30%/u);
    // A worker on another model reports that model's own limit: the chat is not held by it.
    expect(await worker(6, { utilization: 0.97, window: 'seven_day_opus' })).toBe('92');
    expect(m?.app.frame().join('\n')).not.toMatch(/Opus|97%/u);
  });

  it('reads the day’s money as it opens and after each turn, and once a turn when closed, for the bar', async () => {
    expect(await drawnAfter({ status: 'allowed', utilization: 0.1, resetsAt, window: 'five_hour' })).toMatch(/Last 24h .*13% +\$2\.52 of \$20\.00/u);
    spentUsd = 5;
    expect(await turn(2)).toMatch(/Last 24h .*25% +\$5\.00 of \$20\.00/u);
    m?.term.feed('\u001b[27u');
    await settle();
    const before = asked;
    expect(await turn(3)).not.toContain('Last 24h');
    expect(asked).toBe(before + 1);
    const worked = async (seq: number, costUsd: number): Promise<number> => {
      m?.fake.emit({ type: 'worker.usage', taskId: '9', workerId: 'w9', usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 }, contextTokens: 10, costUsd, model: null, window: null, seq, at: Date.now(), repo: '/r/triage' });
      await settle();
      return asked;
    };
    expect(await worked(5, 0)).toBe(before + 1);
    expect(await worked(6, 0.4)).toBe(before + 2);
  });

  it('reads this chat’s calls only while their page is open, again after each turn', async () => {
    await drawnAfter({ status: 'allowed', utilization: 0.1, resetsAt, window: 'five_hour' });
    await turn(2);
    const before = askedChat;
    m?.term.feed('m');
    await settle();
    expect(m?.app.frame().join('\n')).toContain('Sub-agents count under');
    expect(askedChat).toBe(before + 1);
    expect(await turn(3)).toMatch(new RegExp(`${String((before + 2) * 12)}k .*≈\\$0\\.42`, 'u'));
    m?.term.feed('a');
    await settle();
    expect(m?.app.frame().join('\n')).toContain('Every call is counted');
    await turn(4);
    expect(askedChat).toBe(before + 3);
    m?.term.feed('m');
    await settle();
    await turn(5);
    expect(askedChat).toBe(before + 3);
  });

  it('is about the model you switched to at once: no plan of the one you left, its context not known yet', async () => {
    m = mount({ answer, fronts: { chosen: true, fronts: [{ ...front, paid: 'Max plan' }, keyFront], roles: [] } });
    await settle();
    m.fake.emit({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, held: 92_000, window: 200_000, seq: 1, at: Date.now(), repo: '/r/triage' });
    m.fake.emit({ type: 'worker.quota', adapter: 'agent-x', status: 'allowed', utilization: 0.6, resetsAt, window: 'five_hour', chat: true, seq: 2, at: Date.now(), repo: '/r/triage' });
    await settle();
    await open(m);
    const before = m.app.frame().join('\n');
    expect(before).toMatch(/Context .*46% .*92k of 200k/u);
    expect(before).toMatch(/5-hour .*60%/u);
    m.fake.emit({ type: 'front.selected', candidate: 'fake:key', reason: 'picked', seq: 3, at: Date.now(), repo: '/r/triage' });
    await settle();
    const after = m.app.frame().join('\n');
    expect(after).toMatch(/key-model · API key/u);
    expect(after).toMatch(/Context +not reported/u);
    expect(after).not.toMatch(/5-hour|Weekly|Plan /u);
  });

  it('keeps every reading whole when the terminal is made narrow and wide again', async () => {
    await drawnAfter({ status: 'allowed', utilization: 0.62, resetsAt, window: 'five_hour' });
    for (const cols of [80, 60, 140]) {
      m?.term.resize({ cols, rows: 30 });
      await settle();
      const drawn = m?.app.frame().join('\n') ?? '';
      for (const reading of ['62%', '13%', '$2.52 of $20.00', 'resets ', 'No workers running', 'esc close']) expect(drawn, `${String(cols)} columns`).toContain(reading);
    }
  });

  it('at 80 columns with workers running, keeps the gauge on the bar to open the card by, right after a switch too', async () => {
    const running = { id: '7', at: Date.now(), updatedAt: Date.now(), brief: 'job', mode: 'implement', state: 'running' as const, workerId: 'w-7', adapter: 'agent-x', model: 'm', contextTokens: 0, costUsd: 0, lastAction: 'Editing a.ts', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: '/w', branch: 'feat/7', report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: '', name: '' };
    m = mount({ answer, board: [running], fronts: { chosen: true, fronts: [front, keyFront], roles: [] }, size: { cols: 80, rows: 24 } });
    await settle();
    m.fake.emit({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, held: 92_000, window: 200_000, seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    expect(m.app.frame().find((row) => row.includes('▸ auto-edits'))).toMatch(/ctx ━+ 46%/u);
    await open(m);
    expect(m.app.frame().join('\n')).toContain('1 worker running');
    m.term.feed('\u001b[27u');
    m.fake.emit({ type: 'front.selected', candidate: 'fake:key', reason: 'picked', seq: 2, at: Date.now(), repo: '/r/triage' });
    await settle();
    const bar = m.app.frame().findIndex((row) => row.includes('▸ auto-edits')), row = m.app.frame()[bar] ?? '';
    expect(row).toMatch(/ctx(?! ━| \d)/u);
    expect(m.app.frame().join('\n')).not.toContain('1 worker running');
    click(m, row.lastIndexOf('ctx'), bar);
    await settle();
    expect(m.app.frame().join('\n')).toMatch(/Context +not reported/u);
  });
});
