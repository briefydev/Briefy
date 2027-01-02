// The only memory writer (R16, §7): proposals come in as events or calls; duplicates die here; what survives
// is normalised, kinded, stamped with provenance and an expiry, and announced on the bus so the TUI and the
// ledger see every fact that was kept — and every fact that decayed (pain 3).
import { MEMORY } from '../core/budgets.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { memoryScopeOf, reachableFrom, saidHere } from './store-memories.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Report } from '../workers/report.js';
import { DECISION_SHAPE, IMPORTED, ONE_FACT, proposalSchema, whoseSaid, workflowSubject, type Proposal, type ProposalInput, type Provenance } from './kinds.js';
import { basename } from 'node:path';
import { names, related, sameGoal } from './near.js';
import { heldWhere, keptAs, memoryRef, type Replaced } from './rules.js';
import { DECLARATION, DEFAULT_FRESH } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import { learnFrom } from './learn.js';
import type { Memory, Store } from './store.js';

/** What a task's report left behind, for the result card: "kept: 2 facts, 1 decision" (A7). */
type Kept = { readonly facts: number; readonly decisions: number };

/** How a row is forgotten: `quiet` with no line in the chat, and `by` whom, the user or Briefy keeping its own notes, which
 *  `^Z` never takes back (`core/undo.ts`). */
