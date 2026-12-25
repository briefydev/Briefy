// What one run of a declared check may reach. Its jail opens this machine alone and one door of the daemon's proxy
// (`egress.ts`), made for that run and shut with it, under a name of its own: never its worker's, so no login door
// answers it. The door decides by the site policy of the repo, as the task or goal whose work the check runs
// (`harness/egress-policy.ts`); a run of nobody's work is let through to nothing. Code hosts are met by their own door,
// which carries reads and no push. Each host the run was refused is kept with its result. A tool that reads no proxy
// variable never calls the door, and reaches nothing: a red run's try at that is read off the system (`check-direct.ts`).
import { AsyncLocalStorage } from 'node:async_hooks';
import { networkInterfaces } from 'node:os';
import { KILL } from '../core/budgets.js';
import { log } from '../core/log.js';
import { attempt, tryCatch } from '../core/result.js';
import { pathId } from '../core/same-path.js';
import { directWatch, type DirectWatch } from './check-direct.js';
import { codeHostDoor, codeHostReady, codeHostSealed, codeHostTrust, unguardedCodeHost } from './code-host-door.js';
import { createEgress, TUNNELS_PER_WORKER, type DoorOf, type EgressAsk, type EgressPolicy } from './egress.js';
import { checkEnv } from './env.js';
import type { Jailed } from './jail.js';
import { authorityFrom } from './room-authority.js';
import type { Opened } from './sandbox-for.js';
import { secretsHidden } from '../providers/keys.js';

/** What the checks of one task's or goal's work may reach, read afresh at each ask. */
export type CheckReach = {
  /** Whether this host is let through; it may ask you first, unless `unasked` says so by then: its run waits no more. */
  readonly allows: (ask: Omit<EgressAsk, 'workerId'> & { readonly unasked?: () => boolean }) => Promise<boolean | null>;
  /** The answers it goes by now, as one string: a saved result stands only while they do (`receipts.ts`). */
  readonly answers: () => string;
  /** Whether you said no to this site for the work's own worker. A card nobody answered is no such answer. */
  readonly refused?: (host: string) => boolean;
  /** The work whose installs its runs see, in whatever checkout they run (`scratch.ts installsOf`). */
  readonly installs?: () => string;
};
type ReachOf = (work: string) => CheckReach;
const policies = new Map<string, ReachOf>();
/** `under`: the answers in force at each site let through, which a result kept or shared must rest on alone. `refused`:
 *  whether any was refused, a push included, or was not given what the work's own commands have. `of`: the work the run is
 *  for. `barred`: why its checks stay in the sandbox whatever that work ran with. `boxed`: why they run there now, though its
 *  workers did not. What is noted here is noted on the scope `around` it too. */
type Scope = { readonly reach: CheckReach | null; readonly around: Scope | undefined; readonly of: RunFor | undefined; readonly under: Set<string>; refused: boolean; barred?: string; boxed?: string };
/** The repository, and the ids of every task and goal whose work a check stands for. */
type RunFor = { readonly repo: string; readonly works: readonly string[] };
const running = new AsyncLocalStorage<Scope>();
const scopeOf = (reach: CheckReach | null, from: { readonly around?: Scope | undefined; readonly of?: RunFor | undefined }): Scope => ({ reach, around: from.around, of: from.of ?? from.around?.of, under: new Set(), refused: false });
const noted = (scope: Scope | undefined, note: (s: Scope) => void): void => { for (let s = scope; s !== undefined; s = s.around) note(s); };
/** The answers in force where they cannot be read: no site is let through then. */
const UNREAD = 'unread';
const answersOf = (scope: Scope | undefined): string => {
  const said = attempt(() => scope?.reach?.answers() ?? '');
  return said.ok ? said.value : UNREAD;
};
/** What `work` may reach in `repo`; null, nothing, where there is no policy or it fails. */
const reachOf = (repo: string, work: string): CheckReach | null => {
  const found = attempt(() => (repo === '' ? null : (policies.get(pathId(repo))?.(work) ?? null)));
  if (!found.ok) log(`egress: the checks of ${work} reach nothing, as their policy failed: ${found.error.message}`);
  return found.ok ? found.value : null;
};

