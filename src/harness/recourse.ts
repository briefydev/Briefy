import { hashOf } from '../core/prefix.js';
import { correctionCause, keepRefusals, refusalDecision, renewAttempts, type DurableRefusals } from './retry-limits.js';
// What becomes of a report the verifier refused: the judge's call (`arbiter.ts`), never the loop's. It answers `retry(note)`
// · `accept` · `ask` · `kill`: the note is what the next leg reads, an accept is said in the digest, an ask is the user's
// card, and a kill ends the task as a spent loop does, which the light worker's hand-back (`relight.ts`) reads. The same
// check failing twice with the same output never runs a third time (`arbiter.ts mayRetry`), whatever a worker argues.
//
// **A failure goes back to the worker that made the change**, with what failed: it knows the change, so nothing here works
// out whose fault a red is. One fact is read first (`base-red.ts`): a check red the same way before the task began is set
// apart, said on the task, and never sent back or held — unless the task asked for it to pass, as the judge reads its words where its filing does not settle it.
import { REVIEW, WORKER } from '../core/budgets.js';
import { CUT_BEFORE, lineFitted } from '../core/fit.js'; import { failedLine, lateAlone, lateSaid, refusalCard } from '../core/check-words.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { ownerSaid as ownersOnTask } from './goal-requirements.js';
import { ownersWord } from './answers.js';
import type { RetryState } from '../memory/task-retries.js';
import type { Report } from '../workers/report.js';
import { arbiterOn, type Recourse } from './arbiter.js'; import { asideSaid, failureKey, newFirst, nothingKnown, nothingNew, placed, unreadNames } from '../core/red-since.js';
import { NOT_DIALLED_HERE } from '../core/profile.js';
import { cardId, NO_CLIENT, UNASKED, WITHDRAWN } from './ask.js';
import { pausedOutcome, type Progress, type TaskRunnerOptions } from './legs.js';
import { baseRedOn, type BaseRed, type ReadBase } from './base-red.js';
import { asksOfRed } from '../memory/work-origin.js';
import { taskIn } from '../memory/store.js';
import { inSeries } from '../core/series.js'; import { refusedSaid } from '../workers/check-door.js';

/** What this reads of the runner and the task: named, so a test can hand it exactly that. `onBase`: a test seam — absent,
 *  the refused checks are run on the commit the task started from. */
type Deps = Pick<TaskRunnerOptions, 'store' | 'bus' | 'asker' | 'repo' | 'judge' | 'nobodyAsked'> & { readonly onBase?: ReadBase; /** The user's own word sent it back: its attempts start over. */ readonly renew?: () => void };
export type Task = Pick<Progress, 'taskId' | 'line' | 'request' | 'stopRevision'> & { readonly lease?: Pick<Progress['lease'], 'open'> | undefined };
/** What a prompt adds where the dial would have settled it, and this worker's is not the dial's to settle. */
const whyAsked = (o: Pick<Deps, 'nobodyAsked'>, p: Pick<Task, 'lease'>): string => (o.nobodyAsked?.() === true && !o.nobodyAsked(p.lease) ? `\n${NOT_DIALLED_HERE}` : '');
import { claimedBy, OWN_REFUSED, ownRefused, refusedBy, verifierPrompt, type Check, type Verification } from './verify.js';
import { ACCEPTED_OVER, acceptedOverRed, CHECKS_HELD, OWNER_ACCEPTED, redAsBefore, SCOPED_PASSED, toldSince, UNREAD_ASK, unreadHeld } from '../core/words.js';

/** The original task keeps correction counts and the last refusal key across runners and routes.
 *  Direct unit callers may supply the same small in-memory shape; supervised work always loads durable state. */
