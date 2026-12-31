// Permission cards for workers (R11): ask once per tool and exact target; "always" becomes a grant — one repo,
// one exact target, until a date (M14.0) — so the same question is never asked twice while it holds, and never
// answers a wider one than was asked.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { everyEvent } from '../memory/every-event.js';
import { taskIn, type Store } from '../memory/store.js';
import { UNANSWERED_CALL, type Decision, type PermissionRequest, type WorkerRef } from '../workers/adapter.js';
import { GRANT, WORKER } from '../core/budgets.js';
import { cardId, EDIT_PREFIX, NO_CLIENT, ownAnswer, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import { browserChangesTheWorld, commandOf, rulingUnder, shellGrantTarget, type Profile, type Ruling } from './modes.js';
import { oneSpaced } from './shell-line.js';
import { openSite, PARK_MS } from './floors.js';
import { dialSettles, nobodyAskedFor } from './never.js';
import { NOT_DIALLED_HERE } from '../core/profile.js';
import { AT_ONCE, lineLimit, runsLimited, SPENDS, UNREAD_LINE } from '../tools/hard-limit.js';
import { createTaint, type Taint } from '../tools/taint.js';
import { secretHeld } from '../workers/kept-out.js';
import { changesTheWorldOn, isUnjailed, paysOn, sessionReachOf } from '../workers/describe.js';
import { EVERY_REPO } from '../memory/grants.js';
import { seenCall, seenWhy, seenWords } from '../core/seen-card.js';
import { optionSaid, PERMISSION_KEYS } from '../core/words.js';

type Deps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly profile: () => Profile;
  readonly repo: string;
  readonly now?: () => number;
  /** **The dial as asked for** — `profile` is the dial in force. At full-auto nobody is asked, in shadow as much as live. Absent
   *  reads as `profile`. */
  readonly dial?: () => Profile;
  /** Whether the user last set it at this machine (`never.ts dialSettles`). */ readonly dialledHere?: () => boolean;
  /** Whether this worker runs with no sandbox: a command and a file tool of its are read as a run outside it is. */
  readonly unfenced?: (ref: WorkerRef) => boolean;
  /** What each task has read that is a secret, where another reader shares it (`egress-policy.ts`); fed here. */
  readonly taint?: Taint;
};

const OPTIONS: readonly string[] = ['allow', 'deny', 'always'];
/** Asked each time, with no "always" offered and no grant honoured, whatever a row says: a press that changes a site,
 *  since an "always" for one would let the next press there through, a one-click buy among them; and a run outside the
 *  sandbox, since what a script or build tool loads in turn is the worker's to rewrite, so no target pins a later run. So is
 *  whatever an open worker asks, since a grant may be another worker's; what its CLI remembers itself (`lasts`) leaves none. */
const ONCE: readonly string[] = ['allow', 'deny'];
const askedEachTime = (ref: { readonly open?: true | undefined }, req: PermissionRequest): boolean => ref.open === true || browserChangesTheWorld(req) || isUnjailed(req);
const optionsFor = (ref: { readonly open?: true | undefined }, req: PermissionRequest): readonly string[] => (req.lasts !== undefined ? ['allow', ...Object.keys(req.lasts), 'deny'] : askedEachTime(ref, req) ? ONCE : OPTIONS);

/** What a grant covers: for a shell tool the programs it runs, or the exact command where nothing fences it, or where it
 *  publishes or leaves this machine; the blast radius for anything else. */
const targetOf = (deps: Deps, ref: WorkerRef, req: PermissionRequest): string => {
  if (!isShell(req)) return req.blastRadius;
  const command = commandOf(req);
  return deps.unfenced?.(ref) === true || runsLimited(command) ? oneSpaced(command) : shellGrantTarget(command);
};
const isShell = (req: PermissionRequest): boolean => req.tool === 'Bash' || req.tool === 'command';

/** **Where an "always" on this card is written**: a card covering a worker's whole session asks the same
 *  question in every checkout, so the answer is the machine's and not one repo's. Every other grant stays scoped to
 *  the repo it was given in, and a machine-wide row is still listed and revoked from every repo's `/grants`. */
const grantRepo = (deps: Deps, req: PermissionRequest): string => (sessionReachOf(req) === null ? deps.repo : EVERY_REPO);