/** `repo`'s site policy decides for its checks, until what this returns is called: a later one stays. */
export const checksReachBy = (repo: string, policy: ReachOf): (() => void) => {
  const at = pathId(repo);
  policies.set(at, policy);
  return () => { if (policies.get(at) === policy) policies.delete(at); };
};
/** `run`, its checks reaching what `work` — a task's id or a goal's — may; nothing where the repo has no policy. */
export const reachingAs = <T>(repo: string, work: string, run: () => Promise<T>): Promise<T> => running.run(scopeOf(reachOf(repo, work), { of: { repo, works: [work] } }), run);
/** `run`, its checks standing for all of these `works` at once: they reach nothing, as with no work named. */
export const checkedFor = <T>(repo: string, works: readonly string[], run: () => Promise<T>): Promise<T> => running.run(scopeOf(null, { of: { repo, works } }), run);
/** The first scope from here out that says it. */
const saidBy = (what: 'barred' | 'boxed'): string | undefined => { for (let s = running.getStore(); s !== undefined; s = s.around) if (s[what] !== undefined) return s[what]; return undefined; };
/** The work the checks started here stand for, and what keeps them in the sandbox. */
export const workHere = (): (RunFor & { readonly barred: string | undefined }) | undefined => { const of = running.getStore()?.of; return of === undefined ? undefined : { ...of, barred: saidBy('barred') }; };
/** The checks started from here on stay in the sandbox, whatever their work ran with. */
export const barredHere = (why: string): void => { noted(running.getStore(), (s) => { s.barred = why; }); };
/** They run in it now, though that work's own workers did not: each says so. */
export const boxedHere = (why: string): void => { noted(running.getStore(), (s) => { s.boxed = why; }); };
/** Whether you said no to each of these sites for `work`'s own worker: false where none is named or it cannot be told. */
export const refusedFor = (repo: string, work: string, sites: readonly string[]): boolean => {
  const said = attempt(() => { const reach = reachOf(repo, work); return sites.length > 0 && sites.every((site) => reach?.refused?.(site) === true); });
  return said.ok && said.value;
};
/** The answers a check started here goes by; '' where it reaches nothing. */
export const reachNow = (): string => answersOf(running.getStore());
/** Whether every site let through here was let through under these `answers`: false for one that was given in between,
 *  though it was taken back since. */
export const reachedUnder = (answers: string): boolean => [...(running.getStore()?.under ?? [])].every((a) => a === answers);
/** `run`, with whether it went by these `answers` alone (`reachedUnder`), and whether it was refused a site. */
export const steadily = async <T>(answers: string, run: () => Promise<T>): Promise<{ readonly value: T; readonly steady: boolean; readonly refused: boolean }> => {
  const around = running.getStore(), scope = scopeOf(around?.reach ?? null, { around });
  return running.run(scope, async () => {
    const value = await run();
    return { value, steady: reachedUnder(answers), refused: scope.refused };
  });
};

/** The one caller the door knows; a call without its password is refused too, and kept for no one. */
const CHECK = 'check';
/** **What a run dials itself**: this machine's loopback, and its own addresses, where a test serves too. The jail alone
 *  holds those, as it does with no door; any other machine's address goes to the door. */
const ownNames = (): string => ['localhost', '.localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', ...Object.values(networkInterfaces()).flatMap((at) => (at ?? []).filter((a) => !a.internal && a.family === 'IPv4').map((a) => a.address))].join(',');
/** What a run is refused where every door of Briefy's is taken: it runs with none, and its line says so. */
const EVERY_SITE = 'every site (no door of Briefy’s was free)';

/** The hosts a run was refused, as its check carries them; absent where there were none. `direct`: how a red run tried the
 *  network around its door (`check-direct.ts`), absent where nothing says it did. `open`: it ran with no sandbox. `boxed`: why
 *  it ran in the sandbox, though workers of the work it stands for ran with none. */
export type RefusedHosts = { readonly refused?: readonly string[]; readonly direct?: string; readonly open?: true; readonly boxed?: string };
/** What a run was refused, out of its other facts, as a copy a check or an event keeps. */
export const refusalsOf = (c: RefusedHosts): { readonly refused?: string[]; readonly direct?: string } => ({ ...(c.refused === undefined ? {} : { refused: [...c.refused] }), ...(c.direct === undefined ? {} : { direct: c.direct }) });
/** What a red check's run was refused, in words that follow its name; '' for any other check. A fact beside the red,
 *  never a reason to read it as less than one. */
export const refusedSaid = (c: RefusedHosts & { readonly ok: boolean }): string =>
  (c.ok ? [] : [...(c.boxed === undefined ? [] : [`it ran in Briefy’s sandbox: ${c.boxed}`]), ...(c.refused === undefined ? [] : [`while it ran it was refused ${c.refused.join(', ')}`]), ...(c.direct === undefined ? [] : [`this check had no direct network here, only Briefy’s proxy, and ${c.direct}`])]).join('; ');

