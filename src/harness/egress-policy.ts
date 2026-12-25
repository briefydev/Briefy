// Which hosts a jailed worker — Briefy's, or your own CLI in a room — may reach through the jail's proxy , and the
// checks of its work after it (`checks`). Through without a card: the list (`workers/egress.ts`) and a host allowed always
// for this repo (a grant, listed and revoked with the rest) — never without a record: a first reach of each site and port
// is a task alert (and a caller's without its worker's password, on no task), a grant's drawn as a permission grant's is
// (`permissions.ts sayGranted`), the list's kept in the trace only. Any other host is a card, on every dial: allow once (for
// that worker's life), always for this repo, any site for this task, or no, which holds for that worker. **One card per site
// and port in a repo**: another task wanting it waits on that card, goes through on its "always", and else is asked on its own.
// **A card goes with its task**: once that has ended, or its worker is let go and it runs on no other, the card comes down
// and what waited on it is refused, with no answer kept. A pause, a hand-over and a restart end nothing.
import { isIP } from 'node:net';
import { GRANT_LASTS, SITE_CARD_MS, WORKER } from '../core/budgets.js';
import type { Config } from '../core/config.js';
import type { EventBus } from '../core/events.js';
import { log } from '../core/log.js';
import { attempt } from '../core/result.js';
import { siteOf } from '../core/site.js';
import { anySiteAnswers } from '../memory/any-site.js';
import { allowSite, EGRESS_GRANT, siteGranted, siteTarget, type SiteAt } from '../memory/grants.js';
import type { Store } from '../memory/store.js';
import type { TaskRow } from '../memory/store-tasks.js';
import { closesTask, endsTask, isClosed, isKill, isOver } from '../memory/task-end.js';
import type { Taint } from '../tools/taint.js';
import { EGRESS_RULES, onList, TUNNELS_PER_WORKER, type Egress, type EgressAsk, type EgressPolicy, type EgressRules } from '../workers/egress.js';
import { checksReachBy, type CheckReach } from '../workers/check-door.js';
import { isCodeHost } from '../workers/code-host-door.js';
import { egressThrough } from '../workers/egress-link.js';
import { installsOf } from '../workers/scratch.js';
import { ownAnswer, WITHDRAWN, type Asker } from './ask.js';

export const ONCE = 'allow once';
export const ALWAYS = 'always for this repo';
/** Kept until the task's work lands or is given up, or it reads a secret, a restart between or not (`any-site.ts`). Offered only on a card of a task's. */
export const ANY = 'any site for this task';
const NO = 'no';
const HTTPS = 443;

export type EgressDeps = { readonly store: Pick<Store, 'grant' | 'grants' | 'matchGrant' | 'revokeGrant' | 'events' | 'onRow' | 'task' | 'tasks' | 'goalTasks'>; readonly asker: Pick<Asker, 'ask' | 'withdraw'> & Partial<Pick<Asker, 'pending' | 'answer'>>; /** What a task has read that is a secret; absent, `ANY` is never offered. */ readonly taint?: Pick<Taint, 'recall' | 'state' | 'watch'>; readonly bus: Pick<EventBus, 'emit' | 'subscribe'>; readonly repo: string; /** How the proxy holds each worker to its own (`egressRulesOf`); absent, Briefy's own. */ readonly rules?: EgressRules };
/** A check that asks: the task its reach is said on, and the task or goal whose work it runs. */
type ByCheck = { readonly taskId: string; readonly work: string; /** Its run waits on no card any more. */ readonly unasked?: (() => boolean) | undefined };
type Requester = { readonly workerId: string; readonly taskId: string | null; readonly port: number; readonly tunnel?: true | undefined; readonly plain: boolean; readonly check?: ByCheck | undefined };

/** The proxy's rules as the config says them (scale step 2): each worker's password, its tunnels' limit, and each
 *  worker held to a port of its own and its doors. */
export const egressRulesOf = (scale: Config['scale']): EgressRules => ({ tokens: scale.egressTokens, tunnels: scale.tunnels ?? TUNNELS_PER_WORKER, pin: scale.pinLocal });

