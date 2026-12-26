// The update pill on the whole screen (the owner, 2026-12-11: Ghostty's, "in the bottom right of the terminal"): the
// daemon's `update.changed` drawn at the status line's right end in a real client, and a press on it sending its line.
import { describe, expect, it, vi } from 'vitest';
import { UI } from '../core/budgets.js';
import { emptyExtra, type Extra } from '../ui/live.js';
import { showUpdate, updateSeen } from './update-shown.js';
import { asStamped } from '../core/events.js';
import { clickOn, mount } from './drive-fixture.js';
import { until } from './loop-fixture.js';

describe('the update pill in a running client', () => {
  it('stands at the bottom right as the daemon says, and a press runs /update', async () => {
    const m = mount();
    try {
      m.fake.emit(asStamped({ type: 'update.changed', shown: { kind: 'out', version: '0.2.0', how: 'npm i -g briefy' } }, { seq: 9 }));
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

  it('updates the agents on a press while it counts their updates', async () => {
    const m = mount({ update: { kind: 'agents', version: '2 agent updates', how: '/update agents' } });
    try {
      await until(() => m.frame().some((row) => row.includes('2 agent updates')));
      clickOn(m, '2 agent updates');
      await until(() => m.fake.asked.some((a) => a.method === 'turn.run' && JSON.stringify(a.params).includes('"/update agents"')));
    } finally { m.app.quit(); }
  });

  it('stands from the first frame where the status the window launched on already says it', async () => {
    const m = mount({ update: { kind: 'failed', version: '0.2.0', how: 'the binary did not download' } });
    try {
      await until(() => m.frame().some((row) => row.includes('✕ Update failed')));
    } finally { m.app.quit(); }
  });

  // The owner, 2026-12-11: "updated pill should be removed after few seconds, but its staying on screen all the time".
  it('takes "updated" away a corner card\'s time after it came, and never brings that one back; the rest stand', () => {
    vi.useFakeTimers();
    try {
      let x: Extra = emptyExtra;
      let focused = true;
      const s = { setExtra: (f: (e: Extra) => Extra): void => { x = f(x); }, focused: () => focused };
      const updated = { kind: 'updated' as const, version: '0.2.0', how: '' };
      showUpdate(s, updated);
      vi.advanceTimersByTime(UI.toastMs - 1);
      expect(x.update).toEqual(updated);
      vi.advanceTimersByTime(1);
      expect(x.update).toBeNull();
      showUpdate(s, updated);
      expect(x.update).toBeNull();
      const out = { kind: 'out' as const, version: '0.3.0', how: '' };
      showUpdate(s, out);
      vi.advanceTimersByTime(UI.toastMs * 10);
      expect(x.update).toEqual(out);
      showUpdate(s, undefined);
      expect(x.update).toEqual(out);
      // Come while the window was away, its time starts when the window has the keys again (VS Code's toasts wait so).
      focused = false;
      const later = { kind: 'updated' as const, version: '0.4.0', how: '' };
      showUpdate(s, later);
      vi.advanceTimersByTime(UI.toastMs * 10);
      expect(x.update).toEqual(later);
      focused = true;
      updateSeen();
      vi.advanceTimersByTime(UI.toastMs);
      expect(x.update).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
