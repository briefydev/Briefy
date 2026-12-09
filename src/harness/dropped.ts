// What a person dropped into a line (the owner, 2026-11-29: "if someone directly drop it some files and give instructions
// it should edit it and save it locally"): the files its `@` mentions name — a drop's (`ui/drop.ts`), a phone picture's
// (`sent-pictures.ts`), or one typed so — read where they are, before anything is copied into a project
// (`project-files.ts`, `offer-init.ts`). A path written in prose, or one only the chat wrote, is a reference and stays as
// written, for goal inputs to read as they always have (`goal-external-files.ts`); a login or a key is named, never copied.
import { stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { inside } from '../core/files.js';
import { paths } from '../core/paths.js';
import { fromHome } from '../core/repo.js';
import { tryCatch } from '../core/result.js';
import { riskOf } from '../core/secrets.js';
import { keptFromWorkers } from '../workers/jail.js';
import { outsideReferences } from './goal-external-files.js';

/** How the words named the files: each spelling, and the files it names (a glob names several). */
export type Named = readonly { readonly text: string; readonly sources: readonly string[] }[];
/** What a person dropped: the files, the names of those that could not be read, and of those that are logins or keys. */
export type Dropped = { readonly named: Named; readonly blocked: readonly string[]; readonly secret: readonly string[] };
type Where = { readonly cwd: string; readonly home: string; readonly local: boolean };

/** At most this many words of one mention are tried as one file's name — a dropped name with spaces is a few words. */
const RUN_WORDS = 8;
/** At most this many lookups for one line's mentions: a paste of a hundred `@` is not a drop. */
const LOOKUPS = 32;

/** A path as a person's words spell it: home's `~/`, absolute, or the folder's own. */
const resolvedIn = (text: string, o: Where): string => resolve(o.cwd, fromHome(text, o.home));

/** Whether a file is at a path. */
const isFile = async (path: string): Promise<boolean> => {
  const r = await tryCatch(() => stat(path));
  return r.ok && r.value.isFile();
};

/** The shortest run of words after a mention's `@` that holds a space and names a file, or null. */
const spacedRun = async (rest: string, o: Where, spend: () => boolean): Promise<string | null> => {
  const line = rest.split('\n')[0] ?? '';
  const ends = [...line.matchAll(/\s/gu)].map((m) => m.index).slice(1, RUN_WORDS);
  for (const end of [...ends, line.length]) {
    const run = line.slice(0, end).trimEnd();
    if (!spend() || run.includes('"')) return null;
    if (run.includes(' ') && (await isFile(resolvedIn(run, o)))) return run;
  }
  return null;
};

/** **A dropped name with spaces is one name** (`Screen Recording 2026-11-29.mov`): such a mention is quoted for the reader
 *  of words, which reads a quoted span whole — the same reading `front-images.ts` gives a picture's mention — and keeps
 *  its `@`, which is what makes it a drop (`mentionsIn`). */
const quotedMentions = async (words: string, o: Where): Promise<string> => {
  let left = LOOKUPS;
  const spend = (): boolean => (left -= 1) >= 0;
  let out = '';
  let from = 0;
  for (const m of words.matchAll(/(?:^|\s)@/gu)) {
    const at = m.index + m[0].length;
    const run = at < from ? null : await spacedRun(words.slice(at), o, spend);
    if (run === null) continue;
    out += `${words.slice(from, at)}"${run}"`;
    from = at + run.length;
  }
  return out + words.slice(from);
};

/** The `@` mentions in words, each whole, quoted where it holds a space (`quotedMentions`): nothing else in the words is
 *  a file handed over. */
const MENTION = /(?:^|\s)@("[^"\n]*"|[^\s"'`]+)/gu;
const mentionsIn = (words: string): string => [...words.matchAll(MENTION)].map((m) => m[1] ?? '').join(' ');

/** The outside files some words name, each spelling with its files (folders are left as written), and the names of
 *  those that could not be read. */
const readIn = async (words: string, o: Where): Promise<{ readonly named: Named; readonly blocked: readonly string[] }> => {
  const read = await outsideReferences(words, { repo: o.cwd, home: o.home, local: o.local });
  const named = await Promise.all(read.found.map(async (ref) => ({ text: ref.text, sources: (await Promise.all(ref.matches.map(async (m) => ((await isFile(m)) ? [m] : [])))).flat() })));
  return { named: named.filter((n) => n.sources.length > 0), blocked: (read.unreadable ?? []).map((r) => basename(r.resolved)) };
};

/** **A login or a key is never copied in** (bugs.md row 4): what the jail keeps from every worker (`jail.ts
 *  keptFromWorkers`: `~/.ssh`, `~/.config/gh`, `~/.npmrc`, the keychains) and what a first commit names a secret
 *  (`secrets.ts riskOf`: a `credentials.json`, a `.pem`), read where the original is — its copy's flat name in `Sources/`
 *  escapes both. Briefy's own drops are the one place in its home a person hands files over from. */
const secretAt = (source: string, home: string): boolean =>
  [source, basename(source)].some((p) => riskOf(p) === 'secret') || (!inside(join(paths.home, 'drops'), source).ok && keptFromWorkers(source, home));

/** **The files a person dropped**: those the `@` mentions of the line they typed name — `words[0]`, the owner's line —
 *  with every spelling of those same files in any of the words (the brief's `~/Downloads/a.mov` beside the line's
 *  `@~/Downloads/a.mov`). Anything else the words name — a path typed in prose, one the model wrote — is left as written. */
export const droppedIn = async (words: readonly string[], o: Where): Promise<Dropped> => {
  const mentioned = await readIn(mentionsIn(await quotedMentions(words[0] ?? '', o)), o);
  const dropped = new Set(mentioned.named.flatMap((n) => n.sources));
  if (dropped.size === 0) return { named: [], blocked: mentioned.blocked, secret: [] };
  const named: Named[number][] = [];
  for (const text of words) named.push(...(await readIn(await quotedMentions(text, o), o)).named.filter((n) => n.sources.every((s) => dropped.has(s))));
  return { named, blocked: mentioned.blocked, secret: [...dropped].filter((s) => secretAt(s, o.home)).map((s) => basename(s)) };
};
