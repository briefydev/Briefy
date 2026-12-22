// The only memory writer (R16, §7): proposals come in as events or calls; duplicates die here; what survives
// is normalised, kinded, stamped with provenance and an expiry, and announced on the bus so the TUI and the
// ledger see every fact that was kept — and every fact that decayed (pain 3).
import { MEMORY } from '../core/budgets.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { memoryScopeOf, reachableFrom } from './store-memories.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Report } from '../workers/report.js';
import { DECISION_SHAPE, ONE_FACT, proposalSchema, splitWhy, workflowSubject, type Proposal, type ProposalInput, type Provenance } from './kinds.js';
import { basename } from 'node:path';
import { names, related, replaceableBy } from './near.js';
import { heldWhere, keptAs, memoryRef, type Replaced } from './rules.js';
import { DECLARATION, DEFAULT_FRESH } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import { learnFrom } from './learn.js';
import type { Memory, Store } from './store.js';

/** What a task's report left behind, for the result card: "kept: 2 facts, 1 decision" (A7). */
type Kept = { readonly facts: number; readonly decisions: number };

export type Curator = {
  /** kept: stored (possibly superseding an older near-duplicate) · not kept: exactly this fact already exists (and was
   *  reconfirmed). `ack` is the one sentence every door says of it; `replaced` is every row the write took the place of,
   *  and `supersedes` the first of them. */
  readonly propose: (input: ProposalInput) => Result<{ id: number; kept: boolean; supersedes: number | null; replaced: readonly Replaced[]; ack: string }, string>;
  /** What a finished worker learned and decided flows into memory, as worker-inferred facts that decay unless reconfirmed. */
  readonly ingest: (taskId: string, report: Report, publisher?: EventBus) => Kept;
  /** Forget one fact by id — the only way anything leaves memory on purpose (R16: still the one writer). */
  readonly forget: (id: number, o?: { readonly quiet?: boolean }) => Result<string, string>;
  /** Drop expired facts; returns how many went. */
  readonly sweep: (now: number) => number;
};

/** FTS5 indexes letters and digits, so a text made of neither is a row `recall` can never return: it was never
 *  de-duplicated (three `!!!` facts became three rows), never reached by `/why`, and only its id could ever
 *  forget it. The one writer refuses it rather than keeping something nothing can find (bugs.md, 2026-09-05). */
const SEARCHABLE = /[\p{L}\p{N}]/u;

/** One spelling for one fact, so a rescan can tell what it already wrote from what is new. */
export const normalise = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/(?<![.。])[.。]+$/u, '');

/** Least trusted first. A worker infers from one task's context; a scan reads the repo itself; the chat's model wrote
 *  down what the developer said; the developer typed it or said yes to it. Replacement runs down this list, never up (A1):
 *  the model's paraphrase never takes the place of the developer's own word. */
const TRUST: Readonly<Record<Provenance, number>> = { worker: 0, curator: 1, scan: 2, chat: 3, user: 4 };

/** May this proposal replace that memory? Only when its source is at least as trusted, and at that rank at
 *  least as confident. Without this a worker's `lessons` line at 0.89 Jaccard deleted a rule the developer
 *  typed and put a 14-day expiry in its place — and the differing word is protected only when it holds a
 *  digit, so `must`, `only` and `always` were dropped as noise (A1). */
const outranks = (p: Proposal, m: Memory): boolean => {
  const theirs = TRUST[m.provenance];
  const ours = TRUST[p.provenance];
  if (ours !== theirs) return ours > theirs;
  // At equal rank a person correcting themselves, or the chat its note of them, is the newest word, not a bid: `remember` is
  // `proposalSchema` minus `source`, so `confidence` is a number the model chose, and gating on it threw away
  // the developer's own correction and read it back as "already known" (R20 review).
  return ours >= TRUST.chat || p.confidence >= m.confidence;
};

/** A person's word never expires; what a worker or the curator inferred does, unless it is confirmed again. */
const expiryFor = (p: Proposal, now: number): number | null => (p.provenance === 'worker' || p.provenance === 'curator' ? now + MEMORY.workerTtlMs : null);

/** A decision proposed as one sentence carries its why after "because". */
const withWhy = (input: ProposalInput): ReturnType<typeof proposalSchema.parse> => {
  const parsed = proposalSchema.parse(input);
  const split = parsed.kind === 'decision' && parsed.why === '' ? splitWhy(parsed.text) : { text: parsed.text, why: parsed.why };
  return { ...parsed, text: normalise(split.text), why: normalise(split.why) };
};