export type Refusals = { durable?: DurableRefusals; /** The words the last correction went back with. */ sent?: string | undefined; reportRetried?: boolean; /** The report its worker was asked to put right (`readied.ts`). */ faulty?: Report | undefined; retries: number; refused: string; /** A proven startup regression went back with its base proof once. */ startupRetried?: boolean; /** Read from older rows; nothing sets it now. */ disputed?: boolean; /** The same. */ rewritten?: boolean; /** The judge's answers, by check red before the task, and the hash of what it read of the task (`setApart`). */ wanted?: RetryState['wanted']; /** Each round's headline so far (`readied.ts overRounds`), saved with the next write of these. */ rounds?: RetryState['rounds']; /** Reds not told apart went back once (`unreadOnce`). */ unreadSent?: boolean | undefined };

/** `p`: the task on a watch of its own again, where its packages were swapped for the checks (`tasks.ts watchedAgain`). */
export type Next = { readonly outcome: Result<Report, string> } | { readonly retry: string; readonly p?: Progress; /** Spends no try: the once-in-a-task send-back of reds not told apart (`unreadOnce`). */ readonly free?: true };

/** The next leg a retry asks for: on the progress it names, or the one that reported. */
export const onto = (p: Progress, next: { readonly retry: string; readonly p?: Progress }): { readonly p: Progress; readonly input: string } => ({ p: next.p ?? p, input: next.retry });

/** What the verifier said, and the report it said it of; `told`, what a retry adds of the checks read on the task's starting commit. */
export type Refused = { readonly v: Verification; readonly report: Report; readonly told?: string };

/** The options the card offers, in the words the answer comes back in, and what each does — the line under the
 *  row the bar is on (`card-model.ts cost`). The card's own keys (`r` · `a` · `k`) are the card model's. */
const CHOICES = ['retry', 'accept', 'kill'] as const;
const DOES: Readonly<Record<(typeof CHOICES)[number], string>> = { retry: 'sends it back with what failed', accept: 'takes the work as done', kill: 'stops it and keeps the branch' };

const names = (v: Verification): readonly string[] => v.checks.filter((c) => !c.ok).map((c) => c.name);
/** Refused by timeouts alone: the verdict says so, or every red check only ran past its time. */
const lateOnly = (v: Verification): boolean => v.timedOut === true || (names(v).length > 0 && v.checks.every((c) => c.ok || lateAlone(c)));

/** One card raised for a task, and what came back: a choice, the user's own words, or why nobody answered. The wait
 *  is the one every card has (`WORKER.askTimeoutMs`); past it the card is withdrawn. Shared by the verifier's
 *  refusal (below) and a worker's reported conflict (`conflict.ts`). */
export const cardSaid = async (o: Pick<Deps, 'asker' | 'nobodyAsked'>, p: Pick<Task, 'taskId' | 'lease'>, c: { readonly here?: true | undefined; readonly toWorker?: true; readonly id: string; readonly text: string; readonly choices: readonly string[]; readonly does: Readonly<Record<string, string>> }): Promise<string> => {
  const card = o.asker.ask(`${c.text}${whyAsked(o, p)}`, [...c.choices], { id: c.id, taskId: p.taskId, kind: 'question', stopsWithTask: true, dialTakes: p.lease?.open === true ? 'here' : true, ...(c.here === true ? { here: true } : {}), ...(c.toWorker === true ? { toWorker: true } : {}), consequences: c.does });
  const waited = new Promise<string>((resolve) => {
    setTimeout(() => {
      o.asker.answer(c.id, WITHDRAWN);
      resolve(WITHDRAWN);
    }, WORKER.askTimeoutMs).unref();
  });
  return Promise.race([card, waited]);
};

/** No answer that decides anything: nobody there, the card withdrawn, or no client to draw it. */
export const unanswered = (said: string): boolean => said === NO_CLIENT || said === WITHDRAWN;

/** The card, when the judge says the user has to decide: the check and its tail, and the three keys. Past the wait,
 *  and with nobody there, the refusal stands as a kill. **Null when the dial took the card** (`dialTakes`): full-auto
 *  raises no such card, so the judge answers again as it would have under full-auto — with nobody to ask. */
