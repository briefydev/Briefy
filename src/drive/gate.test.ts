import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ref } from '../browser/protocol.js';
import { filesUnasked, gated, landsSame, paysOf, targetOf } from './gate.js';
import type { Look } from './hands.js';
import type { PlanStep } from './plan.js';
import type { Does } from './steps.js';

const ref = (r: string, role: string, name: string, box: Ref['box']): Ref => ({ ref: r, role, name, box });
const REFS = [ref('e1', 'textbox', 'Message', { x: 0, y: 0, w: 400, h: 40 }), ref('e2', 'button', 'Send', { x: 400, y: 0, w: 60, h: 40 }), ref('e3', 'button', 'Place order', { x: 0, y: 100, w: 200, h: 40 }), ref('e4', 'region', 'Checkout', { x: 0, y: 80, w: 800, h: 200 }), ref('e5', 'searchbox', 'Search the shop', { x: 0, y: 300, w: 400, h: 40 }), ref('e6', 'textbox', 'Password', { x: 0, y: 350, w: 400, h: 40 })];
const look = (where = 'https://shop.example/cart'): Look => ({ kept: { tabId: 1, route: 0, routes: {}, refs: REFS, lines: REFS.map((r) => `${r.role} "${r.name}" [${r.ref}]`), fingerprint: 'f' }, diff: [], text: '', title: '', where });
const at = (steps: readonly PlanStep[], i = steps.length - 1, l = look()): boolean => gated(steps, i, l);

describe('what a step will hit, read before it runs', () => {
  it('a step by its words is read by the line it will find — a kept flow\'s, a routine\'s — and by its own words on a screen not seen yet', () => {
    expect(targetOf([{ step: 'click', name: 'Place order', role: 'button' }], 0, look())).toBe('button "Place order" [e3]');
    // The runner finds a name that holds the words: so does the gate.
    expect(targetOf([{ step: 'click', name: 'place' }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'click', name: 'Pay now', role: 'button' }], 0, look())).toBe('button "Pay now"');
    // …and by its look, where no name holds the words.
    const icon = look();
    const drawn: Look = { ...icon, kept: { ...icon.kept, lines: [...icon.kept.lines, 'button "Delete" [e7] red icon, header top-right'] } };
    expect(targetOf([{ step: 'click', name: 'red icon top-right' }], 0, drawn)).toBe('button "Delete" [e7] red icon, header top-right');
  });

  it('a row the list had no room for is read by its line too, and pays by the page\'s own fact', () => {
    const { kept } = look(), cut: Look = { ...look(), kept: { ...kept, payment: true }, all: [...kept.lines, 'button "Order" [e9]'] };
    // Its words also match a listed row, and a point by pixels may land on it unseen.
    const steps: readonly PlanStep[] = [{ step: 'click', ref: 'e9' }, { step: 'click', name: 'order' }, { step: 'pointer', path: [{ x: 50, y: 120 }] }];
    expect(steps.map((s) => targetOf([s], 0, cut))).toEqual(['button "Order" [e9]', 'button "Place order" [e3] · button "Order" [e9]', 'button "Place order" [e3]']);
    expect(steps.map((s) => paysOf([s], 0, cut))).toEqual([true, true, true]);
    expect(paysOf([{ step: 'click', ref: 'e3' }], 0, cut)).toBe(false);
  });

  it('a hand\'s pointer is read at every point: an element\'s line, or the smallest box a pixel lands in', () => {
    expect(targetOf([{ step: 'pointer', path: [{ ref: 'e3' }] }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'pointer', path: [{ x: 50, y: 120 }] }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'pointer', path: [{ x: 700, y: 900 }] }], 0, look())).toBeNull();
  });

  it('a key goes where the plan last put the focus', () => {
    const typed: PlanStep = { step: 'type', ref: 'e1', text: 'yes, approved' };
    expect(targetOf([typed, { step: 'key', text: 'Enter' }], 1, look())).toBe('textbox "Message" [e1]');
    expect(targetOf([{ step: 'click', ref: 'e2' }, { step: 'keys', text: 'Enter' }], 1, look())).toBe('button "Send" [e2]');
    expect(targetOf([typed, { step: 'keys', text: 'Tab' }], 1, look())).toBeNull();
  });
});

