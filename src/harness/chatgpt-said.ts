import type { Store } from '../memory/store.js';
import { holdsPlan, planStatus } from '../providers/chatgpt-plan.js';
import { MANAGE_USAGE } from '../providers/chatgpt-signin.js';
import { roleLogins } from '../providers/native-chat.js';
import type { AuthStatus } from '../providers/auth.js';
import type { RoleRow } from './roles.js';

// What Briefy says of its own ChatGPT plan (task row 106): whose it is and where to manage its usage — OpenAI's UI
// guidelines ask for both ("Display the active ChatGPT account", a "Manage usage" link to ChatGPT's settings) — or the one
// step that gets it. Never a token.

const chatgptSaid = (p: { readonly signedIn: boolean; readonly email: string }): string =>
  p.signedIn
    ? `Sealed ChatGPT plan: signed in as ${p.email === '' ? 'your account' : p.email} · manage usage: ${MANAGE_USAGE} · \`briefy login chatgpt --sign-out\` signs this plan out`
    : 'Sealed ChatGPT plan: not signed in';

/** Live role rows come from assignment, not another interpretation of saved choices. */
export const chatgptLine = async (store: Pick<Store, 'doorOf' | 'hasDoor'>, rows: readonly RoleRow[], auth: AuthStatus, ownCalls = false): Promise<string> => {
  const plan = planStatus(store);
  const statuses = await roleLogins(rows, auth, { held: holdsPlan(store), signedIn: plan.signedIn }, ownCalls);
  return [chatgptSaid(plan), 'The sealed plan and the private-profile sign-in are separate.', ...statuses.map((s) => `${s.ready ? '✓' : '✗'} ${s.line}`)].join('\n');
};
