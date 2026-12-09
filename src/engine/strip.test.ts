// The tab strip scrolled by hand (the owner, 2026-10-05: "the left and right arrow icon in the tab is not working … i am
// unable to scroll the tabs if there are more"). `<` and `>` were drawn and answered nothing; the wheel over the strip
// moved nothing. Both move it a tab at a time now, read off the strip the frame drew.
import { describe, expect, it } from 'vitest';
import { newTab, selectedIn, type Cockpit } from '../ui/cockpit-tree.js';
import { stripScrollOf } from '../ui/tab-strip.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { tabColumnsOf } from '../ui/screens/cockpit-tabs.js';
import { pointerStand, rectsIn, sgrReport } from './loop-fixture.js';

const WIDE = { cols: 120, rows: 30 };
const PRESS = 0;
const WHEEL_DOWN = 65;
const WHEEL_UP = 64;

/** Twelve tabs, the first in front: more than the strip can show at this width. */
const many = (c: Cockpit): Cockpit => {
  let at: Cockpit = { ...c, tabs: [], front: true };
  for (let i = 0; i < 12; i += 1) at = selectedIn(newTab(at, { label: `#${String(140 + i)}` }), String(140 + i));
  return { ...at, at: 0, front: false };
};

const standing = () => {
  const p = pointerStand({ size: WIDE });
  p.s.patch({ cockpit: many(p.s.state().ui.cockpit) });
  const report = p.build();
  const strip = rectsIn(p.s).tabbar;
  const columns = () => tabColumnsOf(cockpitFrom(p.s.frame()).tabs, strip);
  const press = (id: string): void => {
    const col = columns().find((c) => c.id === id);
    if (col === undefined) throw new Error(`${id} is not on the strip`);
    report(sgrReport(PRESS, col.from + 1, strip.y));
    report(sgrReport(PRESS, col.from + 1, strip.y, 'm'));
  };
  const shown = (): readonly string[] => columns().map((c) => c.id).filter((id) => id === 'briefy' || id.startsWith('t'));
  const scroll = (): ReturnType<typeof stripScrollOf> => stripScrollOf(p.s.state().ui.cockpit);
  return { ...p, report, strip, press, shown, scroll };
};

describe('the tab strip, scrolled by hand', () => {
  it('has `<` and `>` to press once it overflows, and each moves it a tab', () => {
    const t = standing();
    const first = t.shown();
    expect(first.length).toBeLessThan(13);
    t.press('>');
    expect(t.scroll()).toEqual({ scroll: 1 });
    // The Briefy tab stays at the left (task row 78); the tabs after it move one.
    expect(t.shown().slice(0, 2)).toEqual(['briefy', first[2]]);
    t.press('<');
    expect(t.scroll()).toEqual({ scroll: 0 });
    // Never past its first tab.
    t.press('<');
    expect(t.scroll()).toEqual({ scroll: 0 });
  });

  it('moves with the wheel over it, a tab a notch, and a burst is not a fling', () => {
    const t = standing();
    t.at(0);
    t.report(sgrReport(WHEEL_DOWN, t.strip.x + 20, t.strip.y));
    t.report(sgrReport(WHEEL_DOWN, t.strip.x + 20, t.strip.y));
    expect(t.scroll()).toEqual({ scroll: 1 });
    t.at(500);
    t.report(sgrReport(WHEEL_UP, t.strip.x + 20, t.strip.y));
    expect(t.scroll()).toEqual({ scroll: 0 });
  });

  it('lets the hand scroll go once another tab comes to the front', () => {
    const t = standing();
    t.press('>');
    t.s.patch({ cockpit: { ...t.s.state().ui.cockpit, at: 5 } });
    expect(t.scroll()).toEqual({});
  });
});