const asked = async (o: Deps, p: Task, v: Verification, round: number): Promise<Recourse | null> => wordOf(await cardOf(o, p, { v, round }));

/** The card raised, and its answer as it came back. */
const cardOf = async (o: Deps, p: Task, { v, round }: { readonly v: Verification; readonly round: number }): Promise<string> => {
  const text = refusalCard(v.checks.filter((c) => !c.ok), refusedSaid);
  const answer = await cardSaid(o, p, { id: `verify-${p.taskId}-${String(round)}`, text, choices: CHOICES, does: DOES });
  if (wordOf(answer)?.kind === 'retry') o.renew?.();
  return answer;
};

/** A card nobody answered pauses the task with that said, never fails it. */
const NOBODY_ANSWERED = 'nobody answered the card';
/** The card's answer as a word, or null where the dial took it. */
const wordOf = (said: string): Recourse | null => {
  if (said === UNASKED) return null;
  if (said === 'retry') return { kind: 'retry', note: 'the owner sent it back' };
  if (said === 'accept') return { kind: 'accept', why: OWNER_ACCEPTED };
  if (said === 'kill' || unanswered(said)) return { kind: 'kill', why: said === 'kill' ? 'the owner stopped it' : NOBODY_ANSWERED };
  // A line typed at the card tells the worker what to do instead: the retry's note, never a kill.
  return { kind: 'retry', note: said };
};

/** The judge's word, performed. An accept is a decision briefy made for the user, said where every such
 *  decision is said (`supervisor.decided`, the digest); a kill is the loop's own ending with the judge's reason
 *  after it, under the prefix the light worker's hand-back reads (`verify.ts wasRefused`). */
/** The judge's word once the card, if any, has been answered: an `ask` is no longer one of them. */
type Settled = Exclude<Recourse, { readonly kind: 'ask' }>;

/** A judge that still says ask with nobody to ask is unsure, and unsure ends the task rather than waits on nobody. */
const settled = (said: Recourse): Settled => (said.kind === 'ask' ? { kind: 'kill', why: 'the judge could not settle it and nobody could be asked' } : said);

/** What the first refusing check failed, by name where it named it, else the last line it printed; past the budget, the cut and what `/report` has. */
const saidLast = (v: Verification, why: string, id: string): string => v.checks.filter((c) => !c.ok).slice(0, 1).map(failedLine).map((e) => (e === '' || why.includes(e) ? '' : ` — it said last: ${lineFitted(e, REVIEW.claimChars, `/report ${id} has ${e.startsWith(CUT_BEFORE) ? 'what was kept of it' : 'the whole line'}`)}`)).join('');
/** `by`: whose word it is. `onBase`: every red was red the same way before the task began: still red, as before. */
type OnBase = { readonly tests: number; readonly branch: string };
const acted = (o: Deps, p: Task, { v, report, told = '' }: Refused, said: Settled & { readonly by?: 'verifier'; readonly onBase?: OnBase }): Next => {
  const by = said.by ?? 'judge', failed = names(v);
  if (said.kind === 'retry') return { retry: `${verifierPrompt(v)}${told}\nThe ${by}’s note: ${said.note}` };
  if (said.kind === 'accept') {
    o.bus.emit({ type: 'supervisor.decided', taskId: p.taskId, what: `${ACCEPTED_OVER} ${names(v).join(', ')} failing — ${said.why}`, outcome: 'allowed', lift: '', until: 0 });
    // Said on the row and to the chat, not only in the digest, so a row never reads `done` over a `test ✗` unexplained.
    const head = said.onBase === undefined ? acceptedOverRed(names(v)) : redAsBefore(said.onBase);
    o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `${head} — the ${by}: ${said.why}`, ...(said.onBase === undefined ? {} : { onBase: said.onBase }) });
    return { outcome: ok(report) };
  }
  const ended = `${refusedBy(failed)}${said.why === '' ? '' : ` — ${said.why}`}${saidLast(v, said.why, p.taskId)}`;
  return { outcome: err(said.why === NOBODY_ANSWERED ? pausedOutcome(ended) : ended) };
};

