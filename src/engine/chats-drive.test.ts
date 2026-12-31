// `/chats` driven as a person drives it: the real client loop on a fake terminal and daemon, keys as a terminal sends
// them, and what reached the daemon read back.
import { describe, expect, it } from 'vitest';
import { chatListParams } from '../core/rpc-chats.js';
import { askedFor, clickOn, mount, settle, typeLine, type Mounted } from './drive-fixture.js';

const ESC = String.fromCharCode(27);
const DOWN = `${ESC}[B`;
const NOW = Date.now();
const chat = (id: number, first: string, open = false): unknown => ({ id, first, at: NOW - id, last: NOW - id, open });
/** A folder of three chats and twelve older, all fifteen where asked for more. */
const listed = (params: unknown): unknown => {
  const limit = chatListParams.parse(params).limit;
  const all = [chat(1, 'what is left on the readme?', true), chat(2, 'why does the upload test hang?'), chat(3, 'rename the flags'), ...Array.from({ length: 12 }, (_, i) => chat(10 + i, `older chat ${String(i)}`))];
  return { rows: all.slice(0, Math.min(limit, 3)), older: limit < all.length ? all.length - 3 : 0 };
};
const answer = (m: string, p: unknown): unknown => (m === 'chat.list' ? listed(p) : m === 'chat.open' ? 'Back in “why does the upload test hang?”.' : null);
const screen = (m: Mounted): string => m.frame().join('\n');
/** The dialog is closed. */
const shut = (m: Mounted): void => {
  expect(m.app.state().ui.chats ?? null).toBeNull();
};
const barRow = (m: Mounted): string => m.frame().find((r) => /❯ \d+\./u.test(r)) ?? '';

const opened = async (o: { readonly refuse?: (method: string) => string | null; readonly answer?: (method: string, params: unknown) => unknown } = {}): Promise<Mounted> => {
  const m = mount({ answer: o.answer ?? answer, ...(o.refuse === undefined ? {} : { refuse: o.refuse }) });
  typeLine(m, '/chats');
  await settle();
  return m;
};

describe('/chats', () => {
  it('lists the chats with the bar on the newest other one, and Enter goes on with it, says so and gives the keys back', async () => {
    const m = await opened();
    expect(askedFor(m, 'chat.list')).toEqual([{ limit: 50 }]);
    expect(screen(m)).toContain('The chats in triage, newest first.');
    expect(barRow(m)).toContain('2. why does the upload test hang?');
    m.term.feed('\r');
    await settle();
    expect(askedFor(m, 'chat.open')).toEqual([{ id: 2 }]);
    shut(m);
    expect(screen(m)).toContain('Back in “why does the upload test hang?”.');
    m.term.feed('next');
    m.app.flush();
    expect(m.app.state().editor.text).toBe('next');
  });

  it('closes on Enter over the open chat, and on Esc, asking the daemon nothing', async () => {
    const m = await opened();
    m.term.feed(`${ESC}[A`);
    m.term.feed('\r');
    await settle();
    shut(m);
    typeLine(m, '/chats');
    await settle();
    m.term.feed(ESC);
    await settle();
    shut(m);
    expect(askedFor(m, 'chat.open')).toEqual([]);
  });

  it('shows the older chats on the last row, asking for more and keeping the bar where it was', async () => {
    const m = await opened();
    expect(screen(m)).toContain('Show 12 older');
    m.term.feed(DOWN + DOWN);
    m.term.feed('\r');
    await settle();
    expect(askedFor(m, 'chat.list')).toEqual([{ limit: 50 }, { limit: 100 }]);
    expect(screen(m)).not.toContain('Show 12 older');
    expect(barRow(m)).toContain('older chat 0');
  });

  it('takes a click as the keys: the first walks the bar to the row, the second goes on with it', async () => {
    const m = await opened();
    clickOn(m, 'rename the flags');
    expect(barRow(m)).toContain('3. rename the flags');
    expect(askedFor(m, 'chat.open')).toEqual([]);
    clickOn(m, 'rename the flags');
    await settle();
    expect(askedFor(m, 'chat.open')).toEqual([{ id: 3 }]);
  });

  it('says what the switch did when Esc closed the dialog before the daemon answered, and the dialog stays shut', async () => {
    let land: (said: unknown) => void = () => undefined;
    const held = new Promise<unknown>((r) => { land = r; });
    const m = await opened({ answer: (method, p) => (method === 'chat.open' ? held : answer(method, p)) });
    m.term.feed('\r');
    m.term.feed(ESC);
    await settle();
    shut(m);
    land('Back in “why does the upload test hang?”. The answer that was running stopped; what it said stays in the chat you left.');
    await settle();
    expect(screen(m)).toContain('The answer that was running stopped');
    shut(m);
  });

  it('keeps a refusal in the dialog in the daemon’s own words', async () => {
    const m = await opened({ refuse: (method) => (method === 'chat.open' ? 'This folder has no chat by that id: /chats lists them.' : null) });
    m.term.feed('\r');
    await settle();
    expect(m.app.state().ui.chats).toMatchObject({ refused: 'This folder has no chat by that id: /chats lists them.' });
    expect(screen(m)).toContain('This folder has no chat by that id');
    expect(barRow(m)).toContain('why does the upload test hang?');
  });

  it('stays open across a resize, the bar still drawn', async () => {
    const m = await opened();
    m.term.resize({ cols: 80, rows: 24 });
    await settle();
    expect(barRow(m)).toContain('why does the upload test hang?');
    m.term.resize({ cols: 200, rows: 50 });
    await settle();
    expect(barRow(m)).toContain('why does the upload test hang?');
    expect(m.app.state().ui.chats).not.toBeNull();
  });
});
