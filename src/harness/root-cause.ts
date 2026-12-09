// **One root-cause task for a failure that repeats** (front-door E5, docs/research/front-door-2026-10-27.md; the owner,
// 2026-10-25: "if you are seeing any continuous failure fix it yourself or fix always the root cause"). On 2026-10-27 the
// race's tasks ended five times on one probe that did not load and three times on one spec refusal, and the chat's shell
// guard went five review rounds on one kind of miss: each was patched where it landed, and nothing filed the cause until a
// person read the trail. Here every failure is read into signatures — the test files a queue send-back's red lines name,
// a failed task's own words with its paths, numbers and ids taken out — and the second task to fail on one signature
// files one task for its cause, with both pieces of evidence. Counted off the store, so a restart loses no count and a
// failure said twice counts once; marked in its brief, so it is never filed twice — and never filed for a failure that
// open work already quotes (g208 and g209, 2026-10-28, were filed one and nine minutes after g207 named their stop).
import { createHash, randomUUID } from 'node:crypto';
import type { EventBus, Stamped } from '../core/events.js';
import { parseBriefLine } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Wait } from '../core/wait.js';
import { nativeRefused, ownFault, stoppedBy } from '../core/words.js';
import { log } from '../core/log.js';
import { taskIn, type Store } from '../memory/store.js';
import { TERMINAL } from './landing.js';
import { redCasesOf, redLinesOf } from './red-alone.js';
import { ruling, type Evidence } from './throw-probe.js';
import { REF_CUT, storedAnswer } from './turn-join.js';

/** How far back a repeat is looked for: a day's worth of a busy repo's endings. */
const LOOK_BACK = 400;
/** The mark a root-cause task carries in its brief: `root-cause:<8 hex>` of its signature. */
export const MARK = 'root-cause:';
const MARK_HEX = 8;
const EVIDENCE_CHARS = 600;
/** A task's own words up to where they start quoting what a run printed last. */
const QUOTED = / — it said last:.*$/su;
/** Where a failure's own words end and what followed it begins (`; no checkpoint came: …`, `; stopped, its slot …`). */
const FOLLOWED = /; .*$/su;

const ENDINGS = ['task.failed', 'task.alert'];
/** A signature shorter than this many words ("blocked") is too common to say a brief quotes this failure. */
const QUOTE_WORDS = 4;
/** What each hole `plain` leaves stands for again, as a pattern. */
const HOLES: ReadonlyMap<string, string> = new Map([['<path>', '\\S+'], ['<sha>', '#?[0-9a-f]{7,40}'], ['<n>', '#?\\d+(?:\\.\\d+)?']]);
/** How many tasks fail on one signature before its cause is filed: the second is the repeat. */
const REPEATS = 2;

/** A failure's words with what differs between two of the same failure taken out: paths, numbers, task ids, hashes,
 *  and what followed it — the same stop told again with its aftermath is the same failure (g209 beside g208).
 *  Exhausted PR repairs keep their PR number: another PR's root task cannot carry this PR's next fix. */
