// The options page (T3, T33): what the link is doing, in a line. Nothing is typed here any more — the browser hands
// the worker the daemon's key through the native messaging host the daemon registered — so the page shows the
// link as the worker keeps reporting it, and when the host answered nothing, the host's own word on why: no
// registration in this browser (`briefy browser pair` writes it), or the daemon not up.
const status = document.querySelector<HTMLElement>('#status');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const show = (text: string): void => {
  if (status !== null) status.textContent = text;
};

type Kept = { readonly state: string; readonly tabs: number; readonly host: string; readonly token: string };

/** What the worker keeps, read whole: the link's state and tabs, the host's last word, the token it holds. */
const keptOf = (got: unknown): Kept => {
  const g = isRecord(got) ? got : {};
  const link = isRecord(g['link']) ? g['link'] : {};
  return { state: typeof link['state'] === 'string' ? link['state'] : '', tabs: typeof link['tabs'] === 'number' ? link['tabs'] : 0, host: typeof g['host'] === 'string' ? g['host'] : '', token: typeof g['token'] === 'string' ? g['token'] : '' };
};

/** The line for what is kept: connected and how many tabs; the host's word when it had one; else where it stands. */
const lineOf = (k: Kept): string => {
  if (k.state === 'connected') return `connected, ${String(k.tabs)} tab${k.tabs === 1 ? '' : 's'}`;
  if (k.host !== '') return `not connected — the host says: ${k.host}\nrun briefy in a terminal; briefy browser pair registers the host in this browser`;
  if (k.state !== '') return `${k.state} — the worker reconnects on its own`;
  return k.token === '' ? 'waiting for the background service\'s key…' : 'paired, connecting…';
};

/** The link as the worker last reported it, in a line; and the host's word when there is no link yet. */
const showLink = async (): Promise<void> => {
  show(lineOf(keptOf(await chrome.storage.local.get(['link', 'token', 'host']))));
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('link' in changes || 'host' in changes)) void showLink();
});
void showLink();

// A page script loaded as a module (`options.html`), said so: the extension's files are scripts unless they say
// otherwise (`tsconfig.json moduleDetection`), because the one the manifest puts in every page (T10,
// `content-pointed.ts`) has to be one — Chrome runs a content script as a classic script.
export {};
