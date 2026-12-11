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
import { cardId, EDIT_PREFIX, NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import { taskChecks, type DeclaredCheck } from './checks.js';
import { onlyLooks, programLift, reachesOutward, rulingUnder, shellGrantTarget, type Profile, type Ruling } from './modes.js';
import { clockOnly, escalationOf, judgeOf, PARKED_BECAUSE, releaseHolds, verdictFor, type Classifier, type Facts, type Judgment } from './judge.js';
import { floorOf, liftsIn, permittedProgram, unpermittedHost, PARK_MS, secretReadIn, type Floor } from './floors.js';
import { nobodyAskedFor, type Standing } from './never.js';
import { reachesScratch, sessionReachOf } from '../workers/describe.js';
import { EVERY_REPO } from '../memory/grants.js';
import { memoryRef } from '../memory/rules.js';
import { NO_WORDS, saysOnly, YES_WORDS } from '../core/words.js';
import { hostLogins, type HostLogins } from './host-login.js';

type Deps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly profile: () => Profile;
  readonly repo: string;
  readonly now?: () => number;
  /** The judge's model half (item 3). Absent is not a loophole and not a failure: with no model, every act the
   *  code half did not settle reads `unknown` and goes to the person, which is what this gate did before it
   *  existed. R22 — nothing here requires a key. */
  readonly classify?: Classifier;
  /** **The seam the answerer will be bolted to** (split 2). It is declared here so the promise that matters can
   *  be tested before the thing exists: for money, a secret, an outward call and a tainted task this is never
   *  called, and a test asserts exactly that. With nothing wired, an `answerer` verdict — reached only on the
   *  full-auto dial — is the supervisor's allow, listed in the digest (`allowedByTheDial`).
   *
   *  It takes the request and nothing else **on purpose**: an `answerer` verdict has no `because` — that is what
   *  distinguishes it from the four rows — so handing it a `Judgment` would be handing it a field that always
   *  carries nothing, which is a dead wire rather than a head start (R29). Split 2 widens this when it knows
   *  what it needs. */
  readonly answerer?: (req: PermissionRequest) => Promise<Decision>;
  /** **The dial as asked for** — `profile` is the dial in force. At full-auto nobody is asked, in shadow as much as
   *  live (the owner, 2026-09-14): the one reading `answers.ts` is handed. Absent reads as `profile`, which is what the
   *  two are wherever the owner has not asked for full-auto. */
  readonly dial?: () => Profile;
};

const OPTIONS: readonly string[] = ['allow', 'deny', 'always'];
/** What a rule's own card offers. **No `always`**: the rule says *every time*, and a button promising to stop
 *  asking would be the client contradicting the line the owner wrote (P11). */
const ASK_OPTIONS: readonly string[] = ['allow', 'deny'];

/** What a grant covers: for a shell tool, `shellGrantTarget` — exact for outward commands, the programs it runs
 *  otherwise, so an "always" actually holds for the next near-identical command (R27), and **nothing** for a fetch
 *  that is run (1.44, the ruling is beside that function); the blast radius for anything else. */
const targetOf = (req: PermissionRequest): string | null => {
  if (req.tool === 'Bash' || req.tool === 'command') {
    const command = typeof req.input === 'object' && req.input !== null && 'command' in req.input ? String(req.input.command) : req.what.replace(/^run: /u, '');
    return shellGrantTarget(command);
  }
  return req.blastRadius;
};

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

/** What a mode was filed for, what the task is doing instead, and what became of it — said once per task on its
 *  row and in the chip, so a mode guessed wrong is a line the developer reads instead of a worker retrying into
 *  a wall they were never shown (the owner, 2026-09-03: "is our supervisor making any mistake?"). */
const sayMisfiled = (deps: Deps, said: Set<string>, taskId: string | null, o: { readonly ruling: Ruling; readonly outcome: string }): void => {
  if (!o.ruling.scope || taskId === null || said.has(taskId) || taskIn(deps.store, taskId) === undefined) return;
  said.add(taskId);
  deps.bus.emit({ type: 'task.alert', taskId, kind: 'misfiled', detail: `${o.ruling.why} — ${o.outcome}` });
};

