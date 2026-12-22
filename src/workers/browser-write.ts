import { err, type Result } from '../core/result.js';
import type { BrowserSession } from './browser.js';

type Write = { readonly key: string; readonly since: number };
type Writes = { readonly active: Set<string>; readonly uncertain: Set<string>; last?: Write };
const writes = new WeakMap<BrowserSession, Writes>();

/** The site can commit a write and still return an error. Only a subsequent explicit observation
 * can release an uncertain write. Commands that arrive together never repeat the same pending act. */
export const observeWrites = (page: BrowserSession): void => {
  const state = writes.get(page);
  if (state) {
    state.uncertain.clear();
    delete state.last;
  }
};

const failedWrite = (page: BrowserSession, since: number): boolean => page.network().some((line) =>
  line.at >= since && /^(?:[45]\d\d|failed) (?:POST|PUT|PATCH|DELETE) /u.test(line.text));

/** What was done to what: the control, by its place in the page where that was read, so a second selector for the
 *  same submit button waits too; and the text typed or chosen, '' for a press. */
type Written = { readonly action: string; readonly control: string; readonly value: string };

/** An act is the same act only on the same page, on the same control, with the same value: a same-worded button on
 *  another row, the control at that place on another page, and other text into the same field all go ahead. */
export const writeOnce = async (page: BrowserSession, done: Written, run: () => Promise<Result<string, string>>): Promise<Result<string, string>> => {
  const state: Writes = writes.get(page) ?? { active: new Set(), uncertain: new Set() };
  writes.set(page, state);
  const key = JSON.stringify([page.at(), done.action, done.control, done.value]);
  if (state.last && failedWrite(page, state.last.since)) state.uncertain.add(state.last.key);
  if (state.active.has(key)) return err('This browser action is already in progress. Wait for its receipt.');
  if (state.uncertain.has(key)) {
    return err('The previous action may have reached the site. Open the saved state or read the page with text before repeating it.');
  }
  state.active.add(key);
  const write = { key, since: Date.now() };
  try {
    const result = await run();
    state.last = write;
    if (!result.ok || failedWrite(page, write.since)) state.uncertain.add(key);
    return result;
  } catch (cause) {
    state.uncertain.add(key);
    throw cause;
  } finally {
    state.active.delete(key);
  }
};
