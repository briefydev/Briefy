// **A check that passed on the exact same tree is not run again**: not by a later
// verify round, the fix round's, the review's or the merge's. Each green run is kept as a receipt in Briefy's own store
// (`memory/store-receipts.ts`), which no jail can write, under a key that hashes everything the run depended on: the
// repository, its tree, the declared check and the very command lines it ran, its time cap, what changed and against
// which base, the jail's boundary, the check's environment, the install it ran on and this build of Briefy. The tree,
// not the commit: a merge commit over an unmoved base, an amend or a squash of the same tree is the same proof.
// Nothing here knows any repo's scripts: what is reused is whatever the repo's `.briefy.json` declared.
//
// A tree hash proves nothing of what a check reads from outside it — the network, the clock, a database, a commit's
// message, an ignored file — so the repo says how long a check's pass may stand (`checks.ts reuse`): a day where it
// says nothing, never where it says `false`.
//
// What never becomes a receipt: a red, a timeout, a warning, a run that ran nothing (`ungated`), a flaky pass, and a
// run whose tree was dirty or moved under it — those are observations, not proof of a tree. A receipt that cannot be
// read, or is older than its check allows, is a miss, run again, and said so on the evidence, as is a store that could
// not be read or written.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { built } from '../core/build-info.js';
import { attempt } from '../core/result.js';
import type { ReceiptStore } from '../memory/store-receipts.js';
import { reachedUnder, reachNow, steadily } from '../workers/check-door.js';
import { daemonGit } from '../workers/daemon-git.js';
import { installStamp } from '../workers/deps.js';
import type { Stood } from '../workers/check-packages.js';
import { checkEnv } from '../workers/env.js'; import { inAnyWindow } from '../workers/terminal-env.js';
import type { Jail } from '../workers/jail.js';
import type { DeclaredCheck } from './checks.js';
import { isFlaky } from './steady.js';
import type { Check } from './verify.js';
import { checkExecution, keptFile } from '../core/events.js';
import { stillKept } from './kept.js';

/** Bumped when what a key hashes changes meaning, so no receipt kept under the old meaning is ever read. */
const RECEIPT_VERSION = 2;
/** How long a pass stands for its tree where its check declares no `reuse`. */
const DAY_HOURS = 24;
const MS_PER_HOUR = 3_600_000;

/** What was asked of a check: `checked`, its scoped and wider forms with steady reruns (`verify-scope.ts scopedCheck`);
 *  `run`, its one command. `lines`: every command line it may run. `changed` and `base`: what its forms were chosen on. */
export type ReceiptRequest = {
  readonly purpose: 'checked' | 'run' | 'gate';
  readonly declared: DeclaredCheck;
  readonly lines: readonly string[];
  readonly ms: number;
  readonly changed: readonly string[] | null;
  readonly base: string;
};
type Boundary = Pick<Jail, 'backend' | 'net' | 'opened'>;
/** `tidy`: the checkout's own clean-tree reading (`verify.ts clean`), handed in so this module needs none of verify's. */
type Where = { readonly cwd: string; readonly boundary: Boundary; readonly tidy: () => Promise<Check>; /** What a check of Briefy's own stands on, and so what its pass may stand for (`check-packages.ts stoodOn`). Absent, a task's own. */ readonly packages?: Stood | undefined };
type Book = Pick<ReceiptStore, 'findReceipt' | 'keepReceipt'>;

let book: Book | null = null;
/** Running now, by key: a second caller asking the same of the same tree waits for the first run, never starts one. */
const inFlight = new Map<string, Promise<Ended>>();

/** This process's receipts: the daemon's store, or a host's. None runs every check, as a test that boots nothing does. */
export const useReceipts = (b?: Book): void => {
  book = b ?? null;
};

/** A boot's own store as this process's receipts, from its start until it closes (`boot.ts bootShared`): the bench's
 *  doors and every other boot vouch for a tree as the daemon does. What it returns lets go of this book alone — one a
 *  later boot put in its place stays, and no boot's checks are kept in a store that has closed. */
export const receiptsIn = (b: Book): (() => void) => {
  book = b;
  return () => {
    if (book === b) book = null;
  };
};

