// Briefy's own light worker, and which tasks should have one (P16). The weight of a worker is the vendor's
// client, never Briefy: the model is in the cloud and the program that talks to it is on the laptop. The raw
// adapters (`workers/raw.ts`) are a loop inside the daemon with our own read · edit · shell tools — no process,
// no boot, no renderer. What they give up is the vendor's harness (its skills, its servers, its agentic quality)
// and, on an API path, the plan's tokens.
//
// So the trade is worth making exactly where the harness buys least: a spec that names the few files it touches
// and asks for nothing outside this machine. The second half is not taste — a light worker's jail has **no
// network at all** (`workers/jail.ts` `netFor`: a worker whose model calls the daemon makes gets `none`, or
// loopback for a `run`), so a spec that fetches or installs cannot run light and would fail rather than save
// anything. The reviewer stays the vendor's whatever this says: a review is the one leg whose whole value is
// the harness it is read with.
//
// Nothing here decides an order — `harness/assign.ts` does that, and it is the only caller that may.
import { reachesOutward } from '../core/intent.js';
import { plural } from '../core/words.js';
import { roleOfMode } from './roles.js';

/** What the repo says about how heavy its workers may be, declared in `.briefy.json` as `policy`.
 *
 *  **Not the cost policy in `harness/assign.ts`.** That one is the daemon's, per developer, kept in
 *  `config.json`, and decides which *vendor* pays for a task. This one is the repo's, committed beside the
 *  checks contract, and decides how *heavy* a worker may be. They share the word `balanced` and nothing else,
 *  which is why they are two types with two names and never one field. */
export type RepoPolicy = 'light' | 'balanced' | 'full';

const REPO_POLICIES: readonly RepoPolicy[] = ['light', 'balanced', 'full'];

/** A repo that declares nothing gets `balanced`: light where the spec fits it, the vendor's worker everywhere
 *  else. `full` is the way back — never a light worker here — and `light` says prefer our own loop wherever it
 *  can run at all. */
export const DEFAULT_REPO_POLICY: RepoPolicy = 'balanced';

/** Text from the declaration narrowed to a policy we have (R9: parse, never cast). */
export const asRepoPolicy = (text: string): RepoPolicy | null => REPO_POLICIES.find((p) => p === text) ?? null;

/** How many files a spec may scope and still be small enough for the light worker under `balanced`. Three is
 *  the item's own number: past it the task is not "small and well-specified" any more, it is a change whose
 *  shape nobody has established yet, and that is what the vendor's harness is for. */
const LIGHT_MAX_FILES = 3;

/** The endings a token must have before it counts as a file the spec named. A closed list, because the open
 *  form ("anything with a dot in it") counts `e.g.` and every version number as a path. */
const EXTENSIONS: ReadonlySet<string> = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'yml', 'yaml', 'toml', 'sql', 'css', 'scss',
  'html', 'txt', 'lock', 'ini', 'cfg',
]);

/** A word that could be a path: letters, digits, dots, dashes and slashes, and nothing else. Punctuation ends
 *  it, so a sentence's full stop is not part of the name it follows. */
const TOKEN = /[\w.\-/]+/gu;
/** Trailing dots and slashes belong to the sentence, not to the file: "edit src/x.ts." names `src/x.ts`. Matched from
 *  the first of them: tried from each, a word of 20k cost the square of it (row 41). */
const TRAILING = /(?<![./])[./]+$/u;

/** The files a spec names, each once. This is the whole of what "scope" means here: the spec's own words, never
 *  a guess at what the change will touch — a worker that has not started has touched nothing, and the number
 *  the placement is allowed to use is the number the developer wrote down. */
export const scopedFiles = (spec: string): readonly string[] => {
  const out = new Set<string>();
  for (const [token] of spec.matchAll(TOKEN)) {
    const name = token.replace(TRAILING, '');
    const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
    if (name.includes('.') && EXTENSIONS.has(ext)) out.add(name);
  }
  return [...out];
};

/** Verbs that ask for the network without naming a page. The intent compiler already owns the other half —
 *  a URL, a host, a browser (`core/intent.ts` `reachesOutward`), which is the reading that files a browse task
 *  — and this adds only what that one has no reason to know about. */
const NETWORK = /\b(curl|wget|download|upload|publish|deploy|scrape|crawl|webhook|npm (i|install|ci|publish)|yarn add|pnpm add|pip install|brew install|go get|cargo add|git (push|pull|clone|fetch))\b/iu;

/** Does this task need anything beyond the machine? A browse task by definition; anything naming a page or a
 *  host; anything asking for the network in words. A light worker's jail denies all three. */
export const needsOutward = (spec: string, mode: string): boolean => mode === 'browse' || reachesOutward(spec) || NETWORK.test(spec);

export type LightAsk = { readonly spec: string; readonly mode: string; readonly policy: RepoPolicy };

/** Whether Briefy's own worker should take this task at all. The order — which raw adapter, and whether one is
 *  signed in and has quota left — is `assign.ts`'s answer, not this one's. */
export const lightFits = (a: LightAsk): boolean => {
  if (a.policy === 'full' || roleOfMode(a.mode) === 'reviewer' || needsOutward(a.spec, a.mode)) return false;
  const files = scopedFiles(a.spec).length;
  return a.policy === 'light' || (files > 0 && files <= LIGHT_MAX_FILES);
};

/** What the row's reason says about the scope it measured: the number it counted, never an adjective (R23). */
export const scopeNote = (spec: string): string => `${plural(scopedFiles(spec).length, 'file')} scoped, nothing outward`;

/** What the vendor's worker is told when it takes the task over from the light one. The spec it is given is the
 *  same spec — the two workers are asked for the same thing — and this rides beside it as the handoff: the
 *  checks that refused the first report, so the second worker does not spend a leg rediscovering them. The
 *  worktree is the task's own and the lighter worker's commits are still on its branch, which is why this says
 *  so rather than letting a worker assume it is starting from the base commit. */
export const afterLight = (refusal: string): string =>
  `A lighter worker ran this task first and the verifier would not take its report (${refusal}). The task below is unchanged, and so is this worktree — whatever that worker committed to the branch is still here. Finish the work and get those checks to pass before you report.`;