/** **What the dial may take of this gate's cards** (the owner, 2026-09-16, #70: a card up when the dial reached
 *  full-auto "should adapt"): the one full-auto allows outright — inside the worktree, not outward, not a fetch that
 *  is run (`modes.ts rulingUnder`) — and never one a rule of the owner's raised. Everything else full-auto would have
 *  sent to the judge, and there it parks or waits on a model; a park is a refusal, and with the owner at the dial the
 *  card they can see stays theirs to answer. A path past the worktree is the plainest case: a card on every dial. */
const dialTakes = (ref: WorkerRef, req: PermissionRequest, rule: string | undefined, checks: readonly DeclaredCheck[]): { readonly dialTakes?: true } => (rule === undefined && rulingUnder('full-auto', ref.mode, req, checks).verdict === 'allow' ? { dialTakes: true } : {});

/** The card the dial took, listed: allowed, as full-auto allows this call, and when. Never folded — `routine` is for
 *  an act nobody was looking at, and this one was on the owner's screen. */
const sayTaken = (deps: Deps, o: { readonly taskId: string; readonly now: number }, req: PermissionRequest): void => {
  deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what: `${req.what} (allowed when you moved to full-auto)`, outcome: 'allowed', rule: '', lift: '', until: o.now, routine: false });
};

/** The card itself: the request every client renders, the question that answers it, and the grant an "always"
 *  leaves behind. A card nobody answers parks the task instead of freezing it overnight (pain 7) — and says so,
 *  rather than reporting a refusal that never happened.
 *
 *  A card is only ever raised below full-auto. Item 3 had the judge's verdict name its row on a full-auto card
 *  (`came to you because: money — …`); full-auto raises none now, and the row is named on the park instead
 *  (`parkedByTheDial`). One already up when the dial gets there comes down as full-auto's, where full-auto would have
 *  allowed the call (`dialTakes`), and is allowed and listed. */
const askTheUser = async (deps: Deps, o: { readonly workerId: string; readonly taskId: string; readonly requestId: string; readonly now: number; readonly rule?: string; readonly takes: ReturnType<typeof dialTakes>; readonly signal: AbortSignal | undefined }, req: PermissionRequest): Promise<Decision> => {
  deps.bus.emit({ type: 'permission.request', requestId: o.requestId, taskId: o.taskId, workerId: o.workerId, tool: req.tool, what: req.what, blastRadius: req.blastRadius, reversible: req.reversible, input: req.input });
  // A rule's own card names the row that sent it, in the owner's words: a question that appears in full-auto
  // with no reason given reads as briefy losing its nerve, not as the rule being obeyed (P11).
  const asks = o.rule === undefined ? `${o.workerId}: ${req.what}` : `${o.workerId}: ${req.what} — your rule: ${o.rule}`;
  // A card with nothing an "always" could be written against offers none: a button that stores nothing is a lie.
  const target = targetOf(req);
  // One card, one id: the request the clients render and the question that answers it are the same thing.
  const answered = deps.asker.ask(asks, o.rule === undefined && target !== null ? OPTIONS : ASK_OPTIONS, { input: req.input, id: o.requestId, taskId: o.taskId, kind: 'permission', detail: { who: o.workerId, run: req.what, reach: req.blastRadius, reversible: req.reversible }, stopsWithTask: true, ...o.takes });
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
  if (decision === 'always' && target !== null) deps.store.grant({ repo: grantRepo(deps, req), tool: req.tool, target, createdAt: o.now, expiresAt: o.now + GRANT.ttlMs, source: `permission:${o.workerId}` });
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

/** What a parked act tells the worker (P12). Not "denied by the user" — nobody was asked — and not a bare no:
 *  the floor's own words, the rule that put briefy in the chair, and the sentence that would lift it. A refusal
 *  whose way out is not written down is the rule the worker will fight (P11). */
const parkedBy = (never: Standing, floor: Floor): string =>
  `not done, and nobody was asked: ${floor.would}. your rule “${never.rule}” means briefy decides, and this is one of the two it declines instead. ${NOT_ANOTHER_WAY} — “${floor.lift}” lets it through`;

/** **The card this gate may not raise** (P12). Everything that would have been a question is answered here and
 *  written into the digest; the two floors park instead, with a default (not done), a deadline, and the rule
 *  that lifts them.
 *
 *  The supervisor's answer is `allow`, and deliberately: the owner wrote "never ask me" over a dial that was
 *  already going to do this without a card in full-auto — the rule's work is to make the *other* dials stop
 *  asking too, not to invent a new refusal. What it must never do is allow one of the two the owner carved out,
 *  which is what the floor above it is. */
const supervised = (deps: Deps, o: { readonly taskId: string; readonly now: number; readonly also: string }, req: PermissionRequest, never: Standing): Decision => {
  const routed = escalationOf(never, floorOf(req, liftsIn(deps.store, deps.repo), thereFor(deps.store)(o.taskId)));
  if (routed.kind === 'park') {
    deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what: routed.floor.would, outcome: 'parked', rule: routed.rule, lift: routed.floor.lift, until: o.now + PARK_MS, routine: false });
    return { refused: parkedBy(never, routed.floor) };
  }
  // A rule that said *ask me* is named on the line too: two rules of the owner's disagree here, and the digest
  // is the only place that says so — so it says so rather than quietly letting the blanket one win in silence.
  const what = o.also === '' ? req.what : `${req.what} (your rule “${o.also}” would have asked)`;
  // **Routine is decided here, where the request is still in hand** (R20 pass 6, B4): the digest folds only these,
  // and it used to fold every allowed decision — a `git push --force` and this very disagreement among them.
  const routine = o.also === '' && req.reversible && !reachesOutward(req);
  deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what, outcome: 'allowed', rule: never.rule, lift: '', until: o.now, routine });
  return 'allow';
};

