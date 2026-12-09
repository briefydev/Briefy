// The daemon boilerplate the socket evals need: a shared boot, a repo attached to it, the `Repos` the router is
// built from, and the serve loop on a unix socket of its own. Extracted because E71 and E75 both stand a real
// daemon up, and three lines of it repeated is three lines jscpd is right about (R7); the socket half joined it
// when E90 connected the real client to the same wire.
import { createServer, type Server, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { attachRepo, bootShared, type BootOptions, type Shared } from '../harness/boot.js';
import { closeRepos, createRepos, type Repos, type ReposOptions } from '../harness/repos.js';
import { firstRun } from '../harness/first-run.js';
import type { Handler } from '../harness/handlers.js';
import { fanOut, router, serve, type Wire } from '../harness/serve.js';
import type { Stamped } from '../core/events.js';
import { NO_AUTH } from './scripted.js';
import { allPass, ratio, reportChecks, sampleOf, type EvalCase, type Sample } from './kit.js';
import type { Group } from './runner.js';

/** No database, no login, no pool: an eval that boots a daemon is asking about the wire, not about workers. */
const EVAL_BOOT = { db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null } as const;

/** One check: the case it belongs to, what it says, whether it held. */
export type Check = readonly [string, string, boolean];
export type Asked = Extract<Stamped, { type: 'question.asked' }>;

/** `routes`: the daemon's own calls ahead of any attachment — the first run's, where the stand asked for them. */
export type Stood = { readonly shared: Shared; readonly repos: Repos; readonly routes: ReadonlyMap<string, Handler>; readonly close: () => Promise<void> };

/** A daemon's shared half, with `cwd` attached to it. `over` is what an eval about more than the wire changes —
 *  E90 gives it scripted workers, a supervisor rung and a planner, so a task typed at the client runs to a report;
 *  every later attachment the daemon boots (a folder born a repo re-attaches) is booted with the same options,
 *  as `daemon.ts` boots its own. `repos` stands it with idle ones let go. */
export const standUp = async (cwd: string, over: Partial<Omit<BootOptions, 'cwd'>> = {}, o: { readonly firstRunHome?: string; readonly repos?: Pick<ReposOptions, 'idle'> } = {}): Promise<Stood> => {
  const boot = { ...EVAL_BOOT, ...over };
  const shared = await bootShared({ cwd, ...boot });
  if (!shared.ok) throw new Error(shared.error);
  const first = await attachRepo(shared.value, { cwd, ...boot });
  if (!first.ok) throw new Error(first.error);
  // The first run as the daemon wires it (`first-run.ts`), only where an eval asks: every other stand is a daemon
  // whose person is past their first day.
  const welcome = o.firstRunHome === undefined ? null : firstRun({ shared: shared.value, first: first.value, home: o.firstRunHome, repos: () => repos });
  const repos = createRepos({ shared: shared.value, boot, first: first.value, cwd, ...o.repos, ...(welcome === null ? {} : { bootFor: welcome.bootFor }) });
  welcome?.start();
  return {
    shared: shared.value,
    repos,
    routes: new Map(welcome?.routes),
    close: () => closeRepos(repos, shared.value),
  };
};

export type Listening = {
  readonly path: string;
  /** The server itself, for what a daemon hangs on its connections — the idle exit (`harness/idle.ts idleServer`). */
  readonly server: Server;
  /** The daemon's death as the wire sees it (T36): every connection cut, the server closed, the path kept for a
   *  daemon started again on it — `listen(stood, prefix, path)`. */
  readonly kill: () => Promise<void>;
  readonly close: () => Promise<void>;
};

/** The daemon's serve loop on a unix socket, the way `daemon.ts` stands it up: the router over `repos`, one
 *  `Wire` per connection, every bus event fanned out. A socket of its own under a fresh temp directory, removed
 *  on close: a run that died leaves nothing behind that the next one trips over (R20 review). Short enough for a
 *  unix socket path. `close` takes the fan-out and the server down; the daemon itself is the caller's to stop.
 *  `again` is a path a killed daemon listened on, listened on once more (T36): the client that lost it finds it. */
export const listen = async (stood: Stood, prefix: string, again?: string): Promise<Listening> => {
  const routed = router(stood.repos).route;
  // The production daemon owns this spanning route even when no first-run flow is active.
  const spanning = new Map(stood.routes);
  spanning.set('repos.list', () => Promise.resolve(stood.repos.rows()));
  const route: typeof routed = (method, params) => spanning.get(method) ?? routed(method, params);
  const clients = new Map<Socket, Wire>();
  const server = createServer((socket) => {
    const w: Wire = { repo: '' };
    clients.set(socket, w);
    socket.on('close', () => {
      clients.delete(socket);
    });
    serve(socket, route, w);
  });
  const dir = again === undefined ? await mkdtemp(join(tmpdir(), prefix)) : dirname(again);
  const path = again ?? join(dir, 's.sock');
  await rm(path, { force: true });
  // A socket that cannot be bound (a path too long, a sandbox's refusal) rejects, never a stand that waits forever.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const off = stood.shared.bus.subscribe((e) => {
    fanOut(clients, e);
  });
  const down = async (): Promise<void> => {
    off();
    for (const socket of clients.keys()) socket.destroy();
    await new Promise<void>((r) => {
      server.close(() => {
        r();
      });
    });
  };
  return {
    path,
    server,
    kill: down,
    close: async () => {
      await down();
      await rm(dir, { recursive: true, force: true });
    },
  };
};

/** A daemon stood up and listening, the way E90 and E91 both need one: the review loop off — it is E27's subject,
 *  and every scripted boot turns it off (`scripted.ts`); left on, the reviewer's own push card went up as a goal
 *  was planned and stood **over** the plan card, and `2` took the reviewer's answer — then the serve loop on a
 *  socket of its own. The mode is the config's, so every attachment the daemon boots later reads it too. */
export const standListening = async (cwd: string, over: Partial<Omit<BootOptions, 'cwd'>>, prefix: string, o: { readonly firstRunHome?: string } = {}): Promise<{ readonly stood: Stood; readonly socket: Listening }> => {
  const stood = await standUp(cwd, over, o);
  await stood.repos.all()[0]?.tasks.setReviewMode('off');
  return { stood, socket: await listen(stood, prefix) };
};

/** How many checks a case had, and how many held — the two columns both of these evals report. */
export type Metrics = { readonly steps: number; readonly held: number };

/** Checks in, one scored candidate out: the per-case roll-up both evals do identically. Each `Check` names the
 *  case it belongs to, so a case with several claims passes only when every one of them held. */
export const scoreChecks = (o: { readonly evalId: string; readonly candidate: string; readonly title: string; readonly cases: readonly EvalCase[]; readonly results: readonly Check[] }): readonly Group<Metrics>[] => {
  const { passed } = reportChecks(o.title, o.results.map(([, label, held]): readonly [string, boolean] => [label, held]));
  const samples: Sample<Metrics>[] = o.cases.map((c) => {
    const mine = o.results.filter(([caseId]) => caseId === c.id).map(([, , held]) => held);
    return sampleOf({ evalId: o.evalId, candidate: o.candidate, caseId: c.id, ok: mine.length > 0 && mine.every(Boolean), metrics: { steps: mine.length, held: mine.filter(Boolean).length } });
  });
  return [allPass(o.candidate, samples, { steps: ratio(passed, o.results.length) })];
};
