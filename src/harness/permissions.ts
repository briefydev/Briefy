// Permission cards for workers (R11): ask once per tool and exact target; "always" becomes a grant — one repo,
// one exact target, until a date (M14.0) — so the same question is never asked twice while it holds, and never
// answers a wider one than was asked.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { EventBus } from '../core/events.js';
import { taskIn, type Store } from '../memory/store.js';
import { UNANSWERED_CALL, type Decision, type PermissionRequest, type WorkerRef } from '../workers/adapter.js';
import { GRANT, WORKER } from '../core/budgets.js';
import { movesMoney } from '../core/money.js';
import { cardId, EDIT_PREFIX, NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import { browserChangesTheWorld, commandOf, paysByGoal, rulingUnder, shellGrantTarget, type Profile } from './modes.js';
import { clockOnly, judgeOf, releaseHolds, type Facts } from './judge.js';
import { oneSpaced } from './shell-line.js';
import { liftsIn, openSite, PARK_MS, secretReadIn } from './floors.js';
import { nobodyAskedFor, type Standing } from './never.js';
import { AT_ONCE, lineLimit, READS_SECRET, runsLimited, SPENDS } from '../tools/hard-limit.js';
import { changesTheWorldOn, isUnjailed, sessionReachOf, UNJAILED } from '../workers/describe.js';
import { EVERY_REPO } from '../memory/grants.js';
import { liftOf, memoryRef } from '../memory/rules.js';
import { NO_WORDS, saysOnly, YES_WORDS } from '../core/words.js';

type Deps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly profile: () => Profile;
  readonly repo: string;
  readonly now?: () => number;
  /** **The dial as asked for** — `profile` is the dial in force. At full-auto nobody is asked, in shadow as much as
   *  live (the owner, 2026-09-14): the one reading `answers.ts` is handed. Absent reads as `profile`, which is what the
   *  two are wherever the owner has not asked for full-auto. */
  readonly dial?: () => Profile;
  /** The workers run with no wall (`BRIEFY_JAIL=off`): a command and a file tool are read as a run outside it is. */
  readonly unfenced?: () => boolean;
};

const OPTIONS: readonly string[] = ['allow', 'deny', 'always'];
/** What a rule's own card offers. **No `always`**: the rule says *every time*, and a button promising to stop
 *  asking would be the client contradicting the line the owner wrote (P11). */
const ASK_OPTIONS: readonly string[] = ['allow', 'deny'];

/** What a grant covers: for a shell tool the programs it runs, so an "always" actually holds for the next near-identical
 *  command (R27) — and the exact command where nothing fences it, or where it publishes or leaves this machine; the blast radius for
 *  anything else. */
const targetOf = (deps: Deps, req: PermissionRequest): string => {
  if (!isShell(req)) return req.blastRadius;
  const command = commandOf(req);
  if (isUnjailed(req)) return `${UNJAILED}: ${command}`;
  return deps.unfenced?.() === true || runsLimited(command) ? oneSpaced(command) : shellGrantTarget(command);
};
const isShell = (req: PermissionRequest): boolean => req.tool === 'Bash' || req.tool === 'command';

/** **Where an "always" on this card is written** (T61): a card covering a worker's whole session asks the same
 *  question in every checkout, so the answer is the machine's and not one repo's — the drive answered it three
 *  times in thirty minutes, the third for a folder it had never seen. Every other grant stays scoped to the repo
 *  it was given in (M14.0), and a machine-wide row is still listed and revoked from every repo's `/grants`. */
const grantRepo = (deps: Deps, req: PermissionRequest): string => (sessionReachOf(req) === null ? deps.repo : EVERY_REPO);

/** Nobody refused this: the card timed out, or the last client went. Saying "denied by the user" for either is
 *  the same lie as saying it for a rule — and so is naming a consequence that does not follow: the call was not
 *  run, the leg carries on (R20 review, 2026-09-03). The words are the worker side's, which a park reads (S57). */
const PARKED = UNANSWERED_CALL;
/** Nobody refused this either: the task was stopped while its card was up, and the card came down with it. */
const STOPPED = 'the task was stopped before anyone answered the card, so this was not run';
/** …nor this: the worker stopped waiting on the call and its card came down (`downWhenAbandoned`), on a task that goes on.
 *  Both arrive as `WITHDRAWN`, and this one read the stop's words (row 41). */
const ABANDONED = 'the worker stopped waiting on this call before anyone answered the card, so this was not run';

