// What `/mode` says of the position it set, and of the work that reads another one.
import { afterEach, describe, expect, it } from 'vitest';
import { modeSet } from './profile.js';
import { EVERY, holdSettings } from './setting.js';

describe('the mode just set', () => {
  afterEach(() => { holdSettings({}); });

  it('says that work with no sandbox still asks where it was set elsewhere, and nothing where that reads the same', () => {
    const elsewhere = { here: false, repo: '/r' };
    expect(modeSet('auto-edits', elsewhere)).toMatch(/^Mode: auto-edits · work that runs as you, with no sandbox, still asks as on manual, /u);
    expect([modeSet('manual', elsewhere), modeSet('plan', elsewhere), modeSet('auto-edits', { here: true, repo: '/r' })]).toEqual(['Mode: manual', 'Mode: plan', 'Mode: auto-edits']);
  });

  it('says nothing of it in a project whose own work stays in the sandbox', () => {
    holdSettings({ [EVERY]: { ownWork: 'sandbox' } });
    expect(modeSet('auto-edits', { here: false, repo: '/r' })).toBe('Mode: auto-edits');
  });
});
