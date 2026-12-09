import { describe, expect, it, vi } from 'vitest';
import { rm, writeFile } from 'node:fs/promises';
import { err, ok } from '../core/result.js';
import type { PermissionRequest } from './adapter.js';
import type { BrowserSession } from './browser.js';
import { BROWSER_STOPPED, BROWSER_TOOL_WIRE, runBrowserAction, runBrowserTool, type BrowserAccess, type Gate } from './browser-tool.js';
import { worldChangeReach } from './describe.js';
import { fakeSession } from './fixture.js';
import { screenshotFixture } from './browser-fixture.js';

/** The access a worker on a task holds, with a gate that records its cards and answers as told. */
const accessWith = (session: BrowserSession, gate: Gate | null): { readonly access: BrowserAccess } => ({ access: { session: () => Promise.resolve(ok(session)), goals: () => null, device: () => null, gate: () => gate } });

const gateThat = (o: { readonly refusal: string | null; readonly serves?: boolean | 'silent' }): Gate & { readonly cards: PermissionRequest[]; readonly asked: string[] } => {
  const cards: PermissionRequest[] = [];
  const asked: string[] = [];
  return {
    cards,
    asked,
    card: (req) => { cards.push(req); return Promise.resolve(o.refusal); },
    once: o.serves === undefined ? null : (prompt) => { asked.push(prompt); return Promise.resolve(o.serves === 'silent' ? err('timed out') : ok(JSON.stringify({ outcome: 'the second todo goes', serves: o.serves }))); },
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

  it('checks a dropdown change on a public page before dispatch and returns its updated page by default', async () => {
    const { session } = fakeSession({ where: 'https://example.org', controls: { '#size': 'combobox "Size"' } });
    const select = vi.fn(session.select);
    const page = { ...session, select };
    const request = { action: 'select', selector: '#size', text: 'Two' } as const;
    const gate = { ...gateThat({ refusal: 'declined' }), ownCalls: () => true };
    expect(await runBrowserTool(accessWith(page, gate).access, request)).toMatchObject({ isError: true });
    expect(select).not.toHaveBeenCalled();
    expect(await runBrowserTool(accessWith(page, { ...gate, card: () => Promise.resolve(null) }).access, request)).toMatchObject({ content: [{ text: 'selected\ntext' }] });
    expect(select).toHaveBeenCalledExactlyOnceWith('#size', 'Two');
  });

  it('requires a separate read after an uncertain change and never repeats one in flight', async () => {
    const { session } = fakeSession();
    const outcome = Promise.withResolvers<ReturnType<typeof err<string>>>();
    const entered = Promise.withResolvers<undefined>();
    const click = vi.fn(() => { entered.resolve(undefined); return outcome.promise; });
    const page = { ...session, click };
    const access = accessWith(page, null).access;
    const submit = () => runBrowserAction(access, { action: 'click', selector: '#save' });
    const first = submit();
    await entered.promise;
    expect(await submit()).toContain('already in progress');
    outcome.resolve(err('connection lost'));
    expect(await first).toContain('connection lost');
    expect(await submit()).toContain('previous action may have reached');
    expect(await runBrowserAction(access, { action: 'click', selector: 'text=Save' })).toContain('previous action may have reached');
    expect(click).toHaveBeenCalledTimes(1);
    await runBrowserAction(access, { action: 'text' });
    await submit();
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('checks each known field and stops at the first denied step before submission', async () => {
    const { session, pressed } = fakeSession({ where: 'https://example.org', controls: { '#name': 'textbox "Name"', '#size': 'combobox "Size"' } });
    const card = vi.fn<Gate['card']>().mockResolvedValueOnce(null).mockResolvedValueOnce('declined');
    const access = accessWith(session, { ...gateThat({ refusal: null }), ownCalls: () => true, card }).access;
    const result = await runBrowserTool(access, { action: 'type', selector: '#name', text: 'Atlas', then: [{ action: 'select', selector: '#size', text: 'Two' }, { action: 'click', selector: '#submit' }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.type === 'text' && result.content[0].text).toContain('1 earlier steps completed');
    expect(card).toHaveBeenCalledTimes(2);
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
      gate: (signal) => { expect(signal).toBe(cancelled.signal); return { once: null, card, line: 'send', ownCalls: () => true }; },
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
    const gate = gateThat({ refusal: 'parked because: outward', serves: false });
    for (const selector of [DELETE, 'button[aria-label=\'Delete "walk the dog"\']', '.todo:nth-of-type(2) .delete']) {
      expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector })).toBe('Todos — http://localhost:61570/');
    }
    expect(pressed).toHaveLength(3);
    expect(read).toEqual([]);
    expect(gate.cards).toEqual([]);
    expect(gate.asked).toEqual([]);
  });

  it('elsewhere the control’s own words are read — never the selector — and a Save runs without a look ahead', async () => {
    const { session, pressed, read } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { 'button.delete': 'button "Save changes"' } });
    const gate = gateThat({ refusal: null, serves: false });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: 'button.delete' })).toBe('Todos — https://github.com/x/y/settings');
    expect(read).toEqual(['button.delete']);
    expect(pressed).toEqual(['button.delete']);
    expect(gate.asked).toEqual([]);
    expect(gate.cards).toEqual([]);
  });

  it('a Delete on a real site gets the look ahead: it runs when the outcome serves the line, with the outcome on the result', async () => {
    const { session, pressed } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { '#del': 'button "Delete this repository"' } });
    const gate = gateThat({ refusal: null, serves: true });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#del' })).toBe('looked ahead: the second todo goes\nTodos — https://github.com/x/y/settings');
    expect(pressed).toEqual(['#del']);
    expect(gate.asked[0]).toContain('Goal: create a todo app in nextjs');
    expect(gate.asked[0]).toContain('On: button "Delete this repository"');
    expect(gate.cards).toEqual([]);
  });

  it('…and is a card that names the origin and the outcome when it does not; the gate’s own words come back on a refusal', async () => {
    const { session, pressed } = fakeSession({ where: 'https://github.com/x/y/settings', controls: { '#del': 'button "Delete this repository"' } });
    const parked = gateThat({ refusal: 'parked because: outward — this leaves the machine, and no rule of yours says github.com is fine', serves: false });
    expect(await runBrowserAction(accessWith(session, parked).access, { action: 'click', selector: '#del' })).toBe('click button "Delete this repository" at https://github.com — the second todo goes: not done — parked because: outward — this leaves the machine, and no rule of yours says github.com is fine');
    expect(pressed).toEqual([]);
    expect(parked.cards).toEqual([{ tool: BROWSER_TOOL_WIRE, input: { action: 'click', selector: '#del' }, what: 'click button "Delete this repository" at https://github.com — the second todo goes', blastRadius: worldChangeReach('https://github.com'), reversible: false }]);
    // Allowed at the card — a person said yes — and the press runs.
    const allowed = gateThat({ refusal: null, serves: false });
    expect(await runBrowserAction(accessWith(session, allowed).access, { action: 'click', selector: '#del' })).toBe('Todos — https://github.com/x/y/settings');
    expect(pressed).toEqual(['#del']);
  });

  // S1 (Rule of Two): a page that sends as you type carries the words out with no press to judge, so typing into a field
  // off this machine is judged as a press is; on this machine it is the task's own app and runs as before.
  it('judges typing into a field off this machine as a press, the words on the card, and leaves this machine alone', async () => {
    const mine = fakeSession({ where: 'http://localhost:3000/', controls: { '#q': 'searchbox "Search"' } });
    const quiet = gateThat({ refusal: 'parked because: outward', serves: false });
    expect(await runBrowserAction(accessWith(mine.session, quiet).access, { action: 'type', selector: '#q', text: 'walk' })).toBe('typed');
    expect([mine.read, quiet.asked, quiet.cards]).toEqual([[], [], []]);

    const { session } = fakeSession({ where: 'https://docs.example.com/search', controls: { '#q': 'searchbox "Search"' } });
    const serves = gateThat({ refusal: 'parked because: outward', serves: true });
    expect(await runBrowserAction(accessWith(session, serves).access, { action: 'type', selector: '#q', text: 'merge queue' })).toBe('looked ahead: the second todo goes\ntyped');
    expect(serves.asked[0]).toContain('Step: type "merge queue" into searchbox "Search"');
    expect(serves.cards).toEqual([]);

    const parked = gateThat({ refusal: 'parked because: outward', serves: false });
    expect(await runBrowserAction(accessWith(session, parked).access, { action: 'type', selector: '#q', text: 'API_KEY=abc' })).toBe('type "API_KEY=abc" into searchbox "Search" at https://docs.example.com — the second todo goes: not done — parked because: outward');
    expect(parked.cards).toEqual([{ tool: BROWSER_TOOL_WIRE, input: { action: 'type', selector: '#q', text: 'API_KEY=abc' }, what: 'type "API_KEY=abc" into searchbox "Search" at https://docs.example.com — the second todo goes', blastRadius: worldChangeReach('https://docs.example.com'), reversible: false }]);

    // A field it cannot read is judged all the same, by its selector; own calls on still ask, never on the worker's word.
    const own = gateThat({ refusal: 'denied by the user', serves: true });
    expect(await runBrowserAction(accessWith(session, { ...own, ownCalls: () => true }).access, { action: 'type', selector: '#hidden', text: 'x' })).toBe('type "x" into the field at #hidden at https://docs.example.com — irreversible action needs your decision: not done — denied by the user');
    expect([own.asked, own.cards.length]).toEqual([[], 1]);
  });

  it('money gets no look ahead, and neither does a daemon with no door: the card is raised on what is known', async () => {
    const { session } = fakeSession({ where: 'https://shop.example/cart', controls: { '#pay': 'button "Pay now"', '#del': 'button "Remove item"' } });
    const money = gateThat({ refusal: 'parked because: money', serves: true });
    expect(await runBrowserAction(accessWith(session, money).access, { action: 'click', selector: '#pay' })).toContain('click button "Pay now" at https://shop.example — it pays, and nothing here prices that: not done — parked because: money');
    expect(money.asked).toEqual([]);
    expect(money.cards[0]?.blastRadius).toBe(worldChangeReach('https://shop.example'));
    const noDoor = gateThat({ refusal: 'parked because: outward' });
    expect(await runBrowserAction(accessWith(session, noDoor).access, { action: 'click', selector: '#del' })).toContain('— no look ahead: nobody to ask: not done');
    // A look ahead that did not answer is a card too: the safe direction, never a guess.
    const silent = gateThat({ refusal: 'parked because: outward', serves: 'silent' });
    expect(await runBrowserAction(accessWith(session, silent).access, { action: 'click', selector: '#del' })).toContain('no look ahead: timed out: not done');
  });

  it.each(['Delete account', 'Send message', 'Buy now', 'Publish post', 'Submit application'])('worker look-ahead asks or parks %s without consulting even an approving model', async (control) => {
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#act': `button "${control}"` } });
    const gate = gateThat({ refusal: 'parked because: outward', serves: true });
    const access = accessWith(session, { ...gate, ownCalls: () => true }).access;
    expect(await runBrowserAction(access, { action: 'click', selector: '#act' })).toContain('not done — parked because: outward');
    expect(gate.asked).toEqual([]);
    expect(gate.cards).toHaveLength(1);
    expect(gate.cards[0]?.reversible).toBe(false);
    expect(pressed).toEqual([]);

    const allowed = gateThat({ refusal: null, serves: true });
    expect(await runBrowserAction(accessWith(session, { ...allowed, ownCalls: () => true }).access, { action: 'click', selector: '#act' })).toBe('Todos — https://app.example/');
    expect(allowed.asked).toEqual([]);
    expect(allowed.cards).toHaveLength(1);
    expect(pressed).toEqual(['#act']);
  });

  it('keeps the legacy Submit result when off, and reads the live switch before pressing', async () => {
    let worker = false;
    const { session, pressed } = fakeSession({ where: 'https://app.example/', controls: { '#submit': 'button "Submit application"' } });
    const gate = gateThat({ refusal: 'denied by the user', serves: true });
    const access = accessWith(session, { ...gate, ownCalls: () => worker }).access;
    const click = (): Promise<string> => runBrowserAction(access, { action: 'click', selector: '#submit' });
    expect(await click()).toBe('Todos — https://app.example/');
    expect(gate.cards).toEqual([]);
    worker = true;
    expect(await click()).toBe('click button "Submit application" at https://app.example — irreversible action needs your decision: not done — denied by the user');
    expect(gate.cards).toHaveLength(1);
    expect(pressed).toEqual(['#submit']);
    worker = false;
    expect(await click()).toBe('Todos — https://app.example/');
    expect(gate.cards).toHaveLength(1);
    expect(gate.asked).toEqual([]);
    expect(pressed).toEqual(['#submit', '#submit']);
  });

  it('a selector the page has no control at is left to the press, whose own error says so; a worker on no task is told so', async () => {
    const { session, pressed } = fakeSession({ where: 'https://github.com/', controls: {} });
    const gate = gateThat({ refusal: null, serves: false });
    expect(await runBrowserAction(accessWith(session, gate).access, { action: 'click', selector: '#gone' })).toBe('Todos — https://github.com/');
    expect(pressed).toEqual(['#gone']);
    const named = fakeSession({ where: 'https://github.com/', controls: { '#del': 'button "Delete"' } });
    expect(await runBrowserAction(accessWith(named.session, null).access, { action: 'click', selector: '#del' })).toContain('this worker holds no task to ask for');
  });
});