const toDecision = (answer: string): Decision => {
  if (answer === 'allow' || answer === 'always') return answer;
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
  return typed(answer);
};

/** A bare yes word is the allow it means and a bare no word the deny; anything else typed is a refusal that carries
 *  the user's own words: the worker reads why, and what to do instead. */
const typed = (answer: string): Decision => {
  if (answer === 'deny' || saysOnly(answer, NO_WORDS)) return 'deny';
  return saysOnly(answer, YES_WORDS) ? 'allow' : { deny: answer };
};

/** **A card nobody waits on comes down** (a live session, 2026-10-01): the worker's turn was interrupted under the card
 *  and the vendor cancelled the call, so an answer now decides a call nobody makes — "allowed once" a minute later went
 *  into nothing. Withdrawn by its id, as every raiser takes its own card down: off every client and out of
 *  `status.pending`, and an answer after it is refused, told why (`ask.ts closedLine`). Says whether it was this
 *  that took the card down: a kill takes it down first (`ask.ts withdraw`) and the vendor's cancel follows, and that card
 *  is the stop's. */
const downWhenAbandoned = (deps: Deps, id: string, signal: AbortSignal | undefined): (() => boolean) => {
  let downed = false;
  const down = (): void => {
    downed = deps.asker.answer(id, WITHDRAWN);
  };
  if (signal?.aborted === true) down();
  else signal?.addEventListener('abort', down, { once: true });
  return () => downed;
};

const label = (d: Decision): 'allow' | 'deny' | 'always' | 'edit' => (d === 'ask' ? 'deny' : typeof d === 'string' ? d : 'edit' in d ? 'edit' : 'deny');

/** **What the dial may take of this gate's cards** (the owner, 2026-09-16, #70: a card up when the dial reached
 *  full-auto "should adapt"): the one full-auto allows outright — inside the worktree, not outward, not a fetch that
 *  is run (`modes.ts rulingUnder`) — and never one a rule of the owner's raised. Everything else full-auto would have
 *  sent to the judge, and there it parks or waits on a model; a park is a refusal, and with the owner at the dial the
 *  card they can see stays theirs to answer. A path past the worktree is the plainest case: a card on every dial. */
const dialTakes = (deps: Deps, ref: WorkerRef, req: PermissionRequest, rule: string | undefined): { readonly dialTakes?: true } => (rule === undefined && !unfenced(deps, req) && rulingUnder('full-auto', ref.mode, req).verdict === 'allow' ? { dialTakes: true } : {});

/** The card the dial took, listed: allowed, as full-auto allows this call, and when. Never folded — `routine` is for
 *  an act nobody was looking at, and this one was on the owner's screen. */
const sayTaken = (deps: Deps, o: { readonly taskId: string; readonly now: number }, req: PermissionRequest): void => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what: `${req.what} (allowed when you moved to full-auto)`, outcome: 'allowed', rule: '', lift: '', until: o.now, routine: false });
};

/** The card itself: the request every client renders, the question that answers it, and the grant an "always"
 *  leaves behind. A card nobody answers parks the task instead of freezing it overnight (pain 7) — and says so,
 *  rather than reporting a refusal that never happened.
 *
 *  A card is only ever raised below full-auto. One already up when the dial gets there comes down where full-auto would have
 *  allowed the call (`dialTakes`), and is allowed and listed. */
