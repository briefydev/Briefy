// What a rule asks Briefy to *be*, rather than what it refuses (task row 93; the owner, 2026-10-07: "think from different
// developers using briefy as per their needs"). Four preferences a developer states once, in their own words, the way
// every other rule is stated — in the chat, from the phone, in a script's `briefy say`, in a repo's `.briefy.json`:
//
//  · `never add co-author lines` — the commits Briefy's agents make carry no co-author trailer, which is also how it is
//    with no rule at all (task row 97); `allow co-author lines` lets each agent's CLI add its own;
//  · `always merge into dev` — Briefy lands work on dev, and opens its pull requests against dev;
//  · `always squash merges` · `always rebase merges` · `always use merge commits` — how that work lands;
//  · `new rules apply to every project` — where a rule said with no place holds (`words.ts whereSaid`); with no rule it
//    stays in the project it is said in (task row 97).
//
// The words are read here, once, by code (R7): the curator keeps the rule, `memory/preferences.ts` reads the rules a repo
// sees, and the merge, the pull request, the judge and the settings dialog each ask that one reading.
import { z } from 'zod';
import { limitsSchema } from './limits.js';
import { attempt } from './result.js';
import { whereSaid } from './words.js';

/** How a branch lands: the repo's word in `.briefy.json` `merge`, or a developer's rule. */
export const MERGE_WAYS = ['squash', 'merge', 'rebase'] as const;
export type MergeWay = (typeof MERGE_WAYS)[number];

/** Where a rule said with no place holds while no rule says (the owner, 2026-10-08: "make \"this project\" by default"). */
export const DEFAULT_FRESH = 'here';
/** The co-author line's two rules, as the settings dialog says them and as the default is held (`memory/preferences.ts`). */
export const COAUTHOR_OFF = 'never add co-author lines';
export const COAUTHOR_ON = 'allow co-author lines';

/** The team's own file, where a repo declares its checks, its attribution and the rules it ships (`harness/checks.ts`). */
export const DECLARATION = '.briefy.json';

/** Where a scoped form takes changed files or their tests, shell-quoted. */
export const FILES = '{files}';
export const TESTS = '{tests}';

/** Minutes allowed for a declared check; reuse is measured in hours. */
export const MINUTES_MAX = 60;
export const REUSE_HOURS_MAX = 168;
/** A span a measure must fall in, both ends counted: `[2.5, 3.5]`. */
const spanSchema = z.tuple([z.number().min(0), z.number().min(0)]).refine(([from, to]) => from <= to, { error: 'a span runs from its smaller number to its larger' });
/** A count a measure must be, or the span it must fall in: `12`, `[8, 12]`. */
const countSchema = z.union([z.number().int().min(0), spanSchema]).optional();
/** **What a kept file is declared to be** (`harness/kept-facts.ts`). Briefy measures the file itself, and a measure
 *  outside its declaration turns the check red in the file's own numbers. A video's: its length in `seconds`, its
 *  picture's `width` and `height`, and whether it carries `sound`. A workbook's: its `sheets`, its `formulas`, and
 *  the cells that hold an error (`errors`: 0 for a model that must hold none). A deck's `slides`. A PDF's `pages`.
 *  A key it does not name is refused, where the rest of the declaration drops one: `secs` for `seconds` would
 *  otherwise declare nothing and hold nothing. */