const plain = (text: string): string => {
  const pr = /^PR #\d+ CI check /u.exec(text)?.[0] ?? '';
  return pr + (text.slice(pr.length).split('\n')[0] ?? '').replace(QUOTED, '').replace(FOLLOWED, '').split(' ').map((w) => (w.includes('/') ? '<path>' : w)).join(' ').replace(/#?\b[0-9a-f]{7,40}\b/gu, '<sha>').replace(/#?\d+(?:\.\d+)?/gu, '<n>').trim();
};

export type AttributionInput = {
  readonly message: string;
  /** A proven common cause supplied by a caller, never the run id alone. */
  readonly incident?: string;
  /** Consume the outside-service classifier's result, without interpreting its log again. */
  readonly classification?: { readonly infrastructure: boolean };
  /** A matching repair already proven red on main, or its receipt for this unchanged PR head. */
  readonly mainRepair?: string;
  readonly wait?: Wait;
  readonly evidence?: Evidence;
};
export type Attribution = AttributionInput & {
  readonly kind: 'outside' | 'base' | 'change' | 'unrelated' | 'unknown';
  readonly signature: string;
};
const OUTSIDE_WAITS: ReadonlySet<string> = new Set(['vendor', 'quota']);

const probeKind = (evidence: Evidence): Attribution['kind'] => {
  const extra = evidence.kind === 'based' ? evidence.cases.head.filter((c) => !evidence.cases.base.includes(c)) : [];
  const compared: Evidence = extra.length === 0 ? evidence : { kind: 'reachable', file: evidence.file, hits: [], why: `red only with the change: ${extra.join('; ')}` };
  const decision = ruling([compared]);
  if (decision.kind === 'worker') return 'change';
  if (decision.kind !== 'unrelated') return 'unknown';
  return evidence.kind === 'based' || evidence.kind === 'startup' ? 'base' : 'unrelated';
};

const evidenceSignature = (input: AttributionInput): string => {
  const evidence = input.evidence;
  if (evidence === undefined) return `failed: ${input.message}`;
  const base = evidence.kind === 'based' || evidence.kind === 'startup' ? `${evidence.base}: ` : '';
  return `${base}${evidence.file}: ${input.message}`;
};

const ownedKind = (input: AttributionInput): Attribution['kind'] => {
  if ((input.mainRepair?.trim() ?? '') !== '') return 'base';
  return input.evidence === undefined ? 'unknown' : probeKind(input.evidence);
};

/** One decision over facts already collected by service admission and the base probe. Missing proof never blames
 *  the worker. Preserve the original message and wait so each consumer can use its existing send-back or hold. */
export const attributionOf = (input: AttributionInput): Attribution => {
  const signature = input.incident ?? evidenceSignature(input);
  if (input.classification?.infrastructure === true || OUTSIDE_WAITS.has(input.wait?.kind ?? '')) return { ...input, kind: 'outside', signature };
  return { ...input, kind: ownedKind(input), signature };
};

type FailureIncident = { readonly signature: string; readonly files: readonly string[]; readonly evidence: string };
const queueGroup = (headers: readonly string[], error = '', place = ''): readonly FailureIncident[] =>
  redCasesOf([...headers, error].join('\n')).map((c) => ({
    signature: `red in the merge queue: ${headers.length > 1 && place !== '' && c.timeout !== true ? `${error.trim()}${place}` : `${c.file}${c.name === undefined ? '' : ` > ${c.name}`}`}`,
    files: [c.file],
    evidence: [...headers, error, place.trim()].filter((s) => s !== '').join('\n'),
  }));

/** Vitest prints several FAIL headers before one shared setup/hook error. Those headers are evidence of one cause,
 *  not one repair each. Separate error groups retain their own signatures, including their throw site. */
export const incidentsOf = (why: string): readonly FailureIncident[] => {
  const lines = redLinesOf(why);
  const incidents: FailureIncident[] = [];
  let headers: string[] = [];
  for (const [i, line] of lines.entries()) {
    if (redCasesOf(line).length > 0) headers.push(line);
    else if (!line.trimStart().startsWith('❯')) {
      const place = lines[i + 1]?.trimStart().startsWith('❯') === true ? ` ${lines[i + 1]?.trim() ?? ''}` : '';
      incidents.push(...queueGroup(headers, line, place));
      headers = [];
    }
  }
  incidents.push(...queueGroup(headers));
  return groupedIncidents(incidents);
};

const groupedIncidents = (incidents: readonly FailureIncident[]): readonly FailureIncident[] => {
  const grouped = new Map<string, FailureIncident>();
  for (const incident of incidents) {
    const previous = grouped.get(incident.signature);
    grouped.set(incident.signature, { ...incident, files: [...new Set([...(previous?.files ?? []), ...incident.files])], evidence: [...new Set([previous?.evidence, incident.evidence])].filter((s) => s !== undefined).join('\n') });
  }
  return [...grouped.values()];
};

/** What makes two failures one failure; none for an ending that is no failure — a task you stopped, a send-back with
 *  no red lines to read, a turn the native Codex door would not start (its usage, your stop: `nativeRefused`) — nor
 *  for a fault of Briefy's own (`words.ts OWN_FAULT`), whose cause no task in this repo can reach. */
export const signaturesOf = (e: Stamped): readonly string[] => {
  if (e.type === 'task.alert') return e.kind === 'queue-out' && e.why !== undefined ? incidentsOf(e.why).map((i) => i.signature) : [];
  return e.type === 'task.failed' && stoppedBy(e.message) === null && !nativeRefused(e.message) && !ownFault(e.message) ? [attributionOf({ message: e.message, incident: `failed: ${plain(e.message)}` }).signature] : [];
};

/** The signature as a pattern a brief that quotes the failure matches: its holes take any path, hash or number, and any
 *  run of spaces stands for the line breaks a brief wraps it at. Null where too few words are left to tell. */
const quoteOf = (signature: string): RegExp | null => {
  const said = signature.replace(/^failed: /u, '');
  let end = said.length;
  while (end > 0 && /[.\s]/u.test(said[end - 1] ?? '')) end -= 1;
  const words = said.slice(0, end);
  if (words.split(/\s+/u).filter((w) => !HOLES.has(w)).length < QUOTE_WORDS) return null;
  const source = words.split(/(<path>|<sha>|<n>)/u).map((part) => HOLES.get(part) ?? part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+')).join('');
  return new RegExp(source, 'u');
};

export const markOf = (signature: string): string => `${MARK}${createHash('sha256').update(signature).digest('hex').slice(0, MARK_HEX)}`;
const evidenceOf = (e: Stamped): string => (e.type === 'task.failed' ? e.message : e.type === 'task.alert' ? (e.why ?? e.detail) : '').slice(0, EVIDENCE_CHARS);

/** The line filed for a signature's cause, with the two endings that share it. */
const rootLineOf = (signature: string, endings: readonly Stamped[]): string => {
  const evidence = endings.map((e) => `#${'taskId' in e ? String(e.taskId) : '?'}: ${evidenceOf(e)}`).join('\n');
  return `Find and fix the root cause (${markOf(signature)}) of a failure that repeated on ${String(endings.length)} tasks: ${signature}.\nEvidence:\n${evidence}\nFix the cause, not one more patch where it landed: one regression test that fails before and passes after, in the nearest existing test file. Run only the touched files' tests, typecheck, lint on the changed files and dup.`;
};

export type RootCauseOptions = {
  readonly store: Pick<Store, 'recent' | 'tasks' | 'task' | 'goals' | 'findRequest' | 'takeRequest' | 'answerRequest'>;
  readonly bus: EventBus;
  readonly repo: string;
  /** The front's own filing door (`front.file`): the line filed as any task is, its id said back. */
  readonly file: (line: string) => Promise<string>;
  /** The marks filed by every repo this daemon serves, held from the moment one is filed. Each repo has its own filer
   *  and reads only its own rows, and a filing's row lands seconds after it is sent: g242 and g243 (2026-10-31 03:04,
   *  3 s apart) were one Codex usage read failing in two repos, each filer blind to the other's. Absent — a test of
   *  one filer — and the filer holds its own. */
  readonly claimed?: Set<string>;
};

const claims = new WeakMap<object, Set<string>>();
/** The marks filed on one shared boot (`boot.ts Shared`), across every repo it serves: one set per daemon. */
export const claimsOf = (daemon: object): Set<string> => {
  const held = claims.get(daemon) ?? new Set<string>();
  claims.set(daemon, held);
  return held;
};

export type IncidentClaim =
  | { readonly kind: 'filed'; readonly answer: string }
  | { readonly kind: 'reused'; readonly work: 'task' | 'goal'; readonly id: string }
  | { readonly kind: 'claimed' }
  | { readonly kind: 'unavailable'; readonly why: string };
export type ClaimOptions = Pick<RootCauseOptions, 'bus' | 'file' | 'claimed'> & {
  readonly store: Pick<Store, 'tasks' | 'goals' | 'findRequest' | 'takeRequest' | 'answerRequest'>;
};
type Incident = { readonly signature: string; readonly line: string };
type ClaimState = Omit<ClaimOptions, 'file'>;
type Reserved = { readonly kind: 'reserved'; readonly ref: string; readonly mark: string };

/** Read framed task text too, so old heals without a mark can cover a shared cause in another file. */
export const matchesIncident = (brief: string, signature: string): boolean => {
  if (brief.includes(markOf(signature))) return true;
  if (brief.includes(MARK)) return false;
  const task = parseBriefLine(brief).task;
  const incidents = incidentsOf(task);
  return incidents.length > 0 ? incidents.some((i) => i.signature === signature) : quoteOf(signature)?.test(task) === true;
};

/** Existing marks are permanent receipts; unmarked work covers the failure only while it remains open. Return its
 *  identity so PR repair and verification can attach to it rather than silently dropping the duplicate request. */
const matchingWork = (store: ClaimOptions['store'], signature: string): Result<Extract<IncidentClaim, { kind: 'reused' }> | null, Error> => {
  const tasks = store.tasks();
  const goals = store.goals();
  if (!tasks.ok) return tasks;
  if (!goals.ok) return goals;
  const mark = markOf(signature);
  const task = tasks.value.find((t) => t.brief.includes(mark) || (!TERMINAL.has(t.state) && t.state !== 'dropped' && matchesIncident(t.brief, signature)));
  if (task !== undefined) return ok({ kind: 'reused', work: 'task', id: task.id });
  const goal = goals.value.find((g) => g.state !== 'merged' && g.state !== 'dropped' && matchesIncident(g.line, signature));
  return ok(goal === undefined ? null : { kind: 'reused', work: 'goal', id: goal.id });
};

/** Whether work for this incident is there to reuse, or cannot be read: a claim files nothing then, and says which. */
export const repairComing = (store: ClaimOptions['store'], signature: string): boolean => {
  const matching = matchingWork(store, signature);
  return !matching.ok || matching.value !== null;
};

/** Advance only past explicit failed answers; pending, successful and unreadable receipts still block. Each retry
 *  has its own atomic INSERT OR IGNORE and unique owner, including across processes. No elapsed-time recovery. */
const reserveIncident = (store: ClaimOptions['store'], mark: string, signature: string): Result<string | null, Error> => {
  let ref = `incident:${mark}`;
  for (let retry = 1; ; retry += 1) {
    const before = store.findRequest('', ref);
    if (!before.ok) return before;
    if (before.value === null) break;
    const answer = storedAnswer(before.value.answer);
    if (answer.ok || answer.error === REF_CUT) return ok(null);
    ref = `incident:${mark}:retry:${String(retry)}`;
  }
  const owner = JSON.stringify({ signature, claim: randomUUID() });
  const taken = store.takeRequest('', ref, owner);
  if (!taken.ok) return taken;
  const held = store.findRequest('', ref);
  if (!held.ok) return held;
  return held.value === null ? err(new Error('incident claim receipt disappeared')) : ok(held.value.input === owner ? ref : null);
};

/** A rejected filing's answer is durable before its claim can be released. */
const rejectReserved = (o: ClaimState, ref: string, mark: string, failure: string): IncidentClaim => {
  const rejected = o.store.answerRequest('', ref, JSON.stringify(err(failure)));
  if (rejected.ok) o.claimed?.delete(mark);
  const why = rejected.ok ? failure : `${failure}; could not record rejection: ${rejected.error.message}`;
  o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: rejected.ok ? `Repair filing failed; retry available: ${why}` : `Repair filing needs recovery: ${why}` });
  return { kind: 'unavailable', why };
};

