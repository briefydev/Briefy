// **Ready is said after an answer** (outside first-run test, 2026-12-11; the owner: "Briefy assumes instead of checking,
// then says everything's fine"). A model just picked is asked one short question, the way a health check asks a model
// server (LiteLLM's `/health`: one real request, a few tokens) — the agent CLIs' own checks only read the login, and a
// stored login can end days before it says. The installed CLI is asked in print mode (`cli-answers.ts`:
// on its own login, no tools, one turn, nothing kept in its history); every other row through its sealed door (no
// tools, an ephemeral thread on Codex), else a fresh connection of its own — never the chat's session, whose thread
// would keep the question. Closed at the first word.
import { LATENCY } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { cliAnswers } from './cli-answers.js';
import type { Candidate } from './index.js';

/** How long the pick waits on the word (measured: 3 s on a warm plan login, 12 ms to "Not logged in"); a slower model is said so. */
const PROOF_MS = 20_000;
/** The same for an agent CLI started for the one question: Copilot's first word took 22 s (2026-12-15). */
const CLI_PROOF_MS = 60_000;
const QUESTION = 'Reply with the single word ok.';

type Seams = { readonly cli?: typeof cliAnswers };

const noAnswer = (ms: number): string => `no answer in ${String(ms)} ms`;
/** A failure as the row says it: past its cap, the cap; else the vendor's own words. */
const failed = (stop: AbortSignal, said: string): Result<number, string> => err(stop.aborted ? noAnswer(LATENCY.turnTimeoutMs) : said);

/** The row's first word, or what its vendor said, asked on a fresh connection that is closed after it. Cut only at the
 *  longest silence a chat round waits (`LATENCY.turnTimeoutMs`). */
const firstWord = async (c: Candidate, started: number): Promise<Result<number, string>> => {
  const stop = AbortSignal.timeout(LATENCY.turnTimeoutMs);
  const provider = (c.proof ?? c.sealed ?? c.open)();
  try {
    for await (const e of provider.stream({ model: c.model, prefix: '', messages: [{ role: 'user', content: QUESTION }], tools: [], maxOutputTokens: 16, effort: 'none' }, stop)) {
      if (e.type === 'error') return failed(stop, e.message);
      if (e.type === 'delta' || e.type === 'done') return ok(Date.now() - started);
    }
    return err('it ended with no answer');
  } catch (cause: unknown) {
    return failed(stop, cause instanceof Error ? cause.message : String(cause));
  } finally {
    await provider.close().catch(() => undefined);
  }
};

/** **The pick is told at `ms`; the question is not cut there.** A local server loads the model for the question, and
 *  cutting the request aborts that load: the chat's first turn, queued behind it, then loaded the model again from the
 *  start, and the row said `Request was aborted`. A word or an error after `ms` is the turn's to meet, and it says its own. */
const streamed = (c: Candidate, ms: number): Promise<Result<number, string>> => {
  let clock: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Result<number, string>>((resolve) => { clock = setTimeout(() => { resolve(err(noAnswer(ms))); }, ms).unref(); });
  return Promise.race([firstWord(c, Date.now()).finally(() => { clearTimeout(clock); }), late]);
};

/** Whether the row answers: how long its first word took, or what its vendor said. */
export const answers = (c: Candidate, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS, o: Seams = {}): Promise<Result<number, string>> => {
  // The stand-in where nothing is signed in answers with sign-in words (`offline.ts`): an answer, but no model's.
  if (c.id.startsWith('none:')) return Promise.resolve(err('no model is signed in'));
  return c.id.startsWith('claude-binary:') ? (o.cli ?? cliAnswers)(c.model === 'default' ? null : c.model, ms) : streamed(c, ms);
};