/** What a receipt's body must hold to stand for a pass. Anything else is a miss. */
const wholeSha = z.string().regex(/^[0-9a-f]{40}$/u);
const gateProof = z.object({
  kind: z.enum(['checked', 'full', 'merge']),
  tree: wholeSha,
  contract: z.string().regex(/^[0-9a-f]{64}$/u),
  baseline: z.object({ sha: wholeSha, tree: wholeSha }).optional(),
  checks: z.array(z.object({ name: z.string(), scoped: z.boolean(), ungated: z.boolean(), reused: z.boolean(), evidence: z.string() })).min(1),
  validUntil: z.number(),
});
/** A gate's proof distinguishes a checked tip, a whole gate and a merge proved from a validated baseline. */
export type GateProof = z.infer<typeof gateProof>;
const passed = z.object({ name: z.string(), ok: z.literal(true), evidence: z.string(), scoped: z.literal(true).optional(), tests: z.literal(true).optional(), picked: z.array(z.string()).optional(), execution: checkExecution.optional(), proof: gateProof.optional(), kept: z.array(keptFile).optional() });

type Snapshot = { readonly common: string; readonly tree: string; readonly head: string };

/** The committed tree the check would run on, or null where there is none to vouch for: dirty, or unreadable. */
const snapshot = async (cwd: string, tidy: Where['tidy']): Promise<Snapshot | null> => {
  if (!(await tidy()).ok) return null;
  const read = await daemonGit(cwd, ['rev-parse', 'HEAD', 'HEAD^{tree}', '--path-format=absolute', '--git-common-dir']);
  if (!read.ok) return null;
  const [head, tree, common] = read.value.trim().split('\n');
  return head === undefined || tree === undefined || common === undefined ? null : { common, tree, head };
};

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const sorted = (o: object): readonly (readonly [string, unknown])[] => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

/** The install a run stands on: by its name where Briefy gave it and nothing has written to it since. */
const installOf = async ({ cwd, packages }: Pick<Where, 'cwd' | 'packages'>): Promise<readonly string[]> => {
  const now = await installStamp(cwd);
  return packages?.stamp !== undefined && JSON.stringify(now) === JSON.stringify(packages.laid) ? [packages.stamp] : now;
};
const keyOf = async ({ cwd, boundary, packages }: Pick<Where, 'cwd' | 'boundary' | 'packages'>, at: Snapshot, r: ReceiptRequest): Promise<string> =>
  sha(JSON.stringify([RECEIPT_VERSION, at.common, at.tree, r.purpose, sorted(r.declared), r.lines, r.ms, r.changed, r.base, boundary.backend, boundary.net, reachNow(), sha(JSON.stringify(sorted(inAnyWindow(checkEnv(false, boundary.opened?.terminal))))), await installOf({ cwd, packages }), built.version ?? 'source', ...(packages === undefined ? [] : [packages.on])]));

const SHORT = 8;
const reusedFrom = (b: z.infer<typeof passed>, tree: string, at: number): Check => ({
  name: b.name,
  ok: true,
  reused: true,
  evidence: `${b.evidence}\n· reused: passed on tree ${tree.slice(0, SHORT)} at ${new Date(at).toISOString()}, not run again`,
  ...(b.scoped === true ? { scoped: true } : {}),
  ...(b.tests === true ? { tests: true } : {}),
  ...(b.picked === undefined ? {} : { picked: b.picked }),
  ...(b.execution === undefined ? {} : { execution: b.execution }),
  ...(b.kept === undefined ? {} : { kept: b.kept }),
  ...(b.proof === undefined ? {} : { proof: b.proof }),
});
const noted = (c: Check, note: string): Check => (note === '' ? c : { ...c, evidence: `${c.evidence}\n· ${note}` });

/** A pass that proves the tree it ran on: green for real, and nothing about it said otherwise. */
const isProof = (c: Check): boolean => c.ok && c.warning !== true && c.ungated !== true && c.timedOut !== true && !isFlaky(c);
const same = (a: Snapshot | null, b: Snapshot): boolean => a !== null && a.common === b.common && a.tree === b.tree;

