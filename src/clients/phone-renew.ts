// `briefy pair --new`: the phone paired before is cut off. The daemon replaces its keys and stops what it had running
// (`harness/relay-keys.ts renew`), then pauses each task and goal a phone started, to be resumed or stopped at this Mac.
import { z } from 'zod';
import { nothingToMerge } from '../core/board-row.js';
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
import { label } from '../harness/landed.js';
import { pausedOutcome } from '../harness/legs.js';
import { queueRef } from '../harness/merge-queue.js';
import { pausedByOwner } from '../harness/park.js';
import { ownsFix } from '../harness/pr-fix.js';
import { sentAt } from '../harness/pr-merge.js';
import { workNamed } from '../harness/review-name.js';
import type { Repos } from '../harness/repos.js';
import type { Route } from '../harness/serve.js';
import { moveTask } from '../harness/task-row.js';
import { NOT_TAKEN } from '../memory/goal-completion.js';
import { BY_CUT_PHONE, cutWords, OPEN_PR } from '../memory/phone-cut.js';
import { goalIn, taskIn, WORK_OVER, type GoalRow, type PrRow, type Store, type TaskRow } from '../memory/store.js';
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
  readonly store: Pick<Store, 'goals' | 'task' | 'tasks' | 'prOf' | 'writeRowEvent'>;
  readonly bus: Pick<EventBus, 'inject'>;
  readonly tasks: Pick<Booted['tasks'], 'pause'>;
  readonly front: Pick<Booted['front'], 'fromPhone' | 'restsOn'>;
};
type Work = Pick<GoalRow, 'id' | 'state' | 'summary' | 'branch' | 'landed'> & Partial<Pick<TaskRow, 'dismissedAt' | 'goalId' | 'mode' | 'change' | 'room' | 'reviewOf' | 'stopReason' | 'origin'>>;
const none = (said: string | null | undefined): boolean => (said ?? '') === '';
/** Not over: paused work too, as what paused it may end by itself, but no agent's row that is closed already. */
const isOpen = (w: Work): boolean => !WORK_OVER.has(w.state) && (w.state !== 'paused' || none(w.room) || heldForUpdate(w));
/** Finished, with something left to land. */
const awaitsLanding = (w: Work): boolean => w.state === 'done' && !none(w.branch) && [w.dismissedAt ? 'dismissed' : '', w.room, w.reviewOf, w.stopReason].every(none) && !nothingToMerge(w);
/** Failed in a goal that is not over, which could start it again by itself. */
const failedIn = (goals: readonly GoalRow[], w: Work): boolean => w.state === 'failed' && [w.dismissedAt ? 'dismissed' : '', w.room, w.stopReason].every(none) && goals.some((g) => g.id === w.goalId && !WORK_OVER.has(g.state));
/** The work's pull request, where that is open. */
const openPr = (store: Pick<Store, 'prOf'>, id: string): PrRow | null => {
  const pr = store.prOf(id);
  return pr.ok && pr.value !== null && OPEN_PR.has(pr.value.state) ? pr.value : null;
};
/** The pull request a finished repair of a phone's is still to be pushed to. */
const pushesTo = (store: Pick<Store, 'prOf'>, w: Work): PrRow | null => {
  const pr = w.state === 'done' && w.origin?.facts?.phone === true && !none(w.reviewOf) ? openPr(store, w.reviewOf ?? '') : null;
  return pr !== null && ownsFix(pr, w.id) ? pr : null;
};
type Going = { readonly store: Pick<Store, 'prOf'>; readonly goals: readonly GoalRow[] };
/** Whether anything of it is still to come, by Briefy or by the user. */
const goesOn = ({ store, goals }: Going, w: Work): boolean => isOpen(w) || awaitsLanding(w) || failedIn(goals, w) || pushesTo(store, w) !== null;
/** Finished work whose merge has left already, and where it is: Briefy does not take it back. */
const onItsWay = (p: Project, w: Work): string | null => {
  if (!none(w.landed)) return `${BY_CUT_PHONE}: it waits in the merge queue as ${queueRef({ id: w.id, kind: isGoalId(w.id) ? 'goal' : 'task' })} and lands unless it is taken out there`;
  const pr = openPr(p.store, w.id);
  if (pr === null || sentAt(pr) === null) return null;
  return `${BY_CUT_PHONE}: the merge of its pull request #${String(pr.number)} was sent to GitHub: in the merge queue there, it lands unless it is taken out`;
};
/** What the list says of finished work, null for any other, and what its row does: nothing there where its merge has left already. */
const finished = (p: Project, w: Work): { readonly said: string; readonly row: string } | null => {
  const repaired = pushesTo(p.store, w);
  if (repaired !== null) return { said: `${BY_CUT_PHONE}: its fix is not pushed to pull request #${String(repaired.number)} unless that has begun`, row: '' };
  if (!awaitsLanding(w)) return null;
  const left = onItsWay(p, w), said = left ?? cutWords(p.store, w.id, w.goalId ?? w.id);
  return { said, row: left === null ? `${NOT_TAKEN}${isGoalId(w.id) ? `${label({ kind: 'goal', id: w.id })} did not merge: ` : ''}${said}` : '' };
};
/** The mark, kept with what its row says of it: nothing new where `row` is empty. */
const markKept = (p: Project, w: Work, { row, detail }: { readonly row: string; readonly detail: string }): ReturnType<Store['writeRowEvent']> => {
  const event = { type: 'task.alert', taskId: w.id, kind: 'cut-off', detail, repo: p.repo, at: Date.now() } as const;
  if (isGoalId(w.id)) return p.store.writeRowEvent({ kind: 'goal', id: w.id, patch: row === '' || w.summary.endsWith(row) ? {} : { summary: [w.summary, row].filter((s) => s !== '').join(' · ') } }, event, p.bus.inject);
  return p.store.writeRowEvent({ kind: 'task', id: w.id, patch: row === '' ? {} : { lastAction: row } }, event, p.bus.inject);
};
/** Finished work, and all that is open and no agent's row, marked so that Briefy itself neither lands nor publishes it. */
const marked = (p: Project, w: Work): string => {
  const done = finished(p, w);
  if (done === null && !none(w.room)) return '';
  const kept = markKept(p, w, { row: done?.row ?? '', detail: done?.said ?? BY_CUT_PHONE });
  return kept.ok ? done?.said ?? '' : `it could not be marked, so Briefy may still land it: ${kept.error.message}`;
};

