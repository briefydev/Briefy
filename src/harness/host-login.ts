// **A login probe is the owner's, not a wall** (S135). Logins, keys and the keychain are never visible inside the jail
// (`brief.ts`), so `gh auth status` or `vercel whoami` can only ever say "not logged in" there. On the full-auto dial
// the judge parked each one — outward, or a call the model half could not read — and a worker that tried three times
// was three judge blocks: the leash paused the task for fighting a rule it could never win, and the owner learned only
// that it was parked. Now the probe is still not run, the worker is told why and not to try again, and the owner gets
// **one** card per task and CLI saying the task needs a logged-in CLI on the host. Nothing here is a decision the
// leash counts, and nothing here runs anything: the jail and every floor stay exactly where they were.
import type { EventBus } from '../core/events.js';
import type { Decision, PermissionRequest } from '../workers/adapter.js';
import type { Asker } from './ask.js';
import { taskCards } from './answers.js';
import { commandOf } from './modes.js';
import { headOf, segmentsOf, unwrapped, wordsOf } from './shell-line.js';

/** The verbs that only ask a CLI who it is logged in as, after its name. Never one that prints a token (`gh auth token`):
 *  that is a secret read, and stays the judge's. */
const PROBES: readonly (readonly string[])[] = [['auth', 'status'], ['auth', 'list'], ['auth', 'whoami'], ['login', 'status'], ['login', '--status'], ['whoami'], ['sts', 'get-caller-identity']];

/** Package runners that start a CLI by its name: `npx -y vercel@latest whoami` is vercel asking. */
const RUNS_A_PACKAGE: ReadonlySet<string> = new Set(['npx', 'bunx']);
const DLX: ReadonlySet<string> = new Set(['pnpm', 'yarn']);

/** A redirect (`2>&1`, `>/dev/null`): where a probe's words go, not another act. Its target is left a word past the verbs. */
const REDIRECT = /\d?[<>]{1,2}&?\d?/gu;
/** What a probe never carries: an expansion or a substitution (`--token $VERCEL_TOKEN`, `$(…)`), or a token by name. */
const CARRIES_MORE = /[$`]|token/iu;

/** The words of one stage from the CLI it starts, past a package runner. */
const pastRunner = (words: readonly string[]): readonly string[] => {
  const head = headOf(words);
  const dlx = DLX.has(head) && words[1] === 'dlx';
  if (!dlx && !RUNS_A_PACKAGE.has(head)) return words;
  const rest = words.slice(dlx ? words.indexOf('dlx') + 1 : 1);
  return rest.slice(Math.max(0, rest.findIndex((w) => !w.startsWith('-'))));
};

/** The CLI one stage asks about its login, or null — `vercel@latest` is vercel. */
const probeIn = (segment: string): string | null => {
  const words = pastRunner(unwrapped(wordsOf(segment)));
  const cli = headOf(words).split('@')[0] ?? '';
  const verbs = words.slice(1).map((w) => w.toLowerCase());
  return cli !== '' && PROBES.some((probe) => probe.every((word, i) => verbs[i] === word)) ? cli : null;
};

/** **The CLI this call only asks about its login**, or null: a shell call every stage of which is the same CLI's probe.
 *  A probe beside anything else — `vercel whoami && vercel deploy` — is that other act, and the judge's as before. */
export const loginProbeOf = (req: PermissionRequest): string | null => {
  if (req.tool !== 'Bash' && req.tool !== 'command') return null;
  const command = commandOf(req).replaceAll(REDIRECT, ' ');
  if (CARRIES_MORE.test(command)) return null;
  const clis = segmentsOf(command).filter((s) => s.trim() !== '').map(probeIn);
  const [cli] = clis;
  return cli !== undefined && cli !== null && clis.every((c) => c === cli) ? cli : null;
};

/** The rows a probe would have parked on: the call leaves the machine, or the model half read it as sensitive or could
 *  not read it. Never money, a secret, taint or a fetched program — those park whatever the call looks like. */
const ROWS: ReadonlySet<string> = new Set(['outward', 'sensitive', 'unknown']);

/** A probe the dial would park, refused in its place: the owner's card raised once per task and CLI — the same card while
 *  it is up, taken down when the task ends — and the worker told. Null for anything else, which parks as it did. */
export type HostLogins = (at: { readonly taskId: string; readonly req: PermissionRequest; readonly because: string }) => Decision | null;

export const hostLogins = (deps: { readonly asker: Asker; readonly bus: EventBus }): HostLogins => {
  // Not a card the run waits on: the worker is refused now and carries on, so nothing holds the task for the answer.
  const cards = taskCards(deps, { waited: false });
  return ({ taskId, req, because }) => {
    const cli = ROWS.has(because) ? loginProbeOf(req) : null;
    if (cli === null) return null;
    const who = taskId === '' ? 'a worker' : `#${taskId}`;
    const needs = `${who} needs a logged-in ${cli} on the host`;
    cards.wait({ taskId, question: `${needs}: no sign-in is visible inside the sandbox, so its sign-in check did not run. Sign in on this machine, or tell it to use a stand-in or to report that part as host-only.`, options: ['ok'] }).gaveUp();
    return { refused: `${needs}, and no login is visible inside the jail, so \`${commandOf(req)}\` was not run. The owner has a card for it: do not probe again — use a stand-in, or report that part as host-only` };
  };
};