/** The card a verdict nothing judged raises: send it back, or take it. No kill and no judge, and no clock withdraws it —
 *  the task waits on the user, the card raised again if the last client went before answering. Withdrawn, it ends as held
 *  (`CHECKS_HELD`), which a `/resume` with words reads off its ending (`words.ts endedAtChecks`). */
const ownerSaid = async (o: Deps, p: Task, c: { readonly kind: string; readonly text: string; readonly retry: string; readonly held: string; readonly again: string }, taken: (why: string) => Next): Promise<Next> => {
  for (;;) {
    const said = await o.asker.ask(c.text, ['retry', 'accept'], { id: cardId(c.kind, p.taskId), taskId: p.taskId, kind: 'question', stopsWithTask: true, consequences: { retry: c.retry, accept: 'takes the work as done' } });
    if (said === NO_CLIENT) continue;
    if (said === WITHDRAWN) return { outcome: err(`${CHECKS_HELD}${c.held} — the task was stopped`) };
    if (said === 'accept') return taken(OWNER_ACCEPTED);
    o.renew?.();
    return { retry: said === 'retry' ? c.again : `${c.again}\nThe owner: ${said}` };
  }
};

/** With nobody to ask, a check that only ran past its time failed nothing: the work is taken, said so — that its scoped
 *  run passed where one did, else that nothing proved it either way. Never a hold: only a red declared check stops work. */
const unasked = (v: Verification, taken: (why: string) => Next): Next =>
  taken(v.timedOut === true && v.checks.some((c) => c.scoped === true && c.ok && c.ungated !== true) ? SCOPED_PASSED : 'it ran past its time and failed nothing, and no scoped run of it passed');
/** **Refused by checks killed at their cap, and by nothing else**: never a failed task. In full-auto, work whose scoped
 *  checks passed is taken, said so; otherwise the user's card. */
const timedOut = async (o: Deps, p: Task, { v, report }: Refused): Promise<Next> => {
  const { late, text, again } = lateSaid(v.checks.filter((c) => !c.ok));
  const taken = (why: string): Next => {
    o.bus.emit({ type: 'supervisor.decided', taskId: p.taskId, what: `${ACCEPTED_OVER} ${late} timed out — ${why}`, outcome: 'allowed', lift: '', until: 0 });
    o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `accepted with full checks timed out: ${late} — ${why}` });
    return { outcome: ok(report) };
  };
  return o.nobodyAsked?.(p.lease) ?? false ? unasked(v, taken) : ownerSaid(o, p, { kind: 'timed', text: `${text}${whyAsked(o, p)}`, retry: 'runs the checks again', held: `${late} timed out`, again }, taken);
};

/** **An honest empty branch**: the report claims no change, and all that refuses it is `committed`, saying the branch holds
 *  nothing (`verify.ts Check.empty`). The summary's first line is what its note quotes, whatever its words. */
const noChangeReason = ({ v, report }: Refused): string | undefined => (claimedBy(report) === 0 && v.checks.some((c) => !c.ok) && v.checks.every((c) => c.ok || c.empty === true) ? (report.summary.trim().split('\n')[0]?.trim() ?? '') : undefined);
/** An honest empty branch ends with its report and a note: its first line, the checks green on the unchanged tree, and `red`, the ones the user took it over. */
const unchanged = (o: Deps, p: Task, { v, report }: Refused, said: { readonly why: string; readonly red?: string }): Next => {
  const green = v.checks.filter((c) => c.declared === true && c.ok && c.ungated !== true).map((c) => c.name);
  const more = [green.length === 0 ? '' : `${green.join(', ')} passed on the unchanged tree`, said.red ?? ''].filter((line) => line !== '');
  o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: [`nothing to do here${said.why === '' ? '' : `: “${said.why}”`} — finished with no change`, ...more].join('; ') });
  return { outcome: ok(report) };
};
/** **A red declared check holds a no-change report too, whatever the dial**: `red` on the unchanged tree as before the task,
 *  it is neither the worker's to answer nor nothing to do. The user takes it or sends it back; undefined for any other verdict. */