/** How long a run has waited on answers, waits side by side counted once: never charged to its time limit, and never more
 *  than `KILL.checkCardMs` of it. A wait ends unanswered, as a no, when that is spent or its caller has hung up. */
const waitClock = () => {
  let open = 0, since = 0, spent = 0, out = false;
  // Its own timer says it is spent: read off the clock alone, one that fires a moment early would leave a little over.
  const waited = (): number => (out ? KILL.checkCardMs : Math.min(KILL.checkCardMs, spent + (open === 0 ? 0 : Date.now() - since)));
  return {
    during: async (wait: Promise<boolean>, left?: AbortSignal): Promise<boolean> => {
      const rest = KILL.checkCardMs - waited(), over = new AbortController();
      if (open === 0) since = Date.now();
      open += 1;
      const timer = setTimeout(() => { out = true; over.abort(); }, rest), ends = AbortSignal.any([over.signal, ...(left === undefined ? [] : [left])]);
      try { return await Promise.race([wait, new Promise<false>((resolve) => { ends.addEventListener('abort', () => { resolve(false); }, { once: true }); if (ends.aborted) resolve(false); })]); } finally {
        clearTimeout(timer);
        open -= 1;
        if (open === 0) spent += Date.now() - since;
      }
    },
    waited,
  };
};

/** The policy of one run's door. One that fails is a no, said once: nothing else hears it, and a rejection nobody handles
 *  ends the daemon. */
const policyFor = (scope: Scope | undefined, clock: ReturnType<typeof waitClock>): EgressPolicy => {
  let said = false;
  const asked = async (reach: CheckReach, ask: EgressAsk, left: AbortSignal | undefined): Promise<boolean> => {
    const answer = await tryCatch(async () => {
      if (!(await reach.allows({ ...ask, unasked: () => left?.aborted === true || clock.waited() >= KILL.checkCardMs }))) return false;
      const under = reach.answers();
      noted(scope, (s) => { s.under.add(under); });
      return true;
    });
    if (!answer.ok && !said) { said = true; log(`egress: the policy could not answer for a check that asked for ${ask.host}: ${answer.error.message}`); }
    return answer.ok && answer.value;
  };
  return async (ask, left) => {
    const reach = scope?.reach ?? null;
    return reach !== null && !unguardedCodeHost(ask.host) && clock.during(asked(reach, ask, left), left);
  };
};

/** The code hosts' door and no login's; none where the run is let through to nothing. */
const doorsFor = ({ open }: { readonly open: boolean }): DoorOf => {
  const sealed = open ? codeHostSealed() : null;
  return sealed === null ? () => null : codeHostDoor(authorityFrom(sealed));
};

/** What a run is told, with what to trust so that door can answer it, once its file is there. */
const trusting = async (told: Readonly<Record<string, string>>, { open }: { readonly open: boolean }): Promise<Readonly<Record<string, string>>> => {
  if (!open) return told;
  await codeHostReady();
  return codeHostTrust(told);
};

/** Why a push still unanswered when its check's time for answers is spent does not go. */
const UNANSWERED_PUSH = 'nobody answered in the time a check may wait';
const asNow = (asked: Jailed): Jailed => asked.now?.() ?? asked;
type Run<T> = (at: Jailed, told: Readonly<Record<string, string>>, waited: () => number, started?: (pid: number) => void) => Promise<T>;
/** What reads how a run tried the network around its door, once; none for a run that is not red. */
type Look = { readonly tried?: (signal?: AbortSignal) => Promise<Pick<RefusedHosts, 'direct'>> };
const lookAt = (watch: DirectWatch, ended: number): Look => ({
  tried: async (signal) => {
    try {
      const direct = signal?.aborted === true ? null : await watch.said(ended, signal);
      return direct === null ? {} : { direct };
    } finally { await watch.off(); }
  },
});
/** `run` under the watch of its door, which a red one hands on in its `tried`. */
const watched = async <T extends object>(door: number, run: (started: (pid: number) => void) => Promise<T>): Promise<T & Look> => {
  const watch = directWatch(door);
  let red = false;
  try {
    const ran = await run(watch.started);
    red = 'exit' in ran && ran.exit !== 0;
    return red ? { ...ran, ...lookAt(watch, Date.now()) } : ran;
  } finally { if (!red) await watch.off(); }
};
/** A run with what it tried around its door, read once `run` has settled and so holds nothing another run waits for. One
 *  `signal` stopped is not looked into: nobody waits for why. */
