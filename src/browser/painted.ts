// A browser throws away what a hand does to a page whose first frame is still held back, all but the pointer's moves, and
// answers as if it had been taken. So the first real input to a document waits until the page says that it has painted.
import { sleep, within } from '../core/time.js';
import { isRecord, type Debug } from './hand-acts.js';

/** How long a page gets to paint: one that never says it did takes its input after that, as before. */
const PAINT_MS = 1000;
const ROUND_MS = 50;

/** Answered at once, by no frame and no timer of the page: a hidden page's may stand still. */
const PAINTED = `[performance.timeOrigin, performance.getEntriesByType('paint').length > 0]`;
/** By tab, the document that was waited for in vain: it is not waited for again. */
const givenUp = new Map<number, number>();

/** The document in the tab where it has not painted yet, else null: one that has, or an answer that says neither. */
const unpainted = async (debug: Debug, ms: number): Promise<number | null> => {
  const got = await within(debug('Runtime.evaluate', { expression: PAINTED, returnByValue: true }), ms);
  const answer = got?.ok === true ? got.value.result['result'] : undefined;
  const value = isRecord(answer) ? answer['value'] : undefined;
  return Array.isArray(value) && typeof value[0] === 'number' && value[1] === false ? value[0] : null;
};

/** Until the tab's page has painted, or its time is over: whether it had to be waited for. */
export const untilPainted = async (debug: Debug, tabId: number): Promise<boolean> => {
  const by = Date.now() + PAINT_MS;
  let page: number | null = null;
  for (let left = PAINT_MS; left > 0; left = by - Date.now()) {
    const now = await unpainted(debug, left);
    if (now === null || givenUp.get(tabId) === now) return page !== null;
    page = now;
    await sleep(ROUND_MS);
  }
  if (page !== null) givenUp.set(tabId, page);
  return page !== null;
};