const pausedSaid = (id: string, saved: Result<unknown, Error>): Result<string, string> => (saved.ok ? ok(`paused — ${resumeLift(id)}`) : err(saved.error.message));
/** The user's pause on a task's row that no worker is on. */
const pausedOnRow = (p: Pick<Project, 'bus'> & { readonly store: Pick<Store, 'task' | 'writeRowEvent'> }, id: string, why = BY_YOU): Result<string, string> =>
  pausedSaid(id, moveTask(p, id, { state: 'paused', fromStates: ['queued', 'running', 'verifying', 'paused', 'blocked'], summary: pausedOutcome(why), lastAction: '' }, { type: 'task.paused', why, lift: resumeLift(id) }));
/** A pause of work that is paused already, or waits behind another task, is the user's from here on, so nothing but the user takes
 *  it up. A failed task stays failed, and its mark holds it. */
const pauseOf = (p: Project, w: Work): Result<string, string> => {
  if (!isOpen(w)) return ok(w.state === 'failed' ? `it failed; ${resumeLift(w.id)} starts it again` : '');
  if (isGoalId(w.id) ? pausedByOwner(w) : w.state === 'paused' && w.summary === pausedOutcome(BY_YOU)) return pausedSaid(w.id, ok(''));
  return (w.state === 'paused' || w.state === 'blocked') && none(w.room) ? pausedOnRow(p, w.id) : p.tasks.pause(w.id);
};

/** The work of one project a phone started that goes on (`goesOn`), of those `asked` for, held: each goal whole, then each task that is in none of them. */
const pausedIn = (p: Project, asked: (id: string) => boolean = () => true): Paused => {
  const [goals, tasks] = [p.store.goals(), p.store.tasks()];
  if (!goals.ok || !tasks.ok) return [{ id: '', repo: p.repo, said: 'its work could not be read, so none of it was paused' }];
  const theirs = (w: Work): boolean => goesOn({ store: p.store, goals: goals.value }, w) && p.front.fromPhone(w.id) && asked(w.id);
  const pause = (w: Work, line: string): Paused[number] => {
    const mark = marked(p, w), done = pauseOf(p, w);
    return { id: w.id, repo: p.repo, said: [workNamed(w.id, line), done.ok ? done.value : `not paused: ${done.error}`, mark].filter((s) => s !== '').join(' · ') };
  };
  const whole = goals.value.filter(theirs), within = new Set<string | null>(whole.map((g) => g.id));
  return [...whole.map((g) => pause(g, g.line)), ...tasks.value.filter((t) => theirs(t) && !within.has(t.goalId)).map((t) => pause(t, t.brief))];
};

