// Tiers by mode (pain 6): a review gets the strong tier, everything else the default. This decides *reasoning
// effort* and nothing else — the model itself is the role table's, and only the role table's (harness/roles.ts).
// It used to name a model here too, which the table never saw, so a review whose model fell out on a fallback
// path silently ran on the strongest tier with nothing on screen saying so.
// Vendor aliases live here, in the workers boundary, as dated facts (R23), never as rules elsewhere.
import type { Mode } from '../core/intent.js';
import { bareModel, lineOf } from '../providers/models.js';
import { priceOf } from '../providers/prices.js';

export type Tier = 'default' | 'strong';

export const tierFor = (mode: Mode): Tier => (mode === 'review' ? 'strong' : 'default');

/** Codex reasoning effort per tier (verified 2026-08-26). */
export const CODEX_EFFORT: Readonly<Record<Tier, 'medium' | 'high'>> = { default: 'medium', strong: 'high' };

/** The models a Claude plan sign-in can put on a worker, in the order a reviewer tries them (the ids the session
 *  provider names, verified 2026-08-30; whether the CLI accepts each as `--model` is E17's to assert, on demand):
 *  the strong tier first, then the one every plan carries, then the largest (a plan may not carry it), then the
 *  small one. Dated (R23). Opus 5.5 leads from 2026-09-25: the plan's own default resolves to it
 *  (`supportedModels()` on CLI 2.1.282), it writes 30% faster and costs less than Opus 5, and it is what a
 *  reviewer of an Opus 5 writer now differs on. Each name is a slot — the newest of its line the login lists, the
 *  next newest for a line's second slot (`catalog.ts newestOf`, task row 63) — and the names themselves only until
 *  the login has answered. The login's catalog adds whatever else it serves behind these. */
export const CLAUDE_CODE_MODELS: readonly string[] = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5', 'claude-haiku-4-5'];

const MILLION = 1_000_000;
/** The window the vendor's own SDK reported per served model on 2026-09-02 (R23; plan.md 25.17 — the gauge read
 *  100% on a 1M-window worker while the adapter assumed 200k): the current family serves a million. A terminal
 *  worker gets no such report, so the fact is dated here; null leaves the capability's default. */
const MILLION_WINDOW = /-(opus|sonnet|fable)-5(-|$)/u;
/** A name that says its window: `…[1m]` is the million-token variant, whatever the model's own default. */
const SAYS_MILLION = /\[1m\]$/iu;
/** The generation the dated reading speaks for: an older model keeps the adapter's default — the plan's window for it
 *  was never read, and the API's (the fetched list's 1M for every 4.x) is not the plan's word (task row 63 review). */
const DATED_GENERATION = 500;
/** The window a name says, then the dated reading, then — for a model newer than the dated reading's generation, a
 *  vendor's next family — the window the fetched price list names (task row 63), not typed here. */
export const claudeCodeWindow = (model: string): number | null => {
  if (SAYS_MILLION.test(model) || MILLION_WINDOW.test(model)) return MILLION;
  return lineOf(model).version >= DATED_GENERATION ? (priceOf(bareModel(model))?.context ?? null) : null;
};

/** The Codex model the front's own candidate list names (verified 2026-09-02, R23) — a slot, the newest of its line the
 *  login lists (task row 63); the login's default is added beside it at boot from `auth.codexModel`, so a family with
 *  two models can review itself on the other one. */
export const CODEX_MODELS: readonly string[] = ['gpt-5.6-luna'];
