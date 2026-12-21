// **A tell never answers a card, and never takes one away** (a live session, 2026-10-01). "allow", said to the front
// while a worker's card was up, reached the task as a tell and interrupted the worker under its card: the vendor ended
// the waiting call as "rejected by the user", and the card's answer a minute later went into nothing. Every door's tell
// reaches the runner's (`tasks.ts`), so the two rules are kept here, once:
//
//  - a line that only answers (`ask.ts answersOnly`) is never a tell to a task waiting on a card: it is refused, with
//    where that card is answered, in words the front can say back as they are;
//  - a line with an act in it is kept for the task's next checkpoint, without the interrupt: the card stays the person's
//    to answer, and the worker reads it once it has gone on; typed at the vendor's own prompt, it never resolves that.
import type { EventBus } from '../core/events.js';
import type { Plan } from '../core/goal.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { plural } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { answersOnly, type Asker } from './ask.js';
import { fromTheUser } from './early-ask.js';
import type { TaskRunner } from './tasks.js';
import { CHECKPOINT_PROMPT, type Report } from '../workers/report.js';
import type { Leg } from './legs.js';
import { feedbackKept } from './kept-session.js';

export type SessionTeller = Pick<TaskRunner, 'tell' | 'whenIdle' | 'resume'> & Partial<Pick<TaskRunner, 'reopens' | 'giveBack' | 'kill'>>;
/** Feedback to finished work waits for its completion to release the runner, then uses tell and resume unchanged. It is
 *  a review's fix, so it queues in that rank (`gate.ts rankOf`): the row is the build's own and cannot say it. */
export const tellSession = async (runner: SessionTeller, taskId: string, text: string, signal?: AbortSignal): Promise<Result<Report, string>> => {
  const result = await tryCatch(async () => {
    await runner.whenIdle(taskId);
    if (signal?.aborted === true) return err('feedback stopped');
    const told = runner.tell(taskId, text, 'briefy');
    return told.ok ? runner.resume(taskId, undefined, 'review') : err(told.error);
  });
  return result.ok ? result.value : err(result.error.message);
};

/** Acknowledging steering requires the existing durable task event to have committed. */
export const saveTell = (bus: EventBus, event: Extract<Parameters<EventBus['emit']>[0], { readonly type: 'task.told' }>): Result<void, string> => {
  if (event.atResume === true && event.text.trim() === '') return ok(undefined);
  const saved = attempt(() => bus.emit(event));
  return saved.ok && saved.value !== null ? ok(undefined) : err(`task #${event.taskId}'s message could not be saved; it was not queued`);
};

type Teller = {
  readonly asker: Pick<Asker, 'waitedOn'>;
  readonly bus: EventBus;
  /** The words each task reads at its next checkpoint (`tasks.ts proceed`), and a steered line no turn took. */ readonly told: Map<string, string[]>;
  /** Stop the leg now, so the words are read at the checkpoint that follows. */
  readonly interrupt: (taskId: string, verb: string) => Result<string, string>;
  /** Take the words into the turn the worker runs, never between legs (`Worker.steer`): false where none took them. */ readonly steer: (taskId: string, text: string, back: () => void) => boolean;
  /** The leg is already asked to stop, or over, or waits on a person (`pause-hold.ts`): the words wait for the next leg,
   *  and a second interrupt would cut the checkpoint ask short or the leg that takes over (S150). */
  readonly between: (taskId: string) => boolean;
};

/** Capture only when capacity actually dispatches. A response acknowledges this prefix, not later tells. */
export const queuedTells = <P extends { readonly taskId: string }>(queue: Map<string, string[]>, turn: (p: P, input: string) => Promise<Leg>): ((p: P, input: string) => Promise<Leg>) => async (p, input) => {
  const pending = queue.get(p.taskId) ?? [];
  if (input === CHECKPOINT_PROMPT || pending.length === 0) return turn(p, input);
  // These are newly queued owner messages, even if their words occur incidentally in a prepared brief.
  const result = await turn(p, `${input}${fromTheUser(pending)}`);
  const current = queue.get(p.taskId) ?? [];
  if (result.requestDelivered === true && pending.every((text, i) => current[i] === text)) {
    const left = current.slice(pending.length);
    if (left.length === 0) queue.delete(p.taskId);
    else queue.set(p.taskId, left);
  }
  return result;
};