/** The task a worker is running now, where it is running one: named on the card. */
const taskOf = (store: EgressDeps['store'], workerId: string): string | null => {
  const rows = store.tasks();
  return (rows.ok ? rows.value.find((r) => r.workerId === workerId && r.state === 'running') : undefined)?.id ?? null;
};

/** The key a task's cards go up under, for its end alone to take down. Never its run's (`stopsWithTask`): such a card holds
 *  a pause and a tell behind it — and this one has no clock — and comes down when a room is at work again or the daemon stops. */
const cardsOf = (taskId: string): string => `egress:${taskId}`;
/** A task's end as whoever waits on its card hears it: refused at once, though the card's own closing cannot be written
 *  (a full or locked store) — else every later worker wanting the site would wait behind a card nobody can answer. */
type Gone = { readonly ended: Promise<string>; readonly end: () => void; /** Shown its whole clock, and nobody answered. */ readonly lapse: () => void };
/** The answer a card takes when its clock runs out: nobody's words, so no option a person can pick. */
const LAPSED = '\u0000not answered';
const goneOf = (): Gone => {
  let settle: (answer: string) => void = () => undefined;
  const ended = new Promise<string>((resolve) => { settle = resolve; });
  return { ended, end: () => { settle(WITHDRAWN); }, lapse: () => { settle(LAPSED); } };
};
/** A card up longer than any clock leaves one, and no task's site card, whose own clock runs once it is the head. */
const unclocked = (card: ReturnType<Asker['pending']>[number], now: number): boolean => now - (card.at ?? now) > WORKER.askTimeoutMs && !card.questionId.startsWith(cardsOf(''));
/** How often a site's card reads whether it is the one shown. */
const SHOWN_TICK_MS = 5_000;
/** A card's answer as it stands for who waited on it: yes, no — or null, refused with nobody having said so. */
const verdictOf = (answer: string): boolean | null => (answer === LAPSED || !ownAnswer(answer) ? null : answer === ONCE || answer === ALWAYS);

/** A site's card as it reads: who wants it, where, and what each answer lets through, said before it is taken and after. */
const cardOf = (host: string, site: string, o: Requester, any = false): { readonly text: string; readonly covers: Readonly<Record<string, string>>; readonly destination: string } => {
  const who = o.taskId === null ? 'a worker' : `#${o.taskId}`;
  const destination = o.plain ? siteTarget(host, o.port, o.tunnel) : host;
  const reach = site === host ? destination : `${site} (${destination})`;
  const scope = `${site} and its hosts on port ${String(o.port)}${o.tunnel === true ? ', by any protocol' : ''}`;
  return { text: `${o.check === undefined ? '' : 'a check of '}${who} wants to reach ${reach}`, destination, covers: { [ONCE]: `${scope} for this worker's life, and for the checks of its work`, [ALWAYS]: `${scope} for this repo’s workers and chat, ${GRANT_LASTS} or until you revoke it`, [NO]: 'refused — its request fails', ...(any ? { [ANY]: `every site ${who} asks for by name, until its work lands, it fails or is stopped, or it reads a secret — it could send project files to any of them` } : {}) } };
};

/** Why a host went through without a card, in the trace's words, and the alert each is kept as. */
const LIST_WHY = { kind: 'reached', words: "on Briefy's list of hosts" } as const;
const OPEN_WHY = { kind: 'reached', words: 'its worker has no sandbox' } as const;
const GRANT_WHY = { kind: 'granted', words: 'an "always for this repo" you gave covers it' } as const;
const ONCE_WHY = { kind: 'granted', words: 'an "allow once" for every task of it covers it' } as const;
const ANY_WHY = { kind: 'granted', words: 'your "any site for this task" covers it' } as const;
/** Who asks as no one (`workerId` ''): the proxy knows it by no worker's password, and lets it reach the list alone. */
const NO_ONE = "a caller without its worker's password";
/** Who reached it, before its alert's words: a check, or no one; '' for the task's own worker. */
const askerOf = (o: { readonly workerId: string; readonly check?: ByCheck | undefined }): string => (o.check === undefined ? (o.workerId === '' ? `${NO_ONE} ` : '') : `a check of ${o.check.work} `);
/** A host reached without a card, as its alert says it. */
type Reach = { readonly taskId: string; readonly kind: 'reached' | 'granted'; readonly detail: string; readonly why: string };
/** How long after a write failed before another is tried: a locked store holds the daemon's loop for seconds a try, and
 *  a connection must not pay that each. */
