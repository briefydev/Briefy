// E162's page oracle (the ladder's L1 pages): the work served as it was left — the folder as the web root on loopback,
// as the verifier serves a page (`harness/page-look.ts servedStatic`) — and driven in a headless browser through `playwright-core` (a dependency already: the eval
// browser fixtures launch through it), with a fresh profile for every run so nothing a page stored leaks into the next.
// A check is the oracle's own script: it throws when the page does not do what the line asked, and it finds what it
// presses by the names the line gave them (a label, a button's text) — never by an id or a class the line never named.
import { chromium, type Page } from 'playwright-core';
import { servedStatic } from '../../harness/page-look.js';
import type { Hear } from './hidden-check.js';

/** The oracle's script: drives the page at `url` and throws where it does not hold. */
export type PageCheck = (page: Page, url: string) => Promise<void>;

/** How long one press or one read may wait on the page before the check is a fail. */
const STEP_MS = 15_000;
/** How the oracle reads a page that never starts: the browser the installer puts beside `playwright-core`. */
const NO_BROWSER = 'no headless browser: run `node node_modules/playwright-core/cli.js install chromium-headless-shell` once';

/** Whether the page in `dir` passes `check`. A browser that cannot start throws (`NO_BROWSER`): that is the bench's
 *  fault, never the work's, and a run must stop on it rather than score every page a fail. */
export const pageHolds = async (dir: string, check: PageCheck, hear?: Hear): Promise<boolean> => {
  const served = await servedStatic(dir);
  const browser = await chromium.launch({ headless: true }).catch((e: unknown) => {
    served.stop();
    throw new Error(`${NO_BROWSER} (${e instanceof Error ? e.message.split('\n')[0] ?? '' : String(e)})`);
  });
  try {
    const page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(STEP_MS);
    await check(page, served.url);
    return true;
  } catch (error) {
    // What the script threw is why the page does not hold: kept for the result row (`hidden-check.ts`).
    hear?.(error);
    return false;
  } finally {
    await browser.close();
    served.stop();
  }
};
