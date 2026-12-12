import { hashOf } from '../core/prefix.js';
import { correctionCause, keepRefusals, refusalDecision, type DurableRefusals } from './retry-limits.js';
// What becomes of a report the verifier refused (fix 3, gate a): the judge's call, never the loop's.
//
// The loop sent every refused report back `KILL.verifyRetries` times and then failed the task — #74 ran the same
// literal check three rounds on a port macOS holds, with the supervisor's own "accept the free-port evidence"
// feeding nothing. Now the refusal is put to the judge (`arbiter.ts`) with the failing check's last lines, the
// report and what briefy already decided for this task, and the judge answers `retry(note)` · `accept` · `ask` ·
// `kill`. The note is what the next leg reads; an accept is said in the digest; an ask is the owner's card; a
// kill is the ending the spent loop always had, so the light worker's hand-back (`relight.ts`) reads it as before.
//
// **The same check failing twice with the same output never runs a third time** — the owner's rule, kept in
// code (`arbiter.ts mayRetry`), so the judge is never the thing a worker argues into a fourth round.
//
// **A failing test is the worker's only on the throw-probe's word** (the owner's quality rule, 2026-10-16): every red
// test check is put to the probe first (`throw-probe.ts`) — with own-calls on, a startup error is compared on the base
// by the whole check; otherwise one that named no failing file has nothing to probe, and is inconclusive. Reached and
// attributed, it goes back with the lines it reached; green alone or zero hits everywhere, it is taken as unrelated with that proof kept; red on the
// base too with no new failing case, it is a red that was already there: taken as unrelated, both case lists kept, and
// that red filed once as its own fix, the row naming that heal (S259); unavailable probes and tests that could not
// start stay unresolved with their evidence, as does other inconclusive evidence
// — the owner's card, or held — never taken by briefy on its own, nor put to the judge. With nobody to ask, a red
// that named no failing file goes back to the worker once first, said as unattributed (`unresolved`).
//
// **A change the probe finds empty** — no path at all between base and head — had nothing to test, so the whole
//     refusal is the judge's: a "done" that changed nothing is a false done (eval e9). A change of docs, JSON or tests
//     alone is not empty, and its "adds no code" stays inconclusive.
import { REVIEW, WORKER } from '../core/budgets.js';
import { ownCallsOr } from '../core/config.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { StartTask } from '../tools/types.js';
import type { Report } from '../workers/report.js';
import { arbiterOn, defaultRecourse, failureKey, reportText, type Recourse } from './arbiter.js';
import { cardId, NO_CLIENT, UNASKED, WITHDRAWN } from './ask.js';
import { pausedOutcome, type Progress, type TaskRunnerOptions } from './legs.js';
import { filesOf, healed, healedSaid, healLanding } from './base-heal.js';
import { sharedRetries } from './heal-charge.js';
import { evidenceLine, probeOn, ruling, startupError, type Evidence, type Probe } from './throw-probe.js';
import { attributionOf } from './root-cause.js';

/** What this reads of the runner and the task: named, so a test can hand it exactly that. `probe`: a test seam — absent,
 *  the throw-probe runs on the task's own checkout. `start`: what starts a heal for a red already on the base — absent
 *  (a test, an eval), nothing is filed; `dial` decides whether one is (`base-heal.ts`). */
type Deps = Pick<TaskRunnerOptions, 'store' | 'bus' | 'asker' | 'repo' | 'judge' | 'nobodyAsked' | 'config' | 'dial' | 'publishes'> & { readonly probe?: Probe; readonly start?: StartTask };
type Task = Pick<Progress, 'taskId' | 'line' | 'request' | 'stopRevision'> & { readonly taskAt?: number | undefined };
import { splitSpec } from './spec.js';
import { refusedBy, verifierPrompt, type Check, type Verification } from './verify.js';
import { ACCEPTED_OVER, acceptedOverRed, CHECKS_HELD, OWNER_ACCEPTED, passedApartFromBase, SCOPED_PASSED, SET_ASIDE } from '../core/words.js';
import { failingOf, testRunOf } from './check-words.js';
import type { TaskRow } from '../memory/store.js';
import { failedCasesOf, redCasesOf } from './red-alone.js';
import { stopped } from './steady.js';
import { withoutAnsi } from '../workers/filter.js';

/** The original task keeps correction counts and the last refusal key across runners and routes.
 *  Direct unit callers may supply the same small in-memory shape; supervised work always loads durable state. */
export type Refusals = { durable?: DurableRefusals; reportRetried?: boolean; retries: number; refused: string; /** A proven startup regression went back with its base proof once. */ startupRetried?: boolean; /** The builder's conflict went back to the tester once (`dispute.ts`). */ disputed?: boolean; /** A story summary went back once for a headline (`dispute.ts headlined`). */ rewritten?: boolean };

