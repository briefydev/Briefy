// Which hosts a jailed worker — Briefy's, or your own CLI in a room — may reach through the jail's proxy (rooms task row
// 6; the owner's call, 2026-09-27: ask on a card). Through without a card: the list (`workers/egress.ts`) and a host
// allowed always for this repo (a grant, listed and revoked with the rest) — never without a record: a worker's first reach
// of each site and port is a task alert (and a caller's without its worker's password, on no task), a grant's drawn as a
// permission grant's is (`permissions.ts sayGranted`), the list's kept in the trace only. Any other host is a card, and
// the card waits for your breakpoint like every other: allow once (for that worker's life), always for this repo, or no —
// and a no holds for that worker, so it is never asked twice.
// **One decision per site and port** (front-door E4, C4 "answering once wakes all legitimate dependents"): a card is up for a
// site and port at most once in a repo. Another task wanting it waits on that card: "always for this repo" lets it through with
// the one answer, and "once" or "no" stay the worker's they were said to — that task is asked after, on its own card.
// **A card goes with its task**: once that has ended — done, failed, stopped, dismissed, merged — or its worker is let go
// and it runs on no other, the card comes down, what waited on it is refused, and no answer is a grant. Nobody said
// no: nothing is kept, and a task waiting behind the card is asked on its own. A pause, a hand-over and a restart end nothing.
// **A site follows the dial in force** (the owner, 2026-11-29: host cards follow the dial): under full-auto really taken —
// never shadow — a new site goes through with no card and is said, once per worker, site and port: a granted alert on the
// task's row and a `supervisor.decided` line. No "always" grant is written. A task that has read a secret asks still. A
// card up when full-auto is taken comes down as allowed. A kept "never ask me" does not let a site through: who typed it
// is not kept on its row yet, and an agent's or a script's line must never open the network.
import { GRANT } from '../core/budgets.js';
import type { Config } from '../core/config.js';
import type { EventBus, Stamped } from '../core/events.js';
import { LIFECYCLE } from '../core/lifecycle.js';
import { log } from '../core/log.js';
import { attempt } from '../core/result.js';
import { siteOf } from '../core/site.js';
import type { Store } from '../memory/store.js';
import { EGRESS_RULES, onList, TUNNELS_PER_WORKER, type Egress, type EgressPolicy, type EgressRules } from '../workers/egress.js';
import { egressThrough } from '../workers/egress-link.js';
import { ownAnswer, WITHDRAWN, type Asker } from './ask.js';

export const ONCE = 'allow once';
export const ALWAYS = 'always for this repo';
const NO = 'no';
const HTTPS = 443;
const HTTP = 80;
/** The tool an egress grant is recorded under: its target is the site and port. */
const TOOL = 'egress';

const destinationOf = (host: string, port: number): string => `${host.includes(':') ? `[${host}]` : host}:${String(port)}`;

export type EgressDeps = { readonly store: Pick<Store, 'grant' | 'matchGrant' | 'task' | 'tasks'>; readonly asker: Pick<Asker, 'ask' | 'withdraw'> & Partial<Pick<Asker, 'pending'>>; readonly bus: Pick<EventBus, 'emit' | 'subscribe'>; readonly repo: string; /** How the proxy holds each worker to its own (`egressRulesOf`); absent, Briefy's own. */ readonly rules?: EgressRules;
  /** Full-auto in force (`shadow.ts inForce`): taken, never shadow. Absent, a site always asks. */ readonly fullAuto?: () => boolean;
  /** The secret a task has read, or null (`permissions.ts taintOf`). Absent, every task reads as tainted. */ readonly tainted?: (taskId: string) => string | null };
type Requester = { readonly workerId: string; readonly taskId: string | null; readonly port: number; readonly plain: boolean };

/** The proxy's rules as the config says them (scale step 2): each worker's password, its tunnels' limit, and each
 *  worker held to a port of its own and its doors. */
export const egressRulesOf = (scale: Config['scale']): EgressRules => ({ tokens: scale.egressTokens, tunnels: scale.tunnels ?? TUNNELS_PER_WORKER, pin: scale.pinLocal });

/** The task a worker is running now, where it is running one: named on the card. */
const taskOf = (store: EgressDeps['store'], workerId: string): string | null => {
  const rows = store.tasks();
  return (rows.ok ? rows.value.find((r) => r.workerId === workerId && r.state === 'running') : undefined)?.id ?? null;
};

