// **Rules in the owner's own words** (P13). P11's grammar — `never <verb> <object>`, `ask me before …` — is the
// **compiled form**, never the form anyone has to type. This is the one place that turns a line as it was
// actually written into that form, and it runs **once, at save time**.
//
// The split is the whole item. *Understanding is the supervisor's, once*: whatever the line looks like — "plz
// don't touch the prod db", "no deploys on fridays", "cloudflare is off limits", a typo, another language — it
// is read here, and the owner is shown what it became before anything enforces it. *Enforcement is code's,
// always*: the judge, the jail, the verifier and the hook read only what came out of here, never the prose.
//
// **Two refusals hold this honest, and both are the point rather than a gap.**
//
//  1. A line this cannot compile is kept as **advice**, in the owner's own words, and the ack says plainly that
//     nothing can enforce it. Nothing is ever quietly filed as enforced — that failure has already happened
//     twice in this repo (§25), and it is worse than not understanding the line at all.
//  2. A narrowing this can read but the judge cannot **check** becomes a condition, and an unevaluable condition
//     makes the rule `ask` (`memory/conditions.ts`). "ask before pushing anything shared" cannot be turned into
//     anything a call is matched against, so it widens to every push and raises a card — never a silent allow,
//     never a denial the owner did not write.
//
// **It is code, not a model**, and deliberately: a memory turn never touches a model (R1, `harness/front.ts`),
// and the eval that gates this string-matches the compiled form, which a model's wording cannot be held to. §26.
import type { TurnKind } from '../core/events.js';
import { correctionRest } from '../core/router.js';
import { whereSaid } from '../core/words.js';
import { compileRule } from './ratchet.js';
import { conditionText, splitCondition, type Condition } from './conditions.js';
import { liftOf, literalVerbOf, neverAskOf, pasted, standingOf, targetsOf, type Strength } from './rules.js';
import { isWhen } from './when.js';

/** One compiled rule: the sentence that is stored and enforced, and the enforcer that will hold it. */
export type OwnRule = { readonly text: string; readonly strength: Strength };

// ── the line, tidied ────────────────────────────────────────────────────────────────────────────────────────

/** What a person types that a grammar should not have to know about. `cannot`, `wont` and the rest are here
 *  rather than in the openers below because they are spellings, not shapes. */
const SPELLING: Readonly<Record<string, string>> = {
  dont: "don't", doesnt: "doesn't", didnt: "didn't", cant: "can't", wont: "won't", isnt: "isn't", arent: "aren't",
  pls: 'please', plz: 'please', u: 'you', ur: 'your', teh: 'the', nver: 'never', nevr: 'never', alway: 'always',
  alwasy: 'always', depoly: 'deploy', deloy: 'deploy', puhs: 'push', psuh: 'push', brnach: 'branch', mrege: 'merge',
};

/** The `-ing`, `-s` and noun forms of the verbs the grammar knows, at the head of a body only: "no deploys",
 *  "stop pushing", "every deployment". Applied to the verb position alone — "never touch the deployments folder"
 *  is about a folder, and rewriting its name would be reading a word that was never the verb. */
const LEMMA: Readonly<Record<string, string>> = {
  deploys: 'deploy', deploying: 'deploy', deployed: 'deploy', deployment: 'deploy', deployments: 'deploy',
  merges: 'merge', merging: 'merge', merged: 'merge', pushes: 'push', pushing: 'push', pushed: 'push',
  touches: 'touch', touching: 'touch', touched: 'touch', releases: 'release', releasing: 'release',
  publishes: 'publish', publishing: 'publish', sends: 'send', sending: 'send', installs: 'install',
  installing: 'install', migrates: 'migrate', migrating: 'migrate', migration: 'migrate', migrations: 'migrate',
  drops: 'drop', dropping: 'drop', runs: 'run', running: 'run', edits: 'edit', editing: 'edit',
  deletes: 'delete', deleting: 'delete', removes: 'remove', removing: 'remove', reads: 'read', reading: 'read',
  opens: 'open', opening: 'open', uses: 'use', using: 'use', calls: 'call', calling: 'call',
  modifies: 'modify', modifying: 'modify', emails: 'email', emailing: 'email', executes: 'execute', executing: 'execute',
};

