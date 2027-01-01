// The phone's page, on its own script (row 41). A button pressed for a card the daemon no longer holds — answered
// elsewhere, or taken down because nothing waits on it now — went nowhere, and the page said nothing: it disabled the
// button and never read what `question.answer` said back. Run here on stand-ins for the browser, with the page's real
// sealing: a relay that answers each call with a box only this page's key opens (`core/seal.ts`).
import { runInThisContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { newSealKey, seal, sealContext, unseal } from '../core/seal.js';
import { isObject } from '../core/schema.js';
import { until } from '../workers/fixture.js';
import { CARD_AT_COMPUTER, CARD_IN_WORDS, CARD_SECRET } from '../core/card-words.js';
import { relayPage } from './relay-page.js';

const ID = 'd1';
const WAIT_MS = 2_000;

/** A stand-in for one element the page writes into. */
type Shown = { textContent: string; innerHTML: string; value: string; readonly addEventListener: (type: string, listener: (e: unknown) => unknown) => void };

/** The page's event stream: nothing arrives until a case feeds it an event (`Page.feed`). */
const streams: Stream[] = [];
class Stream {
  onmessage: ((e: { readonly data: string }) => unknown) | null = null;
  constructor() {
    streams.push(this);
  }
  addEventListener(): void {
    // No snapshot is sent: each case feeds the events it needs.
  }
}

type Page = { readonly line: (text: string) => unknown; readonly press: (questionId: string, label: string) => unknown; readonly send: (questionId: string) => unknown; readonly calls: () => Promise<readonly unknown[]>; readonly said: () => string; readonly feed: (event: Readonly<Record<string, unknown>>) => Promise<unknown>; readonly cards: () => string };

/** The page's script on stand-ins for the browser — one element per selector, the click it listens for, and a relay
 *  that answers every call with `answer`, sealed under the link's key — and the line it says under the cards. */
const pageAnswering = (answer: Readonly<Record<string, unknown>>): Page => {
  const key = newSealKey();
  const boxes: string[] = [];
  const shown = new Map<string, Shown>();
  const element = (selector: string): Shown => {
    const known = shown.get(selector) ?? { textContent: '', innerHTML: '', value: '', addEventListener: (type, listener) => { if (type === 'submit') submit = listener; } };
    shown.set(selector, known);
    return known;
  };
  let click: (e: unknown) => unknown = () => undefined, submit: (e: unknown) => unknown = () => undefined;
  const document = {
    querySelector: element,
    addEventListener: (type: string, listener: (e: unknown) => unknown) => {
      if (type === 'click') click = listener;
    },
  };
  const relay = async (_url: string, init: { readonly body: string }): Promise<{ readonly json: () => Promise<unknown> }> => {
    const sent: unknown = JSON.parse(init.body);
    boxes.push(isObject(sent) ? String(sent['box']) : '');
    const id = isObject(sent) && typeof sent['id'] === 'string' ? sent['id'] : '';
    const box = await seal(key, sealContext.answer(ID), { id, ...answer });
    return { json: () => Promise.resolve({ id, box }) };
  };
  const script = relayPage(ID).split('<script>')[1]?.split('</script>')[0] ?? '';
  const run: unknown = runInThisContext(`(function (document, location, fetch, EventSource, setInterval) {${script}\n})`);
  if (typeof run !== 'function') throw new Error('the page has no script');
  Reflect.apply(run, undefined, [document, { search: '?k=phone', pathname: `/p/${ID}`, hash: `#s=${key}` }, relay, Stream, () => 0]);
  const stream = streams.at(-1);
  return {
    line: (text) => { element('input').value = text; return submit({ preventDefault: () => undefined }); },
    press: (questionId, label) => click({ target: { closest: () => ({ disabled: false, dataset: { q: questionId, a: label } }) } }),
    send: (questionId) => click({ target: { closest: () => ({ disabled: false, dataset: { q: questionId, send: '1' } }) } }),
    calls: () => Promise.all(boxes.map(async (box) => { const sent = await unseal(key, sealContext.call(ID), box); return sent.ok && isObject(sent.value) ? sent.value['params'] : sent; })),
    said: () => element('#said').textContent,
    feed: async (event) => stream?.onmessage?.({ data: JSON.stringify({ box: await seal(key, sealContext.event(ID), event) }) }),
    cards: () => element('#cards').innerHTML,
  };
};

/** Whether the page says anything under the cards within a short wait. */
const saysSomething = (page: Page): Promise<boolean> => until(() => page.said() !== '', WAIT_MS / 4);

describe('a button pressed on the phone’s page', () => {
  it('for a card the daemon no longer holds, says so under the cards, in the daemon’s own sentence', async () => {
    const closed = '#7\'s card is closed — its task was stopped';
    const page = pageAnswering({ error: closed });
    await page.press('q7', 'allow');
    expect(await until(() => page.said() !== '', WAIT_MS)).toBe(true);
    expect(page.said()).toBe(closed);
    // …into an element the page has: a browser's lookup of one it lacks is null, and the draw would throw.
    expect(relayPage(ID)).toContain('<div id="said"></div>');
  });

  it('taken, says nothing of it: the card comes down off the stream', async () => {
    const page = pageAnswering({ result: true });
    await page.press('q7', 'allow');
    expect(await saysSomething(page)).toBe(false);
  });
});

// A line the daemon refused came back to the page and was thrown away; the reply area shows only what the stream
// carries, and a refusal carries no reply.
describe('a line sent from the phone’s page', () => {
  it('refused, says why under the cards in the daemon’s words, until the next line', async () => {
    const refused = 'every task refused: #3 is already done';
    const page = pageAnswering({ error: refused });
    page.line('/pause all');
    expect(await until(() => page.said() !== '', WAIT_MS)).toBe(true);
    expect(page.said()).toBe(refused);
    page.line('/pause all');
    expect(page.said()).toBe('');
    expect(await until(() => page.said() === refused, WAIT_MS)).toBe(true);
    expect(await page.calls()).toEqual([{ input: '/pause all' }, { input: '/pause all' }]);
  });

  it('answered, says nothing there: the answer comes on the stream', async () => {
    const page = pageAnswering({ result: 'paused #3' });
    page.line('/pause 3');
    expect(await saysSomething(page)).toBe(false);
  });
});

describe('a card answered with a letter, on the phone’s page', () => {
  it('reads Yes and No on its buttons, and sends the letter', async () => {
    const page = pageAnswering({ result: true });
    await page.feed({ type: 'question.asked', questionId: 'c', text: 'Carry on?', options: ['y', 'n'], kind: 'question' });
    expect(page.cards()).toContain('data-a="y">Yes</button>');
    expect(page.cards()).toContain('data-a="n">No</button>');
    await page.press('c', 'y');
    expect(await page.calls()).toEqual([{ questionId: 'c', answer: 'y' }]);
  });
});

describe('a card that takes several answers, on the phone’s page', () => {
  it('ticks and unticks with a press, and sends the ticked ones together', async () => {
    const page = pageAnswering({ result: true });
    await page.feed({ type: 'question.asked', questionId: 'c', text: 'which checks?', options: ['lint', 'types', 'unit, fast'], several: true, kind: 'question' });
    await page.send('c');
    expect(page.said()).toBe('nothing is ticked yet');
    expect(page.cards()).toContain('>Send the ticked answers</button>');
    for (const label of ['unit, fast', 'types', 'lint', 'types']) await page.press('c', label);
    expect(page.cards()).toContain('☑ lint');
    expect(page.cards()).toContain('☐ types');
    expect(await page.calls()).toEqual([]);
    await page.send('c');
    expect(await page.calls()).toEqual([{ questionId: 'c', answer: 'lint, unit, fast', picked: ['lint', 'unit, fast'] }]);
  });
});

// A card with nothing to press — answered in words, or a password — drew y and n on the phone, so a tap answered a
// password card "y" (row 41; the chat doors were fixed first, `clients/outbound.ts card`).
describe('a card with nothing to press, on the phone’s page', () => {
  it('draws no button, and says where it is answered; a card with answers keeps its buttons', async () => {
    const page = pageAnswering({});
    await page.feed({ type: 'question.asked', questionId: 'w', text: 'what should the new page be called?', options: [], taskId: '7', kind: 'question' });
    await page.feed({ type: 'question.asked', questionId: 's', text: 'password for app.example.com', options: [], taskId: '7', kind: 'question', secret: true });
    await page.feed({ type: 'question.asked', questionId: 'p', text: 'run ./setup.sh?', options: ['allow', 'deny'], taskId: '7', kind: 'permission' });
    await page.feed({ type: 'question.asked', questionId: 'h', text: `run: ls\n${CARD_AT_COMPUTER}`, options: ['allow', 'deny'], taskId: '7', kind: 'permission', here: true });
    const drawn = page.cards();
    expect(drawn).not.toContain('data-q="w"');
    expect(drawn).not.toContain('data-q="h"');
    expect(drawn).toContain(CARD_AT_COMPUTER);
    expect(drawn).not.toContain('data-q="s"');
    expect(drawn).toContain(CARD_IN_WORDS);
    expect(drawn).toContain(CARD_SECRET);
    expect(drawn).toContain('data-q="p" data-a="allow"');
  });
});
