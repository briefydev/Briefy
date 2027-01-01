// **A tell never answers a card, and never takes one away**: an interrupt under a card ends the vendor's waiting call
// as rejected, and the card's answer goes into nothing. Every door's tell reaches the runner's (`tasks.ts`), so here a
// line that is one of the card's own answers (`ask.ts answersCard`) is refused to a task waiting on it, with where that card is
// answered; any other is kept for the task's next checkpoint, without the interrupt, and never resolves the card.
import type { EventBus, TellBy } from '../core/events.js';
import type { Plan } from '../core/goal.js';
import { attempt, err, ok, orThrow, tryCatch, type Result } from '../core/result.js';
import { plural } from '../core/words.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { PlanFrom } from '../memory/work-origin.js'; import type { OwnerResume, ResumeRefused } from '../tools/types.js';
import { answersCard, type Asker } from './ask.js';
import { drained, fromTheUser, owe, owing, type Owed } from './early-ask.js';
import type { TaskRunner } from './tasks.js';
import { CHECKPOINT_PROMPT, type Report } from '../workers/report.js';
import type { Leg } from './legs.js';
import { feedbackKept } from './kept-session.js';
import type { SteeredLine } from '../workers/adapter.js';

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
export const saveTell = (bus: EventBus, event: Extract<Parameters<EventBus['emit']>[0], { readonly type: 'task.told' }>, by?: TellBy): Result<void, string> => {
  if (event.atResume === true && event.text.trim() === '') return ok(undefined);
  const saved = attempt(() => bus.emit({ ...event, ...(by === 'briefy' ? { by } : by) }));
  return saved.ok && saved.value !== null ? ok(undefined) : err(`task #${event.taskId}'s message could not be saved; it was not queued`);
};

type Teller = Hearing & {
  readonly asker: Pick<Asker, 'waitedOn'>;
  readonly bus: EventBus;
  /** The words each task reads at its next checkpoint (`tasks.ts proceed`), and a steered line no turn took. */ readonly told: Map<string, string[]>;
  /** Stop the leg now, so the words are read at the checkpoint that follows. */
  readonly interrupt: (taskId: string, verb: string) => Result<string, string>;
  /** Take the words into the turn the worker runs, never between legs (`Worker.steer`): false where none took them. */ readonly steer: (taskId: string, text: string, line: SteeredLine) => boolean;
  /** The leg is already asked to stop, or over, or waits on a person (`pause-hold.ts`): the words wait for the next leg,
   *  and a second interrupt would cut the checkpoint ask short or the leg that takes over (S150). */
  readonly between: (taskId: string) => boolean;
};

type Hearing = { readonly bus: Pick<EventBus, 'emit'>; readonly heard: Map<string, string[]> };
/** Words a worker took: said for a restart (`keptTells`), and held until its attempt is over (`letGo`). */
const hear = (t: Hearing, taskId: string, words: readonly string[]): void => { owe(t.heard, taskId, words); t.bus.emit({ type: 'task.heard', taskId, words: [...words] }); };
/** An attempt is over: one that did nothing is let go, and what its workers took is owed to the session after it. */
export const letGo = (t: Hearing, taskId: string, attempt: { readonly touched: boolean }): readonly string[] => { const words = drained(t.heard, taskId); if (attempt.touched || words.length === 0) return []; t.bus.emit({ type: 'task.heard', taskId, words, again: true }); return words; };
/** What a turn's worker took at its first answer: the words its input carried, `added` to it here or put in it before. */
const heardBy = (owed: Owed, bus: Pick<EventBus, 'emit'>, taskId: string, added: readonly string[]) => (): void => { owed.unheard.delete(taskId); hear({ bus, heard: owed.heard }, taskId, [...drained(owed.handing, taskId), ...added]); };
/** A checkpoint ask, which takes no words, or a turn with none queued, unheard or in its input. */
const nothingOwed = (owed: Owed, taskId: string, input: string, added: readonly string[]): boolean => input === CHECKPOINT_PROMPT || added.length + (owed.handing.get(taskId)?.length ?? 0) === 0;
/** Capture only when capacity actually dispatches. A response acknowledges this prefix, not later tells. The words a
 *  turn carries are heard at its worker's first answer, the turn's own sign it has read its input, and only then. */