/** How many hours a pass of `declared` may stand for its tree: its `reuse`, else a day; none where it said `false`. */
const hoursOf = (declared: ReceiptRequest['declared']): number | null => {
  const said = 'reuse' in declared ? declared.reuse : undefined;
  return said === false ? null : (said ?? DAY_HOURS);
};
const hoursIn = (o: Pick<Where, 'packages'>, declared: ReceiptRequest['declared']): number | null => (o.packages?.on === 'borrowed' ? null : hoursOf(declared));

/** The receipt under `key`, read: a pass to stand for the run, or why there is none to say beside the run's own. */
const lookUp = (b: Book, key: string, hours: number): { readonly hit: Check } | { readonly note: string } => {
  const found = b.findReceipt(key);
  if (!found.ok) return { note: `receipt not read: ${found.error.message}` };
  const row = found.value;
  if (row === null) return { note: '' };
  if (Date.now() - row.at > hours * MS_PER_HOUR) return { note: `receipt older than ${String(hours)} h, so it ran again` };
  const json = attempt((): unknown => JSON.parse(row.body));
  const body = json.ok ? passed.safeParse(json.value) : null;
  return body?.success === true ? { hit: reusedFrom(body.data, row.tree, row.at) } : { note: 'receipt unreadable, so it ran again' };
};

/** A run under a key, and whether its result is that key's to give another who asked the same. */
type Ended = { readonly ran: Check; readonly holds: boolean };
const ranAndKept = async (b: Book, o: Where & { readonly key: string; /** The answers that key holds. */ readonly by: string; readonly at: Snapshot; readonly request: ReceiptRequest }, run: () => Promise<Check>, note: string): Promise<Ended> => {
  const { value, steady, refused } = await steadily(o.by, run), ran = noted(value, note);
  // An answer given while it ran is one its key does not hold, and so is a no: a red that was refused a site, or any run
  // that went by such an answer, stands for itself alone, kept or shared by none.
  const holds = steady && (ran.ok || !refused) && await keyOf(o, o.at, o.request) === o.key;
  if (!holds || !isProof(ran) || !same(await snapshot(o.cwd, o.tidy), o.at)) return { ran, holds };
  const kept = b.keepReceipt({ key: o.key, repo: o.at.common, tree: o.at.tree, head: o.at.head, name: o.request.declared.name, at: Date.now(), body: JSON.stringify(ran) });
  // Briefy's own bookkeeping never turns a pass red: a receipt it could not keep is a note.
  return { ran: kept.ok ? ran : noted(ran, `receipt not kept: ${kept.error.message}`), holds };
};

const usablePass = async (hit: Check): Promise<boolean> => hit.kept === undefined || (await stillKept(hit.kept));
/** **What stands for a run whose book holds a pass**: that pass, while every file it kept is still in the store
 *  (`kept.ts`) — a pass whose files are gone proves nothing kept, and its check runs again and keeps them anew. The look
 *  at the store is a wait, and another run of this key may end in it: so after it the book is read again, once. null
 *  where the check is to run. A book with no pass in it never comes here, and is read once, as ever. */
const standingFor = async (b: Book, at: { readonly key: string; readonly hours: number }, hit: Check): Promise<Check | null> => {
  if (await usablePass(hit)) return hit;
  const again = lookUp(b, at.key, at.hours);
  if ('hit' in again && (await usablePass(again.hit))) return again.hit;
  return null;
};

/** `run`, unless the same request already passed on this exact committed tree, within the hours its check allows: then
 *  that pass, said to be reused. A check that declares `reuse: false` is run every time, its receipts neither read nor kept. */
