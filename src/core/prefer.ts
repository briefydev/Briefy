// What a repo declares about itself in `.briefy.json`, and the defaults of the owner's settings (`core/setting.ts`): how
// work lands, where a new rule holds, and whether Briefy's co-author line goes in.
import { z } from 'zod';
import { limitsSchema } from './limits.js';
import { attempt } from './result.js';

/** How a branch lands: the repo's word in `.briefy.json` `merge`, or the owner's `way` setting. */
export const MERGE_WAYS = ['squash', 'merge', 'rebase'] as const;
export type MergeWay = (typeof MERGE_WAYS)[number];

/** Where a new memory the chat keeps holds while the `fresh` setting says nothing: this project. */
export const DEFAULT_FRESH = 'here';
/** What every agent is told while the `coauthor` setting is not on (`memory/compile.ts`). */
export const COAUTHOR_OFF = 'never add co-author lines';

/** The team's own file, where a repo declares its checks, its attribution and the rules it ships (`harness/checks.ts`). */
export const DECLARATION = '.briefy.json';
/** The note for a repo with no declaration: nothing blocks, and the one way to get checks is said. */
export const NONE_DECLARED = `no checks declared in ${DECLARATION}, so Briefy runs none of this project’s tests before work lands and checks only the commit and its summary; /checks ci has your agent declare them`;
/** The note for a declaration that names no check. */
export const EMPTY_DECLARED = `${DECLARATION} declares no checks`;
/** Said once in a repo, on its first finished work that no check gated. */
export const UNGATED_HERE = `no check is declared in ${DECLARATION}, so only a review, where one runs, gates work here: /checks ci has your agent write them`;

/** Where a scoped form takes changed files or their tests, shell-quoted. */
export const FILES = '{files}';
export const TESTS = '{tests}';

/** The most minutes a check may declare, a day: a compiler's own suite runs for hours, and a run that hangs still ends
 *  and gives back its lane of the machine's one check queue. Reuse is measured in hours. */
export const MINUTES_MAX = 1440;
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
   *  specs that make the check what the project approved: the files its runner loads before any test file, and the
   *  modules they import, where Briefy does not find them itself. A task that changed one is checked as it left them and
   *  with them as its landing branch has them, and the change is named to you and to the reviewer. */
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

/** **Whether a commit carries Briefy's co-author line** (`workers/coauthor.ts`) — one reading for the worker's brief, every
 *  landing and the settings. It takes both words: your `coauthor` setting, and the repo's `attribution` as it wrote it —
 *  `null` where it wrote none. Off, or unset, is none. A repo that says nothing leaves it to your setting; a repo that
 *  wrote `none`, or a word it cannot read, is none whatever you set. */
export const creditsBriefy = (toggle: 'on' | 'off' | null, attribution: string | null): boolean => toggle === 'on' && (attribution === null || attribution === 'briefy' || attribution === 'model');