export const queuedTells = <P extends { readonly taskId: string }>(owed: Owed, bus: Pick<EventBus, 'emit'>, turn: (p: P, input: string, delivered?: () => void) => Promise<Leg>): ((p: P, input: string) => Promise<Leg>) => async (p, input) => {
  const { told: queue } = owed, pending = queue.get(p.taskId) ?? [], added = owing(owed, p.taskId);
  if (nothingOwed(owed, p.taskId, input, added)) return turn(p, input);
  // Newly queued user messages, even where their words occur incidentally in a prepared brief, and unheard ones again.
  const result = await turn(p, `${input}${fromTheUser(added)}`, heardBy(owed, bus, p.taskId, added));
  const current = queue.get(p.taskId) ?? [];
  if (result.requestDelivered === true && pending.every((text, i) => current[i] === text)) owe(queue, p.taskId, drained(queue, p.taskId).slice(pending.length));
  return result;
};

/** Where a card is answered: a permission's keys — allow once, always, deny — or any other card's own, in Briefy. */
const answerAt = (kind: string | undefined): string => (kind === 'permission' ? 'y / a / n in Briefy, or on your phone' : 'in Briefy, or on your phone');

/** What a line that is a waiting card's own answer is told: which cards, and where each is answered — never a model's
 *  turn, a worker's message or a memory (`front.ts run`), which would read it as a yes to some card of its own. */
