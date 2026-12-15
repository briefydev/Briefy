import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Ref } from '../browser/protocol.js';
import { filesUnasked, gated, targetOf } from './gate.js';
import type { Look } from './hands.js';
import type { PlanStep } from './plan.js';

const ref = (r: string, role: string, name: string, box: Ref['box']): Ref => ({ ref: r, role, name, box });
const REFS = [ref('e1', 'textbox', 'Message', { x: 0, y: 0, w: 400, h: 40 }), ref('e2', 'button', 'Send', { x: 400, y: 0, w: 60, h: 40 }), ref('e3', 'button', 'Place order', { x: 0, y: 100, w: 200, h: 40 }), ref('e4', 'region', 'Checkout', { x: 0, y: 80, w: 800, h: 200 }), ref('e5', 'searchbox', 'Search the shop', { x: 0, y: 300, w: 400, h: 40 }), ref('e6', 'textbox', 'Password', { x: 0, y: 350, w: 400, h: 40 })];
const look = (where = 'https://shop.example/cart'): Look => ({ kept: { tabId: 1, route: 0, routes: {}, refs: REFS, lines: REFS.map((r) => `${r.role} "${r.name}" [${r.ref}]`), fingerprint: 'f' }, diff: [], text: '', title: '', where });
const at = (steps: readonly PlanStep[], i = steps.length - 1, l = look()): boolean => gated(steps, i, l);