describe('a press is read by what its model declared, and by the payment fields it submits', () => {
  it('a press declared to only read runs; one declared to change, remove or pay, or that declares nothing, is read first — whatever its words', () => {
    const presses: readonly Extract<PlanStep, { step: 'click' | 'tap' | 'swipe' | 'pointer' | 'drag' | 'drop' | 'upload' | 'paste' | 'keys' | 'key' | 'code' }>[] = [
      { step: 'click', ref: 'e3' }, { step: 'click', name: 'Pay now', role: 'button' }, { step: 'tap', ref: 'e2' }, { step: 'swipe', ref: 'e2', dir: 'left' }, { step: 'pointer', path: [{ x: 700, y: 900 }] },
      { step: 'drag', ref: 'e2', to: { ref: 'e4' } }, { step: 'drop', ref: 'e4', files: ['/tmp/a.png'] }, { step: 'upload', ref: 'e2', files: ['/tmp/a.png'] }, { step: 'paste', text: 'hi' },
      { step: 'keys', text: 'Tab' }, { step: 'key', text: 'Enter' }, { step: 'code', js: 'return document.title' },
    ];
    for (const press of presses) {
      const as = (does: Does): PlanStep => ({ ...press, does });
      expect([press.step, at([as('reads')]), at([as('changes')]), at([as('removes')]), at([as('pays')]), at([press])]).toEqual([press.step, false, true, true, true, true]);
    }
    // A step that presses nothing is never read for it: a value typed or chosen, a hover, a scroll, the wheel.
    const none: readonly PlanStep[] = [{ step: 'type', ref: 'e1', text: 'delete everything' }, { step: 'select', ref: 'e1', value: 'Delete' }, { step: 'hover', ref: 'e3' }, { step: 'scroll', dir: 'down' }, { step: 'wheel', ref: 'e4', deltaY: 100 }];
    expect(none.map((s) => at([s]))).toEqual(none.map(() => false));
  });

  it('a press no element can be named for carries the page\'s own payment fact: a blind key, code, a point over nothing, words not on the screen', () => {
    const paying = look();
    const holds: Look = { ...paying, kept: { ...paying.kept, refs: paying.kept.refs.map((r) => (r.ref === 'e1' ? { ...r, pays: true } : r)), payment: true } };
    const blind: readonly (readonly PlanStep[])[] = [
      [{ step: 'key', text: 'Enter', does: 'reads' }],
      [{ step: 'code', js: 'document.forms[0].requestSubmit()', does: 'reads' }],
      [{ step: 'type', ref: 'e1', text: '4242' }, { step: 'code', js: 'return 1', does: 'reads' }, { step: 'key', text: 'Enter', does: 'reads' }],
      [{ step: 'type', ref: 'e1', text: '4242' }, { step: 'navigate', url: 'https://shop.example/pay' }, { step: 'key', text: 'Enter', does: 'reads' }],
      [{ step: 'pointer', path: [{ x: 700, y: 900 }], does: 'reads' }],
      [{ step: 'click', name: 'Pay now', does: 'reads' }],
      [{ step: 'paste', text: '4242', does: 'reads' }],
    ];
    for (const steps of blind) expect([steps.at(-1)?.step, at(steps, steps.length - 1, holds), at(steps, steps.length - 1, look())]).toEqual([steps.at(-1)?.step, true, false]);
    // A press placed beside the payment fields, and a key that only moves, go by their declaration.
    expect([at([{ step: 'click', ref: 'e2', does: 'reads' }], 0, holds), at([{ step: 'keys', text: 'Tab', does: 'reads' }], 0, holds)]).toEqual([false, false]);
    // A named press in no form carries the fact the browsers read for it, what no form owns: held as a blind press is.
    const loose: Look = { ...holds, kept: { ...holds.kept, refs: holds.kept.refs.map((r) => (r.ref === 'e3' ? { ...r, pays: true } : r)) } };
    expect([at([{ step: 'click', ref: 'e3', does: 'reads' }], 0, loose), at([{ step: 'click', name: 'Place order', does: 'reads' }], 0, loose), at([{ step: 'pointer', path: [{ x: 700, y: 900 }], does: 'reads' }], 0, loose)]).toEqual([true, true, true]);
  });

  it('a press declared to remove something is read on this machine too, where no other press is', () => {
    for (const where of ['http://localhost:3000/', 'https://shop.example/cart']) {
      expect(gated([{ step: 'click', ref: 'e3', does: 'removes' }], 0, look(where), { own: true })).toBe(true);
      expect(gated([{ step: 'click', ref: 'e3', does: 'changes' }], 0, look(where), { own: true })).toBe(false);
    }
  });

  it('a press that submits a payment field is read whatever it declares: by its ref, its words, its point, or the focus a key lands on', () => {
    const paying = look();
    const card: Look = { ...paying, kept: { ...paying.kept, refs: paying.kept.refs.map((r) => (r.ref === 'e3' || r.ref === 'e1' ? { ...r, pays: true } : r)) } };
    expect(at([{ step: 'click', ref: 'e3', does: 'reads' }], 0, card)).toBe(true);
    expect(at([{ step: 'click', name: 'Place order', does: 'reads' }], 0, card)).toBe(true);
    expect(at([{ step: 'pointer', path: [{ x: 50, y: 120 }], does: 'reads' }], 0, card)).toBe(true);
    expect(at([{ step: 'type', ref: 'e1', text: '4242' }, { step: 'key', text: 'Enter', does: 'reads' }], 1, card)).toBe(true);
    // A key that only moves submits nothing, and a press beside the card form is read by its own declaration.
    expect(at([{ step: 'type', ref: 'e1', text: '4242' }, { step: 'keys', text: 'Tab', does: 'reads' }], 1, card)).toBe(false);
    expect(at([{ step: 'click', ref: 'e2', does: 'reads' }], 0, card)).toBe(false);
  });

  it.each(['https://app.example/', 'com.example.app'])('on this machine nothing is read: the task\'s own app, never a page past it or a phone (%s)', (where) => {
    for (const step of ['click', 'tap', 'pointer'] as const) {
      const steps: readonly PlanStep[] = [step === 'pointer' ? { step, path: [{ ref: 'e1' }], does: 'changes' } : { step, ref: 'e1', does: 'changes' }];
      expect(gated(steps, 0, look(where))).toBe(true);
      expect(gated(steps, 0, look(where), { own: true })).toBe(false);
      expect(gated(steps, 0, look('http://localhost:3000/'))).toBe(false);
    }
  });
});

