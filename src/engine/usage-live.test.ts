// The usage card while it is open: what the chat's CLI says of its plan is drawn as it is said, by no key of yours.
import { afterEach, describe, expect, it } from 'vitest';
import { click, mount, settle, type Mounted } from './drive-fixture.js';

const front = { id: 'fake:model', model: 'front-model', mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, allowanceAdapter: 'agent-x' };

describe('the open usage card', () => {
  let m: Mounted | undefined;
  afterEach(() => m?.app.quit());

  it('draws the chat’s plan as its CLI says it', async () => {
    m = mount({ fronts: { chosen: true, fronts: [front], roles: [] } });
    await settle();
    const bar = m.frame().findIndex((row) => row.includes('auto-edits · shift+tab'));
    click(m, (m.frame()[bar] ?? '').lastIndexOf('model'), bar);
    expect(m.app.frame().join('\n')).toContain('has not reported usage');
    m.fake.emit({ type: 'worker.quota', adapter: 'agent-x', status: 'allowed_warning', utilization: 0.8, resetsAt: Date.now() + 3_600_000, window: 'five_hour', chat: true, seq: 1, at: Date.now(), repo: '/r/triage' });
    await settle();
    const drawn = m.app.frame().join('\n');
    expect(drawn).toContain('80% used');
    expect(drawn).not.toContain('has not reported usage');
  });
});