/** A project that is not open: nothing of it runs, so a pause is its rows', which its next opening finds. */
const unopened = (whole: Store, shared: EventBus, repo: string): Project => {
  const store = forRepo(whole, repo), bus = shared.forRepo(repo);
  const pause = (id: string, why = BY_YOU): Result<string, string> => {
    // An agent's row is never paused: it is closed, and opening it again takes up its session.
    if (none(taskIn(store, id)?.room)) return pausedOnRow({ store, bus }, id, why);
    return pausedSaid(id, store.updateTask(id, { lastAction: CLOSED_ROW }));
  };
  const rowsOf = (goalId: string): ReturnType<Parameters<typeof createOwnerPause>[0]['rowsOf']> => {
    const rows = store.goalTasks(goalId);
    return rows.ok ? rows.value : [];
  };
  const goals = createOwnerPause({
    store, bus, rowsOf, rowOf: (id) => goalIn(store, id) ?? null, asked: new Set(), carryOn: () => undefined,
    tasks: { pause, hold: () => false, resume: () => Promise.resolve(err('its project is not open')) },
  });
  return { repo, store, bus, tasks: { pause: (id) => (isGoalId(id) ? goals.pause(id) : pause(id)) }, front: ownWorkIn(() => store, () => undefined) };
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

/** The projects with work that goes on (`goesOn`) that `known` does not name. */
const elsewhere = (store: Store, known: (repo: string) => boolean): Result<readonly string[], string> => {
  const [goals, tasks] = [store.goals(), store.tasks()];
  if (!goals.ok || !tasks.ok) return err('the work of the projects that are not open could not be read, so none of it was paused');
  const repos = [...goals.value, ...tasks.value].filter((w) => goesOn({ store, goals: goals.value }, w)).map((w) => w.repo ?? '');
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
  const tasksOf = (id: string): readonly string[] => { const rows = isGoalId(id) ? o.store.goalTasks(id) : ok([]); return rows.ok ? rows.value.map((t) => t.id) : []; };
  /** What `first` does not hold yet, held too. */
  const all = (moving: readonly string[], first: Paused): Paused => {
    const whole = new Set(first.flatMap((w) => (isGoalId(w.id) ? [w.id, ...tasksOf(w.id)] : []))), seen = new Set([...whole, ...first.map((w) => w.id)]);
    const here = open(), rest = elsewhere(o.store, (repo) => here.some((b) => b.repo === repo) || moving.some((at) => sameKey(at, repo) || insidePath(at, repo)));
    return [...moving.map((at) => ({ id: '', repo: at, said: 'still opening or closing, so its work was not paused: the board shows it' })), ...here.flatMap((b) => pausedIn(b, (id) => !seen.has(id))), ...(rest.ok ? rest.value.flatMap((repo) => pausedIn(unopened(o.store, o.bus, repo), (id) => !whole.has(id))) : [{ id: '', repo: 'elsewhere', said: rest.error }])].filter((w) => !seen.has(w.id));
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
      // What is open is paused before the wait; the look after it adds what the first could not reach.
      const first = open().flatMap((b) => pausedIn(b)).filter((w) => w.id !== ''), work = [...first, ...all(await stillMoving(o.repos, o.waitMs ?? MOVING_MS), first)];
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
  return `Work a phone started, for you to resume, stop or land in Briefy:\n${work.map((w) => `  ${w.repo}: ${w.said}`).join('\n')}`;
};
/** What the terminal prints of it: first that the phone is cut off, whatever else could not be done. */
export const renewedSaid = ({ work, left }: Renewed): string => `${CUT}${left === '' ? '' : ` Not all of it was done: ${left}. Run briefy pair --new again to finish it.`} ${workSaid(work)}\n`;