const finishReserved = (o: ClaimState, ref: string, text: string, result: IncidentClaim): IncidentClaim => {
  const answered = o.store.answerRequest('', ref, JSON.stringify(ok({ text })));
  o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: text });
  return answered.ok ? result : { kind: 'unavailable', why: answered.error.message };
};

/** A rejected promise can still have created work. Keep that success reserved across repos and restarts too. */
const filedReserved = (o: ClaimState, { ref, mark }: Reserved, incident: Incident, filed: Result<string, Error>): IncidentClaim => {
  if (filed.ok) return finishReserved(o, ref, filed.value, { kind: 'filed', answer: filed.value });
  const matching = matchingWork(o.store, incident.signature);
  if (!matching.ok) {
    const why = `${filed.error.message}; could not inspect filed work: ${matching.error.message}`;
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `Repair filing needs recovery: ${why}` });
    return { kind: 'unavailable', why };
  }
  return matching.value === null
    ? rejectReserved(o, ref, mark, filed.error.message)
    : finishReserved(o, ref, `Reusing ${matching.value.work} ${matching.value.id} after a lost filing answer`, matching.value);
};

/** Reserve before the asynchronous filing door. Recheck work before retrying an explicit rejection, and mark every
 *  filing so a repair created before a lost answer can be reused. Receipts use the existing action answer format. */
