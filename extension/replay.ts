// A kept flow's requests, made again (T8, D3 rung B "network replay"): the GETs a page made while a goal ran the
// first time, fetched by this service worker with the user's own cookies — `credentials: 'include'`, and the
// host permission makes the request first-party for the cookie's SameSite rule — and answered as a status and
// the words of the body, so a read-type goal is checked against the site's answers without a tab, a load or a
// model turn. Never a write: the daemon lists only GETs, and only GET is sent. The words: a JSON body's strings
// in document order, an HTML body's text with its scripts and styles struck out, any other body as it is —
// `replayChars` of each at most, the daemon's number (`welcome`), and `left`, how many characters more there were: the
// daemon says so where it hands the words on (`src/browser/record-net.ts`).
//
// `wordsOf` is one function that reaches nothing outside itself: the daemon's own Chrome (T11) takes it from
// this build and calls it on the bodies it fetched over the DevTools wire, so an answer reads the same on
// either backend.
import type { Answer } from '../src/browser/protocol.js';
import { fit } from '../src/core/fit.js';

const FAILED = 0;

/** A body as words, by its type: a JSON body's strings in order, an HTML body's text with scripts and styles
 *  struck out and the common entities back, any other body with its whitespace folded.
 *  @public — the daemon takes it from the build by name (`src/browser/page-scripts.ts`). */
export const wordsOf = (type: string, body: string): string => {
  const SPACE = ' ';
  const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': SPACE };
  /** Every string in a JSON value, in order — the words a page would render from it. */
  const stringsIn = (v: unknown, out: string[]): void => {
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v));
    else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
    else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) stringsIn(x, out);
  };
  /** An HTML body as words: scripts and styles gone, tags gone, the common entities back, one space between words. */
  const htmlWords = (html: string): string =>
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, SPACE)
      .replace(/<[^>]+>/gu, SPACE)
      .replace(/&(amp|lt|gt|quot|#39|nbsp);/gu, (m) => ENTITIES[m] ?? m)
      .replace(/\s+/gu, SPACE)
      .trim();
  if (type.includes('json')) {
    try {
      const out: string[] = [];
      stringsIn(JSON.parse(body), out);
      return out.join(SPACE);
    } catch {
      return body;
    }
  }
  return type.includes('html') ? htmlWords(body) : body.replace(/\s+/gu, SPACE).trim();
};

type Replayed = Extract<Answer, { readonly of: 'replay' }>['results'][number];

const one = async (url: string, chars: number): Promise<Replayed> => {
  try {
    const res = await fetch(url, { method: 'GET', credentials: 'include', redirect: 'follow' });
    const body = await res.text();
    const words = fit(wordsOf(res.headers.get('content-type') ?? '', body), chars);
    return { url, status: res.status, text: words.text, ...(words.left === 0 ? {} : { left: words.left }) };
  } catch {
    return { url, status: FAILED, text: '' };
  }
};

/** Each request fetched again, in order, and answered. */
export const replay = async (requests: readonly { readonly url: string }[], chars: number): Promise<Answer> => ({ of: 'replay', results: await Promise.all(requests.map((r) => one(r.url, chars))) });
