// **When-rules** (task row 87): a standing line that acts. "when any agent stops on an API error, say continue" is kept
// beside the never-rules and read by the same doors — the composer's memory turn (`own-words.ts standingLine`), the ack,
// `/memory` and `/why` (`rules.ts effectOf`) — and fired by the rooms on their CLI's own hook (`harness/room-when.ts`).
//
// The shape is the whole grammar: an agent, the moment its turn ends at, and the words for its prompt. A line of any
// other shape is not one — "when does the build run?" stays a question, "when the tests fail, say why" stays chat —
// because a line read as a rule that was not one acts where nobody asked. Two moments, each one a CLI states in its own
// hook: its turn ended (`Stop`), or an API error ended it (`StopFailure`). An interrupt and an empty quota are not
// moments: you pressed Esc on purpose, and a room out of quota already offers another CLI (`room-quota.ts`).
import { MEMORY } from '../core/budgets.js';

export type Moment = 'done' | 'failed';

/** A when-rule: `who` the agent as you typed it ('' for any agent), the moment, and the words for its prompt. */
export type When = { readonly who: string; readonly moment: Moment; readonly words: string };

/** How the line opens, read on one line of single spaces. */
const OPENER = /^when(?:ever)? /iu;

/** Where the moment ends and your words begin: the first comma (or `then`) before a verb that puts words in a prompt —
 *  so words of yours may hold commas of their own. */
const ACT = /(?:, ?| then )(?:then )?(?:say|type|send|reply|tell (?:it|them|the agent)) (?=\S)/iu;

/** Every agent, however it is said. */
const ANY = /^(?:(?:any|an|every|each|the|my)\s+agent|(?:all\s+)?agents)$/iu;

/** One agent by the name you type it by at your own shell — `codex`, `the gemini agent` — read against a room's CLI when
 *  it fires (`workers/adapter.ts roomAdapterOf`), since the names are the workers' to know. */
const NAMED = /^(?:(?:the|my)\s+)?([\w.-]+)(?:\s+agent)?$/iu;

/** An API error ended the turn — tested first, since "stops on an error" begins as "stops" does. */
const FAILED = /\s(?:(?:stops?|ends?|fails?|quits?)\s+(?:on|with|because\s+of|after)|(?:hits?|gets?))\s+an?\s+(?:api\s+)?error$|\serrors?(?:\s+out)?$/iu;

/** The turn ended, as its CLI says when it has nothing more to do. */
const DONE = /\s(?:stops?|finish(?:es)?|(?:is|are)\s+done|(?:ends?|completes?|finish(?:es)?)\s+(?:a|its|their)\s+turns?)$/iu;

/** Your words as typed, without the quotes around them. */
const unquoted = (words: string): string => {
  const quoted = /^(["'“‘`])(.+)(["'”’`])$/u.exec(words.trim());
  return (quoted?.[2] ?? words).trim();
};

/** The agent the head names, '' for any, or null where it names none this grammar reads. */
const whoOf = (head: string): string | null => {
  if (ANY.test(head)) return '';
  return NAMED.exec(head)?.[1]?.toLowerCase() ?? null;
};

/** The line's head — the agent and its moment, after a space — and your words, or null where it has not the shape. */
const partsOf = (flat: string): { readonly head: string; readonly words: string } | null => {
  const opener = OPENER.exec(flat);
  const act = ACT.exec(flat);
  if (opener === null || act === null || act.index <= opener[0].length) return null;
  return { head: ` ${flat.slice(opener[0].length, act.index)}`, words: unquoted(flat.slice(act.index + act[0].length)) };
};

const momentOf = (head: string): Moment | null => (FAILED.test(head) ? 'failed' : DONE.test(head) ? 'done' : null);

/** The when-rule a line is, or null for every line that is not one. It is read on one line, and a paste is never read
 *  (`rules.ts pasted`). */
export const whenOf = (text: string): When | null => {
  if (text.length > MEMORY.ruleChars) return null;
  const parts = partsOf(text.replace(/\s+/gu, ' ').trim());
  const moment = parts === null ? null : momentOf(parts.head);
  if (parts === null || moment === null) return null;
  const who = whoOf(parts.head.replace(moment === 'failed' ? FAILED : DONE, '').trim());
  return who === null || parts.words === '' ? null : { who, moment, words: parts.words };
};

export const isWhen = (text: string): boolean => whenOf(text) !== null;

/** The moment in the words a row has room for. */
export const momentSaid = (w: Pick<When, 'who' | 'moment'>): string =>
  `${w.who === '' ? 'an agent’s' : `${w.who}’s`} turn ${w.moment === 'failed' ? 'fails on an API error' : 'ends'}`;

/** What a when-rule does, said once for the ack, `/memory` and `/why` (`rules.ts effectOf`): the words wait in the
 *  agent's prompt — sent by you, or by briefy where you let it from the rule's card. */
export const whenEffect = (w: When): { readonly said: string; readonly short: string } => ({
  said: `when ${momentSaid(w)}, briefy puts “${w.words}” in its prompt for you to send`,
  short: `drafts “${w.words}”`,
});