/** Where a card is answered: a permission's keys — allow once, always, deny — or any other card's own, in Briefy. */
const answerAt = (kind: string | undefined): string => (kind === 'permission' ? 'y / a / n in Briefy, or on your phone' : 'in Briefy, or on your phone');

/** What a line that only answers is told while cards wait (row 41): which cards, and where each is answered — never a
 *  model's turn, a worker's message or a memory (`front.ts run`). "allow" from a shell reached the model, which read it
 *  as a yes to a keep-card, set about saving a standing rule, and held the front ten minutes on a card of its own. */
export const cardsWaitLine = (cards: readonly ReturnType<Asker['pending']>[number][]): string =>
  [`${plural(cards.length, 'card')} ${cards.length === 1 ? 'waits' : 'wait'} on your answer, and a message does not answer one:`, ...cards.map((c) => `  ${c.taskId === undefined ? 'briefy' : `#${c.taskId}`}: ${c.text.split('\n')[0] ?? ''} — ${answerAt(c.kind)}`)].join('\n');

/** A tell to a running task: refused when it only answers its card; taken into the turn its worker runs, as an agent CLI
 *  takes a line typed while it works (2026-12-10); else kept, with the interrupt unless a card is up or it is between legs. */
export const tellRunning = (t: Teller, taskId: string, text: string, by?: 'briefy'): Result<string, string> => {
  const card = t.asker.waitedOn(taskId)[0];
  if (card !== undefined && answersOnly(text)) return err(`task #${taskId} is waiting on your answer to its card, and a message does not answer it — answer the card itself: ${answerAt(card.kind)}`);
  // Said while a card waits, it is said in answer to that card: marked, so it is never offered as a lesson (`learned.ts`).
  const saved = saveTell(t.bus, { type: 'task.told', taskId, text, ...(by === undefined ? {} : { by }), ...(card === undefined ? {} : { atCard: true }) });
  if (!saved.ok) return saved;
  const keep = (): void => { t.told.set(taskId, [...(t.told.get(taskId) ?? []), text]); };
  if (t.steer(taskId, text, keep)) return ok(`task #${taskId} reads your message in the turn it is running`);
  keep();
  if (card !== undefined) return ok(`task #${taskId} is waiting on your answer to its card; it reads your message at its next checkpoint, after you answer`);
  return t.between(taskId) ? ok(`task #${taskId} is between legs — your message is queued for its next leg`) : t.interrupt(taskId, 'will read your message at its next checkpoint');
};

/** A task of this repo with no worker that keeps a tell: paused, still queued, or finished with its session kept for its
 *  review's findings (decision 22). */
const keptHere = (row: TaskRow | undefined, repo: string): boolean => {
  if (row === undefined) return false;
  return (row.state === 'paused' || row.state === 'queued' || (row.state === 'done' && feedbackKept(row))) && (row.repo === '' || row.repo === repo);
};

/** How far back a task's tells and starts are read for the ones still kept. */
const TOLD_READ = 500;
/** **What a task not running was told and no leg has taken yet**, read back from the store as a runner starts, so a
 *  restart loses none: each was saved `queued`, and the first leg after it begins with a `task.started`. */
export const keptTells = (store: Pick<Store, 'tasks' | 'events'>, repo: string): Map<string, string[]> => {
  const kept = new Map<string, string[]>();
  for (const row of taskRows(store).filter((r) => keptHere(r, repo))) {
    const seen = store.events(row.id, TOLD_READ, ['task.told', 'task.started']);
    if (!seen.ok) throw seen.error;
    const words = seen.value.slice(seen.value.findLastIndex((e) => e.type === 'task.started') + 1).flatMap((e) => (e.type === 'task.told' && e.queued === true ? [e.text] : []));
    if (words.length > 0) kept.set(row.id, words);
  }
  return kept;
};

type IdleTeller = { readonly bus: EventBus; readonly kept: Map<string, string[]>; readonly row: TaskRow | undefined; readonly repo: string; readonly resumable?: TaskRunner['resumable'] };
/** A completed session accepts feedback only where the existing resume door can take it up. */
const invalidFeedback = (t: IdleTeller, taskId: string, text: string): Result<string, string> | null => {
  if (t.row?.state !== 'done') return null;
  if (text.trim() === '') return err(`task #${taskId} needs a non-empty message`);
  const allowed = t.resumable?.(taskId);
  if (allowed === undefined) return err(`task #${taskId} has no session resume control`);
  return allowed.ok ? null : err(allowed.error);
};

/** **A tell to a paused task is kept for its next leg** (S46): it was refused as "not running", and the words were lost.
 *  Kept in `kept` for the first leg its resume runs, and on the bus as every tell is — the task stays paused until it is
 *  resumed. **So is one to a task still queued**, for its first leg (2026-10-28: steers to #2602 and #2761 were refused
 *  while they waited for a slot, and a script sent them again until each started). Any other task with no worker is
 *  refused, and so is one of another repo, which `tell-anywhere.ts` hands on. */
export const tellPaused = (t: IdleTeller, taskId: string, text: string, by?: 'briefy'): Result<string, string> => {
  if (!keptHere(t.row, t.repo)) return err(`task #${taskId} is not running`);
  const invalid = invalidFeedback(t, taskId, text);
  if (invalid !== null) return invalid;
  const saved = saveTell(t.bus, { type: 'task.told', taskId, text, ...(by === undefined ? {} : { by }), queued: true });
  if (!saved.ok) return saved;
  t.kept.set(taskId, [...(t.kept.get(taskId) ?? []), text]);
  if (t.row?.state === 'done') return ok(`task #${taskId} keeps your message for its saved session; /resume ${taskId} continues it`);
  return ok(t.row?.state === 'queued' ? `task #${taskId} has not started — your message goes with its first leg` : `task #${taskId} is paused — your message is queued for its next leg; it stays paused until you /resume it`);
};
/** A line as words alone: lower case, one apostrophe, and every other mark a blank — so "Use pnpm." is in "tell 4 to use
 *  pnpm, not npm". `#` stays, so `#4` is a word. */
const wordsOf = (line: string): string => ` ${line.toLowerCase().replace(/[‘’]/gu, "'").replace(/[^\p{L}\p{N}'#]+/gu, ' ').trim()} `;

/** **Whose words a tell carries** (row 79). The chat's tell is the person's when their line holds its words as they
 *  are — "tell 4 to use pnpm" → `use pnpm` — and Briefy's when the model wrote its own: a paraphrase, or a turn nobody
 *  typed (the daemon's news, line ''). A lesson card once offered the chat's words back as "you had to say this". */
export const ownWords = (text: string, line: string): boolean => {
  const said = wordsOf(text);
  return said.trim() !== '' && wordsOf(line).includes(said);
};

type Tells = { readonly tell: (taskId: string, text: string, by?: 'briefy') => Result<string, string>; readonly resume?: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: true) => Promise<Result<string, string>> };

/** The chat's hands: a tell passed on in a turn the person typed is theirs, one on a turn of Briefy's own news is
 *  Briefy's; a resume's settled words are the person's only as they typed them. */
export const markedTells = <T extends Tells>(tasks: T, line: () => string): T => {
  const whose = (text: string, by?: 'briefy'): 'briefy' | undefined => by ?? (ownWords(text, line()) ? undefined : 'briefy');
  const { resume } = tasks;
  return {
    ...tasks,
    tell: (taskId: string, text: string, by?: 'briefy') => tasks.tell(taskId, text, by ?? (line().trim() === '' ? 'briefy' : undefined)),
    ...(resume === undefined ? {} : { resume: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: true) => resume(taskId, settled, settled === undefined || settled.trim() === '' ? by : whose(settled, by), ownerResume) }),
  };
};

/** **A goal the model files carries the words the owner typed in this turn** (task row 102): the chat line its
 *  `delegate` answers, or none on a turn of the daemon's own news. */
type Plans = { readonly plan: (line: string, plan: Plan, owner?: string) => Result<{ readonly goalId: string; readonly ack: string }, string> };
export const ownedPlans = <T extends Plans>(tasks: T, owner: () => string): T => ({
  ...tasks,
  plan: (line: string, plan: Plan, words?: string) => tasks.plan(line, plan, words ?? owner()),
});
