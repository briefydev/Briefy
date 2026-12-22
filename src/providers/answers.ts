// **Ready is said after an answer** (outside first-run test, 2026-12-11; the owner: "Briefy assumes instead of checking,
// then says everything's fine"). A model just picked is asked one short question, the way a health check asks a model
// server (LiteLLM's `/health`: one real request, a few tokens) — the agent CLIs' own checks only read the login, and a
// stored login can end days before it says. The installed CLI is asked in print mode (`cli-answers.ts`:
// on its own login, no tools, one turn, nothing kept in its history); every other row through its sealed door (no
// tools, an ephemeral thread on Codex), else a fresh connection of its own — never the chat's session, whose thread
// would keep the question. Closed at the first word.
import { log } from '../core/log.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { spend } from '../harness/aside.js';
import { cliAnswers, cliSaid } from './cli-answers.js';
import { collectText } from './stream.js';
import type { Candidate } from './index.js';
import type { Provider } from './types.js';

/** How long the pick waits on the word (measured: 3 s on a warm plan login, 12 ms to "Not logged in"); a slower model is said so. */
const PROOF_MS = 20_000;
/** The same for an agent CLI started for the one question: Copilot's first word took 22 s (2026-12-15). */
const CLI_PROOF_MS = 60_000;
const QUESTION = 'Reply with the single word ok.';

type Seams = { readonly cli?: typeof cliAnswers; readonly said?: typeof cliSaid };
/** The installed CLI's rows are asked in its print mode, by the model they were picked on (`cli-answers.ts`). */
const onItsCli = (c: Candidate): boolean => c.id.startsWith('claude-binary:');
const cliModel = (c: Candidate): string | null => (c.model === 'default' ? null : c.model);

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
  return onItsCli(c) ? (o.cli ?? cliAnswers)(cliModel(c), ms) : streamed(c, ms);
};

/** **One question, its whole answer**, as the judge asks one (`harness/arbiter.ts`): the installed CLI in print mode, every
 *  other row through its sealed door, the one door built with no tool of any kind (`Candidate.sealed`), its calls put
 *  through `meter` (`harness/front-session.ts asideFor`) and closed after. A row with no sealed door (an ACP agent,
 *  integrated plan chat) is not asked, and says so: its other doors run the agent's own tools in the person's folder. */
export const askedOn = (c: Candidate, meter: (door: Provider) => Provider, o: Seams = {}) => async (prompt: string, maxOutputTokens: number, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS): Promise<Result<string, string>> => {
  if (c.id.startsWith('none:')) return err('no model is signed in');
  if (onItsCli(c)) return (o.said ?? cliSaid)(cliModel(c), { system: 'Answer in the form the message asks for, and nothing else.', prompt }, ms);
  if (c.sealed === null) return err(`the chat’s model (${c.id}) has no tool-free door to ask through`);
  const said = await spend(meter(c.sealed()), { model: c.model, prefix: '', messages: [{ role: 'user', content: prompt }], tools: [], maxOutputTokens, effort: 'none' }, AbortSignal.timeout(ms));
  return said.ok ? ok(said.value.text) : said;
};

/** A question put outside the conversation: `system` says how to answer, `prompt` is what is asked. */
export type Question = { readonly system: string; readonly prompt: string; readonly maxOutputTokens: number };

/** **The row's answer to one question**, on the doors its pick's check uses and never on its conversation's own: the
 *  installed CLI in print mode with no tools, else the proof's door or the sealed one. A row with neither is not asked,
 *  for its conversation's session holds tools. */
export const askedOf = async (c: Candidate, q: Question, ms: number, o: Seams = {}): Promise<Result<string, string>> => {
  if (c.id.startsWith('none:')) return err('no model is signed in');
  if (onItsCli(c)) return (o.said ?? cliSaid)(cliModel(c), q, ms);
  const door = c.proof ?? c.sealed;
  if (door === null) return err(`${c.id} has no door without tools to ask on`);
  const provider = door();
  try {
    const said = await tryCatch(() => collectText(provider, { model: c.model, prefix: '', messages: [{ role: 'user', content: `${q.system}\n\n${q.prompt}` }], tools: [], maxOutputTokens: q.maxOutputTokens, effort: 'none' }, AbortSignal.timeout(ms)));
    if (!said.ok) return err(said.error.message);
    return said.value.ok ? ok(said.value.value.text) : said.value;
  } finally {
    await provider.close().catch((cause: unknown) => { log(`${c.id}'s door did not close after a question: ${cause instanceof Error ? cause.message : String(cause)}`); });
  }
};
