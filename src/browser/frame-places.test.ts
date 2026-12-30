// A frame with a border and padding draws its page inside both. A row of that page is placed in the window where it is
// drawn, one frame deep and two, and the browser's own press at the row's centre lands on it.
import { expect } from 'vitest';
import { serveApp } from '../evals/app-fixture.js';
import { evaluate } from '../evals/browser-fixture.js';
import { attachTab, onStand, tabRead } from '../evals/browser-stand.js';
import { held } from '../evals/kit.js';
import { onHost } from '../workers/jail-fixture.js';

/** Wide enough that a row placed by the frame's border alone sits wholly off its button. */
const FRAMED = 'display:block;margin:0;border:12px solid #999;padding:40px';
const BUTTON = 'display:block;margin:0;padding:0;border:0;width:40px;height:20px';
const doc = (title: string, body: string): string => `<!doctype html><title>${title}</title><style>body{margin:0}</style>${body}<script>
document.querySelector('button').onclick = (e) => { top.hits = [...(top.hits ?? []), e.target.textContent + (e.isTrusted ? '' : ' by script')]; };
</script>`;
const PAGES = {
  '/': `<!doctype html><title>Frames</title><style>body{margin:0}</style><iframe src="/one" title="One" style="${FRAMED};width:400px;height:320px"></iframe>`,
  '/one': doc('One', `<button style="${BUTTON}">Deep</button><iframe src="/two" title="Two" style="${FRAMED};width:200px;height:120px"></iframe>`),
  '/two': doc('Two', `<button style="${BUTTON}">Deepest</button>`),
};

/** The browser's own press at a point of the window. */
const pressed = async (chrome: Parameters<typeof evaluate>[0], page: Parameters<typeof evaluate>[1], at: { readonly x: number; readonly y: number }): Promise<void> => {
  for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]] as const) await chrome.cdp.call('Input.dispatchMouseEvent', { ...at, type, button: 'left', buttons, clickCount: 1 }, page.sessionId);
};

onHost('a row inside a padded frame is placed where it is drawn, one frame deep and two', async () => {
  const groups = await onStand('frame-places', () => serveApp({ routes: PAGES }), (s, chrome, f) => [['padded', async () => {
    const read = await tabRead(s, `${f.origin}/`);
    if (!read.ok) throw new Error(read.error);
    const { tab } = read.value, page = await attachTab(chrome, `${f.origin}/`);
    if (page === null) throw new Error('the page was not found');
    try {
      const look = await tab.look();
      if (!look.ok) throw new Error(look.error);
      const rows = look.value.kept.refs.filter((r) => r.role === 'button').map((r) => r.box);
      // One frame: its border and padding, 12 + 40. Two: those again, below the 20 of the first button.
      expect(rows).toEqual([{ x: 52, y: 52, w: 40, h: 20 }, { x: 104, y: 124, w: 40, h: 20 }]);
      for (const box of rows) await pressed(chrome, page, { x: box.x + box.w / 2, y: box.y + box.h / 2 });
      expect(await evaluate(chrome, page, 'window.hits')).toEqual(['Deep', 'Deepest']);
      return held([['each row is pressed where the tree places it', true]]);
    } finally { tab.close(); }
  }] as const]);
  expect(groups.map((g) => g.samples.map(({ ok }) => ok))).toEqual([[true]]);
}, 120_000);
