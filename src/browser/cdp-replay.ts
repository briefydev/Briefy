// Rung B on the daemon's own Chrome (T11; T8's `replay` call): a kept flow's GETs made again as the user — with
// the profile's cookies, over the DevTools wire's own loader rather than a page, so no tab loads and no
// origin's CORS stands in the way — and answered as a status and the words of the body, read by the very
// function the extension reads them with (`page-scripts.ts bodyWords`). Never a write: the daemon lists only
// GETs, and only a load is made.
import { fit } from '../core/fit.js';
import { isRecord, text, type Cdp, type Params } from './cdp.js';
import type { CdpTab } from './cdp-tab.js';
import type { Answer } from './protocol.js';

const FAILED = 0;
type Loaded = { readonly status: number; readonly type: string; readonly body: string };
type Deps = { readonly cdp: Cdp; readonly tab: CdpTab; readonly words: (type: string, body: string) => string };

/** A stream of the wire's read to its end, and closed. */
const drained = async (tab: CdpTab, handle: string): Promise<string> => {
  const parts: string[] = [];
  for (;;) {
    const chunk = await tab.call('IO.read', { handle });
    parts.push(chunk['base64Encoded'] === true ? Buffer.from(text(chunk['data']), 'base64').toString('utf8') : text(chunk['data']));
    if (chunk['eof'] === true) break;
  }
  await tab.call('IO.close', { handle }).catch(() => undefined);
  return parts.join('');
};

const contentType = (headers: unknown): string => {
  if (!isRecord(headers)) return '';
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
  return key === undefined ? '' : text(headers[key]);
};

/** One URL loaded as the user: its status, its type, its body — or status 0 for one that did not load. */
const loadOne = async (d: Deps, url: string): Promise<Loaded> => {
  const got: Params = await d.tab.call('Network.loadNetworkResource', { frameId: d.tab.frameId(), url, options: { disableCache: true, includeCredentials: true } }).catch((): Params => ({}));
  const r = isRecord(got['resource']) ? got['resource'] : {};
  if (r['success'] !== true || typeof r['stream'] !== 'string') return { status: typeof r['httpStatusCode'] === 'number' ? r['httpStatusCode'] : FAILED, type: '', body: '' };
  return { status: typeof r['httpStatusCode'] === 'number' ? r['httpStatusCode'] : FAILED, type: contentType(r['headers']), body: await drained(d.tab, r['stream']) };
};

/** Each request loaded again, in order, and answered with its words — `chars` of each at most, and `left`, how many
 *  more there were. */
export const replayOnCdp = async (d: Deps, requests: readonly { readonly url: string }[], chars: number): Promise<Answer> => {
  const results = await Promise.all(requests.map(async (r) => {
    const got = await loadOne(d, r.url);
    const words = fit(d.words(got.type, got.body), chars);
    return { url: r.url, status: got.status, text: words.text, ...(words.left === 0 ? {} : { left: words.left }) };
  }));
  return { of: 'replay', results };
};
