// How this repo writes its commit subjects, read off its own history rather than assumed (`rules-files.ts committing`):
// a worker told "Conventional Commits" in a repo whose log is plain sentences wrote the one subject that stood out.
import { statedType } from '../core/branch.js';
import { daemonGit } from './daemon-git.js';

/** The longest subject Briefy writes itself (`harness/salvage.ts reportSubject`): past it a one-line log wraps on a
 *  terminal. A worker's own subject is as long as its repo's rules let it be. */
export const SUBJECT_MAX = 60;
/** How far back the style is read: enough that one odd commit does not turn it, few enough to follow a change. */
const READ = 30;
/** Most of them: a style the repo keeps at least half the time is the one it chose. */
const MOST = 0.5;
const CONVENTIONAL = /^([a-z]+)(\([^)]*\))?!?: \S/u;
/** What git writes itself, not a person: neither is a style anybody chose. */
const GENERATED = /^(Merge|Revert) /u;
const CAPITAL = /^\p{Lu}/u;

/** `unknown`: no subject to read — a repo with no commits yet, or a git that could not answer. */
export type SubjectStyle = { readonly kind: 'unknown' } | { readonly kind: 'conventional' } | { readonly kind: 'plain'; readonly capital: boolean; readonly stop: boolean };

export const UNKNOWN_STYLE: SubjectStyle = { kind: 'unknown' };

/** The style most of these subjects share; blank and git-written ones are not read. */
export const styleOf = (subjects: readonly string[]): SubjectStyle => {
  const own = subjects.map((s) => s.trim()).filter((s) => s !== '' && !GENERATED.test(s));
  if (own.length === 0) return UNKNOWN_STYLE;
  const most = (p: (s: string) => boolean): boolean => own.filter(p).length >= own.length * MOST;
  if (most((s) => CONVENTIONAL.test(s))) return { kind: 'conventional' };
  return { kind: 'plain', capital: most((s) => CAPITAL.test(s)), stop: most((s) => s.endsWith('.')) };
};

/** Whether a subject is written as the style asks, as far as code reads one: the convention's `type: summary` where the
 *  repo keeps it (`rules-files.ts subjectSaid`); any other history, or none, takes any. */
export const subjectFits = (subject: string, style: SubjectStyle): boolean => style.kind !== 'conventional' || CONVENTIONAL.test(subject);

/** The type every one of `subjects` has; '' where they differ, or one has none. */
const agreedOn = (subjects: readonly string[]): string => {
  const types = new Set(subjects.map((s) => CONVENTIONAL.exec(s)?.[1] ?? ''));
  return types.size === 1 ? [...types].join('') : '';
};
/** **`title` as the style asks**: where the repo types its subjects and the title has no type, the one its branch states,
 *  else the one all of its commits have. Where neither says, it stays untyped: a release can be cut from a type. */
export const typedAs = (title: string, style: SubjectStyle, of: { readonly branch: string; readonly commits?: readonly string[] }): string => {
  const type = statedType(of.branch) || agreedOn(of.commits ?? []);
  return title === '' || type === '' || subjectFits(title, style) ? title : `${type}: ${title}`;
};

/** The kinds of change a worker picks from. */
export const TYPES_SAID = '<feat|fix|refactor|docs|test|chore>';
/** What a worker is told of a commit Briefy had to leave untyped, in a repo that types its subjects (`report-again.ts`). */
export const TYPE_WANTED = `commit: this repo types its commit subjects, and neither the request nor your report says what kind of change this is, so a commit hook here may refuse it. Send \`commit\` with the subject \`${TYPES_SAID}: <summary>\`, the type your change is.`;
/** `to` as the words of the commit at HEAD, where they are `from` still: one Briefy made, that nothing was built on. */
export const reworded = async (dir: string, from: string, to: string): Promise<void> => {
  if (from !== '' && from !== to && (await wordsAt(dir)) === from.trim()) await daemonGit(dir, ['commit', '-q', '--amend', '--only', '-m', to]);
};
/** The message of the commit at HEAD; '' where git cannot say. */
export const wordsAt = async (dir: string): Promise<string> => {
  const at = await daemonGit(dir, ['log', '-1', '--format=%B']);
  return at.ok ? at.value.trim() : '';
};

/** A word of letters written lower, or with its one capital first: the only kind whose first letter is a style's to set. */
const PLAIN_WORD = /^\p{L}\p{Ll}*$/u;
/** **A headline's first letter as the repo writes its subjects — where its first word is a plain word** (the first-run
 *  walk, 2026-11-28). A repo whose subjects open lower-case had every headline's first letter lowered, and a worker's
 *  "README now documents the search and export commands" was committed as "rEADME now documents…". An acronym, a name
 *  with capitals inside it (`TypeScript`) and code (`list(tag)`) are spelled as they are, whatever the style. */
export const cased = (headline: string, style: { readonly capital: boolean }): string => {
  const [first = ''] = headline.split(/\s/u);
  if (!PLAIN_WORD.test(first)) return headline;
  const head = headline.slice(0, 1);
  return `${style.capital ? head.toUpperCase() : head.toLowerCase()}${headline.slice(1)}`;
};

/** The last subjects of `ref`, newest first, merges left out; none where git cannot read a history. */
export const recentSubjects = async (dir: string, ref = 'HEAD'): Promise<readonly string[]> => {
  const log = await daemonGit(dir, ['log', '--no-merges', `-n${String(READ)}`, '--format=%s', ref, '--']);
  return log.ok ? log.value.split('\n') : [];
};