type Reservation = IncidentClaim | Reserved;
const beginIncident = (o: ClaimState, incident: Incident): Reservation => {
  if (incident.signature.trim() === '' || incident.line.trim() === '') return { kind: 'unavailable', why: 'An incident needs a signature and a repair request' };
  const matching = matchingWork(o.store, incident.signature);
  if (!matching.ok) return { kind: 'unavailable', why: matching.error.message };
  if (matching.value !== null) return matching.value;
  const mark = markOf(incident.signature);
  if (o.claimed?.has(mark) === true) return { kind: 'claimed' };
  const reserved = reserveIncident(o.store, mark, incident.signature);
  if (!reserved.ok) return { kind: 'unavailable', why: reserved.error.message };
  if (reserved.value === null) return { kind: 'claimed' };
  o.claimed?.add(mark);
  o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `Finding one repair for ${incident.signature}` });
  return { kind: 'reserved', ref: reserved.value, mark };
};

const markedLine = (incident: Incident, mark: string): string => incident.line.includes(mark) ? incident.line : `${incident.line}\n(${mark})`;

const withIncident = <T>(o: ClaimState, incident: Incident, file: (reserved: Reserved) => T): IncidentClaim | T => {
  const reservation = beginIncident(o, incident);
  return reservation.kind === 'reserved' ? file(reservation) : reservation;
};

