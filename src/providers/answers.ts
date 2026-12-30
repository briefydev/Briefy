// **Ready is said after an answer**. A model just picked is asked one short question, the way a health check asks a
// model server (LiteLLM's `/health`: one real request, a few tokens) — the agent CLIs' own checks only read the login,
// and a stored login can end days before it says. The installed CLI is asked in print mode (`cli-answers.ts`:
// on its own login, no tools, one turn, nothing kept in its history); every other row through its sealed door (no
// tools, an ephemeral thread on Codex), else a fresh connection of its own — never the chat's session, whose thread
// would keep the question. Its clock stops at the first word; it is read to its end, so its meter books what it spent.
import { LATENCY } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { spend } from '../harness/aside.js';
import { cliAsked } from './cli-answers.js';
import type { Candidate } from './index.js';
import { modelTurn, WAITS_FOR_MODEL, type ModelTurn } from './model-turns.js';
import type { ChatRequest, Provider } from './types.js';

/** How long the pick waits on the word (measured: 3 s on a warm plan login, 12 ms to "Not logged in"); a slower model is said so. */
const PROOF_MS = 20_000;
/** The same for an agent CLI started for the one question: Copilot's first word took 22 s (2026-12-15). */
const CLI_PROOF_MS = 60_000;
const QUESTION = 'Reply with the single word ok.';
/** Room for that word, and little more. */
const WORD_TOKENS = 16;

/** `late`: told, after the model's name, what came once the pick had been told the row had not answered yet — its word or
 *  what its vendor said. */
type Seams = { readonly print?: Parameters<typeof cliAsked>[2]; readonly late?: (said: string) => void; /** What a question spent is booked through it (`harness/front-session.ts meterFor`); absent, nothing is. */ readonly meter?: (door: Provider) => Provider };
const unmetered = (door: Provider): Provider => door;
/** One question with no tools, `content` its only message. */
const oneQuestion = (model: string, content: string, maxOutputTokens: number): ChatRequest => ({ model, prefix: '', messages: [{ role: 'user', content }], tools: [], maxOutputTokens, effort: 'none' });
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

/** The first word's time once one came: what fails after it does not undo the answer. */
const saidBy = (first: number | null, none: () => Result<number, string>): Result<number, string> => (first === null ? none() : ok(first));
/** The row's first word, or what its vendor said, asked on `provider`, a fresh connection. Cut only at the longest
 *  silence a chat round waits (`LATENCY.turnTimeoutMs`). */
const firstWord = async (provider: Provider, model: string, started: number): Promise<Result<number, string>> => {
  const stop = AbortSignal.timeout(LATENCY.turnTimeoutMs);
  let first: number | null = null;
  try {
    for await (const e of provider.stream(oneQuestion(model, QUESTION, WORD_TOKENS), stop)) {
      if (e.type === 'error') return saidBy(first, () => failed(stop, e.message));
      if (e.type === 'delta' || e.type === 'done') first ??= Date.now() - started;
      if (e.type === 'done') break;
    }
    return saidBy(first, () => err('it ended with no answer'));
  } catch (cause: unknown) {
    return saidBy(first, () => failed(stop, cause instanceof Error ? cause.message : String(cause)));
  }
};

/** What the pick is told at once where another conversation holds the local model: the question waits its turn. */
const WAITS_TURN = `${WAITS_FOR_MODEL}; the question is asked in its turn, and its answer is said when it comes`;

/** The question in its turn on the model (`model-turns.ts`), on a connection closed after it; its clock starts once
 *  it is sent. */
const asked = (c: Candidate, turn: ModelTurn, provider: Provider, meter: NonNullable<Seams['meter']>): Promise<Result<number, string>> =>
  turn.taken.then(async (giveBack) => {
    try { return await firstWord(meter(provider), c.model, Date.now()); }
    finally { giveBack(); await provider.close().catch(() => undefined); }
  });

