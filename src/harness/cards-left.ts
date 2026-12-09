// **A card a Briefy before this one left open** (scale step 6d, design §4.6 "cards are stored"): every card is in the
// store already — its `question.asked` and its `question.answered` are kept events — so the cards a daemon left up when
// it stopped are the asked ones nothing answered. The run that asked went with it, so no answer can reach one; a phone
// still showing one, or a terminal that resumes, would answer into nothing — or worse, after the task moved on. At boot
// each is closed for real (`RESTARTED`): every screen and the phone take it down, the transcript says why, and an
// answer sent to it after is told so and never acts. Its task, resumed, asks afresh under a name of its own (`cardId`).
import type { Config } from '../core/config.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import { RESTARTED, type Asker } from './ask.js';
import { clip } from './landing.js';

/** Page size for the boot's card history. A later answer or resume needs its earlier ask, however old it is. */
const CARDS_READ = 2000;
type LeftCard = { readonly repo: string | undefined; readonly taskId: string | undefined; readonly text: string };

const forgetTask = (open: Map<string, LeftCard>, taskId: string): void => {
  for (const [id, card] of open) if (card.taskId === taskId) open.delete(id);
};

const readCard = (open: Map<string, LeftCard>, e: Stamped, o: { readonly restarted?: true }): void => {
  if (e.type === 'question.asked') open.set(e.questionId, { repo: e.repo, taskId: e.taskId, text: e.text });
  else if (e.type === 'question.answered' && !(o.restarted && e.answer === RESTARTED)) open.delete(e.questionId);
  else if (e.type === 'task.resumed') forgetTask(open, e.taskId);
};

/** The cards still needing an answer. Recovery also reads cards this boot closed, until an explicit resume. */
export const cardsLeft = (store: Pick<Store, 'recent'>, o: { readonly restarted?: true } = {}): ReadonlyMap<string, LeftCard> | null => {
  const open = new Map<string, LeftCard>();
  const types = o.restarted ? ['question.asked', 'question.answered', 'task.resumed'] : ['question.asked', 'question.answered'];
  let seq = 0;
  for (;;) {
    const read = store.recent(types, CARDS_READ, undefined, { seq, order: 'oldest' });
    if (!read.ok) return null;
    for (const e of read.value) readCard(open, e, o);
    const last = read.value.at(-1);
    if (read.value.length < CARDS_READ || last === undefined) return open;
    seq = last.seq + 1;
  }
};

/** **The decisions a restart left each task** (front-door E4): on 2026-10-27 a restart closed 23 cards of #2085's, its
 *  sites to allow among them asked up to three times, and nothing on its row said a decision had ever been waiting. Each
 *  task's cards a Briefy before this one left open, one per decision — the same words asked twice are one — until the
 *  task is resumed and asks afresh. A card of no task's is the front's own, and is asked again where it came from. */
export const decisionsLeft = (store: Pick<Store, 'recent'>): ReadonlyMap<string, readonly string[]> => {
  const by = new Map<string, readonly string[]>();
  for (const card of cardsLeft(store, { restarted: true })?.values() ?? []) {
    if (card.taskId === undefined) continue;
    const texts = by.get(card.taskId) ?? [];
    if (!texts.includes(card.text)) by.set(card.taskId, [...texts, card.text]);
  }
  return by;
};

/** The decisions named on a pause: this many words, then how many more. */
const SHOWN = 3;
const SHOWN_CHARS = 80;
/** A restart's why, with the decisions it left the task: how many, the first few in their own words — the task's own
 *  `#N` taken off the front, as the row already says whose they are — and that they are asked again when it resumes. */
export const leftWhy = (why: string, taskId: string, left: readonly string[]): string => {
  if (left.length === 0) return why;
  const own = `#${taskId} `;
  const named = left.slice(0, SHOWN).map((t) => clip((t.startsWith(own) ? t.slice(own.length) : t).split('\n')[0] ?? '', SHOWN_CHARS));
  const more = left.length > SHOWN ? ` and ${String(left.length - SHOWN)} more` : '';
  return `${why} with ${plural(left.length, 'decision')} open (${named.join('; ')}${more}), asked again when it resumes`;
};

/** Closes every card left open by a daemon before this one; how many there were. */
export const closeLeftCards = (store: Pick<Store, 'recent'>, bus: EventBus, asker: Pick<Asker, 'left'>): number => {
  const open = cardsLeft(store);
  if (open === null) return 0;
  for (const [questionId, card] of open) {
    (card.repo === undefined ? bus : bus.forRepo(card.repo)).emit({ type: 'question.answered', questionId, answer: RESTARTED });
    asker.left?.(questionId, card.taskId);
  }
  return open.size;
};

/** How long the cards up stay open once the last client here goes, past `ms`: a day where a phone is paired to be woken
 *  for them (the owner, 2026-10-23: "Until answered if a phone is paired") — it answers later, through its push, and a
 *  task waiting meanwhile gives its process back (`parking.ts`) — else `ms`, as before. */
const PHONE_GRACE_MS = 86_400_000;
export const cardsGrace = (c: Pick<Config, 'relay' | 'scale'>, ms: number): number => (c.scale.keptCards && c.relay.url !== '' && c.relay.pushTickets.length > 0 ? PHONE_GRACE_MS : ms);
