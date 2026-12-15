// **Ready is said after an answer** (outside first-run test, 2026-12-11; the owner: "Briefy assumes instead of checking,
// then says everything's fine"). A model just picked is asked one short question, the way a health check asks a model
// server (LiteLLM's `/health`: one real request, a few tokens) — the agent CLIs' own checks only read the login, and a
// stored login can end days before it says. The installed CLI is asked through the judge's door (`cli-judge.ts`: print
// mode on its own login, no tools, one turn, nothing kept in its history); every other row through its sealed door (no
// tools, an ephemeral thread on Codex), else a fresh connection of its own — never the chat's session, whose thread
// would keep the question. Closed at the first word.
import { err, ok, type Result } from '../core/result.js';
import { cliAnswers } from './cli-judge.js';
import type { Candidate } from './index.js';

/** How long the pick waits on the word (measured: 3 s on a warm plan login, 12 ms to "Not logged in"); a slower model is said so. */
const PROOF_MS = 20_000;
/** The same for an agent CLI started for the one question: Copilot's first word took 22 s (2026-12-15). */
const CLI_PROOF_MS = 60_000;
const QUESTION = 'Reply with the single word ok.';

type Seams = { readonly cli?: typeof cliAnswers };

const streamed = async (c: Candidate, ms: number): Promise<Result<number, string>> => {
  const started = Date.now();
  const stop = AbortSignal.timeout(ms);
  const provider = (c.proof ?? c.sealed ?? c.open)();
  try {
    for await (const e of provider.stream({ model: c.model, prefix: '', messages: [{ role: 'user', content: QUESTION }], tools: [], maxOutputTokens: 16, effort: 'none' }, stop)) {
      if (e.type === 'error') return err(e.message);
      if (e.type === 'delta' || e.type === 'done') return ok(Date.now() - started);
    }
    return err('it ended with no answer');
  } catch (cause: unknown) {
    return err(stop.aborted ? `no answer in ${String(ms)} ms` : cause instanceof Error ? cause.message : String(cause));
  } finally {
    await provider.close().catch(() => undefined);
  }
};

/** Whether the row answers: how long its first word took, or what its vendor said. */
export const answers = (c: Candidate, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS, o: Seams = {}): Promise<Result<number, string>> => {
  // The stand-in where nothing is signed in answers with sign-in words (`offline.ts`): an answer, but no model's.
  if (c.id.startsWith('none:')) return Promise.resolve(err('no model is signed in'));
  return c.id.startsWith('claude-binary:') ? (o.cli ?? cliAnswers)(c.model === 'default' ? null : c.model, ms) : streamed(c, ms);
};