export const receipted = async (o: Where & { readonly request: ReceiptRequest }, run: () => Promise<Check>): Promise<Check> => {
  const b = book;
  const hours = hoursIn(o, o.request.declared);
  if (b === null || hours === null) return run();
  const at = await snapshot(o.cwd, o.tidy);
  if (at === null) return run();
  const by = reachNow(), key = await keyOf(o, at, o.request);
  const running = await inFlight.get(key);
  if (running !== undefined) return running.holds ? running.ran : receipted(o, run);
  const found = lookUp(b, key, hours);
  const stands = 'hit' in found ? await standingFor(b, { key, hours }, found.hit) : null;
  if (stands !== null) return stands;
  // One may have started while the store was looked at. No wait stands between here and this run's own place.
  if (inFlight.has(key)) return receipted(o, run);
  const note = 'hit' in found ? 'the files it kept are no longer in the store, so it ran again' : found.note;
  const going = ranAndKept(b, { ...o, key, by, at }, run, note).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, going);
  return (await going).ran;
};

type Receipted = (request: ReceiptRequest, run: () => Promise<Check>) => Promise<Check>;
/** One checkout's way to ask: so each call site stays the one line it was. */
export const receiptsFor = (o: Where): Receipted => (request, run) => receipted({ ...o, request }, run);

/** A separate receipt namespace: an individual scoped check can never stand in for a completed gate. */
const gateRequest = (checks: readonly DeclaredCheck[]): ReceiptRequest => ({
  purpose: 'gate',
  declared: { name: 'gate', run: JSON.stringify(checks.map(sorted)), reuse: checks.some((c) => c.reuse === false) ? false : Math.min(...checks.map((c) => hoursOf(c) ?? 0)) },
  lines: checks.map((c) => c.run), ms: 0, changed: null, base: '',
});

