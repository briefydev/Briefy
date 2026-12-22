// **Ready is said after an answer** (outside first-run test, 2026-12-11; the owner: "Briefy assumes instead of checking,
// then says everything's fine"). A model just picked is asked one short question, the way a health check asks a model
// server (LiteLLM's `/health`: one real request, a few tokens) — the agent CLIs' own checks only read the login, and a
// stored login can end days before it says. The installed CLI is asked in print mode (`cli-answers.ts`:
// on its own login, no tools, one turn, nothing kept in its history); every other row through its sealed door (no
// tools, an ephemeral thread on Codex), else a fresh connection of its own — never the chat's session, whose thread
// would keep the question. Closed at the first word.
import { LATENCY } from '../core/budgets.js';
import { log } from '../core/log.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { spend } from '../harness/aside.js';
import { cliAnswers, cliSaid } from './cli-answers.js';
import { collectText } from './stream.js';
import type { Candidate } from './index.js';
import { modelTurn, WAITS_FOR_MODEL, type ModelTurn } from './model-turns.js';
import type { Provider } from './types.js';

/** How long the pick waits on the word (measured: 3 s on a warm plan login, 12 ms to "Not logged in"); a slower model is said so. */
const PROOF_MS = 20_000;
/** The same for an agent CLI started for the one question: Copilot's first word took 22 s (2026-12-15). */
const CLI_PROOF_MS = 60_000;
const QUESTION = 'Reply with the single word ok.';

/** `late`: told, after the model's name, what came once the pick had been told the row had not answered yet — its word or
 *  what its vendor said. */
type Seams = { readonly cli?: typeof cliAnswers; readonly said?: typeof cliSaid; readonly late?: (said: string) => void };
/** The installed CLI's rows are asked in its print mode, by the model they were picked on (`cli-answers.ts`). */
const onItsCli = (c: Candidate): boolean => c.id.startsWith('claude-binary:');
const cliModel = (c: Candidate): string | null => (c.model === 'default' ? null : c.model);

const noAnswer = (ms: number): string => `no answer in ${String(ms)} ms`;
const SECOND_MS = 1000;
const seconds = (ms: number): string => `${String(Math.ceil(ms / SECOND_MS))} s`;
/** What the pick is told at its clock while the question runs on, and what it is told when the answer comes. */
const notYet = (ms: number): string => `no answer yet in ${seconds(ms)}; it is still asked, and its answer is said when it comes`;
const cameLate = (r: Result<number, string>): string => (r.ok ? `answered, after ${seconds(r.value)}` : `did not answer: ${r.error}`);
/** A failure as the row says it: past its cap, the cap; else the vendor's own words. */
const failed = (stop: AbortSignal, said: string): Result<number, string> => err(stop.aborted ? noAnswer(LATENCY.turnTimeoutMs) : said);

/** The row's first word, or what its vendor said, asked on `provider`, a fresh connection. Cut only at the longest
 *  silence a chat round waits (`LATENCY.turnTimeoutMs`). */
const firstWord = async (provider: Provider, model: string, started: number): Promise<Result<number, string>> => {
  const stop = AbortSignal.timeout(LATENCY.turnTimeoutMs);
  try {
    for await (const e of provider.stream({ model, prefix: '', messages: [{ role: 'user', content: QUESTION }], tools: [], maxOutputTokens: 16, effort: 'none' }, stop)) {
      if (e.type === 'error') return failed(stop, e.message);
      if (e.type === 'delta' || e.type === 'done') return ok(Date.now() - started);
    }
    return err('it ended with no answer');
  } catch (cause: unknown) {
    return failed(stop, cause instanceof Error ? cause.message : String(cause));
  }
};

/** What the pick is told at once where another conversation holds the local model: the question waits its turn. */
const WAITS_TURN = `${WAITS_FOR_MODEL}; the question is asked in its turn, and its answer is said when it comes`;

/** The question in its turn on the model (`model-turns.ts`), on a connection closed after it; its clock starts once
 *  it is sent. */
const asked = (c: Candidate, turn: ModelTurn, provider: Provider): Promise<Result<number, string>> =>
  turn.taken.then(async (giveBack) => {
    try { return await firstWord(provider, c.model, Date.now()); }
    finally { giveBack(); await provider.close().catch(() => undefined); }
  });

/** **The pick is told at `ms`; the question is not cut there.** A local server loads the model for the question, and
 *  cutting the request aborts that load: the chat's first turn, queued behind it, then loaded the model again from the
 *  start, and the row said `Request was aborted`. A word or an error after `ms` goes to `late`, so the pick's line is
 *  said again rather than left saying the model never answered. */
const streamed = (c: Candidate, ms: number, late?: Seams['late']): Promise<Result<number, string>> => {
  const provider = (c.proof ?? c.sealed ?? c.open)();
  const turn = modelTurn(provider, c.model);
  let clock: ReturnType<typeof setTimeout> | undefined, told = false;
  const word = asked(c, turn, provider).finally(() => { clearTimeout(clock); });
  const timed = new Promise<Result<number, string>>((resolve) => {
    const tell = (line: string): void => { told = true; resolve(err(line)); };
    if (turn.busy) tell(WAITS_TURN);
    else clock = setTimeout(() => { tell(notYet(ms)); }, ms).unref();
  });
  void word.then((r) => { if (told) late?.(cameLate(r)); });
  return Promise.race([word, timed]);
};

/** Whether the row answers: how long its first word took, or what its vendor said. */
export const answers = (c: Candidate, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS, o: Seams = {}): Promise<Result<number, string>> => {
  // The stand-in where nothing is signed in answers with sign-in words (`offline.ts`): an answer, but no model's.
  if (c.id.startsWith('none:')) return Promise.resolve(err('no model is signed in'));
  return onItsCli(c) ? (o.cli ?? cliAnswers)(cliModel(c), ms) : streamed(c, ms, o.late);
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
