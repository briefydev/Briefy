// The cookies a browser forgets when it quits: a site's sign-in that lasts "until the browser closes". Our own Chrome
// closes when nothing uses it, which is no word of the person's, so they are carried to the next one. They stay in the
// daemon's memory and are never written down.
import { isRecord, type Cdp } from './cdp.js';

export type SessionCookie = Readonly<Record<string, unknown>>;

/** The two things the browser says of a cookie that are no part of setting it. */
const SAID_ONLY: ReadonlySet<string> = new Set(['size', 'session']);
const settable = (c: SessionCookie): SessionCookie => Object.fromEntries(Object.entries(c).filter(([key]) => !SAID_ONLY.has(key)));

/** Read while a page is still open: Chrome may put its profile away with the last one, and these cookies with it. */
export const sessionCookies = async (cdp: Cdp): Promise<readonly SessionCookie[]> => {
  const { cookies } = await cdp.call('Storage.getCookies');
  return (Array.isArray(cookies) ? cookies.filter(isRecord) : []).filter((c) => c['session'] === true);
};

/** Every cookie that lasts until the browser closes, taken out of it by setting each as already expired: how many it
 *  refused. Cookies with a date of their own are left as they are. */
export const forgetSession = async (cdp: Cdp): Promise<number> => {
  const gone = await Promise.allSettled((await sessionCookies(cdp)).map((c) => cdp.call('Storage.setCookies', { cookies: [{ ...settable(c), expires: 1 }] })));
  return gone.filter((s) => s.status === 'rejected').length;
};

/** Set once a page is open, for the same reason. Each by itself, so one the browser refuses costs no other: how many it refused. */
export const restoreCookies = async (cdp: Cdp, cookies: readonly SessionCookie[]): Promise<number> => {
  const set = await Promise.allSettled(cookies.map((c) => cdp.call('Storage.setCookies', { cookies: [settable(c)] })));
  return set.filter((s) => s.status === 'rejected').length;
};