/** The last stop before a card: an "always" the developer gave on some earlier day, scoped to one repo and one
 *  exact target (M14.0). Whether it covered this call is also what the misfiled line has to say, so the two are
 *  decided together rather than in two places that can disagree. */
const byGrant = (deps: Deps, seen: { readonly said: Set<string>; readonly granted: Set<string> }, o: { readonly taskId: string | null; readonly now: number; readonly ruling: Ruling; readonly otherwise: string }, req: PermissionRequest): boolean => {
  const target = targetOf(req);
  const held = target === null ? null : deps.store.matchGrant({ repo: deps.repo, tool: req.tool, target, now: o.now });
  const covered = held !== null && held.ok && held.value !== null;
  sayMisfiled(deps, seen.said, o.taskId, { ruling: o.ruling, outcome: covered ? 'allowed by an "always" you gave' : o.otherwise });
  if (covered && target !== null) sayGranted(deps, seen.granted, o.taskId, { what: req.what, target });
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

/** What lets a park through when no rule of the owner's grammar can name it — an outward call with no host to
 *  permit: a dial below full-auto, which puts the same call on a card. Every other park names its own lifting rule
 *  (tasks 2026-09-17 row 6): the floor's, the host's, or the program's (`modes.ts programLift`) — a stricter dial
 *  as the way through one call was the owner's complaint. */
const OFF_THE_DIAL = '/mode auto-edits';

/** What lets an owner's own `ask me` rule through once, with the dial where it is: the override its ratchet already
 *  honours (`judge.ts judgeOf`), in the command's own shape — the rule's id, then why. */
const overrideOf = (id: number): string => `/override ${memoryRef(id)} <why>`;

/** **The dial parks what it would have asked** (the owner, 2026-09-14). `never ask me` is the owner's own consent,
 *  and under it the supervisor allows an outward push (`supervised`); the dial's consent is inferred, and unattended
 *  full-auto pushing outward with nobody watching is what the report must narrate, not what it silently does. So each
 *  of the judge's rows — money, a secret, an outward call, a tainted task, a fetched program, a call the model half
 *  reads as sensitive or cannot read — and an owner's rule that says *ask me* is **not done**: the worker is told why
 *  and what lifts it, the digest lists it with the same lift, and the task carries on. */
const parkedByTheDial = (deps: Deps, o: { readonly taskId: string; readonly now: number; readonly req: PermissionRequest }, park: { readonly why: string; readonly because: string; readonly lift: string }): Decision => {
  // The act first, then why: the digest is read without the card that used to carry the request (R20 review).
  // The row that fired is on the row (task #81): a report that could say only "blocked by the supervisor" advised
  // dropping the step; "outward: …" and "money: …" say what to lift instead. `rule` stays the owner's standing rule.
  deps.bus.emit({ type: 'supervisor.decided', taskId: o.taskId, what: `${o.req.what} (${park.because}: ${park.why})`, outcome: 'parked', rule: '', lift: park.lift, until: o.now + PARK_MS, routine: false });
  return { refused: `${PARKED_BECAUSE}${park.because} — ${park.why}. not done, and nobody was asked: full-auto asks nobody, so briefy declines this instead. ${NOT_ANOTHER_WAY} — “${park.lift}” lets it through` };
};

/** **A dial park, unless the call only asks a CLI who it is logged in as** (S135): the jail never shows it a login, so
 *  that is the owner's one card (`host-login.ts`) and no block for the leash to count. Every other park is as it was. */
const parkedUnlessLogin = (deps: Deps, logins: HostLogins, o: { readonly taskId: string; readonly now: number; readonly req: PermissionRequest }, park: { readonly why: string; readonly because: string; readonly lift: string }): Decision =>
  logins({ taskId: o.taskId, req: o.req, because: park.because }) ?? parkedByTheDial(deps, o, park);

/** The lift a verdict's row names: the floor's own rule for money and a secret, the host's permit for an outward call
 *  that names one, and otherwise the dial. */
const liftFor = (deps: Deps, req: PermissionRequest, verdict: Judgment): string => {
  const lifts = liftsIn(deps.store, deps.repo);
  const floor = floorOf(req, lifts);
  if (floor !== null) return floor.lift;
  const host = verdict.because === 'outward' ? addressedHost(req, unpermittedHost(req, lifts) ?? '') : '';
  if (verdict.because === 'outward' || verdict.because === 'taint' || verdict.because === 'remote code') return host === '' ? OFF_THE_DIAL : `${host} is fine`;
  return programLift(req);
};

/** The unpermitted host, **quoted only where the call addresses it** — after `://`, or after a user's name and `@`.
 *  `hostIn` once read a file or a method as a host (`notes.txt`, `t.create`), and quoting "notes.txt is fine" told the
 *  owner to keep a rule that permits the push beside it (R20 review, round 2); the reader is honest now, and this
 *  keeps a lift to the shapes a person writes a permit about. The host is the first no permit covers, so a lift never
 *  quotes a decoy the owner already allows beside the real destination. */
const addressedHost = (req: PermissionRequest, host: string): string => {
  const said = `${req.what} ${JSON.stringify(req.input)}`;
  // Every `@host` in the call, each asked whether a name stands right before it.
  const byName = said.split(`@${host}`).slice(0, -1).some((before) => /\w$/u.test(before));
  return host !== '' && (said.includes(`://${host}`) || byName) ? host : '';
};

export const permissionGate = (deps: Deps): ((ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>) & { readonly taintOf: (taskId: string) => string | null } => {
  // The request id is now the id that answers the card, so two cards must never share one. A clock is not a
  // unique name: one worker asking twice inside a millisecond lost the first card (E6 caught it, R27 session); nor is a
  // count of this gate's own — a gate booted again counted from 1 (`ask.ts cardId`).
  // The second `misfiled` line for one task teaches nothing the first did not.
  const said = new Set<string>();
  const granted = new Set<string>();
  /** **Taint** (item 3): the secret each task has already named, by task. Recorded on the way *in*, before any
   *  verdict, because the call that reads `.env` is usually one nothing stops — and it is the later outward call
   *  that has to remember it. One entry per task: the first secret is enough to say why. */
  const tainted = new Map<string, string>();
  // A login probe the dial would park is one card for the owner instead (S135, `host-login.ts`).
  const logins = hostLogins(deps);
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
    // Awaited for a review's shell call alone: every other call reaches its card on the tick it always did.
    const checks = ref.mode === 'review' && (req.tool === 'Bash' || req.tool === 'command') ? await reviewChecks(deps.store, ref.taskId) : [];
    const card = (rule?: string): Promise<Decision> => {
      // The developer is at the worker's own terminal (task row 7): the vendor asks them there, in the pane they are
      // typing into — a card of ours beside it would be the same question twice. Everything that decides without a
      // person — the rules above, a grant, the dial's allowance, full-auto's park — decides as it always has.
      if (req.present === true) return Promise.resolve('ask');
      return askTheUser(deps, { workerId: ref.workerId, taskId: ref.taskId ?? '', requestId: cardId('p', ref.workerId), now, takes: dialTakes(ref, req, rule, checks), signal, ...(rule === undefined ? {} : { rule }) }, req);
    };
    // **Nobody asked outranks the card itself** (P12): a rule outranks the mode, and `never ask me` is about who
    // answers rather than about what may happen, so with it kept nothing below raises a card for this repo — and
    // nor does the dial at full-auto, which parks where the rule would have let the supervisor decide.
    const at: At = { ref, id: ref.taskId ?? '', req, now, nobody: nobodyHere(deps), card, checks };
    // An `ask` rule asks **every time, in every mode below full-auto**, and never reaches a grant: an "always" given
    // to some other card must not answer a question the owner asked to be shown each time.
    return standing.kind === 'ask' ? askedByRule(deps, at, standing) : byMode(deps, { said, granted, tainted, logins }, at);
  }, { taintOf });
};

