// What a standing rule *is* (P11): its grammar, what it can be matched against, and how strongly it is held.
//
// The owner writes a line — "never deploy to cloudflare", "don't merge to main without my permission" — and it
// becomes a row of memory of kind `rule`. This module is the one place that reads such a line (R7): the ratchet
// asks it which enforcer the rule compiles to, `harness/never.ts` asks it what to match a call against, and
// `harness/judge.ts` asks it both. Three readings of one grammar is three different sets of rules.
//
// **The four gaps this closes** (P11): a rule could only ever be a deny or a sentence, so there was no way to
// say *ask me*; the verb list stopped at `execute` and knew nothing of merge, deploy, publish, release, send;
// and nothing told the owner which enforcer — if any — was actually going to hold the line they had written.
// The fourth gap, that Briefy's own acts never consulted the table at all, is `harness/judge.ts`.
//
// The **natural-language** half is deliberately not here. Reading a rule out of a sentence nobody shaped for us
// is P13's item, and it compiles down to this grammar rather than replacing it. What this understands is the
// canonical forms plus the negatives a person actually types.
import { MEMORY } from '../core/budgets.js';
import { localDate } from '../core/time.js';
import { asks, whereSaid } from '../core/words.js';
import { COAUTHOR_TRAILER, namesCoAuthor, preferenceOf, samePreference, type MergeWay, type Preference } from '../core/prefer.js';
import { limitOfRule, limitSaid } from '../core/limits.js';
import type { Memory } from './store-memories.js';
import { whenEffect, whenOf } from './when.js';

/** How strongly a rule is held, strongest first. The word is what the owner is told and what `/memory` lists:
 *  a check the verifier runs · a path the jail refuses · an act the judge refuses · an act the judge asks about
 *  · a line in the worker's rules file, which is all that is left when nothing can enforce it.
 *
 *  `judge` and `advice` were `hook` and `pinned`: the first named the vendor's own pre-tool hook, which is one
 *  of the two callers rather than the enforcer, and the second named where the text was put rather than what it
 *  was worth. Rows written under the old words are read back through `asStrength`. */
export type Strength = 'check' | 'jail' | 'judge' | 'ask' | 'answer' | 'permit' | 'advice';

const STRENGTHS: readonly Strength[] = ['check', 'jail', 'judge', 'ask', 'answer', 'permit', 'advice'];

/** What each strength promises, in the words the ack and the listing both use (R7): one sentence per enforcer,
 *  and the honest one for a rule nothing can hold. An ack that says "kept" over advice is the failure P11
 *  exists to remove. */
export const HELD: Readonly<Record<Strength, string>> = {
  check: 'the verifier runs it on every task',
  jail: 'the jail refuses the path outright',
  judge: 'the judge refuses it — a worker’s call and briefy’s own act alike',
  ask: 'the judge raises a card every time, in every mode',
  answer: 'the supervisor decides; payments past the budget and secrets leaving the jail are declined and listed, not asked',
  permit: 'the floors read it: what it names goes through and is listed, never asked about',
  advice: 'nothing can enforce it, so it rides in the worker’s rules file',
};

/** **What a rule does past its strength** (row 41). Three kinds of rule have no enforcer among the six, so they compile
 *  to advice, and act all the same: a limit, which the fleet reads from the next spawn (`harness/limits.ts`,
 *  `core/limits.ts limitOfRule`), the leave to push what a merge landed (`pushLeaveOf`, `harness/merge-after.ts`), and a
 *  when-rule, which the rooms act on at a turn's end (task row 87, `when.ts`, `harness/room-when.ts`).
 *  Said by its strength alone, each was "nothing can enforce it … and that is all" — the limit while the settings
 *  dialog showed its number (2026-10-01), the leave while main went to origin after every merge. `said` is the
 *  sentence, `short` the few words a read-back has room for. */
type Effect = { readonly said: string; readonly short: string };

const PUSHES: Effect = { said: 'it lets briefy push landed work to origin after every merge', short: 'lets briefy push landed work' };

/** How each landing reads, said of every merge Briefy makes (task row 93). */
const LANDS: Readonly<Record<MergeWay, string>> = { squash: 'is one squashed commit', merge: 'keeps its commits under a merge commit', rebase: 'is replayed, with no merge commit' };

/** **A preference, said as what it does** (task row 93, `core/prefer.ts`): the ack, the read-back and `/memory` say how
 *  Briefy works now, where "nothing can enforce it" would be untrue of a line that every merge and every agent reads. */
const preferredEffect = (p: Preference): Effect => {
  if (p.kind === 'coauthor') return p.allow ? { said: 'each agent may add a co-author line, as its CLI does by default', short: 'co-author line allowed' } : { said: 'every agent is told to leave the co-author line out', short: 'no co-author line' };
  if (p.kind === 'into') return { said: `Briefy merges into ${p.branch} whatever branch your checkout is on, and opens pull requests against it`, short: `merges into ${p.branch}` };
  if (p.kind === 'way') return { said: `every merge Briefy makes ${LANDS[p.way]}`, short: `${p.way} merges` };
  return { said: `a rule said with no place holds ${p.where === 'here' ? 'only in the project it is said in' : 'in every project'}`, short: `new rules ${p.where === 'here' ? 'stay in their project' : 'hold everywhere'}` };
};

export const effectOf = (text: string): Effect | null => {
  const limit = limitOfRule(text);
  if (limit !== null) return { said: `the fleet holds it: ${limitSaid(limit)}, from the next task`, short: 'held by the fleet' };
  const when = whenOf(text);
  if (when !== null) return whenEffect(when);
  const preferred = preferenceOf(text);
  if (preferred !== null) return preferredEffect(preferred);
  return pushLeaveOf(text)?.gated === false ? PUSHES : null;
};

const spendPer = (text: string): string | null => {
  const lift = liftOf(text);
  return lift?.kind === 'spend' ? lift.per : null;
};

