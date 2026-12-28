// Whether the user agreed to what the extension reads (`options.html`): asked once, after an install. Until then the
// worker asks Briefy for no key and opens no socket, and no page is read.
import { isRecord } from './page.js';

const KEY = 'agreed';

/** Agreed on the page, or here from before the page was: only a worker that may connect keeps the link's state. */
export const agreed = async (): Promise<boolean> => {
  const got: unknown = await chrome.storage.local.get([KEY, 'link']);
  return isRecord(got) && (got[KEY] === true || 'link' in got);
};
export const agree = (): Promise<void> => chrome.storage.local.set({ [KEY]: true });
/** Whether a change of the storage is the user agreeing. */
export const isAgreeing = (changes: Record<string, unknown>, area: string): boolean => area === 'local' && KEY in changes;