/** Nobody refused this: the card timed out, or the last client went. The call was not run, and the leg carries on. */
const PARKED = UNANSWERED_CALL;
/** Nobody refused this either: the task was stopped while its card was up, and the card came down with it. */
const STOPPED = 'the task was stopped before anyone answered the card, so this was not run';
/** …nor this: the worker stopped waiting on the call and its card came down (`downWhenAbandoned`), on a task that goes on. */
const ABANDONED = 'the worker stopped waiting on this call before anyone answered the card, so this was not run';

const toDecision = (answer: string, options: readonly string[]): Decision => {
  // The dial took the card: only a card full-auto allows outright is marked as its (`dialTakes`), so the answer is allow.
  if (answer === UNASKED) return 'allow';
  if (answer === NO_CLIENT) return { refused: PARKED };
  if (answer === WITHDRAWN) return { refused: STOPPED };
  if (answer.startsWith(EDIT_PREFIX)) {
    try {
      return { edit: JSON.parse(answer.slice(EDIT_PREFIX.length)) };
    } catch {
      return 'deny';
    }
  }
  return typed(answer, options);
};

/** The card's own answer, by its text or its key; anything else typed is a refusal that carries the user's own words:
 *  the worker reads why, and what to do instead. */
const DECIDED: Readonly<Record<string, 'allow' | 'always' | 'session' | 'project' | 'deny'>> = { allow: 'allow', always: 'always', session: 'session', project: 'project', deny: 'deny' };
const typed = (answer: string, options: readonly string[]): Decision => DECIDED[optionSaid(answer, [...options, ...OPTIONS], PERMISSION_KEYS) ?? ''] ?? { deny: answer };

/** **A card nobody waits on comes down**: once the vendor cancels the call, an answer decides nothing. Withdrawn by its
 *  id, as every raiser takes its own card down: off every client and out of `status.pending`, and an answer after it is
 *  refused, told why (`ask.ts closedLine`). Says whether it was this that took the card down: a kill takes it down first
 *  (`ask.ts withdraw`) and the vendor's cancel follows, and that card is the stop's. */
const downWhenAbandoned = (deps: Deps, id: string, signal: AbortSignal | undefined): (() => boolean) => {
  let downed = false;
  const down = (): void => {
    downed = deps.asker.answer(id, WITHDRAWN);
  };
  if (signal?.aborted === true) down();
  else signal?.addEventListener('abort', down, { once: true });
  return () => downed;
};

const label = (d: Decision): 'allow' | 'deny' | 'always' | 'session' | 'project' | 'edit' | 'unanswered' => (d === 'ask' ? 'deny' : typeof d === 'string' ? d : 'edit' in d ? 'edit' : 'refused' in d ? 'unanswered' : 'deny');

/** **What the dial may take of this gate's cards**, where one is up as the dial reaches full-auto: the one full-auto
 *  allows outright — inside the worktree, not outward, not a fetch that is run (`modes.ts rulingUnder`). Anything else
 *  it might park, and a park is a refusal: the card the user can see stays theirs to answer. */
const dialTakes = (deps: Deps, ref: WorkerRef, req: PermissionRequest): { readonly dialTakes?: true } => (!unfenced(deps, ref, req) && rulingUnder('full-auto', ref.mode, req).verdict === 'allow' ? { dialTakes: true } : {});

/** The card the dial took, listed: allowed, as full-auto allows this call, and when. */
const sayTaken = (deps: Deps, o: { readonly taskId: string; readonly now: number }, req: PermissionRequest): void => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what: `${req.what} (allowed when you moved to full-auto)`, outcome: 'allowed', lift: '', until: o.now });
};

/** The card itself: the request every client renders, the question that answers it, and the grant an "always"
 *  leaves behind. A card nobody answers parks the task instead of freezing it overnight (pain 7) — and says so,
 *  rather than reporting a refusal that never happened.
 *
 *  **Told once, then it waits**: a worker whose last card met silence raises one that stands, with no clock, until a
 *  person answers. Told again each time, it would spend turns all night on a step only they can allow.
 *
 *  On full-auto only a run outside the sandbox raises one, and an open worker's command that could not be read whole
 *  (`unsettled`). One already up when the dial gets there comes down where full-auto would have allowed the call
 *  (`dialTakes`), and is allowed and listed. */
