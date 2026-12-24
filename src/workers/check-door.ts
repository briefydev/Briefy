// What one run of a declared check may reach. Its jail opens this machine alone and one door of the daemon's proxy
// (`egress.ts`), made for that run and shut with it, under a name of its own: never its worker's, so no login door
// answers it. The door decides by the site policy of the repo, as the task or goal whose work the check runs
// (`harness/egress-policy.ts`); a run of nobody's work is let through to nothing. Code hosts are met by their own door,
// which carries reads and no push. Each host the run was refused is kept with its result. A tool that reads no proxy
// variable never calls the door, and reaches nothing.
import { AsyncLocalStorage } from 'node:async_hooks';
import { networkInterfaces } from 'node:os';
import { KILL } from '../core/budgets.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { pathId } from '../core/same-path.js';
import { codeHostDoor, codeHostReady, codeHostSealed, codeHostTrust, unguardedCodeHost } from './code-host-door.js';
import { createEgress, TUNNELS_PER_WORKER, type DoorOf, type EgressAsk, type EgressPolicy } from './egress.js';
import type { Jailed } from './jail.js';
import { authorityFrom } from './room-authority.js';

/** What the checks of one task's or goal's work may reach, read afresh at each ask. */
export type CheckReach = {
  /** Whether this host is let through; it may ask you first, unless `unasked`. */
  readonly allows: (ask: Omit<EgressAsk, 'workerId'> & { readonly unasked?: boolean }) => Promise<boolean>;
  /** The answers it goes by now, as one string: a saved result stands only while they do (`receipts.ts`). */
  readonly answers: () => string;
};
type ReachOf = (work: string) => CheckReach;
const policies = new Map<string, ReachOf>();
/** `moved`: a site was let through on answers other than those its work started with (`from`). */
type Scope = { readonly reach: CheckReach | null; readonly from: string; moved: boolean };
const running = new AsyncLocalStorage<Scope>();
const scopeOf = (reach: CheckReach | null): Scope => ({ reach, from: reach?.answers() ?? '', moved: false });

/** `repo`'s site policy decides for its checks, until what this returns is called: a later one stays. */
export const checksReachBy = (repo: string, policy: ReachOf): (() => void) => {
  const at = pathId(repo);
  policies.set(at, policy);
  return () => { if (policies.get(at) === policy) policies.delete(at); };
};
/** `run`, its checks reaching what `work` — a task's id or a goal's — may; nothing where the repo has no policy. */
export const reachingAs = <T>(repo: string, work: string, run: () => Promise<T>): Promise<T> => running.run(scopeOf(repo === '' ? null : (policies.get(pathId(repo))?.(work) ?? null)), run);
/** The answers a check started here goes by; '' where it reaches nothing. */
export const reachNow = (): string => running.getStore()?.reach?.answers() ?? '';
/** Whether a site was let through here on an answer given since: even one taken back again by now. */
export const reachMoved = (): boolean => running.getStore()?.moved === true;
/** `run`, and whether the answers it began with are all it went by. */
export const steadily = async <T>(run: () => Promise<T>): Promise<{ readonly value: T; readonly steady: boolean }> => {
  const around = running.getStore(), scope = scopeOf(around?.reach ?? null), value = await running.run(scope, run);
  if (around !== undefined && scope.moved) around.moved = true;
  return { value, steady: !scope.moved && (scope.reach?.answers() ?? '') === scope.from };
};

/** The one caller the door knows; a call without its password is refused too, and kept for no one. */
const CHECK = 'check';
/** **What a run dials itself**: this machine's loopback, and its own addresses, where a test serves too. The jail alone
 *  holds those, as it does with no door; any other machine's address goes to the door. */
const ownNames = (): string => ['localhost', '.localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', ...Object.values(networkInterfaces()).flatMap((at) => (at ?? []).filter((a) => !a.internal && a.family === 'IPv4').map((a) => a.address))].join(',');
/** What a run is refused where every door of Briefy's is taken: it runs with none, and its line says so. */
const EVERY_SITE = 'every site (no door of Briefy’s was free)';

/** The hosts a run was refused, as its check carries them; absent where there were none. */
export type RefusedHosts = { readonly refused?: readonly string[] };
/** What a red check's run was refused, in words that follow its name; '' for any other check. A fact beside the red,
 *  never a reason to read it as less than one. */
