import { describe, expect, it, vi } from 'vitest';
import { rm, writeFile } from 'node:fs/promises';
import { err, ok } from '../core/result.js';
import type { PermissionRequest } from './adapter.js';
import type { BrowserSession } from './browser.js';
import { BROWSER_STOPPED, BROWSER_TOOL_WIRE, runBrowserAction, runBrowserTool, type BrowserAccess, type Gate } from './browser-tool.js';
import { paymentReach, worldChangeReach } from './describe.js';
import { fakeSession } from './fixture.js';
import { screenshotFixture } from './browser-fixture.js';

/** The access a worker on a task holds, with a gate that records its cards and answers as told. */
const accessWith = (session: BrowserSession, gate: Gate | null): { readonly access: BrowserAccess } => ({ access: { session: () => Promise.resolve(ok(session)), goals: () => null, device: () => null, gate: () => gate } });

const gateThat = (o: { readonly refusal: string | null }): Gate & { readonly cards: PermissionRequest[] } => {
  const cards: PermissionRequest[] = [];
  return {
    cards,
    card: (req) => { cards.push(req); return Promise.resolve(o.refusal); },
    line: 'create a todo app in nextjs and run it in browser and drive the flow in front of me',
  };
};

const DELETE = 'li.todo:nth-child(2) button.delete';