type Forgetting = { readonly quiet?: boolean; readonly by: 'user' | 'briefy' };
export type Curator = {
  /** kept: stored (possibly superseding an older near-duplicate) · not kept: exactly this fact already exists (and was
   *  reconfirmed). `ack` is the one sentence every door says of it; `replaced` is every row the write took the place of,
   *  and `supersedes` the first of them. */
  readonly propose: (input: ProposalInput) => Result<{ id: number; kept: boolean; supersedes: number | null; replaced: readonly Replaced[]; ack: string }, string>;
  /** What a finished worker learned and decided flows into memory, as worker-inferred facts that decay unless reconfirmed. */
  readonly ingest: (taskId: string, report: Report, publisher?: EventBus) => Kept;
  /** Forget one fact by id — the only way anything leaves memory on purpose (R16: still the one writer). */
  readonly forget: (id: number, o: Forgetting) => Result<string, string>;
  /** The person says a fact already kept is theirs, as it stands: only for a yes of theirs at this machine's own terminal. */
  readonly own: (id: number) => Result<void, Error>;
  /** This repo's own files no longer say a fact somebody else kept or another repo declares too: it stays, as theirs. */
  readonly undeclare: (id: number) => Result<void, Error>;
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

/** May this proposal replace that memory? Only when its source is at least as trusted, and below the chat's rank at
 *  least as confident (A1). */
const outranks = (p: Proposal, m: Memory): boolean => {
  const theirs = TRUST[m.provenance];
  const ours = TRUST[p.provenance];
  if (ours !== theirs) return ours > theirs;
  // At equal rank a person correcting themselves, or the chat its note of them, is the newest word, not a bid.
  return ours >= TRUST.chat || p.confidence >= m.confidence;
};

/** The source of a line `/import` kept and the person then said themselves: theirs, whatever its file says later. Never a
 *  turn's own, which a spend line is moved to a setting by (`dialog-rules.ts`). */
const SAID_TOO = 'you';
const saidToo = (exact: Memory, p: Proposal): string | undefined =>
  exact.source.startsWith(IMPORTED) && !p.source.startsWith(IMPORTED) && TRUST[p.provenance] >= TRUST.chat ? SAID_TOO : undefined;

/** Whether this makes a row the person's: put back as kept before, it changes nothing of one that is theirs already. */
const nowTheirs = (row: Memory, p: Proposal): boolean => p.owner === true && !(p.before === true && row.owner === true);
/** What a row takes from the line that says it again. One the person now says too is theirs with their own reason or none, never
 *  the one another gave. Rows match whatever their case: one is spelt as the person spells it, or else as the repo's files do. */
const restated = (row: Memory, p: Proposal): Parameters<Store['confirmMemory']>[2] => {
  const mine = nowTheirs(row, p);
  return { source: saidToo(row, p), ...(mine && !saidHere(row) ? { why: p.why } : {}), ...(mine || (p.declared === true && !saidHere(row)) ? { text: p.text } : {}) };
};

/** A person's word never expires; what a worker or the curator inferred does, unless it is confirmed again. */
const expiryFor = (p: Proposal, now: number): number | null => (p.provenance === 'worker' || p.provenance === 'curator' ? now + MEMORY.workerTtlMs : null);

const cleaned = (input: ProposalInput): ReturnType<typeof proposalSchema.parse> => {
  const parsed = proposalSchema.parse(input);
  return { ...parsed, text: normalise(parsed.text), why: normalise(parsed.why) };
};

/** A decision without its `why` is a choice, not a decision (T27): kept as a project fact, and the ack says
 *  the shape a decision takes — so the reviewer's "this was measured — new numbers?" is never said of a choice
 *  nobody measured. The dedup runs on the project fact it becomes. */
const UNREASONED = `as a project fact, not a decision — a decision says why: ${DECISION_SHAPE}`;

/** A row as the ack and the bus name it once it is gone: its id, its words, its day — and the rest of it, so the log
 *  holds enough to put it back if the write that took its place is taken back (task row 76). */
const asReplaced = (m: Memory): Replaced => ({
  id: m.id,
  text: m.text,
  at: m.at,
  was: { kind: m.kind, source: m.source, provenance: m.provenance, confidence: m.confidence, expiresAt: m.expiresAt, why: m.why, tags: m.tags, repo: m.repo, ...whoseSaid(m) },
});

/** A new rule past its ceiling. One put back, or one the repo's own file declares, was accepted as it stands. */
const longRule = (p: Pick<Proposal, 'kind' | 'text' | 'source' | 'before'>): boolean => p.kind === 'rule' && p.text.length > MEMORY.ruleChars && p.source !== 'undo' && p.before !== true && p.source !== DECLARATION;

export const createCurator = (store: Store, bus: EventBus, repo = ''): Curator => {
  /** The ack names the scope the rule actually has, read off the row itself: the repo's name, or '' for everywhere
   *  (`store-memories.ts belongsToRepo`). */
  const heldAt = (id: number): string => {
    const row = store.memoryById(id);
    return row.ok && row.value !== null && row.value.repo !== null ? basename(row.value.repo) : '';
  };
  /** What a write says. Nothing enforces a rule, so its ack says where it holds and that it is told as text. */
  const holding = (p: Pick<Proposal, 'kind' | 'text' | 'owner'>, id: number, gone: readonly Replaced[] = []): { readonly ack: string } => {
    // The chat reads this back: while it runs as the person, not the words of a line that was never theirs.
    const replaced = p.owner === true ? gone.filter((r) => r.was?.owner === true) : gone;
    return { ack: p.kind === 'rule' ? `${keptAs(id, replaced)} ${heldWhere(heldAt(id))}: ${p.text} — every worker and the chat are told it` : keptAs(id, replaced) };
  };
  /** A row that never expires stays so; any other is renewed. */
  const renewed = (exact: Memory, p: Proposal, now: number): number | null => (exact.expiresAt === null ? null : expiryFor(p, now));
  /** The same fact came again. */
  const said = (row: Memory, p: Proposal, expiresAt: number | null): void => {
    const counted = store.confirmMemory(row.id, expiresAt, restated(row, p));
    if (nowTheirs(row, p) && counted.ok) store.ownMemory(row.id, p.before === true ? 'before' : 'here');
    if (p.declared === true && counted.ok) store.declareMemory(row.id, repo);
  };
  const reconfirm = (exact: Memory, p: Proposal, now: number): ReturnType<Curator['propose']> => {
    said(exact, p, renewed(exact, p, now));
    bus.emit({ type: 'memory.duplicate', id: exact.id, text: p.text, source: p.source });
    return ok({ id: exact.id, kept: false, supersedes: null, replaced: [], ...holding(p, exact.id) });
  };
  /** Insert what survived and announce it (R16) with the row it took the place of, so no door says "kept" over a row
   *  that went. */
  const write = (p: Proposal, o: { readonly gone: Memory | null; readonly now: number; readonly publisher?: EventBus }): ReturnType<Curator['propose']> => {
    const inserted = store.insertMemory({ text: p.text, kind: p.kind, tags: p.tags, source: p.source, provenance: p.provenance, confidence: p.confidence, expiresAt: expiryFor(p, o.now), why: p.why, repo, here: p.here, ...(p.owner === undefined ? {} : { owner: p.owner }), ...(p.before === undefined ? {} : { before: p.before }), ...(p.declared === undefined ? {} : { declaredIn: [repo] }) });
    if (!inserted.ok) return err(inserted.error.message);
    const replaced = o.gone === null ? [] : [asReplaced(o.gone)];
    const supersedes = replaced[0]?.id ?? null;
    const holds = holding(p, inserted.value, replaced);
    (o.publisher ?? bus).emit({ type: 'memory.written', id: inserted.value, kind: p.kind, text: p.text, source: p.source, supersedes, replaced, back: false });
    return ok({ id: inserted.value, kept: true, supersedes, replaced, ...holds });
  };
  /** The trusted row stands as it is, not renewed: `p` says something else, so it confirms nothing. */
  const declined = (stands: Memory, p: Proposal): ReturnType<Curator['propose']> => {
    bus.emit({ type: 'memory.duplicate', id: stands.id, text: stands.text, source: p.source });
    return ok({ id: stands.id, kept: false, supersedes: null, replaced: [], ...holding(stands, stands.id) });
  };
  /** `gone` goes and `p` takes its place, in one transaction: said only once both are saved. */
  const restood = (gone: Memory, p: Proposal, now: number): ReturnType<Curator['propose']> => {
    const pending: Stamped[] = [];
    const publisher = createBus((event) => store.nextSeq(event), (event) => pending.push(event)).forRepo(repo);
    const saved = store.transaction(() => attempt(() => {
      const deleted = store.deleteMemory(gone.id);
      if (!deleted.ok) throw deleted.error;
      const kept = write(p, { gone, now, publisher });
      if (!kept.ok) throw new Error(kept.error);
      return kept.value;
    }), () => { for (const event of pending) bus.inject(event); });
    return saved.ok ? saved : err(saved.error.message);
  };
  /** One row off the store on purpose, said on the bus with what puts it back. */
  const dropped = (m: Memory, o: Forgetting): Result<void, Error> => {
    const gone = store.deleteMemory(m.id);
    if (gone.ok) bus.emit({ type: 'memory.forgotten', id: m.id, kind: m.kind, text: m.text, here: m.repo !== null, source: m.source, ...whoseSaid(m), ...(o.quiet === true ? { quiet: true } : {}), by: o.by });
    return gone.ok ? ok(undefined) : err(gone.error);
  };
  /** Whether a row that says the correction already can stand for it: as trusted as its source, and holding as far. */
  const standsFor = (exact: Memory, old: Memory, p: Proposal): boolean =>
    exact.id !== old.id && TRUST[exact.provenance] >= TRUST[p.provenance] && (exact.repo === null || old.repo !== null);
  /** A correction another row says already: that row stands as it is, and the one corrected goes. */
  const givenWay = (old: Memory, stands: Memory, p: Proposal): ReturnType<Curator['propose']> => {
    const gone = dropped(old, { quiet: true, by: 'briefy' }), replaced = [asReplaced(old)];
    if (gone.ok) said(stands, p, stands.expiresAt);
    return gone.ok ? ok({ id: stands.id, kept: true, supersedes: old.id, replaced, ...holding(p, stands.id, replaced) }) : err(gone.error.message);
  };
  /** The row a proposal says it corrects, or why it may not take that row's place. */
  const corrected = (p: Proposal): Result<Memory | null, string> => {
    if (p.replaces === undefined) return ok(null);
    const found = store.memoryById(p.replaces), ref = memoryRef(p.replaces);
    if (!found.ok) return err(found.error.message);
    const row = found.value;
    if (row === null || !reachableFrom(row, repo)) return err(`nothing was kept: there is no ${ref} here to replace`);
    if (!sameGoal(p, row)) return err(`nothing was kept: ${ref} and this line do not belong to the same goal`);
    return outranks(p, row) ? ok(row) : err(`nothing was kept: ${ref} is the user's own word, so it stands until they take it back with /forget ${ref}`);
  };
  /** `p` in the place of the row it names; `exact` is the row that says it already. */
  const correct = (old: Memory, exact: Memory | null, p: Proposal): ReturnType<Curator['propose']> => {
    if (exact !== null && standsFor(exact, old, p)) return givenWay(old, exact, p);
    // It holds where the line it corrects did: here alone, or everywhere.
    return restood(old, { ...p, here: old.repo !== null }, Date.now());
  };
  const proposeOne = (p: Proposal): ReturnType<Curator['propose']> => {
    const now = Date.now();
    const { exact, outdated } = related(store, p, repo), named = corrected(p);
    if (!named.ok) return named;
    if (named.value !== null && named.value.text !== p.text) return correct(named.value, exact, p);
    if (exact !== null) return reconfirm(exact, p, now);
    if (outdated === null) return write(p, { gone: null, now });
    return outranks(p, outdated) ? restood(outdated, p, now) : declined(outdated, p);
  };
  const unreasoned = (p: Proposal): ReturnType<Curator['propose']> => {
    const r = proposeOne({ ...p, kind: 'project' });
    return r.ok && r.value.kept ? ok({ ...r.value, ack: `${r.value.ack} ${UNREASONED}` }) : r;
  };
  /** Where a new line holds, whatever its kind or door: the `fresh` setting, and with none the project it is said in — a
   *  note kept there is not the person's word in every other project. A caller that names a place keeps it: an undo, an
   *  import, the settings dialog and a second machine put a row back where it was. */
  const placed = (said: ReturnType<typeof cleaned>): Proposal => ({ ...said, here: said.here ?? (repo !== '' && (settingIn('fresh', repo)?.value ?? DEFAULT_FRESH) === 'here') });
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
  const propose: Curator['propose'] = (input) => proposeChecked(placed(cleaned(input)));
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
      const gone = dropped(found.value, o);
      if (!gone.ok) return err(gone.error.message);
      return ok(`forgot ${memoryRef(id)} (${found.value.kind}): ${found.value.text}`);
    },
    own: (id) => store.ownMemory(id),
    undeclare: (id) => store.undeclareMemory(id, repo),
    sweep: (now) => {
      const gone = store.expireMemories(now);
      if (!gone.ok) return 0;
      for (const m of gone.value) bus.emit({ type: 'memory.expired', id: m.id, text: m.text });
      return gone.value.length;
    },
  };
};

/** The curator as the person's own session has it: it says back no words of a line that is not theirs, and what it keeps on a
 *  turn or command they `typed` is theirs where the proposal says so (`theirs`). What a goal learned or a review said is not. */
export const forOwner = (curator: Curator, store: Pick<Store, 'memoryById'>, { typed = true }: { readonly typed?: boolean } = {}): Curator => ({
  ...curator,
  propose: (p) => {
    if (typed && p.theirs === true) return curator.propose({ ...p, owner: true });
    const kept = curator.propose(p);
    return kept.ok && kept.value.replaced.some((r) => r.was?.owner !== true) ? ok({ ...kept.value, ack: keptAs(kept.value.id, []) }) : kept;
  },
  forget: (id, o) => {
    const row = store.memoryById(id), gone = curator.forget(id, o);
    return gone.ok && !(row.ok && row.value?.owner === true) ? ok(`forgot ${memoryRef(id)}`) : gone;
  },
});
