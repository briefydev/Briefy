// **Briefy's own co-author line** (the owner, 2026-10-15, for the public launch): the one place it is spelled. It lives
// beside the workers because the trailer's own word is one the repo's pre-commit hook keeps to integration code (R18);
// everything else imports it. It names no person and carries no token, and each agent's CLI keeps its own line beside
// it, as that CLI writes it. Whether it goes in is `core/prefer.ts creditsBriefy`, read through `harness/credit.ts`.
// Whose name it carries is the repo's `.briefy.json` `identity` (`harness/checks.ts declaredIdentity`), Briefy's own
// where it names none.
import { err, ok, type Result } from '../core/result.js';

const TOKEN = 'Co-authored-by';

/** Briefy's identity where the repo names none of its own. The App's bot owns this address, so GitHub shows Briefy's
 *  logo; the old briefy@briefy.sh address had no GitHub account and showed a blank avatar. */
const BRIEFY_IDENTITY = 'Briefy <350147645+briefy-app[bot]@users.noreply.github.com>';

/** A name and one address, as git and GitHub read a person: no bracket or line break in the name, none in the address.
 *  A GitHub App's bot — `briefy[bot] <123+briefy[bot]@users.noreply.github.com>` — is one. */
const IDENTITY = /^[^<>\s](?:[^<>\r\n]*[^<>\s])? <[^<>\s@]+@[^<>\s@]+>$/u;

/** The co-author line for `identity`, or why a line cannot carry it. */
export const coauthorLine = (identity: string): Result<string, string> =>
  IDENTITY.test(identity) ? ok(`${TOKEN}: ${identity}`) : err(`.briefy.json identity ${JSON.stringify(identity)} is not one a co-author line can carry — write it as Name <address>`);

export const BRIEFY_COAUTHOR = `${TOKEN}: ${BRIEFY_IDENTITY}`;
/** Briefy's line before the App's address (2026-11-03): work already building carries it, so the hook still takes it
 *  and the owner's edits are still read without the commits it marks (`harness/edited-after.ts`). */
export const BRIEFY_LEGACY_COAUTHOR = `${TOKEN}: Briefy <briefy@briefy.sh>`;

const COAUTHOR = /^co-authored-by:\s*(\S.*)$/iu;
const TASK_TRACE = /^Briefy-Task: \S/u;
/** The trace a commit of a piece of work ends with — a worker's own and a landing of Briefy's alike — so which work it
 *  was is read off a trailer, never off words in its subject. */
export const taskTrace = (id: string): string => `Briefy-Task: ${id}`;
/** The work `message`'s trace names, where it has one. */
export const tracedId = (message: string): string | undefined => /^Briefy-Task: (\S+)$/mu.exec(message)?.[1];

/** Who a co-author line names, one person however the line is spelled: the address, else the whole name, in lower case;
 *  null where the line is no co-author's. */
const whoOf = (line: string): string | null => {
  const who = COAUTHOR.exec(line.trim())?.[1];
  return who === undefined ? null : (/<([^<>]+)>/u.exec(who)?.[1] ?? who).trim().toLowerCase();
};

/** Whether two trailer lines say the same: one co-author however each spells it, else the same line. */
export const sameTrailer = (a: string, b: string): boolean => {
  const who = whoOf(a);
  return who === null ? a.trim() === b.trim() : who === whoOf(b);
};

/** What a squash keeps of the commits it folds into one, read off their trailers (`git log --format=%(trailers)`): the
 *  task trace (`Briefy-Task:`) and every co-author, each once, in the order first met. A squash's one commit otherwise
 *  carries none of them; every other trailer is the folded commits' own. */
export const carriedOf = (trailers: string): readonly string[] =>
  trailers
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => TASK_TRACE.test(l) || whoOf(l) !== null)
    .reduce<readonly string[]>((kept, l) => (kept.some((k) => sameTrailer(k, l)) ? kept : [...kept, l]), []);