const heldUnchanged = (o: Deps, p: Task, { all, left, red }: { readonly all: Refused; readonly left: Refused; readonly red: string }): Promise<Next> | undefined => {
  const why = noChangeReason(left);
  const held = `finished with no change — ${red}`;
  return why === undefined ? undefined : ownerSaid(o, p, { kind: 'unchanged', text: held, retry: 'sends it back with what failed', held, again: verifierPrompt(all.v) }, (by) => unchanged(o, p, left, { why, red: `${red} — ${by}` }));
};

/** Red checks that only ran past their time proved nothing: `timedOut`, not the judge. A no-change report's too, its empty branch's own row apart. */
const unprovedRefusal = (o: Deps, p: Task, { v, report }: Refused): Promise<Next> | undefined => {
  const tree = claimedBy(report) === 0 ? { ...v, checks: v.checks.filter((c) => c.empty !== true) } : v;
  return lateOnly(tree) ? timedOut(o, p, { v: tree, report }) : undefined;
};

/** A refused report, judged. `l` is the run's own count and is advanced here: the retry the judge grants is the
 *  one the next round is counted against. */
export const afterRefusal = async (o: Deps, p: Task, refused: Refused, l: Refusals): Promise<Next> => {
  const on = { ...o, renew: () => { renewAttempts(o, p, l); } };
  const { v } = refused;
  const why = noChangeReason(refused);
  if (why !== undefined) return unchanged(o, p, refused, { why });
  // Timeouts alone are no failure to judge, and a run again on them is no round counted against the work. A scoped check
  // killed at its cap is one too: `Verification.timedOut` leaves it out, as nothing then proved the work, so it is read here.
  const timeout = unprovedRefusal(on, p, refused); if (timeout !== undefined) return refusalDecision({ ...o, diagnosticCause: 'unknown' }, p, l, await timeout);
  const at = { retries: l.retries, canAsk: !(o.nobodyAsked?.(p.lease) ?? false) };
  return refusalDecision({ ...o, diagnosticCause: correctionCause(v) }, p, l, await answered(on, p, refused, { at, l }));
};

/** What a round knows of itself: the same failure again, the retries spent so far, and whether anyone can be asked. */
type Round = { readonly repeated: boolean; readonly retries: number; readonly canAsk: boolean };

/** The judge's path. */
const judged = async (o: Deps, p: Task, refused: Refused, round: Round): Promise<Next> => {
  const judge = o.judge ?? arbiterOn();
  const said = await judge.recourse(round);
  return acted(o, p, refused, settled(said.kind === 'ask' ? ((await asked(o, p, refused.v, round.retries)) ?? (await judge.recourse({ ...round, canAsk: false }))) : said));
};

type Before = BaseRed['red'][number];
/** What the judge reads of a task: its line, and the user's words on it since, which the worker is handed too. */
type Read = { readonly task: string; readonly owner: string };
const readOf = (o: Deps, p: Task): Result<Read, string> => {
  const owner = attempt(() => ownersOnTask(o.store, p.taskId));
  return owner.ok ? ok({ task: p.line, owner: owner.value }) : err(`the owner’s words on the task could not be read: ${owner.error.message}`);
};
/** Of the checks red the same way before, those the task did not ask to pass: set apart by its filing where Briefy wrote a brief that asks none (`ASKS_OF_RED`) and the user has not spoken to the task
 *  itself; otherwise put to the judge, each check once while what it reads of the task stands: a yes or no is kept with the refusals under that reading, so a later round reads it and the
 *  outcome never changes partway, and user's words since ask again. One its model gave no answer on stays the worker's, said why; with no model, it is set apart, `unasked` saying so. */
