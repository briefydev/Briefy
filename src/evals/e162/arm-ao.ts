// E162's Agent Orchestrator arm (BENCH_TOOL=ao). Every step proven by hand on this machine (2026-10-03) with the CLI
// the app ships — the one its running daemon is (0.13.1-nightly.202609191635); `~/go/bin/ao` is an older build
// (2026-08-25), so AO_BIN may name another:
//   ao status                                          the daemon must say "ready" (the desktop app runs it: `ao start`);
//                                                      it names the API's port and AO's data dir
//   ao project add --path <fixture> --id <p> --name <p>
//   ao project set-config <p> --default-branch main    a fixture has no remote, and AO refuses one with no default
//                         [--post-create 'cp -c -R <fixture>/node_modules node_modules']   the install, before the agent
//                         --env PATH=<the bench's>  the app's daemon has launchd's PATH, with no node on it here (a
//                                                   probe's worker went looking for one): every arm runs on one PATH
//                         --env BRIEFY_HOME=<the bench's throwaway>  what its agent runs of this repo stays out of
//                                                   your own ~/.briefy (`arms.ts RIVAL_BRIEFY_HOME`, task row 82)
//   ao spawn --project <p> --harness <the first CLI> --mode chat --name <n> --prompt <line> [--model <m>]
//   GET /api/v1/sessions/<s> and …/conversation        the app's own loopback API: activity, turns, usage and cost
//   ao session kill <s>; ao session cleanup -p <p> -y; ao project rm <p> -y
// AO runs the first CLI through ACP in the CLI's own `auto` permission mode (its transcripts say so; a model with no
// auto mode is refused at spawn), and a prompt that mode would ask about waits on a person in AO's window: the
// session's activity goes `waiting_input`. Its worker leaves the work uncommitted ("Awaiting PR"), so the work is
// committed as left before the kill — a kill takes a clean workspace with it and keeps a dirty one, and a cleanup
// after the project is gone leaves the workspace behind ("remove worktree manually"); a spawn that fails leaves the
// project's folder under `<data dir>/worktrees`, and a kill once left a checkout's node_modules there. So the run
// ends by removing that folder itself. Sessions stay in AO's list as terminated: AO has no command that forgets one.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { AO_HARNESS, loggedModels } from '../../workers/print-run.js';
import { gitIn } from '../../workers/fixture.js';
import { benchModes } from './briefy-settings.js';
import { NODE_MODULES, RIVAL_BRIEFY_HOME, RIVAL_MODEL, RIVAL_MS, secondsSince, snapshot, type Arm, type Outcome } from './arms.js';

const run = promisify(execFile);
const APP_CLI = '/Applications/Agent Orchestrator.app/Contents/Resources/daemon/ao';
const AO = process.env['AO_BIN'] ?? (existsSync(APP_CLI) ? APP_CLI : 'ao');
const CLI_MS = 120_000;
const POLL_MS = 5000;
/** A session waiting this long on a person is stuck: nobody is at AO's window. */
const STUCK_MS = 600_000;
const NAME_CHARS = 20;
const RADIX = 36;
const BLOCKED: ReadonlySet<string> = new Set(['waiting_input', 'blocked']);
/** A turn's states that end it, read off the schema AO's binary carries. */
const FINAL: ReadonlySet<string> = new Set(['completed', 'recovered', 'interrupted', 'failed', 'cancelled']);

const ao = async (args: readonly string[]): Promise<string> => (await run(AO, args, { timeout: CLI_MS })).stdout;

const sessionSchema = z.object({ session: z.object({ activity: z.object({ state: z.string() }), branch: z.string() }) });
/** Usage is written as the turn goes, and a field may be missing until it ends. */
const conversationSchema = z.object({
  turns: z.array(z.object({ state: z.string() })),
  usage: z.object({ totalTokens: z.number().optional(), cost: z.number().optional() }).nullable().default(null),
});

type Daemon = { readonly api: string; readonly worktrees: string };

/** The daemon's API at the port `ao status` names, and where it keeps projects' checkouts; a daemon that is not
 *  ready is the bench's to stop on. */
const daemonOf = async (): Promise<Daemon> => {
  const status = await ao(['status']);
  const port = /port: (\d+)/u.exec(status)?.[1];
  const data = /data dir: (\S+)/u.exec(status)?.[1];
  if (!status.includes('ready') || port === undefined || data === undefined) throw new Error(`AO's daemon is not ready (open the app: \`ao start\`): ${status}`);
  return { api: `http://127.0.0.1:${port}/api/v1/sessions`, worktrees: join(data, 'worktrees') };
};

const read = async <T>(url: string, schema: z.ZodType<T>): Promise<T> => schema.parse(await (await fetch(url)).json());

type Seen = { readonly done: boolean | null; readonly error: string };

/** One look at the session: still going (done null), or ended — claiming success only when its turns completed. */
const look = (state: string, turns: readonly { readonly state: string }[]): Seen => {
  if (state === 'exited') return { done: false, error: 'the agent exited' };
  const last = turns.at(-1);
  if (state !== 'idle' || last === undefined || !turns.every((t) => FINAL.has(t.state))) return { done: null, error: '' };
  return last.state === 'completed' ? { done: true, error: '' } : { done: false, error: `its turn ${last.state}` };
};