/** **A rule Briefy acts on, and no agent can** (task row 114): what a rule does past its strength (`effectOf`: where a new
 *  rule is kept, the branch and the way work lands, a limit, a when-rule, the leave to push), a "never ask me", and a
 *  ceiling on spend. Every agent read them under "Rules (must follow)" — "new rules apply to every project", "run at most
 *  12 workers here" — and could do nothing with them. Two kinds stay the agents': the co-author line (their own commits
 *  carry the trailer or not) and a permit (".env may be read" names their own act). */
export const briefysOwn = (text: string): boolean => {
  if (preferenceOf(text)?.kind === 'coauthor') return false;
  return effectOf(text) !== null || neverAskOf(text) !== null || spendPer(text) !== null;
};

/** **One setting, one row in its place** (task row 114, after row 97's preferences): two worker counts, or two ceilings on
 *  one spend, are one setting said twice, and the newer takes the older's place. Kept side by side, "run at most 12
 *  workers" said again after "… 8" read back "at most 12 workers at once" while 8 held. A count said "here" and one said
 *  plainly are one count too: a repo's own reads the plain one as its own (`harness/limits.ts repoScoped`). */
export const sameSetting = (a: string, b: string): boolean => {
  if (samePreference(a, b)) return true;
  if (limitOfRule(a) !== null) return limitOfRule(b) !== null;
  const per = spendPer(a);
  return per !== null && per === spendPer(b);
};

/** A strength's own words with what the rule does past them: in their place for advice — "nothing can enforce it" is
 *  untrue of a line that acts — and after them where the strength holds it as well, as the floors hold "push to
 *  origin is fine". */
const withEffect = (strength: Strength, words: string, effect: string | undefined): string => {
  if (effect === undefined) return words;
  return strength === 'advice' ? effect : `${words}; ${effect}`;
};

/** **What holds a rule, said once** (R7): the ack, the phone's `kept mN` line (`clients/outbound.ts`) and `/memory`
 *  (`view.ts`) say it in these words, so no surface can say less of a rule than it does. */
export const heldBy = (strength: Strength, text: string): string => withEffect(strength, HELD[strength], doesPast(strength, text)?.said);
/** What a rule does past its strength: its effect, or a loose rule's card. */
export const doesPast = (strength: Strength, text: string): Effect | null => effectOf(text) ?? asksPast(strength, text);

/** **A loose rule's other half** (`matchersOf`): the card the judge raises on any act with its verb that names none of
 *  its objects, said beside its strength, so no surface announces as a refusal alone a rule that mostly asks. */
const asksPast = (strength: Strength, text: string): Effect | null => {
  const body = strength === 'judge' ? standingOf(text)?.body : undefined;
  const m = body === undefined ? null : matchersOf(body);
  if (m?.loose !== true || m.verb === null || m.patterns.every((p) => p === m.verb)) return null;
  return { said: `any other ${m.verb} raises a card that quotes it`, short: `a card on any other ${m.verb}` };
};

/** **A memory row's id, said apart from work's** (walk 6, 2026-11-29): the rule was "kept #17", the next task was #17
 *  too, and the chat offered "/forget 17" beside "/merge 17" — two small counters said one way. A task is `#17` and a
 *  goal `g4`; a kept line is `m17`, everywhere Briefy says one. Lowercase: `merge-way.ts CITED` reads `M17` as a cited
 *  design id. The worker's brief keeps its own `#N` handle, the one its report's `facts_used` cites (`compile.ts cited`). */
export const memoryRef = (id: number): string => `m${String(id)}`;

/** The memory id a person typed: `m17` only — null when it names none. A bare `17` or `#17` is a task's (walk 7,
 *  2026-11-29: `/forget 1`, meant for task #1, forgot memory m1 with no question), so it names no memory row. */