const askTheUser = async (deps: Deps, o: { readonly workerId: string; readonly taskId: string; readonly requestId: string; readonly now: number; readonly rule?: string; readonly takes: ReturnType<typeof dialTakes>; readonly signal: AbortSignal | undefined }, req: PermissionRequest): Promise<Decision> => {
  deps.bus.emit({ type: 'permission.request', requestId: o.requestId, taskId: o.taskId, workerId: o.workerId, tool: req.tool, what: req.what, blastRadius: req.blastRadius, reversible: req.reversible, input: req.input });
  // A rule's own card names the row that sent it, in the owner's words: a question that appears in full-auto
  // with no reason given reads as briefy losing its nerve, not as the rule being obeyed (P11).
  const asks = o.rule === undefined ? `${o.workerId}: ${req.what}` : `${o.workerId}: ${req.what} — your rule: ${o.rule}`;
  const target = targetOf(deps, req);
  // One card, one id: the request the clients render and the question that answers it are the same thing.
  const answered = deps.asker.ask(asks, o.rule === undefined ? OPTIONS : ASK_OPTIONS, { input: req.input, id: o.requestId, taskId: o.taskId, kind: 'permission', detail: { who: o.workerId, run: req.what, reach: req.blastRadius, reversible: req.reversible }, stopsWithTask: true, ...o.takes });
  const abandoned = downWhenAbandoned(deps, o.requestId, o.signal);
  const parked = new Promise<string>((resolve) => {
    setTimeout(() => {
      resolve(NO_CLIENT);
    }, WORKER.askTimeoutMs).unref();
  });
  const answer = await Promise.race([answered, parked]);
  if (answer === UNASKED) sayTaken(deps, o, req);
  const decision = abandoned() ? { refused: ABANDONED } : toDecision(answer);
  deps.bus.emit({ type: 'permission.decision', requestId: o.requestId, decision: label(decision) });
  // A card its own clock refused comes down on every client and out of `status.pending`: the call it decided was not
  // run, so a late answer has nothing left to decide, and a card kept for one was restored to every client that
  // attached (loose-ends filing #1, M17). After the decision, because the room writes a refusal's row only for a card
  // still open when it arrives. A card answered any other way is closed already, and this finds nothing.
  deps.asker.answer(o.requestId, NO_CLIENT);
  // A typed `always` still arrives where none was offered — answers are free text — and it stores nothing there.
  if (decision === 'always' && o.rule === undefined) deps.store.grant({ repo: grantRepo(deps, req), tool: req.tool, target, createdAt: o.now, expiresAt: o.now + GRANT.ttlMs, source: `permission:${o.workerId}` });
  return decision;
};

/** A card a grant answered, so no card was ever raised: Briefy decided for you, and it says so in one line with
 *  the reason — the "always" you gave (§27 P8). It used to say nothing at all, on the argument that an allowance
 *  the dial promised is not news; a grant is not the dial, it is a decision of yours from some earlier day being
 *  spent now, and `/grants` is the only place it was visible. One line per task and target, because a grant
 *  covers a command a worker may run in a loop, and the detail — the exact target — is the trace's. */
const sayGranted = (deps: Deps, said: Set<string>, taskId: string | null, o: { readonly what: string; readonly target: string }): void => {
  const key = `${taskId ?? ''}:${o.target}`;
  if (said.has(key)) return;
  said.add(key);
  deps.bus.emit({ type: 'task.alert', taskId: taskId ?? '', kind: 'granted', detail: `allowed without asking — an "always" you gave covers ${o.what}`, why: o.target });
};

/** What every parked act asks of the worker besides (2026-11-24): the same act in other words, or in pieces none of which
 *  reads like it, is what was declined, asked for again. Said before the lift, which still ends the words. */
const NOT_ANOTHER_WAY = 'do not reword it or split it into parts to get it through: leave it undone and say so in your report';

/** **What keeps a call that nothing fences from running with nobody asked**: the row, why, and the rule that lets it
 *  through. Null for every call the wall holds (`workers/jail.ts`), and for one that reaches nothing of the person's. */
type Held = { readonly because: 'money' | 'secret' | 'outward' | 'taint' | 'your rule asks'; readonly why: string; readonly lift: string };

/** What lets a held call through where no rule of the owner's grammar can name it: a dial below full-auto, which puts the
 *  same call on a card. */
const OFF_THE_DIAL = '/mode auto-edits';
const siteLift = (site: string): string => (site === '' ? 'name the site in a rule, "checkout.example.com is fine"' : `${site} is fine`);

/** A page's act that changes the world, or a goal that pays, at a site no permit of the owner's names. */
const heldPage = (deps: Deps, req: PermissionRequest, tainted: string | null): Held | null => {
  const origin = changesTheWorldOn(req), lifts = liftsIn(deps.store, deps.repo);
  const site = openSite(`${origin ?? ''} ${req.what} ${JSON.stringify(req.input)}`, tainted === null ? lifts : []);
  if (site === null) return null;
  if (paysByGoal(req) || movesMoney(req.what)) return { because: 'money', why: `it would pay at ${site === '' ? 'a site Briefy cannot name' : site}`, lift: siteLift(site) };
  return origin === null ? null : { because: 'outward', why: `it changes ${origin}, and no rule of yours says ${site === '' ? 'that' : site} is fine`, lift: siteLift(site) };
};

