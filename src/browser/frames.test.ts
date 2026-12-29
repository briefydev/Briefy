import { describe, expect, it } from 'vitest';
import { capped, elsewhere, frameOf, merged, refOfLine, segments, wordsMerged, type Snapshot } from './frames.js';
import type { Ref } from './protocol.js';

const box = { x: 10, y: 20, w: 100, h: 30 };
const ref = (r: string, role: string, name: string, over: Partial<Ref> = {}): Ref => ({ ref: r, role, name, box, ...over });
const snap = (refs: readonly Ref[], lines: readonly string[], more = 0): Snapshot => ({ of: 'snapshot', refs: [...refs], text: [...lines, ...(more > 0 ? [`+${String(more)} more`] : [])].join('\n'), more });

describe('a ref and its frame (T38)', () => {
  it('reads the frame off a ref, and a ref off a line, frame and all', () => {
    expect(frameOf('e7')).toBe(0);
    expect(frameOf('f3.e7')).toBe(3);
    expect(refOfLine('button "Save" [e5]')).toBe('e5');
    expect(refOfLine('  textbox "Card" [f3.e2] = "4242"')).toBe('f3.e2');
    expect(refOfLine('heading "Framed"')).toBeNull();
  });
});

describe('merged (T38): the frames\' rows under their iframes\' lines', () => {
  const top = snap([ref('e1', 'button', 'Top'), ref('e2', 'iframe', 'Payment', { box: { x: 0, y: 100, w: 400, h: 200 }, holds: 3 }), ref('e3', 'iframe', 'Ads'), ref('e4', 'iframe', 'Gone', { holds: 9 })], ['button "Top" [e1]', 'iframe "Payment" [e2]', 'iframe "Ads" [e3]', 'iframe "Gone" [e4]']);
  const pay = snap([ref('f3.e1', 'textbox', 'Card', { box: { x: 5, y: 6, w: 50, h: 10 } }), ref('f3.e2', 'button', 'Pay')], ['textbox "Card" [f3.e1]', 'button "Pay" [f3.e2]'], 2);
  it('indents a frame\'s lines under its iframe, moves its boxes by the iframe\'s, says how many rows it left out; an iframe with no frame says (closed)', () => {
    const m = merged(top, new Map([[3, pay], [9, null]]));
    expect(m.text.split('\n')).toEqual(['button "Top" [e1]', 'iframe "Payment" [e2]', '  textbox "Card" [f3.e1]', '  button "Pay" [f3.e2]', '  +2 more', 'iframe "Ads" [e3] (closed)', 'iframe "Gone" [e4] (closed)']);
    expect(m.refs.map((r) => r.ref)).toEqual(['e1', 'e2', 'f3.e1', 'f3.e2', 'e3', 'e4']);
    expect(m.refs[2]?.box).toEqual({ x: 5, y: 106, w: 50, h: 10 });
    expect(m.more).toBe(2);
  });
  it('takes the words, fields and movement of a frame that is listed, and only the payment fact of one that is not', () => {
    const read = (word: string): Snapshot => ({ ...snap([], []), all: [word], fields: [], moved: 'content' });
    const page = { ...snap([ref('e1', 'button', 'Go', { form: [3, 5] }), ref('e2', 'iframe', 'Shown', { holds: 3 })], ['button "Go" [e1]', 'iframe "Shown" [e2]']), all: ['Go'], fields: [] };
    expect(merged(page, new Map([[3, read('seen')], [5, read('unseen')]]))).toMatchObject({ all: ['Go', 'seen'], moved: 'content' });
    const quiet = merged(page, new Map([[3, { ...read('seen'), moved: undefined }], [5, { ...read('unseen'), payment: true }]]));
    expect([quiet.moved, quiet.payment, quiet.refs[0]?.pays]).toEqual([undefined, true, true]);
  });
  it('a frame merged already nests: its own frames stay under their lines, moved twice', () => {
    const inner = snap([ref('f5.e1', 'button', 'Deep', { box: { x: 1, y: 1, w: 9, h: 9 } })], ['button "Deep" [f5.e1]']);
    const mid = merged(snap([ref('f3.e1', 'iframe', 'Inner', { box: { x: 10, y: 10, w: 100, h: 100 }, holds: 5 })], ['iframe "Inner" [f3.e1]']), new Map([[5, inner]]));
    const m = merged(top, new Map([[3, mid], [9, null]]));
    expect(m.text.split('\n').slice(1, 4)).toEqual(['iframe "Payment" [e2]', '  iframe "Inner" [f3.e1]', '    button "Deep" [f5.e1]']);
    expect(m.refs.find((r) => r.ref === 'f5.e1')?.box).toEqual({ x: 11, y: 111, w: 9, h: 9 });
  });
  it('a press pays where a frame inside its form, at any depth, holds a payment field; one that submits no frame never does', () => {
    const card = snap([ref('f5.e1', 'textbox', 'Card')], ['textbox "Card" [f5.e1]']);
    const inner = snap([ref('f3.e1', 'iframe', 'Inner', { holds: 5 })], ['iframe "Inner" [f3.e1]']);
    const provider = merged(inner, new Map([[5, { ...card, payment: true }]]));
    const shop = snap([ref('e1', 'iframe', 'Provider', { holds: 3 }), ref('e2', 'button', 'Place', { form: [3] }), ref('e3', 'button', 'Next', { form: [] }), ref('e4', 'link', 'Home')], ['iframe "Provider" [e1]', 'button "Place" [e2]', 'button "Next" [e3]', 'link "Home" [e4]']);
    const paid = (s: Snapshot): readonly string[] => s.refs.filter((r) => r.pays === true).map((r) => r.ref);
    const m = merged(shop, new Map([[3, provider]]));
    expect([m.payment, paid(m)]).toEqual([true, ['e2']]);
    const plain = merged(shop, new Map([[3, merged(inner, new Map([[5, card]]))]]));
    expect([plain.payment, paid(plain)]).toEqual([undefined, []]);
  });
  it('a press pays where a frame inside its form could not be read: one that answered nothing, at any depth, or one never asked', () => {
    const paid = (s: Snapshot): readonly string[] => s.refs.filter((r) => r.pays === true).map((r) => r.ref);
    const shop = snap([ref('e1', 'iframe', 'Provider', { holds: 3 }), ref('e2', 'button', 'Place', { form: [3] }), ref('e3', 'button', 'Cut', { form: [7] }), ref('e4', 'button', 'Home', { form: [] })], ['iframe "Provider" [e1]', 'button "Place" [e2]', 'button "Cut" [e3]', 'button "Home" [e4]']);
    expect(paid(merged(shop, new Map([[3, null]])))).toEqual(['e2', 'e3']);
    const inner = snap([ref('f3.e1', 'iframe', 'Inner', { holds: 5 })], ['iframe "Inner" [f3.e1]']);
    expect(paid(merged(shop, new Map([[3, merged(inner, new Map([[5, null]]))]])))).toEqual(['e2', 'e3']);
  });
});

