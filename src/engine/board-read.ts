// The board a client reads: a page at a time, so no one call holds the daemon's loop for every row the repo ever
// filed, and the rows are the board's exactly, in its order. A daemon older than paging answers the whole board as an
// array whatever is asked, and that is read as the board too.
import { boardPage, boardResult, type BoardRow } from '../core/rpc.js';
import type { Client } from '../ui/client.js';

/** Rows per call: a page a loaded daemon answers at once, and a 2,000-row board in ten calls. */
const BOARD_PAGE = 200;

/** The whole board, or null where a page did not answer (S17: an empty board is an answer, a failed read is not). */
export const readBoard = async (client: Pick<Client, 'call'>): Promise<readonly BoardRow[] | null> => {
  const rows: BoardRow[] = [];
  let after: string | null = null;
  do {
    const r = await client.call('board.list', { limit: BOARD_PAGE, ...(after === null ? {} : { after }) });
    if (!r.ok) return null;
    const whole = boardResult.safeParse(r.value);
    if (whole.success) return whole.data;
    const page = boardPage.safeParse(r.value);
    if (!page.success) return null;
    rows.push(...page.data.rows);
    after = page.data.next;
  } while (after !== null);
  return rows;
};
