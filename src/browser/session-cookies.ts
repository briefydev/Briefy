// The cookies a browser forgets when it quits: a site's sign-in that lasts "until the browser closes". Our own Chrome
// closes when nothing uses it, which is no word of the person's, so they are carried to the next one. They stay in the
// daemon's memory and are never written down.
import { isRecord, type Cdp } from './cdp.js';

export type SessionCookie = Readonly<Record<string, unknown>>;

/** What the browser says of a cookie and does not take back as said. */
const SAID_ONLY: ReadonlySet<string> = new Set(['domain', 'size', 'session', 'expires']);

/** As the browser takes one back: a cookie of one host alone goes by its address, since a named domain covers the
 *  hosts under it too. */
const givenBack = (c: SessionCookie): SessionCookie => {
  const rest = Object.fromEntries(Object.entries(c).filter(([key]) => !SAID_ONLY.has(key)));
  const host = typeof c['domain'] === 'string' ? c['domain'] : '';
  return host.startsWith('.') ? { ...rest, domain: host } : { ...rest, url: `${c['secure'] === true ? 'https' : 'http'}://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}/` };
};

export const sessionCookies = async (cdp: Cdp): Promise<readonly SessionCookie[]> => {
  const { cookies } = await cdp.call('Storage.getCookies');
  return (Array.isArray(cookies) ? cookies.filter(isRecord) : []).filter((c) => c['session'] === true);
};

/** Each set by itself, so one the browser refuses costs no other: how many it refused. */
export const restoreCookies = async (cdp: Cdp, cookies: readonly SessionCookie[]): Promise<number> => {
  const set = await Promise.allSettled(cookies.map((c) => cdp.call('Storage.setCookies', { cookies: [givenBack(c)] })));
  return set.filter((s) => s.status === 'rejected').length;
};