/** **The pick is told at `ms`; the question is not cut there.** A local server loads the model for the question, and
 *  cutting the request aborts that load: the chat's first turn, queued behind it, then loaded the model again from the
 *  start, and the row said `Request was aborted`. A word or an error after `ms` goes to `late`, so the pick's line is
 *  said again rather than left saying the model never answered. */
const streamed = (c: Candidate, ms: number, { late, meter = unmetered }: Seams): Promise<Result<number, string>> => {
  const provider = (c.proof ?? c.sealed ?? c.open)();
  const turn = modelTurn(provider, c.model);
  let clock: ReturnType<typeof setTimeout> | undefined, told = false;
  const word = asked(c, turn, provider, meter).finally(() => { clearTimeout(clock); });
  const timed = new Promise<Result<number, string>>((resolve) => {
    const tell = (line: string): void => { told = true; resolve(err(line)); };
    if (turn.busy) tell(WAITS_TURN);
    else clock = setTimeout(() => { tell(notYet(ms)); }, ms).unref();
  });
  void word.then((r) => { if (told) late?.(cameLate(r)); });
  return Promise.race([word, timed]);
};

/** The installed CLI asked in its print mode (`cli-answers.ts cliAsked`), cut at `ms`: how long its answer took, or what
 *  the CLI said — a signed-out CLI says "Not logged in" in 12 ms. */
const printed = async (c: Candidate, ms: number, { print, meter = unmetered }: Seams): Promise<Result<number, string>> => {
  const started = Date.now();
  const said = await spend(meter(cliAsked(cliModel(c), QUESTION, print)), oneQuestion(c.model, 'ok?', WORD_TOKENS), AbortSignal.timeout(ms));
  return said.ok ? ok(Date.now() - started) : said;
};

/** Whether the row answers: how long its first word took, or what its vendor said. */
export const answers = (c: Candidate, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS, o: Seams = {}): Promise<Result<number, string>> => {
  // The stand-in where nothing is signed in answers with sign-in words (`offline.ts`): an answer, but no model's.
  if (c.id.startsWith('none:')) return Promise.resolve(err('no model is signed in'));
  return onItsCli(c) ? printed(c, ms, o) : streamed(c, ms, o);
};

/** **The door a row is asked one question on**, with no tool of any kind: `print`, the installed CLI's print mode, or
 *  its sealed door (`Candidate.sealed`); else why it is asked nothing. A row with neither (an ACP agent, integrated plan
 *  chat) is not asked: its other doors run the agent's own tools in the person's folder. */
export const toolFreeDoor = (c: Candidate): Result<'print' | (() => Provider), string> => {
  if (c.id.startsWith('none:')) return err('no model is signed in');
  if (onItsCli(c)) return ok('print');
  return c.sealed === null ? err(`the chat’s model (${c.id}) has no tool-free door to ask through`) : ok(c.sealed);
};

/** **One question, its whole answer**, as the judge and the environment's variable names ask one (`harness/arbiter.ts`,
 *  `workers/kept-out.ts`): the installed CLI in print mode, every other row through its sealed door alone, either put
 *  through `meter` (`harness/front-session.ts asideFor`), so what it spent is booked, and closed after. On a local model the question waits its
 *  turn as any conversation does (`model-turns.ts`), and its clock starts once it is sent. */
export const askedOn = (c: Candidate, meter: (door: Provider) => Provider, o: Seams = {}) => async (prompt: string, maxOutputTokens: number, ms: number = c.proof === undefined ? PROOF_MS : CLI_PROOF_MS): Promise<Result<string, string>> => {
  const way = toolFreeDoor(c);
  if (!way.ok) return way;
  const door = way.value === 'print' ? cliAsked(cliModel(c), 'Answer in the form the message asks for, and nothing else.', o.print) : way.value();
  const giveBack = await modelTurn(door, c.model).taken;
  try {
    const said = await spend(meter(door), oneQuestion(c.model, prompt, maxOutputTokens), AbortSignal.timeout(ms));
    return said.ok ? ok(said.value.text) : said;
  } finally { giveBack(); }
};