const keepSchema = z.strictObject({
  file: z.string().min(1), seconds: spanSchema.optional(), width: z.number().int().min(1).optional(), height: z.number().int().min(1).optional(), sound: z.boolean().optional(),
  sheets: countSchema, formulas: countSchema, errors: countSchema, slides: countSchema, pages: countSchema,
});
export type DeclaredKeep = z.infer<typeof keepSchema>;
const checkSchema = z.object({
  name: z.string().min(1),
  run: z.string().min(1),
  full: z.string().min(1).optional(),
  minutes: z.number().int().min(1).max(MINUTES_MAX).optional(),
  reuse: z.union([z.literal(false), z.number().int().min(1).max(REUSE_HOURS_MAX)]).optional(),
  scoped: z.string().min(1).refine((s) => s.includes(FILES) || s.includes(TESTS), { error: `a scoped form needs ${FILES} or ${TESTS} where the changed files go` }).optional(),
  wider: z.string().min(1).refine((s) => s.includes(FILES), { error: `a wider form needs ${FILES} where the changed files go` }).optional(),
  of: z.array(z.string().min(1)).min(1).optional(),
  /** The repo-relative globs (`*` inside a folder, `**` across them) of every file the check's result depends on — the
   *  sources it reads, the config and scripts it runs. A task that changed none of them runs no such check; absent, the
   *  check covers every file, so only a task that changed nothing skips it (`harness/checks.ts covered`). `of` is another
   *  thing: it filters the paths a scoped form is handed, and cannot say a config or a deleted file is read by the check. */
  covers: z.array(z.string().min(1)).min(1).optional(),
  /** **The check's own files** (`workers/check-files.ts`): globs, as `covers` writes them, of the scripts, config and
   *  specs that make the check what the project approved. A task that changed one is checked with them as its landing
   *  branch has them, and the change is named to you and to the reviewer. */
  own: z.array(z.string().min(1)).min(1).optional(),
  select: z.string().min(1).refine((s) => s.includes(FILES), { error: `a selection needs ${FILES} where the changed files go` }).optional(),
  /** **The files this check makes, kept** (`harness/kept.ts`): paths in the checkout a green run must leave there — a
   *  rendered video, a built workbook, a deck. Briefy copies each into its own store under the SHA-256 of its bytes and
   *  says them on the verdict; a file the run did not make turns the check red. Such a check runs whole. An entry is
   *  the path alone, or the path with what the file is declared to be (`keepSchema`). */
  keeps: z.array(z.union([z.string().min(1), keepSchema])).min(1).optional(),
}).refine((c) => c.keeps === undefined || (c.scoped === undefined && c.wider === undefined && c.select === undefined), { error: 'a check that keeps files runs whole: it takes no scoped, wider or select form' });
/** Durable verdict locations, kept apart from commands. */
const slowCheckSchema = z.object({ name: z.string().trim().min(1), verdict: z.string().trim().min(1) });
/** **The packs this repo's work needs** (`workers/packs.ts`): by name, folders of know-how Briefy ships and hands to
 *  every worker it starts here. A name it does not ship is said and left out. */
const packsSchema = z.array(z.string().min(1)).optional();
const declarationSchema = z.object({ checks: z.array(checkSchema), packs: packsSchema, slowChecks: z.array(slowCheckSchema).optional(), policy: z.string().optional(), ask: z.array(z.string()).optional(), limits: limitsSchema.optional(), merge: z.string().optional(), attribution: z.string().optional(), identity: z.string().optional() });

export type DeclaredCheck = z.infer<typeof checkSchema>;
export type DeclaredSlowCheck = z.infer<typeof slowCheckSchema>;
export type Declaration = z.infer<typeof declarationSchema>;

const parsedJson = (text: string): unknown => { const parsed = attempt((): unknown => JSON.parse(text)); return parsed.ok ? parsed.value : null; };

/** A declaration's text, parsed — or null where it does not read. A key the schema does not name is dropped, so an
 *  old file's `"loop": "lean"` reads as before and changes nothing. */
export const declarationOf = (text: string): Declaration | null => {
  const decl = declarationSchema.safeParse(parsedJson(text));
  return decl.success ? decl.data : null;
};

/** Whether a declaration still names the removed `loop` key. The lean loop is gone (the owner, 2026-11-12: "the new
 *  architecture doesnt have lean mode"); `briefy doctor` says so once rather than the file failing to read. */
export const namesRemovedLoop = (text: string): boolean => { const value = parsedJson(text); return typeof value === 'object' && value !== null && 'loop' in value; };

/** **Whether a commit carries Briefy's co-author line** (`workers/coauthor.ts`) — one reading for the worker's brief, every landing and the
 *  settings, so none of them weighs the two settings its own way. It takes both words: your rule in force on the line
 *  (`memory/preferences.ts`, where the team's `never` already outranks your `allow`), and the repo's `attribution` as
 *  it wrote it — `null` where it wrote none. Off, or no rule at all, is none (task row 97). A repo that says nothing
 *  leaves it to your rule: `allow co-author lines` is the ask, and Briefy's line joins the CLI's own (the review of task
 *  #269: requiring `briefy` too left the toggle doing nothing in every repo that declares no attribution, this one
 *  among them). A repo that wrote `none` said no line of Briefy's goes in its commits (task row 107: they rode an
 *  open-source fix upstream), and a word it cannot read is no ask either: both are none, whatever you allow. The cost:
 *  a repo that wants none of Briefy's lines has to say so; the gain: your one toggle is the whole switch everywhere else. */
export const creditsBriefy = (toggle: 'on' | 'off' | null, attribution: string | null): boolean => toggle === 'on' && (attribution === null || attribution === 'briefy' || attribution === 'model');

