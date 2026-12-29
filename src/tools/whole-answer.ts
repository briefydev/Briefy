// A goal's own answer, passed on as the chat's reply: the model that would only tell it again is not asked. The model of
// the chat says in its call that the goal is all the user asked for; whether it was reached, and changed something, is
// read off the goal. Only a path whose turn can end on a tool's result takes it; on any other the model answers.
import { knownSaidHidden } from '../core/secrets.js';
import type { Outcome } from '../drive/drive.js';
import type { Took } from '../drive/took.js';
import { secretsKnown } from '../providers/keys.js';
import type { ToolContext } from './types.js';

type Turn = Pick<ToolContext, 'run' | 'turnId'>;
/** By the chat's run, for its newest turn alone. */
const waiting = new Map<string, { readonly turnId: string; readonly text: string }>();

/** The reply a goal's outcome makes, or null where the chat's model has something to add: nothing was changed, an act may or
 *  may not have happened, the goal was not reached, or it took pictures. */
export const replyOf = (o: Outcome, took: readonly Took[]): string | null => {
  const changed = took.some(({ seen }) => seen === 'expected' || seen === 'changed') && !took.some(({ seen }) => seen === 'unknown');
  if (!o.done || !changed || o.pictures !== undefined || (o.note ?? '').trim() === '') return null;
  return [o.note, o.files?.startsWith(SAVED) === true ? o.files : ''].filter((part) => part !== '').join('\n\n');
};
/** How `Outcome.files` begins where there are any (`drive/unfinished.ts`). */
const SAVED = 'saved: ';

/** Kept until the path takes it; null takes back what an earlier call of the turn left. */
export const passOn = ({ run = '', turnId }: Turn, text: string | null): void => {
  if (text === null) waiting.delete(run);
  else waiting.set(run, { turnId, text: knownSaidHidden(text, secretsKnown()) });
};
export const passedOn = ({ run = '', turnId }: Turn): string | null => {
  const was = waiting.get(run);
  waiting.delete(run);
  return was?.turnId === turnId ? was.text : null;
};