describe('task browser actions used by agents', () => {
  it('returns current controls after one unsuccessful lookup without trying the same field again', async () => {
    const { session } = fakeSession({ where: 'https://example.org/form' });
    const control = vi.fn(() => Promise.resolve(err({ missing: 'field missing' })));
    const type = vi.fn(session.type);
    const controls = vi.fn(() => Promise.resolve(ok('Page controls\nrole=textbox[name="Destination"s]')));
    const access = accessWith({ ...session, type, control, controls }, null).access;
    const result = await runBrowserTool(access, { action: 'type', selector: '#old', text: 'London', readAfter: true });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('Destination');
    expect(control).toHaveBeenCalledTimes(1);
    expect(controls).toHaveBeenCalledTimes(1);
    expect(type).not.toHaveBeenCalled();
  });

  it('changes a dropdown on a public page without a card and returns its updated page by default', async () => {
    const { session } = fakeSession({ where: 'https://example.org', controls: { '#size': 'combobox "Size"' } });
    const select = vi.fn(session.select);
    const gate = gateThat({ refusal: 'declined' });
    expect(await runBrowserTool(accessWith({ ...session, select }, gate).access, { action: 'select', selector: '#size', text: 'Two' })).toMatchObject({ content: [{ text: 'selected\ntext' }] });
    expect(select).toHaveBeenCalledExactlyOnceWith('#size', 'Two');
    expect(gate.cards).toEqual([]);
  });

  it('requires a separate read after an uncertain change and never repeats one in flight', async () => {
    const { session } = fakeSession({ where: 'https://notes.example/', controls: { '#save': 'button "Save"', 'text=Save': 'button "Save"', '#cancel': 'button "Cancel"' } });
    const outcome = Promise.withResolvers<ReturnType<typeof err<string>>>();
    const entered = Promise.withResolvers<undefined>();
    const click = vi.fn((selector: string) => {
      if (selector !== '#save') return session.click(selector);
      entered.resolve(undefined);
      return outcome.promise;
    });
    const page = { ...session, click };
    const access = accessWith(page, null).access;
    const submit = () => runBrowserAction(access, { action: 'click', selector: '#save', does: 'reads' });
    const first = submit();
    await entered.promise;
    expect(await submit()).toContain('already in progress');
    outcome.resolve(err('connection lost'));
    expect(await first).toContain('connection lost');
    expect(await submit()).toContain('previous action may have reached');
    // Another selector for the same button is the same press; another button is not.
    expect(await runBrowserAction(access, { action: 'click', selector: 'text=Save', does: 'reads' })).toContain('previous action may have reached');
    expect(await runBrowserAction(access, { action: 'click', selector: '#cancel', does: 'reads' })).toBe('Todos — https://notes.example/');
    expect(click.mock.calls.map(([selector]) => selector)).toEqual(['#save', '#cancel']);
    await runBrowserAction(access, { action: 'text' });
    await submit();
    expect(click).toHaveBeenCalledTimes(3);
  });

  it('lets a same-worded button on another row go ahead after one press failed', async () => {
    const { session } = fakeSession({ where: 'https://notes.example/', controls: { '#save-1': 'button "Save"', '#save-2': 'button "Save"' }, places: { '#save-1': '1.0.0', '#save-2': '1.0.1' } });
    const click = vi.fn((selector: string) => selector === '#save-1' ? Promise.resolve(err('connection lost')) : session.click(selector));
    const access = accessWith({ ...session, click }, null).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#save-1', does: 'reads' })).toContain('connection lost');
    expect(await runBrowserAction(access, { action: 'click', selector: '#save-1', does: 'reads' })).toContain('previous action may have reached');
    expect(await runBrowserAction(access, { action: 'click', selector: '#save-2', does: 'reads' })).toBe('Todos — https://notes.example/');
  });

  it('holds back only the same act: the control at that place on another page, and other text into the same field, go ahead', async () => {
    let where = 'https://notes.example/a';
    const { session } = fakeSession({ where, controls: { '#open': 'button "Open"', '#next': 'button "Next page"', '#title': 'textbox "Title"' }, places: { '#open': '0.1.2', '#next': '0.1.2', '#title': '2.0' } });
    const typed: string[] = [];
    const page: BrowserSession = {
      ...session,
      at: () => where,
      open: (url) => { where = url; return Promise.resolve(ok('opened')); },
      click: (selector) => selector === '#open' ? Promise.resolve(err('connection lost')) : session.click(selector),
      type: (_selector, text) => { typed.push(text); return Promise.resolve(typed.length === 1 ? err('Timeout 5000ms exceeded.') : ok('typed')); },
    };
    const access = accessWith(page, null).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#open', does: 'reads' })).toContain('connection lost');
    expect(await runBrowserAction(access, { action: 'type', selector: '#title', text: 'one' })).toContain('Timeout');
    // The same text into the same field waits for a read; other text does not.
    expect(await runBrowserAction(access, { action: 'type', selector: '#title', text: 'one' })).toContain('previous action may have reached');
    expect(await runBrowserAction(access, { action: 'type', selector: '#title', text: 'two' })).toBe('typed');
    expect(typed).toEqual(['one', 'two']);
    await runBrowserAction(access, { action: 'open', url: 'https://notes.example/b' });
    expect(await runBrowserAction(access, { action: 'click', selector: '#next', does: 'reads' })).toBe('Todos — https://notes.example/a');
    // Back on the page where the press failed, that press still waits.
    await runBrowserAction(access, { action: 'open', url: 'https://notes.example/a' });
    expect(await runBrowserAction(access, { action: 'click', selector: '#open', does: 'reads' })).toContain('previous action may have reached');
  });

  it('on this machine a click that failed or missed stops only its own repeat', async () => {
    const { session } = fakeSession();
    const click = vi.fn((selector: string) => selector === '#gone' ? Promise.resolve(err('Timeout 5000ms exceeded.')) : session.click(selector));
    const access = accessWith({ ...session, click }, null).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#gone' })).toContain('Timeout');
    expect(await runBrowserAction(access, { action: 'click', selector: '#gone' })).toContain('previous action may have reached');
    for (const selector of ['#add', '#done']) expect(await runBrowserAction(access, { action: 'click', selector })).toBe('Todos — http://localhost:3000/');
    expect(click.mock.calls.map(([selector]) => selector)).toEqual(['#gone', '#add', '#done']);
  });

  it('fills each field and stops at the press that was declined', async () => {
    const { session, pressed } = fakeSession({ where: 'https://example.org', controls: { '#name': 'textbox "Name"', '#size': 'combobox "Size"', '#submit': 'button "Submit"' } });
    const gate = gateThat({ refusal: 'declined' });
    const result = await runBrowserTool(accessWith(session, gate).access, { action: 'type', selector: '#name', text: 'Atlas', then: [{ action: 'select', selector: '#size', text: 'Two' }, { action: 'click', selector: '#submit' }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('2 earlier steps completed');
    expect(gate.cards).toHaveLength(1);
    expect(pressed).toEqual([]);
  });

  it('keeps a failed server confirmation from sending the same save twice', async () => {
    const { session } = fakeSession();
    const click = vi.fn(session.click);
    const page = { ...session, click, network: () => [{ at: Number.MAX_SAFE_INTEGER, text: '503 POST https://notes.example/save' }] };
    const access = accessWith(page, null).access;
    const save = () => runBrowserAction(access, { action: 'click', selector: '#save' });
    await save();
    expect(await save()).toContain('Open the saved state');
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe('reading the task page in the same action', () => {
  it.each(['open', 'click', 'type', 'select'] as const)('reads once after %s succeeds on the same session', async (action) => {
    const calls: string[] = [];
    const session = { ...fakeSession().session, [action]: () => { calls.push(action); return Promise.resolve(ok('receipt')); }, text: () => { calls.push('text'); return Promise.resolve(ok('current page')); } };
    const acquire = vi.fn(() => Promise.resolve(ok(session)));
    const access = { ...accessWith(session, null).access, session: acquire };
    expect(await runBrowserTool(access, { action, url: 'http://localhost', selector: '#field', text: 'Milk', readAfter: true })).toEqual({ content: [{ type: 'text', text: 'receipt\ncurrent page' }] });
    expect(calls).toEqual([action, 'text']);
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it('reads nothing after a refused or failed action', async () => {
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#del': 'button "Delete"' } });
    const text = vi.fn(session.text);
    const gate = gateThat({ refusal: 'denied' });
    const input = { action: 'click', selector: '#del', readAfter: true } as const;
    const run = (page: BrowserSession) => runBrowserTool(accessWith({ ...page, text }, gate).access, input);
    const refused = await run(session);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.type === 'text' && refused.content[0].text).toContain('denied');
    expect(await run({ ...session, at: () => 'http://localhost', click: () => Promise.resolve(err('missing control')) })).toMatchObject({ isError: true, content: [{ text: 'click failed: missing control' }] });
    expect(pressed).toEqual([]);
    expect(text).not.toHaveBeenCalled();
  });

  it.each(['action', 'read'] as const)('retains the receipt when cancelled during the %s', async (when) => {
    const stop = new AbortController();
    const calls: string[] = [];
    const complete = (stage: string) => { calls.push(stage); if (when === stage) stop.abort(); return Promise.resolve(ok(stage)); };
    const session = { ...fakeSession().session, click: () => complete('action'), text: () => complete('read') };
    const reply = await runBrowserTool(accessWith(session, null).access, { action: 'click', readAfter: true }, stop.signal);
    expect(reply).toMatchObject({ isError: true, content: [{ text: `action\nThe action completed. The page read failed (${BROWSER_STOPPED}). Retry only the text action.` }] });
    expect(calls).toEqual(when === 'action' ? ['action'] : ['action', 'read']);
  });

  it('refuses readAfter on a continuation, paired capture or standalone read before reaching those actions', async () => {
    const enter = vi.fn((): never => { throw new Error('unexpected access'); });
    const access = { session: enter, gate: enter, device: enter, goals: enter, worker: enter, pairedScreenshot: enter };
    for (const input of [{ action: 'cancel' }, { action: 'screenshot', target: 'paired' }, { action: 'text' }] as const) {
      expect(await runBrowserTool(access, { ...input, readAfter: true })).toMatchObject({ isError: true, content: [{ text: 'readAfter requires open, click, type or select on the task page' }] });
    }
    expect(enter).not.toHaveBeenCalled();
  });
});

describe('a press, judged where the page is (task #81)', () => {
  it('refuses an already cancelled call before opening a session', async () => {
    const session = vi.fn(() => Promise.resolve(null));
    const access: BrowserAccess = { session, goals: () => null, device: () => null, gate: () => null };
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await runBrowserTool(access, { action: 'click', selector: '#send' }, cancelled.signal)).toEqual({ isError: true, content: [{ type: 'text', text: BROWSER_STOPPED }] });
    expect(session).toHaveBeenCalledTimes(0);
  });

  it.each(['opening', 'control', 'permission'])('does not press after cancellation while waiting for %s', async (stage) => {
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#send': 'button "Send message"' } });
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const pause = async (): Promise<void> => { entered.resolve(undefined); await release.promise; };
    const cancelled = new AbortController();
    const card = vi.fn(async () => { if (stage === 'permission') await pause(); return null; });
    const control: BrowserSession['control'] = async (selector) => { if (stage === 'control') await pause(); return session.control(selector); };
    const access: BrowserAccess = {
      session: async () => { if (stage === 'opening') await pause(); return ok({ ...session, control }); },
      goals: () => null, device: () => null,
      gate: (signal) => { expect(signal).toBe(cancelled.signal); return { card, line: 'send' }; },
    };
    const pending = runBrowserTool(access, { action: 'click', selector: '#send' }, cancelled.signal);
    await entered.promise;
    cancelled.abort();
    release.resolve(undefined);
    expect(await pending).toEqual({ isError: true, content: [{ type: 'text', text: BROWSER_STOPPED }] });
    expect(pressed).toEqual([]);
    expect(card).toHaveBeenCalledTimes(stage === 'permission' ? 1 : 0);
  });

  it('on this machine nothing is irreversible: a Delete on the worker’s own app runs, and nothing is read or asked', async () => {
    const { session, pressed, read } = fakeSession({ where: 'http://localhost:61570/', controls: { [DELETE]: 'button "Delete \\"walk the dog\\"": ×' } });
    const gate = gateThat({ refusal: 'parked because: outward' });
    for (const selector of [DELETE, 'button[aria-label=\'Delete "walk the dog"\']', '.todo:nth-of-type(2) .delete']) {
      expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector })).toBe('Todos — http://localhost:61570/');
    }
    expect(pressed).toHaveLength(3);
    expect(read).toEqual([]);
    expect(gate.cards).toEqual([]);
  });

  it('elsewhere a click is read by what the worker declares — never its selector or its words — and one declared to only read runs without a card', async () => {
    const { session, pressed, read } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { 'button.delete': 'button "Delete this repository"' } });
    const gate = gateThat({ refusal: null });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: 'button.delete', does: 'reads' })).toBe('Todos — https://github.com/x/y/settings');
    expect(read).toEqual(['button.delete']);
    expect(pressed).toEqual(['button.delete']);
    expect(gate.cards).toEqual([]);
  });

  it('a click declared to change a real site, or one that declares nothing, is a card that names the origin and what the press does; the gate’s own words come back on a refusal', async () => {
    const { session, pressed } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { '#del': 'button "Save changes"' } });
    const parked = gateThat({ refusal: 'parked because: outward — it changes https://github.com' });
    expect(await runBrowserAction(accessWith(session, parked).access, { action: 'click', selector: '#del', does: 'changes' })).toBe('click button "Save changes" at https://github.com — it changes the site and needs your decision: not done — parked because: outward — it changes https://github.com');
    expect(await runBrowserAction(accessWith(session, parked).access, { action: 'click', selector: '#del' })).toContain('not done — parked because: outward');
    expect(pressed).toEqual([]);
    const card = { tool: BROWSER_TOOL_WIRE, what: 'click button "Save changes" at https://github.com — it changes the site and needs your decision', blastRadius: worldChangeReach('https://github.com'), reversible: false };
    expect(parked.cards).toEqual([{ ...card, input: { action: 'click', selector: '#del', does: 'changes' } }, { ...card, input: { action: 'click', selector: '#del', does: 'changes' } }]);
    // Allowed at the card — a person said yes — and the press runs.
    const allowed = gateThat({ refusal: null });
    expect(await runBrowserAction(accessWith(session, allowed).access, { action: 'click', selector: '#del' })).toBe('Todos — https://github.com/x/y/settings');
    expect(pressed).toEqual(['#del']);
  });

  // The page reaches only the sites the task or the person's rules name, and the press that sends the words is judged.
  it('types into a field on a public page without a card, and judges the press that sends it', async () => {
    const { session, pressed } = fakeSession({ where: 'https://docs.example.com/search', controls: { '#q': 'searchbox "Search"', '#go': 'button "Submit"' } });
    const gate = gateThat({ refusal: 'parked because: outward' });
    const access = accessWith(session, gate).access;
    expect(await runBrowserAction(access, { action: 'type', selector: '#q', text: 'walk' })).toBe('typed');
    expect(gate.cards).toEqual([]);
    expect(await runBrowserAction(access, { action: 'click', selector: '#go' })).toContain('not done — parked because: outward');
    expect([gate.cards.length, pressed]).toEqual([1, []]);
  });

  it('a press\'s words never make it money: a one-click "Pay now" with no card field is money only when declared to pay', async () => {
    const { session } = fakeSession({ where: 'https://shop.example/cart', controls: { '#pay': 'button "Pay now"', '#del': 'button "Remove item"' } });
    const gate = gateThat({ refusal: 'parked because: outward' });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#pay' })).toContain('click button "Pay now" at https://shop.example — it changes the site and needs your decision: not done — parked because: outward');
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#del', does: 'pays' })).toContain('click button "Remove item" at https://shop.example — it pays, and nothing here prices that: not done');
    expect(gate.cards.map((c) => c.blastRadius)).toEqual([worldChangeReach('https://shop.example'), paymentReach('https://shop.example')]);
    // Declared to remove, it says so on its card.
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#pay', does: 'removes' })).toContain('click button "Pay now" at https://shop.example — it removes something, and only you can allow that: not done');
  });

  it('a press that submits a payment field pays, whatever it declares', async () => {
    const { session, pressed } = fakeSession({ where: 'https://shop.example/checkout', controls: { '#next': 'button "Continue"', '#back': 'button "Continue"' }, paying: ['#next'] });
    const money = gateThat({ refusal: 'parked because: money' });
    const access = accessWith(session, money).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#next', does: 'reads' })).toBe('click button "Continue" at https://shop.example — it pays, and nothing here prices that: not done — parked because: money');
    expect(await runBrowserAction(access, { action: 'click', selector: '#back', does: 'reads' })).toBe('Todos — https://shop.example/checkout');
    expect(money.cards.map((c) => c.blastRadius)).toEqual([paymentReach('https://shop.example')]);
    expect(pressed).toEqual(['#back']);
  });

  it.each(['Delete account', 'Send message', 'Buy now', 'Publish post', 'Submit application'])('asks or parks %s, consulting no model', async (control) => {
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#act': `button "${control}"` } });
    const gate = gateThat({ refusal: 'parked because: outward' });
    const access = accessWith(session, { ...gate }).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#act' })).toContain('not done — parked because: outward');
    expect(gate.cards).toHaveLength(1);
    expect(gate.cards[0]?.reversible).toBe(false);
    expect(pressed).toEqual([]);

    const allowed = gateThat({ refusal: null });
    expect(await runBrowserAction(accessWith(session, { ...allowed }).access, { action: 'click', selector: '#act' })).toBe('Todos — https://app.example/');
    expect(allowed.cards).toHaveLength(1);
    expect(pressed).toEqual(['#act']);
  });

  it('a selector the page has no control at is left to the press, whose own error says so; a worker on no task is told so', async () => {
    const { session, pressed } = fakeSession({ where: 'https://github.com/', controls: {} });
    const gate = gateThat({ refusal: null });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#gone' })).toBe('Todos — https://github.com/');
    expect(pressed).toEqual(['#gone']);
    const named = fakeSession({ where: 'https://github.com/', controls: { '#del': 'button "Delete"' } });
    expect(await runBrowserAction(accessWith(named.session, null).access, { action: 'click', selector: '#del' })).toContain('this worker holds no task to ask for');
  });
});

