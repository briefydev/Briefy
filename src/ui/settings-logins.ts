// The settings dialog's logins (split from `settings-rows.ts` at the 300-line rule, R6): the sites Briefy signs in to, its own
// ChatGPT plan (task row 106) and the keys it holds for your agents. Your own plan login is not here: it is your CLI's,
// and Briefy never reads it.
import { connected, flag, kept, ON_OFF, typed, type ChoiceRow, type GoRow, WAITING } from './settings-model.js';
import { PLAN_CHAT_HELP, PLAN_CHAT_NAME } from '../providers/logins.js';
import { KEY_FROM } from '../providers/shell-keys.js';

export const planChat: ChoiceRow = {
  kind: 'choice',
  id: 'plan-chat',
  name: PLAN_CHAT_NAME,
  help: PLAN_CHAT_HELP,
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.planChat),
  choose: (word) => kept(`/settings plan-chat ${word}`),
  // **True of the way in force** (2026-11-28). With own calls on, the default, the chat is the installed CLI on its own
  // login and this switch offers nothing: it said "on: plan models are offered for chat", and no row appeared.
  means: (word, s) => {
    if (s.view?.ownCallsInWorkers === true) return 'no effect now: your installed CLI is the chat, on its own login';
    return word === 'on' ? 'on: plan models are offered for chat' : 'off: add your API key with /key, or choose another available chat model';
  },
};


export const logins: GoRow = {
  kind: 'go',
  id: 'logins',
  name: 'site logins',
  help: 'Sites Briefy signs in to — kept sealed, never shown to a model.',
  shown: (s) => (s.view === null ? WAITING : s.view.logins.length === 0 ? { text: 'none', tone: 'quiet' } : { text: s.view.logins.map((o) => o.replace(/^https?:\/\//u, '')).join(', '), tone: 'plain' }),
  verb: () => 'show',
  go: () => typed('/login'),
  more: () => '↵ lists them in the chat; `/login <site>` keeps one, `/login forget <site>` drops it',
};

/** The keys Briefy holds for your agents (row 26, `workers/login-mask.ts`; task row 106): a stand-in each, counted. */
export const masked: GoRow = {
  kind: 'go',
  id: 'masked',
  name: 'agent keys',
  help: 'Keys you made for agents, and Briefy’s ChatGPT plan: each agent holds a stand-in, never the key.',
  shown: (s) => (s.view === null ? WAITING : s.view.maskedLogins === 0 ? { text: 'none in use', tone: 'quiet' } : { text: `${String(s.view.maskedLogins)} in use`, tone: 'plain' }),
  verb: () => 'show',
  go: () => typed('/drive keys'),
  more: () => '↵ lists each in the chat; `/drive revoke <task|all>` cuts one',
};

/** Briefy's own ChatGPT plan (task row 106), on the models tab beside the servers your models come from: OpenAI asks that the
 *  account in use be shown in settings, with where to manage its usage (developers.openai.com/siwc/ui-ux-guidelines). */
export const chatgpt: GoRow = {
  kind: 'go',
  id: 'chatgpt',
  name: 'ChatGPT plan',
  help: 'Codex runs on your ChatGPT plan by OpenAI’s own consent, given once; manage usage at chatgpt.com/settings/usage.',
  shown: (s) => (s.view === null ? WAITING : connected({ on: s.view.chatgpt }, { on: 'connected', off: 'not connected' })),
  verb: (s) => (s.view?.chatgpt === true ? 'show' : 'sign in'),
  // Signing in is the row's own act (task row 107): it ran in another terminal only, and this row only said so.
  go: (s) => typed(s.view?.chatgpt === true ? '/chatgpt' : '/chatgpt sign in'),
  more: (s) => (s.view?.chatgpt === true ? '↵ says which account, and how to sign out — in the chat' : '↵ signs in — your browser asks you once'),
};

/** **Your own API keys** (task row 109), on the models tab beside the plans your models come from: each by its name, on or off —
 *  never a key. Enter says them in the chat, each with the word that pastes, switches or forgets it (`/key`). */
export const apiKeys: GoRow = {
  kind: 'go',
  id: 'keys',
  name: 'API keys',
  help: 'Your own keys, pasted with /key and sealed, or from your shell, which wins — used once picked in /model.',
  shown: (s) => {
    if (s.view === null) return WAITING;
    const held = (s.view.keys ?? []).filter((k) => k.state !== 'none');
    return held.length === 0 ? { text: 'none', tone: 'quiet' } : { text: held.map((k) => `${k.name} ${k.refused === true ? 'refused' : k.state}${k.source === 'env' ? ` ${KEY_FROM.env}` : ''}`).join(' · '), tone: 'plain' };
  },
  verb: (s) => ((s.view?.keys ?? []).some((k) => k.state !== 'none') ? 'show' : 'add one'),
  go: () => typed('/key'),
  more: () => '↵ says each in the chat, and how to add, switch off or forget one',
};
