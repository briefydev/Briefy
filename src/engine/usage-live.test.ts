// The usage card while it is open: what the chat's CLI says of its plan is drawn as it is said, by no key of yours.
import { afterEach, describe, expect, it } from 'vitest';
import type { Event } from '../core/events.js';
import { click, mount, settle, type Mounted } from './drive-fixture.js';

const front = { id: 'fake:model', model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'agent-x' };
type Said = Omit<Extract<Event, { type: 'worker.quota' }>, 'type' | 'adapter' | 'chat'>;

describe('the open usage card', () => {
  let m: Mounted | undefined;
  afterEach(() => m?.app.quit());

  /** The card opened from the bar, and what it shows once the chat's CLI said this. */
  const drawnAfter = async (said: Said): Promise<string> => {
    m = mount({ fronts: { chosen: true, fronts: [front], roles: [] } });
    await settle();
    const bar = m.frame().findIndex((row) => row.includes('auto-edits · shift+tab'));
    click(m, (m.frame()[bar] ?? '').lastIndexOf('model'), bar);
    expect(m.app.frame().join('\n')).toContain('has not reported usage');
    m.fake.emit({ type: 'worker.quota', adapter: 'agent-x', chat: true, ...said, seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    return m.app.frame().join('\n');
  };
  const resetsAt = Date.now() + 3_600_000;

  it('draws the chat’s plan as its CLI says it', async () => {
    const drawn = await drawnAfter({ status: 'allowed_warning', utilization: 0.8, resetsAt, window: 'five_hour' });
    expect(drawn).toContain('80% used');
    expect(drawn).not.toContain('has not reported usage');
  });

  it('draws every window that signal lists, and keeps the state it said of its own', async () => {
    const listed = (window: string, utilization: number) => ({ window, utilization, resetsAt, status: 'allowed' as const });
    const drawn = await drawnAfter({ status: 'rejected', utilization: null, resetsAt, window: 'seven_day', windows: [listed('seven_day', 0.4), listed('five_hour', 0.2), listed('monthly_pool', 0.8)] });
    expect(drawn).toMatch(/Weekly +limit reached/u);
    expect(drawn).toMatch(/5-hour +20% used/u);
    expect(drawn).toMatch(/monthly_pool +80% used/u);
    expect(drawn).not.toContain('share not reported');
  });
});