const UNFINISHED: ReadonlySet<string> = new Set(LIFECYCLE.task.unfinished);
/** Whether a task is over for good, or stopped by you and only winding down. One that cannot be read is not said to be. */
const isOver = (store: EgressDeps['store'], taskId: string): boolean => {
  const row = store.task(taskId);
  return row.ok && (row.value === null || !UNFINISHED.has(row.value.state) || (row.value.stopReason ?? '') !== '');
};
const ENDS: ReadonlySet<string> = new Set(['task.done', 'task.failed', 'task.dismissed', 'task.merged']);
const isKill = (e: Stamped): boolean => e.type === 'task.alert' && e.kind === 'kill';
/** Whether this event ends this task: a kill too, yours or a watch's. A room's `/done` as well: its CLI, still open, is
 *  refused this once and asks again on a card that names no task, which nothing takes down. */
const endsTask = (e: Stamped, taskId: string): boolean => 'taskId' in e && e.taskId === taskId && (ENDS.has(e.type) || isKill(e));
/** The key a task's cards go up under, for its end alone to take down. Never its run's (`stopsWithTask`): such a card holds
 *  a pause and a tell behind it — and this one has no clock — and comes down when a room is at work again or the daemon stops. */
const cardsOf = (taskId: string): string => `egress:${taskId}`;
/** A task's end as whoever waits on its card hears it: refused at once, though the card's own closing cannot be written
 *  (a full or locked store) — else every later worker wanting the site would wait behind a card nobody can answer. */
type Gone = { readonly ended: Promise<string>; readonly end: () => void; /** Full-auto was taken while it was up. */ readonly allow: () => void; /** Shown its whole clock, and nobody answered. */ readonly lapse: () => void };
/** The answers a card takes when full-auto is taken under it, or its clock runs out: nobody's words, so no option a
 *  person can pick. */
const LIFTED = '\u0000full-auto';
const LAPSED = '\u0000not answered';
const goneOf = (): Gone => {
  let settle: (answer: string) => void = () => undefined;
  const ended = new Promise<string>((resolve) => { settle = resolve; });
  return { ended, end: () => { settle(WITHDRAWN); }, allow: () => { settle(LIFTED); }, lapse: () => { settle(LAPSED); } };
};
/** Whoever waits behind another task's card, woken when full-auto is taken: its own value, never a card's answer. */
const WOKEN = '\u0000woken';
const wakeOf = (): { readonly fired: Promise<string>; readonly fire: () => void } => {
  let fire = (): void => undefined;
  const fired = new Promise<string>((resolve) => { fire = () => { resolve(WOKEN); }; });
  return { fired, fire };
};
/** How often a site's card reads whether it is the one shown. */
const SHOWN_TICK_MS = 5_000;
/** **A new site's card waits this long while it is shown** (the owner's cards step, 2026-11-30): past it the worker goes
 *  on without that site, nothing pauses, and the task's next resume asks again. */
const SITE_CARD_MS = 180_000;
/** A card's answer as it stands for who waited on it: yes, no — or null, refused with nobody having said so. */
/** `dial`: let through now by the dial, and never kept for the worker — the dial may move down. `lapsed`: refused for the
 *  task until its next resume, kept by task and site (`lapsed`), never per worker. */
type Verdict = boolean | null | 'dial' | 'lapsed';
const verdictOf = (answer: string): Verdict => {
  if (answer === LIFTED) return 'dial';
  if (answer === LAPSED) return 'lapsed';
  return answer === ONCE || answer === ALWAYS || (ownAnswer(answer) ? false : null);
};

/** A site's card as it reads: who wants it, where, and what each answer lets through. */
const cardOf = (host: string, site: string, o: Requester): { readonly text: string; readonly outcomes: Readonly<Record<string, string>>; readonly destination: string } => {
  const who = o.taskId === null ? 'a worker' : `#${o.taskId}`;
  const destination = o.plain ? destinationOf(host, o.port) : host;
  const reach = site === host ? destination : `${site} (${destination})`;
  const scope = `${site} and its hosts on port ${String(o.port)}`;
  return { text: `${who} wants to reach ${reach}`, destination, outcomes: { [ONCE]: `${scope} for this worker's life`, [ALWAYS]: `${scope} for every worker of this repo, until you revoke it`, [NO]: 'refused — its request fails' } };
};