const RETRY_MS = 60_000;

/** `released`: a worker was let go — it has its sandbox again, and the cards of any task over by now come down. */
export const egressPolicy = (d: EgressDeps): EgressPolicy & Required<Pick<Egress, 'starts'>> & { readonly released: (workerId: string) => void; readonly stop: () => void; readonly checks: (work: string) => CheckReach } => {
  const said = new Map<string, boolean>();
  /** The workers with no sandbox: the proxy holds none of what they reach, so they are not asked. */
  const opened = new Set<string>();
  /** **A host reached without a card is still said** (S1, Rule of Two: a worker that read untrusted input can send out
   *  through a listed host too). Once per worker, site and port, and once per task in the same words. */
  const told = new Set<string>();
  /** Said, and not yet kept: **a record that cannot be written is never an answer** — a throw here refused the host or
   *  ended the daemon (`core/crash.ts`). Each waits its turn and is written once, at a reach after the store takes writes. */
  const unkept: Reach[] = [];
  let tryAt = 0;
  const keep = (): void => {
    if (Date.now() < tryAt) return;
    for (let reach = unkept.shift(); reach !== undefined; reach = unkept.shift()) {
      const { detail, kind, taskId, why } = reach;
      const kept = attempt(() => d.bus.emit({ type: 'task.alert', taskId, kind, detail, why }));
      if (kept.ok && kept.value !== null) continue;
      unkept.unshift(reach);
      tryAt = Date.now() + RETRY_MS;
      return;
    }
  };
  const taskFor = (workerId: string, check?: ByCheck): string | null => check?.taskId ?? taskOf(d.store, workerId);
  const through = (o: SiteAt & { readonly site: string; readonly workerId: string; readonly check?: ByCheck | undefined; readonly why: typeof LIST_WHY | typeof OPEN_WHY | typeof GRANT_WHY | typeof ANY_WHY | typeof ONCE_WHY }): true => {
    const key = `${o.check?.work ?? ''}\u0000${o.workerId}\u0000${siteTarget(o.site, o.port, o.tunnel)}`;
    if (told.has(key)) {
      keep();
      return true;
    }
    told.add(key);
    const by = askerOf(o);
    const reach: Reach = { taskId: taskFor(o.workerId, o.check) ?? '', kind: o.why.kind, detail: `${by}reached ${siteTarget(o.site, o.port, o.tunnel)} without asking — ${o.why.words}`, why: siteTarget(o.host, o.port, o.tunnel) };
    const again = `${reach.taskId}\u0000${reach.detail}`; if (reach.taskId === '' || !told.has(again)) unkept.push(reach); told.add(again);
    keep(); if (o.why === ANY_WHY) anyFor.used(reach.taskId);
    if (unkept.includes(reach)) log(`egress: ${reach.detail} (${reach.why}); its record could not be written yet`);
    return true;
  };
  /** The card up for each site and port, and the task (or worker, with none) it asks for. */
  const asking = new Map<string, { readonly by: string; readonly taskId: string | null; readonly key: string; readonly check: ByCheck | undefined; readonly answer: Promise<string>; readonly gone: Gone }>();
  const over = (taskId: string | null): boolean => taskId !== null && isOver(d.store, taskId);
  /** Each card's own key, so its clock takes down that card alone and never the task's others. */
  let raised = 0;
  /** The sites a task's card lapsed on, by task, never by worker, which a rotation leaves behind: refused with no card
   *  until its worker's next call, or its resume. Those of its checks' cards apart, and until the resume alone. */
  const lapsed = new Map<string, Set<string>>(), ofChecks = new Map<string, Set<string>>();
  const isLapsed = (taskId: string | null, at: string, check?: ByCheck): boolean => taskId !== null && (check === undefined ? [lapsed] : [lapsed, ofChecks]).some((sites) => sites.get(taskId)?.has(at) === true);
  /** An answer as the worker is told it: null, no answer rather than a no, only where its card lapsed. */
  const toldAs = (allowed: boolean | null, ...at: Parameters<typeof isLapsed>): boolean | null => allowed ?? (isLapsed(...at) ? null : false);
  /** **A site's card, on a clock that counts only while it is shown**: the head of the cards waiting here, which every
   *  client draws first. Past `SITE_CARD_MS` of that it lapses. One behind another counts none of its wait — but for a
   *  check's, which holds a lane every repo's checks share, and one behind a card with no clock, which has no end. */
  const clockOf = (id: string, { gone, check }: Pick<Requester, 'check'> & { readonly gone: Gone }): (() => void) => {
    let shown = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const head = d.asker.pending?.()[0];
      if (check !== undefined || head === undefined || head.questionId === id || unclocked(head, now)) shown += now - last;
      last = now;
      if (shown >= SITE_CARD_MS) gone.lapse();
    }, SHOWN_TICK_MS);
    timer.unref();
    return () => { clearInterval(timer); };
  };
  const takeDown = (key: string, gone: Gone, cause?: 'stopped'): void => { attempt(() => d.asker.withdraw(key, cause)); gone.end(); };
  /** **A card closed by nobody's words**: every task that waited on it goes on without the site, each said on its row. */
  const nobodys = (o: Omit<SiteAt, 'host'> & { readonly site: string; readonly destination: string; readonly taskId: string; readonly check?: ByCheck | undefined }): null => {
    const sites = o.check === undefined ? lapsed : ofChecks;
    sites.set(o.taskId, new Set([...(sites.get(o.taskId) ?? []), siteTarget(o.site, o.port, o.tunnel)]));
    attempt(() => d.bus.emit({ type: 'task.alert', taskId: o.taskId, kind: 'skipped', detail: `went on without ${o.site}: nobody answered its card — ${o.check === undefined ? 'its next command that wants it' : `/resume ${o.taskId}`} asks again`, why: o.destination }));
    return null;
  };
  /** The tasks you said `ANY` to. */
  const anyFor = anySiteAnswers(d);
  /** Whether `ANY` may cover this: a site by name, over https or plain http, never an address or this machine's own, for a task that has read no
   *  secret, nor may have — what leaves after one is asked about site by site. */
  const mayCover = (taskId: string | null, { host, tunnel }: Pick<SiteAt, 'host' | 'tunnel'>): taskId is string => taskId !== null && tunnel !== true && isIP(host) === 0 && host.includes('.') && anyFor.clear(taskId);
  const anySite = (taskId: string | null, at: Pick<SiteAt, 'host' | 'tunnel'>): boolean => mayCover(taskId, at) && anyFor.stands(taskId);
  /** `ANY` said on a card: the task's other cards that offered it take it too, each site said, as nobody named it. The
   *  card's own site is let through as once — all the yes comes to where a secret was read while the card was up. */
  const openTo = (taskId: string, reach: Omit<Parameters<typeof through>[0], 'why'>): typeof ONCE => {
    if (!mayCover(taskId, reach)) return ONCE;
    if (anyFor.stands(taskId)) through({ ...reach, why: ANY_WHY });
    else anyFor.say(taskId, reach.workerId);
    for (const { questionId, options } of [...(d.asker.pending?.() ?? [])]) if (questionId.startsWith(`${cardsOf(taskId)}:`) && options.includes(ANY)) d.asker.answer?.(questionId, ANY);
    return ONCE;
  };
  /** The card for one worker, site and port, asked once however many connections — and hosts of it — wait on it. */
  const ask = async (host: string, site: string, o: Requester & { readonly gone: Gone; readonly key: string }): Promise<string> => {
    const { workerId, taskId, tunnel } = o;
    const any = mayCover(taskId, { host, tunnel });
    const { text, covers, destination } = cardOf(host, site, o, any);
    const leave = taskId === null ? undefined : d.bus.subscribe((e) => { if (endsTask(e, taskId)) takeDown(o.key, o.gone, isKill(e) ? 'stopped' : undefined); });
    const id = `${o.key}:card`;
    const card = d.asker.ask(text, Object.keys(covers), { ...(taskId === null ? {} : { id, taskId, stopsWithTurn: o.key }), consequences: covers, outcomes: covers });
    const stop = taskId === null ? () => undefined : clockOf(id, o);
    const answer = await Promise.race([card, o.gone.ended]).finally(() => { leave?.(); stop(); });
    // Answered as its task ended: nothing is left to let through, and no grant is made.
    if (over(taskId)) return WITHDRAWN;
    if (taskId !== null && answer === LAPSED) { attempt(() => d.asker.withdraw(o.key)); nobodys({ site, destination, port: o.port, tunnel: o.tunnel, taskId, check: o.check }); }
    if (any && answer === ANY) return openTo(taskId, { host, site, port: o.port, workerId, check: o.check });
    if (answer === ALWAYS) allowSite(d, { host: site, port: o.port, tunnel, source: `egress:${workerId}` });
    return answer;
  };
  /** Let through with no card, and said: a grant of the repo's, or your `ANY` for the task. */
  const passes = (w: Omit<Parameters<typeof through>[0], 'why'> & { readonly taskId: string | null }): true | undefined => {
    if (siteGranted(d.store, { repo: d.repo, host: w.host, port: w.port, tunnel: w.tunnel })) return through({ ...w, why: GRANT_WHY });
    return anySite(w.taskId, w) ? through({ ...w, why: ANY_WHY }) : undefined;
  };
  /** What a card's answer is to one who waited on it: its own answer where it asked it, else what
   *  lets it through with no card — or undefined, to ask its own. */
  const afterCard = (answer: string, w: { readonly own: boolean; readonly ofCheck: boolean; readonly host: string; readonly site: string; readonly o: Requester }): boolean | null | undefined => {
    const { host, site, o } = w;
    // A check's card nobody answered ends that check's own wait: any other goes on as if it had never been asked.
    if (answer === LAPSED && w.ofCheck && !(w.own && o.check !== undefined)) return undefined;
    if (w.own) return verdictOf(answer);
    if (over(o.taskId)) return null;
    const { taskId, port, tunnel, workerId, check } = o;
    return passes({ host, site, port, tunnel, workerId, taskId, check }) ?? (answer === LAPSED && taskId !== null ? nobodys({ site, destination: cardOf(host, site, o).destination, port, tunnel, taskId, check }) : undefined);
  };
  /** **One open card per site and port** : a task whose worker was replaced while its card was up — a rotation, a resume — joins the card that is up and takes its answer; what it answered is kept per worker, so "allow once"
   *  holds for the life of the worker it was said to. Another task waits for it, then goes through on the repo's grant
   *  where the answer made one, else asks its own — unless it ended while it waited. Null is a refusal nobody said. */
  const decide = async (host: string, site: string, o: Requester): Promise<boolean | null> => {
    const by = o.taskId ?? o.workerId;
    const scope = siteTarget(site, o.port, o.tunnel);
    for (let up = asking.get(scope); up !== undefined; up = asking.get(scope)) {
      const answer = await up.answer.catch(() => WITHDRAWN);
      if (asking.get(scope) === up) asking.delete(scope);
      const settled = afterCard(answer, { own: up.by === by, ofCheck: up.check !== undefined, host, site, o });
      if (settled !== undefined) return settled;
    }
    if (over(o.taskId) || o.check?.unasked?.() === true) return null;
    const gone = goneOf();
    raised += 1;
    const key = o.taskId === null ? '' : `${cardsOf(o.taskId)}:${String(Date.now())}:${String(raised)}`;
    const open = { by, taskId: o.taskId, check: o.check, key, answer: ask(host, site, { ...o, gone, key }), gone };
    asking.set(scope, open);
    return verdictOf(await open.answer.finally(() => { if (asking.get(scope) === open) asking.delete(scope); }));
  };
  /** A worker whose sandbox changed: what it reaches from here on is said again, as it is let through for another reason. */
  const untold = (workerId: string): void => { for (const key of told) if (key.split('\u0000')[1] === workerId) told.delete(key); };
  const released = (workerId: string): void => {
    if (opened.delete(workerId)) untold(workerId);
    for (const { taskId, key, gone } of [...asking.values()]) if (taskId !== null && isOver(d.store, taskId)) takeDown(key, gone);
    for (const taskId of anyFor.tasks()) if (isClosed(d.store, taskId)) anyFor.end(taskId);
  };
  // A resumed task is asked again for each site its card lapsed on, and so is a worker that has gone on to another call.
  const unhear = d.bus.subscribe((e) => {
    if (e.type === 'task.resumed') ofChecks.delete(e.taskId);
    if (e.type === 'task.resumed' || e.type === 'worker.tool') lapsed.delete(e.taskId);
    if ('taskId' in e && typeof e.taskId === 'string' && closesTask(e, e.taskId)) anyFor.end(e.taskId);
  });
  const stop = (): void => { unhear(); anyFor.stop(); };
  const saidKey = (workerId: string, site: string, { port, tunnel }: Pick<SiteAt, 'port' | 'tunnel'>): string => `${workerId}\u0000${siteTarget(site, port, tunnel)}`;
  const decided = async ({ host, workerId, port, tunnel }: EgressAsk, check?: ByCheck): Promise<boolean | null> => {
    const plain = port !== undefined;
    const listed = onList(host, port, tunnel);
    port ??= HTTPS;
    const site = siteOf(host);
    if (listed) return through({ host, site, port, workerId, check, why: LIST_WHY });
    // Read-only by its door on 443; what another port's protocol writes there, nothing reads.
    if (workerId === '' || (tunnel === true && isCodeHost(host))) return false;
    // What the worker was told comes first: an install's hundreds of connections never read every task row (the review).
    return said.get(saidKey(workerId, site, { port, tunnel })) ?? unsaid(host, site, { workerId, taskId: taskFor(workerId, check), port, tunnel, plain, check });
  };
  /** A site its worker was not told of yet, decided once what its task read before this process is known. */
  const unsaid = async (host: string, site: string, o: Requester): Promise<boolean | null> => {
    const { workerId, taskId, port, tunnel, check } = o, recalled = taskId === null ? undefined : anyFor.recall(taskId);
    if (recalled !== undefined) await recalled;
    if (passes({ host, site, port, tunnel, workerId, taskId, check }) === true) return true;
    if (isLapsed(taskId, siteTarget(site, port, tunnel), check)) return null;
    const allowed = await decide(host, site, o);
    // Under `ANY` nothing is kept for the worker: a secret read, or the task's end, is met at its next reach.
    if (allowed !== null && !(allowed && anySite(taskId, { host, tunnel }))) said.set(saidKey(workerNow(workerId, check), site, o), allowed);
    return toldAs(allowed, taskId, siteTarget(site, port, tunnel), check);
  };
  /** The task's worker by now: one replaced while its check's card was up leaves the answer to the next. */
  const workerNow = (workerId: string, check?: ByCheck): string => (check === undefined ? workerId : (workOf(check.taskId).at(-1)?.workerId ?? workerId));
  /** The tasks whose work a check of `work` runs: the task itself, or the goal's that write. */
  const workOf = (work: string): readonly TaskRow[] => {
    const task = d.store.task(work);
    if (!task.ok) return [];
    if (task.value !== null) return [task.value];
    const rows = d.store.goalTasks(work);
    return rows.ok ? rows.value.filter((r) => r.mode === 'implement') : [];
  };
  /** The sites every one of these tasks' workers was let through to, by your "allow once". */
  const onceOfAll = (rows: readonly TaskRow[]): readonly string[] => {
    const each = rows.map((r) => [...said].flatMap(([key, yes]) => { const [worker, at] = key.split('\u0000'); return yes && worker === r.workerId && at !== undefined ? [at] : []; }));
    return (each[0] ?? []).filter((at) => each.every((of) => of.includes(at)));
  };
  /** The task whose `ANY` its finished work still has: its own, until that is closed. A goal's branch has none. */
  const toLand = (work: string, last: TaskRow): string | null => (last.id === work && !isClosed(d.store, work) ? work : null);
  /** What a check of work nobody is asked for may reach. */
  const unasked = async ({ host, port: at, tunnel }: Omit<EgressAsk, 'workerId'>, { work, rows, last, workerId, check }: { readonly work: string; readonly rows: readonly TaskRow[]; readonly last: TaskRow; readonly workerId: string; readonly check: ByCheck }): Promise<boolean> => {
    const port = at ?? HTTPS, site = siteOf(host), reach = { host, site, port, tunnel, workerId, check };
    if (tunnel === true && isCodeHost(host)) return false;
    if (onList(host, at, tunnel)) return through({ ...reach, why: LIST_WHY });
    await anyFor.recall(work);
    return passes({ ...reach, taskId: toLand(work, last) }) ?? (onceOfAll(rows).includes(siteTarget(site, port, tunnel)) && through({ ...reach, why: ONCE_WHY }));
  };
  /** **What the checks of one task's or goal's work may reach** (`workers/check-door.ts`): what its worker may. An
   *  unfinished task's check asks on that task's card. Nobody is asked for work that is over, nor for a goal's branch: there the
   *  list, the repo's grants, a site every task of it was let through to once and, for a task's own work, its `ANY` are all of it. */
  const checks = (work: string): CheckReach => ({
    allows: async (ask) => {
      const rows = workOf(work), last = rows.at(-1);
      if (last === undefined) return false;
      const check = { taskId: last.id, work, unasked: ask.unasked }, workerId = last.workerId ?? '';
      if (last.id === work && workerId !== '' && !over(work)) return decided({ ...ask, workerId }, check);
      return unasked(ask, { work, rows, last, workerId, check });
    },
    refused: (host) => said.get(saidKey(workOf(work).at(-1)?.workerId ?? '', siteOf(host), { port: HTTPS })) === false,
    installs: () => { const task = workOf(work).find((row) => row.id === work); return task === undefined ? work : installsOf(task); },
    answers: () => {
      const grants = d.store.grants(d.repo), now = Date.now();
      const always = grants.ok ? grants.value.filter((g) => g.tool === EGRESS_GRANT && g.revokedAt === null && g.expiresAt > now).map((g) => g.target) : [];
      return JSON.stringify([[...new Set(always)].toSorted(), onceOfAll(workOf(work)).toSorted(), anyFor.stands(work) && !isClosed(d.store, work) && anyFor.clear(work)]);
    },
  });
  /** A worker's own reach. A check asks through `checks`: it is sandboxed once a worker with no sandbox has left. */
  const allows: EgressPolicy = (ask) => (opened.has(ask.workerId) ? Promise.resolve(through({ ...ask, site: siteOf(ask.host), port: ask.port ?? HTTPS, why: OPEN_WHY })) : decided(ask));
  const starts = (workerId: string, { open }: { readonly open?: true | undefined }): void => {
    if ((open === true) !== opened.has(workerId)) {
      untold(workerId);
      for (const key of said.keys()) if (key.startsWith(`${workerId}\u0000`)) said.delete(key);
    }
    if (open === true) opened.add(workerId); else opened.delete(workerId);
  };
  return Object.assign(allows, { released, starts, stop, checks });
};

/** The daemon's egress proxy for one repo's workers, on this policy (`workers/egress.ts`). */
export const egressOn = (d: EgressDeps): Egress => {
  const policy = egressPolicy(d);
  const proxy = egressThrough(policy, d.rules ?? EGRESS_RULES), unhand = checksReachBy(d.repo, policy.checks);
  // The policy's listener goes with the proxy: a body swapped out leaves no policy listening.
  return { ...proxy, starts: policy.starts, release: (workerId) => { proxy.release?.(workerId); policy.released(workerId); }, close: () => { proxy.close?.(); policy.stop(); unhand(); } };
};