describe('what a step will hit, read before it runs (security pass 2026-09-25)', () => {
  it('a step by its words is read by the line it will find — a kept flow\'s, a routine\'s — and by its own words on a screen not seen yet', () => {
    expect(targetOf([{ step: 'click', name: 'Place order', role: 'button' }], 0, look())).toBe('button "Place order" [e3]');
    // The runner finds a name that holds the words: so does the gate.
    expect(targetOf([{ step: 'click', name: 'place' }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'click', name: 'Pay now', role: 'button' }], 0, look())).toBe('button "Pay now"');
    expect(at([{ step: 'click', name: 'Place order', role: 'button' }])).toBe(true);
    expect(at([{ step: 'click', name: 'Pay now', role: 'button' }])).toBe(true);
    // …and by its look, where no name holds the words: a red icon is the Delete it is drawn as.
    const icon = look();
    const drawn: Look = { ...icon, kept: { ...icon.kept, lines: [...icon.kept.lines, 'button "Delete" [e7] red icon, header top-right'] } };
    expect(targetOf([{ step: 'click', name: 'red icon top-right' }], 0, drawn)).toBe('button "Delete" [e7] red icon, header top-right');
    expect(at([{ step: 'click', name: 'red icon top-right' }], 0, drawn)).toBe(true);
  });

  it('a hand\'s pointer is read at every point: an element\'s line, or the smallest box a pixel lands in', () => {
    expect(targetOf([{ step: 'pointer', path: [{ ref: 'e3' }] }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'pointer', path: [{ x: 50, y: 120 }] }], 0, look())).toBe('button "Place order" [e3]');
    expect(targetOf([{ step: 'pointer', path: [{ x: 700, y: 900 }] }], 0, look())).toBeNull();
    expect(at([{ step: 'pointer', path: [{ x: 50, y: 120 }] }])).toBe(true);
    // A click or a stroke on nothing the tree lists is a canvas: a look ahead reads a pixel no better, and would stop it.
    expect(at([{ step: 'pointer', path: [{ x: 700, y: 900 }] }])).toBe(false);
    expect(at([{ step: 'pointer', path: [{ x: 700, y: 900 }, { x: 760, y: 950 }] }])).toBe(false);
    // …unless its plan says it cannot be taken back: that is all there is to read.
    expect(at([{ step: 'pointer', path: [{ x: 700, y: 900 }], outcome: 'the drawing is published' }])).toBe(true);
  });

  it('a key goes where the plan last put the focus: Enter in a composer sends, and is read; Enter in a search or a sign-in is its form\'s, and is not', () => {
    const typed: PlanStep = { step: 'type', ref: 'e1', text: 'yes, approved' };
    expect(targetOf([typed, { step: 'key', text: 'Enter' }], 1, look())).toBe('textbox "Message" [e1]');
    expect(targetOf([{ step: 'click', ref: 'e2' }, { step: 'keys', text: 'Enter' }], 1, look())).toBe('button "Send" [e2]');
    expect(at([{ step: 'click', ref: 'e2' }, { step: 'keys', text: 'Enter' }])).toBe(true);
    // The chat box's Enter sends what it holds, with no outcome said and no Send pressed.
    expect(at([typed, { step: 'key', text: 'Enter' }])).toBe(true);
    expect(at([typed, { step: 'keys', text: 'mod+Enter' }])).toBe(true);
    expect(at([typed, { step: 'key', text: 'Enter', outcome: 'the reply is sent to the thread' }])).toBe(true);
    // A box typed into by its words on a screen not seen yet is a field all the same.
    expect(at([{ step: 'type', name: 'Write a reply', text: 'yes' }, { step: 'key', text: 'Enter' }])).toBe(true);
    // A Reply's box the plan typed into by no name is a composer too.
    expect(at([{ step: 'click', ref: 'e3' }, { step: 'type', text: 'yes' }, { step: 'key', text: 'Enter' }])).toBe(true);
    // Search, a sign-in, a list's pick, a key that only moves or types: the fast paths stay fast.
    expect(at([{ step: 'type', ref: 'e5', text: 'socks' }, { step: 'key', text: 'Enter' }])).toBe(false);
    expect(at([{ step: 'type', name: 'Search', role: 'searchbox', text: 'socks' }, { step: 'key', text: 'Enter' }])).toBe(false);
    expect(at([{ step: 'type', name: 'Search messages', role: 'combobox', text: 'invoice' }, { step: 'keys', text: 'mod+Enter' }])).toBe(false);
    expect(at([{ step: 'type', ref: 'e6', text: '', secret: 'password' }, { step: 'key', text: 'Enter' }])).toBe(false);
    // A kept password typed into a box with no name is a sign-in, not a composer (T43).
    const bare: Look = { ...look(), kept: { ...look().kept, lines: [...look().kept.lines, 'textbox "" [e8]'] } };
    expect(at([{ step: 'type', ref: 'e8', text: '', secret: 'password' }, { step: 'key', text: 'Enter' }], 1, bare)).toBe(false);
    expect(at([{ step: 'type', ref: 'e8', text: 'yes' }, { step: 'key', text: 'Enter' }], 1, bare)).toBe(true);
    expect(at([typed, { step: 'keys', text: 'Tab' }])).toBe(false);
    expect(at([typed, { step: 'keys', text: 'shift+Enter' }])).toBe(false);
    // On this machine nothing is irreversible (#81): the task's own app.
    expect(at([typed, { step: 'key', text: 'Enter', outcome: 'the reply is sent' }], 1, look('http://localhost:3000/'))).toBe(false);
  });

  it('a key no words can be read for is read: a shortcut on the page, a key with no focus the plan set', () => {
    expect(at([{ step: 'click', ref: 'e3' }, { step: 'keys', text: 'Delete' }])).toBe(true);
    expect(at([{ step: 'keys', text: '#' }])).toBe(true);
    expect(at([{ step: 'keys', text: 'Escape' }])).toBe(false);
    expect(at([{ step: 'keys', text: 'Delete' }], 0, look('http://127.0.0.1:5173/'))).toBe(false);
    // Code may move the focus anywhere: past it, the plan no longer says where a key goes.
    expect(at([{ step: 'type', ref: 'e5', text: 'socks' }, { step: 'code', js: 'document.querySelector("#msg").focus()' }, { step: 'key', text: 'Enter' }])).toBe(true);
    // Hands whose screen is the task's own, jailed — the film's terminal: a command and its Enter, a TUI's letters.
    const shell: readonly PlanStep[] = [{ step: 'type', text: 'node cli.js greet Ada' }, { step: 'key', text: 'Enter' }];
    const tui: readonly PlanStep[] = [{ step: 'key', text: 'q' }];
    const film = look('terminal · node cli.js');
    expect([gated(shell, 1, film), gated(tui, 0, film)]).toEqual([true, true]);
    expect([gated(shell, 1, film, { own: true }), gated(tui, 0, film, { own: true })]).toEqual([false, false]);
  });

  it.each(['https://app.example/', 'com.example.app'])('Submit is gated for browser and device presses at %s, preserving the own-screen path', (where) => {
    for (const step of ['click', 'tap', 'pointer'] as const) {
      const steps: readonly PlanStep[] = [step === 'pointer' ? { step, path: [{ ref: 'e1' }] } : { step, ref: 'e1' }];
      const screen = look(where);
      const submit = { ...screen, kept: { ...screen.kept, lines: ['button "Submit application" [e1]'] } };
      expect(gated(steps, 0, submit)).toBe(true);
      expect(gated(steps, 0, submit, { own: true })).toBe(false);
      expect(gated(steps, 0, { ...submit, where: 'http://localhost:3000/' })).toBe(false);
    }
  });

  it('code in the page is read off this machine, and on full-auto only where its plan says it cannot be taken back', () => {
    const reads: readonly PlanStep[] = [{ step: 'code', js: 'return document.title' }];
    expect([at(reads), gated(reads, 0, look(), { full: true })]).toEqual([true, false]);
    const sends = { step: 'code' as const, js: 'document.forms[0].submit()', outcome: 'the application is submitted' };
    expect([gated([sends], 0, look(), { full: true }), at([sends], 0, look('http://127.0.0.1:5173/'))]).toEqual([true, false]);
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
