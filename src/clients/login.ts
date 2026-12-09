// `briefy login chatgpt [--sign-out]` (task row 106, 2026-10-09): Briefy's own Sign in with ChatGPT, the one way OpenAI
// lets an open-source local app use your plan (developers.openai.com/siwc/token-sharing-open-source). It runs here, on
// your terminal: your browser opens on OpenAI's page, you consent once, the browser comes back to this process on
// 127.0.0.1, and the daemon keeps what OpenAI issued to Briefy, sealed. Codex then runs on it in the chat, as workers
// and in rooms — never on Codex's own `auth.json`. `--sign-out` revokes it at OpenAI and clears it here.
import { openPage } from '../core/open-page.js';
import { err, ok, type Result } from '../core/result.js';
import { MANAGE_USAGE, planHostOf, signInWithChatGpt } from '../providers/chatgpt-signin.js';
import type { Client } from '../ui/client.js';
import { USAGE_EXIT } from '../verbs.js';
import { stopCommand } from '../stop.js';

const USAGE = 'briefy login chatgpt [--sign-out | --no-restart]';
/** Asked by a room opening on it (`codex-room.ts`): a room reads the plan as soon as it is kept, and the client that
 *  runs the sign-in is attached to the daemon a restart would take away. */
const NO_RESTART = '--no-restart';

/** The verb's words: what it was asked, or null for a line it does not take. */
const askedOf = (args: readonly string[]): { readonly out: boolean; readonly restart: boolean } | null => {
  const [what, flag] = args;
  if (what !== 'chatgpt' || ![undefined, '--sign-out', NO_RESTART].includes(flag)) return null;
  return { out: flag === '--sign-out', restart: flag === undefined };
};

/** The verb: signed in (or out), each step said on `say`; the exit code back. */
export const loginVerb = async (args: readonly string[], d: { readonly connect: () => Promise<Result<Client, string>>; readonly say: (line: string) => void }): Promise<number> => {
  const asked = askedOf(args);
  if (asked === null) {
    d.say(`usage: ${USAGE}`);
    return USAGE_EXIT;
  }
  const client = await d.connect();
  if (!client.ok) {
    d.say(`cannot reach the daemon: ${client.error}`);
    return 1;
  }
  const done = await (asked.out ? signedOut(client.value) : signedIn(client.value, d.say)).finally(() => {
    client.value.close();
  });
  d.say(done.ok ? done.value : done.error);
  if (!done.ok) return 1;
  if (asked.restart) await restarted(d);
  return 0;
};

/** Signed out: Briefy's token revoked at OpenAI and cleared here (`chatgpt-plan.ts signOutPlan`). */
const signedOut = async (c: Client): Promise<Result<string, string>> => {
  const out = await c.call('chatgpt.signOut');
  return out.ok ? ok(String(out.value)) : out;
};

/** A daemon reads what it can run on when it starts: one that is idle starts again on the plan at once; one at work is
 *  left alone, and says so. */
const restarted = async (d: { readonly connect: () => Promise<Result<Client, string>>; readonly say: (line: string) => void }): Promise<void> => {
  const again = await stopCommand({ verb: 'restart', force: false, start: d.connect });
  d.say(again.ok ? `${again.value} — Codex runs on your plan` : `${again.error} · briefy restart once your agents are done, and Codex runs on your plan`);
};

/** One sign-in: the host's own id from the daemon, OpenAI's flow here, the record handed back to the daemon to keep. */
const signedIn = async (c: Client, say: (line: string) => void): Promise<Result<string, string>> => {
  const host = await c.call('chatgpt.host');
  const h = host.ok ? planHostOf(host.value) : null;
  if (h === null) return err(host.ok ? 'the daemon gave no host id' : host.error);
  // The daemon keeps the record inside the sign-in: the browser is told Briefy has the plan only once it is kept.
  const record = await signInWithChatGpt({ host: h, open: openPage, say, keep: (issued) => c.call('chatgpt.keep', { record: issued }) });
  if (!record.ok) return record;
  // OpenAI's own words for the first sign-in: say the plan is in use, and where to manage it.
  return ok(`You're using your ChatGPT plan (${record.value.email}) for Codex in Briefy. Manage usage: ${MANAGE_USAGE}`);
};
