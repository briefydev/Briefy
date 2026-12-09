// The only memory writer (R16, §7): proposals come in as events or calls; duplicates die here; what survives
// is normalised, kinded, stamped with provenance and an expiry, and announced on the bus so the TUI and the
// ledger see every fact that was kept — and every fact that decayed (pain 3).
import { MEMORY } from '../core/budgets.js';
import { limitMeant, limitOfRule } from '../core/limits.js';
import { pruneLessons } from './lesson-prune.js';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { belongsToRepo, memoryGoalOf, memoryScopeOf, reachableFrom } from './store-memories.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Report } from '../workers/report.js';
import { DECISION_SHAPE, ONE_FACT, proposalSchema, splitWhy, workflowSubject, type Proposal, type ProposalInput, type Provenance } from './kinds.js';
import { basename } from 'node:path';
import { names, related, replaceableBy } from './near.js';
import { compileRule, type Correction } from './ratchet.js';
import { ackFor, asStrength, keptAs, memoryRef, neverAskOf, READ_BACK_ASK, readBackOf, sameSetting, scopedRule, type KeptRule, type Replaced, type Strength } from './rules.js';
import { preferencesFor } from './preferences.js';
import { DEFAULT_FRESH, preferenceOf } from '../core/prefer.js';
import { whereSaid } from '../core/words.js';
import { contradicts, readOwnWords } from './own-words.js';
import { reachableFrom as reaches } from './store-memories.js';
import { learnFrom } from './learn.js';
import { isLesson, standingBasis, learningTags } from './lesson.js';
import { endSaid, untilLine, type End } from './ends.js';
import type { Memory, Store } from './store.js';

/** What a task's report left behind, for the result card: "kept: 2 facts, 1 decision" (A7). */
type Kept = { readonly facts: number; readonly decisions: number };