export const cardsWaitLine = (cards: readonly ReturnType<Asker['pending']>[number][]): string =>
  [`${plural(cards.length, 'card')} ${cards.length === 1 ? 'waits' : 'wait'} on your answer, and a message does not answer one:`, ...cards.map((c) => `  ${c.taskId === undefined ? 'briefy' : `#${c.taskId}`}: ${c.text.split('\n')[0] ?? ''} — ${answerAt(c.kind)}`)].join('\n');

/** A tell to a running task: refused when it is one of its card's own answers; taken into the turn its worker runs, as an agent CLI
 *  takes a line typed while it works; else kept, with the interrupt unless a card is up or it is between legs. */
export const tellRunning = (t: Teller, taskId: string, text: string, by?: TellBy): Result<string, string> => {
  const card = t.asker.waitedOn(taskId)[0];
  if (card !== undefined && answersCard(card, text)) return err(`task #${taskId} is waiting on your answer to its card, and a message does not answer it — answer the card itself: ${answerAt(card.kind)}`);
  // Said while a card waits, it is said in answer to that card, and marked so. Queued until a turn begins it (`keptTells`).
  const saved = saveTell(t.bus, { type: 'task.told', taskId, text, ...(card === undefined ? {} : { atCard: true }), queued: true }, by);
  if (!saved.ok) return saved;
  const keep = (): void => { owe(t.told, taskId, [text]); };
  if (t.steer(taskId, text, { taken: () => { hear(t, taskId, [text]); }, back: keep })) return ok(`task #${taskId} reads your message in the turn it is running`);
  keep();
  if (card !== undefined) return ok(`task #${taskId} is waiting on your answer to its card; it reads your message at its next checkpoint, after you answer`);
  return t.between(taskId) ? ok(`task #${taskId} is between legs — your message is queued for its next leg`) : t.interrupt(taskId, 'will read your message at its next checkpoint');
};

/** A task of this repo with no worker that keeps a tell: paused, still queued, or finished with its session kept for its
 *  review's findings (decision 22) — or, `left`, one the last daemon left running, which the restart pauses after this
 *  runner is made (`restart.ts`). */
const keptHere = (row: TaskRow | undefined, repo: string, left = false): boolean => row !== undefined && (row.repo === '' || row.repo === repo) &&
  (['paused', 'queued', ...(left ? ['running', 'verifying'] : [])].includes(row.state) || (row.state === 'done' && feedbackKept(row)));

const TOLD_READ = 500;
/** The first of each word in `words` taken out of `from`. */
const less = (from: readonly string[], words: readonly string[]): string[] => words.reduce((left, word) => (left.includes(word) ? left.toSpliced(left.indexOf(word), 1) : left), [...from]);

/** **What a task was told and no leg's worker has taken yet** (`task.heard`, but those heard `again`), read back from its
 *  last `TOLD_READ` tells, hearings and starts as a runner starts. A start's brief takes every tell before it, but `owed`. */
export const keptTells = (store: Pick<Store, 'tasks' | 'events'>, repo: string): Map<string, string[]> => {
  const kept = new Map<string, string[]>();
  for (const row of taskRows(store).filter((r) => keptHere(r, repo, true))) {
    const seen = orThrow(store.events(row.id, TOLD_READ, ['task.told', 'task.heard', 'task.started']));
    const at = seen.findLastIndex((e) => e.type === 'task.started'), start = seen[at];
    const words = seen.slice(at + 1).reduce<string[]>((w, e) => (e.type === 'task.heard' ? (e.again === true ? [...e.words, ...w] : less(w, e.words)) : e.type === 'task.told' && e.queued === true ? [...w, e.text] : w), start?.type === 'task.started' ? [...(start.owed ?? [])] : []);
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

/** **A tell to a paused or still queued task is kept for its next leg**, in `kept` for the first leg it runs and on the
 *  bus as every tell is; the task stays as it was. Any other task with no worker is refused, and so is one of another
 *  repo, which `tell-anywhere.ts` hands on. */
export const tellPaused = (t: IdleTeller, taskId: string, text: string, by?: TellBy): Result<string, string> => {
  if (!keptHere(t.row, t.repo)) return err(`task #${taskId} is not running`);
  const invalid = invalidFeedback(t, taskId, text);
  if (invalid !== null) return invalid;
  const saved = saveTell(t.bus, { type: 'task.told', taskId, text, queued: true }, by);
  if (!saved.ok) return saved;
  owe(t.kept, taskId, [text]);
  if (t.row?.state === 'done') return ok(`task #${taskId} keeps your message for its saved session; /resume ${taskId} continues it`);
  return ok(t.row?.state === 'queued' ? `task #${taskId} has not started — your message goes with its first leg` : `task #${taskId} is paused — your message is queued for its next leg; it stays paused until you /resume it`);
};
const linesOf = (text: string): readonly string[] => text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
/** **Whose words a resume carries** (row 79): the person's only where each of its lines is a whole line they typed, as
 *  they typed it; Briefy's where the model wrote its own — a part of a line, a paraphrase, a change of case or mark, or a
 *  turn nobody typed (the daemon's news, line ''). A letter or a word lifted out of their line never carries their word. */
export const ownWords = (text: string, line: string): boolean => linesOf(text).length > 0 && linesOf(text).every((l) => linesOf(line).includes(l));

type Tells = { readonly tell: (taskId: string, text: string, by?: TellBy) => Result<string, string>; readonly resume?: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: OwnerResume) => Promise<Result<string, string | ResumeRefused>> };

/** The chat's hands: a tell passed on in a turn the person typed is theirs, with the line they typed beside the chat's
 *  own wording of it, so nobody is held to words they never said; one on a turn of Briefy's own news is Briefy's; a resume's settled words are the person's only as they typed them. */
export const markedTells = <T extends Tells>(tasks: T, line: () => string): T => {
  const whose = (text: string, by?: 'briefy'): 'briefy' | undefined => by ?? (ownWords(text, line()) ? undefined : 'briefy');
  const { resume } = tasks;
  return {
    ...tasks,
    tell: (taskId: string, text: string, by?: TellBy) => tasks.tell(taskId, text, by ?? (line().trim() === '' ? 'briefy' : ownWords(text, line()) ? undefined : { typed: line().trim() })),
    ...(resume === undefined ? {} : { resume: (taskId: string, settled?: string, by?: 'briefy', ownerResume?: OwnerResume) => resume(taskId, settled, settled === undefined || settled.trim() === '' ? by : whose(settled, by), ownerResume) }),
  };
};

/** **A goal the model files carries the words the user typed in this turn**: the chat line its `delegate` answers, or
 *  none on a turn of the daemon's own news. */
type Plans = { readonly plan: (line: string, plan: Plan, owner: string | undefined, from: PlanFrom) => Result<{ readonly goalId: string; readonly ack: string }, string> };
export const ownedPlans = <T extends Plans>(tasks: T, owner: () => string): T => ({
  ...tasks,
  plan: (line: string, plan: Plan, words: string | undefined, from: PlanFrom) => tasks.plan(line, plan, words ?? owner(), from),
});