describe('a press outside every form, beside frames in a form elsewhere', () => {
  it('pays where such a frame was read and holds a payment field, never for one that could not be read', () => {
    const shop = snap([ref('e1', 'iframe', 'Provider', { holds: 3 }), ref('e2', 'button', 'Pay', { form: [], beside: [3] })], ['iframe "Provider" [e1]', 'button "Pay" [e2]']);
    const card = snap([ref('f3.e1', 'textbox', 'Card')], ['textbox "Card" [f3.e1]']);
    const paid = (frame: Snapshot | null): readonly string[] => merged(shop, new Map([[3, frame]])).refs.filter((r) => r.pays === true).map((r) => r.ref);
    expect([paid({ ...card, payment: true }), paid(card), paid(null)]).toEqual([['e2'], [], []]);
  });
});

describe('capped (T38): the page\'s caps over the merged tree', () => {
  it('counts rows past the ref cap or the chars cap into `more`, refs and lines alike', () => {
    const s = snap([ref('e1', 'button', 'A'), ref('e2', 'button', 'B'), ref('e3', 'button', 'C')], ['button "A" [e1]', 'button "B" [e2]', 'button "C" [e3]'], 1);
    const c = capped(s, { refs: 2, chars: 1000 });
    expect(c.refs.map((r) => r.ref)).toEqual(['e1', 'e2']);
    expect(c.text.split('\n')).toEqual(['button "A" [e1]', 'button "B" [e2]', '+2 more']);
    const tight = capped(s, { refs: 300, chars: 20 });
    expect(tight.text.split('\n')).toEqual(['button "A" [e1]', '+3 more']);
    expect(capped(s, { refs: 300, chars: 1000 })).toEqual(s);
  });
  it('cuts the page at its end, lists every frame, gives what stands on top room first, and says each gap where it is', () => {
    const plain = { plain: true } as const, onTop = { onTop: true } as const;
    const rows: readonly (readonly [Ref, string])[] = [
      [ref('e1', 'text', 'One', plain), 'text "One" [e1]'], [ref('e2', 'button', 'A'), 'button "A" [e2]'], [ref('e3', 'button', 'B'), 'button "B" [e3]'], [ref('e4', 'iframe', 'Pay'), 'iframe "Pay" [e4]'],
      [ref('e5', 'button', 'C'), 'button "C" [e5]'], [ref('e6', 'menuitem', 'D', onTop), 'menuitem "D" [e6]'], [ref('e7', 'menuitem', 'E', onTop), 'menuitem "E" [e7]'],
    ];
    const page = snap(rows.map(([r]) => r), rows.map(([, line]) => line)), shown = (refs: number): readonly string[] => capped(page, { refs, chars: 1000 }).text.split('\n');
    expect(shown(4)).toEqual(['text "One" [e1]', '+2 more', 'iframe "Pay" [e4]', '+1 more', 'menuitem "D" [e6]', 'menuitem "E" [e7]']);
    // What stands on top never takes more than half of the room.
    expect(shown(3)).toEqual(['text "One" [e1]', '+2 more', 'iframe "Pay" [e4]', '+1 more', 'menuitem "D" [e6]', '+1 more']);
  });
  it('counts the rows a frame left out by itself once', () => {
    const page = merged(snap([ref('e1', 'iframe', 'Feed', { holds: 3 }), ref('e2', 'button', 'Next')], ['iframe "Feed" [e1]', 'button "Next" [e2]']), new Map([[3, snap([ref('f3.e1', 'link', 'Post')], ['link "Post" [f3.e1]'], 5)]]));
    const cut = capped(page, { refs: 1, chars: 1000 });
    expect([cut.text.split('\n'), cut.more]).toEqual([['iframe "Feed" [e1]', '+7 more'], 7]);
  });
});

