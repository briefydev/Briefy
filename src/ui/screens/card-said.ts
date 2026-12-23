// **What a task's card already says** (the owner's glass chat, 2026-10-14). One delegated task reached the conversation
// six times in four shapes: the model's sentence, the `delegate` call with its `→ implement #N · constraints: …`
// answer, the compiled block, the card, the row's `ungated` fact, and "Task #N is filed and a worker is on it." The
// card is the task's one home now (`task-card.ts`); these are the lines it makes redundant, so they draw nothing where
// they stand:
//
// - the `delegate` call whose answer names a task that has a card — the card is what it filed;
// - the compiled block — the card is drawn where it stood, and its done-when and limits are the card's oldest facts.
//
// A reply is the chat's own words and always stays, as written, however short (the owner's pick, 2026-12-12).
import type { Keyed } from '../state.js';
import type { CallPlan } from './call-rows.js';
import { c, type Row } from '../paint/model.js';
import { toolRows } from './parts.js';
import { oneTaskIn } from './news-said.js';

type Compiled = Extract<Keyed, { kind: 'compiled' }>;
type Call = Extract<Keyed, { kind: 'call' }>;

/** Whether this call is the `delegate` that filed a task whose card stands in the conversation. A call still out, or
 *  one that filed nothing (`not filed — …`), names no task and keeps its rows. */
export const saidByCard = (l: Call, calls: CallPlan, carded: ReadonlySet<string>): boolean => {
  if (l.name !== 'delegate') return false;
  const answer = calls.answers.get(l.seq);
  const task = answer === undefined ? null : oneTaskIn(answer.fact);
  return task !== null && carded.has(task);
};

/** The calls with the answer of one that filed a task cut to `→ implement #12` where that task's block stands in the
 *  conversation: the block says the rest. An answer with no block keeps every word. */
export const saidByBlock = (calls: CallPlan, lines: readonly Keyed[]): CallPlan => {
  const heads = lines.flatMap((l) => (l.kind === 'compiled' ? [`→ ${l.mode} #${l.taskId}`] : []));
  if (heads.length === 0) return calls;
  const headOf = (fact: string): string | undefined => heads.find((head) => fact.startsWith(`${head}:`) || fact.startsWith(`${head} `));
  const answers = [...calls.answers].map(([seq, answer]) => [seq, { ...answer, fact: headOf(answer.fact) ?? answer.fact }] as const);
  return { ...calls, answers: new Map(answers) };
};

/** A card with no state row yet leads with what it is: its number and the task as it compiled (`task-card.ts NO_HEAD`). */
export const compiledLead = (card: { readonly task: string }, compiled: Keyed | undefined, width: number): readonly Row[] =>
  compiled?.kind === 'compiled' ? toolRows({ ink: 't3', verb: `#${card.task}`, subject: [c('t2', compiled.task)], fact: [], to: width }) : [];

/** The compiled block's facts, as the card's oldest: what done means, each outcome, and each limit. */
export const compiledFacts = (l: Compiled): readonly { readonly text: string; readonly ink: string }[] => [
  ...l.doneWhen.map((text) => ({ text: `done when · ${text}`, ink: 't3' })),
  ...l.constraints.map((text) => ({ text: `held to · ${text}`, ink: 't3' })),
];