export type Preference =
  | { readonly kind: 'coauthor'; readonly allow: boolean }
  | { readonly kind: 'into'; readonly branch: string }
  | { readonly kind: 'way'; readonly way: MergeWay }
  | { readonly kind: 'fresh'; readonly where: 'here' | 'everywhere' };

/** The openers that make a line a rule — `never …`, `always …`, `rule: …`, the `#` sigil — read past where it holds. One
 *  reading for the kind a kept line takes (`memory/keep.ts kindOf`) and for the hint under the composer. */
export const RULE_OPENS = /^(#|always|never|dont|don't|do not|rule:|make it a)/iu;

/** A co-author line, however it is spelled: `co-author`, `coauthor`, the trailer itself, `co-authored by` — never a file
 *  of that name: "never touch co-author.md" is a path rule, not this. */
const COAUTHOR = /\bco-?author(?:ed)?(?:[\s-]*by)?\b(?![./\w])/iu;
/** The co-author trailer as a commit message opens it, whichever case it is written in (the judge matches without case):
 *  what the judge refuses where a rule turned the line off. */
export const COAUTHOR_TRAILER = 'co-authored';
const LEAD = String.raw`^(?:#\s*|rule:\s*)?`;
const NO = new RegExp(String.raw`${LEAD}(?:never|no|don['’]?t|do\s+not|stop)\b`, 'iu');
const BRANCH = String.raw`([\w./-]+)`;
const INTO = new RegExp(String.raw`${LEAD}always\s+(?:merge|land)\s+(?:(?:work|tasks?|branches|everything|it)\s+)?(?:in)?to\s+${BRANCH}$`, 'iu');
const LAND_ON = new RegExp(String.raw`${LEAD}always\s+land\s+(?:(?:work|tasks?|it)\s+)?on\s+${BRANCH}$`, 'iu');
const WAY = new RegExp(String.raw`${LEAD}always\s+(squash|rebase)(?:\s+(?:merges?|when\s+merging|on\s+merge|branches))?$`, 'iu');
/** `allow co-author lines`, `co-author lines are fine`: the line back on, where it is off with no rule (task row 97). */
const ALLOW_COAUTHOR = new RegExp(String.raw`${LEAD}(?:(?:allow|always\s+add)\s+co-?author\s+lines?|co-?author\s+lines?\s+are\s+(?:fine|ok|okay|allowed))$`, 'iu');
const MERGE_COMMITS = new RegExp(String.raw`${LEAD}always\s+(?:use\s+)?merge\s+commits$`, 'iu');
const FRESH = new RegExp(String.raw`${LEAD}new\s+rules\s+(?:apply|hold|go)\s+(?:to|in)\s+(this\s+(?:project|repo)|every\s+project|all\s+(?:my\s+)?projects|everywhere)$`, 'iu');

/** Whether a rule speaks of the co-author line at all — what the judge matches it on (`memory/rules.ts matchersOf`). */
export const namesCoAuthor = (text: string): boolean => COAUTHOR.test(text);

const freshOf = (raw: string): Preference | null => {
  const where = FRESH.exec(raw)?.[1];
  return where === undefined ? null : { kind: 'fresh', where: /^this/iu.test(where) ? 'here' : 'everywhere' };
};

const branchOf = (line: string): string | null => INTO.exec(line)?.[1] ?? LAND_ON.exec(line)?.[1] ?? null;

const wayOf = (line: string): MergeWay | null => {
  const way = WAY.exec(line)?.[1]?.toLowerCase();
  if (way === 'squash' || way === 'rebase') return way;
  return MERGE_COMMITS.test(line) ? 'merge' : null;
};

/** The preference a line states, or null for every other line. The default scope is read off the whole line — its own
 *  words are a place — and the rest past where it holds, so "always merge into dev in this project" is the merge. */
export const preferenceOf = (text: string): Preference | null => {
  const raw = text.trim().replace(/[.!]$/u, '');
  const fresh = freshOf(raw);
  if (fresh !== null) return fresh;
  const line = whereSaid(raw).line;
  if (NO.test(line) && COAUTHOR.test(line)) return { kind: 'coauthor', allow: false };
  if (ALLOW_COAUTHOR.test(line)) return { kind: 'coauthor', allow: true };
  const branch = branchOf(line);
  if (branch !== null) return { kind: 'into', branch };
  const way = wayOf(line);
  return way === null ? null : { kind: 'way', way };
};

/** Whether two rules state the same preference — either way: the newer of them is your word on it (task row 97). */
export const samePreference = (a: string, b: string): boolean => {
  const kind = preferenceOf(a)?.kind;
  return kind !== undefined && kind === preferenceOf(b)?.kind;
};