/** One request as the gate holds it past the rules table: who asked, for which task (`id`, `''` for none), what, when,
 *  who if anyone is asked here, the card that asks them, and the checks a review of it may run (`reviewChecks`). */
type At = { readonly ref: WorkerRef; readonly id: string; readonly req: PermissionRequest; readonly now: number; readonly nobody: Standing | null; readonly card: (rule?: string) => Promise<Decision>; readonly checks: readonly DeclaredCheck[] };

/** **The checks a review may run** (S92): a review's shell call is asked against the checks its repo declares, read
 *  where the verifier and the progress watch read the project's (`checks.ts taskChecks`) — at the landing tip or the
 *  base, never off the branch under review, whose edits to the declaration give a review nothing to run. The task's own
 *  gate also runs the checks that branch added under names of its own, beside the project's (`verify.ts gateOf`); a
 *  review runs none of them. None for a task with no checkout or no commit to read them at, and where git could not read
 *  them: a review then runs no check, as before. */
const reviewChecks = async (store: Store, taskId: string | null): Promise<readonly DeclaredCheck[]> => {
  const row = taskId === null ? undefined : taskIn(store, taskId);
  if (row === undefined || (row.worktree ?? '') === '') return [];
  const read = await taskChecks({ worktree: { path: row.worktree ?? '', base: row.base ?? '' } }, row);
  return read.ok && read.value.ref !== '' ? read.value.checks : [];
};