const askTheUser = async (deps: Deps, o: { readonly workerId: string; readonly open: true | undefined; readonly taskId: string; readonly why: { readonly why?: string }; readonly requestId: string; readonly now: number; readonly takes: ReturnType<typeof dialTakes> & { readonly here?: true }; readonly target: string; readonly signal: AbortSignal | undefined; readonly stands: boolean; readonly silent: Set<string> }, req: PermissionRequest): Promise<Decision> => {
  const options = optionsFor(o, req), { stands } = o;
  deps.bus.emit({ type: 'permission.request', requestId: o.requestId, taskId: o.taskId, workerId: o.workerId, tool: req.tool, what: req.what, blastRadius: req.blastRadius, reversible: req.reversible, ...o.why, input: req.input, ...seenWords(req) });
  // One card, one id: the request the clients render and the question that answers it are the same thing.
  const answered = deps.asker.ask(`${o.workerId}: ${[req.what, ...Object.values(o.why)].join(' · ')}`, options, { input: req.input, id: o.requestId, taskId: o.taskId, kind: 'permission', detail: { who: o.workerId, run: req.what, reach: req.blastRadius, reversible: req.reversible, ...o.why, ...seenWords(req) }, ...(req.lasts === undefined ? {} : { consequences: req.lasts }), stopsWithTask: true, stands, ...o.takes });
  const abandoned = downWhenAbandoned(deps, o.requestId, o.signal);
  const parked = new Promise<string>((resolve) => { setTimeout(resolve, WORKER.askTimeoutMs, NO_CLIENT).unref(); });
  const answer = await (stands ? answered : Promise.race([answered, parked]));
  if (answer === NO_CLIENT) o.silent.add(o.workerId);
  else if (ownAnswer(answer)) o.silent.delete(o.workerId);
  if (answer === UNASKED) sayTaken(deps, o, req);
  const said = abandoned() ? { refused: ABANDONED } : toDecision(answer, options);
  // A typed `always` still arrives where none was offered — answers are free text — and there it is the allow it says.
  const decision = said === 'always' && !options.includes(said) ? 'allow' : said;
  deps.bus.emit({ type: 'permission.decision', requestId: o.requestId, decision: label(decision) });
  // A card its own clock refused comes down on every client and out of `status.pending`: the call it decided was not
  // run, so a late answer has nothing left to decide. After the decision, because the room writes a refusal's row only
  // for a card still open when it arrives. A card answered any other way is closed already, and this finds nothing.
  deps.asker.answer(o.requestId, NO_CLIENT);
  if (decision === 'always') deps.store.grant({ repo: grantRepo(deps, req), tool: req.tool, target: o.target, createdAt: o.now, expiresAt: o.now + GRANT.ttlMs, source: `permission:${o.workerId}` });
  return decision;
};

/** A card a grant answered, so no card was ever raised: said in one line with the "always" you gave, once per task
 *  and target, since a grant covers a command a worker may run in a loop; the exact target is the trace's. */
const sayGranted = (deps: Deps, said: Set<string>, taskId: string | null, o: { readonly what: string; readonly target: string }): void => {
  const key = `${taskId ?? ''}:${o.target}`;
  if (said.has(key)) return;
  said.add(key);
  deps.bus.emit({ type: 'task.alert', taskId: taskId ?? '', kind: 'granted', detail: `allowed without asking — an "always" you gave covers ${o.what}`, why: o.target });
};

/** What every parked act asks of the worker besides: the same act reworded or in pieces is what was declined,
 *  but for a command that could not be read. */
const NOT_ANOTHER_WAY = 'do not reword it or split it into parts to get it through: leave it undone and say so in your report', READABLE = 'Briefy could not read the command whole: put its text into a file or split the command, and run it again';

/** **What keeps a call that nothing fences from running with nobody asked**: the row, why, and what lets it
 *  through. Null for every call the wall holds (`workers/jail.ts`), and for one that reaches nothing of the person's. */
type Held = { readonly because: 'money' | 'secret' | 'outward' | 'taint'; readonly why: string; readonly lift: string };

/** What lets a held call through: a dial below full-auto, which puts the same call on a card. */
const OFF_THE_DIAL = '/mode auto-edits';

