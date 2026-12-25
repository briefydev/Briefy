// While a session's CLI asks the user a question as it starts, whether they trust the folder or another, nothing else may answer
// it: what they typed before they could see it is not passed on, and text Briefy was given for the session is kept until then.
import type { Worker } from './adapter.js';
import type { TrustSaid } from './own-start.js';

const LOOK_MS = 1000;
export const TEXT_WAITS = 'this CLI asks you a question first; the text for it is kept, and goes into its input line after your answer';
export const TEXT_TYPED = 'the text kept for this CLI is in its input line; press Enter there to send it';
export const TEXT_UNSENT = 'this text was not sent to the CLI, so send it again if you need to';
export const KEYS_UNSENT = 'what you typed before this CLI had started was not sent, as it asks you a question first; type it again after your answer';
export const NOT_HEARD = 'this CLI has not told Briefy that it started here, so Briefy may not see what it does; if it shows a question, answer it';
export const TEXT_KEPT = 'the text for it is kept until it has started';

export type TrustAsked = {
  readonly undecided: () => boolean;
  /** What its row last said of the text. */
  readonly line: () => string | null;
  readonly keep: (text: string) => void;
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
  /** Its CLI tells no start before the user has answered. */
  readonly answers?: boolean | undefined;
  /** Its CLI told no start in the checkout, and does elsewhere: a question other than about trust may be open. */
  readonly unheard?: boolean | undefined;
  /** How long a start may take, from the user's yes in the open program, before the row says that none was told. */
  readonly waitMs?: number | undefined;
  readonly draft: NonNullable<Worker['draft']>;
  /** Its row, with a line more or as it was. */
  readonly say: (line?: string) => void;
};
/** `said`: what the CLI's record says now. A yes has the CLI start itself again, so text waits for that start; a no does not. */
export const trustAsked = ({ said, draft, say: tell, answers = false, unheard = false, waitMs }: Asked): TrustAsked => {
  const kept: string[] = [], holds = answers && (unheard || said() === 'asks');
  let last: string | null = null, answered = false, open = false;
  const asks = (): boolean => { const now = said(); return !answered && (now === 'asks' || (holds && now === 'trusted')); };
  const say = (line: string): void => { last = line; tell(line); };
  let look: ReturnType<typeof setInterval> | undefined, late: ReturnType<typeof setTimeout> | undefined;
  const taken = (): string => { clearInterval(look); clearTimeout(late); look = undefined; late = undefined; return kept.splice(0).join('\n\n'); };
  const put = async (): Promise<void> => {
    const silent = last?.startsWith(NOT_HEARD) === true, text = taken();
    if (text === '') { if (silent) { last = null; tell(); } return; }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    say(await draft({ ask: '', evidence: text, typed: resolve }) && await promise ? TEXT_TYPED : `${TEXT_UNSENT}: ${text}`);
  };
  const looked = (): void => {
    const now = said();
    if (now === 'untrusted') void put();
    else if (open && holds && now === 'trusted' && waitMs !== undefined) late ??= setTimeout(() => { say(kept.length === 0 ? NOT_HEARD : `${NOT_HEARD} · ${TEXT_KEPT}`); }, waitMs).unref();
  };
  const looks = (): void => { look ??= setInterval(looked, LOOK_MS).unref(); };
  if (holds) looks();
  return {
    undecided: asks,
    line: () => last,
    keep: (text) => { kept.push(text); looks(); },
    opened: () => { open = true; },
    started: () => { answered = answers; if (!asks()) void put(); },
    forget: () => { taken(); },
    ended: () => { const text = taken(); if (text !== '') say(`${TEXT_UNSENT}: ${text}`); },
  };
};