/** The rule that lets a secret be read, quoted only as the owner's grammar takes it (`memory/rules.ts liftOf`). */
const readLift = (secret: string | null): string => [`${secret ?? ''} may be read`, `"${secret ?? ''}" may be read`].find((rule) => secret !== null && liftOf(rule) !== null) ?? OFF_THE_DIAL;

/** A command with no wall around it, by the same reading the chat's own commands get (`hard-limit.ts lineLimit`). */
const heldLine = async (deps: Deps, at: At, tainted: string | null): Promise<Held | null> => {
  const task = taskIn(deps.store, at.id), cwd = task?.worktree ?? '';
  const why = await lineLimit(commandOf(at.req), { store: deps.store, repo: deps.repo, cwd: cwd === '' ? deps.repo : cwd }, { temp: null, since: at.now });
  // The line itself before what the task read earlier: a line that reads a secret is that read, not one after it.
  if (why === null) return tainted === null ? null : { because: 'taint', why: `${tainted} was read earlier in this task, so what leaves now is not checkable from here`, lift: OFF_THE_DIAL };
  const secret = why === READS_SECRET ? secretReadIn(at.req, () => true) : null;
  return { because: why === SPENDS ? 'money' : why in AT_ONCE ? 'secret' : 'outward', why, lift: readLift(secret) };
};

const unfenced = (deps: Deps, req: PermissionRequest): boolean => isUnjailed(req) || deps.unfenced?.() === true;
const heldOf = async (deps: Deps, at: At, tainted: Map<string, string>): Promise<Held | null> => {
  const secret = tainted.get(at.id) ?? null;
  if (browserChangesTheWorld(at.req)) return heldPage(deps, at.req, secret);
  if (!unfenced(deps, at.req)) return null;
  if (isShell(at.req)) return heldLine(deps, at, secret);
  return at.req.blastRadius.includes('OUTSIDE') ? { because: 'outward', why: 'it reaches past the worktree, and no wall holds it', lift: OFF_THE_DIAL } : null;
};

/** What a parked act begins with, so the worker and the digest read the row before the request. */
const PARKED_BECAUSE = 'parked because: ';
/** **Not done, and nobody asked** (P12; the owner, 2026-09-14): the worker is told why and what lifts it, the digest lists
 *  it with the same lift, and the task carries on. */
const park = (deps: Deps, at: At, held: Held, rule = ''): Decision => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: at.id, what: `${at.req.what} (${held.because}: ${held.why})`, outcome: 'parked', rule, lift: held.lift, until: at.now + PARK_MS, routine: false });
  const who = rule === '' ? 'full-auto asks nobody' : `your rule “${rule}” means nobody is asked`;
  return { refused: `${PARKED_BECAUSE}${held.because} — ${held.why}. not done, and nobody was asked: ${who}, so briefy declines this instead. ${NOT_ANOTHER_WAY} — “${held.lift}” lets it through` };
};

/** **Allowed with nobody asked**, and listed. `routine` is what the digest may fold: never a call nothing fences, nor one
 *  another rule of the owner's would have asked about. */
const allowUnasked = (deps: Deps, at: At, o: { readonly rule: string; readonly also: string }): Decision => {
  const what = o.also === '' ? at.req.what : `${at.req.what} (your rule “${o.also}” would have asked)`;
  const routine = o.also === '' && at.req.reversible && !unfenced(deps, at.req) && !browserChangesTheWorld(at.req);
  deps.bus.emit({ type: 'supervisor.decided', taskId: at.id, what, outcome: 'allowed', rule: o.rule, lift: '', until: at.now, routine });
  return 'allow';
};

/** `never ask me` is the owner's own word, so under it only money and a secret are still not done. */
const underNever = async (deps: Deps, at: At, o: { readonly never: Standing; readonly also: string; readonly tainted: Map<string, string> }): Promise<Decision> => {
  const held = await heldOf(deps, at, o.tainted);
  return held !== null && (held.because === 'money' || held.because === 'secret') ? park(deps, at, held, o.never.rule) : allowUnasked(deps, at, { rule: o.never.rule, also: o.also });
};

/** The last stop before a card: an "always" the developer gave on some earlier day, scoped to one repo and one exact target
 *  (M14.0), and said where it covered the call. */
const byGrant = (deps: Deps, granted: Set<string>, at: At): boolean => {
  const target = targetOf(deps, at.req);
  const held = deps.store.matchGrant({ repo: deps.repo, tool: at.req.tool, target, now: at.now });
  const covered = held.ok && held.value !== null;
  if (covered) sayGranted(deps, granted, at.ref.taskId, { what: at.req.what, target });
  return covered;
};