export const claimIncident = async (o: ClaimOptions, incident: Incident): Promise<IncidentClaim> =>
  withIncident(o, incident, async (reserved) => filedReserved(o, reserved, incident, await tryCatch(() => o.file(markedLine(incident, reserved.mark)))));

/** Main observation and verification create a task synchronously; use the same durable reservation as the filer. */
export const claimIncidentSync = (o: ClaimState & { readonly file: (line: string) => Result<string, Error> }, incident: Incident): IncidentClaim =>
  withIncident(o, incident, (reserved) => filedReserved(o, reserved, incident, o.file(markedLine(incident, reserved.mark))));

/** Each task's newest ending on `signature`, among `endings`. */
const byTaskOn = (signature: string, endings: readonly Stamped[]): readonly Stamped[] => {
  const byTask = new Map<string, Stamped>();
  for (const ending of endings) if ('taskId' in ending && signaturesOf(ending).includes(signature)) byTask.set(String(ending.taskId), ending);
  return [...byTask.values()];
};

/** A root-cause task's own ending must never start another root-cause loop. */
const ofARoot = (o: RootCauseOptions, e: Stamped): boolean => 'taskId' in e && (taskIn(o.store, String(e.taskId))?.brief.includes(MARK) ?? false);

/** The same filing and deduplication for observed task endings and exhausted PR repairs. */
export const rootFiler = (o: RootCauseOptions): ((signature: string, endings: readonly Stamped[]) => Promise<string | null>) => {
  /** What this daemon filed, in any repo: a second ending heard before the first filing's row exists files nothing more. */
  const filed = o.claimed ?? new Set<string>();
  return async (signature, endings) => {
    const tasks = byTaskOn(signature, endings).filter((e) => !ofARoot(o, e));
    if (tasks.length < REPEATS) return null;
    const claim = await claimIncident({ ...o, claimed: filed }, { signature, line: rootLineOf(signature, tasks.slice(-REPEATS)) });
    if (claim.kind === 'unavailable') throw new Error(claim.why);
    if (claim.kind === 'filed') return claim.answer;
    return claim.kind === 'reused' ? `${claim.work === 'task' ? '#' : ''}${claim.id}` : null;
  };
};

/** Listens for endings and files one root-cause task per signature that a second task fails on. */
export const createRootCause = (o: RootCauseOptions): { readonly stop: () => void } => {
  const fileFor = rootFiler(o);
  const heard = (e: Stamped): void => {
    const fresh = signaturesOf(e);
    if (fresh.length === 0 || ofARoot(o, e)) return;
    const read = o.store.recent(ENDINGS, LOOK_BACK, o.repo);
    const endings = [...(read.ok ? read.value : []).filter((r) => r.seq !== e.seq), e];
    for (const signature of fresh) void fileFor(signature, endings).catch((error: unknown) => {
      log(`${o.repo}: could not file root cause for ${signature} — ${String(error)}`);
    });
  };
  const off = o.bus.subscribe((e) => {
    if (e.type === 'task.failed' || (e.type === 'task.alert' && e.kind === 'queue-out')) heard(e);
  });
  return { stop: off };
};