/** The owner's own `never ask me`, where that — not the dial — is why nobody is asked. */
const neverOf = (at: At): Standing | null => (at.nobody?.rule === '' ? null : at.nobody);

/** A rule of the owner's that says *ask me*: the supervisor's under `never ask me`, a park on the full-auto dial, and
 *  the card it always was below it. */
const askedByRule = (deps: Deps, at: At, standing: { readonly rule: string; readonly id: number }): Decision | Promise<Decision> => {
  const never = neverOf(at);
  if (never !== null) return supervised(deps, { taskId: at.id, now: at.now, also: standing.rule }, at.req, never);
  return at.nobody === null ? at.card(standing.rule) : parkedByTheDial(deps, { taskId: at.id, now: at.now, req: at.req }, { why: `your rule: ${standing.rule}`, because: 'your rule asks', lift: overrideOf(standing.id) });
};

/** **In shadow, what the dial asked for allows** (R20 review): the position in force asks, and full-auto would not.
 *  That ask was a card for the owner; nobody is asked on the dial now, and sent to the judge instead, a Codex worker's
 *  one approval for its whole session read `unknown` on a slow model, parked, and was kept as the session's refusal —
 *  no task on it could start. Live full-auto allows it outright, and shadow allows it **as live does**: the misfiled
 *  line where the task was filed for less, and no digest line, so the leash counts one run the same on both (round 2).
 *  Only the dial: `never ask me` on a lower position was handled above this, and changes no position. */