/** `p`: the task on another session than the one that reported — a dispute handed it to the tester and back. */
export type Next = { readonly outcome: Result<Report, string> } | { readonly retry: string; readonly p?: Progress };

/** The next leg a retry asks for: on the session it names, or the one that reported. */
export const onto = (p: Progress, next: { readonly retry: string; readonly p?: Progress }): { readonly p: Progress; readonly input: string } => ({ p: next.p ?? p, input: next.retry });

/** What the verifier said, and the report it said it of. */
export type Refused = { readonly v: Verification; readonly report: Report };

/** How a report its checks held ends: neither taken nor sent back. A task held here, or refused by the verifier, is read
 *  off its ending (`words.ts endedAtChecks`, S220): what a `/resume` with words has the worker act on before they run again. */
const HELD = CHECKS_HELD;

/** The ordinary /resume path reuses its last recorded refusal and the same probe. No scheduler or new permission:
 *  only a checks-held goal task, never an explicit user stop, gets a repair added above its checkpoint. */
const goalRedEvidence = async (o: Pick<Deps, 'store' | 'bus' | 'probe'>, row: TaskRow): Promise<string | undefined> => {
  if (row.goalId === null || !row.summary.startsWith(HELD) || !row.summary.includes('red on the base')) return undefined;
  const read = o.store.events(row.id, 1, ['task.verified']);
  const verified = read.ok ? read.value.find((e) => e.type === 'task.verified') : undefined;
  if (verified?.type !== 'task.verified') return undefined;
  const red = verified.checks.flatMap((c) => {
    const failing = failingOf(c.evidence).failing ?? [];
    return c.ok || failing.length === 0 ? [] : [{ name: c.name, failing }];
  });
  if (red.length === 0) return undefined;
  const evidence = await (o.probe ?? probeOn(o.store))(row.id, red);
  if (!evidence.some((e) => e.kind === 'goal')) return undefined;
  const note = [`This task was held at its checks: ${row.summary}`, ...evidence.map(evidenceLine)].join('\n');
  o.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: note });
  return note;
};

export const goalRedCarry = (o: Pick<Deps, 'store' | 'bus' | 'probe'>, row: TaskRow): Promise<string | undefined> => goalRedEvidence(o, row);

/** The options the card offers, in the words the answer comes back in, and what each does — the line under the
 *  row the bar is on (`card-model.ts cost`). The card's own keys (`r` · `a` · `k`) are the card model's. */
const CHOICES = ['retry', 'accept', 'kill'] as const;
const DOES: Readonly<Record<(typeof CHOICES)[number], string>> = { retry: 'sends it back with what failed', accept: 'takes the work as done', kill: 'stops it and keeps the branch' };
/** Of a failed check's output, the lines the card shows: the last ten (fix 5). The judge reads twenty. */
const CARD_TAIL = 10;
const tailOf = (text: string): string => text.trim().split('\n').slice(-CARD_TAIL).join('\n');

/** How many of this task's own decisions the judge is shown, the newest. Read by the task, not off the repo's newest
 *  forty — with a busy crew those were other tasks' and the judge raised questions already settled (2026-09-25). */
const DECIDED_READ = 40;

/** What briefy already decided for this task, in briefy's own words: a permission it allowed or parked, a question
 *  it answered instead of asking. The judge reads these so it does not raise a question the supervisor settled. */
const decidedFor = (o: Deps, taskId: string): readonly string[] => {
  const rows = o.store.events(taskId, DECIDED_READ, ['supervisor.decided', 'decision.made']);
  return rows.ok
    ? rows.value.flatMap((e) => {
        if (e.type === 'supervisor.decided' && e.taskId === taskId) return [`${e.outcome}: ${e.what}`];
        return e.type === 'decision.made' && e.taskId === taskId ? [`answered “${e.question}” with “${e.answer}” — ${e.reason}`] : [];
      })
    : [];
};

const names = (v: Verification): readonly string[] => v.checks.filter((c) => !c.ok).map((c) => c.name);
/** A check that only ran past its time: killed at its cap before it named a failing file. One that named some failed. */
const onlyLate = (c: Check): boolean => c.timedOut === true && (c.failing ?? []).length === 0;
/** The files a run stopped at its time limit picked and named no failure of: they may not have finished, and the files it
 *  named cannot vouch for them (`steady.ts isolates`). None where no pick was kept, or it ran to its end. */
const unfinished = (c: Check): readonly string[] => (stopped(c) ? (c.picked ?? []).filter((file) => !filesOf(c).includes(file)) : []);
const CUT = 'its run was stopped at its time limit';
const CUT_PART = `${CUT} and not all of it ran`;
/** A cleared check whose run was cut, in words: its unfinished files were run alone (`probedCut`), or no pick says which.
 *  The flag decides where no pick was kept, as the probe's "named" files are then all that is known. */
