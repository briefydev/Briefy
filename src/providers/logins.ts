// Every way this machine can give Briefy a model, in the words a newcomer acts on (R22, M15): the command to run or
// the variable to set, one line each. `briefy doctor` prints it under a models row that found nothing, and a turn
// with no model answers with it (`offline.ts`). Here because naming the tools is allowed only here (R18) — which
// is exactly why both surfaces used to say "a coding CLI" and leave the stranger to guess which.
import type { AuthStatus } from './auth.js';
import { discovered } from './catalog.js';

/** One line per path `auth.ts` detects, in the order `auth.ts` reads them. Each sign-in is the vendor's own way (task row
 *  106): Claude Code's own `claude auth login`, which Briefy never reads behind; OpenAI's Sign in with ChatGPT, which
 *  issues Briefy a token of its own — never Codex's `auth.json`. */
export const SIGN_IN_WAYS: readonly string[] = [
  // No word of the plan-chat switch here (2026-11-28): the installed CLI is the chat and that switch does nothing for
  // it, so the line sent a newcomer to turn it for no effect.
  'a Claude plan — install Claude Code and sign in with it: `claude auth login`',
  'a ChatGPT plan — install the Codex CLI, then `briefy login chatgpt`: you consent once, in your browser, and Codex in Briefy runs on your plan',
  'an API key — `/key` in Briefy takes yours once, checked and kept sealed, at once with no restart (or export ANTHROPIC_API_KEY or OPENAI_API_KEY in the shell you open briefy from)',
  'a local model — `ollama serve` with a model pulled, on 127.0.0.1:11434 or where OLLAMA_HOST says',
  'any OpenAI-compatible server — export OPENAI_BASE_URL, or `/model add <name> <url> [KEY_ENV]` once briefy is up',
];

/** The plan Codex runs on in Briefy, as the screen names it where it asks your OK for it (task row 111). */
export const CHATGPT_PLAN = 'your ChatGPT plan';

/** Why a CLI whose sign-in is Briefy's OK on a plan of yours waits on it (task row 111): said where "isn't signed in on this
 *  machine" was, which was false to anyone signed in to Codex itself — Briefy runs it on the plan, never on that login. */
export const onPlanOf = (name: string, plan: string): string => `${name} runs here on ${plan}, not on its own login`;

/** The same, where nothing can take the terminal for the OK (the phone, `briefy say`): where it can be given. */
export const planElsewhere = (name: string, plan: string): string => `${onPlanOf(name, plan)} — + in Briefy on a terminal asks your OK, once, for every agent`;

/** The two sign-ins in one line, where a surface has one line to give — the welcome, the `+` form (task row 106). */
export const SIGN_IN_SHORT = '`claude auth login`, or `briefy login chatgpt` for your ChatGPT plan';

/** The plan login Briefy runs on, as `briefy doctor` names it: the CLI's own, which Briefy never reads (task row 106). */
export const PLAN_LOGIN = 'your Claude Code login';

/** One setting and one explanation for integrated plan chat, separate from workers and CLI rooms. */
export const PLAN_CHAT_NAME = 'Claude plan chat';
export const PLAN_CHAT_SETUP = 'Claude plan chat is off: add your API key with /key, or turn Claude plan chat on in /settings models. Anthropic: “Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users.”';
/** A chat with no model chosen yet where installed CLIs can answer: the first line's card asks which (`providers/front.ts`).
 *  Said by the welcome card and `briefy doctor`. */
export const CHAT_UNCHOSEN = 'chat: your first line asks which installed CLI answers it';
/** The same where models of your own — a key's, a local one, a server's — are all there is to chat on: the first
 *  line's card asks which of them (`providers/front.ts askWhich`). */
export const CHAT_ON_KEY = 'chat: your first line asks which of your models answers it';
/** **Why there is no chat, where nothing can chat** (the owner's decision 1, 2026-11-16): the chat runs in an
 *  installed CLI on its own login, or on a model of your own — a
 *  key's, a local one, a server's: their rows stand beside the CLIs since 2026-11-27 (`index.ts candidates`) — never on
 *  a plan login Briefy holds. Said by the welcome card, the first typed line and `briefy doctor`, with the ways on. */
export const NO_INSTALLED_CHAT = 'no chat here yet: chat runs in a coding CLI installed and signed in on its own login, or on a model of your own, and neither is ready here — install a CLI and sign in with it, add a key with `/key` (`/key on` where yours is off), run a local model on Ollama, or add a model server with `/model add`';
/** The chat the switch governs: the plan login's session inside Briefy. The installed CLI's own row (`claude-binary:cli`)
 *  is not one — it holds its own login and is offered wherever the CLI is found (`claude-chat.ts`). */
export const isPlanChat = (id: unknown): boolean => typeof id === 'string' && id.startsWith('claude-session:');

/** **No restart** (2026-12-11; it said "`briefy restart` for a CLI login or a variable", which an outside review took at its
 *  word). A CLI's own login is asked at each pick and each task (`keys.ts loginsBehind`, `login-refused.ts`), a `/key` key and
 *  Briefy's ChatGPT plan where they are used, and a shell's key comes with the next `briefy` opened there (`shell-keys.ts`).
 *  Only a Claude plan chat kept in Briefy (`/settings chat keep`) reads that login at the start (`auth.ts detectAuth`). */
export const SIGN_IN_THEN = 'No restart needed: Briefy sees a new sign-in or `/key` key at once, and a key exported in your shell when you next open briefy there (a Claude plan chat kept in Briefy needs `briefy restart` after a new sign-in)';

/** A discovered catalog is not a login. Explain missing native rows without enabling or changing a route. **Nothing
 *  where Codex is already a row** (first-time walk, 2026-11-28): the installed CLI's own row stood as choice 2 while
 *  the card above it said "Codex detected · native login is off in this instance" — a first day's question with no
 *  answer on the screen. Where Codex is not offered at all, it says so in plain words, with the one step. */
export const nativePickerNotice = (auth: AuthStatus, o: { readonly enabled: boolean }, fronts: readonly { readonly id: string }[]): string => {
  if (fronts.some((f) => f.id.startsWith('codex-native-thread:'))) return '';
  if (auth.nativeCodex?.ok === false) return auth.nativeCodex.error;
  if (o.enabled) return 'Native Codex is enabled. Restart Briefy after setup to load its models; /codex-login shows setup.';
  return discovered('codex-thread').length === 0 ? '' : 'Codex is installed but not offered here: its own login is off for this Briefy. /codex-login native shows how to turn it on, then restart Briefy.';
};