export const refusedSaid = (c: RefusedHosts & { readonly ok: boolean }): string => (c.ok || c.refused === undefined ? '' : `while it ran it was refused ${c.refused.join(', ')}`);

/** How long a run has waited on answers, waits side by side counted once: never charged to its time limit, and never more
 *  than `KILL.checkCardMs` of it. A wait ends unanswered, as a no, when that is spent or its caller has hung up. */
const waitClock = () => {
  let open = 0, since = 0, spent = 0;
  return {
    during: async (wait: Promise<boolean>, left?: AbortSignal): Promise<boolean> => {
      const rest = KILL.checkCardMs - spent - (open === 0 ? 0 : Date.now() - since), over = new AbortController();
      if (open === 0) since = Date.now();
      open += 1;
      const timer = setTimeout(() => { over.abort(); }, Math.max(rest, 0)), ends = AbortSignal.any([over.signal, ...(left === undefined ? [] : [left])]);
      try { return await Promise.race([wait, new Promise<false>((resolve) => { ends.addEventListener('abort', () => { resolve(false); }, { once: true }); if (ends.aborted) resolve(false); })]); } finally {
        clearTimeout(timer);
        open -= 1;
        if (open === 0) spent += Date.now() - since;
      }
    },
    waited: (): number => Math.min(KILL.checkCardMs, spent + (open === 0 ? 0 : Date.now() - since)),
  };
};

/** The policy of one run's door. One that fails is a no, said once: nothing else hears it, and a rejection nobody handles
 *  ends the daemon. */
const policyFor = (scope: Scope | undefined, clock: ReturnType<typeof waitClock>): EgressPolicy => {
  let said = false;
  const asked = async (reach: CheckReach, ask: EgressAsk): Promise<boolean> => {
    const answer = await tryCatch(() => reach.allows({ ...ask, unasked: clock.waited() >= KILL.checkCardMs }));
    if (!answer.ok && !said) { said = true; log(`egress: the policy could not answer for a check that asked for ${ask.host}: ${answer.error.message}`); }
    return answer.ok && answer.value;
  };
  return async (ask, left) => {
    const reach = scope?.reach ?? null;
    if (scope === undefined || reach === null || unguardedCodeHost(ask.host) || !(await clock.during(asked(reach, ask), left))) return false;
    if (reach.answers() !== scope.from) scope.moved = true;
    return true;
  };
};

/** The code hosts' door and no login's; none where the run is let through to nothing. */
const doorsFor = ({ open }: { readonly open: boolean }): DoorOf => {
  const sealed = open ? codeHostSealed() : null;
  return sealed === null ? () => null : codeHostDoor(authorityFrom(sealed));
};

/** What a run is told to trust so that door can answer it, once its file is there. */
const trustFor = async ({ open }: { readonly open: boolean }): Promise<Readonly<Record<string, string>>> => {
  if (!open) return {};
  await codeHostReady();
  return codeHostTrust();
};

type Run<T> = (at: Jailed, told: Readonly<Record<string, string>>, waited: () => number) => Promise<T>;
/** One run of a check with its door, shut again when the run ends. `run` is handed the command, wrapped in the jail that
 *  opens that door alone, the variables naming it, and the time spent waiting on an answer. A command whose jail offers
 *  no door runs as it is. */
export const atCheckDoor = async <T extends object>(jailed: Jailed, run: Run<T>): Promise<T & RefusedHosts> => {
  if (jailed.through === undefined) return run(jailed, {}, () => 0);
  const scope = running.getStore(), open = (scope?.reach ?? null) !== null, hosts = new Set<string>(), clock = waitClock();
  const door = createEgress(policyFor(scope, clock), doorsFor({ open }), { tokens: true, tunnels: TUNNELS_PER_WORKER, strict: true, refused: (host) => { hosts.add(host); } });
  try {
    const port = (await door.listening?.()) ?? 0;
    if (port === 0) return { ...(await run(jailed, {}, () => 0)), refused: [EVERY_SITE] };
    const own = ownNames(), trust = await trustFor({ open });
    const ran = await run(jailed.through(port, open), { ...door.env(CHECK), NO_PROXY: own, no_proxy: own, ...trust }, clock.waited);
    return hosts.size === 0 ? ran : { ...ran, refused: [...hosts] };
  } finally {
    door.close?.();
  }
};