/** Polled until the session ends, sticks on a person, or runs out of time; each wait on a person is a touch. */
const watch = async (api: string, session: string, started: number): Promise<Seen & { readonly touches: number }> => {
  let touches = 0;
  let waitingSince: number | null = null;
  for (;;) {
    await sleep(POLL_MS);
    const { activity } = (await read(`${api}/${session}`, sessionSchema)).session;
    const seen = look(activity.state, (await read(`${api}/${session}/conversation`, conversationSchema)).turns);
    if (seen.done !== null) return { ...seen, touches };
    const waiting = BLOCKED.has(activity.state);
    if (waiting && waitingSince === null) touches += 1;
    waitingSince = waiting ? (waitingSince ?? performance.now()) : null;
    if (waitingSince !== null && performance.now() - waitingSince > STUCK_MS) return { done: false, error: 'waited on a person', touches };
    if (performance.now() - started > RIVAL_MS) return { done: false, error: 'out of time', touches };
  }
};

/** Every checkout git holds for the fixture but its own, as `[path, branch]`. */
const checkouts = (repo: string): (readonly [string, string])[] =>
  gitIn(repo, ['worktree', 'list', '--porcelain'])
    .split('\n\n')
    .slice(1)
    .map((e) => e.split('\n'))
    .map((lines) => [lines[0]?.replace(/^worktree /u, '') ?? '', lines.find((l) => l.startsWith('branch '))?.replace(/^branch refs\/heads\//u, '') ?? ''] as const);

/** The fixture as an AO project of its own: its default branch said, its install cloned in before the agent starts. */
const register = async (repo: string, project: string): Promise<void> => {
  await ao(['project', 'add', '--path', repo, '--id', project, '--name', project]);
  const install = existsSync(join(repo, NODE_MODULES)) ? ['--post-create', `cp -c -R '${join(repo, NODE_MODULES)}' ${NODE_MODULES}`] : [];
  await ao(['project', 'set-config', project, '--default-branch', 'main', '--env', `PATH=${process.env['PATH'] ?? ''}`, '--env', `BRIEFY_HOME=${RIVAL_BRIEFY_HOME}`, ...install]);
};

/** The line to a new worker of the first CLI in the project, and the session AO names for it. */
const spawnIn = async (project: string, id: string, line: string): Promise<string> => {
  const model = RIVAL_MODEL === '' ? [] : ['--model', RIVAL_MODEL];
  // The effort the other arms are pinned to (`arm-cli.ts`): unpinned, this arm ran at its CLI's default and no row said so.
  const { effort } = benchModes(), pinned = effort === undefined ? [] : ['--effort', effort];
  const spawned = await ao(['spawn', '--project', project, '--harness', AO_HARNESS, '--mode', 'chat', '--name', id.slice(0, NAME_CHARS), '--prompt', line, ...model, ...pinned]);
  const session = /spawned session (\S+)/u.exec(spawned)?.[1];
  if (session === undefined) throw new Error(`ao spawn named no session: ${spawned}`);
  return session;
};

/** What AO says the session spent, and the work on its branch committed as left. */
const settle = async (api: string, repo: string, session: string): Promise<Pick<Outcome, 'branch' | 'tokens' | 'usd' | 'models'>> => {
  const { branch } = (await read(`${api}/${session}`, sessionSchema)).session;
  const { usage } = await read(`${api}/${session}/conversation`, conversationSchema);
  const checkout = checkouts(repo).find(([, b]) => b === branch)?.[0] ?? null;
  if (checkout !== null) snapshot(checkout);
  return { branch, tokens: usage?.totalTokens ?? null, usd: usage?.cost ?? null, models: checkout === null ? [] : await loggedModels(checkout) };
};

/** Everything of this run AO holds goes: the session, its workspace (a dirty one AO keeps is removed by git), the
 *  project, and the project's folder — this run's own, named for it. */
const forget = async (o: { readonly daemon: Daemon; readonly repo: string; readonly project: string; readonly session: string | null }): Promise<void> => {
  if (o.session !== null) await ao(['session', 'kill', o.session]).catch(() => '');
  await ao(['session', 'cleanup', '-p', o.project, '-y']).catch(() => '');
  await ao(['project', 'rm', o.project, '-y']);
  for (const [path] of checkouts(o.repo)) gitIn(o.repo, ['worktree', 'remove', '--force', path]);
  await rm(join(o.daemon.worktrees, o.project), { recursive: true, force: true });
};

export const arm: Arm = {
  run: async ({ repo, id, line }) => {
    const daemon = await daemonOf();
    const { api } = daemon;
    const project = `bench-${id}-${Date.now().toString(RADIX)}`.toLowerCase();
    await register(repo, project);
    let session: string | null = null;
    try {
      const started = performance.now();
      session = await spawnIn(project, id, line);
      const end = await watch(api, session, started);
      const seconds = secondsSince(started);
      return { ...(await settle(api, repo, session)), done: end.done === true, seconds, touches: end.touches, error: end.error, result: null };
    } finally {
      await forget({ daemon, repo, project, session });
    }
  },
};