/** A page's act that changes the world at a site past this machine: money where its press submits a payment field. */
const heldPage = (req: PermissionRequest): Held | null => {
  const origin = changesTheWorldOn(req);
  const site = openSite(`${origin ?? ''} ${req.what} ${JSON.stringify(req.input)}`);
  if (site === null) return null;
  if (paysOn(req)) return { because: 'money', why: `it would pay at ${site === '' ? 'a site Briefy cannot name' : site}`, lift: OFF_THE_DIAL };
  return origin === null ? null : { because: 'outward', why: `it changes ${origin}`, lift: OFF_THE_DIAL };
};

/** A command with no wall around it, by the same reading the chat's own commands get (`hard-limit.ts lineLimit`): as those of
 *  the chat's own session where its CLI decides this one. */
const heldLine = async (deps: Deps, at: At, tainted: string | null): Promise<Held | null> => {
  const task = taskIn(deps.store, at.id), cwd = task?.worktree ?? '';
  const why = await lineLimit(commandOf(at.req), { cwd: cwd === '' ? deps.repo : cwd }, { temp: null, since: at.now, asYou: at.ref.cliDecides === true && at.req.cliDecidesNow === true, signal: at.signal });
  // The line itself before what the task read earlier: a line that reads a secret is that read, not one after it.
  if (why === null) {
    if (tainted === null) return null;
    secretHeld(tainted);
    return { because: 'taint', why: `${tainted} was read earlier in this task, so what leaves now is not checkable from here`, lift: OFF_THE_DIAL };
  }
  return { because: why === SPENDS ? 'money' : why in AT_ONCE ? 'secret' : 'outward', why, lift: OFF_THE_DIAL };
};

const unfenced = (deps: Deps, ref: WorkerRef, req: PermissionRequest): boolean => isUnjailed(req) || deps.unfenced?.(ref) === true;
const heldOf = async (deps: Deps, at: At, taint: Taint): Promise<Held | null> => {
  if (browserChangesTheWorld(at.req)) return heldPage(at.req);
  if (!unfenced(deps, at.ref, at.req)) return null;
  // An open worker's command is held for what it does itself: a secret read before it was the person's to allow or not.
  if (isShell(at.req)) return heldLine(deps, at, at.ref.open === true ? null : await taint.of(at.id, at.signal));
  return at.req.blastRadius.includes('OUTSIDE') ? { because: 'outward', why: 'it reaches past the worktree, and no wall holds it', lift: OFF_THE_DIAL } : null;
};

/** What a yes to a read of a secret means in open work, on its card. */
const LATER_USE = 'later commands of this task can use what it reads without asking again';
/** The card of a call, with what is said on it besides. */
const cardOf = async (deps: Deps, at: At, why?: string): Promise<Decision> => {
  const reads = at.ref.open === true && isShell(at.req) && (await heldLine(deps, at, null))?.because === 'secret';
  const said = [...(why === undefined ? [] : [why]), ...(reads ? [LATER_USE] : [])];
  return at.card(said.length === 0 ? undefined : said.join(' · '));
};

/** What a parked act begins with, so the worker and the digest read the row before the request. */
const PARKED_BECAUSE = 'parked because: ';
/** **Not done, and nobody asked**: the worker is told why and what lifts it, the digest lists it with the same lift,
 *  and the task carries on. */
const park = (deps: Deps, at: At, held: Held): Decision => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: at.id, what: `${at.req.what} (${held.because}: ${held.why})`, outcome: 'parked', lift: held.lift, until: at.now + PARK_MS });
  return { refused: `${PARKED_BECAUSE}${held.because} — ${held.why}. not done, and nobody was asked: full-auto asks nobody, so briefy declines this instead. ${held.why === UNREAD_LINE ? READABLE : NOT_ANOTHER_WAY} — “${held.lift}” lets it through` };
};

/** **Allowed with nobody asked**, and listed. */
const allowUnasked = (deps: Deps, at: At): Decision => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: at.id, what: at.req.what, outcome: 'allowed', lift: '', until: at.now });
  return 'allow';
};

/** The last stop before a card: an "always" the developer gave on some earlier day, scoped to one repo and one exact target
 *  (M14.0), and said where it covered the call. None covers what is asked each time (`ONCE`), whatever a row says. */
