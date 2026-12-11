import { describe, expect, it } from 'vitest';
import { frontList } from '../evals/frame-fixture.js';
import type { FrontListResult } from '../core/rpc.js';
import { NO_KEYS, routeKey, type Command, type KeyFlags } from '../ui/keymap.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { cockpitScreen } from '../ui/screens/cockpit.js';
import { modalHit, modalRegion } from '../ui/screens/cockpit-dialog.js';
import { MARK } from '../ui/screens/scroll.js';
import { dialogPointer } from './dialog-pointer.js';
import { pointerStand } from './loop-fixture.js';
import { modalScroller } from './modal.js';
import { candidates, frontPaid } from '../providers/index.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';

const LIST: FrontListResult = { ...frontList(), fronts: Array.from({ length: 45 }, (_, i) => ({
  id: `fixture:${String(i)}`, model: `model-${String(i).padStart(2, '0')}`, short: `model-${String(i).padStart(2, '0')}`,
  mark: '', quota: i < 19 ? 'plan' : 'api', priced: true, selected: i === 0,
})), keys: [{ vendor: 'fake', name: 'Last API key', state: 'none', source: '' }] };

const open = (size: { readonly cols: number; readonly rows: number }) => {
  const { s, build } = pointerStand({ size });
  s.set({ extra: { ...s.state().extra, fronts: LIST } });
  s.patch({ picking: true, pick: -1 });
  const modal = modalScroller(s);
  const taken: Command[] = [];
  const run = (c: Command): void => {
    if (c.type === 'scroll-modal') {
      modal.scroll(c.by, c.unit);
      return;
    }
    if (c.type === 'patch') s.patch(c.patch);
    else taken.push(c);
  };
  const mouse = build({ ...dialogPointer(s, () => run), scrollModal: modal.scroll });
  const key = (flags: Partial<KeyFlags>): void => { for (const c of routeKey(s.keyContext('', { ...NO_KEYS, ...flags }))) run(c); };
  const frame = (): readonly string[] => cockpitScreen(cockpitFrom(s.frame())).rows.map((r) => r.cells.map((c) => c.text).join(''));
  const atTop = () => ({ pick: s.state().ui.pick, visible: frame().some((row) => row.includes('model-00')) });
  /** Whether a row with `text` is drawn — under the bar, with `barred`. */
  const shows = (text: string, barred = false): boolean => frame().some((row) => row.includes(text) && (!barred || row.includes('❯')));
  const click = (x: number, y: number): void => {
    const cell = `${String(x + 1)};${String(y + 1)}`;
    mouse(`\u001b[<0;${cell}M`);
    mouse(`\u001b[<0;${cell}m`);
  };
  return { s, mouse, click, key, frame, taken, atTop, shows };
};

/** Whether a dialog wears its scroll mark: its right border drawn heavy (`dialog-box.ts`). Read right of the sidebar,
 *  whose own drag handle is the same glyph on its edge column. The track is no glyph to look for — it is a blank cell
 *  since the markers were simplified (2026-11-11), and a test that looked for it matched every row of every frame. */
const PAST_SIDEBAR = 40;
const marked = (rows: readonly string[]): boolean => rows.some((row) => row.includes(MARK.whole, PAST_SIDEBAR));

/** The last row: after 45 models and the key offer, the model on this machine, offered where none is listed (2026-12-11). */
const LAST = 46;

