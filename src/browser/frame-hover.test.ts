import { describe, expect, it } from 'vitest';
import { centreShown, movedHovers, placedIn } from './frame-hover.js';
import type { Snapshot } from './frames.js';
import type { Answer, Ref } from './protocol.js';

type RunAnswer = Extract<Answer, { of: 'run' }>;

const view = { w: 800, h: 600 };
const row = (ref: string, role: string, name: string, box = { x: 100, y: 100, w: 80, h: 20 }): Ref => ({ ref, role, name, box });
const tree = (refs: readonly Ref[], o: { readonly unseen?: true } = {}): Snapshot => ({ of: 'snapshot', refs: [...refs], text: '', more: 0, ...(o.unseen === true ? {} : { view }) });
const hover = { step: 'hover', role: 'button', name: 'Export' } as const;

describe('a hover moved to another frame, placed by the merged tree', () => {
  it('presses only a centre inside the window the tree was read in', () => {
    expect([
      centreShown({ x: 100, y: 100, w: 80, h: 20 }, view),
      centreShown({ x: 790, y: 100, w: 40, h: 20 }, view),
      centreShown({ x: -30, y: 100, w: 40, h: 20 }, view),
      centreShown({ x: 100, y: 595, w: 40, h: 20 }, view),
      centreShown({ x: 100, y: 100, w: 80, h: 20 }, undefined),
    ]).toEqual([true, false, false, false, false]);
  });

  it('takes the one row of that frame with the role and the name, compared as the runner compares them, else none', () => {
    const inFrame = row('f2.e4', 'button', 'Export'), atTop = row('e9', 'button', 'Export', { x: 0, y: 0, w: 10, h: 10 });
    expect(placedIn(hover, 2, tree([atTop, inFrame]))).toEqual(inFrame.box);
    expect(placedIn({ ...hover, name: '  export ' }, 2, tree([inFrame]))).toEqual(inFrame.box);
    expect([
      placedIn(hover, 3, tree([atTop, inFrame])),
      placedIn(hover, 2, tree([inFrame, row('f2.e5', 'button', 'Export')])),
      placedIn(hover, 2, tree([row('f2.e4', 'link', 'Export')])),
      placedIn(hover, 2, tree([row('f2.e4', 'button', 'Export all')])),
      placedIn(hover, 2, tree([row('f2.e4', 'button', 'Export', { x: 900, y: 100, w: 80, h: 20 })])),
      placedIn(hover, 2, tree([inFrame], { unseen: true })),
    ]).toEqual([null, null, null, null, null, null]);
  });

  it('keeps a moved hover while only waits and checks follow it, and not past another act or for a click', () => {
    const refused: RunAnswer = { of: 'run', done: 1, error: '', facts: [], untrusted: 0 }, end: RunAnswer = { of: 'run', done: 3, error: '', facts: [] };
    const wait = { step: 'wait', signal: 'idle' } as const, click = { step: 'click', role: 'button', name: 'As SVG' } as const;
    const kept = movedHovers();
    kept.moved(hover, refused, { at: 0, frame: 2 });
    kept.ran([wait], 1);
    expect(kept.held(end).untrusted).toBe(0);
    const passed = movedHovers();
    passed.moved(hover, refused, { at: 0, frame: 2 });
    passed.ran([click, wait], 2);
    expect(passed.held(end).untrusted).toBeUndefined();
    const clicked = movedHovers();
    clicked.moved(click, refused, { at: 0, frame: 2 });
    expect(clicked.held(end).untrusted).toBeUndefined();
  });
});
