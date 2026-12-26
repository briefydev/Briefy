// While a session's CLI asks the user a question as it starts, whether they trust the folder or another, nothing else may answer
// it: what they typed before they could see it is not passed on, and text Briefy was given for the session is kept until then.
import { tryCatch } from '../core/result.js';
import type { Worker } from './adapter.js';
import type { TrustSaid } from './own-start.js';
import { answerKeys } from './start-keys.js';

const LOOK_MS = 1000;
export const TEXT_WAITS = 'this CLI asks you a question first; the text for it is kept, and goes into its input line after your answer';
export const TEXT_TYPED = 'the text kept for this CLI is in its input line; press Enter there to send it';
export const TEXT_UNSENT = 'this text was not sent to the CLI, so send it again if you need to';
export const KEYS_UNSENT = 'what you typed before this CLI had started was not sent, as it asks you a question first; type it again after your answer';
export const NOT_HEARD = 'this CLI has not told Briefy that it started here, so Briefy may not see what it does; if it shows a question, answer it';
export const KEYS_KEPT = 'what you type is kept until this CLI has started; if it shows a question, answer it';
export const KEYS_LOST = 'what you typed was not sent, so type it again';
export const TEXT_KEPT = 'The text for it is kept until it has started';

export type TrustAsked = {
  readonly undecided: () => boolean;
  /** What its row last said of the text. */
  readonly line: () => string | null;
  readonly keep: (text: string) => void;
  /** Whether these keys go to the program now. Others are kept, and go at its start. */
  readonly takes: (keys: Uint8Array) => boolean;
  /** The program the user answers in is open: only from here on can it tell its start. */
  readonly opened: () => void;
  /** The CLI told a start: the one it asked in, or its own new one after a yes. */
  readonly started: () => void;
  readonly ended: () => void;
  /** The start failed, so the text goes with the next one. */
  readonly forget: () => void;
};
type Asked = {
  readonly said: () => TrustSaid;
  /** Its CLI shows its sign-in before any question or start: whether it does so as it opens, and now. */
  readonly signIn?: { readonly out: boolean; readonly now: () => Promise<boolean> } | undefined;
  /** Its CLI tells no start before the user has answered. */
  readonly answers?: boolean | undefined;
  /** Its CLI told no start in the checkout, and does elsewhere: a question other than about trust may be open. */
  readonly unheard?: boolean | undefined;
  /** After a yes the open program goes on, and tells no start of it. */
  readonly goesOn?: boolean | undefined;
  /** How long a start may take, from the user's yes in the open program, before the row says that none was told. */
  readonly waitMs?: number | undefined;
  readonly draft: NonNullable<Worker['draft']>;
  /** With it, no line of the user's reaches the program before that told its start. `type`: gives it the keys kept until then.
   *  `answers`: the letters its question takes. `again`: none was told in time, so the session is to start again in the sandbox,
   *  whose row says what was not sent. */
  readonly heardHere?: { readonly answers: string; readonly type: (keys: Uint8Array) => void; readonly again: (unsent: readonly string[]) => void } | undefined;
  /** Its row, with a line more or as it was. */
  readonly say: (line?: string) => void;
};
/** `said`: what the CLI's record says now. A yes has the CLI start itself again, so text waits for that start; a no does not. */
export const trustAsked = ({ said, draft, say: tell, answers = false, unheard = false, goesOn = false, waitMs, heardHere, signIn }: Asked): TrustAsked => {
  let out = signIn?.out === true, looking = false;
  const kept: string[] = [], keys: Uint8Array[] = [], answer = answerKeys(heardHere?.answers ?? ''), asking = (now: TrustSaid): boolean => out || now === 'asks', holds = answers && (unheard || asking(said()));
  /** Whether the user has answered, so that a start is due. After a no, one is waited for only where it has to be heard. */
  const due = (now: TrustSaid): boolean => !out && (now === 'trusted' || (heardHere !== undefined && now === 'untrusted'));
  let last: string | null = null, answered = false, open = false;
  const asks = (): boolean => { const now = said(); return !answered && (asking(now) || (holds && due(now))); };
  const say = (line: string): void => { last = line; tell(line); };
  let look: ReturnType<typeof setInterval> | undefined, late: ReturnType<typeof setTimeout> | undefined;
  const taken = (): string => { clearInterval(look); clearTimeout(late); look = undefined; late = undefined; return kept.splice(0).join('\n\n'); };
  const flush = (): void => { for (const each of keys.splice(0)) heardHere?.type(each); };
  const put = async (): Promise<void> => {
    flush();
    const silent = last === KEYS_KEPT || last?.startsWith(NOT_HEARD) === true, text = taken();
    if (text === '') { if (silent) { last = null; tell(); } return; }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    say(await draft({ ask: '', evidence: text, typed: resolve }) && await promise ? TEXT_TYPED : `${TEXT_UNSENT}: ${text}`);
  };
  const saysKept = (): void => { if (keys.length > 0 && last === null) say(KEYS_KEPT); };
  const unheardInTime = (): void => {
    if (heardHere === undefined) { say(kept.length === 0 ? NOT_HEARD : `${NOT_HEARD}. ${TEXT_KEPT}`); return; }
    const text = taken(), typed = keys.splice(0).length > 0;
    heardHere.again([...(text === '' ? [] : [`${TEXT_UNSENT}: ${text}`]), ...(typed ? [KEYS_LOST] : [])]);
  };
  /** Looks again whether the user has signed in, one look at a time. */
  const signsIn = async (): Promise<void> => {
    if (!out || looking || signIn === undefined) return;
    looking = true;
    const still = await tryCatch(signIn.now);
    [out, looking] = [!still.ok || still.value, false];
  };
  /** Whether the answer lets the text go with no start to wait for. */
  const settled = (now: TrustSaid): boolean => (now === 'untrusted' ? heardHere === undefined : goesOn && now === 'trusted');
  const looked = (): void => {
    void signsIn();
    const now = said();
    saysKept();
    if (settled(now)) void put();
    else if (open && holds && waitMs !== undefined && (due(now) || answer.sent())) late ??= setTimeout(unheardInTime, waitMs).unref();
  };
  /** Whether these keys may go to the program: once it was heard, and before that where they answer its question or sign in. */
  const goes = (each: Uint8Array): boolean => heardHere === undefined || !holds || answered || out || (!due(said()) && answer.takes(each));
  const looks = (): void => { look ??= setInterval(looked, LOOK_MS).unref(); };
  if (holds) looks();
  return {
    undecided: asks,
    line: () => last,
    keep: (text) => { kept.push(text); looks(); },
    takes: (each) => {
      if (goes(each)) return true;
      keys.push(each);
      return false;
    },
    opened: () => { open = true; },
    started: () => { answered = answers; if (!asks()) void put(); },
    forget: () => { taken(); keys.length = 0; },
    ended: () => { keys.length = 0; const text = taken(); if (text !== '') say(`${TEXT_UNSENT}: ${text}`); },
  };
};
