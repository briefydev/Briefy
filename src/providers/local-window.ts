// What a model server's window must hold for Briefy's chat, said the same way wherever a window is judged: the doctor,
// the picker and a failed request.
import { FRONT } from '../core/budgets.js';
import type { LocalServer } from './types.js';

/** Briefy's chat sends its instructions and tool definitions with every request, over 4,096 tokens before a word of
 *  yours, and a working chat grows to about 18,000. */
const LOCAL_WINDOW_NEED = 32_768;

const n = (k: number): string => k.toLocaleString('en-US');
const NEED = n(LOCAL_WINDOW_NEED);
/** The window Ollama picks for a machine with under 23 GiB of GPU memory (ollama server/routes.go, VRAM tiers). */
const SMALLEST_PICKED = 4096;

/** How a server is started with a bigger window, what is said where it names none, and whether the price list's window
 *  for the model stands in then (`byList`): each server's own, chosen by the door that answered (`server-window.ts`).
 *  `drops`: the server fills its window by dropping the start of the conversation, so a request with no room is held.
 *  Ollama picks a window itself as it loads the model, often too small, which no list knows; a server that names none
 *  leaves the chat the price list's window or its fixed thread size, which is a note, not a fault. */
export type WindowWords = { readonly fix: string; readonly unnamed: string; readonly byList: boolean; readonly drops?: true };
/** The window a server says it runs a model at, null where it says none, in that server's words. */
export type ServedWindow = { readonly window: number | null; readonly words: WindowWords };
/** **A model server that is not a vendor's API**: `windowOf`, its window asked once an answer is in, at a door of its own
 *  (`every`: at every door again, for a request the window said before may no longer explain); `said`, the one it last
 *  said, read without asking; `local`, on this machine alone, whose models take turns. */
export type ModelServer = {
  readonly windowOf: (model: string, every?: boolean) => Promise<ServedWindow>;
  readonly said: (model: string) => ServedWindow;
  readonly local?: LocalServer;
};

/** Where a server names no window, the chat goes by the price list's window for the model (`openai.ts` `windowed`),
 *  else restarts its thread at the fixed size (`FRONT.threadTokens`). */
const ASSUMED = `Briefy uses the model’s window from the price list, or restarts the chat’s thread at ${n(FRONT.threadTokens)} tokens where it lists none`;

/** Ollama's fix is the context length every model it serves runs at, in the server's own words. */
export const OLLAMA_WORDS: WindowWords = {
  fix: `start Ollama with OLLAMA_CONTEXT_LENGTH=${String(LOCAL_WINDOW_NEED)} (or more)`,
  unnamed: `Ollama picks it as it loads the model, ${n(SMALLEST_PICKED)} tokens with under 23 GiB of GPU memory`,
  byList: false,
  drops: true,
};
/** vLLM's `--max-model-len` bounds prompt and output together (vllm engine args). */
export const VLLM_WORDS: WindowWords = { fix: `start vLLM with --max-model-len ${NEED} (or more)`, unnamed: ASSUMED, byList: true };
/** llama-server splits `--ctx-size` across its `--parallel` slots; `/props` says one slot's (llama.cpp tools/server). */
export const LLAMA_WORDS: WindowWords = { fix: `start llama-server with --ctx-size ${NEED} (or more) for each parallel slot`, unnamed: ASSUMED, byList: true };
/** LM Studio fixes a model's window as it loads it (`lms load --context-length`). */
export const LMSTUDIO_WORDS: WindowWords = { fix: `load the model with lms load --context-length ${NEED} (or more)`, unnamed: ASSUMED, byList: true };
/** A server none of whose doors names a window. */
export const UNNAMED_WORDS: WindowWords = { fix: '', unnamed: `the server names none, so ${ASSUMED}`, byList: true };

const fixOf = (words: WindowWords): string => (words.fix === '' ? '' : ` — ${words.fix}`);

/** The window the chat goes by: the server's, else `listed`, the price list's for the model, where the server's words
 *  let it stand in. */
export const windowOr = (s: ServedWindow, listed: number | null): number | null => s.window ?? (s.words.byList ? listed : null);

/** A window as a server will serve it, and whether Briefy's chat fits in it. Null is a window the server does not
 *  name: the chat fits then where the price list stands in (`byList`). */
export const windowSaid = (s: ServedWindow): { readonly fits: boolean; readonly line: string } => {
  if (s.window === null) return { fits: s.words.byList, line: `${windowWord(null)}: ${s.words.unnamed}${fixOf(s.words)}` };
  if (s.window < LOCAL_WINDOW_NEED) return { fits: false, line: `${windowWord(s.window)} for Briefy’s chat${fixOf(s.words)}` };
  return { fits: true, line: windowWord(s.window) };
};

/** The same, as short as a picker row: the window, and whether it is too small. */
export const windowWord = (window: number | null): string =>
  window === null ? 'window unknown' : `${n(window)}-token window${window < LOCAL_WINDOW_NEED ? ', too small' : ''}`;
