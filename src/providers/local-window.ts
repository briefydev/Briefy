// What a local model's window must hold for Briefy's chat, said the same way wherever a window is judged: the doctor,
// the picker and a failed request.

/** Briefy's chat sends its instructions and tool definitions with every request, over 4,096 tokens before a word of
 *  yours, and a working chat grows to about 18,000. */
export const LOCAL_WINDOW_NEED = 32_768;

/** The fix, in the server's own words: the context length every model it serves runs at. */
export const CONTEXT_SETTING = `OLLAMA_CONTEXT_LENGTH=${String(LOCAL_WINDOW_NEED)}`;
const WINDOW_FIX = `start Ollama with ${CONTEXT_SETTING} (or more)`;

const n = (k: number): string => k.toLocaleString('en-US');
/** The window Ollama picks for a machine with under 23 GiB of GPU memory (ollama server/routes.go, VRAM tiers). */
const SMALLEST_PICKED = 4096;

/** A window as Ollama will serve it (`auth.ts ollamaServing`), and whether Briefy's chat fits in it. Null is a window
 *  Ollama picks as it loads the model, from the GPU's memory: 4,096 tokens under 23 GiB (ollama server/routes.go). */
export const windowSaid = (window: number | null): { readonly fits: boolean; readonly line: string } => {
  if (window === null) return { fits: false, line: `${windowWord(window)}: Ollama picks it as it loads the model, ${n(SMALLEST_PICKED)} tokens with under 23 GiB of GPU memory — ${WINDOW_FIX}` };
  if (window < LOCAL_WINDOW_NEED) return { fits: false, line: `${windowWord(window)} for Briefy’s chat — ${WINDOW_FIX}` };
  return { fits: true, line: windowWord(window) };
};

/** The same, as short as a picker row: the window, and whether it is too small. */
export const windowWord = (window: number | null): string =>
  window === null ? 'window not fixed' : `${n(window)}-token window${window < LOCAL_WINDOW_NEED ? ', too small' : ''}`;
