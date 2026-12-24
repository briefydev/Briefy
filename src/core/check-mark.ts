// The mark a check's row wears, read in one place by the client's screens and by the reports written as text.
import type { Stamped } from './events.js';
import { RAN_NOTHING, UNGATED, UNGATED_OWN } from './words.js';

type CheckRow = Pick<Extract<Stamped, { type: 'task.verified' }>['checks'][number], 'ok' | 'evidence' | 'warning' | 'notChecked'>;
export type CheckStatus = 'ok' | 'noted' | 'fail' | 'not run';

/** `noted`: it held nothing up and has something to say, which is no plain pass. */
export const CHECK_MARK: Readonly<Record<CheckStatus, string>> = { ok: '✓', noted: '△', fail: '✗', 'not run': '○' };

const idle = (check: CheckRow): boolean =>
  check.notChecked === true || check.evidence.startsWith(RAN_NOTHING) || check.evidence.startsWith(UNGATED) || check.evidence.startsWith(UNGATED_OWN) || /^(?:not applicable —|(?:did not run|not run)\b)/u.test(check.evidence);

export const checkStatus = (check: CheckRow): CheckStatus => {
  if (idle(check)) return 'not run';
  if (!check.ok) return 'fail';
  return check.warning === true ? 'noted' : 'ok';
};

/** What a task's row wears after a verdict that did not pass, from its red rows: what goes back only once
 *  (`harness/verify.ts onceOnly`) is no refusal. */
export const refusedSaid = (red: readonly { readonly name: string; readonly once?: true | undefined }[]): string =>
  `${red.length > 0 && red.every((row) => row.once === true) ? 'went back once for' : 'gate refused'} ${red.map((row) => row.name).join(' · ')}`;