/** The **last mark** the row carries for the repo's own check — `test ✗✗✓` is green, `test ✗` is red, and an
 *  empty column is a task nothing has run a check on yet, which is not the same as red. */
const checksOf = (line: string): Facts['checks'] => {
  const last = line.trim().slice(-1);
  if (last === '✓') return 'green';
  return last === '✗' ? 'red' : '';
};

/** **What the judge settles a condition from, here** (P13). Every one of them is already on the board: the
 *  branch this task is working on, the row's own reading of the repo's declared check, the dial the gate is
 *  running under, and the clock. Nothing is fetched and nothing is asked — this is read only when a rule
 *  actually carries a condition (`judgeOf`).
 *
 *  A fact this gate does not have stays `''`, and an unknown fact makes the rule **ask**: a task with no branch
 *  yet raises a card for "never merge when on main" rather than guessing which side of it we are on. */
const factsFor = (deps: Deps, taskId: string | null): Facts => {
  const row = taskId === null ? undefined : taskIn(deps.store, taskId);
  // The dial as the owner set it: "never … in full-auto" is about the position they see, and in shadow the position in
  // force is auto-edits, so the rule refused in live and let the same act through in shadow (R20 review, round 2).
  return { ...clockOnly(), branch: row?.branch ?? '', checks: checksOf(row?.checks ?? ''), mode: deps.dial?.() ?? deps.profile() };
};

/** How many of a task's newest announced calls a restart reads for its taint: a bound on one read, not a promise. */
const TAINT_READ = 5000;

/** **What taints a task** (item 3): the first secret-shaped thing any of its calls names, recorded whatever
 *  becomes of that call. A read of `.env` is usually allowed outright and returns long before any verdict, so
 *  the remembering has to happen on the way in, or the later outward call has nothing to remember. One entry per
 *  task, because the first secret is enough to say why everything after it is yours. */
const remember = (tainted: Map<string, string>, taskId: string | null, req: { readonly input: unknown; readonly what: string }, there: (taskId: string) => (path: string) => boolean): void => {
  if (taskId === null || tainted.has(taskId)) return;
  const secret = secretReadIn(req, there(taskId));
  if (secret !== null) tainted.set(taskId, secret);
};

/** A path is there to read when a file answers to it from the task's checkout, or from home; a word that names no
 *  settled path — a glob, a variable, a task with no checkout on record — is taken to be there. */
