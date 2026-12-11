// The update pill on the whole screen (the owner, 2026-12-11: Ghostty's, "in the bottom right of the terminal"): the
// daemon's `update.changed` drawn at the status line's right end in a real client, and a press on it sending `/update`.
import { describe, expect, it } from 'vitest';
import { asStamped } from '../core/events.js';
import { clickOn, mount } from './drive-fixture.js';
import { until } from './loop-fixture.js';

describe('the update pill in a running client', () => {
  it('stands at the bottom right as the daemon says, and a press runs /update', async () => {
    const m = mount();
    try {
      m.fake.emit(asStamped({ type: 'update.changed', shown: { kind: 'out', version: '0.2.0', how: '' } }, { seq: 9 }));
      await until(() => m.frame().some((row) => row.includes('0.2.0 available')));
      const rows = m.frame();
      const at = rows.findIndex((row) => row.includes('0.2.0 available'));
      // On the status line under the composer — the screen's last row but its border — after its last word, flush with
      // the dock's right edge; a pane beside the dock keeps its own rows.
      expect(at).toBe(rows.length - 2);
      expect(rows[at]).toMatch(/model +↑ 0\.2\.0 available +│/u);
      clickOn(m, '0.2.0 available');
      await until(() => m.fake.asked.some((a) => a.method === 'turn.run' && JSON.stringify(a.params).includes('"/update"')));
      m.fake.emit(asStamped({ type: 'update.changed', shown: null }, { seq: 10 }));
      await until(() => !m.frame().some((row) => row.includes('available')));
    } finally { m.app.quit(); }
  });

  it('stands from the first frame where the status the window launched on already says it', async () => {
    const m = mount({ update: { kind: 'failed', version: '0.2.0', how: 'the binary did not download' } });
    try {
      await until(() => m.frame().some((row) => row.includes('✕ update failed')));
    } finally { m.app.quit(); }
  });
});