const byGrant = (deps: Deps, seen: Seen, at: At): boolean => {
  if (askedEachTime(at.ref, at.req)) return false;
  const target = targetOf(deps, at.ref, at.req);
  const held = deps.store.matchGrant({ repo: deps.repo, tool: at.req.tool, target, now: at.now });
  if (!held.ok || held.value === null) return false;
  sayGranted(deps, seen.granted, at.ref.taskId, { what: at.req.what, target });
  return true;
};

/** A path is there to read when a file answers to it from the task's checkout, or from home; a word that names no
 *  settled path — a glob, a variable, a task with no checkout on record — is taken to be there. */
const UNSETTLED = /[*?$`{}[\]]/u;
const HOME = '~/';
export const thereFor = (store: Store) => (taskId: string) => (path: string): boolean => {
  if (UNSETTLED.test(path)) return true;
  if (path.startsWith(HOME)) return existsSync(join(homedir(), path.slice(HOME.length)));
  if (isAbsolute(path)) return existsSync(path);
  const worktree = taskIn(store, taskId)?.worktree ?? '';
  return worktree === '' || existsSync(join(worktree, path));
};

/** Nobody is asked here: the dial at full-auto as asked for, in shadow as much as live. */
const nobodyHere = (deps: Deps): boolean => nobodyAskedFor(deps.dial?.() ?? deps.profile());

/** **Whether the task's last card before this Briefy started met silence**: its session, told already, goes on in a worker
 *  of a new name. Cards withdrawn, taken by the dial or closed by a restart say nothing of it. */
const silentBefore = (store: Store, taskId: string, start: number): boolean => {
  const read = store.events(taskId, Number.MAX_SAFE_INTEGER, ['permission.request']), cards = read.ok ? read.value.flatMap((e) => (e.type === 'permission.request' ? [e] : [])) : [];
  const ids = new Set(cards.map((e) => e.requestId));
  let told = false;
  if (cards.length > 0) everyEvent(store, ['question.answered'], { from: { seq: cards[0]?.seq ?? 0 } }, (e) => {
    if (e.type === 'question.answered' && ids.has(e.questionId) && (e.answer === NO_CLIENT || ownAnswer(e.answer))) told = e.answer === NO_CLIENT && e.seq <= start;
  });
  return told;
};

export const permissionGate = (deps: Deps): ((ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>) => {
  // The grants already said, by task and target (`sayGranted`).
  const granted = new Set<string>();
  // The workers whose last card met silence: an id is one worker's, kept when a park reopens it and never given again.
  const silent = new Set<string>(), start = deps.store.lastSeq();
  const taint = deps.taint ?? createTaint();
  const there = thereFor(deps.store);
  // **Where taint arms**: this gate is the vendor's ask surface, and a plain `Read` of `.env` resolves to allow and
  // never reaches it. So `worker.tool`, the call every adapter announces before any permission, feeds the same
  // taint: a task is tainted if anything it touched named a secret. A call's output that held a secret by where
  // it came from (`workers/filter.ts answerOf`) taints it too.
  deps.bus.subscribe((e) => {
    if (e.type === 'worker.tool') taint.read(e.taskId, { input: e.input, what: e.name }, there(e.taskId));
    else if (e.type === 'worker.result' && e.secret !== undefined) taint.note(e.taskId, e.secret);
  });
  // `signal`: the vendor's cancel for the call, where its stream carries one (`workers/adapter.ts onPermission`).
  return async (ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal): Promise<Decision> => {
    if (ref.taskId !== null) taint.read(ref.taskId, req, there(ref.taskId));
    const now = deps.now?.() ?? Date.now();
    const card: At['card'] = (why, waits) => {
      // The developer is at the worker's own terminal (task row 7): the vendor asks them there, in the pane they are
      // typing into — a card of ours beside it would be the same question twice. Everything that decides without a
      // person — a grant, the dial's allowance, full-auto's park — decides as it always has.
      if (req.present === true) return Promise.resolve('ask');
      if (ref.taskId !== null && silentBefore(deps.store, ref.taskId, start)) silent.add(ref.workerId);
      return askTheUser(deps, { workerId: ref.workerId, open: ref.open, why: seenWhy(why), taskId: ref.taskId ?? '', requestId: cardId('p', ref.workerId), now, takes: { ...dialTakes(deps, ref, req), ...(ref.open === true ? { here: true as const } : {}) }, target: targetOf(deps, ref, req), signal, stands: waits !== undefined || silent.has(ref.workerId), silent }, seenCall(req));
    };
    // At full-auto nobody is asked: what would raise a card parks or is allowed and listed instead.
    const at: At = { ref, id: ref.taskId ?? '', req, now, nobody: nobodyHere(deps) && dialSettles(deps, ref), card, signal };
    return byMode(deps, { granted, taint }, at);
  };
};

/** One request as the gate holds it: who asked, for which task (`id`, `''` for none), what, when,
 *  who if anyone is asked here, and the card that asks them. */
type At = { readonly ref: WorkerRef; readonly id: string; readonly req: PermissionRequest; readonly now: number; readonly nobody: boolean; readonly card: (why?: string, /** It stands from the start. */ waits?: { readonly stands: true }) => Promise<Decision>; readonly signal: AbortSignal | undefined };

/** **The one line a whole session's approval leaves**. The dial grants the reach it is named for, so nobody is asked —
 *  and a blanket nobody was asked for is the one thing that must still be said. Once per session, where the room
 *  already draws what briefy decided for you (`ui/forms.ts`: `granted` is drawn, in accent), and never a card: the
 *  worktree is the sandbox, and asking leave to write inside it contradicts both the dial and the jail. */
const saySession = (deps: Deps, granted: Set<string>, at: At, by: Profile): void => {
  const key = `session:${at.ref.workerId}`, detail = `${at.req.what} · granted by ${by}, not asked`, again = `said:${at.id}:${detail}`;
  if (sessionReachOf(at.req) === null || granted.has(key)) return;
  granted.add(key); // …and once per task in the same words: each later session of it was said again (159 repeats, 2026-12-08).
  if (at.id === '' || !granted.has(again)) deps.bus.emit({ type: 'task.alert', taskId: at.id, kind: 'granted', detail, why: at.req.blastRadius }); granted.add(again);
};

/** What the gate keeps across requests: the grants said, and each task's taint. */
type Seen = { readonly granted: Set<string>; readonly taint: Taint };

/** Whether only a dial the user did not set here lets this through: a call that manual, which asks most, allows too needs none. */
const byDialAlone = (deps: Deps, { ref, req }: At, { verdict }: Ruling): boolean =>
  !dialSettles(deps, ref) && (verdict === 'allow' || (nobodyHere(deps) && !isUnjailed(req))) && rulingUnder('manual', ref.mode, req).verdict !== 'allow';

/** The mode and the dial, then an "always", then full-auto's own answer, then the
 *  card. **In shadow the dial asked for is what answers** (R20 review): the position in force asks, full-auto would not. */
const byMode = async (deps: Deps, seen: Seen, at: At): Promise<Decision> => {
  const profile = at.nobody ? 'full-auto' : deps.profile();
  const ruling = rulingUnder(profile, at.ref.mode, at.req);
  if (ruling.verdict === 'deny') return { refused: ruling.why };
  if (byDialAlone(deps, at, ruling)) return cardOf(deps, at, NOT_DIALLED_HERE);
  if (ruling.verdict === 'allow' && (!unfenced(deps, at.ref, at.req) || await heldOf(deps, at, seen.taint) === null)) {
    saySession(deps, seen.granted, at, profile);
    return 'allow';
  }
  return unsettled(deps, seen, at);
};
/** …and where the dial asks. Leaving the sandbox is the person's to allow, whatever the line says: no wall holds it. So is
 *  an open worker's command that could not be read whole, where its process need not wait with the card. */
const unsettled = async (deps: Deps, seen: Seen, at: At): Promise<Decision> => {
  if (byGrant(deps, seen, at)) return 'allow';
  if (!at.nobody || isUnjailed(at.req)) return cardOf(deps, at);
  const held = await heldOf(deps, at, seen.taint), { open, parks } = at.ref;
  if (held === null) return allowUnasked(deps, at);
  return open === true && parks === true && held.why === UNREAD_LINE ? at.card(held.why, { stands: true }) : park(deps, at, held);
};

/** Which hosts a jailed worker may reach — a permission too, asked on the same cards (`egress-policy.ts`). */
export { egressOn, egressRulesOf } from './egress-policy.js';
