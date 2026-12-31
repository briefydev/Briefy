// What a goal on a page or in a phone app pressed, for whoever goes on after a turn that ended before the goal's answer was
// read: a stop drops the call, and a daemon that dies takes the answer with it. Read off the rows kept before each run
// (`turn.acted`).
import type { Stamped, TurnKind } from '../core/events.js';
import { valuesOf } from '../core/result.js';
import { recentIn } from './chats.js';
import type { Store } from './store.js';
import type { EventWindow } from './store-events.js';

type Started = Extract<Stamped, { readonly type: 'turn.started' }>;
export type ActedRow = Extract<Stamped, { readonly type: 'turn.acted' }>;

/** The newest words of each goal in these rows, '' for none. */
export const pressedIn = (rows: readonly Pick<ActedRow, 'goal' | 'said'>[]): string =>
  [...new Map(rows.map((e) => [e.goal, e.said])).values()].filter((said) => said !== '').join(' · ');

const PRESS_ROWS: readonly string[] = ['turn.started', 'turn.acted', 'turn.done'];
/** How many of the newest of those rows a line reads. */
const READ = 1000;

/** Whether a finished turn's model was told of the presses before it: a row does not say that a line was a CLI's own
 *  command, sent bare, nor that no model answered the news, so either leaves them to be told again. */
const wasTold = (s: Started, launch: Started['launch']): boolean => s.kind === 'chat' && s.launch === launch && !s.input.startsWith('/');

/** The presses of turns that never finished, which no finished line of this session of the chat was told of. */
const untold = (rows: readonly Stamped[], launch: Started['launch']): string => {
  const starts = new Map<string, Started>();
  let owed: readonly { readonly of: Started | undefined; readonly row: ActedRow }[] = [];
  for (const e of rows) {
    // Turn ids count from the start again in every life, so a press belongs to the newest start of its id.
    if (e.type === 'turn.started') starts.set(e.turnId, e);
    if (e.type === 'turn.acted') owed = [...owed, { of: starts.get(e.turnId), row: e }];
    const done = e.type === 'turn.done' ? starts.get(e.turnId) : undefined;
    if (done !== undefined) owed = wasTold(done, launch) ? [] : owed.filter((o) => o.of !== done);
  }
  return pressedIn(owed.map((o) => o.row));
};

type Chat = { readonly provider: { readonly keepsHistory: boolean }; readonly o: { readonly store: Pick<Store, 'recent'> } };
type Line = { readonly bare?: string; readonly kind: TurnKind; readonly launch?: Started['launch'] };
/** What goes in front of a line, with those presses where `carry` does not hold them. A history kept here holds how each
 *  turn ended, and a turn the chat takes by itself as the person is told no words of a page. */
export const withPresses = (s: Chat, t: Line, carry: string | null, since: () => readonly EventWindow[]): string | null => {
  if (!s.provider.keepsHistory || t.bare !== undefined || (t.kind === 'event' && t.launch === 'yours')) return carry;
  const said = untold(valuesOf(recentIn(s.o.store, { types: PRESS_ROWS, limit: READ }, since())), t.launch);
  if (said === '' || carry?.includes(said) === true) return carry;
  const note = `An earlier turn ended before its goal on a page or in an app was answered (the names in quotes are the screen's own words): ${said}.`;
  return carry === null ? note : `${carry}\n\n${note}`;
};
