// `briefy say --request-id <id>`, with no line (front-door E1): what became of the line a script sent under that id —
// read back with `action.get` (`harness/request-look.ts`), never by sending the line again. A script that lost the
// answer, or the words, or the daemon it sent them to, asks here: still being answered, answered and the task it
// filed, refused, or cut by a Briefy that stopped before it answered.
import { err, ok, type Result } from '../core/result.js';
import { workLabel } from '../core/goal.js';
import { requestRow, type RequestRow } from '../core/rpc.js';
import type { Client } from '../ui/client.js';

/** sysexits' EX_TEMPFAIL: the line is still being answered — ask again. */
const NOT_YET_EXIT = 75;
const REFUSED_EXIT = 1;

/** Each place a named line can be, as the say's exit code: 0 answered, 75 still being answered, 1 refused or cut. */
export const REQUEST_EXIT: Readonly<Record<RequestRow['phase'], number>> = { answered: 0, taken: NOT_YET_EXIT, refused: REFUSED_EXIT, cut: REFUSED_EXIT };

/** The line under `ref`, as the daemon kept it. */
export const askedAbout = async (c: Pick<Client, 'call'>, ref: string): Promise<Result<RequestRow, string>> => {
  const r = await c.call('action.get', { ref });
  if (!r.ok) return r;
  const row = requestRow.safeParse(r.value);
  return row.success ? ok(row.data) : err('this daemon does not say what became of a request id — run briefy again for the new one');
};

/** The words for a person: the id, where its line is and the task it filed, then what it answered. */

export const requestWords = (row: RequestRow): string => {
  const task = row.filed.at(-1) ?? row.goal;
  const head = [row.ref, row.phase === 'taken' ? 'taken · still being answered' : row.phase, ...(task === undefined ? [] : [workLabel(task)])].join(' · ');
  return row.answer === '' ? `${head}\n${row.input}` : `${head}\n${row.answer}`;
};
