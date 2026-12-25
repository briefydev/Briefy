// What ends with a phone's pairing (`briefy pair --new`): what it sent and has not begun is not run.
import { err, type Result } from './result.js';

/** What a phone's line or call answers where the phone was cut off before its turn came. */
export const CUT_OFF = 'not run — the phone that sent it was cut off';

type Gone = Pick<AbortSignal, 'aborted'>;
/** Why work that waits is not begun, asked as its turn comes; null where it goes on. */
export type Off = () => string | null;
export const whyCut = (cut: Gone | undefined): Off => () => (cut?.aborted === true ? CUT_OFF : null);
/** The same of a call: one with nobody to ask who sent it came by the relay (`taking.ts Asked`). */
export const callCut = (who: unknown, signal: Gone | undefined): Off => whyCut(who === undefined ? signal : undefined);
export const isOff = (off: Off | undefined): boolean => (off?.() ?? null) !== null;
/** `work`, begun only where nothing stops it by now. */
export const unlessCut = async <T>(off: Off | undefined, work: () => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const why = off?.() ?? null;
  return why === null ? work() : err(why);
};
/** The same where nothing is waited for: `next`, or why not. */
export const unlessWhy = <T>(why: string | null, next: () => Result<T, string>): Result<T, string> => (why === null ? next() : err(why));
export const whyNot = (r: Result<unknown, string>): string | null => (r.ok ? null : r.error);
/** Where a card's answer leaves the `off` of who gave it (`ask.ts answeredOff`). */
export type Asked = { off?: Off | undefined };

/** The signal of a line a phone sent (`relay-dial.ts Dial.cut`): any other caller that goes stops nothing. */
export const cutBy = (o: { readonly sender?: string | undefined; readonly signal?: Gone | undefined }): AbortSignal | undefined => (o.sender === 'phone' && o.signal instanceof AbortSignal ? o.signal : undefined);