describe('the worker reads its own screenshot', () => {
  it('refuses unsupported paired captures visibly, without opening or photographing the headless page', async () => {
    const session = vi.fn(() => Promise.resolve(null));
    const capture = vi.fn(() => Promise.resolve(err('the paired tab closed')));
    const access: BrowserAccess = { session, goals: () => null, device: () => null, gate: () => gateThat({ refusal: null }), pairedScreenshot: capture };
    const shot = { action: 'screenshot', target: 'paired' } as const;
    expect(await runBrowserTool(access, { ...shot, action: 'click', selector: '#send' })).toEqual({ isError: true, content: [{ type: 'text', text: 'paired is a screenshot target only' }] });
    expect(await runBrowserTool(access, shot)).toEqual({ isError: true, content: [{ type: 'text', text: 'the paired tab closed' }] });
    expect(capture).toHaveBeenCalledTimes(1);
    const unavailable = accessWith(fakeSession().session, access.gate()).access;
    expect((await runBrowserTool(unavailable, shot)).content).toEqual([{ type: 'text', text: 'this worker cannot capture its paired-browser page' }]);
    expect(session).toHaveBeenCalledTimes(0);
  });

  it('delivers PNG bytes to a worker on a task, and the text-only reply to one on none', async () => {
    const { session, path, png } = await screenshotFixture();
    const gate = gateThat({ refusal: null });
    const shot = { action: 'screenshot' } as const;
    expect(await runBrowserTool(accessWith(session, gate).access, shot)).toEqual({ content: [{ type: 'text', text: path }, { type: 'image', data: png, mimeType: 'image/png' }] });
    expect(await runBrowserTool(accessWith(session, null).access, shot)).toEqual({ content: [{ type: 'text', text: path }] });
    expect(gate.cards).toEqual([]);
  });

  it('reports capture, unreadable-file and empty-image failures rather than a screenshot the worker cannot read', async () => {
    const { session, path } = await screenshotFixture();
    const gate = gateThat({ refusal: null });
    const access = accessWith(session, gate).access;
    await writeFile(path, '');
    expect(await runBrowserTool(access, { action: 'screenshot' })).toEqual({ content: [{ type: 'text', text: 'screenshot could not be delivered to this worker: the screenshot is empty' }], isError: true });
    await rm(path);
    const missing = await runBrowserTool(access, { action: 'screenshot' });
    expect(missing.isError).toBe(true);
    expect(missing.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n')).toContain('ENOENT');
    const broken = accessWith({ ...session, screenshot: () => Promise.resolve(err('capture failed')) }, gate).access;
    expect(await runBrowserTool(broken, { action: 'screenshot' })).toEqual({ content: [{ type: 'text', text: 'screenshot failed: capture failed' }], isError: true });
  });
});
