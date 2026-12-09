import { expect, it, vi } from 'vitest';
import { pointerStand, sgrReport } from './loop-fixture.js';
import { createMenus } from './menus.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { targetAt } from '../ui/screens/cockpit-hit.js';
import { menuRect } from '../ui/screens/cockpit-dialog.js';
import { routeKey } from '../ui/keymap.js';
import { keyContext, NO_KEYS } from '../evals/kit.js';

it('opens from the header, selects Idle, and dismisses without changing the filter', () => {
  const { s, build, painter } = pointerStand({ size: { cols: 80, rows: 24 } });
  expect(s.state().ui.crewFilter).toBe('working');
  const menus = createMenus(s, { call: vi.fn(), runLine: vi.fn(), apply: vi.fn(), attach: vi.fn(), clip: vi.fn(), link: vi.fn(), say: vi.fn(), crew: () => [] });
  const pointer = build({ runMenu: menus.run });
  const size = { cols: 80, rows: 24 };
  const view = cockpitFrom(s.frame());
  let hit: { x: number; y: number } | undefined;
  for (let y = 0; y < size.rows; y++) for (let x = 0; x < 25; x++) {
    if (targetAt(view, x, y, size)?.kind === 'crewCount') hit = { x, y };
  }
  if (hit === undefined) throw new Error('missing dropdown');
  painter.paintNow();
  pointer(sgrReport(0, hit.x, hit.y));
  const open = s.state().ui.rowMenu;
  expect(open).toMatchObject({ kind: 'crewFilter', selected: 'working' });
  const menu = cockpitFrom(s.frame()).menu;
  if (menu === undefined) throw new Error('missing menu');
  expect(menu.items.join('\n')).toContain('Idle');
  const rect = menuRect(menu, size);
  expect(rect.y + rect.h).toBeLessThanOrEqual(size.rows);
  painter.paintNow();
  pointer(sgrReport(0, rect.x + 2, rect.y + 3));
  expect(s.state().ui.crewFilter).toBe('idle');
  expect(s.state().ui.rowMenu).toBeNull();
  expect(s.state().ui.cockpitAt.workers).toBe(0);
  pointer(sgrReport(0, hit.x, hit.y));
  painter.paintNow();
  pointer(sgrReport(0, 70, 1));
  expect(s.state().ui.rowMenu).toBeNull();
  expect(s.state().ui.crewFilter).toBe('idle');
});

it('arrow keys move within the menu, Enter selects, and Escape closes it', () => {
  const menu = { kind: 'crewFilter', selected: 'working', at: 0, x: 9, y: 12 } as const;
  const base = keyContext();
  const press = (key: Partial<typeof NO_KEYS>) => routeKey(keyContext({ key: { ...NO_KEYS, ...key }, ui: { ...base.ui, rowMenu: menu } }));
  expect(press({ downArrow: true })).toContainEqual({ type: 'patch', patch: { rowMenu: { ...menu, at: 1 } } });
  expect(press({ return: true })).toContainEqual({ type: 'row-menu', menu, item: 0 });
  expect(press({ escape: true })).toContainEqual({ type: 'patch', patch: { rowMenu: null } });
});
