// The built side panel open in the stand's Chrome (`browser-stand.ts`), at a width and in a theme, for its test and its
// pictures. What it draws comes through the daemon's front door from a scripted client; the states with no daemon
// behind them come from what its page finds as it starts: no agreement, no key, a socket that closes, a socket that says nothing;
// an older daemon is the real one with a word taken out.
import { sleep } from '../core/time.js';
import { evaluate, type Chrome, type Page } from './browser-fixture.js';

const HEIGHT = 820;
const POLL_MS = 50;
const WAIT_MS = 10_000;
/** The codes the browser knows the arrow keys by. */
const UP = 38, DOWN = 40;

/** A socket in place of the page's own: `CLOSED` ends it as nothing listening does, `SILENT` never answers. */
const socketThat = (does: string): string => `globalThis.WebSocket = class extends EventTarget { static OPEN = 1; readyState = 0; constructor() { super(); ${does} } send() {} close() {} };`;
/** The extension's storage holding this alone. */
const storing = (kept: string): string => `if (globalThis.chrome?.storage) Object.defineProperty(chrome.storage.local, 'get', { value: async () => (${kept}) });`;
const DOORS = {
  daemon: '',
  unasked: storing('{}'),
  unpaired: storing(`{ agreed: true, host: 'Specified native messaging host not found.' }`),
  closed: socketThat(`setTimeout(() => { this.dispatchEvent(new Event('close')); this.onclose?.(); });`),
  silent: socketThat(''),
  /** A daemon from before the panel sent pictures: the real door, less its word that it takes them. */
  older: `{ const Real = WebSocket; globalThis.WebSocket = class extends Real { #heard = null; get onmessage() { return this.#heard; } set onmessage(f) { this.#heard = f; super.onmessage = (e) => { if (!String(e.data).includes('"type":"takes"')) f(e); }; } }; }`,
} as const;

/** `page`: the options page in the panel's place. */
export type PanelView = { readonly page?: 'panel' | 'options'; readonly door?: keyof typeof DOORS; readonly width: number; readonly theme?: 'dark' | 'light' };
export type OpenPanel = { readonly read: (expression: string) => Promise<unknown>; /** Waits until the expression is true in the page. */ readonly until: (expression: string) => Promise<void>; /** The mouse pressed on an element, as a hand does it: `click()` leaves the focus where it was. */ readonly press: (selector: string) => Promise<void>; /** An arrow key pressed as a hand does it: only a real key makes the browser draw a focus ring again. */ readonly arrow: (to: 'Up' | 'Down') => Promise<void>; readonly png: () => Promise<Buffer>; readonly close: () => Promise<void> };

const text = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new Error(`the browser gave no ${what}`);
  return v;
};

const attached = async (chrome: Chrome): Promise<Page> => {
  const targetId = text((await chrome.cdp.call('Target.createTarget', { url: 'about:blank' }))['targetId'], 'page');
  const sessionId = text((await chrome.cdp.call('Target.attachToTarget', { targetId, flatten: true }))['sessionId'], 'session');
  return { targetId, sessionId };
};

/** A panel with nothing kept from the one before it. */
export const openPanel = async (chrome: Chrome, { page: which = 'panel', door = 'daemon', width, theme = 'dark' }: PanelView): Promise<OpenPanel> => {
  const page = await attached(chrome);
  const ask = (method: string, params: Record<string, unknown> = {}): ReturnType<Chrome['cdp']['call']> => chrome.cdp.call(method, params, page.sessionId);
  const read = (expression: string): Promise<unknown> => evaluate(chrome, page, expression);
  const until = async (expression: string): Promise<void> => {
    for (let waited = 0; (await read(expression)) !== true; waited += POLL_MS) {
      if (waited > WAIT_MS) throw new Error(`the panel never came to: ${expression}\nit shows: ${String(await read('document.body.innerText'))}`);
      await sleep(POLL_MS);
    }
  };
  await ask('Runtime.enable');
  await ask('Page.enable');
  await ask('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await ask('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  await ask('Page.addScriptToEvaluateOnNewDocument', { source: `void chrome.storage?.session?.clear(); ${DOORS[door]}` });
  await ask('Page.navigate', { url: `chrome-extension://${chrome.extensionId}/${which}.html` });
  await until(`location.protocol === 'chrome-extension:' && document.readyState === 'complete' && document.querySelector('#link') !== null`);
  const press = async (selector: string): Promise<void> => {
    const at = await read(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const [x, y] = Array.isArray(at) ? at.map(Number) : [];
    for (const type of ['mousePressed', 'mouseReleased']) await ask('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  const arrow = async (to: 'Up' | 'Down'): Promise<void> => {
    const key = { key: `Arrow${to}`, code: `Arrow${to}`, windowsVirtualKeyCode: to === 'Up' ? UP : DOWN };
    // The page takes keys as the one in use, whatever window is in front.
    await ask('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (const type of ['rawKeyDown', 'keyUp']) await ask('Input.dispatchKeyEvent', { type, ...key });
  };
  return {
    read, until, press, arrow,
    png: async () => Buffer.from(text((await ask('Page.captureScreenshot', { format: 'png' }))['data'], 'picture'), 'base64'),
    close: async () => { await chrome.cdp.call('Target.closeTarget', { targetId: page.targetId }); },
  };
};

/** How much wider than itself the page, or a part of it that scrolls, is: 0 where nothing scrolls sideways. */
export const SIDEWAYS = `Math.max(...[document.documentElement, ...document.querySelectorAll('main, section, details, [role="menu"]')].map((el) => el.scrollWidth - el.clientWidth))`;