describe.each([{ cols: 80, rows: 24 }, { cols: 120, rows: 35 }])('a tall model picker at $cols × $rows', (size) => {
  it('wheel reaches every API row and key offer, clamps at either end, and leaves the model unchanged', () => {
    const { s, mouse, frame, taken, atTop, shows } = open(size);
    const paneScroll = s.state().ui.cockpit;
    expect(shows('model-44')).toBe(false);
    expect(marked(frame())).toBe(true);
    for (let i = 0; i < 30; i += 1) mouse('\u001b[<65;40;8M');
    // The last row is the model on this machine, offered where none is listed (2026-12-11).
    expect(s.state().ui.pick).toBe(LAST);
    expect([shows('model-44'), shows('+ Last API key'), shows('Ollama · get a model')]).toEqual([true, true, true]);
    expect(taken).toEqual([]);
    expect(s.state().ui.cockpit).toEqual(paneScroll);
    expect(s.state().extra.fronts?.fronts[0]?.selected).toBe(true);
    for (let i = 0; i < 30; i += 1) mouse('\u001b[<64;40;8M');
    expect(atTop()).toEqual({ pick: 0, visible: true });
  });

  it('page keys and Home/End keep the highlighted choice visible, including after an arrow step', () => {
    const { s, key, atTop, shows } = open(size);
    key({ pageDown: true });
    expect(s.state().ui.pick).toBeGreaterThan(0);
    key({ end: true });
    expect([s.state().ui.pick, shows('Ollama · get a model', true)]).toEqual([LAST, true]);
    key({ upArrow: true });
    expect(shows('+ Last API key', true)).toBe(true);
    key({ upArrow: true });
    expect(shows('model-44', true)).toBe(true);
    key({ pageUp: true });
    expect(s.state().ui.pick).toBeLessThan(44);
    key({ home: true });
    expect(atTop()).toEqual({ pick: 0, visible: true });
  });

  it('the page control in the legend pages the list when clicked', () => {
    const { s, frame, click, taken } = open(size);
    const y = frame().findIndex((row) => row.includes('pgup/pgdn'));
    const x = frame()[y]?.indexOf('pgup/pgdn') ?? -1;
    expect(y).toBeGreaterThan(0);
    click(x, y);
    expect(s.state().ui.pick).toBeGreaterThan(0);
    expect(taken).toEqual([]);
  });

  it('a click on a scrolled API model takes the visible model, and a group heading takes nothing', () => {
    const { s, key, frame, click, taken } = open(size);
    key({ end: true });
    const y = frame().findIndex((row) => row.includes('model-44'));
    const view = cockpitFrom(s.frame());
    const x = frame()[y]?.indexOf('model-44') ?? -1;
    const hit = modalHit(view, size, x, y);
    expect(hit?.hit.kind).toBe('row');
    click(x, y);
    expect(taken).toContainEqual({ type: 'pick', index: 44, role: 'front' });
    expect(modalRegion(view, size)?.total).toBeGreaterThan(modalRegion(view, size)?.shown ?? 0);
    s.patch({ pick: 19 });
    const heading = frame().findIndex((row) => row.includes('API keys'));
    const headingColumn = frame()[heading]?.indexOf('API keys') ?? -1;
    expect(heading).toBeGreaterThan(0);
    click(headingColumn, heading);
    expect(taken).toHaveLength(1);
  });

  it.each([false, null])('a row says signedIn=%s in its own words, with no line under it, and keys and scrolled clicks retain candidate indices', (signedIn) => {
    const { s, key, frame, click, taken } = open(size);
    s.set({ extra: { ...s.state().extra, fronts: { ...LIST, fronts: LIST.fronts.map((x, i) => i === 0 ? { ...x, login: { signedIn, billing: null, plan: null } } : x) } } });
    const rows = frame();
    expect(rows.some((row) => row.includes(signedIn === false ? 'signed out' : 'uses its own sign-in'))).toBe(true);
    expect(rows.join('\n')).not.toMatch(/Sign in with this CLI|Could not confirm sign-in|payment unknown/u);
    expect(click).toBeTypeOf('function');
    expect(taken).toEqual([]);
    key({ downArrow: true });
    key({ return: true });
    expect(taken).toEqual([{ type: 'pick', index: 1, role: 'front' }]);
    key({ end: true });
    const last = frame();
    const apiY = last.findIndex((row) => row.includes('model-44'));
    expect(apiY).toBeGreaterThan(0);
    click(last[apiY]?.indexOf('model-44') ?? -1, apiY);
    expect(taken).toEqual([{ type: 'pick', index: 1, role: 'front' }, { type: 'pick', index: 44, role: 'front' }]);
    expect(s.state().extra.fronts?.fronts[0]?.selected).toBe(true);
  });
});

it('a short model picker has no scrollbar', () => {
  const { s, frame } = open({ cols: 120, rows: 35 });
  s.set({ extra: { ...s.state().extra, fronts: frontList() } });
  const view = cockpitFrom(s.frame());
  expect(view.modals?.at(-1)?.id).toBe('picker');
  // Nothing to scroll, and no mark drawn on the box's border.
  const region = modalRegion(view, { cols: 120, rows: 35 });
  expect(region === null || region.total <= region.shown).toBe(true);
  expect(marked(frame())).toBe(false);
});

it('draws installed ACP fronts in the plans group and leaves absent transports out', () => {
  const { s, frame } = open({ cols: 120, rows: 35 });
  const rows = (installed: readonly string[]) => candidates(NOTHING_SIGNED_IN, {
    cwd: '/repo', prefix: '', tools: [], dispatch: () => Promise.reject(new Error('picker cannot call a tool')),
    ownCalls: () => true, acpBin: (id) => installed.includes(id) ? `/installed/${id}` : null,
  }).map((c) => ({ ...c, selected: false, paid: frontPaid(c) }));
  s.set({ extra: { ...s.state().extra, fronts: { chosen: true, fronts: rows(['cursor', 'copilot']), roles: [] } } });
  const shown = frame().join('\n');
  expect(shown).toContain('your plans');
  expect(shown).toMatch(/1\. Cursor\s+◇/u);
  expect(shown).toMatch(/2\. Copilot\s+◇/u);
  expect(shown).not.toContain('· installed CLI');
  s.set({ extra: { ...s.state().extra, fronts: { chosen: true, fronts: rows(['cursor']), roles: [] } } });
  expect(frame().join('\n')).toMatch(/1\. Cursor\s+◇/u);
  expect(frame().join('\n')).not.toContain('Copilot');
});
