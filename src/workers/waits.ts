// What a worker is waiting on a person for, kept by the pool (P15). Every card and every question a worker raises
// passes through here with its own promise, from the moment it is raised until it is answered — so the pool can
// say when a worker has waited long enough to give its process back, and so the answer a parked worker is waiting
// for is **held by something that outlives the worker**. An answer that lands while the process is still exiting
// settles the same promise the resume reads; there is no event to miss and no second copy to go stale.
//
// It also owns what the resumed session is told, and the one thing that stops an answer being spent twice: a call
// the person answered is answered from that decision when the resumed worker makes it again, once, and never
// raises a second card.
import { denialOf, UNANSWERED_ASK, UNANSWERED_CALL, wordsOf, type Decision, type PermissionRequest, type AskSaid } from './adapter.js';

/** One wait: a card, a question raised mid-turn, or the answers a checkpoint's open questions wait on between legs. */
export type Wait =
  | { readonly kind: 'permission'; readonly at: number; readonly req: PermissionRequest; readonly answer: Promise<Decision> }
  | { readonly kind: 'question'; readonly at: number; readonly question: string; readonly options: readonly string[]; readonly answer: Promise<AskSaid> }
  | { readonly kind: 'between'; readonly at: number; readonly answer: Promise<unknown> };

export type Waits = {
  readonly permission: (req: PermissionRequest, answer: Promise<Decision>) => Promise<Decision>;
  readonly question: (question: string, options: readonly string[], answer: Promise<AskSaid>) => Promise<AskSaid>;
  readonly between: <T>(answer: Promise<T>) => Promise<T>;
  /** Every wait still open: what a park is taken over, and so exactly what its resume has to answer. */
  readonly open: () => readonly Wait[];
  readonly stop: () => void;
};

/** `long` is told once the oldest wait still open has waited `afterMs`. The clock runs from that wait, not from
 *  the last change: a card answered does not hand the one behind it a fresh two minutes. */
export const createWaits = (o: { readonly afterMs: number; readonly long: () => void }): Waits => {
  const open = new Set<Wait>();
  let timer: NodeJS.Timeout | null = null;
  const arm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (open.size === 0) return;
    const oldest = Math.min(...[...open].map((w) => w.at));
    timer = setTimeout(
      () => {
        timer = null;
        if (open.size > 0) o.long();
      },
      Math.max(0, oldest + o.afterMs - Date.now()),
    );
    timer.unref();
  };
  const hold = (w: Wait): void => {
    open.add(w);
    arm();
    const settle = (): void => {
      open.delete(w);
      arm();
    };
    w.answer.then(settle, settle);
  };
  return {
    permission: (req, answer) => {
      hold({ kind: 'permission', at: Date.now(), req, answer });
      return answer;
    },
    question: (question, options, answer) => {
      hold({ kind: 'question', at: Date.now(), question, options, answer });
      return answer;
    },
    between: (answer) => {
      hold({ kind: 'between', at: Date.now(), answer });
      return answer;
    },
    open: () => [...open],
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
};

/** A call as a resumed worker will make it again. The shell tool's `description` is the model's own prose about
 *  the command and is rewritten freely; everything else is the call. A call that differs in anything else is a
 *  different call, and the person is asked about it. */
export const callKey = (req: Pick<PermissionRequest, 'tool' | 'input'>): string => {
  const input = typeof req.input === 'object' && req.input !== null ? Object.fromEntries(Object.entries(req.input).filter(([k]) => k !== 'description')) : req.input;
  return `${req.tool} ${JSON.stringify(input)}`;
};

const wordsFor = (what: string, d: Decision): string => {
  const refused = denialOf(d);
  if (refused !== null) return `- \`${what}\` was not run: ${refused}`;
  return typeof d === 'object' ? `- \`${what}\` is allowed as the developer edited it: make the same call again and it runs with their changes` : `- \`${what}\` is allowed: make that same call again now`;
};

/** A refusal no developer made: the card timed out, the last client went, or the task was stopped under it. */
const nobodys = (d: Decision): boolean => typeof d === 'object' && 'refused' in d;

/** The cards of a park whose clock ran out, or whose last client went, with nobody there to answer (S57): asked again
 *  on `/resume`, never told to the session as answered — a call's card and a question raised mid-turn alike. A card
 *  the developer answered is not among them, nor one a stop or a nudge took down — that task is stopped, or goes on
 *  to read what it was told. */
export const unanswered = async (waits: readonly Wait[]): Promise<readonly Wait[]> => {
  const left: Wait[] = [];
  for (const w of waits) if (w.kind === 'permission' ? denialOf(await w.answer) === UNANSWERED_CALL : w.kind === 'question' && (await w.answer) === UNANSWERED_ASK) left.push(w);
  return left;
};

const ANSWERED = 'While this session was parked, what you were waiting on was answered — do not ask again:';
const NOT_ANSWERED = 'While this session was parked, nobody answered this. It is not a refusal:';
const headed = (heading: string, lines: readonly string[]): string => (lines.length === 0 ? '' : `${heading}\n${lines.join('\n')}`);

/** What a parked session is resumed with, once every wait it was parked on has settled: the person's answers in
 *  words, and each answered call's decision for the one time the worker makes that call again. A wait between
 *  legs says nothing here — the runner's own continuation already carries those answers.
 *
 *  **Only a decision the developer made is kept for the call made again** (filed by P15). An allow is spent when
 *  the worker makes the call it was told to make now; a no of theirs stands for the leg it was given for, and a
 *  second card for a call they have just refused would be a question they already answered. A refusal nobody gave
 *  is told and kept for nothing: "nobody answered the card" was true of that card, and read back to the same call
 *  later in the leg it refused with no card and a reason that no longer held — the developer may be there now. */
export const answered = async (waits: readonly Wait[]): Promise<{ readonly said: string; readonly decided: ReadonlyMap<string, Decision> }> => {
  const decided = new Map<string, Decision>();
  const given: string[] = [], open: string[] = [];
  for (const w of waits) {
    if (w.kind === 'permission') {
      const d = await w.answer;
      if (!nobodys(d)) decided.set(callKey(w.req), d);
      (nobodys(d) ? open : given).push(wordsFor(w.req.what, d));
    } else if (w.kind === 'question') {
      const said = await w.answer;
      (typeof said === 'string' ? open : given).push(`- Q: ${w.question}\n  A: ${wordsOf(said)}`);
    } else await w.answer;
  }
  return { said: [headed(ANSWERED, given), headed(NOT_ANSWERED, open)].filter((part) => part !== '').join('\n\n'), decided };
};
