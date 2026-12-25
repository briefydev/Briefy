// `briefy pair --new`: the phone paired before is cut off. The daemon replaces its keys and stops what it had running
// (`harness/relay-keys.ts renew`), then pauses each task and goal a phone started, to be resumed or stopped at this Mac.
import { z } from 'zod';
import type { EventBus } from '../core/events.js';
import { isGoalId } from '../core/goal.js';
import { TERMINAL_CLIENT, atWindow, type Who } from '../core/hello.js';
import { UNKNOWN_METHOD } from '../core/rpc.js';
import { insidePath, sameKey } from '../core/same-path.js';
import { err, ok, type Result } from '../core/result.js';
import { CLOSED_ROW, resumeLift } from '../core/words.js';
import { within } from '../core/time.js';
import { hello } from '../engine/greet.js';
import type { Booted } from '../harness/booted.js';
import { createOwnerPause } from '../harness/goal-pause.js';
import { heldForUpdate } from '../harness/job-request.js';
import { pausedOutcome } from '../harness/legs.js';
import { workNamed } from '../harness/review-name.js';
import type { Repos } from '../harness/repos.js';
import type { Route } from '../harness/serve.js';
import { moveTask } from '../harness/task-row.js';
import { goalIn, taskIn, WORK_OVER, type Store } from '../memory/store.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { forRepo } from '../memory/store-repo.js';
import { BY_YOU } from '../tools/types.js';
import { connect } from '../ui/client.js';

export const RENEW = 'phone.renew';
const renewed = z.object({
  /** The work a phone started, each with how its pause went; or why there is no list of it. */
  work: z.array(z.object({ id: z.string(), repo: z.string(), said: z.string() })).readonly().or(z.string()),
  /** What could not be done though the phone is cut off, '' for nothing. */
  left: z.string(),
});
export type Renewed = z.infer<typeof renewed>;
type Paused = Exclude<Renewed['work'], string>;

/** One project, open or not, as its work is paused. */
type Project = {
  readonly repo: string;
  readonly store: Pick<Store, 'goals' | 'tasks'>;
  readonly tasks: Pick<Booted['tasks'], 'pause'>;
  readonly front: Pick<Booted['front'], 'fromPhone' | 'restsOn'>;
};
type Work = { readonly id: string; readonly state: string; readonly summary: string };
const isOpen = (w: Work): boolean => !WORK_OVER.has(w.state) && (w.state !== 'paused' || heldForUpdate(w));

/** The open work of one project a phone started, of those `asked` for, paused: each goal whole, then each task that is in none of them. */
const pausedIn = (p: Project, asked: (id: string) => boolean = () => true): Paused => {
  const [goals, tasks] = [p.store.goals(), p.store.tasks()];
  if (!goals.ok || !tasks.ok) return [{ id: '', repo: p.repo, said: 'its work could not be read, so none of it was paused' }];
  const theirs = (w: Work): boolean => isOpen(w) && p.front.fromPhone(w.id) && asked(w.id);
  const pause = (id: string, line: string): Paused[number] => {
    const done = p.tasks.pause(id);
    return { id, repo: p.repo, said: `${workNamed(id, line)} · ${done.ok ? done.value : `not paused: ${done.error}`}` };
  };
  const whole = goals.value.filter(theirs), within = new Set<string | null>(whole.map((g) => g.id));
  return [...whole.map((g) => pause(g.id, g.line)), ...tasks.value.filter((t) => theirs(t) && !within.has(t.goalId)).map((t) => pause(t.id, t.brief))];
};