describe('the worker reads its own screenshot', () => {
  it('refuses unsupported paired captures visibly, without opening or photographing the headless page', async () => {
    let own = false;
    const session = vi.fn(() => Promise.resolve(null));
    const capture = vi.fn(() => Promise.resolve(err('the paired tab closed')));
    const access: BrowserAccess = { session, goals: () => null, device: () => null, gate: () => ({ ...gateThat({ refusal: null }), ownCalls: () => own }), pairedScreenshot: capture };
    const shot = { action: 'screenshot', target: 'paired' } as const;
    expect(await runBrowserTool(access, shot)).toEqual({ isError: true, content: [{ type: 'text', text: 'paired screenshots need own calls in workers on for this folder' }] });
    expect(capture).toHaveBeenCalledTimes(0);
    own = true;
    expect(await runBrowserTool(access, { ...shot, action: 'click', selector: '#send' })).toEqual({ isError: true, content: [{ type: 'text', text: 'paired is a screenshot target only' }] });
    expect(await runBrowserTool(access, shot)).toEqual({ isError: true, content: [{ type: 'text', text: 'the paired tab closed' }] });
    expect(capture).toHaveBeenCalledTimes(1);
    const unavailable = accessWith(fakeSession().session, access.gate()).access;
    expect((await runBrowserTool(unavailable, shot)).content).toEqual([{ type: 'text', text: 'this worker cannot capture its paired-browser page' }]);
    expect(session).toHaveBeenCalledTimes(0);
  });

  it('delivers PNG bytes only while the live folder switch is on, with the exact text-only reply off', async () => {
    const { session, path, png } = await screenshotFixture();
    let worker = false;
    const gate = gateThat({ refusal: null, serves: true });
    const access = accessWith(session, { ...gate, ownCalls: () => worker }).access;
    const shot = { action: 'screenshot' } as const;
    expect(await runBrowserTool(access, shot)).toEqual({ content: [{ type: 'text', text: path }] });
    worker = true;
    expect(await runBrowserTool(access, shot)).toEqual({ content: [{ type: 'text', text: path }, { type: 'image', data: png, mimeType: 'image/png' }] });
    worker = false;
    await rm(path);
    expect(await runBrowserTool(access, shot)).toEqual({ content: [{ type: 'text', text: path }] });
    expect([gate.asked, gate.cards]).toEqual([[], []]);
  });

  it('reports capture, unreadable-file and empty-image failures rather than a screenshot the worker cannot read', async () => {
    const { session, path } = await screenshotFixture();
    const gate = { ...gateThat({ refusal: null, serves: true }), ownCalls: () => true };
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