export const memoryIdOf = (typed: string): number | null => {
  const digits = /^m(\d+)$/iu.exec(typed.trim())?.[1];
  const id = digits === undefined ? 0 : Number(digits);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** A row a write took the place of: the near-duplicate it corrected, or a rule it contradicted (row 52). */
/** `was`: the rest of the row, enough to put it back as it was (task row 76). */
export type Replaced = { readonly id: number; readonly text: string; readonly at: number; readonly was?: Omit<Memory, 'id' | 'at' | 'text' | 'confirmed'> | undefined };

/** **The conflict, said back with both** (P13). A row that goes does not go in silence: the older words and the day
 *  they were written are on the line, because a fact the owner forgot writing is the one they will fight. It said
 *  "keep both? write the older one again", and the older one written again replaces the newer, contradiction or
 *  near-duplicate alike (proven 2026-10-03) — so it says only what happened. */
const replacesLine = (rows: readonly Replaced[]): string => `replaced ${rows.map((r) => `${memoryRef(r.id)} “${r.text}” from ${localDate(r.at)}`).join(' and ')}`;

/** **What a write did, said first** (R7, row 52): `kept mN` when nothing went, and `replaced mM “…” from <day> with mN`
 *  when a row did. "kept #N" was said over "the api service …" deleted for "the web service …", N the deleted row's
 *  own id — the store gives a new row the id of the one just gone — so an ack that only says "kept" hides a loss. */
export const keptAs = (id: number, replaced: readonly Replaced[]): string => (replaced.length === 0 ? `kept ${memoryRef(id)}` : `${replacesLine(replaced)} with ${memoryRef(id)}`);

/** A fact as written, for the doors that hear of it on the bus — the room's line and the phone's say these words. */
export const writtenLine = (e: { readonly id: number; readonly text: string; readonly replaced: readonly Replaced[]; readonly back?: boolean }): string =>
  `${e.back === true ? `put back ${memoryRef(e.id)}` : keptAs(e.id, e.replaced)}: ${e.text}`;

/** **Where a row holds, said once** (R7): `everywhere`, or `for <repo>` — the ack's words, the read-back's and the
 *  `/import` card's (row 53). `where` is the repo's name, or '' for a row that holds everywhere. */
export const heldWhere = (where: string): string => (where === '' ? 'everywhere' : `for ${where}`);

/** **The acknowledgement is part of the feature, not decoration** (P11). The owner writes a rule and is told
 *  which enforcer holds it — and told plainly when none does. An ack that says "kept" over a line nothing can
 *  enforce is the failure this item exists to remove: it is the difference between a rule and a wish, and only
 *  briefy knows which one was just written.
 *
 *  `where` is the repo the rule belongs to, or empty for one that holds everywhere. */
export const ackFor = (o: { readonly id: number; readonly strength: Strength; readonly text: string; readonly where: string; readonly replaced?: readonly Replaced[] }): string => {
  const scope = heldWhere(o.where);
  const kept = keptAs(o.id, o.replaced ?? []);
  if (o.strength === 'advice' && effectOf(o.text) === null) return `${kept} as advice ${scope} — nothing can enforce “${o.text}”, so it rides in the worker’s rules file and that is all`;
  return `${kept} ${scope}: ${o.text} — ${heldBy(o.strength, o.text)}; /why explains it`;
};

/** The same promise in three or four words, for the read-back — where one line has to carry several rules and
 *  a sentence each would not fit (P13). One owner with `HELD`, so the long form and the short form of what an
 *  enforcer promises can never drift apart (R7). */
const BY: Readonly<Record<Strength, string>> = {
  check: 'run by the verifier',
  jail: 'refused by the jail',
  judge: 'refused by the judge',
  ask: 'a card every time',
  answer: 'briefy answers, never you',
  permit: 'read by the floors',
  advice: 'nothing can enforce it',
};

/** A rule as it was kept, for the read-back. `where`: where this one holds, when it is not where the line does — one
 *  of its clauses was already kept everywhere, the rest only for this repo (row 53). */
export type KeptRule = { readonly id: number; readonly text: string; readonly strength: Strength; readonly where?: string };

/** **The read-back** (P13) — and it is the whole safety of understanding an unshaped line. One line: every
 *  compiled rule the owner's sentence became, each with the enforcer that holds it, and the question. Nothing is
 *  enforced that the owner did not see read back, so this has to fit on one row and say the truth on it.
 *
 *  The correction is a word, not a keystroke: saying it again differently supersedes what was kept (the curator's
 *  near-duplicate path), which is the same way every other corrected fact is corrected. What the line took the
 *  place of comes first, as every ack's does (`keptAs`). */
/** The read-back's question: what a line ends on when it asks to be checked. */
export const READ_BACK_ASK = '. Right? — say it again differently to correct it';

export const readBackOf = (kept: readonly KeptRule[], where: string, replaced: readonly Replaced[] = []): string => {
  const at = (k: KeptRule): string => k.where ?? where;
  const each = (k: KeptRule): string => `${memoryRef(k.id)} ${k.text} (${withEffect(k.strength, BY[k.strength], doesPast(k.strength, k.text)?.short)})`;
  // Each scope once, in the order its first rule came: "kept everywhere: mN … · kept for api: mN …".
  const held = [...new Set(kept.map(at))].map((w) => `kept ${heldWhere(w)}: ${kept.filter((k) => at(k) === w).map(each).join(' · ')}`);
  const went = replaced.length === 0 ? '' : `${replacesLine(replaced)} — `;
  return `${went}${held.join(' · ')}${READ_BACK_ASK}`;
};

const LEGACY: Readonly<Record<string, Strength>> = { hook: 'judge', pinned: 'advice' };

/** Text from the store narrowed to a strength we have (R9: parse, never cast), with the two old words mapped. */
export const asStrength = (v: unknown): Strength => (typeof v === 'string' ? (STRENGTHS.find((s) => s === v) ?? LEGACY[v] ?? 'advice') : 'advice');

/** The verbs a rule may forbid or gate. The first thirteen are what `compileNever` already knew; the rest are
 *  P11's, and they are the ones the owner's own two sentences need — "don't merge to main", "don't deploy to
 *  cloudflare" were both advice before this line. `drop` and `migrate` are here because a database is the one
 *  place where a mistake is not a revert. */
const VERBS = 'run|use|call|touch|edit|modify|delete|remove|read|open|push|install|execute|merge|deploy|publish|release|send|email|migrate|drop';

/** An object may be introduced by a preposition and still be the object: "never merge **to** main" names `main`,
 *  and matching the literal "to main" against `git merge --no-ff briefy/t4` finds nothing. */
const PREPOSITION = '(?:to|into|onto|on|from|at|in|for|with|against)\\s+';

/** Up to three words of object — a branch, a host, a path, a command fragment. */
const OBJECT = '((?:[\\w./*@:-]+\\s?){1,3})';

const VERB_OBJECT = new RegExp(`\\b(?:${VERBS})\\s+(?:${PREPOSITION})?${OBJECT}`, 'iu');

/** The openers that mean "not this". `never` is the canonical one and the only one the ack echoes back; the
 *  others are what a person types, and the item's own headline example — "don't merge to main without my
 *  permission" — opens with one of them.
 *
 *  The act starts at the first character past the blanks (row 41): `standingOf` reads every rule row whole, and
 *  left to start inside a run of blanks before a line break, the act cost the square of the run (557 ms at 20k). */
const NEGATIVE = /^(?:never|don['’]?t|do not|dont|no)\s+(?!\s)(.+)$/iu;

/** …and the ways of saying "but ask me first". A rule that carries one of these is an `ask`, not a `never`:
 *  the act still happens, it just never happens silently.
 *
 *  "Without asking" asks only behind a negative (row 53, proven 2026-10-03): "never push without asking" asks before every
 *  push, but in a line that forbids nothing it is the leave itself — "push to origin without asking", "merge to dev
 *  without asking" were kept as their opposites, "ask me before …". The other three ask however they are said. */
const UNASKED = String.raw`without (?:my |your )?(?:permission|approval|asking(?: me)?|consent)`;
const ASKED_ANYWAY = String.raw`only with (?:my|your) (?:permission|approval)|unless i say so|but ask (?:me )?first`;
const PERMISSION = new RegExp(String.raw`\b(?:${UNASKED}|${ASKED_ANYWAY})\b`, 'iu');
const ASKS_ANYWAY = new RegExp(String.raw`\b(?:${ASKED_ANYWAY})\b`, 'iu');
const ASK_BEFORE = /^(?:ask|check with|confirm with)\s+(?:me|us)\s+(?:before|about)\s+(?!\s)(.+)$/iu;
const UNASKED_AT = new RegExp(String.raw`\b${UNASKED}\b`, 'iu');
/** **A negative anywhere before "without asking" asks** (R20 review of row 53): "You MUST NOT push to main without approval"
 *  — the usual wording of a repo's own instruction file — "should never", "under no circumstances", "you shouldn't". Only
 *  a line that forbids nothing before it is the leave. */
const NEGATION = /\b(?:not|never|no|nobody|nothing|cannot|forbidden|prohibited|disallowed)\b|n['’]t\b/iu;
const negatedBefore = (clause: string): boolean => {
  const at = UNASKED_AT.exec(clause)?.index;
  return at !== undefined && NEGATION.test(clause.slice(0, at));
};

/** A rule the grammar recognises: which of the two it is, the half that names the act, and what was said after it. */
export type Standing = { readonly kind: 'never' | 'ask'; readonly body: string; readonly aside: string };

/** **A rule is its own clause** (row 53, proven 2026-10-03). What follows it — why, or what to do instead — is the
 *  owner's too, and rides with the rule as said, but names nothing it binds: read whole, "never run an eval with bare
 *  `npx tsx …` — it uses the owner's ~/.briefy …; set BRIEFY_HOME or use scripts/evals.sh" was a jail over ~/.briefy
 *  and, in a worktree, over scripts/evals.sh, the file it says to use; "— it fails when the tests are red" made a rule
 *  hold only on a red tree. The clause ends at a stop — a dash, a semicolon, a colon, a comma, a bracket, a full stop —
 *  before a word that opens an explanation or an alternative, or at "because". Before anything else the stop goes on
 *  naming the rule's own objects: "never touch ~/.ssh, ~/.aws or /etc/hosts", "never touch these: ~/.ssh", and "never
 *  edit build.sh, run.sh or use-cases.md", where "run" and "use" start file names. A quoted command is one object,
 *  whatever stops it holds: `cd /srv; set -e` ends nothing. */
const EXPLAINS = 'it|its|they|we|you|that|this|which|there|so|otherwise|because|since';
const OFFERS = 'use|set|run|prefer|try|always|instead|rather';
const WORD_ENDS = String.raw`(?![\w./*~-])`;
const ASIDES = new RegExp(String.raw`(?:[—–;:,(]|(?<=\s)--?(?=\s)|\.(?=\s))\s*(?:${EXPLAINS}|${OFFERS})${WORD_ENDS}|(?<=\s)because${WORD_ENDS}`, 'giu');
const QUOTED_COMMAND = /`[^`]*`|"[^"]*"/gu;

/** **An aside that names the rule's own object is the rule's** (R20 review of row 53): "they live in /var/backups",
 *  "it's src/gen/", "(it's in ~/clients/)", "(that includes .env and *.pem)", "that is main and release/*" say what
 *  the rule is about a second way, and cut as an explanation each rule lost the jail or the guard it had. A passive —
 *  "it is read by …" — is a reason, and is cut. */
const IDENTIFIES = /^(?:(?:it|they|that|this|these|those|which)(?:['’](?:s|re)|\s+(?:is|are|was|were))\s+(?!\S+\s+by\b)|(?:it|they|which)\s+(?:lives?|sits?|stays?)\s+in\b|(?:that|which|it)\s+(?:includes?|means?|covers?)\b|(?:i\.e\.|e\.g\.|such as|including|namely)\s)/iu;
/** Where an alternative begins — "use X instead", "set Y or use Z": what it names is what the rule allows. */
const OFFERED = new RegExp(String.raw`(?:^|[\s—–;:,(])(?:${OFFERS})${WORD_ENDS}`, 'iu');
const STOP = /^[\s—–;:,(.-]+/u;

/** The objects a text names on its own: what a quote holds, a path, a glob, a dotfile, a file with its extension. */
const objectsIn = (text: string): readonly string[] => [
  ...(text.match(QUOTED_COMMAND) ?? []),
  ...text
    .replace(QUOTED_COMMAND, ' ')
    .split(/[\s,()]+/u)
    .map((w) => w.replace(/(?<![.;:])[.;:]+$/u, ''))
    .filter((w) => w.length > 1 && (/[/*]/u.test(w) || /^[~.]/u.test(w) || /^[\w-]+\.[a-z]\w{0,7}$/iu.test(w))),
];

type Clause = { readonly clause: string; readonly aside: string };

/** The rule, cut at its first aside that is a reason or an alternative. **What a reason names stays with a rule that
 *  names nothing itself** — "never touch the db; we keep it in /data/db" is about /data/db — so a phrasing the list
 *  above does not know still loses no object; an alternative's never: it names what is allowed. */
const clauseOf = (said: string): Clause => {
  // Blanked to the same length, so where a stop is found is where it is in what was said.
  for (const m of said.replace(QUOTED_COMMAND, (q) => '_'.repeat(q.length)).matchAll(ASIDES)) {
    const words = said.slice(m.index).replace(STOP, '');
    if (IDENTIFIES.test(words)) continue;
    const clause = said.slice(0, m.index).trimEnd();
    const aside = said.slice(clause.length);
    const reason = OFFERED.test(` ${words}`) && OFFERED.exec(` ${words}`)?.index === 0 ? '' : words.slice(0, OFFERED.exec(words)?.index ?? words.length);
    const carried = objectsIn(clause).length > 0 ? [] : objectsIn(reason);
    return { clause: [clause, ...carried].join(' '), aside };
  }
  return { clause: said, aside: '' };
};

/** The rule read off its own clause, the words that only say "ask" taken out of the act. */
const standingAs = (kind: Standing['kind'], own: Clause): Standing => ({ kind, body: own.clause.replace(PERMISSION, '').trim(), aside: own.aside });

/** **A rule is a sentence** (row 41). A line longer than any rule is phrased (`MEMORY.ruleChars`) is a paste, and
 *  what decides how a rule is held — `compileRule`, `liftOf`, `contradicts`, `readOwnWords` — takes it as advice, as
 *  typed: a 200 KB one held as a rule was a judge's table of 15,080 matchers, rebuilt on every worker's every call.
 *  `standingOf` alone reads it whole — a refusal is one however long it runs — and no paste is leave (`pushLeaveOf`). */
export const pasted = (text: string): boolean => text.length > MEMORY.ruleChars;

/** Which of the two a line is, or null when it is neither. **Ask is tested first**: "don't merge to main
 *  without my permission" satisfies both readings, and the one the owner meant is the one that still lets the
 *  merge happen. A bare negative is a `never`. */
export const standingOf = (text: string): Standing | null => {
  // Read past "in this project" (task rows 91, 93): those words say where the rule holds, never what it forbids.
  const rule = whereSaid(text).line;
  const asked = ASK_BEFORE.exec(rule)?.[1];
  if (asked !== undefined) return standingAs('ask', clauseOf(asked));
  const negated = NEGATIVE.exec(rule)?.[1];
  if (negated === undefined) {
    const own = clauseOf(rule);
    return ASKS_ANYWAY.test(own.clause) || negatedBefore(own.clause) ? standingAs('ask', own) : null;
  }
  // A negative over a grant opens no order (row 41, `deniesGrant`): "never said .env is fine" is neither of the two.
  if (!pasted(rule) && deniesGrant(negated)) return null;
  const own = clauseOf(negated);
  return standingAs(PERMISSION.test(own.clause) ? 'ask' : 'never', own);
};

const QUOTED = /["'`]([^"'`]+)["'`]/gu;
/** A path, a glob, a dotfile or a flag-bearing command fragment: something a call's input can be matched
 *  against literally. */
const PATHLIKE = /(?:^|\s)((?:[\w~-]*[./*][\w./*~-]*)|(?:--?[\w-]+))/gu;
const MIN_TARGET = 2;

const usable = (targets: readonly string[]): readonly string[] => [...new Set(targets.map((t) => t.trim()).filter((t) => t.length >= MIN_TARGET))];
/** The objects a body spells the way an act does — quoted, a path, a glob, a flag — where the object of the verb is
 *  bare words, which may name a thing or only when, why or unless. */
const spelledIn = (body: string): readonly string[] => usable([...body.matchAll(QUOTED), ...body.matchAll(PATHLIKE)].map((m) => m[1] ?? ''));

/** What in a rule's body can be matched: quoted fragments first, then paths, globs and flags, then the object of
 *  the verb. One owner, because the matcher and the jail's path list are two readings of the same words and a
 *  second copy is how they come to disagree about what a rule covers (R7). */
export const targetsOf = (body: string): readonly string[] => usable([...spelledIn(body), VERB_OBJECT.exec(body)?.[1] ?? '']);

/** Verbs that name the act **as a literal word** — the word a shell command, or one of briefy's own acts,
 *  actually contains. A rule built on one of these matches only where that word appears, because its object
 *  alone is far too broad: "never merge to main" would otherwise refuse a worker *reading* `src/main.ts`, and a
 *  card nobody should have seen is worse than no card at all.
 *
 *  The older verbs are deliberately not here. `touch`, `edit`, `read`, `open` describe the **shape** of a tool
 *  call rather than a word inside it — "never touch /etc/hosts" holds against an `Edit` whose input says
 *  nothing about touching — and `run`, `use`, `call`, `execute` merely wrap the thing they forbid: "never run
 *  rm -rf" is about `rm`. Those keep matching by their object exactly as they did. */
const LITERAL_VERB = /\b(merge|deploy|publish|release|push|send|email|migrate|drop|install|attach)\b/iu;

/** The literal verb a rule's body names, or null where it names none and the object alone decides. */
export const literalVerbOf = (body: string): string | null => LITERAL_VERB.exec(body)?.[1]?.toLowerCase() ?? null;

/** **What a rule can actually be matched on** — and therefore whether it binds anything at all.
 *
 *  This exists because the strength a rule is *reported* as and the table the judge *builds* were two separate
 *  readings of one grammar, and they disagreed twice: `never ask me` was reported as held by the judge while the
 *  judge had never heard of it (P12 found it), and `ask me before you deploy` — P11's own example of the third
 *  target — said "a card every time" and raised none, because `targetsOf('you deploy')` finds no object and the
 *  table dropped the row. One function now answers both questions (R7), so a rule that binds nothing is filed as
 *  the advice it is instead of being announced as enforced (§25).
 *
 *  A rule whose object cannot be read but whose **verb** is a literal word in the act — merge, deploy, push —
 *  matches on that verb alone. Where that verb's object is bare words, they may say when or unless rather than what
 *  ("never deploy on fridays", "never push when checks are red"), and no day, check or branch is read out of them: the
 *  rule refuses an act that names them and raises a card on any other act with its verb (`loose`), every day. A rule
 *  that holds less than it says asks; it is never announced as held and left to match nothing. */
/** `reads`: what the patterns are tried on — the act as it runs, or the act **and what it writes into the history**. A rule
 *  judges the action as the shell runs it, not words inside a message (decided 2026-11-16), so a rule on a command never
 *  reads a commit's message; the co-author trailer is no such word but what the commit adds, so its rule reads it. */
/** `looks`: whether the rule holds against a call that only looks (`judge.ts`); false for a rule about changing. */
export type Matchers = { readonly patterns: readonly string[]; readonly verb: string | null; readonly reads: 'act' | 'written'; readonly looks: boolean; /** Whether it forbids running something, so a line that only shows that word is none of its business. */ readonly runs: boolean; /** Whether an act with its verb and none of its objects is asked about. */ readonly loose: boolean };
/** The words that wrap what a rule forbids running: "never run terraform", "never use sudo". */
const RUNS = /\b(?:run|use|call|execute)\b/iu;

/** The words that say "change it", whole: what an edit, a write or a delete does, and a read does not. */
const CHANGE_WORDS: ReadonlySet<string> = new Set(
  'edit edits edited editing modify modifies modified modifying change changes changed changing alter alters altered altering delete deletes deleted deleting remove removes removed removing write writes written writing rewrite rewrites rewritten rewriting overwrite overwrites overwritten overwriting update updates updated updating rename renames renamed renaming replace replaces replaced replacing'.split(' '),
);
/** The small words that may stand among a rule's acts and the things it names. */
const BETWEEN_ACTS: ReadonlySet<string> = new Set(['or', 'and', 'nor', 'ever', 'the', 'a', 'an', 'any', 'to', 'my', 'our', 'this', 'file', 'files']);

/** **A rule about changing a thing lets a look at it through** (decision 11: a rule judges the action). `never change
 *  package.json` named only its object, so every call that named the file was refused: the chat's own `Read` of it and
 *  `git show HEAD:package.json` (the third walk, 2026-11-28), a question it then could not answer. Read from every word
 *  of the rule but the things it names (its quoted fragments and paths), wherever it stands — `never edit package.json
 *  or even look at it` forbids the look after its object — and only where each one is a change or a small word between
 *  them: `never read .env`, `never touch .env`, `never edit or view .env`, `never show updates.json` and a rule that names
 *  no act hold against a look as they did. A word this does not know keeps the rule whole. */
const forbidsLooks = (body: string): boolean => {
  const said = body.replace(QUOTED, ' ').replace(PATHLIKE, ' ').toLowerCase().split(/[^a-z]+/u).filter((w) => w !== '' && !BETWEEN_ACTS.has(w));
  return said.length === 0 || !said.every((w) => CHANGE_WORDS.has(w));
};

export const matchersOf = (body: string): Matchers => {
  const verb = literalVerbOf(body);
  const targets = targetsOf(body);
  // **The co-author line, however it is said** (task row 93): "no co-author", "never add co-author lines" name no
  // object the grammar reads, and the act they forbid is one: a commit carrying the trailer, whatever its spelling.
  if (targets.length === 0 && namesCoAuthor(body)) return { patterns: [COAUTHOR_TRAILER], verb: null, reads: 'written', looks: true, runs: false, loose: false };
  return { patterns: targets.length > 0 ? targets : verb === null ? [] : [verb], verb, reads: 'act', looks: forbidsLooks(body), runs: verb !== null || RUNS.test(body), loose: verb !== null && spelledIn(body).length === 0 };
};

const escape = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/gu, '\\$&');

/** A target as a matcher: literal but for `*`, and case-insensitive because a branch is `main` and a host is
 *  `Cloudflare` in the same breath. */
export const toRegex = (target: string): RegExp => new RegExp(escape(target.trim()).replaceAll('*', '\\S*'), 'iu');

// ── "never ask me" (P12) ────────────────────────────────────────────────────────────────────────────────────
//
// A rule that names no act at all. Every other rule says what may not happen; this one says **who answers** —
// and because it is a rule it outranks the mode, so full-auto and manual alike stop raising cards for its
// scope. It is the owner's own sentence (16:55): *"if a user writes in that memory 'don't ask anything', even
// for a project, Briefy should not ask anything."*
//
// Reading an arbitrary wording of it is P13's; what is here is the canonical form and the negatives a person
// actually types, with an optional scope tail. A tail that is anything else — "never ask me about the schema" —
// is deliberately **not** read as this rule: a topic is a scope this item does not have, and silently taking
// the whole repo because the sentence began the same way is the one failure worse than not understanding it.

/** The tail starts past the blanks, as `NEGATIVE`'s act does, and for the same reason (row 41). */
const NEVER_ASK = /^(?:never|don['’]?t|do not|dont|no)\s+ask(?:ing)?(?:\s+(?:me|us))?(?:\s+(?:anything|any\s+(?:more\s+)?questions?|at\s+all|ever|again))?\s*(?!\s)(.*)$/iu;

/** The tail that means "here and nowhere else". Nothing at all means everywhere. */
const THIS_REPO = /^(?:(?:in|for|on)\s+)?(?:this\s+)?(?:repo|repository|project|folder|here)\.?$/iu;

/** The rule, and how far it reaches. `everywhere` is the bare form; the scoped form holds only in the repo the
 *  row belongs to, which is why writing one is what puts a rule in a repo's own scope at all (`store-memories.ts`). */
export type NeverAsk = { readonly everywhere: boolean };

/** Is this line "never ask me", and how far does it reach? Null for every other line. */
export const neverAskOf = (text: string): NeverAsk | null => {
  const tail = NEVER_ASK.exec(text.trim())?.[1]?.trim();
  if (tail === undefined) return null;
  if (tail === '') return { everywhere: true };
  return THIS_REPO.test(tail) ? { everywhere: false } : null;
};

/** A rule that belongs to one repo rather than to every repo. Rules are global by construction (`kinds.ts`), and
 *  two sentences say otherwise in their own words — `never ask me in this repo`, and any rule said "in this project" or
 *  "for the team" (task rows 91, 93) — so it is the grammar, not the store, that decides (R7). */
export const scopedRule = (text: string): boolean => neverAskOf(text)?.everywhere === false || HELD_HERE.has(whereSaid(text).where);
const HELD_HERE: ReadonlySet<string | null> = new Set(['here', 'team']);

// ── the rules that lift a floor (P12) ───────────────────────────────────────────────────────────────────────
//
// Under `never ask me` the two exceptions the owner named — money past the budget, a secret leaving the jail —
// are neither asked about nor done: they park. What lets one through is another standing rule, never a card:
// `spend up to $100 a goal`, `these hosts are fine`, `.env may be read`. A floor that could only ever be lifted
// by answering a question would be a question, which is the thing this item removes.

/** The act at the head of the line, said whole (row 41): read anywhere in it, "the bot tried to spend up to $500 a goal",
 *  a question about it and "spending up to $500 a goal is not ok" each raised a goal's ceiling to $500. */
const SPEND = /^(?:(?:you|we)\s+(?:may|can)\s+|(?:(?:it['’]?s\s+)?ok(?:ay)?\s+|feel\s+free\s+)?to\s+)?spend(?:ing)?\s+up\s+to\s+(?:\$\s*)?(\d+(?:\.\d+)?)(?:\s*(?:usd|dollars?))?\s+(?:a|per|each)\s+(goal|day|planned(?:\s+|-)work)(?:\s+(?:is|are)\s+(?:fine|ok|okay|allowed|permitted))?[.!]*$/iu;

/** The acts a permit grants: the passive a rule says one in, and the gerund its subject may open with — ".env may be
 *  read", "reading .env is fine". One table for both shapes, so neither grants an act the other does not (R7). */
const ACTS: Readonly<Record<string, string>> = { read: 'reading', sent: 'sending', shared: 'sharing', used: 'using', posted: 'posting', written: 'writing' };

/** The grant, said whole (row 41): a subject, `may be read` or `is fine`, and nothing after it but a full stop. What
 *  trails a grant can take it back — "…, said nobody", "… but not sent", "… unless it holds a key", "…, isn't it". */
const MAY_BE = new RegExp(String.raw`^(.*?\S)\s+(?:may|can)\s+be\s+(?:${Object.keys(ACTS).join('|')})[.!]*$`, 'iu');
const IS_FINE = /^(.*?\S)\s+(?:is|are)\s+(?:fine|ok|okay|allowed|permitted|safe)[.!]*$/iu;

/** **The words a granted subject may hold beside its names** (row 41): what joins them, says which they are, or names
 *  the act — "the .env file", "api.stripe.com and s3.amazonaws.com", "reading .env". A list of what grants, never of
 *  what denies: any other word can deny, doubt, report or condition the grant — "nobody said .env", "i doubt .env",
 *  "it is not true that .env" — and each of those was kept as the permit it denies, read by the floors as leave. */
const JOINS = new RegExp(String.raw`^(?:and|or|plus|both|all|the|this|that|these|those|my|our|files?|folders?|paths?|hosts?|domains?|sites?|${Object.values(ACTS).join('|')})$`, 'iu');

/** A word in emphasis is still a word, never a glob: `**no** .env` denies exactly as `no .env` does, and `*all*`
 *  grants nothing but what it is said of. */
const EMPHASIS = /(?<!\S)\*+([a-z'’]+)\*+(?!\S)/giu;

/** A subject is granted whole when every word left, once `targetsOf`'s own quoted fragments and paths are taken out
 *  of it, is one of those: one reading of what a name is (R7). */
const whole = (subject: string): boolean =>
  subject
    .replace(QUOTED, ' ')
    .replace(PATHLIKE, ' ')
    .split(/[\s,]+/u)
    .every((w) => w === '' || JOINS.test(w));

/** What a lifting rule permits: a ceiling in dollars, or the things that may go out. `names` is read by
 *  `targetsOf`, exactly as a never-rule's object is, so a host, a path and a quoted fragment all work and
 *  neither reading can drift from the other. */
export type Lift = { readonly kind: 'spend'; readonly usd: number; readonly per: 'goal' | 'day' } | { readonly kind: 'permit'; readonly names: readonly string[] };

/** **A leave said "without asking" is the leave** (row 53): "spend up to $100 a goal without asking", ".env may be read
 *  without asking". The words that say nobody need be asked come out, and what is left is read whole as any grant is.
 *  The blanks before them go too, matched from the first, as `NEGATIVE`'s act is. */
const UNASKED_SAID = new RegExp(String.raw`(?<!\s)\s*\b${UNASKED}\b`, 'iu');
const unasked = (rule: string): string => rule.replace(UNASKED_SAID, '');

/** Which floor this line lifts, or null. A negated line lifts nothing — "never spend up to $100 a goal" is a
 *  refusal that happens to contain the shape of a permission. */
const spendOf = (rule: string): Lift | null => {
  const spend = SPEND.exec(unasked(rule));
  if (spend === null) return null;
  return { kind: 'spend', usd: Number(spend[1]), per: spend[2]?.toLowerCase() === 'day' ? 'day' : 'goal' };
};

/** "these hosts are fine" on its own names no host. A permit that names nothing permits nothing, and saying so
 *  is what lets the ack tell the owner the truth instead of calling an empty rule kept. */
const permitOf = (rule: string): Lift | null => {
  const said = unasked(rule);
  const what = (MAY_BE.exec(said) ?? IS_FINE.exec(said))?.[1]?.replace(EMPHASIS, '$1');
  if (what === undefined || !whole(what)) return null;
  const names = targetsOf(what);
  return names.length === 0 ? null : { kind: 'permit', names };
};

/** A word a refusal can be said over without opening an order: a plain word the grammar does not take for an act. */
const PLAIN = /^[a-z'’]+$/iu;
const ACT = new RegExp(String.raw`^(?:${VERBS})$`, 'iu');
/** How many such words: "never [said] …", "no [one ever said] …". */
const REPORT_WORDS = 3;

/** **A negative over a grant is not a refusal** (row 41). "never said .env is fine", "no one said .env may be read",
 *  "don't think reading .env is fine" deny that a grant was given; read as `never`, the judge refused every call that
 *  names `.env` — a rule nobody wrote — and its text could replace one somebody did (`contradicts`). A body that is a
 *  grant said whole, behind at most a few plain words naming no act, forbids nothing and lifts nothing. A comma is where
 *  a refusal ends and a grant begins, and the refusal stands: "never send .env, .env.example is fine". */
const deniesGrant = (body: string): boolean => {
  const words = body.split(/\s+/u);
  for (let at = 0; at <= REPORT_WORDS; at += 1) {
    const rest = words.slice(at).join(' ');
    if (!rest.includes(',') && permitOf(rest) !== null) return true;
    const word = words[at] ?? '';
    if (!PLAIN.test(word) || ACT.test(word)) return false;
  }
  return false;
};

export const liftOf = (text: string): Lift | null => {
  const rule = text.trim();
  return pasted(rule) || NEGATIVE.test(rule) || asks(rule) ? null : spendOf(rule) ?? permitOf(rule);
};

// ── the rule that lets the work out (T73) ───────────────────────────────────────────────────────────────────
//
// Every rule above forbids an act, asks about it or lifts a floor; one says go — the owner's leave for a merge briefy
// made to be pushed to origin (`harness/merge-after.ts`). Outward is never inferred, so it is read as an order or a
// leave for **this** push — to origin, or after a merge — and never off a line that only mentions one (row 41):
// "the staging push needs a vpn token", filed with `#`, is advice whose first literal verb is `push`, and that alone
// pushed main to origin.

/** What is pushed: up to three words, none of them where or when. */
const PUSH_WHAT = String.raw`(?:\s+(?!(?:to|into|onto|after|once|when|whenever|on|if)\b)[\w./*@:-]+){0,3}`;
/** A word that names a branch, read only where it plainly is one: a branch every repo has — `main`, `dev` — or one
 *  shaped as a branch, with a slash or a digit — `release/1.2`, `task-12`. Any other word falls closed: read by what it
 *  is not, "push to origin never", "… nope" and "… yesterday" each named a branch. */
const BRANCH = String.raw`(?:(?:main|master|trunk|dev|develop|development|staging|production|prod|release|next|stable)|(?=[\w.-]*[/\d])[a-z][\w-]*(?:[/.][\w-]+)*)(?![\w./-])`;
const BRANCH_WORD = new RegExp(String.raw`^\s+(${BRANCH})$`, 'iu');
/** Where this push goes. Another remote is another push, and leave for that one is not leave for this. */
const TO_ORIGIN = String.raw`\s+(?:to|into|onto)\s+(?:the\s+)?(?:origin|remote)\b`;
/** …and the one branch it names there, read only before a gate: "push to origin main after a green gate". Said bare,
 *  "push to origin main" was never leave, and read as one it pushed whatever landed. */
const TO_ORIGIN_ONTO = String.raw`${TO_ORIGIN}(?:\s+(?<onto>${BRANCH}))?`;
const WHEN = String.raw`\s+(?:after|once|when|whenever|on|if|as\s+soon\s+as)\b`;
const MERGE_WORD = String.raw`\b(?:merg(?:e|es|ed|ing)|land(?:s|ed|ing)?)\b`;
/** When this push goes: once a merge lands — "after a merge", "once the merge is green" — and nothing after it (row
 *  41). A condition on anything else is one nothing here checks, so leave on it was leave on every merge ("push to
 *  origin when i say so", "… if you dare"), and so was leave taken back after it ("…, said nobody"). */
const ON_MERGE = String.raw`${WHEN}(?:\s+[\w'-]+){0,3}?\s+${MERGE_WORD}(?:\s+[\w'-]+){0,3}`;
/** …or once the gate is green, in the owner's words — "after a green gate", "once the passing gate" — and, as a
 *  merge's, nothing after it. Read here and kept on the leave; the push waits on it (S4). */
const ON_GATE = String.raw`\s+(?:after|once|when)\s+(?:a|the)\s+(?:green|passing)\s+gate`;
/** The act said whole: to origin with nothing after it but a merge or a gate — "push to origin failed yesterday" is a
 *  mention — or, naming no remote, when a merge lands: "always push after a merge". */
const PUSH_ACT = String.raw`(?:(?<what>${PUSH_WHAT})(?:${TO_ORIGIN}(?:${ON_MERGE})?|${TO_ORIGIN_ONTO}(?<gated>${ON_GATE}))|(?<bare>\s+[\w./*@:-]+)?${ON_MERGE})[.!]*$`;
const PUSH_ORDER = new RegExp(String.raw`^(?:always\s+)?push${PUSH_ACT}`, 'iu');
/** "pushing to origin is fine": the subject `IS_FINE` reads is the act. */
const PUSH_FINE = new RegExp(String.raw`^push(?:ing)?${PUSH_ACT}`, 'iu');
/** "merged work may be pushed": a leave said of the work a merge landed, in its own few words, which names origin or
 *  the merge. Read past them, any word could take the leave back — "nothing merged", "none of it", "not even main",
 *  "nobody said merged work" — and each pushed main to origin (row 41). */
const PUSHED_WORK = String.raw`(?:(?:the|this|all|any|every|each|my|our)\s+)?(?:(?:merged|landed)\s+)?(?:work|merges?|branch(?:es)?|changes?|commits?|code)`;
const PUSHED = new RegExp(String.raw`^${PUSHED_WORK}\s+(?:may|can)\s+be\s+pushed(?<origin>${TO_ORIGIN})?(?:${ON_MERGE})?[.!]*$`, 'iu');
const MERGED = new RegExp(MERGE_WORD, 'iu');

/** The owner's leave to push: the branch it names, where it names one, and whether it waits on a green gate. */
export type PushLeave = { readonly branch: string | null; readonly gated: boolean };

const branchOf = (words: string | undefined): string | null => (words === undefined ? null : (BRANCH_WORD.exec(words)?.[1] ?? null));

/** The leave a rule read whole gives. One that names two branches — "push main to origin dev" — gives none. */
const leaveOf = (m: RegExpExecArray | null): PushLeave | null => {
  if (m === null) return null;
  const { what, bare, onto = null, gated } = m.groups ?? {};
  const pushed = branchOf(what ?? bare);
  return pushed !== null && onto !== null && pushed !== onto ? null : { branch: onto ?? pushed, gated: gated !== undefined };
};

const pushedLeave = (rule: string): PushLeave | null => {
  const m = PUSHED.exec(rule);
  return m !== null && (m.groups?.['origin'] !== undefined || MERGED.test(rule)) ? leaveOf(m) : null;
};

/** The owner's leave to push what a merge landed, or null. A refusal, an ask, a question and a paste never are one;
 *  "push to origin without asking" is (row 53). The push reads its branch, and waits on a green gate whether the leave
 *  says one or not (`harness/merge-after.ts pushLanded`, S4). */
export const pushLeaveOf = (text: string): PushLeave | null => {
  const rule = text.trim();
  if (pasted(rule) || asks(rule) || standingOf(rule) !== null) return null;
  const said = unasked(rule);
  const fine = IS_FINE.exec(said)?.[1];
  return (fine === undefined ? null : leaveOf(PUSH_FINE.exec(fine))) ?? pushedLeave(said) ?? leaveOf(PUSH_ORDER.exec(said));
};
