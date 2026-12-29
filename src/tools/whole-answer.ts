// A goal's own answer, passed on as the chat's reply: the model that would only tell it again is not asked. The model of
// the chat says in its call that the goal is all the user asked for; whether it was reached is read off the
// goal. Only a path whose turn can end on a tool's result takes it; on any other the model answers.
import { knownSaidHidden } from '../core/secrets.js';
import type { Outcome } from '../drive/drive.js';
import type { Took } from '../drive/took.js';
import { NOTE_BEFORE } from '../drive/unfinished.js';
import { secretsKnown } from '../providers/keys.js';
import type { ToolContext } from './types.js';

/** Off while a goal can be reached with a condition of it not shown: the chat's model tells its answer then. */
export const GOAL_REPLY: { readonly given: boolean } = { given: false };
/** What the chat's model is told of `whole`: nothing of a reply it would then leave to a goal that gives none. */
export const WHOLE_GOAL = {
  said: GOAL_REPLY.given ? 'whole: true only when this one goal is everything the user asked for: once it is reached, its answer is shown to them as your reply, and you are not asked again; a question the page answers counts too, and Briefy adds the page’s address; leave it out when they asked for more, for a report, a table, a comparison, a picture, or your judgement, and whenever in doubt. ' : '',
  field: `do: the goal is all the user asked for${GOAL_REPLY.given ? ', so its answer is the reply' : ''}`,
};

type Turn = Pick<ToolContext, 'run' | 'turnId'>;
/** By the chat's run, for its newest turn alone. */
const waiting = new Map<string, { readonly turnId: string; readonly text: string }>();

/** Whether the goal's own note says all there is: it was reached, no act may or may not have happened, and no file came
 *  that the note does not know of. */
const saysAll = (o: Outcome, took: readonly Took[]): boolean =>
  o.done && !took.some(({ seen }) => seen === 'unknown') && o.files?.endsWith(NOTE_BEFORE) !== true;

/** The reply a goal's outcome makes, or null where the chat's model has something to add. Pictures it took were for its own
 *  eyes. An answer read off a page names it. */
export const replyOf = (o: Outcome, took: readonly Took[]): string | null => {
  const note = (o.note ?? '').trim();
  if (note === '' || !saysAll(o, took)) return null;
  const at = took.length > 0 || o.at === undefined || note.includes(o.at) ? '' : o.at;
  return [note, o.files?.startsWith(SAVED) === true ? o.files : '', at].filter((part) => part !== '').join('\n\n');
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