export const lookedInto = async <T extends Look>(run: Promise<T>, signal?: AbortSignal): Promise<Omit<T, 'tried'> & RefusedHosts> => {
  const { tried, ...ran } = await run;
  return { ...ran, ...(await tried?.(signal)) };
};
/** The work whose installs a run sees; undefined, its own checkout's, for a run of nobody's work. */
const installsOn = (scope: Scope | undefined): string | undefined => scope?.reach?.installs?.();
/** A check whose launch failed, so nothing of it ran. */
export class NotLaunched extends Error {}
/** One run of an open worker's check: the network is the machine's, and a push it makes asks as one of the worker's does. */
const openRun = async <T extends object>(asked: Jailed, { terminal, asYou }: Opened, run: Run<T>): Promise<T & RefusedHosts & Look> => {
  const clock = waitClock(), scope = running.getStore();
  const own = await asYou.start(checkEnv(false, terminal), { asking: {
    waits: (answer, refuse) => { void clock.during(answer.then(() => true, () => false)).then((answered) => { if (!answered) refuse(UNANSWERED_PUSH); }); },
    refused: () => { noted(scope, (s) => { s.refused = true; }); },
    apart: true,
  } }).catch((e: unknown) => { throw new NotLaunched(e instanceof Error ? e.message : String(e)); });
  try {
    // Its work can have left for the sandbox while the launch was made.
    const now = asNow(asked);
    return now.opened === undefined ? await throughDoor(now, run) : { ...await run(now, own.env, clock.waited), open: true };
  } finally { own.done(); }
};
/** What a run printed, as it is kept: an open worker's check can print the secrets of the terminal it runs in. */
export const keptSaid = <T extends { readonly stdout: string; readonly stderr: string }>({ opened }: Jailed, ran: T): T =>
  (opened === undefined ? ran : { ...ran, stdout: secretsHidden(ran.stdout), stderr: secretsHidden(ran.stderr) });

/** One sandboxed run with its door, shut again when the run ends. `run` is handed the command, wrapped in the jail that
 *  opens that door alone, the variables naming it, the time spent waiting on an answer, and what to tell its process to.
 *  A command whose jail offers no door runs as it is. A red run comes with its `tried`, for `lookedInto`. */
const throughDoor = async <T extends object>(jailed: Jailed, run: Run<T>): Promise<T & RefusedHosts & Look> => {
  const ran = await doored(jailed, run), boxed = saidBy('boxed');
  if (boxed === undefined) return ran;
  // Its red may be the sandbox's own, so it is given to no other run.
  noted(running.getStore(), (s) => { s.refused = true; });
  return { ...ran, boxed };
};
const doored = async <T extends object>(jailed: Jailed, run: Run<T>): Promise<T & RefusedHosts & Look> => {
  if (jailed.through === undefined) return run(jailed, {}, () => 0);
  const scope = running.getStore(), open = (scope?.reach ?? null) !== null, hosts = new Set<string>(), clock = waitClock();
  // A site still asked for as the run ends was never let through, though its refusal has not been answered yet.
  const policy = policyFor(scope, clock), waiting = new Set<EgressAsk>();
  const follow: EgressPolicy = (ask, left) => { waiting.add(ask); return policy(ask, left).finally(() => { waiting.delete(ask); }); };
  const refusing = <R extends object>(ran: R, refused: readonly string[]): R & RefusedHosts => {
    if (refused.length === 0) return ran;
    noted(scope, (s) => { s.refused = true; });
    return { ...ran, refused };
  };
  const door = createEgress(follow, doorsFor({ open }), { tokens: true, tunnels: TUNNELS_PER_WORKER, strict: true, refused: (host) => { hosts.add(host); } });
  try {
    const port = (await door.listening?.()) ?? 0;
    if (port === 0) return refusing(await run(jailed, {}, () => 0), [EVERY_SITE]);
    const own = ownNames(), told = await trusting({ ...door.env(CHECK), NO_PROXY: own, no_proxy: own }, { open }), at = jailed.through(port, open, installsOn(scope));
    const ran = await watched(port, (started) => run(at, told, clock.waited, started));
    return refusing(ran, [...new Set([...hosts, ...[...waiting].map((ask) => ask.host)])]);
  } finally {
    door.close?.();
  }
};

/** One run of a check, as its work stands now that its turn has come: through a door of its own, or open. */
export const atCheckDoor = async <T extends object>(asked: Jailed, run: Run<T>): Promise<T & RefusedHosts & Look> => {
  const jailed = asNow(asked);
  return jailed.opened === undefined ? throughDoor(jailed, run) : openRun(asked, jailed.opened, run);
};
