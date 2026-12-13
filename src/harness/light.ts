// Briefy's own light worker, and which tasks should have one (P16). The weight of a worker is the vendor's
// client, never Briefy: the model is in the cloud and the program that talks to it is on the laptop. The raw
// adapters (`workers/raw.ts`) are a loop inside the daemon with our own read · edit · shell tools — no process,
// no boot, no renderer. What they give up is the vendor's harness (its skills, its servers, its agentic quality)
// and, on an API path, the plan's tokens.
//
// So the trade is the person's to make: a repo that declares `policy: light` asks for it, and nothing here guesses a
// task's size from its words. Its jail has **no network at all** (`workers/jail.ts` `netFor`: a worker whose model
// calls the daemon makes gets `none`, or loopback for a `run`), so a spec that fetches or installs cannot run light and
// would fail rather than save anything. The reviewer stays the vendor's whatever this says: a review is the one leg
// whose whole value is the harness it is read with.
//
// Nothing here decides an order — `harness/assign.ts` does that, and it is the only caller that may.
import { reachesOutward } from '../core/intent.js';
import { roleOfMode } from './roles.js';

/** What the repo says about how heavy its workers may be, declared in `.briefy.json` as `policy`.
 *
 *  **Not the cost policy in `harness/assign.ts`.** That one is the daemon's, per developer, kept in
 *  `config.json`, and decides which *vendor* pays for a task. This one is the repo's, committed beside the
 *  checks contract, and decides how *heavy* a worker may be. They share the word `balanced` and nothing else,
 *  which is why they are two types with two names and never one field. */
export type RepoPolicy = 'light' | 'balanced' | 'full';

const REPO_POLICIES: readonly RepoPolicy[] = ['light', 'balanced', 'full'];

/** A repo that declares nothing gets `balanced`: the vendor's worker. `full` says the same in so many words, and
 *  `light` says prefer our own loop wherever it can run at all. */
export const DEFAULT_REPO_POLICY: RepoPolicy = 'balanced';

/** Text from the declaration narrowed to a policy we have (R9: parse, never cast). */
export const asRepoPolicy = (text: string): RepoPolicy | null => REPO_POLICIES.find((p) => p === text) ?? null;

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
export const lightFits = (a: LightAsk): boolean => a.policy === 'light' && roleOfMode(a.mode) !== 'reviewer' && !needsOutward(a.spec, a.mode);

/** What the row's reason says of a light placement: the repo asked for it, and the task reaches nothing outward. */
export const LIGHT_NOTE = 'light: the repo asks for policy light, nothing outward';

/** What the vendor's worker is told when it takes the task over from the light one. The spec it is given is the
 *  same spec — the two workers are asked for the same thing — and this rides beside it as the handoff: the
 *  checks that refused the first report, so the second worker does not spend a leg rediscovering them. The
 *  worktree is the task's own and the lighter worker's commits are still on its branch, which is why this says
 *  so rather than letting a worker assume it is starting from the base commit. */
export const afterLight = (refusal: string): string =>
  `A lighter worker ran this task first and the verifier would not take its report (${refusal}). The task below is unchanged, and so is this worktree — whatever that worker committed to the branch is still here. Finish the work and get those checks to pass before you report.`;
