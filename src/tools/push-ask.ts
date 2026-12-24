// **A push asks at git's own signal** (`githooks(5)`, pre-push): a hook added to the line's git by runtime config pairs
// (`git help config`, hook.<name>.command), run beside the repository's own hooks, so a push from a script, an alias or
// another program asks as a typed `git push` does. Asked over the workers' hook channel (`workers/hooks.ts`).
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { configEnv } from '../harness/git-shut.js';
import { workerEnv } from '../workers/env.js';
import { answersOf, commandFor, watchHooks, type HookDialect } from '../workers/hooks.js';

const PUSH = z.object({ at: z.string(), remote: z.string(), url: z.string(), refs: z.array(z.string()) });
/** One push as git hands it to the hook: the folder git runs it in, the remote's name, its address, and a line per ref
 *  it sends (`<local ref> <local sha> <remote ref> <remote sha>`). */
export type Push = z.infer<typeof PUSH>;
/** What the hook writes: its arguments and stdin in base64, so any byte a remote's address holds stays JSON. */
const SENT = z.object({ push: z.string() });
const ALLOW = 'allow';
/** The push read as the tool call it is; anything else stays as it came, unreadable, and so refused. */
const DIALECT: HookDialect = {
  read: (_event, raw) => {
    const sent = SENT.safeParse(raw);
    if (!sent.success) return raw;
    const [at = '', remote = '', url = '', ...refs] = Buffer.from(sent.data.push, 'base64').toString('utf8').split('\n');
    return { hook_event_name: 'PreToolUse', tool_name: 'git push', tool_input: { at, remote, url, refs: refs.filter((r) => r !== '') } };
  },
  // Anything but an allow is why the push did not go, which the hook says to git's own output.
  answer: (a) => (a.permissionDecision === ALLOW ? ALLOW : a.permissionDecisionReason ?? a.permissionDecision),
};

/** The hook git runs. A function, so the arguments git appends (`sh -c '<command> "$@"'`) reach it; it succeeds only on
 *  an allow, so a request taken, unread or unanswered stops the push, and any other answer is printed as the reason. */
const hookCommand = (dir: string): string =>
  `f() { { printf '%s\\n%s\\n%s\\n' "$PWD" "$1" "$2"; cat; } | base64 | tr -d '\\n' | { b=$(cat); printf '{"push":"%s"}' "$b"; } | { o=$(${commandFor(dir, 'PreToolUse')}); [ "$o" = ${ALLOW} ] || { printf '%s\\n' "$o" >&2; false; }; }; }; f`;

/** The card's reason: what is sent, and where, and the refs it replaces commits at (`named-push.ts replacedBy`). */
export const pushSaid = (p: Push, replaced: readonly string[] = []): string => {
  const sent = p.refs.map((line) => { const [from = '', , to = ''] = line.split(' '); return `${from} to ${to}`; }).join(', ');
  return `it publishes: git sends ${sent === '' ? 'its refs' : sent} to ${p.remote === p.url ? p.url : `${p.remote} (${p.url})`}${replaced.length === 0 ? '' : `, and replaces commits on the remote at ${replaced.join(', ')}`}`;
};

/** A hook in git's config that runs at every push. git reads the last value of each key, and the environment's after the files'. */
const pushHook = (name: string, command: string): readonly (readonly [string, string])[] =>
  [[`hook.${name}.event`, 'pre-push'], [`hook.${name}.command`, command], [`hook.${name}.enabled`, 'true'], ['hook.pre-push.enabled', 'true']];

/** **Every push of one run, decided as git starts it**: `decide` answers null to let it go, else why not. `env` for the
 *  run, `close` once it has ended. A push after that is refused at once: its request folder is gone. */
export const pushAsks = async (decide: (push: Push) => Promise<string | null>): Promise<{ readonly env: Readonly<Record<string, string>>; readonly pairs: readonly (readonly [string, string])[]; readonly close: () => Promise<void> }> => {
  const dir = join(await mkdtemp(join(tmpdir(), 'briefy-push-')), 'asks');
  const watch = watchHooks(dir, async (hook) => {
    const push = hook.hook_event_name === 'PreToolUse' ? PUSH.safeParse(hook.tool_input) : null;
    // A card that cannot be raised, its turn over, is a no: never a push that goes on unasked.
    const why = push?.success === true ? await decide(push.data).catch((e: unknown) => `not pushed: ${e instanceof Error ? e.message : String(e)}`) : 'not pushed: git’s request could not be read';
    return why === null ? { permissionDecision: 'allow' } : { permissionDecision: 'deny', permissionDecisionReason: why };
  }, 'pass', DIALECT);
  const pairs = pushHook('briefy-push', hookCommand(dir));
  return {
    env: configEnv(pairs, Number(workerEnv()['GIT_CONFIG_COUNT'] ?? '0')),
    pairs,
    close: async () => {
      watch.close();
      await Promise.all([dirname(dir), answersOf(dir)].map((made) => rm(made, { recursive: true, force: true })));
    },
  };
};

const PROBED = 'briefy-hook-ran';
export const NO_PUSH_SIGNAL = 'this git runs no hook set in config (git help config: hook.<name>.command), so a push a script or alias makes on the chat’s own shell outside the sandbox is neither read for secrets nor asked; a line that names the push still asks';
/** Whether `git` runs a hook set in config, as the push signal is: run once in an empty repository with the person's own
 *  git config left out. The mark is printed only by a shell running the hook, never by git saying its arguments back. */
export const runsConfigHooks = async (git: string): Promise<boolean> => {
  const dir = await mkdtemp(join(tmpdir(), 'briefy-hooks-'));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, run = promisify(execFile);
  try {
    await run(git, ['init', '-q', dir], { env });
    const ran = await run(git, ['-C', dir, ...pushHook('briefy-probe', 'printf %s-%s briefy-hook ran').flatMap(([key, value]) => ['-c', `${key}=${value}`]), 'hook', 'run', 'pre-push'], { env });
    return `${ran.stdout}${ran.stderr}`.includes(PROBED);
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

