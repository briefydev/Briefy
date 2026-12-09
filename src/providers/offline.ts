// Nothing is signed in (R22, §13 "the first five minutes"): the daemon still boots, the board, the memory and
// every command still work, and a turn answers with what to do about it. Refusing to start the daemon at all
// because no model is signed in was the worst version of a first run — a client that never opens and a log file
// nobody reads.
import { hostname } from 'node:os';
import type { Candidate } from './index.js';
import { SIGN_IN_THEN, SIGN_IN_WAYS } from './logins.js';
import { EMPTY_USAGE, type Provider } from './types.js';

/** The machine the daemon runs on, by its own name: through `briefy --host` the screen is on another machine, and
 *  "this machine" read as that one (task row 49). */
const daemonMachine = (): string => (hostname() === '' ? 'the machine Briefy’s daemon runs on' : `${hostname()}, where Briefy’s daemon runs`);

const SAID = [
  `No model is signed in on ${daemonMachine()}, so I cannot answer you yet. Any one of these, done there, is enough:`,
  '',
  ...SIGN_IN_WAYS.map((way) => `  · ${way}`),
  '',
  `${SIGN_IN_THEN}. \`briefy pick\` chooses between what it finds; \`briefy doctor\` says what it can see right now.`,
  'Everything else already works: the board, memory, `/checks`, every command — and a task, typed into `+`.',
].join('\n');

/** A provider that answers every turn with the same sentence and spends nothing. */
const offlineProvider = (message: string | (() => string) = SAID): Provider => ({
  id: 'openai',
  toolMode: 'none',
  keepsHistory: false,
  // eslint-disable-next-line @typescript-eslint/require-await
  stream: async function* stream() {
    yield { type: 'delta' as const, text: typeof message === 'string' ? message : message() };
    yield { type: 'done' as const, usage: EMPTY_USAGE, finish: 'stop' as const, providerTtftMs: 0 };
  },
  close: () => Promise.resolve(),
});

/** The candidate the front falls back to when the machine offers none. Never ranked against a real one: it is
 *  used only when `candidates()` came back empty. */
export const offlineCandidate = (message?: string | (() => string)): Candidate => ({
  id: 'none:no-model',
  model: 'no model',
  mark: '·',
  short: 'no model',
  effort: 'none',
  cacheMinTokens: null,
  quota: 'plan',
  priced: false,
  open: () => offlineProvider(message),
  sealed: () => offlineProvider(message),
});
