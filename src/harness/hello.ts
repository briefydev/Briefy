// The socket's hello, answered (scale step 6a): what the client said is kept on its connection, where later parts
// read it — which events it hears, what it resumes from — and the daemon says the same of itself.
import { CAN, DAEMON_CAPABILITIES, helloParams, TERMINAL_CLIENT, TOPIC, WIRE, type Hello, type HelloResult } from '../core/hello.js';
import type { Stamped } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { buildStamp } from './install.js';
import type { Handler } from './taking.js';
import { isObject } from '../core/schema.js';

/** A connection's hello: absent until the client says one, as for every client older than the hello. `offers` is
 *  what this daemon can do now (`scale.subscriptions`); none given, nothing past wire 1. `opened`: a window said hello. */
export type Greeted = { hello?: Hello; readonly offers?: () => readonly string[]; readonly opened?: () => void };

/** The `hello` call of one connection. A second hello on it replaces the first: a client that learned more says so. */
export const helloOn = (conn: Greeted): Handler => (params) => {
  const said = helloParams.safeParse(params);
  if (!said.success) return Promise.resolve(err(`a hello is {wire, client, capabilities}: ${said.error.issues[0]?.message ?? 'not that'}`));
  const offered = conn.offers?.() ?? [];
  // Topics a daemon does not hear are not kept: the connection hears everything, as it did before topics.
  conn.hello = offered.includes(CAN.topics) ? said.data : { ...said.data, topics: undefined };
  if (said.data.client === TERMINAL_CLIENT) conn.opened?.();
  return Promise.resolve(ok({ wire: WIRE, build: buildStamp(), capabilities: [...offered] } satisfies HelloResult));
};

/** What this daemon can do now: everything past wire 1 with `scale.subscriptions` on, nothing with it off. */
export const offersOf = (o: { readonly subscriptions: boolean }): readonly string[] => (o.subscriptions ? DAEMON_CAPABILITIES : []);

/** An answer with the door it was given at: `here` where this connection is one of Briefy's own windows, by its hello. */
export const answeredOn = (hello: Hello | undefined, params: unknown): unknown => {
  if (!isObject(params)) return params;
  if (hello?.client === TERMINAL_CLIENT || hello?.client === 'panel') return { ...params, door: 'here' };
  return params['door'] === 'here' ? { ...params, door: undefined } : params;
};

/** **A terminal that draws no sender** (front-door E2): one whose hello names no `senders` (built before
 *  `turn.started.from` was drawn) — it drew a script's or an agent's line as the person's own. The wire stays additive:
 *  such a terminal is never refused, and is sent the sender in the line's own words instead. Only a terminal that said
 *  so: a connection with no hello is a script's as often as a screen's, and a field never changes its meaning for it —
 *  E171's client read `briefy say › …` where it had sent the line itself (2026-10-28). */
export const blindToSenders = (hello: Hello | undefined): boolean => hello?.client === TERMINAL_CLIENT && !hello.capabilities.includes(CAN.senders);

/** A line's start as a terminal blind to senders is sent it: `briefy say › /merge 5`, as the panel says it (`clients/
 *  panel.ts startedOf`); null for every other event, sent to it as it is. */
export const toBlind = (e: Stamped): Stamped | null => (e.type === 'turn.started' && e.from !== undefined ? { ...e, input: `${e.from} › ${e.input}` } : null);

/** Whether a row or one task's events are this connection's: no topics said is everything; a task's own topic is its
 *  events, its row and the cards. */
const wants = (topics: readonly string[] | undefined, taskId: string | undefined, also: string): boolean =>
  topics === undefined || topics.includes(also) || (taskId !== undefined && topics.includes(`${TOPIC.task}${taskId}`));

const workTopic = (topics: readonly string[], e: Stamped): boolean => {
  if ('goalId' in e && typeof e.goalId === 'string' && topics.includes(`${TOPIC.goal}${e.goalId}`)) return true;
  return wants(topics, 'taskId' in e && typeof e.taskId === 'string' ? e.taskId : undefined, TOPIC.events);
};

/** **Whether a connection hears an event, by its hello** (step 6b): a `task.row` only where it said it reads rows, and
 *  only the topics it named. A client that said no hello, or no topics, hears what every client heard before. */
export const hears = (hello: Hello | undefined, e: Stamped): boolean => {
  if (e.type === 'task.row') return hello?.capabilities.includes(CAN.rows) === true && wants(hello.topics, e.taskId, TOPIC.rows);
  const topics = hello?.topics;
  if (topics === undefined || topics.includes(TOPIC.events)) return true;
  // A card may be any task's, and one answered names none: a task's wait hears every card.
  if (e.type.startsWith('question.')) return topics.some((t) => t.startsWith(TOPIC.task) || t.startsWith(TOPIC.goal));
  return workTopic(topics, e);
};
