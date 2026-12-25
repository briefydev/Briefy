// Where work came from and who wrote its brief, as text for a reader.
import type { Origin, OriginKind } from './work-origin.js';

/** Each door in words, and whose words the done-when and limits of a brief filed there are: a line somebody sent is
 *  the task whole, so any in it are the sender's own; the chat's hand-over and a plan write theirs as fields. */
const DOORS: Readonly<Record<OriginKind, readonly [door: string, clauses: string]>> = {
  typed: ['your own line', 'yours'], say: ['a `briefy say` line', 'its sender’s'], mcp: ['an agent, over MCP', 'that agent’s'], phone: ['a line from your phone', 'yours'],
  program: ['a program, over the socket', 'that program’s'], slack: ['a line from Slack', 'its sender’s'], telegram: ['a line from Telegram', 'its sender’s'], delegated: ['the chat, from the line it answered', 'the chat’s, not yours'],
  issue: ['the issue intake', 'the issue’s'], schedule: ['a schedule', 'the schedule’s'], command: ['a command', 'Briefy’s'], tour: ['the dry run', 'Briefy’s'],
  goal: ['its goal’s plan', 'the plan’s'], 'goal-gap': ['Briefy, to close a goal’s gap', 'Briefy’s'], 'queue-fix': ['Briefy, for a red merge queue', 'Briefy’s'], land: ['Briefy, to bring your branch into the work', 'Briefy’s'], 'merge-fix': ['Briefy, to resolve a merge', 'Briefy’s'],
  'pr-fix': ['Briefy, for a pull request’s red check', 'Briefy’s'], 'pr-review': ['Briefy, for a pull request’s comment', 'Briefy’s'], review: ['the review loop', 'Briefy’s'],
  answer: ['Briefy, to answer a question', 'Briefy’s'], race: ['a race', 'yours'], room: ['a room', 'Briefy’s'], browse: ['the browser chat', 'yours'], probe: ['Briefy, to check its controls', 'Briefy’s'],
};
/** Whose words a brief's done-when and limits are, by the door it was filed through; unknown where none was kept. */
export const clausesBy = (origin: Origin | undefined): string => (origin === undefined ? 'unknown' : DOORS[origin.kind][1]);
/** The doors where a model writes the done-when and limits, and who wrote them. */
const WRITERS: Partial<Readonly<Record<OriginKind, string>>> = { delegated: 'Briefy’s chat', goal: 'The goal’s plan' };
/** Who wrote a brief's done-when and limits, said where they are read as the person's: a line for a worker and a reviewer,
 *  nothing where the brief has neither, the person wrote them, or the row keeps no origin. */
export const writtenBy = (origin: Origin | undefined, brief: { readonly doneWhen: readonly string[]; readonly constraints: readonly string[] }): readonly string[] => {
  const writer = origin === undefined ? undefined : WRITERS[origin.kind];
  const what = [...(brief.doneWhen.length === 0 ? [] : ['Done when']), ...(brief.constraints.length === 0 ? [] : ['constraints'])].join(' and ');
  return writer === undefined || what === '' ? [] : [`${writer} wrote the ${what} of this task, not the owner.`];
};
/** Where a piece of work came from, as a report says it. A row with no origin says so: nothing is read off its brief. */
export const originLine = (origin: Origin | undefined): string =>
  origin === undefined
    ? 'filed before Briefy kept where work comes from: its origin, and whose words its done-when and limits are, are unknown'
    : `filed by ${DOORS[origin.kind][0]}${origin.ref === '' ? '' : ` (${origin.ref})`} · its done-when and limits are ${clausesBy(origin)}`;