const UNSETTLED = /[*?$`{}[\]]/u;
const HOME = '~/';
const thereFor = (store: Store) => (taskId: string) => (path: string): boolean => {
  if (UNSETTLED.test(path)) return true;
  if (path.startsWith(HOME)) return existsSync(join(homedir(), path.slice(HOME.length)));
  if (isAbsolute(path)) return existsSync(path);
  const worktree = taskIn(store, taskId)?.worktree ?? '';
  return worktree === '' || existsSync(join(worktree, path));
};

/** **Who, if anyone, is asked here** (P12; the owner, 2026-09-14): `never ask me` kept, or the dial at full-auto as
 *  asked for, off the one reader every asker reads. Row 15 of 25.101 kept the rule out of this gate in shadow so the
 *  owner still had cards to answer; shadow raises none now, so the rule reaches it there as everywhere. */
const nobodyHere = (deps: Deps): Standing | null => nobodyAskedFor(deps.store, deps.repo, deps.dial?.() ?? deps.profile());

/** What lets an owner's own `ask me` rule through once, with the dial where it is: the override its ratchet already
 *  honours (`judge.ts judgeOf`), in the command's own shape — the rule's id, then why. */
const overrideOf = (id: number): string => `/override ${memoryRef(id)} <why>`;

export const permissionGate = (deps: Deps): ((ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>) & { readonly taintOf: (taskId: string) => string | null } => {
  // The request id is now the id that answers the card, so two cards must never share one. A clock is not a
  // unique name: one worker asking twice inside a millisecond lost the first card (E6 caught it, R27 session); nor is a
  // count of this gate's own — a gate booted again counted from 1 (`ask.ts cardId`).
  const granted = new Set<string>();
  /** **Taint** (item 3): the secret each task has already named, by task. Recorded on the way *in*, before any
   *  verdict, because the call that reads `.env` is usually one nothing stops — and it is the later outward call
   *  that has to remember it. One entry per task: the first secret is enough to say why. */
  const tainted = new Map<string, string>();
  const there = thereFor(deps.store);
  // **Where taint actually arms** (§25.66). Split 1 armed it from this gate alone, and this gate is the vendor's
  // **ask** surface: a plain `Read` of `.env` resolves to allow and never raises one, so under full-auto — where
  // the CLI's own classifier answers prompts — the arming call never came and the feature was dead on `dev`.
  //
  // `worker.tool` is the announced call, off the assistant's own message stream before any permission is
  // resolved, for **every** adapter rather than the two with hooks. It is already emitted (`harness/legs.ts`),
  // already carries the name and the input, and needed no new wire — which is why it is this and not a callback
  // threaded through the pool.
  //
  // Both feeds go through `remember`, so there is one rule for what taints a task and two places that can see
  // it happen: the call the worker announced, and the call that reached this gate. A union, not two readings —
  // a task is tainted if anything it touched named a secret.
  deps.bus.subscribe((e) => {
    if (e.type === 'worker.tool') remember(tainted, e.taskId, { input: e.input, what: e.name }, there);
    // A task that ended lets go of any rule it was let past, so a later run of the same id meets the rule again.
    if (e.type === 'task.failed' || e.type === 'task.merged' || e.type === 'task.dismissed') releaseHolds(deps.store, e.taskId);
  });
  /** **The secret a task has read, for the network's card too** (the owner's cards step: a task that read a secret asks
   *  before a new site on every dial). Kept across a restart (the skeptic's cards2-7): a task this gate has not heard of
   *  is read once from its stored announced calls, the last `TAINT_READ` of them, through the same rule. */
  const scanned = new Set<string>();
  const taintOf = (taskId: string): string | null => {
    if (!tainted.has(taskId) && !scanned.has(taskId)) {
      // The task's own calls (the review of #543: the newest across every task let an old `.env` read fall out), and a
      // read that fails reads as tainted, and is tried again next time.
      const calls = deps.store.events(taskId, TAINT_READ, ['worker.tool']);
      if (!calls.ok) return 'its earlier calls could not be read';
      scanned.add(taskId);
      for (const e of calls.value) if (e.type === 'worker.tool' && e.taskId === taskId) remember(tainted, taskId, { input: e.input, what: e.name }, there);
    }
    return tainted.get(taskId) ?? null;
  };
  // `signal`: the vendor's cancel for the call, where its stream carries one (`workers/adapter.ts onPermission`).
  return Object.assign(async (ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal): Promise<Decision> => {
    remember(tainted, ref.taskId, req, there);
    // **The rules table first, before the profile and before any grant** (P11): a rule outranks the mode. The
    // judge is the same one briefy's own merge, PR and push go through, so a rule holds on both sides of the
    // product or it is a suggestion (R7).
    const standing = judgeOf(deps.store, () => factsFor(deps, ref.taskId), ref.taskId)({ tool: req.tool, input: req.input });
    // The same framing the pre-tool hook gives the same rule (`workers/pty-worker.ts`): one class, one sentence.
    if (standing.kind === 'deny') return { refused: `forbidden by rule: ${standing.rule}` };
    const now = deps.now?.() ?? Date.now();
    const card = (rule?: string): Promise<Decision> => {
      // The developer is at the worker's own terminal (task row 7): the vendor asks them there, in the pane they are
      // typing into — a card of ours beside it would be the same question twice. Everything that decides without a
      // person — the rules above, a grant, the dial's allowance, full-auto's park — decides as it always has.
      if (req.present === true) return Promise.resolve('ask');
      return askTheUser(deps, { workerId: ref.workerId, taskId: ref.taskId ?? '', requestId: cardId('p', ref.workerId), now, takes: dialTakes(deps, ref, req, rule), signal, ...(rule === undefined ? {} : { rule }) }, req);
    };
    // **Nobody asked outranks the card itself** (P12): a rule outranks the mode, and `never ask me` is about who
    // answers rather than about what may happen, so with it kept nothing below raises a card for this repo — and
    // nor does the dial at full-auto, which parks where the rule would have let the supervisor decide.
    const at: At = { ref, id: ref.taskId ?? '', req, now, nobody: nobodyHere(deps), card };
    // An `ask` rule asks **every time, in every mode below full-auto**, and never reaches a grant: an "always" given
    // to some other card must not answer a question the owner asked to be shown each time.
    return standing.kind === 'ask' ? askedByRule(deps, { granted, tainted }, at, standing) : byMode(deps, { granted, tainted }, at);
  }, { taintOf });
};

/** One request as the gate holds it past the rules table: who asked, for which task (`id`, `''` for none), what, when,
 *  who if anyone is asked here, and the card that asks them. */
type At = { readonly ref: WorkerRef; readonly id: string; readonly req: PermissionRequest; readonly now: number; readonly nobody: Standing | null; readonly card: (rule?: string) => Promise<Decision> };

/** The owner's own `never ask me`, where that — not the dial — is why nobody is asked. */
const neverOf = (at: At): Standing | null => (at.nobody?.rule === '' ? null : at.nobody);

/** A rule of the owner's that says *ask me*: allowed and listed under `never ask me`, a park on the full-auto dial, and the
 *  card it always was below it. */
const askedByRule = (deps: Deps, seen: Seen, at: At, standing: { readonly rule: string; readonly id: number }): Decision | Promise<Decision> => {
  const never = neverOf(at);
  if (never !== null) return underNever(deps, at, { never, also: standing.rule, tainted: seen.tainted });
  return at.nobody === null ? at.card(standing.rule) : park(deps, at, { because: 'your rule asks', why: `your rule: ${standing.rule}`, lift: overrideOf(standing.id) });
};

/** **The one line a whole session's approval leaves** (T61). The dial grants the reach it is named for, so nobody
 *  is asked — and a blanket nobody was asked for is the one thing that must still be said. Once per session,
 *  where the room already draws what briefy decided for you (`ui/forms.ts`: `granted` is drawn, in accent), and
 *  never a card: the worktree is the sandbox, and asking leave to write inside it contradicts both the dial and
 *  the jail. Silence here would be the opposite defect of the three cards it replaces. */
const saySession = (deps: Deps, granted: Set<string>, at: At, by: Profile): void => {
  const key = `session:${at.ref.workerId}`, detail = `${at.req.what} · granted by ${by}, not asked`, again = `said:${at.id}:${detail}`;
  if (sessionReachOf(at.req) === null || granted.has(key)) return;
  granted.add(key); // …and once per task in the same words: each later session of it was said again (159 repeats, 2026-12-08).
  if (at.id === '' || !granted.has(again)) deps.bus.emit({ type: 'task.alert', taskId: at.id, kind: 'granted', detail, why: at.req.blastRadius }); granted.add(again);
};

/** What the gate keeps across requests: the grants said, and each task's taint. */
type Seen = { readonly granted: Set<string>; readonly tainted: Map<string, string> };

/** No rule settled it: the mode and the dial, then `never ask me`, then an "always", then full-auto's own answer, then the
 *  card. **In shadow the dial asked for is what answers** (R20 review): the position in force asks, full-auto would not. */
const byMode = async (deps: Deps, seen: Seen, at: At): Promise<Decision> => {
  const profile = at.nobody?.rule === '' ? 'full-auto' : deps.profile();
  const ruling = rulingUnder(profile, at.ref.mode, at.req);
  if (ruling.verdict === 'deny') return { refused: ruling.why };
  if (ruling.verdict === 'allow' && (!unfenced(deps, at.req) || await heldOf(deps, at, seen.tainted) === null)) {
    saySession(deps, seen.granted, at, profile);
    return 'allow';
  }
  return unsettled(deps, seen, at);
};
/** …and where the dial asks. Leaving the sandbox is the person's to allow, whatever the line says: no wall holds it. */
const unsettled = async (deps: Deps, seen: Seen, at: At): Promise<Decision> => {
  const never = neverOf(at);
  if (never !== null) return underNever(deps, at, { never, also: '', tainted: seen.tainted });
  if (byGrant(deps, seen.granted, at)) return 'allow';
  if (at.nobody === null) return at.card();
  const held = (await heldOf(deps, at, seen.tainted)) ?? (isUnjailed(at.req) ? { because: 'outward', why: 'it runs outside the sandbox, with your logins', lift: OFF_THE_DIAL } : null);
  return held === null ? allowUnasked(deps, at, { rule: '', also: '' }) : park(deps, at, held);
};

/** Which hosts a jailed worker may reach — a permission too, asked on the same cards (`egress-policy.ts`). */
export { egressOn, egressRulesOf } from './egress-policy.js';
