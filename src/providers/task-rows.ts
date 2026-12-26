// The worker and reviewer rows of a CLI whose own chat row runs no task: Codex answers the chat on its installed login,
// and runs tasks on the ChatGPT plan signed in to inside Briefy or on an OpenAI key. The rows stand in `front.list`
// alone, never among the chat's candidates, so no choice made on one reaches the chat.
import { keysOf, type AuthStatus } from './auth.js';
import { discovered } from './catalog.js';
import { listCandidates } from './front.js';
import { cliFace, OWN_CLI_CHAT, type Candidate } from './index.js';
import { planNow, type CliLogin } from './keys.js';

const FAMILY = 'codex-thread';

type Listed = Pick<Candidate, 'id' | 'quota'>;
type TaskRow = Listed & Pick<Candidate, 'model' | 'mark' | 'short' | 'priced'> & {
  readonly selected: false;
  /** `ready`: tasks run on it. `sign-in`: they do once its plan is signed in to. */
  readonly taskOnly: 'ready' | 'sign-in';
  readonly login?: CliLogin;
};

const rowOn = (model: string, o: Pick<TaskRow, 'short' | 'quota' | 'taskOnly' | 'login'>): TaskRow =>
  ({ id: `${FAMILY}:${model}`, model, mark: cliFace('codex').mark, priced: false, selected: false, ...o });

const cliRow = (taskOnly: TaskRow['taskOnly'], login: CliLogin): TaskRow =>
  rowOn('cli', { short: cliFace('codex').name, quota: login.billing === 'api' ? 'api' : 'plan', taskOnly, login });

/** On a key the CLI's row stands alone and says so: the key's models are rows of their own, under the same names. */
const taskRows = (auth: AuthStatus, o: { readonly installed: boolean }): readonly TaskRow[] => {
  if (!keysOf(auth).codexLogin) return o.installed ? [cliRow('sign-in', { signedIn: false, billing: 'plan', plan: 'ChatGPT' })] : [];
  if (!planNow()) return [cliRow('ready', { signedIn: true, billing: 'api', plan: null })];
  return [
    cliRow('ready', { signedIn: true, billing: 'plan', plan: 'ChatGPT' }),
    ...discovered(FAMILY).map((model) => rowOn(model, { short: model, quota: 'plan', taskOnly: 'ready' })),
  ];
};

/** Why a pick of a task row for a role is refused, and the way to it, or null where tasks run on it. */
export const signInFirst = (auth: AuthStatus, id: string): string | null =>
  auth.scripted === true || !id.startsWith(`${FAMILY}:`) || keysOf(auth).codexLogin
    ? null
    : 'Codex needs a ChatGPT sign-in to run tasks. Type `/chatgpt sign in` in Briefy on this computer, then choose it again.';

/** The chat's rows with the task rows in the picker's order. A kept chat (`/settings chat keep`) already lists the
 *  signed-in models, which stand for both. `known`: the installed CLIs' logins as last read, by row. */
export const withTaskRows = <T extends Listed>(auth: AuthStatus, chats: readonly T[], known: Readonly<Record<string, CliLogin>>): readonly (T | TaskRow)[] => {
  if (auth.scripted === true || chats.some((c) => c.id.startsWith(`${FAMILY}:`))) return chats;
  const installed = known[OWN_CLI_CHAT] !== undefined || chats.some((c) => c.id === OWN_CLI_CHAT);
  return listCandidates([...chats, ...taskRows(auth, { installed })]);
};