const setApart = async (o: Deps, p: Task, l: Refusals, before: readonly Before[]): Promise<{ readonly red: readonly Before[]; readonly unasked: string }> => {
  const judge = o.judge ?? arbiterOn(), read = readOf(o, p), spoken = attempt(() => ownersWord(o.store, p.taskId, [], false));
  const of = read.ok ? hashOf(JSON.stringify(read.value)) : '', kept = l.wanted?.of === of ? l.wanted.asked : {};
  const fresh = await inSeries(before.filter((r) => kept[r.name] === undefined), async (r) => ({ r, said: spoken.ok && asksOfRed(taskIn(o.store, p.taskId)?.origin, spoken.value) === 'nothing' ? ok(false) : read.ok ? await judge.wanted({ taskId: p.taskId, ...read.value, check: r.name, run: r.run }) : read }));
  const heard = fresh.flatMap(({ r, said }): [string, boolean][] => (said.ok && said.value !== null ? [[r.name, said.value]] : []));
  const asked = { ...kept, ...Object.fromEntries(heard) };
  if (heard.length > 0) keepRefusals(o, p, l, { wanted: { of, asked } });
  const unheard = fresh.flatMap(({ r, said }) => (said.ok ? [] : [{ name: r.name, why: said.error }])), unasked = fresh.flatMap(({ r, said }) => (said.ok && said.value === null ? [r.name] : []));
  const tell = (names: readonly string[], why: string): void => { if (names.length > 0) o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `${names.join(', ')} failed the same way before this task began, and ${why} — the worker’s to answer` }); };
  tell(heard.filter(([, yes]) => yes).map(([name]) => name), 'the task asked for it to pass');
  tell(unheard.map((u) => u.name), `the judge could not say whether the task asked for it to pass (${unheard.map((u) => `${u.name}: ${u.why}`).join('; ')})`);
  return { red: before.filter((r) => asked[r.name] === false || unasked.includes(r.name)), unasked: unasked.length === 0 ? '' : `; no model is set up for the judge, so none could be asked whether the task asked for ${unasked.join(', ')} to pass` };
};

/** **The checks already red before the task, and not asked to pass, are set apart, said once; the rest is the worker's.**
 *  Nothing left, the report is taken and said still red, as before: the merge waits on the person, as for any red declared
 *  check. Only its empty branch left, a no-change report waits on the person too. One the task was filed to turn green is not asked about: it is the worker's
 *  (`base-red.ts`). */
