// **What a PR's film shows, whatever the language** (the owner, 2026-09-26: "the feature which it worked, if it needs
// to show ui it should show … in whatever language it is"). A walk told only the task's line guessed the words of
// screens it had never seen — "expected text Save profile" — and two PRs of proof run 12 had no video; one that had a
// video reached the Orders page and never clicked a tab. So the walk is told what to show — the task's own Accept
// lines about what a screen does — and the words the change itself puts on a screen, read off its diff as the text in
// quotes and between tags: the one shape a React page, a Vue or Svelte template, plain HTML and a Rust, Go or Python
// program all share, with nothing parsed per framework.
import { parseSpec } from './spec.js';

/** What the walk is told to show; the text the change puts on a screen, which it may expect; and the names it gives
 *  controls — an `aria-label`, a placeholder, a title — which it may click or type into by, never expect as text:
 *  proof run 14's shell walk expected "Expand sidebar", a screen reader's name, as words on the page. */
export type Demo = { readonly shows: readonly string[]; readonly text: readonly string[]; readonly labels: readonly string[] };

/** An Accept line about the work's process, not about what a screen does: its commit, branch, tests, types, docs. */
const PROCESS = /\b(?:commit(?:s|ted)?|branch|tests?|suite|lint|typecheck|type-check|typed|compiles?|readme|docs?|documentation)\b/iu;
const TASK_DONE = /^this task is done$/iu;
/** Enough to walk in one film. */
const SHOWS = 4;

/** The behaviours a film should show: the brief's own Accept lines that a screen can show, in the order written. */
export const showsOf = (brief: string): readonly string[] =>
  (parseSpec(brief)?.acceptance ?? [])
    .filter((a) => !TASK_DONE.test(a.when.trim()) && !PROCESS.test(`${a.when} ${a.shall}`))
    .slice(0, SHOWS)
    .map((a) => `when ${a.when}, it should ${a.shall}`);

/** A string in quotes — "…", '…' or `…` — and the text between two tags, on one added line. */
const QUOTED = /(["'`])((?:\\.|(?!\1)[^\\\n]){2,80})\1/gu;
// A letter is looked for once, then the text is read to the tag (row 41): as two runs around it, a long text between
// tags cost the square of it. The same text.
const BETWEEN_TAGS = />(?=[^<>{}\n]*\p{L})([^<>{}\n]*)</gu;
/** What a string fills in at run time — `${n}`, `{name}`, `%s` — said as an ellipsis, never guessed. A group is read
 *  from the first `{` since the last `}`, the one a search from every `{` found, in one pass (task row 120). */
const FILLED = /\$\{(?<!\{[^}]*?\{)[^}]*\}|\{(?<!\{[^}]*?\{)[^}]*\}|%[-+ #0-9.]*[a-zA-Z]/gu;
/** A line that names code, not a screen: an import in any of the languages a film runs. What comes before a `require`
 *  starts past the indent, never inside it (row 41): a line of blanks was read again from each of them. */
const CODE_LINE = /^\s*(?:import\b|export\s+\*|from\s+\S+\s+import\b|use\s+[\w:]+|#include\b|package\s+\w|(?:\S.*)?\brequire\s*\()/u;
/** A word of a class list, a key or a path: no spaces, and a `-`, `:` or `/` in it — `mt-md`, `dark:text-muted`. */
const MACHINE_WORD = /^[\w:[\]/.#%!-]+$/u;
const MACHINE_MARK = /[-:/[\]]/u;
/** A class token a theme names in camel case, `text-textMuted-light`: a person's `Sign-in` has no hump. */
const HUMP = /\p{Ll}\p{Lu}/u;
/** At least one in this many of a class list's words is marked. */
const MARKED_SHARE = 2;
/** Enough words to name every control a film touches; past this they are noise in the goal. */
const WORDS = 24;
/** An attribute read as a control's name, never as the page's text. */
const LABELLED = /\b(?:aria-label|title|placeholder|alt)\s*=/u;

/** A person reads it: letters, no address, not a class list or a key, and a capital or a space — `pending` alone is
 *  a value in code as often as a word on a screen, and `Pending` is the tab. */
const readable = (s: string): boolean => {
  if (!/\p{L}/u.test(s) || s.includes('://')) return false;
  // A class list is code's words — lower case or camel-humped — at least half of them marked: `flex flex-col gap-xs`.
  const words = s.split(' ');
  const marked = words.filter((w) => MACHINE_MARK.test(w)).length;
  if (marked > 0 && marked * MARKED_SHARE >= words.length && words.every((w) => MACHINE_WORD.test(w) && (w === w.toLowerCase() || HUMP.test(w)))) return false;
  return /\p{Lu}/u.test(s) || s.includes(' ');
};

const cleaned = (found: readonly string[]): readonly string[] => [...new Set(found.map((s) => s.replace(FILLED, '…').replace(/\s+/gu, ' ').trim()).filter(readable))];

/** The words the change puts on a screen, on every line it added in a file `counts` keeps — what the app runs, never
 *  its tests or docs: the text between tags and in quotes, and — on a line that names a control — the names it gives. */
export const shownWords = (diff: string, counts: (path: string) => boolean): Pick<Demo, 'text' | 'labels'> => {
  let path = '';
  const text: string[] = [];
  const labels: string[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) path = line.slice('+++ '.length).replace(/^b\//u, '');
    else if (line.startsWith('+') && counts(path) && !CODE_LINE.test(line.slice(1))) {
      const added = line.slice(1);
      text.push(...[...added.matchAll(BETWEEN_TAGS)].map((m) => m[1] ?? ''));
      (LABELLED.test(added) ? labels : text).push(...[...added.matchAll(QUOTED)].map((m) => m[2] ?? ''));
    }
  }
  const seen = cleaned(text);
  return { text: seen.slice(0, WORDS), labels: cleaned(labels).filter((l) => !seen.includes(l)).slice(0, WORDS) };
};

const quoted = (words: readonly string[]): string => words.map((w) => `"${w}"`).join(', ');

/** The demo, said to the walk: what to show, as far as the page lets it — a walk held to every line showed none of
 *  them (proof run 14) — the text it may expect, and the names it may click or type by, so it names none it made up. */
export const demoWords = (d: Demo): string =>
  [
    d.shows.length === 0 ? '' : ` Show these one after another, as far as the page lets you: ${d.shows.join('; ')}.`,
    d.text.length === 0 ? '' : ` Text the change puts on the screen: ${quoted(d.text)}.`,
    d.labels.length === 0 ? '' : ` Names it gives its controls, to click or type into by — never text to expect: ${quoted(d.labels)}.`,
    d.text.length + d.labels.length === 0 ? '' : ' Name only these and what you can see, never a word you guessed.',
  ].join('');
