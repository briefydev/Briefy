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
  standard: 'off',
  applies: 'applies to your next message',
  // On screen only where it can act (2026-12-12): with own calls on, the default, your installed CLI is the chat.
  shows: (s) => s.view?.ownCallsInWorkers === false,
  choices: ON_OFF,
  current: (s) => flag(s, (v) => v.planChat),
  choose: (word) => kept(`/settings plan-chat ${word}`),
  // **True of the way in force** (2026-11-28). With own calls on, the default, the chat is the installed CLI on its own
  // login and this switch offers nothing: it said "on: plan models are offered for chat", and no row appeared.
  means: (word, s) => {
    if (s.view?.ownCallsInWorkers === true) return 'No effect now: your installed CLI is the chat, on its own sign-in.';
    return word === 'on' ? 'on: plan models are offered for chat' : 'off: add your API key with /key, or choose another available chat model';
  },
};


export const logins: GoRow = {
  kind: 'go',
  id: 'logins',
  name: 'Site sign-ins',
  help: 'Sites Briefy signs in to for you. Encrypted, never shown to a model.',
  shown: (s) => (s.view === null ? WAITING : s.view.logins.length === 0 ? { text: 'none', tone: 'quiet' } : { text: s.view.logins.map((o) => o.replace(/^https?:\/\//u, '')).join(', '), tone: 'plain' }),
  verb: () => 'show',
  go: () => typed('/login'),
  more: () => '↵ lists them in the chat, with how to add or remove one',
};

/** Briefy's own ChatGPT plan (task row 106), on the models tab beside the servers your models come from: OpenAI asks that the
 *  account in use be shown in settings, with where to manage its usage (developers.openai.com/siwc/ui-ux-guidelines). */
export const chatgpt: GoRow = {
  kind: 'go',
  id: 'chatgpt',
  name: 'ChatGPT plan',
  help: 'Runs Codex on your ChatGPT plan. Usage: chatgpt.com/settings/usage',
  shown: (s) => (s.view === null ? WAITING : connected({ on: s.view.chatgpt }, { on: 'connected', off: 'not connected' })),
  verb: (s) => (s.view?.chatgpt === true ? 'show' : 'sign in'),
  // Signing in is the row's own act (task row 107): it ran in another terminal only, and this row only said so.
  go: (s) => typed(s.view?.chatgpt === true ? '/chatgpt' : '/chatgpt sign in'),
  more: (s) => (s.view?.chatgpt === true ? '↵ shows which account, and how to sign out' : '↵ signs in · your browser asks you once'),
};

/** **Your own API keys** (task row 109), on the models tab beside the plans your models come from: each by its name, on or off —
 *  never a key. Enter says them in the chat, each with the word that pastes, switches or forgets it (`/key`). */
export const apiKeys: GoRow = {
  kind: 'go',
  id: 'keys',
  name: 'API keys',
  help: 'Model provider keys, pasted with /key or read from your shell.',
  applies: 'Pasted keys are stored encrypted on this machine',
  details: 'A key is used once a model that needs it is chosen in /model.',
  shown: (s) => {
    if (s.view === null) return WAITING;
    const held = (s.view.keys ?? []).filter((k) => k.state !== 'none');
    return held.length === 0 ? { text: 'none', tone: 'quiet' } : { text: held.map((k) => `${k.name} ${k.refused === true ? 'refused' : k.state}${k.source === 'env' ? ` ${KEY_FROM.env}` : ''}`).join(' · '), tone: 'plain' };
  },
  verb: (s) => ((s.view?.keys ?? []).some((k) => k.state !== 'none') ? 'show' : 'add one'),
  go: () => typed('/key'),
  more: () => '↵ lists them · a key in your shell wins over a pasted one',
};