const cutWords = (c: Check): readonly string[] => {
  const picked = (c.picked ?? []).length > 0;
  if (c.timedOut !== true && !(picked && stopped(c))) return [];
  return [`${c.name}: ${CUT}, so ${picked ? 'every file of it was run alone' : 'not every file of it ran'}`];
};
/** A check that ran past its time, by name, with the files it named as failing before it was cut. */
const lateWords = (c: Check): string => (onlyLate(c) ? c.name : `${c.name} (${CUT_PART}; it named ${(c.failing ?? []).join(', ')} as failing)`);
/** The same for a verdict: its checks, its card, and what a retry is told. Only where none named a failure did nothing fail. */
const lateSaid = (v: Verification): { readonly late: string; readonly text: string; readonly again: string } => {
  const red = v.checks.filter((c) => !c.ok), late = red.map(lateWords).join(', ');
  const [text, again] = red.every(onlyLate) ? [' — not failed; nothing failed', 'nothing failed: '] : ['', ''];
  return { late, text: `\`${late}\` timed out${text}`, again: `${again}${late} timed out at its cap; report again as it stands so the checks run again` };
};
/** Refused by timeouts alone: the verdict says so, or every red check only ran past its time. */
const lateOnly = (v: Verification): boolean => v.timedOut === true || (names(v).length > 0 && v.checks.every((c) => c.ok || onlyLate(c)));

/** One card raised for a task, and what came back: a choice, the owner's own words, or why nobody answered. The wait
 *  is the one every card has (`WORKER.askTimeoutMs`); past it the card is withdrawn. Shared by the verifier's
 *  refusal (below) and a worker's reported conflict (`conflict.ts`). */
