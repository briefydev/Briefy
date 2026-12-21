import { BRIEFY_COAUTHOR, sameTrailer } from '../workers/coauthor.js';

/** A line Git reads as a trailer: `Token: value`, the token one word. */
const TRAILER = /^[A-Za-z][\w-]*: \S/u;

/** Append missing trailers to an existing block or a new paragraph, preserving every existing trailer.
 *  Co-authors compare by address, however the CLI spells their token. */
export const withTrailers = (message: string, lines: readonly string[]): string => {
  const text = message.trimEnd();
  const fresh = lines.reduce<readonly string[]>((kept, l) => ([...text.split('\n'), ...kept].some((s) => sameTrailer(s, l)) ? kept : [...kept, l]), []);
  if (fresh.length === 0) return message;
  return `${text}${endsInTrailers(text.split('\n\n')) ? '\n' : '\n\n'}${fresh.join('\n')}`;
};

/** Whether a message's last paragraph, past its subject, is a trailer block. */
const endsInTrailers = (paragraphs: readonly string[]): boolean => paragraphs.length > 1 && (paragraphs.at(-1) ?? '').split('\n').every((l) => TRAILER.test(l));

/** A paragraph added to a message's body, before its trailer block where it ends in one; '' adds nothing. */
export const withParagraph = (message: string, paragraph: string): string => {
  const paragraphs = message.trimEnd().split('\n\n');
  if (paragraph === '') return message;
  return (endsInTrailers(paragraphs) ? [...paragraphs.slice(0, -1), paragraph, ...paragraphs.slice(-1)] : [...paragraphs, paragraph]).join('\n\n');
};

/** Briefy's line only where the leased credit allows it, and never twice. */
export const withCredit = (message: string, credit: { readonly coauthor: boolean; readonly line?: string }): string =>
  withTrailers(message, credit.coauthor ? [credit.line ?? BRIEFY_COAUTHOR] : []);
