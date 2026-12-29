// `/browser reload`: the extension a person loaded from Briefy's folder made to read that folder again, which else takes
// a press on the browser's extensions page after every new build. The store's copy is the store's to update.
import { until } from '../browser/cdp.js';
import type { Connection } from '../browser/older.js';
import { idleNow } from '../browser/read.js';
import type { BrowserLink } from './browser.js';
import { buildIn, EXTENSION_DIR, STORE_ID } from './browser-host.js';

/** The extension closes its socket, starts anew and asks for the key again: about a second, more on a slow start. */
const BACK_MS = 10_000;
const MS_PER_S = 1000;
const CHROMES = 'chrome-extension://';
const PRESS = 'press ↻ on the Briefy card at chrome://extensions';

/** A browser closes an extension's side panel as it loads the extension anew, and opens none by itself. */
const PANEL_WENT = 'the side panel closed with it: press Briefy’s icon to open it again';

export type ReloadOn = {
  readonly link: Pick<BrowserLink, 'connection' | 'browsers' | 'status'>;
  /** The line is the user's own, typed in Briefy on this computer. */
  readonly typed: boolean;
  readonly idle?: () => boolean;
  /** The mark of the build in the folder a person loads, or null where none can be read. */
  readonly build?: () => Promise<string | null>;
  readonly backMs?: number;
};

/** Why this browser's extension is not Briefy's to reload, or null. */
const notOurs = ({ browser, origin, build }: Connection): string | null => {
  if (!origin.startsWith(CHROMES)) return `browser: ${browser} reloads Briefy's add-on on its own extensions page only`;
  if (origin === `${CHROMES}${STORE_ID}`) return `browser: the extension in ${browser} is from the Chrome Web Store, which updates it by itself`;
  return build === undefined ? `browser: the extension in ${browser} is from before this command — ${PRESS} once; from then on /browser reload does it` : null;
};

/** The browser on its socket again: driven, or `waiting` behind another one; null when it did not come in time. */
const back = (link: ReloadOn['link'], was: Connection, ms: number): Promise<Connection | 'waiting' | null> => {
  let isGone = false;
  return until(() => {
    const now = link.connection();
    if (now !== null && now !== was && now.browser === was.browser) return now;
    const isHere = link.browsers().includes(was.browser);
    if (isHere && isGone) return 'waiting';
    isGone ||= !isHere;
    return null;
  }, ms);
};

/** What the browser runs once it had its time to come back. */
const cameBack = (was: Connection, now: Connection | 'waiting' | null, { folder, ms }: { readonly folder: string | null; readonly ms: number }): string => {
  if (now === null) return `browser: ${was.browser} did not come back within ${String(ms / MS_PER_S)} s — ${PRESS}`;
  if (now === 'waiting') return `browser: ${was.browser} loaded its extension again, and is used once you bring it to the front`;
  if (folder === null || now.build === folder) return `browser: ${was.browser} runs the newest extension now`;
  return `browser: ${was.browser} loaded its extension again, but from another folder than this Briefy's, which is ${EXTENSION_DIR}`;
};

/** What to say of a side panel open now that is gone once this is asked. */
const panelsGone = (was: Connection): (() => string) => {
  const open = was.panels();
  return () => (was.panels() < open ? ` · ${PANEL_WENT}` : '');
};

export const reloadSaid = async ({ link, typed, idle = idleNow, build = () => buildIn(EXTENSION_DIR), backMs = BACK_MS }: ReloadOn): Promise<string> => {
  if (!typed) return 'browser: /browser reload is yours to type, in Briefy on this computer';
  const folder = await build(), was = link.connection();
  if (was === null) return 'browser: no browser of yours is connected — /browser pair says what to do';
  const no = notOurs(was);
  if (no !== null) return no;
  if (folder === was.build) return `browser: ${was.browser} already runs the newest extension`;
  if (!idle() || link.status().recording !== '') return 'browser: something runs in the browser now, and a reload would cut it off — type it again once that has ended';
  const panelWent = panelsGone(was);
  was.reload();
  const said = cameBack(was, await back(link, was, backMs), { folder, ms: backMs });
  return `${said}${panelWent()}`;
};
