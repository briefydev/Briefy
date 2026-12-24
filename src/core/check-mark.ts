// The mark a check's row wears, read in one place by the client's screens and by the reports written as text.
import type { Stamped } from './events.js';

type CheckRow = Pick<Extract<Stamped, { type: 'task.verified' }>['checks'][number], 'ok' | 'evidence' | 'warning' | 'ungated' | 'notChecked'>;
export type CheckStatus = 'ok' | 'noted' | 'fail' | 'not run';

/** `noted`: it held nothing up and has something to say, which is no plain pass. */
export const CHECK_MARK: Readonly<Record<CheckStatus, string>> = { ok: '✓', noted: '△', fail: '✗', 'not run': '○' };

/** Read off the verdict's fields: `evidence` is what the check printed, which may begin with any words. */
const idle = (check: CheckRow): boolean => check.ungated === true || check.notChecked === true;

export const checkStatus = (check: CheckRow): CheckStatus => {
  if (idle(check)) return 'not run';
  if (!check.ok) return 'fail';
  return check.warning === true ? 'noted' : 'ok';
};
