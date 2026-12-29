// Whether the page shows what the model says it does. A goal that changed something is proven by a text that was not
// there before the first change, or by one that was and is gone: a text that stood there all along proves nothing. A
// goal that only read is proven by the lines it was shown.
import { REF_IN_LINE } from '../browser/frames.js';
import type { FullLook } from './hands.js';
import type { Done } from './move.js';

const LETTER = /[\p{L}\p{N}]/u;
const inWord = (c: string | undefined): boolean => c !== undefined && LETTER.test(c);
const plain = (text: string): string => text.replace(/\s+/gu, ' ').trim().toLowerCase();
/** The lines as one text, without the refs: a control drawn anew is not a new text. */
const textOf = (lines: Iterable<string>): string => plain([...lines].map((l) => l.replace(REF_IN_LINE, '')).join(' '));

/** Whether `text` holds these words whole: 40 is not in 140. */
const holds = (text: string, words: string): boolean => {
  const want = plain(words);
  if (want === '') return false;
  for (let at = text.indexOf(want); at >= 0; at = text.indexOf(want, at + 1)) {
    const cut = (inWord(want[0]) && inWord(text[at - 1])) || (inWord(want.at(-1)) && inWord(text[at + want.length]));
    if (!cut) return true;
  }
  return false;
};

export type Judged = { readonly ok: true; readonly by: 'page' | 'picture' } | { readonly ok: false; readonly why: string };
export type Proof = {
  /** The screen as read again. */
  readonly saw: (look: FullLook) => void;
  /** An act that may change something is about to go out: what was read so far is how it was before. */
  readonly changing: () => void;
  /** `open`: the last change is not known to have worked, so only what is new since it proves the goal. */
  readonly judge: (done: Done, o: { readonly pictured: boolean; readonly open: boolean }) => Judged;
};

const quoted = (texts: readonly string[]): string => texts.map((t) => `"${t}"`).join(', ');

export const proofOf = (first: FullLook): Proof => {
  const seen = new Set(first.all);
  let now = textOf(first.all), before: string | null = null, prior = now;
  const refused = (done: Done, { open }: { readonly open: boolean }): string | null => {
    const missing = done.shows.filter((t) => !holds(now, t));
    // A goal that only read may rest on a page it has left.
    const unread = before === null ? missing.filter((t) => !holds(textOf(seen), t)) : missing;
    if (unread.length > 0) return `the page does not show ${quoted(unread)}`;
    const still = done.gone.filter((t) => holds(now, t));
    if (still.length > 0) return `the page still shows ${quoted(still)}`;
    const never = done.gone.filter((t) => !holds(open ? prior : before ?? textOf(seen), t));
    if (never.length > 0) return `the page never showed ${quoted(never)}, so its absence proves nothing`;
    const old = open ? prior : before;
    if (old === null || done.gone.length > 0 || done.shows.some((t) => !holds(old, t))) return null;
    return `${quoted(done.shows)} stood on the page before ${open ? 'your last change, which is not known to have worked' : 'anything was changed'}`;
  };
  return {
    saw: (look) => { now = textOf(look.all); for (const line of look.all) seen.add(line); },
    changing: () => { before ??= textOf(seen); prior = now; },
    judge: (done, { pictured, open }) => {
      if (done.shows.length + done.gone.length === 0) {
        if (done.picture === true && pictured) return { ok: true, by: 'picture' };
        return { ok: false, why: done.picture === true ? 'no picture was taken after the last act' : 'no text of the page was named that proves it' };
      }
      const why = refused(done, { open });
      return why === null ? { ok: true, by: 'page' } : { ok: false, why };
    },
  };
};
