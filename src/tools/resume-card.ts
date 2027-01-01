// **The user's yes to carry on what they stopped or paused**, asked where the chat's resume met their hold. The yes
// lifts only the stop and the pause the card named; the card comes down with the turn that asked it, so a late answer
// lifts nothing.
import { cardRefused, KILLED_BY_YOU, stoppedBy, stopWords } from '../core/words.js';
import { err, mapErr, type Result } from '../core/result.js';
import type { Store, TaskRow } from '../memory/store.js';
import { BY_YOU, refusedSaid, type HoldRevision, type Refused, type ResumeRefused, type ToolContext } from './types.js';

/** `untyped`: the turn that asks is one nobody typed, where a no the user gave already stands. */
type Carding = { readonly ask: ToolContext['ask']; readonly store: Pick<Store, 'task' | 'events'>; readonly untyped: boolean };
/** The chat's resume again, as the user's own for exactly what the card asked about. */
type Yes = (revision: HoldRevision) => Promise<Result<string, string | ResumeRefused>>;
/** The words the resume carries to the task, and whether the chat wrote them. */
type Words = { readonly text: string; readonly by?: 'briefy' | undefined };
/** The card, asked on one turn's own ask: what a door that may raise it is given. */
export type ResumeCard = (refused: ResumeRefused, yes: Yes, words: Words) => Promise<Result<string, string>>;

/** The refused command as the card's answer names it. */
const named = (r: Refused): string => `${r.act} ${r.id}`;
/** The counts the user said no to on the card, kept with the store so every chat on it reads the same no. A card
 *  that closed by itself is no answer and is not kept; a restart forgets them. */
const saidNo = new WeakMap<object, Set<string>>();
const noKey = (r: ResumeRefused): string => `${r.id}:${String(r.revision.stop)}:${String(r.revision.hold)}`;
/** How far back the card looks for the moment the user stopped or paused the task. */
const HOLD_READ = 50;
/** When it was stopped, or paused by the user, as the newest such event says (events come oldest first). A pause
 *  is the user's where its event says `BY_YOU`, the words every user's pause is asked with (`held.ts pausedByUser`). */
const whenSaid = (store: Carding['store'], id: string, by: 'task.alert' | 'task.paused'): string => {
  const read = store.events(id, HOLD_READ, [by]);
  const at = (read.ok ? read.value : []).filter((e) => (e.type === 'task.alert' ? e.kind === 'kill' : e.type === 'task.paused' && e.why === BY_YOU)).at(-1)?.at;
  return at === undefined ? '' : ` at ${new Date(at).toLocaleString()}`;
};
/** The stop or pause the card asks about: whose, where a stop was made, in the words every surface says a stop with
 *  (`words.ts stoppedBy`), and when. The user's pause has no reason to add. */
const holdSaid = (store: Carding['store'], row: TaskRow): string => {
  const reason = row.stopReason ?? '';
  // Only a paused row has its pause event beside it: a pause its worker has not reached yet has no time to say.
  if (reason === '') return `It was paused by you${row.state === 'paused' ? whenSaid(store, row.id, 'task.paused') : ''}.`;
  return `It was stopped ${stoppedBy(stopWords(reason, `${KILLED_BY_YOU}: ${reason}`)) ?? reason}${whenSaid(store, row.id, 'task.alert')}.`;
};
/** The resume's words, whole, as the chat's unless the user gave them. */
const wordsSaid = (words: Words): string => (words.text.trim() === '' ? '' : ` With ${words.by === 'briefy' ? 'the chat’s' : 'your'} words: “${words.text.trim()}”.`);
/** The card: whose stop and when, its reason, what starts and on what, and that it spends the user's plan. */
const cardText = (store: Carding['store'], row: TaskRow, words: Words): string => {
  const starts = `${row.adapter ?? 'its agent'} · ${row.model ?? 'its default model'}`;
  return `Carry on #${row.id} “${row.briefTitle ?? row.brief}”? ${holdSaid(store, row)} The chat asks to resume it on ${starts}, which spends your plan.${wordsSaid(words)}`;
};

/** The chat's resume refused for the user's hold, asked of the user: yes resumes it as theirs, anything else lifts nothing. */
export const resumeCarded = (o: Carding): ResumeCard => async (refused, yes, words) => {
  const read = o.store.task(refused.id), row = read.ok ? read.value : null;
  const nos = saidNo.get(o.store) ?? new Set<string>();
  if (row === null) return err(refused.said);
  if (o.untyped && nos.has(noKey(refused))) return err(`#${refused.id}: the user said no to this on its card; /resume ${refused.id} carries it on`);
  const answer = await o.ask(cardText(o.store, row, words), ['y', 'n']);
  if (answer === 'n') saidNo.set(o.store, nos.add(noKey(refused)));
  return answer === 'y' ? mapErr(await yes(refused.revision), refusedSaid) : err(`${refused.said} · ${cardRefused(answer, named(refused))}`);
};