const answered = async (o: Deps, p: Task, refused: Refused, { at, l }: { readonly at: Omit<Round, 'repeated'>; readonly l: Refusals }): Promise<Next> => {
  const reds = refused.v.checks.filter((c) => !c.ok), spoken = new Set(reds.flatMap((c) => (c.name === OWN_REFUSED ? (c.speaksFor ?? []) : []))), own = (refused.v.own ?? []).filter((c) => !c.ok && spoken.has(c.name));
  const before = await (o.onBase ?? baseRedOn(o.store))(p.taskId, [...reds.filter((c) => c.name !== OWN_REFUSED), ...own].filter((c) => !lateAlone(c)));
  const { red, unasked } = await setApart(o, p, l, before.red), told = toldSince(before.since), rest = { at, l, since: before.since };
  o.bus.emit({ type: 'task.placed', taskId: p.taskId, red: placed(refused.v.checks, own, before, red.map((r) => r.name)) });
  if (red.length === 0) return worker(o, p, { ...refused, told }, { ...rest, repeated: keyed(o, p, l, { left: refused, since: before.since }) });
  const apart = new Set(red.map((r) => r.name)), tests = red.reduce((n, r) => n + r.tests, 0), ownLeft = (c: Check): readonly Check[] => own.filter((o) => c.speaksFor?.includes(o.name) === true && !apart.has(o.name)), allApart = (c: Check): boolean => c.name === OWN_REFUSED && c.speaksFor?.every((n) => apart.has(n)) === true;
  const cut = [...reds, ...own].filter((c) => apart.has(c.name) && c.timedOut === true).map((c) => c.name);
  const why = `${[...apart].join(', ')} failed the same way before this task began${cut.length === 0 ? '' : `; ${cut.join(', ')} stopped at its time limit, so not all of it ran`}${unasked}`;
  // Counted as before only where they are counted and ran to their end; else it is said as taken over a red check.
  const pass = red.every((r) => r.tests > 0) && cut.length === 0 ? { onBase: { tests, branch: before.branch } } : {};
  if (reds.every((c) => apart.has(c.name) || allApart(c))) return acted(o, p, refused, { kind: 'accept', why, by: 'verifier', ...pass });
  const left = { ...refused, v: { ...refused.v, checks: refused.v.checks.filter((c) => !apart.has(c.name) && !allApart(c)).map((c) => (c.name === OWN_REFUSED && c.speaksFor !== undefined ? { ...c, ...ownRefused(ownLeft(c))[0] } : c)) } };
  const repeated = keyed(o, p, l, { left, since: before.since }), held = heldUnchanged(o, p, { all: refused, left, red: why });
  if (held !== undefined) return held;
  o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `${why} — not sent back to the worker` });
  return worker(o, p, { ...left, told }, { ...rest, repeated });
};

/** The round's key kept (`failureKey`: the new failures alone); whether it is the last round's. */
const keyed = (o: Deps, p: Task, l: Refusals, { left, since }: { readonly left: Refused; readonly since: BaseRed['since'] }): boolean => {
  const key = hashOf(failureKey(left.v.checks, since)), repeated = key === l.refused;
  keepRefusals(o, p, l, { refused: key, status: 'failed', grant: '' });
  return repeated;
};
/** The judge's, new failures first; where nothing new is known of any red (`nothingNew`), once back, then held (`unreadOnce`), at once for a no-change report (`heldUnchanged`). */
const worker = (o: Deps, p: Task, left: Refused, { at, l, since, repeated }: { readonly at: Omit<Round, 'repeated'>; readonly l: Refusals; readonly since: BaseRed['since']; readonly repeated: boolean }): Promise<Next> | Next => {
  const red = asideSaid(left.v.checks, since), rest = { ...left, v: { ...left.v, checks: left.v.checks.filter((c) => !nothingKnown(c, since)) } };
  return (unreadNames(left.v.checks, since).length === 0 ? undefined : heldUnchanged(o, p, { all: left, left: rest, red })) ?? (nothingNew(left.v.checks, since) ? unreadOnce(o, p, left, { l, red }) : judged(o, p, { ...left, v: { ...left.v, checks: newFirst(left.v.checks, since) } }, { ...at, repeated }));
};
/** Sent back once in the task's life with what each printed there, then held on the user's card like `heldUnchanged`: never failed. */
const unreadOnce = (o: Deps, p: Task, left: Refused, { l, red }: { readonly l: Refusals; readonly red: string }): Promise<Next> | Next => {
  const again = `${verifierPrompt(left.v)}${left.told ?? ''}\n${UNREAD_ASK}`, held = unreadHeld(red);
  if (l.unreadSent !== true) { keepRefusals(o, p, l, { unreadSent: true }); return { retry: again, free: true }; }
  return ownerSaid(o, p, { kind: 'unread', text: `${held}${left.told ?? ''}`, retry: 'sends it back with what failed', held, again }, (why) => acted(o, p, left, { kind: 'accept', why, by: 'verifier' }));
};