/** A decision without its because is a choice, not a decision (T27): kept as a project fact, and the ack says
 *  the shape a decision takes — so the reviewer's "this was measured — new numbers?" is never said of a choice
 *  nobody measured. The dedup runs on the project fact it becomes. */
const UNREASONED = `as a project fact, not a decision — a decision says why: ${DECISION_SHAPE}`;

/** A row as the ack and the bus name it once it is gone: its id, its words, its day — and the rest of it, so the log
 *  holds enough to put it back if the write that took its place is taken back (task row 76). */
const asReplaced = (m: Memory): Replaced => ({
  id: m.id,
  text: m.text,
  at: m.at,
  was: { kind: m.kind, source: m.source, provenance: m.provenance, confidence: m.confidence, expiresAt: m.expiresAt, why: m.why, tags: m.tags, repo: m.repo },
});

/** A new rule past its ceiling. One put back, or one the repo's own file declares, was accepted as it stands. */
const longRule = (p: Pick<Proposal, 'kind' | 'text' | 'source'>): boolean => p.kind === 'rule' && p.text.length > MEMORY.ruleChars && p.source !== 'undo' && p.source !== DECLARATION;

export const createCurator = (store: Store, bus: EventBus, repo = ''): Curator => {
  /** The ack names the scope the rule actually has, read off the row itself: the repo's name, or '' for everywhere
   *  (`store-memories.ts belongsToRepo`). */
  const heldAt = (id: number): string => {
    const row = store.memoryById(id);
    return row.ok && row.value !== null && row.value.repo !== null ? basename(row.value.repo) : '';
  };
  /** What a write says. Nothing enforces a rule, so its ack says where it holds and that it is told as text. */
  const holding = (p: Pick<Proposal, 'kind' | 'text'>, id: number, replaced: readonly Replaced[] = []): { readonly ack: string } =>
    ({ ack: p.kind === 'rule' ? `${keptAs(id, replaced)} ${heldWhere(heldAt(id))}: ${p.text} — every worker and the chat are told it` : keptAs(id, replaced) });
  /** A row that never expires stays so; any other is renewed. */
  const renewed = (exact: Memory, p: Proposal, now: number): number | null => (exact.expiresAt === null ? null : expiryFor(p, now));
  const reconfirm = (exact: Memory, p: Proposal, now: number): ReturnType<Curator['propose']> => {
    store.confirmMemory(exact.id, renewed(exact, p, now));
    bus.emit({ type: 'memory.duplicate', id: exact.id, text: p.text, source: p.source });
    return ok({ id: exact.id, kept: false, supersedes: null, replaced: [], ...holding(p, exact.id) });
  };
  /** A near-duplicate this proposal does not outrank: the trusted row stands as it is. This is **not** a
   *  reconfirmation — the two texts differ, and one of them may be the other's contradiction, so renewing the
   *  expiry would let disagreement defeat the decay that exists to kill a wrong fact. The line names the text
   *  that is actually held, never the one that was turned away (R29, R20 review). */
  const declined = (near: Memory, p: Proposal): ReturnType<Curator['propose']> => {
    bus.emit({ type: 'memory.duplicate', id: near.id, text: near.text, source: p.source });
    return ok({ id: near.id, kept: false, supersedes: null, replaced: [], ...holding(near, near.id) });
  };
  /** Insert what survived and announce it (R16) with the row it took the place of, so no door says "kept" over a row
   *  that went. */
  const write = (p: Proposal, o: { readonly near: Memory | null; readonly now: number; readonly publisher?: EventBus }): ReturnType<Curator['propose']> => {
    const inserted = store.insertMemory({ text: p.text, kind: p.kind, tags: p.tags, source: p.source, provenance: p.provenance, confidence: p.confidence, expiresAt: expiryFor(p, o.now), why: p.why, repo, here: p.here });
    if (!inserted.ok) return err(inserted.error.message);
    const replaced = o.near === null ? [] : [asReplaced(o.near)];
    const supersedes = replaced[0]?.id ?? null;
    const holds = holding(p, inserted.value, replaced);
    (o.publisher ?? bus).emit({ type: 'memory.written', id: inserted.value, kind: p.kind, text: p.text, source: p.source, supersedes, replaced, back: false });
    return ok({ id: inserted.value, kept: true, supersedes, replaced, ...holds });
  };
  /** A near-duplicate `exact` goes and `p` takes its place, in one transaction: said only once both are saved. */
  const restood = (exact: Memory, p: Proposal, now: number): ReturnType<Curator['propose']> => {
    const pending: Stamped[] = [];
    const publisher = createBus((event) => store.nextSeq(event), (event) => pending.push(event)).forRepo(repo);
    const saved = store.transaction(() => attempt(() => {
      const gone = store.deleteMemory(exact.id);
      if (!gone.ok) throw gone.error;
      const kept = write(p, { near: exact, now, publisher });
      if (!kept.ok) throw new Error(kept.error);
      return kept.value;
    }), () => { for (const event of pending) bus.inject(event); });
    return saved.ok ? saved : err(saved.error.message);
  };
  const proposeOne = (p: Proposal): ReturnType<Curator['propose']> => {
    const now = Date.now();
    const { exact, near } = related(store, p, repo);
    if (exact) return reconfirm(exact, p, now);
    const replaceable = replaceableBy(p, near, repo);
    // A near-duplicate from a source this one does not outrank leaves the trusted row exactly where it is (A1).
    if (replaceable !== null && !outranks(p, replaceable)) return declined(replaceable, p);
    if (replaceable !== null) return restood(replaceable, p, now);
    return write(p, { near: null, now });
  };
  const unreasoned = (p: Proposal): ReturnType<Curator['propose']> => {
    const r = proposeOne({ ...p, kind: 'project' });
    return r.ok && r.value.kept ? ok({ ...r.value, ack: `${r.value.ack} ${UNREASONED}` }) : r;
  };
  /** Where a new line holds, whatever its kind or door: the `fresh` setting, and with none the project it is said in — a
   *  note kept there is not the person's word in every other project. A caller that names a place keeps it: an undo, an
   *  import, the settings dialog and a second machine put a row back where it was. */
  const placed = (said: ReturnType<typeof withWhy>): Proposal => ({ ...said, here: said.here ?? (repo !== '' && (settingIn('fresh', repo)?.value ?? DEFAULT_FRESH) === 'here') });
  const proposeChecked = (p: Proposal): ReturnType<Curator['propose']> => {
    // Validate before deduplication or rule correction can reconfirm or delete an existing row.
    const scope = memoryScopeOf({ repo: null, tags: p.tags });
    if (!scope.ok) return err(scope.error);
    if (p.text === '') return err('empty memory');
    // Refused, never cut (row 41): a fact past this was a row `^Z` after `/forget` could not put back, and a cut one
    // is words nobody wrote. `memory.restore` and `/why` have refused past it since 2026-09-05.
    const chars = p.text.length + p.why.length;
    if (chars > MEMORY.textMax) return err(`${String(chars)} characters, past the ${String(MEMORY.textMax)} one memory holds — ${ONE_FACT}`);
    if (longRule(p)) return err(`a rule goes to every worker, so it is ${String(MEMORY.ruleChars)} characters at most and this is ${String(p.text.length)}: say it in a sentence, or keep it as feedback`);
    if (!SEARCHABLE.test(p.text)) return err('no letters or digits in that — nothing could ever find it again, so say the fact in words');
    if (p.kind === 'workflow' && workflowSubject(p.text) === null) return err('a workflow is learned, not typed: it is what a goal done on two sites shares');
    if (p.kind === 'decision' && p.why === '') return unreasoned(p);
    return proposeOne(p);
  };
  const propose: Curator['propose'] = (input) => proposeChecked(placed(withWhy(input)));
  return {
    propose,
    // What a task leaves in memory, through this curator and one for every repo (row 52, `learn.ts`).
    ingest: (taskId, report, publisher = bus) => learnFrom(report, { store, bus: publisher, repo, taskId, source: `task:${taskId}`, here: publisher === bus ? propose : createCurator(store, publisher, repo).propose, files: names }),
    forget: (id, o) => {
      const found = store.memoryById(id);
      if (!found.ok) return err(found.error.message);
      if (found.value === null) return err(`no memory ${memoryRef(id)}`);
      // The one write that removes a fact on purpose used to cross the boundary every other call defends: a
      // `/forget <id>` from one repo deleted another's private fact, and that repo's client heard nothing —
      // then `^Z` restored the text into the wrong repo, because undo asks the *current* curator (R27).
      if (!reachableFrom(found.value, repo)) return err(`${memoryRef(id)} belongs to ${found.value.repo ?? ''} — open briefy there to forget it`);
      const gone = store.deleteMemory(id);
      if (!gone.ok) return err(gone.error.message);
      bus.emit({ type: 'memory.forgotten', id, kind: found.value.kind, text: found.value.text, here: found.value.repo !== null, ...(o?.quiet === true ? { quiet: true } : {}) });
      return ok(`forgot ${memoryRef(id)} (${found.value.kind}): ${found.value.text}`);
    },
    sweep: (now) => {
      const gone = store.expireMemories(now);
      if (!gone.ok) return 0;
      for (const m of gone.value) bus.emit({ type: 'memory.expired', id: m.id, text: m.text });
      return gone.value.length;
    },
  };
};