/** A project that is not open: nothing of it runs, so a pause is its rows', which its next opening finds. */
const unopened = (whole: Store, shared: EventBus, repo: string): Project => {
  const store = forRepo(whole, repo), bus = shared.forRepo(repo);
  const pause = (id: string, why = BY_YOU): Result<string, string> => {
    // An agent's row is never paused: it is closed, and opening it again takes up its session.
    const saved = (taskIn(store, id)?.room ?? '') !== ''
      ? store.updateTask(id, { lastAction: CLOSED_ROW })
      : moveTask({ store, bus }, id, { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused'], summary: pausedOutcome(why), lastAction: '' }, { type: 'task.paused', why, lift: resumeLift(id) });
    return saved.ok ? ok(`paused — ${resumeLift(id)}`) : err(saved.error.message);
  };
  const rowsOf = (goalId: string): ReturnType<Parameters<typeof createOwnerPause>[0]['rowsOf']> => {
    const rows = store.goalTasks(goalId);
    return rows.ok ? rows.value : [];
  };
  const goals = createOwnerPause({
    store, bus, rowsOf, rowOf: (id) => goalIn(store, id) ?? null, asked: new Set(), carryOn: () => undefined,
    tasks: { pause, hold: () => false, resume: () => Promise.resolve(err('its project is not open')) },
  });
  return { repo, store, tasks: { pause: (id) => (isGoalId(id) ? goals.pause(id) : pause(id)) }, front: ownWorkIn(() => store, () => undefined) };
};

/** How long the list waits for the projects that are opening or closing. */
const MOVING_MS = 10_000;
/** The folders still opening or closing once each has ended, one that began meanwhile too, or `forMs` is over. */
const stillMoving = async (repos: Cuts['repos'], forMs: number): Promise<readonly string[]> => {
  const ended = async (): Promise<true> => {
    while (repos.moving().length > 0) await Promise.allSettled(repos.moving().map((m) => m.ends));
    return true;
  };
  await within(ended(), forMs);
  return repos.moving().map((m) => m.at);
};

/** The projects with open work that `known` does not name. */
const elsewhere = (store: Store, known: (repo: string) => boolean): Result<readonly string[], string> => {
  const [goals, tasks] = [store.goals(), store.tasks()];
  if (!goals.ok || !tasks.ok) return err('the work of the projects that are not open could not be read, so none of it was paused');
  const repos = [...goals.value, ...tasks.value].filter(isOpen).map((w) => w.repo ?? '');
  return ok([...new Set(repos)].filter((repo) => repo !== '' && !known(repo)));
};

const named = z.object({ taskId: z.string().optional(), filed: z.array(z.string()).optional() });
/** The work a call is about, and what its answer says it filed or resumed. */
const namedIn = (value: unknown): readonly string[] => {
  const read = named.safeParse(value);
  return read.success ? [...(read.data.taskId === undefined ? [] : [read.data.taskId]), ...(read.data.filed ?? [])] : [];
};

type Cuts = { readonly repos: Pick<Repos, 'all' | 'moving'>; readonly store: Store; readonly bus: EventBus; /** A test's own (`MOVING_MS`). */ readonly waitMs?: number };
/** The daemon's side. `renews`: asked from one of Briefy's own windows alone, never by a program or a phone. `route`: a
 *  phone's calls, one of which can outlast the cut: the work it then filed or resumed is paused as it ends. */
export const phoneCuts = (o: Cuts): { readonly route: (inner: Route) => Route; readonly renews: (renew: () => Promise<Result<string, string>>) => (params: unknown, signal?: AbortSignal, who?: () => Promise<Who>) => Promise<Result<Renewed, string>> } => {
  const open = (): readonly Booted[] => o.repos.all().filter((b) => b.repo !== '');
  /** What the last list paused, which only the user takes up again; null while it is made. */
  let listed: ReadonlySet<string> | null = new Set();
  const all = (moving: readonly string[]): Paused => {
    const here = open(), rest = elsewhere(o.store, (repo) => here.some((b) => b.repo === repo) || moving.some((at) => sameKey(at, repo) || insidePath(at, repo)));
    return [...moving.map((at) => ({ id: '', repo: at, said: 'still opening or closing, so its work was not paused: the board shows it' })), ...here.flatMap((b) => pausedIn(b)), ...(rest.ok ? rest.value.flatMap((repo) => pausedIn(unopened(o.store, o.bus, repo))) : [{ id: '', repo: 'elsewhere', said: rest.error }])];
  };
  return {
    route: (inner) => (method, params) => {
      const handler = inner(method, params);
      return handler === null ? null : async (p, signal, ...caller) => {
        const answer = await handler(p, signal, ...caller), before = listed;
        if (signal?.aborted !== true || before === null) return answer;
        const about = [...namedIn(p), ...(answer.ok ? namedIn(answer.value) : [])];
        for (const b of open()) pausedIn(b, (id) => !before.has(id) && about.some((on) => b.front.restsOn(id, on)));
        return answer;
      };
    },
    renews: (renew) => async (_params, _signal, who) => {
      if (!atWindow(await who?.())) return err('a phone is cut off from a terminal at this Mac: run briefy pair --new there');
      const before = listed;
      listed = null;
      const cut = await renew();
      if (!cut.ok) {
        listed = before;
        return cut;
      }
      const work = all(await stillMoving(o.repos, o.waitMs ?? MOVING_MS));
      listed = new Set(work.map((w) => w.id));
      return ok({ work, left: cut.value });
    },
  };
};

/** Said for the list where it did not reach the terminal. */
export const UNREAD = 'What was paused could not be read — the board shows it.';
/** …and where no daemon answered, whether none runs or it could not be reached. */
export const NO_DAEMON = 'Briefy could not be reached, so no work was paused: tasks a phone started go on whenever it runs.';

/** The terminal's side: what the running daemon did; null where none could be reached, and nothing was cut. */
export const askToRenew = async (socket: string): Promise<Result<Renewed, string> | null> => {
  const client = await connect(socket);
  if (!client.ok) return null;
  await hello(client.value, { client: TERMINAL_CLIENT, capabilities: [] });
  const answer = await client.value.call(RENEW);
  client.value.close();
  if (!answer.ok) return err(answer.error.startsWith(UNKNOWN_METHOD) ? 'the Briefy that runs is an older one: run briefy restart, then this again' : answer.error);
  const read = renewed.safeParse(answer.value);
  return read.success ? ok(read.data) : ok({ work: UNREAD, left: '' });
};

const CUT = 'The phone paired before is cut off.';
/** Said first where no key was replaced, with why after it. */
export const notCutSaid = (why: string): string => `The phone paired before is not cut off: ${why}`;

const workSaid = (work: Renewed['work']): string => {
  if (typeof work === 'string') return work;
  if (work.length === 0) return 'It had no work open.';
  return `Work a phone started, for you to resume or stop in Briefy:\n${work.map((w) => `  ${w.repo}: ${w.said}`).join('\n')}`;
};
/** What the terminal prints of it: first that the phone is cut off, whatever else could not be done. */
export const renewedSaid = ({ work, left }: Renewed): string => `${CUT}${left === '' ? '' : ` Not all of it was done: ${left}. Run briefy pair --new again to finish it.`} ${workSaid(work)}\n`;
