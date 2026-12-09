// The user's own hand on a page (E101, T7): what a person does in their Chrome, done over the DevTools wire in
// the throwaway one — a mouse press on an element's centre, text typed where the caret is, an option chosen —
// so the recorder sees what it sees when a person browses: real clicks, real input events, never a script's
// `.click()`. The eval never reaches for the extension's own runner here: the recording must be the user's.
import { z } from 'zod';
import { evaluate, type Chrome, type Page } from '../browser-fixture.js';

const HALF = 2;
/** What the recorder needs to have sent up the last of it: a batch, and the settle after a click. */
export const FLUSH_MS = 700;
/** A person's pace between two steps: the page settles (`IDLE_MS`) before the next press. */
const PACE_MS = 650;

const boxOf = async (chrome: Chrome, page: Page, selector: string): Promise<{ readonly x: number; readonly y: number }> => {
  const got = await evaluate(chrome, page, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / ${String(HALF)}, y: r.y + r.height / ${String(HALF)} }; })()`);
  const at = z.object({ x: z.number(), y: z.number() }).safeParse(got);
  if (!at.success) throw new Error(`nothing at ${selector}`);
  return at.data;
};

/** A press: down and up on the element's centre, as a mouse does it. */
export const press = async (chrome: Chrome, page: Page, selector: string): Promise<void> => {
  const { x, y } = await boxOf(chrome, page, selector);
  await chrome.cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page.sessionId);
  await chrome.cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, page.sessionId);
  await chrome.cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, page.sessionId);
};

/** Text typed into a field: the field pressed, then the text inserted where the caret is. */
export const typeIn = async (chrome: Chrome, page: Page, selector: string, text: string): Promise<void> => {
  await press(chrome, page, selector);
  await chrome.cdp.call('Input.insertText', { text }, page.sessionId);
};

/** An option chosen in a select: what the page sees when a person picks one — the value set, `input` and
 *  `change` said — since a native popup is nobody's to press in a headless Chrome. */
const choose = async (chrome: Chrome, page: Page, selector: string, value: string): Promise<void> => {
  await evaluate(chrome, page, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
};

/** A step of the twelve: an item typed, a button or a link pressed, the theme chosen. */
type Twelve = { readonly kind: 'type'; readonly text: string } | { readonly kind: 'press'; readonly what: 'add' | 'settings' | 'save' | 'home' } | { readonly kind: 'theme'; readonly value: string };
const SELECTOR: Readonly<Record<Extract<Twelve, { kind: 'press' }>['what'], string>> = { add: '#add', settings: 'a[data-panel="settings"]', save: '#save', home: 'a[data-panel="home"]' };
/** The list app browsed as a person browses it: twelve steps across its two panels. */
export const TWELVE: readonly Twelve[] = [
  { kind: 'type', text: 'Buy milk' },
  { kind: 'press', what: 'add' },
  { kind: 'type', text: 'Eggs' },
  { kind: 'press', what: 'add' },
  { kind: 'press', what: 'settings' },
  { kind: 'theme', value: 'Dark' },
  { kind: 'press', what: 'save' },
  { kind: 'press', what: 'home' },
  { kind: 'type', text: 'Bread' },
  { kind: 'press', what: 'add' },
  { kind: 'press', what: 'settings' },
  { kind: 'press', what: 'save' },
];

const one = (chrome: Chrome, page: Page, step: Twelve): Promise<void> => {
  switch (step.kind) {
    case 'type':
      return typeIn(chrome, page, '#new', step.text);
    case 'press':
      return press(chrome, page, SELECTOR[step.what]);
    case 'theme':
      return choose(chrome, page, '#theme', step.value);
  }
};

/** The steps done in order at a person's pace: a look before each press, so the page has settled. */
export const browse = async (chrome: Chrome, page: Page, steps: readonly Twelve[]): Promise<void> => {
  for (const step of steps) {
    await new Promise((resolve) => setTimeout(resolve, PACE_MS));
    await one(chrome, page, step);
  }
};