/** Why a host went through without a card, in the trace's words, and the alert each is kept as. */
const LIST_WHY = { kind: 'reached', words: "on Briefy's list of hosts" } as const;
const GRANT_WHY = { kind: 'granted', words: 'an "always for this repo" you gave covers it' } as const;
const DIAL_WHY = { kind: 'granted', words: 'full-auto is on' } as const;
/** Who asks as no one (`workerId` ''): the proxy knows it by no worker's password, and lets it reach the list alone. */
const NO_ONE = "a caller without its worker's password";
/** A host reached without a card, as its alert says it. */
type Reach = { readonly taskId: string; readonly kind: 'reached' | 'granted'; readonly detail: string; readonly why: string };
/** How long after a write failed before another is tried: a locked store holds the daemon's loop for seconds a try, and
 *  a connection must not pay that each. */
const RETRY_MS = 60_000;

/** `released`: a worker was let go — the cards of any task over by now come down, though its end was never said. */
export const egressPolicy = (d: EgressDeps): EgressPolicy & { readonly released: () => void; readonly stop: () => void } => {
  const said = new Map<string, boolean>();
  /** **A host reached without a card is still said** (S1, Rule of Two: a worker that read untrusted input can send out
   *  through a listed host too). Once per worker, site and port, and once per task in the same words (176 repeats, 2026-12-08). */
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
  const through = (o: { readonly host: string; readonly site: string; readonly port: number; readonly workerId: string; readonly why: typeof LIST_WHY | typeof GRANT_WHY | typeof DIAL_WHY }): true => {
    const key = `${o.workerId}\u0000${destinationOf(o.site, o.port)}`;
    if (told.has(key)) {
      keep();
      return true;
    }
    told.add(key);
    const by = o.workerId === '' ? `${NO_ONE} ` : '';
    const reach: Reach = { taskId: taskOf(d.store, o.workerId) ?? '', kind: o.why.kind, detail: `${by}reached ${destinationOf(o.site, o.port)} without asking — ${o.why.words}`, why: destinationOf(o.host, o.port) };
    const again = `${reach.taskId}\u0000${reach.detail}`; if (reach.taskId === '' || !told.has(again)) unkept.push(reach); told.add(again);
    if (o.why === DIAL_WHY) attempt(() => d.bus.emit({ type: 'supervisor.decided', taskId: reach.taskId, what: `reach ${destinationOf(o.site, o.port)} (full-auto is on)`, outcome: 'allowed', rule: '', lift: '', until: Date.now(), routine: false }));
    keep();
    if (unkept.includes(reach)) log(`egress: ${reach.detail} (${reach.why}); its record could not be written yet`);
    return true;
  };
  /** The card up for each site and port, and the task (or worker, with none) it asks for. */
  const asking = new Map<string, { readonly by: string; readonly taskId: string | null; readonly key: string; readonly answer: Promise<string>; readonly gone: Gone }>();
  const over = (taskId: string | null): boolean => taskId !== null && isOver(d.store, taskId);
  /** Each card's own key, so its clock or the dial takes down that card alone and never the task's others. */
  let raised = 0;
  /** The sites a task's card lapsed on, by task (the review of #543: never per worker, which a rotation leaves behind):
   *  refused with no card until the task's next resume. */
  const lapsed = new Map<string, Set<string>>();
  /** Wakes whoever waits behind another task's card when full-auto is taken: the dial may let them through now. */
  let wake = wakeOf();
  /** **A site's card, on a clock that counts only while it is shown** (the skeptic's r1 cards-7): the head of the cards
   *  waiting here, which every client draws first. Past `SITE_CARD_MS` of that it lapses. A client cannot yet say
   *  which card it shows, so a card behind another counts none of its wait. */
  const clockOf = (id: string, gone: Gone): (() => void) => {
    let shown = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const head = d.asker.pending?.()[0]?.questionId;
      if (head === undefined || head === id) shown += now - last;
      last = now;
      if (shown >= SITE_CARD_MS) gone.lapse();
    }, SHOWN_TICK_MS);
    timer.unref();
    return () => { clearInterval(timer); };
  };
  /** Whether the dial lets this task's site through: full-auto in force, and a task that has read no secret. */
  const byDial = (taskId: string | null): boolean => taskId !== null && d.fullAuto?.() === true && d.tainted?.(taskId) === null;
  const takeDown = (key: string, gone: Gone, cause?: 'stopped'): void => {
    attempt(() => d.asker.withdraw(key, cause));
    gone.end();
  };
  /** **A card closed by nobody's words**: full-auto taken under it lets the site through and says so; its clock run out
   *  sends the worker on without it, said on the row, until the task's next resume. */
  const nobodys = (answer: string, o: { readonly host: string; readonly site: string; readonly destination: string; readonly port: number; readonly workerId: string; readonly taskId: string; readonly key: string }): string => {
    attempt(() => d.asker.withdraw(o.key));
    if (answer === LIFTED) {
      through({ host: o.host, site: o.site, port: o.port, workerId: o.workerId, why: DIAL_WHY });
      return LIFTED;
    }
    lapsed.set(o.taskId, new Set([...(lapsed.get(o.taskId) ?? []), destinationOf(o.site, o.port)]));
    attempt(() => d.bus.emit({ type: 'task.alert', taskId: o.taskId, kind: 'skipped', detail: `went on without ${o.site}: nobody answered its card — /resume ${o.taskId} asks again`, why: o.destination }));
    return LAPSED;
  };
  /** The card for one worker, site and port, asked once however many connections — and hosts of it — wait on it. */
  const ask = async (host: string, site: string, o: Requester & { readonly gone: Gone; readonly key: string }): Promise<string> => {
    const { workerId, taskId } = o;
    const { text, outcomes, destination } = cardOf(host, site, o);
    const leave = taskId === null ? undefined : d.bus.subscribe((e) => { if (endsTask(e, taskId)) takeDown(o.key, o.gone, isKill(e) ? 'stopped' : undefined); });
    const id = `${o.key}:card`;
    const card = d.asker.ask(text, [ONCE, ALWAYS, NO], { ...(taskId === null ? {} : { id, taskId, stopsWithTurn: o.key }), outcomes });
    const stop = taskId === null ? () => undefined : clockOf(id, o.gone);
    const answer = await Promise.race([card, o.gone.ended]).finally(() => { leave?.(); stop(); });
    // Answered as its task ended: nothing is left to let through, and no grant is made.
    if (over(taskId)) return WITHDRAWN;
    if (taskId !== null && (answer === LIFTED || answer === LAPSED)) return nobodys(answer, { host, site, destination, port: o.port, workerId, taskId, key: o.key });
    const now = Date.now();
    if (answer === ALWAYS) d.store.grant({ repo: d.repo, tool: TOOL, target: destinationOf(site, o.port), createdAt: now, expiresAt: now + GRANT.ttlMs, source: `egress:${workerId}` });
    return answer;
  };
  /** A grant for this port; old host-only grants retain their original web ports, never an arbitrary port. */
  const granted = (site: string, host: string, port: number): boolean =>
    [...new Set([destinationOf(site, port), destinationOf(host, port), ...(port === HTTP || port === HTTPS ? [site, host] : [])])].some((target) => {
      const g = d.store.matchGrant({ repo: d.repo, tool: TOOL, target, now: Date.now() });
      return g.ok && g.value !== null;
    });
  const dialled = (host: string, site: string, o: Requester): 'dial' => { through({ host, site, port: o.port, workerId: o.workerId, why: DIAL_WHY }); return 'dial'; };
  /** What a card's answer is to one who waited on it: its own answer where it asked it, else the repo's grant or the dial
   *  where they let it through — or undefined, to ask its own. */
  const afterCard = (answer: string, w: { readonly own: boolean; readonly host: string; readonly site: string; readonly o: Requester }): Verdict | undefined => {
    const { host, site, o } = w;
    if (w.own) return verdictOf(answer);
    if (over(o.taskId)) return null;
    if (granted(site, host, o.port)) return through({ host, site, port: o.port, workerId: o.workerId, why: GRANT_WHY });
    return byDial(o.taskId) ? dialled(host, site, o) : undefined;
  };
  /** **One open card per site and port** (front-door E4): a task whose worker was replaced while its card was up — a rotation, a
   *  resume — asked again under the new worker's name, and #2085 had four cards up for one site at once (2026-10-27).
   *  The same task joins the card that is up and takes its answer; what it answered is kept per worker, so "allow once"
   *  holds for the life of the worker it was said to. Another task waits for it, then goes through on the repo's grant
   *  where the answer made one, else asks its own — unless it ended while it waited. Null is a refusal nobody said. */
  const decide = async (host: string, site: string, o: Requester): Promise<Verdict> => {
    const by = o.taskId ?? o.workerId;
    const scope = destinationOf(site, o.port);
    for (let up = asking.get(scope); up !== undefined; up = asking.get(scope)) {
      const answer = await Promise.race([up.answer.catch(() => WITHDRAWN), wake.fired]);
      if (answer !== WOKEN && asking.get(scope) === up) asking.delete(scope);
      const settled = answer === WOKEN ? (byDial(o.taskId) ? dialled(host, site, o) : undefined) : afterCard(answer, { own: up.by === by, host, site, o });
      if (settled !== undefined) return settled;
    }
    if (over(o.taskId)) return null;
    const gone = goneOf();
    raised += 1;
    const key = o.taskId === null ? '' : `${cardsOf(o.taskId)}:${String(Date.now())}:${String(raised)}`;
    const open = { by, taskId: o.taskId, key, answer: ask(host, site, { ...o, gone, key }), gone };
    asking.set(scope, open);
    return verdictOf(await open.answer.finally(() => { if (asking.get(scope) === open) asking.delete(scope); }));
  };
  const released = (): void => {
    for (const { taskId, key, gone } of [...asking.values()]) if (taskId !== null && isOver(d.store, taskId)) takeDown(key, gone);
  };
  // **Full-auto taken under an open card** (the skeptic's cards2-1): the switch said live, or the dial moved while it was,
  // and the dial in force reads full-auto — never a move into shadow, which reads as the position below it.
  const stop = d.bus.subscribe((e) => {
    // A resumed task is asked again for each site its card lapsed on.
    if (e.type === 'task.resumed') lapsed.delete(e.taskId);
    if (!((e.type === 'shadow.changed' && e.state === 'live') || e.type === 'profile.changed')) return;
    for (const { taskId, gone } of [...asking.values()]) if (byDial(taskId)) gone.allow();
    const woken = wake;
    wake = wakeOf();
    woken.fire();
  });
  /** What lets a site through or keeps it out with no card: a grant, the dial, a lapse this task has not resumed past. */
  const withoutCard = (w: { readonly host: string; readonly site: string; readonly port: number; readonly workerId: string; readonly taskId: string | null }): boolean | undefined => {
    const { host, site, port, workerId, taskId } = w;
    if (granted(site, host, port)) return through({ host, site, port, workerId, why: GRANT_WHY });
    if (byDial(taskId)) return through({ host, site, port, workerId, why: DIAL_WHY });
    return taskId !== null && lapsed.get(taskId)?.has(destinationOf(site, port)) === true ? false : undefined;
  };
  const allows: EgressPolicy = async ({ host, workerId, port }) => {
    const plain = port !== undefined;
    const listed = onList(host, port);
    port ??= HTTPS;
    const site = siteOf(host);
    if (listed) return through({ host, site, port, workerId, why: LIST_WHY });
    if (workerId === '') return false;
    const key = `${workerId}\u0000${destinationOf(site, port)}`;
    // What the worker was told comes first: an install's hundreds of connections never read every task row (the review).
    const known = said.get(key);
    if (known !== undefined) return known;
    const taskId = taskOf(d.store, workerId);
    const without = withoutCard({ host, site, port, workerId, taskId });
    if (without !== undefined) return without;
    const allowed = await decide(host, site, { workerId, taskId, port, plain });
    if (allowed === null || allowed === 'lapsed') return false;
    if (allowed === 'dial') return true;
    said.set(key, allowed);
    return allowed;
  };
  return Object.assign(allows, { released, stop });
};

/** The daemon's egress proxy for one repo's workers, on this policy (`workers/egress.ts`). */
export const egressOn = (d: EgressDeps): Egress => {
  const policy = egressPolicy(d);
  const proxy = egressThrough(policy, d.rules ?? EGRESS_RULES);
  // The policy's listener goes with the proxy: a body swapped out leaves no policy reacting to the dial (the review of #543).
  return { ...proxy, release: (workerId) => { proxy.release?.(workerId); policy.released(); }, close: () => { proxy.close?.(); policy.stop(); } };
};