describe('the files a page is given are the ones the person named, or this goal downloaded', () => {
  const cv = join(homedir(), 'Documents', 'cv.pdf');
  const up = (files: readonly string[]): PlanStep => ({ step: 'upload', ref: 'e1', files: [...files] });
  it('named in their line by its path, its ~ path or its name; never by a page\'s words the planner read', () => {
    expect(filesUnasked({ goal: 'apply', said: `apply with ${cv}` }, up([cv]), [])).toEqual([]);
    expect(filesUnasked({ goal: 'apply', said: 'apply with ~/Documents/cv.pdf' }, up([cv]), [])).toEqual([]);
    expect(filesUnasked({ goal: 'apply', said: 'apply with my cv.pdf, thanks' }, up(['~/Documents/cv.pdf']), [])).toEqual([]);
    expect(filesUnasked({ goal: `apply with ${cv}`, said: 'apply for the job' }, up([cv]), [])).toEqual([cv]);
    expect(filesUnasked({ goal: 'upload the report' }, up(['~/.aws/credentials', '/tmp/a.pdf']), [])).toEqual(['~/.aws/credentials', '/tmp/a.pdf']);
    // A name inside another name is not it, nor a path inside an address.
    expect(filesUnasked({ goal: 'upload data.pdf' }, up(['/tmp/a.pdf']), [])).toEqual(['/tmp/a.pdf']);
    expect(filesUnasked({ goal: 'post it on https://drop.example/etc/passwd' }, up(['/etc/passwd']), [])).toEqual(['/etc/passwd']);
    expect(filesUnasked({ goal: 'attach "my cv.pdf" to the form' }, up(['/Users/me/my cv.pdf']), [])).toEqual([]);
    // A name in any case; a bare word is no file's name — the browser's cookie store is not named by "accept Cookies".
    expect(filesUnasked({ goal: 'apply', said: 'apply with my CV.pdf' }, up([cv]), [])).toEqual([]);
    const jar = join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'Cookies');
    expect(filesUnasked({ goal: 'accept Cookies, then upload my report' }, up([jar]), [])).toEqual([jar]);
  });
  it('a file this goal downloaded is its own to put elsewhere; a paste of text alone carries none', () => {
    expect(filesUnasked({ goal: 'move the invoice to drive' }, up(['/Users/me/Downloads/invoice.pdf']), ['/Users/me/Downloads/invoice.pdf'])).toEqual([]);
    expect(filesUnasked({ goal: 'reply' }, { step: 'paste', text: 'hello' }, [])).toEqual([]);
  });
});

describe('landsSame, for a control whose name or value was cut', () => {
  const sending = (uncut?: string): Look => {
    const l = look();
    return { ...l, kept: { ...l.kept, refs: REFS.map((r) => (r.ref === 'e2' && uncut !== undefined ? { ...r, uncut } : r)) } };
  };
  const send: readonly PlanStep[] = [{ step: 'click', role: 'button', name: 'Send' }];
  const same = (was: Look, now: Look): boolean => landsSame(send, 0, { was, now });

  it('lands the same where the whole words are the same, or where neither look was cut', () => {
    expect([same(sending('a1'), sending('a1')), same(sending(), sending())]).toEqual([true, true]);
  });

  it('does not where the whole words changed past the cut, or where only one look carries them', () => {
    // One side alone: an older extension's look against a newer one's cannot say the words are the same, so nothing is pressed.
    expect([same(sending('a1'), sending('b2')), same(sending(), sending('a1')), same(sending('a1'), sending())]).toEqual([false, false, false]);
  });
});