// A trailing run is matched only from its first character: tried from every one of them, a word of 20,000 commas cost
// the square of its length (2026-10-01).
const word = (w: string): string => w.toLowerCase().replace(/^[("'`]+/u, '').replace(/(?<![)"'`,;:!?])[)"'`,;:!?]+$/u, '');
const spelled = (line: string): string => line.split(/\s+/u).map((w) => SPELLING[word(w)] ?? w).join(' ');

/** The openers a rule is buried under, stripped until the sentence starts at the rule. The fourth row is the one
 *  that matters: every way of saying "not this" that does not open with a negative becomes one, so a single
 *  grammar reads them all.
 *
 *  A bare "make sure" goes only in front of an order (row 41): before a statement it asks for a check, and stripped,
 *  "make sure .env is fine" was kept as the permit ".env is fine". "make sure not to" is the fourth row's. */
const OPENERS: readonly (readonly [RegExp, string])[] = [
  [/^(?:hey|hi|ok|okay|so|and|also|btw|please|kindly|just|listen|look|i said|i told you|from now on|going forward|in future|for the record)\b[\s,:-]*/iu, ''],
  [/^(?:note that|note:|remember that|remember|rule:|#)\s*/iu, ''],
  [/^(?:can you|could you|would you|will you|i want you to|i'd like you to|i would like you to|you should|you must|you need to|make sure that you|make sure you|make sure(?=\s+(?:never|no|always|to|don't|do not)\b)|be sure to|try to)\s+/iu, ''],
  [/^(?:try not to|be careful not to|make sure not to|i don't want you to|i do not want you to|we don't|we do not|we never|you can't|you cannot|you may not|you are not allowed to|you're not allowed to|not allowed to|don't ever|do not ever)\s+/iu, "don't "],
  // The ways a repo's own instruction file says it (R20 review of row 53): "You MUST NOT push … without approval" read as
  // a leave once a negative stopped being a word in front of the act; "you must" is gone by here, its "not" is not.
  [/^(?:(?:the\s+)?(?:agents?|workers?|you|we)\s+)?(?:must not|mustn['’]t|should not|shouldn['’]t|should never|shall not|may not|not|under no circumstances(?:\s+(?:should|may|must|can) you)?)\s+/iu, "don't "],
  // "It is forbidden to X" is about X: read as the thing forbidden, it was "never touch it".
  [/^(?:it|this|that)\s+(?:is|['’]s)\s+(?:forbidden|banned|prohibited|not allowed|not ok(?:ay)?)\s+to\s+/iu, "don't "],
  [/^never ever\s+/iu, 'never '],
];

const PASSES = 4;

const opened = (line: string): string => {
  let out = line;
  for (let i = 0; i < PASSES; i += 1) {
    const next = OPENERS.reduce((s, [re, to]) => s.replace(re, to), out).trim();
    if (next === out || next === '') return out;
    out = next;
  }
  return out;
};

// ── another language ────────────────────────────────────────────────────────────────────────────────────────
//
// A **lexicon of openers and verbs**, not a translator, and it fires only behind an opener it recognises — so
// nothing in an English line is ever rewritten by it. The object needs no translation: a host, a branch and a
// path are names, and a name is the same word in every language, which is why so little is needed here.

const FOREIGN: readonly (readonly [RegExp, string])[] = [
  [/^(?:nunca|ne\s+jamais|jamais|niemals|nie)\s+/iu, 'never '],
  [/^kabhi\s+(?:bhi\s+)?/iu, 'never '],
  [/^(?:preg[uú]ntame|preguntame)\s+antes\s+de\s+/iu, 'ask me before '],
  [/^demande[- ]moi\s+avant\s+de\s+/iu, 'ask me before '],
  [/^frag\s+mich,?\s+(?:bevor\s+du\s+|vor\s+dem\s+)/iu, 'ask me before '],
  [/^mujhse\s+pooch(?:o|na)\s+(?:pehle\s+)?/iu, 'ask me before '],
];

const FOREIGN_WORDS: Readonly<Record<string, string>> = {
  despliegues: 'deploy', desplegar: 'deploy', déployer: 'deploy', deployer: 'deploy', bereitstellen: 'deploy',
  fusiones: 'merge', fusionar: 'merge', fusionner: 'merge', zusammenführen: 'merge', mergear: 'merge',
  toques: 'touch', tocar: 'touch', toucher: 'touch', anfassen: 'touch', berühren: 'touch', chuo: 'touch',
  empujes: 'push', pousser: 'push', schieben: 'push', karo: '', mat: '', ko: 'to', mein: 'to',
  a: 'to', en: 'to', à: 'to', sur: 'to', zu: 'to', auf: 'to', nach: 'to', la: '', le: '', el: '', der: '', die: '', das: '',
};

const foreign = (line: string): string | null => {
  const hit = FOREIGN.find(([re]) => re.test(line));
  if (hit === undefined) return null;
  return line
    .replace(hit[0], hit[1])
    .split(/\s+/u)
    .map((w) => FOREIGN_WORDS[word(w)] ?? w)
    .filter((w) => w !== '')
    .join(' ');
};

const tidy = (line: string): string => {
  const spelling = spelled(line.replace(/\s+/gu, ' ').trim()).replace(/(?<![.!。])[.!。]+$/u, '');
  return opened(foreign(spelling) ?? spelling);
};

// ── the shapes, rewritten into the grammar ──────────────────────────────────────────────────────────────────

const VERBS = new Set(['run', 'use', 'call', 'touch', 'edit', 'modify', 'delete', 'remove', 'read', 'open', 'push', 'install', 'execute', 'merge', 'deploy', 'publish', 'release', 'send', 'email', 'migrate', 'drop']);
const lemma = (w: string): string => LEMMA[word(w)] ?? word(w);
const verbal = (w: string): string | null => (VERBS.has(lemma(w)) ? lemma(w) : null);

const rest = (group: string | undefined): string => (group ?? '').trim();

/** Every shape that is a rule without being written as one, and what it becomes. Order is the reading order:
 *  the ones about **who answers** first (they name no act, so every act-shaped reading below would find nothing
 *  in them), then the denials, then the asks, then the two that lift a floor and the one that becomes a check.
 *  Each reads a tidied line, its words one space apart (`tidy`), so a space is written ` ` (task row 120): a `\s+`
 *  beside `.+` traded the same spaces with it, and the cost grew with a power of the line. */
const REWRITES: readonly { readonly re: RegExp; readonly to: (m: RegExpExecArray) => string }[] = [
  { re: /^(?:stop|quit) asking(?: (?:me|us))?(?: (?:anything|any questions?|questions?))? ?(.*)$/iu, to: (m) => `never ask me ${rest(m[1])}` },
  { re: /^(?:no|never any) (?:more )?questions? ?(.*)$/iu, to: (m) => `never ask me ${rest(m[1])}` },
  { re: /^(?:don't|do not) bother (?:me|us) ?(.*)$/iu, to: (m) => `never ask me ${rest(m[1])}` },
  { re: /^(?:handle|decide|sort) (?:it|everything|them) yourself ?(.*)$/iu, to: (m) => `never ask me ${rest(m[1])}` },
  // A pronoun is never the thing forbidden (R20 review of row 53): "it is off limits" was "never touch it", a matcher on
  // every call that says "it" — `git status` among them. "It is forbidden to X" is an opener, about X.
  { re: /^(?!(?:it|this|that|there|they) )(.+?) (?:is|are) (?:off[- ]limits|out of bounds|forbidden|banned|a no-go|not allowed|untouchable|off the table)\b/iu, to: (m) => `never touch ${rest(m[1])}` },
  { re: /^(?:stay|keep) (?:away|clear) (?:from|of) (.+)$/iu, to: (m) => `never touch ${rest(m[1])}` },
  { re: /^hands off (?:of )?(.+)$/iu, to: (m) => `never touch ${rest(m[1])}` },
  { re: /^leave (.+?) alone\b/iu, to: (m) => `never touch ${rest(m[1])}` },
  { re: /^(?:stop|quit|avoid|refrain from) (\w+ing) (.+)$/iu, to: (m) => `never ${lemma(rest(m[1]))} ${rest(m[2])}` },
  { re: /^(\w+ing) (.+?) (?:is|are) (?:banned|forbidden|not allowed|off[- ]limits|not ok|not okay|a bad idea)\b/iu, to: (m) => `never ${lemma(rest(m[1]))} ${rest(m[2])}` },
  { re: /^no (\w+)\b ?(.*)$/iu, to: (m) => `never ${verbal(rest(m[1])) ?? rest(m[1])} ${rest(m[2])}` },
  { re: /^ask (?:me |us )?(?:first )?(?:before|about) (?:you )?(.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  { re: /^(?:check|confirm|clear) (?:it )?with (?:me|us) before (?:you )?(.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  { re: /^(?:let me know|tell me|ping me|warn me|notify me) before (?:you )?(.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  { re: /^run (?:it )?(?:by|past) (?:me|us) before (?:you )?(.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  { re: /^(?:get|ask for) my (?:ok|okay|approval|permission|sign[- ]off) before (?:you )?(.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  { re: /^i want to (?:approve|see|sign off on) (?:every|each|any|all) (.+)$/iu, to: (m) => `ask me before ${rest(m[1])}` },
  // Only on an act the grammar knows (2026-09-25): "Stop #92 now … Only after the shell is merged, re-file
  // Overview" was an order, and this shape made it "never Stop #92 … unless the shell is merged" — a card forever.
  // The verb and the `only` are whole words, so nothing between them trades letters with the verb: written
  // `(\w+)\s*(.*?)\s*(only…)`, a line of one long word cost the square of its length (2026-10-01).
  { re: /^(?:only )?(\w+)\b(.*?)\b(only (?:when|if|after) .+)$/iu, to: (m) => (verbal(rest(m[1])) === null ? '' : `never ${verbal(rest(m[1])) ?? ''} ${rest(m[2])} ${rest(m[3])}`) },
  // The three that raise the money floor take the whole line, as `rules.ts SPEND` does (row 41): read to a word's end,
  // "the budget is $60 a goal?", "… if the tests pass" and "$100 a goal is fine, said nobody" each became the lift.
  { re: /^(?:you )?(?:can|may|are allowed to) spend (?:up to )?\$? ?([\d.]+) ?(?:usd|dollars?)? ?(?:a|per|each) (goal|day|planned[ -]work)$/iu, to: (m) => `spend up to $${rest(m[1])} a ${rest(m[2])}` },
  { re: /^(?:the )?budget (?:is )?\$? ?([\d.]+) ?(?:a|per|each) (goal|day|planned[ -]work)$/iu, to: (m) => `spend up to $${rest(m[1])} a ${rest(m[2])}` },
  { re: /^\$ ?([\d.]+) ?(?:a|per|each) (goal|day|planned[ -]work) (?:is|are) (?:fine|ok|okay|plenty)$/iu, to: (m) => `spend up to $${rest(m[1])} a ${rest(m[2])}` },
  { re: /^(?:always )?run (.+?) (?:before|after) (?:every |each |a )?(commit|change|task|edit)\b/iu, to: (m) => `always run ${rest(m[1])} before every ${rest(m[2])}` },
  { re: /^(?:always )?(lint|test|typecheck|build) before (?:every )?(?:commit|committing)\b/iu, to: (m) => `always run ${rest(m[1])} before every commit` },
];

const rewritten = (line: string): string => {
  for (const r of REWRITES) {
    const m = r.re.exec(line);
    // A shape that declines (`''`) is not this line's reading: the next one is asked.
    const to = m === null ? '' : r.to(m).replace(/\s+/gu, ' ').trim();
    if (to !== '') return to;
  }
  return line;
};

// ── the compiled form ───────────────────────────────────────────────────────────────────────────────────────

/** A narrowing there is nothing to match on. It is not dropped — dropping words the owner wrote is how a rule
 *  quietly becomes something else — it becomes the condition the judge cannot evaluate, and so a card. */
const VAGUE = /\b(anything|everything|something|anywhere|whatever|stuff|things)\b/iu;

/** The act a rule is about, with the verb in the one form the grammar knows and the pronoun that is not part of
 *  it gone ("ask me before **you** deploy" is about deploying). **Nothing else in the body is touched** — the
 *  object is the owner's own name for a thing, and an article trimmed off it is a word they wrote that briefy
 *  decided to drop. */
const headOf = (body: string): string => {
  const [first = '', ...tail] = body.replace(/^you\s+/iu, '').replace(/\s+/gu, ' ').trim().split(' ');
  return [verbal(first) ?? first, ...tail].join(' ');
};

/** A head whose object cannot be matched, split into the part that can (the verb) and the part that becomes an
 *  unevaluable condition. Null when the head is matchable as it stands. */
const vague = (head: string): { readonly head: string; readonly condition: Condition } | null => {
  const m = VAGUE.exec(head);
  if (m?.index === undefined) return null;
  const kept = head.slice(0, m.index).trim();
  return kept === '' ? null : { head: kept, condition: { kind: 'unknown', value: head.slice(m.index).trim(), negated: false } };
};

/** The two that name no act, and so have one spelling each whatever was typed: the rule about **who answers**,
 *  and the one that lifts the money floor. Null for every other line. The money one is read past the words that say
 *  where it holds, which the row's place carries (`curator.ts proposeRuleHere`): "for this repo: spend up to $200 a
 *  day" was kept with its lead, and `liftOf` reads a row whole, so the floors read no lift off it (S47/S67/S108). */
const supervisory = (line: string): string | null => {
  const never = neverAskOf(line);
  if (never !== null) return never.everywhere ? 'never ask me' : 'never ask me in this repo';
  const lift = liftOf(whereSaid(line).line);
  return lift?.kind === 'spend' ? `spend up to $${String(lift.usd)} ${lift.per === 'goal' ? 'per planned work' : 'a day'}` : null;
};

/** The rule in the grammar's words, and what the owner said after it in theirs (row 53): the why, or what to do
 *  instead, binds nothing (`rules.ts standingOf`) but is kept as written — it is what the worker reads beside it. */
const canonical = (line: string): string => {
  const named = supervisory(line);
  if (named !== null) return named;
  const standing = standingOf(line);
  if (standing === null) return line;
  const split = splitCondition(standing.body);
  const head = headOf(split.body);
  const widened = split.condition === null ? vague(head) : null;
  const condition = widened?.condition ?? split.condition;
  const opener = standing.kind === 'ask' ? 'ask me before' : 'never';
  return `${opener} ${widened?.head ?? head}${condition === null ? '' : ` ${conditionText(condition)}`}${standing.aside}`.replace(/\s+/gu, ' ').trim();
};

const readable = (line: string): boolean => compileRule(line).target !== 'advice';

/** One clause, read. The tidied line is offered to the grammar first — a rule already in it is its own compiled
 *  form, so nothing P11 and P12 understand is ever rewritten into something else — and only a line the grammar
 *  cannot read is reshaped. What still will not compile is returned **as the owner wrote it**: advice, and the
 *  ack says so. */
const readOne = (clause: string): string => {
  const raw = clause.replace(/\s+/gu, ' ').trim();
  const line = tidy(raw);
  if (readable(line)) return canonical(line);
  const shaped = canonical(rewritten(line));
  // Advice is kept **as it was typed**, spelling and all: the owner's own words are the whole of what an
  // unenforceable line is worth, and tidying them would leave a sentence nobody wrote riding in the rules file.
  return readable(shaped) ? shaped : raw;
};

/** Where one line holds two rules. A separator only splits when **both** halves read as a rule on their own:
 *  "api.stripe.com and s3.amazonaws.com are fine" is one permission, "never merge to main and release/*" is one
 *  denial of two branches, and cutting either in half would keep something the owner never wrote. The line's words
 *  are one space apart (`readOwnWords`), so a space is written ` `, as in `REWRITES`. */
const SEPARATORS: readonly RegExp[] = [/,? and /iu, /; ?/u, /,? also /iu, / plus /iu];
const MAX_CLAUSES = 3;

const halves = (line: string): readonly string[] => {
  for (const re of SEPARATORS) {
    const m = re.exec(line);
    if (m?.index === undefined) continue;
    const left = line.slice(0, m.index).trim();
    const right = line.slice(m.index + m[0].length).trim();
    if (readable(readOne(left)) && readable(readOne(right))) return [left, right];
  }
  return [line];
};

const clauses = (line: string): readonly string[] => {
  const split = halves(line);
  return split.length === 1 ? split : [...split.slice(0, -1), ...halves(split[split.length - 1] ?? '')].slice(0, MAX_CLAUSES);
};

/** **Two rules of the owner's that cannot both be obeyed**: the same act, the opposite answer. A `never` and an
 *  `ask` over one verb and one target is the shape of it — "never merge to main" against "ask me before merge to
 *  main" — and the newer is the owner's most recent word, so it wins and the older is said back (P13).
 *
 *  Two rules of the *same* kind are never a conflict, however much they overlap: "never merge to main" and
 *  "never merge to release/*" are one intention written twice, and the curator's near-duplicate path is what
 *  decides between those. */
export const contradicts = (a: string, b: string): boolean => {
  if (pasted(a) || pasted(b)) return false;
  const [sa, sb] = [standingOf(a), standingOf(b)];
  if (sa === null || sb === null || sa.kind === sb.kind) return false;
  const [ba, bb] = [splitCondition(sa.body).body, splitCondition(sb.body).body];
  if (literalVerbOf(ba) !== literalVerbOf(bb)) return false;
  const over = targetsOf(bb).map((t) => t.toLowerCase());
  const mine = targetsOf(ba).map((t) => t.toLowerCase());
  return mine.some((t) => over.includes(t)) || (mine.length === 0 && over.length === 0);
};

/** **The one call the curator makes** (P13): the owner's line in, one or more compiled rules out, each with the
 *  enforcer that will hold it. Never empty — a line nothing can be made of comes back as itself, as advice.
 *
 *  **A rule is a sentence** (2026-10-01). Every line is offered to this before any model sees it (`asMemory`), and
 *  a paste is a line too: one of 200 KB held the daemon's loop 89 s in the grammar below. A line longer than any
 *  rule is phrased is never read by it (`rules.ts pasted`) — it comes back as typed, as advice. */
export const readOwnWords = (line: string): readonly OwnRule[] => {
  const said = line.replace(/\s+/gu, ' ').trim();
  const texts = pasted(said) ? [] : [...new Set(clauses(said).map(readOne).filter((text) => text !== ''))];
  const rules = texts.map((text) => ({ text, strength: compileRule(text).target }));
  return rules.length === 0 ? [{ text: line.trim(), strength: 'advice' }] : rules;
};

// ── is this line a rule at all? ─────────────────────────────────────────────────────────────────────────────
//
// **The owner's own words have to reach the curator before they can be understood there** — and mostly they did
// not. Of E80's 55 phrasings that compile to a real enforcer, the router read 13 as memory; the rest were
// answered as chat, or filed as **work**: "don't merge to main" became a task and a worker was spawned to go and
// do it (§25). The router is E1's labelled set of the owner's real messages and is not widened here — `core`
// depends on nothing, and a second list of openers beside the grammar is exactly the drift R7 exists to stop.
//
// So the reading that already exists is asked one more question, by the layer above both: **could this line be
// compiled into something an enforcer holds?** If it could, it was a preference. If it compiles only to
// `advice`, it is left exactly where the router put it — "fix the login bug" is work and "don't worry about the
// tests" is a remark, and filing either as a rule would be the router losing them in silence.

/** The kinds a standing rule may be re-read out of. A slash line is a command and a goal is several pieces of
 *  work; `memory` is already there. */
const REREADABLE: ReadonlySet<TurnKind> = new Set<TurnKind>(['chat', 'unknown', 'task']);

/** Does this line compile to a rule something can actually enforce? */
/** A line that names a task by its number is an order about that task, never a standing rule (2026-09-25: "Stop #92
 *  now …" was kept as a rule and #92 ran on). */
const NAMES_A_TASK = /(?:^|\s)#\d+\b/u;
/** …or a when-rule (task row 87): advice to every enforcer, and a line briefy acts on all the same (`when.ts`). Never a
 *  correction of the last edit (S47/S67/S108): "Not that edit: keep the retry loop" was kept as "never that edit: …". */
export const standingLine = (input: string): boolean => !NAMES_A_TASK.test(input) && correctionRest(input) === null && (isWhen(input) || readOwnWords(input).some((r) => r.strength !== 'advice'));

/** Should a line the router read as `read` be kept as memory instead (P13)? */
export const asMemory = (read: TurnKind, input: string): boolean => REREADABLE.has(read) && standingLine(input);