export const cardSaid = async (o: Pick<Deps, 'asker'>, p: Task, c: { readonly id: string; readonly text: string; readonly choices: readonly string[]; readonly does: Readonly<Record<string, string>> }): Promise<string> => {
  const card = o.asker.ask(c.text, [...c.choices], { id: c.id, taskId: p.taskId, kind: 'question', stopsWithTask: true, dialTakes: true, consequences: c.does });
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

/** The card, when the judge says the owner has to decide: the check and its tail, and the three keys. Past the wait,
 *  and with nobody there, the refusal stands as a kill. **Null when the dial took the card** (`dialTakes`): full-auto
 *  raises no such card, so the judge answers again as it would have under full-auto — with nobody to ask. */
const asked = async (o: Deps, p: Task, v: Verification, round: number): Promise<Recourse | null> => wordOf(await cardOf(o, p, { v, round }));

/** The card raised, and its answer as it came back. `probe`: the throw-probe's evidence, said under the checks. */
const cardOf = (o: Deps, p: Task, { v, round, probe = [] }: { readonly v: Verification; readonly round: number; readonly probe?: readonly string[] }): Promise<string> => {
  const refused = v.checks.filter((c) => !c.ok);
  // The check by name and the last lines it printed — the card is the gate's face (fix 5). No `Task #n:` — the
  // dialog's chip says whose it is — and no sentence about the keys: each row says what it does under itself.
  const said = probe.length === 0 ? [] : [`the throw-probe:\n${probe.join('\n')}`];
  const text = [`the verifier refused the report — ${refused.map((c) => `\`${c.name}\``).join(', ')} failed`, ...refused.map((c) => `${c.name}:\n${tailOf(c.evidence)}`), ...said].join('\n');
  return cardSaid(o, p, { id: `verify-${p.taskId}-${String(round)}`, text, choices: CHOICES, does: DOES });
};

/** A card nobody answered pauses the task with that said, never fails it (owner, 2026-12-05). */
const NOBODY_ANSWERED = 'nobody answered the card';
/** The card's answer as a word, or null where the dial took it. */
const wordOf = (said: string): Recourse | null => {
  if (said === UNASKED) return null;
  if (said === 'retry') return { kind: 'retry', note: 'the owner sent it back' };
  if (said === 'accept') return { kind: 'accept', why: OWNER_ACCEPTED };
  if (said === 'kill' || unanswered(said)) return { kind: 'kill', why: said === 'kill' ? 'the owner stopped it' : NOBODY_ANSWERED };
  // A line typed at the card is the owner telling the worker what to do instead — the words row every question
  // card offers — so it is the retry's note, never a kill in disguise.
  return { kind: 'retry', note: said };
};

/** The judge's word, performed. An accept is a decision briefy made for the owner, said where every such
 *  decision is said (`supervisor.decided`, the digest); a kill is the loop's own ending with the judge's reason
 *  after it, under the prefix the light worker's hand-back reads (`verify.ts wasRefused`). */
/** The judge's word once the card, if any, has been answered: an `ask` is no longer one of them. */
type Settled = Exclude<Recourse, { readonly kind: 'ask' }>;

/** A judge that still says ask with nobody to ask is unsure, and unsure ends the task rather than waits on nobody. */
const settled = (said: Recourse): Settled => (said.kind === 'ask' ? { kind: 'kill', why: 'the judge could not settle it and nobody could be asked' } : said);

/** What the first refusing check said, in the ending itself: a root-cause task read only the check's name and guessed (2026-12-11). */
const saidLast = (v: Verification, why: string): string => [v.checks.find((c) => !c.ok)?.evidence.split('\n')[0]?.slice(0, REVIEW.claimChars) ?? ''].map((e) => (e === '' || why.includes(e) ? '' : ` — it said last: ${e}`)).join('');
/** `by`: whose word it is — the judge's unless the throw-probe's evidence said it. `onBase`: every red was already red on
 *  the base, so the take is said as a pass apart from those tests (`words.ts passedApartFromBase`). */
type OnBase = { readonly tests: number; readonly branch: string };
const acted = (o: Deps, p: Task, { v, report }: Refused, said: Settled & { readonly by?: 'throw-probe' | 'verifier'; readonly onBase?: OnBase }): Next => {
  const by = said.by ?? 'judge', failed = names(v);
  if (said.kind === 'retry') return { retry: `${verifierPrompt(v)}\nThe ${by}’s note: ${said.note}` };
  if (said.kind === 'accept') {
    o.bus.emit({ type: 'supervisor.decided', taskId: p.taskId, what: `${ACCEPTED_OVER} ${names(v).join(', ')} failing — ${said.why}`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
    // Said on the row and to the chat, not only in the digest: the row read `done` over a `test ✗` (step 4, #179).
    const head = said.onBase === undefined ? acceptedOverRed(names(v)) : passedApartFromBase(said.onBase);
    o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `${head} — the ${by}: ${said.why}`, ...(said.onBase === undefined ? {} : { onBase: said.onBase }) });
    return { outcome: ok(report) };
  }
  const ended = `${refusedBy(failed)}${said.why === '' ? '' : ` — ${said.why}`}${saidLast(v, said.why)}`;
  return { outcome: err(said.why === NOBODY_ANSWERED ? pausedOutcome(ended) : ended) };
};

/** The card a verdict refused by timeouts alone raises: run the checks again, or take the work. Nothing failed, so
 *  there is no kill and no judge, and no clock withdraws it — the task waits on the owner (2026-10-14: #188 and #190). */
const TIMED_CHOICES = ['retry', 'accept'] as const;
const TIMED_DOES: Readonly<Record<(typeof TIMED_CHOICES)[number], string>> = { retry: 'runs the checks again', accept: 'takes the work as done' };

/** With nobody to ask, a check that only ran past its time failed nothing: the work is taken, said so — that its scoped
 *  run passed where one did, else that nothing proved it either way. Never a hold: only a red declared check stops work. */
const unasked = (v: Verification, taken: (why: string) => Next): Next =>
  taken(v.timedOut === true && v.checks.some((c) => c.scoped === true && c.ok && c.ungated !== true) ? SCOPED_PASSED : 'it ran past its time and failed nothing, and no scoped run of it passed');
/** **Refused by checks killed at their cap, and by nothing else**: never a failed task. In full-auto, work whose scoped
 *  checks passed is taken, said so; otherwise the owner's card, raised again if the last client went before answering. */
const timedOut = async (o: Deps, p: Task, { v, report }: Refused): Promise<Next> => {
  const { late, text, again } = lateSaid(v);
  const taken = (why: string): Next => {
    o.bus.emit({ type: 'supervisor.decided', taskId: p.taskId, what: `${ACCEPTED_OVER} ${late} timed out — ${why}`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
    o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `accepted with full checks timed out: ${late} — ${why}` });
    return { outcome: ok(report) };
  };
  if (o.nobodyAsked?.() ?? false) return unasked(v, taken);
  for (;;) {
    const said = await o.asker.ask(text, [...TIMED_CHOICES], { id: cardId('timed', p.taskId), taskId: p.taskId, kind: 'question', stopsWithTask: true, consequences: TIMED_DOES });
    if (said === NO_CLIENT) continue;
    if (said === WITHDRAWN) return { outcome: err(`${HELD}${late} timed out — the task was stopped`) };
    if (said === 'accept') return taken(OWNER_ACCEPTED);
    return { retry: said === 'retry' ? again : `${again}\nThe owner: ${said}` };
  }
};

/** Only an honest refusal of a branch with no change can hand a no-change intent back to the owner. Dirty trees and claimed
 *  changes still go to normal recourse, and a reason must contain a word of at least two letters. Read as one rule,
 *  never a list of separators: after `nothing to do`, everything that is not a letter or a digit is skipped, and
 *  every `here` with what follows it — so `Nothing to do  here`, `Nothing to do... here.` and `: +` carry no reason. */
const NOT_A_WORD = /^[^\p{L}\p{N}]+/u;
const HERES = /^(?:here\b[^\p{L}\p{N}]*)+/iu;
const noChangeReason = ({ v, report }: Refused): string | undefined => {
  if (report.changes.length !== 0 || !v.checks.some((c) => c.name === 'committed' && !c.ok && /^(?:nothing|no change) was committed —/u.test(c.evidence))) return undefined;
  const summary = report.summary.replace(/\s+/gu, ' ').trim();
  const prefix = /^nothing to do\b/iu.exec(summary);
  if (prefix === null) return undefined;
  const reason = summary.slice(prefix[0].length).replace(NOT_A_WORD, '').replace(HERES, '').trim();
  return /\p{L}{2,}/u.test(reason) ? reason : undefined;
};

/** A refusal whose red checks only ran past their time proved nothing either way: it goes to `timedOut`, not the judge. */
const unprovedRefusal = (o: Deps, p: Task, refused: Refused): Promise<Next> | undefined => (lateOnly(refused.v) ? timedOut(o, p, refused) : undefined);

/** A refused report, judged. `l` is the run's own count and is advanced here: the retry the judge grants is the
 *  one the next round is counted against. */
export const afterRefusal = async (o: Deps, p: Task, refused: Refused, l: Refusals): Promise<Next> => {
  const row = o.store.task(p.taskId); p = { ...p, taskAt: row.ok ? row.value?.at : undefined };
  const { v } = refused, why = ownCallsOr(o.config, o.repo) ? noChangeReason(refused) : undefined;
  // The worker's own word that there is nothing to do ends the task as it said, a note on its row — never a pause.
  if (why !== undefined) { o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `nothing to do here: ${why} — finished with no change` }); return { outcome: ok(refused.report) }; }
  // Timeouts alone are no failure to judge, and a run again on them is not a round counted against the work. A scoped
  // check killed at its cap is one too (10-28/29: six holds "named no failing test file" on near runs killed at 5 min,
  // probed as failed tests): `Verification.timedOut` leaves it out, as nothing then proved the work, so it is read here.
  const timeout = unprovedRefusal(o, p, refused); if (timeout !== undefined) return refusalDecision({ ...o, diagnosticCause: 'unknown' }, p, l, await timeout);
  const key = hashOf(failureKey(v.checks));
  // A heal and the request that found it spend one correction limit (`heal-charge.ts`): a new task resets nothing.
  const at: Round = { repeated: key === l.refused, retries: l.retries + sharedRetries(o.store, p.taskId), canAsk: !(o.nobodyAsked?.() ?? false) };
  keepRefusals(o, p, l, { refused: key, status: 'failed', grant: '' });
  return refusalDecision({ ...o, diagnosticCause: correctionCause(v) }, p, l, await probed(o, p, refused, { at, l }));
};

/** What a round knows of itself: the same failure again, the retries spent so far, and whether anyone can be asked. */
type Round = { readonly repeated: boolean; readonly retries: number; readonly canAsk: boolean };

/** The judge's path. `hold`: why the report cannot be taken whatever the judge says — an accept is held instead. */
const judged = async (o: Deps, p: Task, refused: Refused, at: Round & { readonly hold?: string }): Promise<Next> => {
  const { v, report } = refused;
  const { hold, ...round } = at;
  const judge = o.judge ?? arbiterOn();
  const failed = v.checks.filter((c) => !c.ok).map((c) => ({ name: c.name, tail: c.evidence }));
  const ask = { bill: { taskId: p.taskId, ...(p.taskAt === undefined ? {} : { taskAt: p.taskAt }), role: 'recourse' }, line: splitSpec(p.line).line, failed, report: reportText(report), decided: decidedFor(o, p.taskId), ...round };
  const said = await judge.recourse(ask);
  const word = settled(said.kind === 'ask' ? ((await asked(o, p, v, at.retries)) ?? (await judge.recourse({ ...ask, canAsk: false }))) : said);
  return hold !== undefined && word.kind === 'accept' ? { outcome: err(`${HELD}${hold}`) } : acted(o, p, refused, word);
};

/** A red test check: one whose declared check runs tests — whatever it printed, a crash at load or words no runner's
 *  count reads included — or one that named the files it failed in, or whose output a runner counted. */
const redTest = (c: Check): boolean => !c.ok && (c.tests === true || filesOf(c).length > 0 || testRunOf(c.evidence) !== null);

/** Why a red test check that named no failing file was never probed. */
const NONE_NAMED = 'it named no failing test file, so nothing was probed';
/** Every red was one that named no failing file: the probe had nothing to go on. */
const allUnnamed = (evidence: readonly Evidence[]): boolean => evidence.length > 0 && evidence.every((e) => e.kind === 'inconclusive' && e.why === NONE_NAMED);
/** Named failing files are probed; with own-calls on a startup error asks for the whole check instead. A red that named
 *  no file is run whole on the base (`throw-probe.ts wholeOnBase`); where that could not settle it, it stays unnamed. */
const probedFor = async (o: Deps, taskId: string, tests: readonly Check[]): Promise<readonly Evidence[]> => {
  const own = ownCallsOr(o.config, o.repo); const checks = tests.map((c) => {
    const startup = own && (c.execution?.setupFailed.length ?? 0) === 0 ? startupError(c.evidence) : null;
    return { name: c.name, failing: filesOf(c), ...(startup === null ? {} : { startup }) };
  });
  // A red that named no file is run whole on the base (`throw-probe.ts`): only its red there, or its reach, settles it.
  const unnamed = new Set(checks.filter((c) => c.failing.length === 0 && c.startup === undefined).map((c) => c.name)), named = checks.filter((c) => !unnamed.has(c.name));
  const files = named.flatMap((c) => (c.startup === undefined ? c.failing : [c.name]));
  const ran = await tryCatch(() => (o.probe ?? probeOn(o.store))(taskId, checks));
  const evidence = ran.ok ? ran.value.filter((e) => !unnamed.has(e.file) || e.kind === 'based' || e.kind === 'reachable') : files.map((file): Evidence => ({ kind: 'unavailable', file, why: ran.error.message }));
  const missing = (list: readonly string[], why: string): readonly Evidence[] => list.filter((file) => !evidence.some((e) => e.file === file)).map((file) => ({ kind: 'inconclusive', file, why }));
  return [...evidence, ...missing([...unnamed], NONE_NAMED), ...missing(files, 'the probe returned no attribution')];
};

/** What the throw-probe found of a refusal's red tests: `which` names them, `proof` is its evidence in words, `rest` is
 *  the refusal without them — what the judge still decides once the probe has spoken for them — and `others` whether
 *  anything in it is still red. `unchecked`: some probe could not run, so an accept cannot settle it. `cut`: each run
 *  of them stopped at its time limit, in words. */
type Probed = { readonly which: string; readonly proof: readonly string[]; readonly rest: Refused; readonly others: boolean; readonly unchecked: boolean; /** Every red named no failing file: the probe had nothing to go on. */ readonly unnamed: boolean; readonly cut: readonly string[]; /** How many failing cases were red the same way on the base, where every red was (`based`); absent otherwise. */ readonly onBase?: number };

/** Where every red the probe ruled on was red on the base the same way, how many cases fail: the ones already there. A
 *  run stopped at its limit never ran every file, so it is no pass apart from them (`probed`). */
const allOnBase = (evidence: readonly Evidence[], tests: readonly Check[]): { readonly onBase?: number } => {
  const based = evidence.flatMap((e) => (e.kind === 'based' ? [e] : []));
  return based.length === 0 || based.length !== evidence.length || tests.some(stopped) ? {} : { onBase: based.reduce((n, e) => n + Math.max(1, e.cases.head.length), 0) };
};

/** Keep the runner's own diagnostics beside only the headers attributed to this change. Consecutive headers can
 *  share one hook error, so filter those headers together before retaining their shared diagnostic. */
const changeCheck = (c: Check, changes: readonly Evidence[]): Check | undefined => {
  const mine = changes.filter((e) => filesOf(c).includes(e.file) || c.name === e.file);
  if (mine.length === 0) return undefined;
  if (filesOf(c).every((file) => mine.some((e) => e.file === file)) && mine.every((e) => e.kind !== 'based')) return c;
  const output: string[] = [];
  let headers: string[] = [];
  let body: string[] = [];
  const flush = (): void => {
    const kept = headers.filter((line) => mine.some((e) => redCasesOf(line).some((test) => test.file === e.file)
      && (e.kind !== 'based' || (failedCasesOf(line) ?? []).some((name) => !e.cases.base.includes(name)))));
    if (kept.length > 0) output.push(...kept, ...body);
    [headers, body] = [[], []];
  };
  for (const line of withoutAnsi(c.evidence).split('\n')) {
    if (redCasesOf(line).length > 0) {
      if (body.length > 0) flush();
      headers.push(line);
    } else if (headers.length > 0) body.push(line);
  }
  flush();
  return { ...c, failing: mine.map((e) => e.file), evidence: output.join('\n') || 'The throw-probe identified a regression; see its note below.' };
};

// A check that only ran past its time failed nothing: never the probe's, whose "named no failing file" would hold it.
const probes = (c: Check): boolean => redTest(c) && !onlyLate(c);

/** The red tests' evidence. **Where every named file is cleared, the files a cut run never finished are run too** (#3774),
 *  alone, by the same probe and once: each is then one of its check's files, ruled on as any the run named. */
const probedCut = async (o: Deps, taskId: string, v: Verification): Promise<{ readonly v: Verification; readonly evidence: readonly Evidence[] }> => {
  const tests = v.checks.filter(probes);
  const named = await probedFor(o, taskId, tests);
  const rest = tests.map((c): Check => ({ name: c.name, ok: false, evidence: '', failing: unfinished(c) })).filter((c) => filesOf(c).length > 0);
  if (rest.length === 0 || ruling(named).kind !== 'unrelated') return { v, evidence: named };
  const withRest = (c: Check): Check => {
    const files = rest.find((r) => r.name === c.name)?.failing;
    return files === undefined || !probes(c) ? c : { ...c, failing: [...(c.failing ?? []), ...files] };
  };
  return { v: { ...v, checks: v.checks.map(withRest) }, evidence: [...named, ...(await probedFor(o, taskId, rest))] };
};

/** Attribute every red test before retry, including the brief's named files. The probe compares immutable commits;
 *  naming a file is no evidence that the change caused its failure. */
const probed = async (o: Deps, p: Task, refused: Refused, { at, l }: { readonly at: Round; readonly l: Refusals }): Promise<Next> => {
  if (!refused.v.checks.some(probes)) return judged(o, p, refused, at);
  const { v, evidence } = await probedCut(o, p.taskId, refused.v);
  refused = { ...refused, v };
  const tests = v.checks.filter(probes);
  const caveats = evidence.filter((e) => e.kind === 'startup' || e.kind === 'unavailable').map(evidenceLine);
  if (caveats.length > 0) refused = { ...refused, report: { ...refused.report, decisions: [...refused.report.decisions, ...caveats] } };
  const attributed = evidence.map((e) => ({
    evidence: e,
    decision: attributionOf({ evidence: e, message: tests.find((c) => filesOf(c).includes(e.file) || c.name === e.file)?.evidence ?? evidenceLine(e) }),
  }));
  if (evidence.some((e) => e.kind === 'unchanged' && caveats.length === 0)) return judged(o, p, refused, at);
  const owners = evidence.filter((e) => e.kind === 'goal' && e.owner !== null).map(evidenceLine);
  const scoped = owners.length === 0 ? refused : { ...refused, report: { ...refused.report, notes: [refused.report.notes ?? '', ...owners].filter((s) => s !== '').join('\n') } };
  const rest: Refused = { ...scoped, v: { ...v, checks: v.checks.filter((c) => !probes(c)) } };
  const changed = attributed.some(({ decision }) => decision.kind === 'change');
  const cleared = attributed.length > 0 && attributed.every(({ decision, evidence: e }) => e.kind !== 'unavailable' && (decision.kind === 'base' || decision.kind === 'unrelated'));
  // Filed before it is said, so the row names the heal that has each red already on the base (S259).
  const heals = await healed(o, p.taskId, tests, attributed.flatMap(({ decision, evidence: e }) => decision.kind === 'base' ? [e] : []));
  // Keep each independent cause, even beside a regression; a run-wide verdict used to discard the base evidence.
  const proof = attributed.map(({ decision, evidence: e }) => decision.kind === 'change' && e.kind === 'based'
    ? `${e.file}: red only with the change: ${e.cases.head.filter((c) => !e.cases.base.includes(c)).join('; ')}`
    : healedSaid(heals)(e));
  const found: Probed = { which: tests.map((c) => c.name).join(', '), proof, cut: tests.flatMap(cutWords), rest, others: rest.v.checks.some((c) => !c.ok), unchecked: evidence.some((e) => e.kind === 'unavailable'), unnamed: allUnnamed(evidence), ...allOnBase(evidence, tests) };
  if (changed) {
    const changes = attributed.flatMap(({ decision, evidence: e }) => decision.kind === 'change' ? [e] : []);
    const aside = proof.filter((_, i) => attributed[i]?.decision.kind !== 'change');
    if (aside.length > 0) o.bus.emit({ type: 'task.alert', taskId: p.taskId, kind: 'declared', detail: `set aside from worker retry:\n${aside.join('\n')}` });
    const retry: Refused = { ...refused, v: { ...v, checks: v.checks.flatMap((c) => {
      const check = probes(c) ? changeCheck(c, changes) : c;
      return check === undefined ? [] : [check];
    }) } };
    return reached(o, p, retry, { at, l, found: { ...found, proof: [...proof.filter((_, i) => attributed[i]?.decision.kind === 'change'), ...owners] }, startup: changes.some((e) => e.kind === 'startup-regression') });
  }
  return cleared ? unrelated(o, p, scoped, { at, found }) : unresolved(o, p, refused, { at, found });
};

/** A proven regression goes back within the normal budget; only a retry carrying startup proof spends its one turn. */
const reached = (o: Deps, p: Task, refused: Refused, { at, l, found, startup }: { readonly at: Round; readonly l: Refusals; readonly found: Probed; readonly startup: boolean }): Next => {
  if (startup && l.startupRetried === true) return { outcome: err(`${HELD}${found.which} unresolved — ${found.proof.join('; ')}`) };
  const said = defaultRecourse(at);
  if (startup && said.kind === 'retry') keepRefusals(o, p, l, { startupRetried: true });
  return acted(o, p, refused, { ...(said.kind === 'retry' ? { kind: 'retry', note: found.proof.join('\n') } : settled(said)), by: 'throw-probe' });
};

/** Proven unrelated failures are set aside, their evidence kept on the task; other checks still decide it. A run
 *  of them that was cut is said with them. */
const unrelated = (o: Deps, p: Task, refused: Refused, { at, found }: { readonly at: Round; readonly found: Probed }): Promise<Next> => {
  const proof = [...found.proof, ...found.cut].join('; ');
  // The branch the red was already on: where the work lands, a goal task's goal branch, else the default branch.
  const landing = healLanding(o.store, p.taskId);
  const onBase = found.onBase === undefined ? {} : { onBase: { tests: found.onBase, branch: landing.ok && landing.value !== null ? landing.value : 'main' } };
  if (!found.others) return Promise.resolve(acted(o, p, refused, { kind: 'accept', why: proof, by: 'throw-probe', ...onBase }));
  o.bus.emit({ type: 'supervisor.decided', taskId: p.taskId, what: `set ${found.which} ${SET_ASIDE} — ${proof}`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
  return judged(o, p, found.rest, at);
};

/** What a worker sent back over a red that named no file is told: whose it is is unknown, so it reads its own run. */
const UNNAMED_NOTE = 'the test check failed without naming a failing test file, so the throw-probe had nothing to check and cannot say whether the red is your change’s. Run the check yourself and read what failed: if your change caused it, fix it; if it did not, change nothing for it and say in your report why it is not yours, with what shows it.';

/** With nobody to ask, a red that named no file and has a retry left goes back to the worker (`unresolved`); red again,
 *  it fails in the check's own last lines: nobody is there to be held for (owner, 2026-12-05). Null where one is asked. */
const unnamedNext = (o: Deps, p: Task, refused: Refused, { at, found }: { readonly at: Round; readonly found: Probed }): Next | null => {
  if (at.canAsk || !found.unnamed) return null;
  const output = refused.v.checks.filter((c) => !c.ok).map((c) => tailOf(c.evidence).split('\n').filter((l) => l.trim() !== '').join(' · ')).join('; ');
  return acted(o, p, refused, defaultRecourse(at).kind === 'retry' ? { kind: 'retry', note: UNNAMED_NOTE, by: 'throw-probe' } : { kind: 'kill', why: `red with no failing test file named, and its retry is spent: ${output}`, by: 'throw-probe' });
};

/** Evidence missing or inconclusive: never taken on briefy's own word. The owner's card, with the evidence on it, or
 *  held; beside other red checks, the judge decides those, and cannot take the report. **A red that named no file, with
 *  nobody to ask, goes back to the worker once first** (g307, 2026-12-04): on full-auto it was held at once, with no
 *  card and no retry, and its goal sat waiting on a person who had handed the work over. The probe had nothing to go
 *  on, so the worker's own run is the only evidence there is: it hears that and decides. The same red again, or the
 *  retries spent, fails the task with the check's output (go-http, 2026-12-05: held with nobody asked). Probed evidence
 *  that stayed inconclusive holds as it did. */
const unresolved = async (o: Deps, p: Task, refused: Refused, { at, found }: { readonly at: Round; readonly found: Probed }): Promise<Next> => {
  const hold = `${found.which} unresolved — ${found.proof.length === 0 ? 'no throw-probe evidence' : found.proof.join('; ')}`;
  if (found.others) return judged(o, p, found.rest, { ...at, hold });
  const unnamed = unnamedNext(o, p, refused, { at, found });
  if (unnamed !== null) return unnamed;
  const said = at.canAsk ? await cardOf(o, p, { v: refused.v, round: at.retries, probe: found.proof }) : UNASKED;
  const word = unanswered(said) ? null : wordOf(said);
  return word === null || (found.unchecked && word.kind === 'accept') ? { outcome: err(`${HELD}${hold}`) } : acted(o, p, refused, settled(word));
};
