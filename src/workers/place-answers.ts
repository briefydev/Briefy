// **A place is opened on the daemon's one thread only once it has answered.** Under Bun a real path opens the place, and an
// automounted `/home` or a folder behind a privacy prompt holds that call until someone answers (`core/same-path.ts`). So a
// place is asked once, off the thread and with a time limit; one that does not answer in time is not asked again until it
// does, and what is judged on the thread is only what has answered.
import { dirname } from 'node:path';

export type Ask = (path: string) => Promise<unknown>;
/** What one place answered: where it is on the disk, null where it is not there or not readable, undefined where the
 *  answer said neither (a test's ask). */
export type Answered = { readonly real: string | null | undefined };

/** How long the words a CLI is sent wait for their places, and how many are asked side by side. */
export const ANSWER_MS = 1500, ASKED_AT_ONCE = 4;
const STILL_ASKED_MOST = 4, KNOWN_MOST = 4096;
const answered = new Set<string>(), unanswering = new Set<string>();
/** Asks that ran past their limit and still wait in the thread pool: past a few, no place is asked. */
let stillAsked = 0;

export const isAnswered = (at: string): boolean => answered.has(at);
const beyond = (at: string): boolean => { for (let p = at; ; p = dirname(p)) { if (unanswering.has(p)) return true; if (dirname(p) === p) return false; } };
const realOf = (said: unknown): string | undefined => (typeof said === 'string' ? said : undefined);

/** Asks one place before `until`: its answer, or null where it was not asked or did not answer in time. One that answers
 *  late, as a question the user answers after the limit, is opened from then on. */
export const askOne = async (at: string, ask: Ask, until: number): Promise<Answered | null> => {
  if (beyond(at) || stillAsked >= STILL_ASKED_MOST || Date.now() >= until) return null;
  const state: { late: boolean; settled: Answered | null } = { late: false, settled: null };
  const asked = ask(at).then((said): Answered => ({ real: realOf(said) }), (): Answered => ({ real: null })).then((said) => { state.settled = said; if (state.late) { stillAsked -= 1; unanswering.delete(at); answered.add(at); } return said; });
  const intime = await Promise.race([asked, new Promise<null>((done) => { setTimeout(() => { done(null); }, until - Date.now()).unref(); })]);
  if (answered.size >= KNOWN_MOST) answered.clear();
  const said = intime ?? state.settled;
  if (said !== null) { answered.add(at); return said; }
  state.late = true; stillAsked += 1; unanswering.add(at);
  return null;
};

/** The answers a judging on the thread takes in place of its own lookups, while it runs. */
let given: ReadonlyMap<string, string | null> | null = null;
/** `judge` run with `answers` standing in for the lookups of those places: asked a moment before, they are what the thread
 *  would have found, and it is not held. */
export const givenWhile = <T>(answers: ReadonlyMap<string, string | null>, judge: () => T): T => {
  const was = given;
  given = answers;
  try { return judge(); } finally { given = was; }
};
/** Where a place is as just answered: undefined where it was not asked for the judging that runs. */
export const givenAt = (path: string): string | null | undefined => (given?.has(path) === true ? given.get(path) : undefined);