export type Curator = {
  /** kept: stored (possibly superseding an older near-duplicate) · not kept: exactly this fact already exists (and was reconfirmed).
   *
   *  `held` is P11's: for a rule, the enforcer that will actually hold it, so whoever acknowledges the write can
   *  say **which one** rather than "kept". Null for every other kind — a project fact is enforced by nothing and
   *  calling it `advice` would read as a rule that failed to compile. `ack` is that sentence, written once in
   *  `memory/rules.ts` so the room, the phone and the tool cannot word it three different ways (R7).
   *
   *  `replaced` is every row the write took the place of — the near-duplicate it corrected, a rule it contradicted —
   *  and `supersedes` the first of them (row 52). */
  readonly propose: (input: ProposalInput) => Result<{ id: number; kept: boolean; supersedes: number | null; replaced: readonly Replaced[]; held: Strength | null; ack: string }, string>;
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

/** Least trusted first. A worker infers from one task's context; a scan reads the repo itself; the developer
 *  typed it. Replacement runs down this list, never up (A1). */
const TRUST: Readonly<Record<Provenance, number>> = { worker: 0, curator: 1, scan: 2, user: 3 };

/** May this proposal replace that memory? Only when its source is at least as trusted, and at that rank at
 *  least as confident. Without this a worker's `lessons` line at 0.89 Jaccard deleted a rule the developer
 *  typed and put a 14-day expiry in its place — and the differing word is protected only when it holds a
 *  digit, so `must`, `only` and `always` were dropped as noise (A1). */
const outranks = (p: Proposal, m: Memory): boolean => {
  const theirs = TRUST[m.provenance];
  const ours = TRUST[p.provenance];
  if (ours !== theirs) return ours > theirs;
  // At equal rank a person correcting themselves is the newest word, not a bid to be scored: `remember` is
  // `proposalSchema` minus `source`, so `confidence` is a number the model chose, and gating on it threw away
  // the developer's own correction and read it back as "already known" (R20 review).
  return p.provenance === 'user' || p.confidence >= m.confidence;
};

/** The end a proposal's words name (task row 76): its fact's own, or the line a compiled rule was typed as — kept as
 *  its `why`, since "never merge to main until friday" is kept as "never merge to main". */
const endOf = (p: Pick<Proposal, 'text' | 'why'>, now: number): End | null => endSaid(p.text, now) ?? endSaid(p.why, now);

/** A rule's line without the end it names (task row 76): "until friday" is when the rule stops, never a condition of
 *  it — read as one, "never merge to main until friday" held on Fridays alone. A line that is nothing but its end
 *  is left as it was. */
const withoutEnd = (text: string): string => {
  const rest = endSaid(text, Date.now())?.rest ?? '';
  return rest === '' ? text : rest;
};

/** **The clauses a rule's line is kept as** (P13, `proposeRule`): the one reading of it, without the end it names — for
 *  the write, and for whoever must know which rows a line still stands behind (`harness/team-rule.ts`). */
export const clausesOf = (line: string): readonly { readonly text: string }[] => readOwnWords(withoutEnd(line));

/** A person's word never expires; what a worker or the curator inferred does, unless it is confirmed again. Either
 *  way a fact ends when its own words say it does (`ends.ts`). */
const expiryFor = (p: Proposal, now: number): number | null => {
  const inferred = p.provenance === 'worker' || p.provenance === 'curator' ? now + MEMORY.workerTtlMs : null;
  const end = endOf(p, now)?.at ?? null;
  return end === null ? inferred : Math.min(end, inferred ?? end);
};

/** A decision proposed as one sentence carries its why after "because"/"since"/"so that". */
/** What was said in the conversation: a line you typed (`front.ts`), or one the front's `remember` tool kept for you. */
const SAID = /^(?:turn|tool):/u;

/** **A worker limit that reads as none is refused out loud** (S198): "… workers 2, here 2" was kept as advice, the ack
 *  read like agreement, and no cap held. A clause that means a limit (`limitMeant`) and that `limitOfRule` cannot read
 *  is said back with the forms it can, and nothing is kept. */
const unreadLimit = (compiled: readonly { readonly text: string }[]): string | null => {
  const missed = compiled.find((c) => limitMeant(c.text) && limitOfRule(c.text) === null);
  return missed === undefined ? null : `“${missed.text}” reads as no worker limit — say it as “run at most N workers” or “at most N workers here”; nothing was kept`;
};
/** …or in the settings dialog (task row 97): what a preference you say again takes the place of. */
const OWN = /^(?:(?:turn|tool):|settings$)/u;
/** Whether a row or a repeat came from your own words (task row 114, `old-lines.ts`): the same reading `restated` makes. */
export const ownSource = (source: string): boolean => OWN.test(source);

const withWhy = (input: ProposalInput): Proposal => {
  const parsed: Proposal = proposalSchema.parse(input);
  const split = parsed.kind === 'decision' && parsed.why === '' ? splitWhy(parsed.text) : { text: parsed.text, why: parsed.why };
  return { ...parsed, text: normalise(split.text), why: normalise(split.why) };
};

/** A decision without its because is a choice, not a decision (T27): kept as a project fact, and the ack says
 *  the shape a decision takes — so the reviewer's "this was measured — new numbers?" is never said of a choice
 *  nobody measured. The dedup runs on the project fact it becomes. */
const UNREASONED = `as a project fact, not a decision — a decision says why: ${DECISION_SHAPE}`;

/** What a correction replaced, kept before the row goes (M12): `/why` answers from this. */
const lineageOf = (store: Store, near: Memory | null, now: number): Correction[] => {
  if (near === null) return [];
  const prior = store.ratchetOf(near.id);
  return [...(prior.ok && prior.value !== null ? prior.value.corrections : []), { at: now, from: near.text }];
};

/** A row as the ack and the bus name it once it is gone: its id, its words, its day — and the rest of it, so the log
 *  holds enough to put it back if the write that took its place is taken back (task row 76). */
const asReplaced = (m: Memory): Replaced => ({
  id: m.id,
  text: m.text,
  at: m.at,
  was: { kind: m.kind, source: m.source, provenance: m.provenance, confidence: m.confidence, expiresAt: m.expiresAt, why: m.why, tags: m.tags, repo: m.repo },
});

/** An ack with the day its fact ends: last, or inside a rule's read-back, before its question. */
const withUntil = (ack: string, at: number): string => {
  const asks = ack.endsWith(READ_BACK_ASK);
  const said = asks ? ack.slice(0, -READ_BACK_ASK.length) : ack;
  return `${said} · ${untilLine(at)}${asks ? READ_BACK_ASK : ''}`;
};

export const createCurator = (store: Store, bus: EventBus, repo = ''): Curator => {
  /** **The ack names the scope the rule actually has, not the repo it was typed in** (row 41, 2026-10-02) — read off
   *  the row itself (row 53), the repo's name or '' for everywhere. A bare rule is stored unscoped and holds everywhere
   *  (`store-memories.ts belongsToRepo`); a `… in this repo` tail, or a line `/import` read off this repo's own files,
   *  binds it to one. Saying "for <repo>" over a rule that in fact binds every repo is the discrepancy this removes:
   *  a push opt-in typed in one repo pushed in all, and the ack said it was local. */
  const heldAt = (id: number): string => {
    const row = store.memoryById(id);
    return row.ok && row.value !== null && row.value.repo !== null ? basename(row.value.repo) : '';
  };
  /** Whether a proposal's row lands in this repo alone, by the store's own reading (`belongsToRepo`). */
  const keptHere = (p: Pick<Proposal, 'kind' | 'text' | 'here'>): boolean => repo !== '' && belongsToRepo(p);
  /** How this proposal will be held, and the sentence that says so (P11). A rule alone has an enforcer; every
   *  other kind is a fact, and calling a fact `advice` would be answering a question nobody asked. */
  const holding = (p: Pick<Proposal, 'kind' | 'text'>, id: number, replaced: readonly Replaced[] = []): { readonly held: Strength | null; readonly ack: string } => {
    if (p.kind !== 'rule') return { held: null, ack: keptAs(id, replaced) };
    const held = compileRule(p.text).target;
    return { held, ack: ackFor({ id, strength: held, text: p.text, where: heldAt(id), replaced }) };
  };
  /** **A fact said again with an end takes that end** (task row 76): the newest word, from a source at least as
   *  trusted — "until friday" said on the Friday is next Friday, and a rule kept for good said "until monday" holds
   *  until Monday. Otherwise a row that never expires stays so, and any other is renewed. */
  const renewed = (exact: Memory, p: Proposal, now: number): number | null =>
    (exact.expiresAt === null && (endOf(p, now) === null || !outranks(p, exact)) ? null : expiryFor(p, now));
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
  /** Insert what survived, carrying the lineage of the near-duplicate it replaced (M12), and announce it (R16) with
   *  every row it took the place of — so no door says "kept" over a row that went (row 52). */
  const write = (p: Proposal, o: { readonly near: Memory | null; readonly contradicted: readonly Memory[]; readonly lineage: readonly Correction[]; readonly now: number; readonly publisher?: EventBus }): ReturnType<Curator['propose']> => {
    const inserted = store.insertMemory({ text: p.text, kind: p.kind, tags: p.tags, source: p.source, provenance: p.provenance, confidence: p.confidence, expiresAt: expiryFor(p, o.now), why: p.why, repo, here: p.here });
    if (!inserted.ok) return err(inserted.error.message);
    const replaced = [...(o.near === null ? [] : [o.near]), ...o.contradicted].map(asReplaced);
    const supersedes = replaced[0]?.id ?? null;
    const holds = holding(p, inserted.value, replaced);
    // A rule compiles to the strongest thing that can enforce it, at once (M12.1); the ratchet keeps the target.
    if (holds.held !== null) store.setRatchet(inserted.value, holds.held, o.lineage);
    // The enforcer rides the event (R29): a client that draws the ack has the fact rather than a second reading
    // of the rule's text, and every client says the same word about the same rule.
    (o.publisher ?? bus).emit({ type: 'memory.written', id: inserted.value, kind: p.kind, text: p.text, source: p.source, supersedes, replaced, held: holds.held, back: false });
    return ok({ id: inserted.value, kept: true, supersedes, replaced, ...holds });
  };
  /** Re-file an unbound/stale candidate when a new source has a standing captured artifact basis.
   *  This preserves provenance; neither repetition nor artifact checks certify the semantic lesson. */
  const restands = (exact: Memory, p: Proposal): boolean => {
    if (!isLesson(exact) || !isLesson(p) || exact.source === p.source || (exact.repo ?? '') !== repo) return false;
    const standing = standingBasis(store);
    return !standing(exact) && standing({ ...p, repo: repo || null });
  };
  const restood = (exact: Memory, p: Proposal, now: number, context: { readonly contradicted: readonly Memory[]; readonly lineage: readonly Correction[] } = { contradicted: [], lineage: [] }): ReturnType<Curator['propose']> => {
    const pending: Stamped[] = [];
    const publisher = createBus((event) => store.nextSeq(event), (event) => pending.push(event)).forRepo(repo);
    const saved = store.transaction(() => attempt(() => {
      const gone = store.deleteMemory(exact.id);
      if (!gone.ok) throw gone.error;
      const kept = write(p, { near: exact, ...context, now, publisher });
      if (!kept.ok) throw new Error(kept.error);
      return kept.value;
    }), () => { for (const event of pending) bus.inject(event); });
    return saved.ok ? saved : err(saved.error.message);
  };
  /** `contradicted`: the kept rules a new rule already took the place of (`proposeRule`), said with it. */
  const proposeOne = (p: Proposal, contradicted: readonly Memory[] = []): ReturnType<Curator['propose']> => {
    const now = Date.now();
    const { exact, near } = related(store, p, repo);
    if (exact) return restands(exact, p) ? restood(exact, p, now) : reconfirm(exact, p, now);
    const replaceable = replaceableBy(p, near, repo);
    // A near-duplicate from a source this one does not outrank leaves the trusted row exactly where it is (A1).
    if (replaceable !== null && !outranks(p, replaceable)) return declined(replaceable, p);
    // Read before the row goes: its ratchet goes with it (A5), and with that every correction before this one — a rule
    // corrected twice kept only the last (2026-10-03).
    const lineage = lineageOf(store, replaceable, now);
    if (replaceable !== null) return restood(replaceable, p, now, { contradicted, lineage });
    return write(p, { near: null, contradicted, lineage, now });
  };
  /** The kept rules this new one cannot be obeyed alongside (P13). Only rules this repo can see, and only the
   *  opposite answer over the same act — `contradicts` owns what that means (R7). */
  const against = (p: Proposal): readonly Memory[] => {
    const rows = store.byKind('rule', repo);
    if (!rows.ok) return [];
    const goalId = memoryGoalOf(p);
    return rows.value.filter((m) => {
      if (!reaches(m, repo) || !contradicts(p.text, m.text)) return false;
      const otherGoal = memoryGoalOf(m);
      return goalId === null || otherGoal === null || goalId === otherGoal;
    });
  };
  /** **A setting said again is your newest word on it** (task row 97; limits and spend since row 114, `rules.ts
   *  sameSetting`): "new rules apply to every project" takes the place of "… this project" said before, in the same
   *  place — and so does the same line said again. Kept side by side, the dialog found the older line "already known"
   *  and showed the newer one for good. Only rules you said yourself go: the team's `.briefy.json` and an import keep
   *  theirs, and a rule kept elsewhere stands where it is. */
  const restated = (p: Proposal): readonly Memory[] => {
    const rows = store.byKind('rule', repo);
    const where = keptHere(p) ? repo : null;
    return rows.ok ? rows.value.filter((m) => OWN.test(m.source) && m.repo === where && memoryGoalOf(m) === memoryGoalOf(p) && sameSetting(p.text, m.text)) : [];
  };
  /** **A line kept for this repo alone takes no rule's place that holds everywhere** (row 53): the first such rule a
   *  clause of it says the opposite of. The newer of two contradicting rules wins, and one that holds in one repo
   *  cannot win over one that holds in all: an imported "don't merge to main without my permission" deleted the
   *  global "never merge to main" for every repo (scope.test.ts, on the old code, 2026-10-03). */
  const widerThan = (p: Proposal, compiled: readonly { readonly text: string }[], contradicted: readonly (readonly Memory[])[]): Memory | undefined =>
    compiled.flatMap((c, i) => (keptHere({ ...p, text: c.text }) ? (contradicted[i] ?? []).filter((m) => m.repo === null) : []))[0];
  /** Why a rule may not take the place of the ones it contradicts, or null where it may. A rule held everywhere is not
   *  overridden by one kept for this repo alone (row 53). Nor is one from a source this one does not outrank, as a
   *  near-duplicate's is not (A1): a worker's "ask me before merge to main" deleted the developer's "never merge to
   *  main" (R20 review of row 52), and the newer is not kept beside it either — two rules answering one act both ways is
   *  what the newer-wins rule exists to prevent. Nor is a rule kept at all that means a worker limit and reads as none
   *  (S198, `unreadLimit`). */
  const turnedAway = (p: Proposal, compiled: readonly { readonly text: string }[], contradicted: readonly (readonly Memory[])[]): ReturnType<Curator['propose']> | null => {
    const unread = unreadLimit(compiled);
    if (unread !== null) return err(unread);
    // A correction may not silently change applicability in either direction, including a broad rule
    // that would otherwise erase a goal's exception. Other goals' non-overlapping rules are independent.
    const elsewhere = contradicted.flat().find((m) => memoryGoalOf(m) !== memoryGoalOf(p));
    if (elsewhere !== undefined) {
      const scope = memoryGoalOf(elsewhere) ?? 'no goal restriction';
      return err(`${memoryRef(elsewhere.id)} “${elsewhere.text}” has a different goal scope (${scope}) and says the opposite — /forget ${memoryRef(elsewhere.id)} first to change its applicability`);
    }
    const wider = widerThan(p, compiled, contradicted);
    if (wider !== undefined) {
      const goal = memoryGoalOf(wider);
      const where = goal === null ? 'everywhere' : `for goal ${goal} across repos`;
      return err(`${memoryRef(wider.id)} “${wider.text}” holds ${where} and says the opposite — /forget ${memoryRef(wider.id)} first if ${basename(repo)} is the exception`);
    }
    const stronger = contradicted.flat().find((m) => !outranks(p, m));
    return stronger === undefined ? null : declined(stronger, p);
  };
  /** **A rule is kept in its compiled form, never in its prose** (P13). The owner's line is understood once,
   *  here, and what the judge, the jail, the verifier and the hook read afterwards is only what came out of
   *  that — so nothing re-reads a sentence at the moment it has to decide.
   *
   *  The line the owner typed is not lost: it rides on the row as its `why`, so `/why` answers in the words
   *  they actually used. And a rule the grammar could not compile comes back **as they wrote it**, as advice,
   *  with an ack that says plainly that nothing can enforce it (`ackFor`).
   *
   *  A contradiction is said back with both and the newer wins, which means the older row goes: two rules of the
   *  owner's giving opposite answers to one act is not a state the judge can be left in (deny-before-ask would
   *  silently pick for them). Each compiled rule says which rows it took the place of, as a correction does. */
  const proposeRule = (p: Proposal): ReturnType<Curator['propose']> => {
    const compiled = clausesOf(p.text);
    const contradicted = compiled.map((c) => [...against({ ...p, text: c.text }), ...restated({ ...p, text: c.text })]);
    const refused = turnedAway(p, compiled, contradicted);
    if (refused !== null) return refused;
    for (const row of contradicted.flat()) store.deleteMemory(row.id);
    const written = compiled.map((c, i) => ({ text: c.text, result: proposeOne({ ...p, text: c.text, why: c.text === p.text ? p.why : p.text }, contradicted[i]) }));
    const first = written[0];
    if (first?.result.ok !== true) return first?.result ?? err('nothing to keep');
    // Each where its row holds: a clause already kept everywhere is said so, beside the rest kept for this repo (row 53).
    const kept: readonly KeptRule[] = written.flatMap((w) => (w.result.ok ? [{ id: w.result.value.id, text: w.text, strength: asStrength(w.result.value.held), where: heldAt(w.result.value.id) }] : []));
    // One rule, kept in the words it was typed in: P11's ack already reads it back and names its enforcer, and
    // a second wording of the same sentence would be two acks for one fact (R7).
    if (kept.length === 1 && compiled[0]?.text === p.text) return first.result;
    const replaced = new Map(written.flatMap((w) => (w.result.ok ? w.result.value.replaced : [])).map((r) => [r.id, r]));
    return ok({ ...first.result.value, ack: readBackOf(kept, heldAt(first.result.value.id), [...replaced.values()]) });
  };
  const unreasoned = (p: Proposal): ReturnType<Curator['propose']> => {
    const r = proposeOne({ ...p, kind: 'project' });
    return r.ok && r.value.kept ? ok({ ...r.value, ack: `${r.value.ack} ${UNREASONED}` }) : r;
  };
  /** **A fact that ends says the day in its ack** (task row 76): the end is read by code, so the one place a misreading
   *  shows is the line that answers the person who typed it — inside a rule's read-back, before its question, so the
   *  day is checked with the rule. The row's own expiry, a worker's fourteen days included. */
  const saidUntil = (p: Proposal, r: ReturnType<Curator['propose']>): ReturnType<Curator['propose']> => {
    const end = endOf(p, Date.now());
    if (!r.ok || end === null) return r;
    const row = store.memoryById(r.value.id);
    const at = row.ok ? (row.value?.expiresAt ?? null) : null;
    // Said again, the row holds the end these words name; a row that turned them away holds its own, unsaid here.
    if (at === null || (!r.value.kept && at !== end.at)) return r;
    return ok({ ...r.value, ack: withUntil(r.value.ack, at) });
  };
  /** **"…in this project" holds for every clause a line is kept as** (task row 91): the grammar reads the words as where
   *  the rule holds (`scopedRule`), and the clauses `proposeRule` keeps no longer carry them. A folder git has never seen
   *  has no here to keep it in, and keeping it everywhere would be the opposite of what was said. */
  /** **Where a rule said with no place holds** (task row 93): your own word for it — `new rules apply to every project`,
   *  kept like any rule (`preferences.ts`) — and with none, the project it is said in (task row 97, `DEFAULT_FRESH`). Read
   *  for what you say in the conversation alone; an undo, an import, the settings dialog and a second machine keep the
   *  place a row already had or its line names. A place the line names outranks it: "in every project" is that. */
  const byDefault = (said: Proposal): boolean =>
    repo !== '' && SAID.test(said.source) && whereSaid(said.text).where === null && neverAskOf(said.text) === null && preferenceOf(said.text)?.kind !== 'fresh' && (preferencesFor(store, repo).fresh?.value ?? DEFAULT_FRESH) === 'here';
  const proposeRuleHere = (said: Proposal): ReturnType<Curator['propose']> => {
    const words = scopedRule(said.text);
    return words && repo === '' ? err('“in this project” needs a git repo, and this folder has none — nothing was kept; say it without those words to keep it everywhere') : proposeRule({ ...said, here: said.here || words || byDefault(said) });
  };
  const proposeChecked = (p: Proposal): ReturnType<Curator['propose']> => {
    // Validate before deduplication or rule correction can reconfirm or delete an existing row.
    const scope = memoryScopeOf({ repo: null, tags: p.tags });
    if (!scope.ok) return err(scope.error);
    if (p.text === '') return err('empty memory');
    // Refused, never cut (row 41): a fact past this was a row `^Z` after `/forget` could not put back, and a cut one
    // is words nobody wrote. `memory.restore` and `/why` have refused past it since 2026-09-05.
    const chars = p.text.length + p.why.length;
    if (chars > MEMORY.textMax) return err(`${String(chars)} characters, past the ${String(MEMORY.textMax)} one memory holds — ${ONE_FACT}`);
    if (!SEARCHABLE.test(p.text)) return err('no letters or digits in that — nothing could ever find it again, so say the fact in words');
    if (p.kind === 'workflow' && workflowSubject(p.text) === null) return err('a workflow is learned, not typed: it is what a goal done on two sites shares');
    if (p.kind === 'decision' && p.why === '') return unreasoned(p);
    return p.kind === 'rule' ? proposeRuleHere(p) : proposeOne(p);
  };
  const propose: Curator['propose'] = (input) => {
    const raw = withWhy(input);
    const p = isLesson(raw) ? { ...raw, tags: [...learningTags(store, raw.source, raw.tags, repo)] } : raw;
    return saidUntil(p, proposeChecked(p));
  };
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
      // A lesson useful too rarely goes with the expired (the learning plan, step 2): it lapses now, and leaves below.
      pruneLessons(store, bus, now);
      const gone = store.expireMemories(now);
      if (!gone.ok) return 0;
      for (const m of gone.value) bus.emit({ type: 'memory.expired', id: m.id, text: m.text });
      return gone.value.length;
    },
  };
};