const GATE_HEADS = 2000;
const gateHeadsKey = (common: string): string => sha(`gate-heads:${String(RECEIPT_VERSION)}:${common}`);
const headsIn = (b: Book, common: string): readonly string[] => {
  const found = b.findReceipt(gateHeadsKey(common));
  const body = found.ok ? found.value?.body : undefined;
  const json = body === undefined ? null : attempt((): unknown => JSON.parse(body));
  const heads = z.array(wholeSha).safeParse(json?.ok === true ? json.value : null);
  return heads.success ? heads.data : [];
};
/** An index to bound ancestry searches, never proof: every candidate still passes greenGateAt's validation. */
export const greenGateHeads = async (cwd: string): Promise<readonly string[]> => {
  if (book === null) return [];
  const common = await daemonGit(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common.ok ? headsIn(book, common.value.trim()) : [];
};

/** Read proof of a completed gate at a candidate tip, under today's contract, install, environment and jail. */
export const greenGateAt = async (o: Where & { readonly head: string; readonly checks: readonly DeclaredCheck[] }): Promise<Check | null> => {
  const b = book;
  const request = gateRequest(o.checks);
  const hours = hoursIn(o, request.declared);
  if (b === null || hours === null || !wholeSha.safeParse(o.head).success) return null;
  const read = await daemonGit(o.cwd, ['rev-parse', `${o.head}^{tree}`, '--path-format=absolute', '--git-common-dir']);
  if (!read.ok) return null;
  const [tree, common] = read.value.trim().split('\n');
  if (tree === undefined || common === undefined) return null;
  const key = await keyOf(o, { tree, common, head: o.head }, request);
  const found = lookUp(b, key, hours);
  return 'hit' in found && validProof(found.hit.proof, tree, o.checks) ? found.hit : null;
};

/** Whether a gate's key still says all it went by. */
const stillKeyed = async (o: Where, { at, request, key, by }: { readonly at: Snapshot; readonly request: ReceiptRequest; readonly key: string; readonly by: string }): Promise<boolean> => reachedUnder(by) && await keyOf(o, at, request) === key;
const contractOf = (checks: readonly DeclaredCheck[]): string => sha(JSON.stringify(checks.map(sorted)));
/** Only whole checks establish a baseline. Scoped merge proofs inherit one; scoped task results never do.
 *  Requiring `ungated` in the stored schema also rejects older checked proofs that could conceal skipped checks. */
const wholeProof = (proof: GateProof): boolean =>
  proof.kind === 'merge' ? proof.baseline !== undefined : proof.checks.every((c) => !c.scoped && !c.ungated);
const validProof = (proof: GateProof | undefined, tree: string, checks: readonly DeclaredCheck[]): boolean =>
  proof?.tree === tree && wholeProof(proof) && proof.contract === contractOf(checks) && proof.validUntil > Date.now() && checks.every((check) => proof.checks.filter((done) => done.name === check.name).length === 1);

type GateWhere = Where & { readonly checks: readonly DeclaredCheck[]; readonly kind: GateProof['kind']; readonly baseline?: { readonly sha: string; readonly tree: string; readonly proof: GateProof } };
const validBaseline = (o: GateWhere): boolean =>
  o.kind !== 'merge' || (o.baseline !== undefined && validProof(o.baseline.proof, o.baseline.tree, o.checks));
const completeGate = (o: GateWhere, ran: readonly Check[], verdicts: readonly Check[]): boolean => {
  const declared = o.checks.map((c) => ran.filter((r) => r.name === c.name));
  if (declared.length === 0 || declared.some((rs) => rs.length !== 1) || !ran.some(isProof) || !validBaseline(o)) return false;
  if ([...ran, ...verdicts].some((c) => !c.ok || c.warning === true || c.timedOut === true || isFlaky(c))) return false;
  return o.kind === 'merge' || ran.every((c) => c.ungated !== true && c.scoped !== true);
};
const proofOf = (o: GateWhere, at: Snapshot, ran: readonly Check[], started: number): GateProof => {
  const hours = Math.min(...o.checks.map((c) => hoursOf(c) ?? 0));
  return {
    kind: o.kind, tree: at.tree, contract: contractOf(o.checks),
    checks: ran.map((c) => ({ name: c.name, scoped: c.scoped === true, ungated: c.ungated === true, reused: c.reused === true, evidence: c.evidence })),
    validUntil: Math.min(started + hours * MS_PER_HOUR, o.baseline?.proof.validUntil ?? Number.POSITIVE_INFINITY),
    ...(o.baseline === undefined ? {} : { baseline: { sha: o.baseline.sha, tree: o.baseline.tree } }),
  };
};
const keepGate = (b: Book, at: Snapshot, key: string, proof: GateProof): Check | null => {
  const ran: Check = { name: 'gate', ok: true, evidence: `${proof.kind} gate on tree ${at.tree}`, proof };
  if (!b.keepReceipt({ key, repo: at.common, tree: at.tree, head: at.head, name: 'gate', at: Date.now(), body: JSON.stringify(ran) }).ok) return null;
  const heads = [at.head, ...headsIn(b, at.common).filter((head) => head !== at.head)].slice(0, GATE_HEADS);
  b.keepReceipt({ key: gateHeadsKey(at.common), repo: at.common, tree: at.tree, head: at.head, name: 'gate-heads', at: Date.now(), body: JSON.stringify(heads) });
  return ran;
};

/** Snapshot before any checks. Only a complete, stable gate records proof; a scoped merge inherits its baseline's
 *  expiry, so a chain of small merges cannot renew old checks indefinitely. The contract is hashed in full. */
export const gateRecorder = async (o: GateWhere): Promise<(ran: readonly Check[], verdicts?: readonly Check[]) => Promise<Check | null>> => {
  const b = book;
  const request = gateRequest(o.checks);
  const started = Date.now();
  const at = b === null || hoursIn(o, request.declared) === null ? null : await snapshot(o.cwd, o.tidy);
  const by = reachNow(), key = at === null ? null : await keyOf(o, at, request);
  return async (ran, verdicts = ran) => {
    if (b === null || at === null || key === null || !completeGate(o, ran, verdicts)) return null;
    const prior = await greenGateAt({ ...o, head: at.head });
    if (!(await stillKeyed(o, { at, request, key, by })) || !same(await snapshot(o.cwd, o.tidy), at)) return null;
    const proof = proofOf(o, at, ran, started);
    if (proof.validUntil <= Date.now()) return null;
    return prior ?? keepGate(b, at, key, proof);
  };
};

/** A whole gate, recorded with the same before/after boundary as a task's verification. */
export const recordedGate = async (o: GateWhere, run: () => Promise<readonly Check[]>): Promise<readonly Check[]> => {
  const keep = await gateRecorder(o);
  const ran = await run();
  await keep(ran);
  return ran;
};