describe('wordsMerged (T38)', () => {
  it('puts each frame\'s words after the page\'s under the iframe\'s name, skipping a frame with none', () => {
    const top = { of: 'get_text', title: 'Shop', text: 'Checkout', table: null } as const;
    const m = wordsMerged(top, [['Payment', { of: 'get_text', title: 'Pay', text: 'Card\nPay', table: null }], ['Ads', { of: 'get_text', title: '', text: '', table: null }]]);
    expect(m.text).toBe('Checkout\n[iframe "Payment"]\nCard\nPay');
    expect(m.title).toBe('Shop');
  });
});

describe('segments and elsewhere (T38): a program frame by frame', () => {
  it('cuts at a ref that names another frame; a step with no ref stays where the one before it went', () => {
    const steps = [{ step: 'click', ref: 'e1' }, { step: 'type', ref: 'f3.e2', text: 'x' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'paid' }, { step: 'click', ref: 'e5' }] as const;
    expect(segments(steps, 0).map((s) => [s.frame, s.steps.length])).toEqual([[0, 1], [3, 3], [0, 1]]);
    expect(segments([{ step: 'wait', signal: 'idle' }], 3).map((s) => s.frame)).toEqual([3]);
  });
  it('lets a step by its words and a text check look in other frames; never a step by ref, never a wait', () => {
    expect(elsewhere({ step: 'click', role: 'button', name: 'Pay' }, 'nothing called button "Pay" on this page')).toBe(true);
    expect(elsewhere({ step: 'expect', fact: 'text', value: 'paid' }, 'expected text paid, and it does not hold')).toBe(true);
    expect(elsewhere({ step: 'expect', fact: 'selector', value: '#x' }, 'expected selector #x, and it does not hold')).toBe(false);
    expect(elsewhere({ step: 'click', ref: 'e1', name: 'Pay' }, 'nothing called e1 on this page')).toBe(false);
    expect(elsewhere({ step: 'wait', signal: 'text', value: 'paid' }, '"paid" did not come within 5000 ms')).toBe(false);
  });
});