const allowedAsAskedFor = (deps: Deps, at: At): boolean => at.nobody?.rule === '' && rulingUnder(deps.dial?.() ?? deps.profile(), at.ref.mode, at.req, at.checks).verdict === 'allow';

/** The position that allows this call outright, or `null`: the one in force, or — on the dial, in shadow — full-auto.
 *  On the dial it is named for the dial even where the position in force allows it too, as auto-edits now does a
 *  task's reversible work filed for less (S8): the row says in shadow what it says live. */
const allowedBy = (deps: Deps, at: At, ruling: Ruling): Profile | null => {
  if (ruling.verdict === 'allow') return at.nobody?.rule === '' ? 'full-auto' : deps.profile();
  return ruling.verdict === 'ask' && allowedAsAskedFor(deps, at) ? 'full-auto' : null;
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

/** What the gate keeps across requests: the tasks told they were misfiled, the grants said, each task's taint, and the
 *  host-login cards up. */
type Seen = { readonly said: Set<string>; readonly granted: Set<string>; readonly tainted: Map<string, string>; readonly logins: HostLogins };

/** A tainted task's write to scratch goes on as its write outside would: scratch never lifts taint (`codeHalf`). */
const heldByTaint = (seen: Seen, at: At): boolean => at.ref.taskId !== null && seen.tainted.has(at.ref.taskId) && reachesScratch(at.req) && !onlyLooks(at.req);

/** No rule settled it: the mode in force, then `never ask me`, then an "always", then the judge. */
const byMode = (deps: Deps, seen: Seen, at: At): Decision | Promise<Decision> => {
  const { ref, req, now } = at;
  const ruling = rulingUnder(deps.profile(), ref.mode, req, at.checks);
  if (ruling.verdict === 'deny') return { refused: ruling.why };
  const by = heldByTaint(seen, at) ? null : allowedBy(deps, at, ruling);
  if (by !== null) {
    sayMisfiled(deps, seen.said, ref.taskId, { ruling, outcome: `allowed by ${by}` });
    saySession(deps, seen.granted, at, by);
    return 'allow';
  }
  const never = neverOf(at);
  if (never !== null) {
    sayMisfiled(deps, seen.said, ref.taskId, { ruling, outcome: 'the supervisor answered it, and the digest says what it answered' });
    return supervised(deps, { taskId: at.id, now, also: '' }, req, never);
  }
  const otherwise = at.nobody === null ? 'a card is up' : 'nobody was asked, and the digest says what became of it';
  if (byGrant(deps, seen, { taskId: ref.taskId, now, ruling, otherwise }, req)) return 'allow';
  return judged(deps, { taskId: ref.taskId, tainted: seen.tainted, logins: seen.logins, card: () => at.card(), dial: at.nobody === null ? null : { taskId: at.id, now } }, req);
};

/** **The one place the judge's verdict is read** (item 3, R7). Everything above settled `deny` (a rule) and
 *  `allow` (a rule, the profile, or an "always" the owner gave); what is left is the question of who answers,
 *  and it is asked and acted on here and nowhere else. A verdict computed in one place and acted on in another
 *  is the shape P13's defect had, and the reason this function exists rather than a `verdict` variable read
 *  twice.
 *
 *  **Only the dial at full-auto reaches the verdict**, and there nobody is asked (`dial` is where a park is said):
 *  the model half's `ordinary` goes to the answerer, or with none wired is the supervisor's allow, listed; every row
 *  that would have gone to a person parks instead (`parkedByTheDial`). In manual and auto-edits the person is the
 *  answerer and always was, and the card is the card that was already going to be raised.
 *
 *  **The grant is asked before this, deliberately.** An "always" is the owner's own word about that exact tool
 *  and target, given at a card they had already been shown; overriding it here would make the button a lie. */
const classifierAsk = (deps: Deps, taskId: string | null, call: string) => {
  const row = taskId === null ? undefined : taskIn(deps.store, taskId);
  return { line: row?.brief ?? '', call, ...(taskId === null ? {} : { bill: { taskId, ...(row === undefined ? {} : { taskAt: row.at }), role: 'classifier' } }) };
};
const judged = async (deps: Deps, o: { readonly taskId: string | null; readonly tainted: Map<string, string>; readonly logins: HostLogins; readonly card: () => Promise<Decision>; readonly dial: { readonly taskId: string; readonly now: number } | null }, req: PermissionRequest): Promise<Decision> => {
  if (o.dial === null) return o.card();
  const ask = classifierAsk(deps, o.taskId, req.what);
  const tainted = o.taskId === null ? null : (o.tainted.get(o.taskId) ?? null);
  const verdict = await verdictFor(req, { lifts: liftsIn(deps.store, deps.repo), tainted, ask, ...(o.taskId === null ? {} : { there: thereFor(deps.store)(o.taskId) }), ...(deps.classify === undefined ? {} : { classify: deps.classify }) });
  if (verdict.because === 'outward' && onlyPastTheWorktree(req)) return pastTheWorktree(deps, { dial: o.dial, ask, logins: o.logins }, req);
  if (verdict.verdict !== 'answerer') return parkedUnlessLogin(deps, o.logins, { ...o.dial, req }, { why: verdict.why, because: verdict.because ?? 'unknown', lift: liftFor(deps, req, verdict) });
  return allowedByTheDial(deps, o.dial, req, req.what);
};

/** The judge's model half said ordinary on the dial: the answerer's, where one is wired, and otherwise the
 *  supervisor's allow, listed under the dial. */
const allowedByTheDial = (deps: Deps, at: { readonly taskId: string; readonly now: number }, req: PermissionRequest, what: string): Decision | Promise<Decision> => {
  if (deps.answerer !== undefined) return deps.answerer(req);
  deps.bus.emit({ type: 'supervisor.decided', taskId: at.taskId, what, outcome: 'allowed', rule: '', lift: '', until: at.now, routine: false });
  return 'allow';
};

/** **Outward only because it names a path past the worktree** (the owner's small app, driven 2026-09-14): the same call
 *  with its reach inside the worktree is not outward at all, so nothing in what it runs leaves the machine — a scratch
 *  file in `/tmp`, a look at its own `index.lock`. `modes.ts` calls every such path outward, on every dial, and on the
 *  full-auto dial that made the judge's `outward` row park local work until the leash paused the task. */
const onlyPastTheWorktree = (req: PermissionRequest): boolean => req.blastRadius.includes(PAST_THE_WORKTREE) && !reachesOutward({ ...req, blastRadius: '' });

/** The word a request's reach carries when it names a path outside the worktree (`workers/describe.ts`). */
const PAST_THE_WORKTREE = 'OUTSIDE';

/** **The judge's model half reads it**, on the dial only, and the jail bounds what it may touch (0.1: a path outside
 *  the worktree is the jail's, not a card's). Ordinary is allowed and listed with the call itself, which names the path;
 *  anything else parks, and the only lift is the dial — the host reading is never asked here, so no word of the command
 *  can come back as "… is fine". Every network reach stayed on the `outward` park above this. */
const pastTheWorktree = async (deps: Deps, o: { readonly dial: { readonly taskId: string; readonly now: number }; readonly ask: { readonly line: string; readonly call: string }; readonly logins: HostLogins }, req: PermissionRequest): Promise<Decision> => {
  // The owner's permit for the program answers before the model half is asked (row 6): `"strings" is fine`.
  const permitted = permittedProgram(req, liftsIn(deps.store, deps.repo));
  const said = permitted ? 'ordinary' : deps.classify === undefined ? 'unknown' : await deps.classify(o.ask);
  const why = 'it reaches past the worktree';
  if (said !== 'ordinary') return parkedUnlessLogin(deps, o.logins, { ...o.dial, req }, { why, because: said, lift: programLift(req) });
  return allowedByTheDial(deps, o.dial, req, `${req.what} (${why}, which the jail bounds)`);
};

/** The owner's own line for this task, which is the only thing the model half is told besides the call. The
 *  row's `brief` is that line as the board holds it; with no task there is nothing to tell it, and an empty line
 *  makes the half answer `unknown`, which is the person's. */


/** Which hosts a jailed worker may reach — a permission too, asked on the same cards (`egress-policy.ts`). */
export { egressOn, egressRulesOf } from './egress-policy.js';
