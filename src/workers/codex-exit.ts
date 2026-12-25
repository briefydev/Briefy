// What a Codex worker says when its program quits under it (`codex-events.ts workerEvents`): the SDK's words, read where they
// are caught, into what failed, why and what to do now. The words themselves go on as they came, for the store.
import { tryAgain } from '../core/fault.js';
import type { WorkerEvent } from './adapter.js';

/** The SDK's words when `codex exec` quits (`@openai/codex-sdk`: `Codex Exec exited with code 1: <stderr>`), the only
 *  account of it the SDK gives; a line of Codex's own log in that stderr, `… ERROR <where>: <what>`, is the part of its
 *  last words that says why; and what it prints on every start, before it has done anything, is no reason of its own. */
const EXITED = /^Codex Exec exited with code (\d+)(?:: ([\s\S]*))?$/u;
const VENDOR_ERROR = /\bERROR [a-z_]+(?:::[a-z_]+)*: ([^\n]+)/u;
const PRELUDE = 'Reading prompt from stdin';
/** Where no line says ERROR, its own first lines are why, one to a line: a card folds what runs past its rows behind
 *  `+N ▸` (`fault-card.ts`), and the store keeps every line. */
const exitWhy = (code: string, rest: string): string => {
  const said = VENDOR_ERROR.exec(rest)?.[1]?.trim() ?? '';
  if (said !== '') return `${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
  const own = rest.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith(PRELUDE));
  return own.length === 0 ? `Its program quit with code ${code} before it answered.` : [`Its program quit with code ${code}:`, ...own].join('\n');
};
export const exitFault = (message: string): Pick<Extract<WorkerEvent, { type: 'error' }>, 'fault'> => {
  const m = EXITED.exec(message);
  return m === null ? {} : { fault: tryAgain('Codex stopped', exitWhy(m[1] ?? '?', m[2] ?? '')) };
};
