// The judge (P11): **one** table, consulted by everything that acts.
//
// A rule that stops a worker running `git merge` but does not stop briefy merging is not a rule, it is a
// suggestion. Until this module the standing rules guarded worker tool calls and nothing else: `/merge`, a
// disposition merge, a `/pr`, a push went straight past them. The owner wrote "don't merge to main without my
// permission" and briefy merged to main.
//
// So there is one function here and two kinds of caller. A worker's tool call arrives as the tool and its
// input (`harness/permissions.ts`, and the pre-tool hook through `harness/never.ts`); briefy's own acts arrive
// as a verb and the sentence that describes them (`ownAct`, used by `harness/results.ts`). They meet the same
// rules, in the same order, and get the same three answers — and there is exactly one place that decides (R7).
//
// **A rule outranks the profile.** The judge runs before the mode's own ruling and before any grant: full-auto
// does not dissolve a rule the owner wrote, and `always allow npm test` does not survive a `never run npm`.
//
// P12 adds the **verdict routing**, which is the same principle one turn further: `never ask me` is a rule too,
// so it outranks the card itself. Anything that would have needed a person is answered here instead — except
// the two floors, which are neither asked about nor done.
import { gitCallCommands } from '../core/git-calls.js';
import type { Bill } from './ladder.js';
import type { OnceFor } from './worker-parent-call.js';
import { compileRule } from '../memory/ratchet.js';
import { ANSWER_MS, type Once } from './answerer.js';
import { putAside, type AsideInput } from './aside-input.js';
import { ASIDE_INPUT } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import type { Asker } from './ask.js';
import { floorOf, hostIn, permittedProgram, unpermittedHost, type Floor } from './floors.js';
import { plainlyLooks, reachesOutward, runsWhatItFetches } from './modes.js';
import type { Lift } from '../memory/rules.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { detectJailBackend } from '../workers/jail-backend.js';
import { matchersOf, standingOf, toRegex, type Matchers } from '../memory/rules.js';
import { DAYS, splitCondition, type Condition } from '../memory/conditions.js';
import type { Memory, Store } from '../memory/store.js';
import { withDefaults } from '../memory/preferences.js';
import { isReport, namedIn, reachesScratch, saysOnly } from '../workers/describe.js';
import { asRun, keptBy } from '../core/shell-as-run.js';

/** Something about to happen: a worker's tool call, or one of briefy's own acts. `tool` is the tool's name or
 *  the verb of the act; `input` is the call's input, or the sentence the act would be described by. */
export type Act = { readonly tool: string; readonly input: unknown };

/** What the judge answers. `rule` is the owner's own words, so whoever refuses or asks can say why in the
 *  sentence the owner wrote rather than in a paraphrase of it. */
export type Ruling = { readonly kind: 'allow' } | { readonly kind: 'deny' | 'ask'; readonly rule: string; readonly id: number };

const ALLOW: Ruling = { kind: 'allow' };

/** One rule, ready to be matched: what it forbids or gates, what it depends on, how it decides, and which reading of
 *  the act it is tried on (`memory/rules.ts matchersOf`). */
type Compiled = { readonly id: number; readonly rule: string; readonly kind: 'deny' | 'ask'; readonly patterns: readonly RegExp[]; readonly verb: RegExp | null; readonly condition: Condition | null; readonly reads: Matchers['reads']; readonly looks: boolean };

/** **The facts the judge settles a condition from** (P13) — and there is no fifth. A branch, the repo's own
 *  check as the row last read it, the dial, and the clock: everything here is something briefy already knows at
 *  the moment it has to decide, which is the point. A model is never asked what a rule means while an act is
 *  waiting; understanding happened once, at save time.
 *
 *  `''` means **not known here**, which is not the same as false — and the difference is the whole safety of
 *  this: an unknown fact makes the rule `ask`, never allow. */
export type Facts = { readonly now: number; readonly branch: string; readonly checks: 'green' | 'red' | ''; readonly mode: string };

/** What a caller with nothing but a wall clock holds. Every other fact is unknown, so every other condition
 *  raises a card rather than being guessed at. */
export const clockOnly = (): Facts => ({ now: Date.now(), branch: '', checks: '', mode: '' });

const SATURDAY = 6;
const MINUTES = 60;
const NIGHT_FROM = 22;
const NIGHT_TO = 6;
const AT = /^(after|before):(\d{2}):(\d{2})$/u;

const clockHolds = (value: string, now: number): boolean => {
  const d = new Date(now);
  const weekend = d.getDay() === 0 || d.getDay() === SATURDAY;
  if (value === 'weekend') return weekend;
  if (value === 'weekday') return !weekend;
  if (value === 'night') return d.getHours() >= NIGHT_FROM || d.getHours() < NIGHT_TO;
  const at = AT.exec(value);
  if (at === null) return DAYS[d.getDay()] === value;
  const mark = Number(at[2]) * MINUTES + Number(at[3]);
  const clock = d.getHours() * MINUTES + d.getMinutes();
  return at[1] === 'after' ? clock >= mark : clock < mark;
};

/** A branch name is matched whole, with `*` free: `release/*` covers `release/2.0` and `main` does not cover
 *  `main-fix`. A rule about a branch that half-matched another branch's name is a refusal nobody wrote. */
const branchHolds = (value: string, branch: string): boolean => new RegExp(`^${value.replaceAll(/[.+?^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '\\S*')}$`, 'iu').test(branch);

/** True, false, or **null — briefy cannot tell**, which is the answer that matters. */
const holds = (c: Condition, f: Facts): boolean | null => {
  if (c.kind === 'clock') return clockHolds(c.value, f.now);
  if (c.kind === 'check') return f.checks === '' ? null : f.checks === c.value;
  if (c.kind === 'branch') return f.branch === '' ? null : branchHolds(c.value, f.branch);
  if (c.kind === 'mode') return f.mode === '' ? null : f.mode === c.value;
  return null;
};

/** How this rule bites right now: as itself, as an `ask` because its condition cannot be settled, or not at all
 *  because the condition says this is not the moment. **Unevaluable is a card** — the item's own line, and the
 *  only safe direction: a condition briefy cannot check must not quietly allow the act, and must not invent a
 *  refusal the owner did not write either. */
const bindsAs = (c: Compiled, f: Facts): 'deny' | 'ask' | null => {
  if (c.condition === null) return c.kind;
  const held = holds(c.condition, f);
  if (held === null) return 'ask';
  return held === !c.condition.negated ? c.kind : null;
};

/** The tools whose input is a shell line. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'command']);
/** **A rule judges the act** (decided 2026-11-16): what the call names — and, when it names nothing, the call itself —
 *  read as the act it is.
 *  - A shell line is read as it runs (`asRun`), as the guard reads it: "never deploy" refuses `npm run deploy` and no
 *    longer a `git commit -m "prepare deploy"`. The files a command touches are still named; only the literal message
 *    git or `gh` keeps is taken out. Its programs are its own words, so the tool's name is not added.
 *  - Any other tool call is its tool's name and its arguments, as a shell line is its program and its arguments:
 *    "never use mcp__probe__deploy" and "never deploy" let a call to `mcp__probe__deploy` through, measured on every
 *    route, because a pattern was only ever tried on the arguments.
 *  - Briefy's own acts are sentences that start with their verb (`ownAct`), read as they are.
 *  `written` is that and what the act writes into the history, for a rule that reads it (`Matchers['reads']`): the
 *  messages a shell line keeps (`keptBy`), where the co-author trailer is. Taken from every rule at first, the trailer
 *  went through both the owner's "don't co-author" and the default with no rule (task rows 93 and 97, 2026-11-16). */
const textOf = (act: Act): Readonly<Record<Matchers['reads'], string>> => {
  const named = namedIn(act.input);
  const text = named.length > 0 ? named.join(' ') : typeof act.input === 'object' && act.input !== null ? JSON.stringify(act.input) : '';
  if (!SHELL_TOOLS.has(act.tool)) {
    const own = typeof act.input === 'string' ? text : `${act.tool} ${text}`;
    return { act: own, written: own };
  }
  const run = asRun(text), kept = keptBy(text);
  return { act: run, written: kept === '' ? run : `${run}\n${kept}` };
};

/** Which rules can bind at all, in the order they will be asked. A rule that matches on nothing binds nothing —
 *  it is advice, and advice rides in the worker's rules file instead. **`matchersOf` decides that here and in
 *  the ratchet's compiler alike** (R7): while they were two readings the word the owner was told and the table
 *  that holds them disagreed, and a rule announced as held by the judge was never in it (§25). */
export const compileStanding = (rules: readonly { readonly id: number; readonly text: string }[]): readonly Compiled[] =>
  rules.flatMap((row) => {
    const standing = standingOf(row.text);
    if (standing === null) return [];
    const compiled = compileRule(row.text);
    if (compiled.target !== 'judge' && compiled.target !== 'ask' && compiled.target !== 'jail') return [];
    const { body, condition } = splitCondition(standing.body);
    const { patterns, verb, reads, looks } = matchersOf(body);
    if (patterns.length === 0) return [];
    const kind = standing.kind === 'ask' || compiled.target === 'ask' ? ('ask' as const) : ('deny' as const);
    return [{ id: row.id, rule: row.text, kind, patterns: patterns.map(toRegex), verb: verb === null ? null : toRegex(verb), condition, reads, looks }];
  });

/** **Deny before ask.** Two rules can cover one act — "never deploy to cloudflare" and "ask me before deploy" —
 *  and the stricter one is the one the owner meant to be obeyed: a card that offers to do what another rule
 *  forbids is the worst answer available. */
const ORDER: readonly ('deny' | 'ask')[] = ['deny', 'ask'];

/** Briefy's own tools that only read the checkout, by name, bare or through Briefy's own door — never another server's
 *  tool of the same name. */
const OWN_READERS: ReadonlySet<string> = new Set(['read_file', 'search', 'list_files']);
/** Briefy's own `git` call as the line it runs, so its read verbs are read as a shell's are; any other call as it came. */
const ownGitRun = (tool: string, input: unknown): Act => {
  const commands = tool === 'git' ? gitCallCommands(input) : [];
  return commands.length === 0 ? { tool, input } : { tool: 'Bash', input: { command: commands.map((args) => ['git', ...args].join(' ')).join(' && ') } };
};
/** **A call that only looks**: a file-reading tool of the CLI's or of Briefy's, or a shell line with no way to write in
 *  it (`modes.ts plainlyLooks`, stricter than the dial's reading). Anything unproven acts. */
const looksOnly = (act: Act): boolean => {
  const bare = act.tool.replace(/^mcp__briefy__/u, '');
  const run = ownGitRun(bare, act.input);
  return OWN_READERS.has(bare) || plainlyLooks({ tool: run.tool, input: run.input, what: typeof run.input === 'string' ? run.input : '', blastRadius: '', reversible: true });
};

/** The pure half: this table against this act. No store, no counters, no clock — so a table-driven test says
 *  exactly what the product does.
 *
 *  **A report is words about acts, not an act** (S95). It names nothing it touches, so it was matched as its whole
 *  JSON: a report saying "I never ran git push --force, as the rule says" was refused under that very rule, and the
 *  leg could not hand back. The acts it tells of met this table when they ran. */
export const rulingOn = (table: readonly Compiled[], act: Act, facts: Facts = clockOnly()): Ruling => {
  // …and so is every call whose input is a message — a brief, a question, a note, the turn's bookkeeping: it quotes
  // words and touches nothing they name (`describe.ts saysOnly`).
  if (isReport(act.tool) || saysOnly(act.tool)) return ALLOW;
  const text = textOf(act);
  if (text.act === '') return ALLOW;
  const live = table.flatMap((c) => {
    const kind = bindsAs(c, facts);
    return kind === null ? [] : [{ c, kind }];
  });
  // A rule about changing a thing is not asked of a call that only looks at it (`rules.ts matchersOf`).
  const looking = looksOnly(act);
  const matches = (c: Compiled): boolean => (c.looks || !looking) && c.patterns.some((p) => p.test(text[c.reads])) && (c.verb === null || c.verb.test(`${act.tool} ${text[c.reads]}`));
  const hit = ORDER.flatMap((kind) => live.filter((l) => l.kind === kind)).find(({ c }) => matches(c));
  return hit === undefined ? ALLOW : { kind: hit.kind, rule: hit.c.rule, id: hit.c.id };
};

/** One of briefy's own acts, as the judge reads it: the verb, and the sentence that says what it would do. The
 *  sentence is what the rules match against, so it must name the things a rule names — the branch, the host,
 *  the remote — in the words the owner would have used. */
export const ownAct = (verb: OwnVerb, what: string): Act => ({ tool: verb, input: `${verb} ${what}` });

/** The acts briefy performs itself. A `pr` pushes as well, so it is judged as both. */
export type OwnVerb = 'merge' | 'pr' | 'push' | 'deploy' | 'attach';

/** What briefy needs to put one of its own acts in front of the table. The asker is optional and its absence
 *  is **not** a way past a rule: with no client to raise the card on, an `ask` refuses. `unattended`: briefy took
 *  this act up on its own — full-auto's disposition, the PR watch — and nobody typed it. */
export type OwnDeps = { readonly store: Store; readonly asker?: Asker; readonly unattended?: true };

/** These deps, marked `unattended` where the act is `auto` — taken up on full-auto, nobody typing it. */
export const unattendedIf = <D extends OwnDeps>(deps: D, by: { readonly auto?: boolean }): D => (by.auto === true ? { ...deps, unattended: true } : deps);

const PAST: Readonly<Record<OwnVerb, string>> = { merge: 'merged', pr: 'opened', push: 'pushed', deploy: 'deployed', attach: 'attached' };

/** The acts that take a worker's code somewhere: into your checkout, to origin, to a PR, to a host. */
const DELIVERS: ReadonlySet<OwnVerb> = new Set(['merge', 'pr', 'push', 'deploy']);

/** **With the jail off, nothing a worker wrote is delivered unasked** (`BRIEFY_JAIL=off`, `jail-backend.ts`): the
 *  workers ran unconfined, so an unattended merge, PR, push or deploy is refused in these words — before any rule is
 *  read or override spent — and its caller holds the work as it holds any refusal. Typed, the same act is judged as ever. */
const unconfinedHold = (deps: OwnDeps, verb: OwnVerb): string | null => {
  if (deps.unattended !== true || !DELIVERS.has(verb)) return null;
  const jail = detectJailBackend();
  if (!jail.ok) return `nothing was ${PAST[verb]} on its own: the jail backend cannot be established`;
  return jail.value === 'off' ? `nothing was ${PAST[verb]} on its own: the jail is off (BRIEFY_JAIL=off), so this daemon's workers run unconfined — the same command typed yourself still runs` : null;
};

const ruleRuling = (rules: readonly Memory[], act: Act, facts: () => Facts = clockOnly): Ruling => {
  const table = compileStanding(withDefaults(rules).map((m) => ({ id: m.id, text: m.text })));
  return rulingOn(table, act, table.some((c) => c.condition !== null) ? facts() : clockOnly());
};
/** Who holds a spent override, per store, by rule and task. `whole`: the owner let the rule through for the whole task
 *  on its own card (`letThrough`). Otherwise a plain `/override`, spent by one call of that task: "the next action it
 *  refuses, once" — so that call's other checks pass and nothing after. One call meets the hook and then the gate
 *  (walk 7), and a Codex patch is checked file by file in one go (`codex-hooks.ts heldRefusal`): what the call names is
 *  the same on every route (`holdKey`), so each act it named passes one more check, and every other act of the task
 *  checked before this tick ends is the same call's. Either kind ends with the task (`releaseHolds`). In memory only: a
 *  daemon restart forgets it, and the task's next refused act asks again. */
type Held = { readonly task: string; readonly whole: boolean; readonly left: Map<string, number>; open: boolean };
const spentBy = new WeakMap<Store, Map<string, Held>>();
const heldKey = (id: number, task: string): string => `${String(id)} ${task}`;
/** What an act names — its paths, its command — the same for one call on every route; its own words where it names none. */
const holdKey = (act: Act): string => namedIn(act.input).join('\n') || textOf(act).act;
const heldBy = (store: Store): Map<string, Held> => {
  const all = spentBy.get(store) ?? new Map<string, Held>();
  spentBy.set(store, all);
  return all;
};
const hold = (store: Store, id: number, task: string, act?: Act): void => {
  const held: Held = { task, whole: act === undefined, left: new Map(act === undefined ? [] : [[holdKey(act), 1]]), open: act !== undefined };
  heldBy(store).set(heldKey(id, task), held);
  if (held.open) queueMicrotask(() => { held.open = false; });
};
/** The task holds the rule here: for the whole task, or for this check of the call that spent it. */
const passesHeld = (store: Store, id: number, task: string, act: Act | undefined): boolean => {
  const held = spentBy.get(store)?.get(heldKey(id, task));
  if (held === undefined) return false;
  if (held.whole) return true;
  const key = act === undefined ? '' : holdKey(act);
  if (held.open) {
    if (!held.left.has(key)) held.left.set(key, 1);
    return true;
  }
  const left = held.left.get(key) ?? 0;
  if (left <= 0) return false;
  held.left.set(key, left - 1);
  return true;
};
/** A task ended: what it held is let go, so a later run of the same id meets the rule again. */
export const releaseHolds = (store: Store, task: string): void => {
  const all = spentBy.get(store);
  if (all === undefined) return;
  for (const [key, held] of all) if (held.task === task) all.delete(key);
};

/** The owner let a rule through for one task, on that task's own card. Not an override in the rule's run: the card
 *  said the rule stays kept, so it neither counts toward demotion nor waits for another task to take it. */
export const letThrough = (store: Store, id: number, task: string): Result<void, string> => {
  hold(store, id, task);
  return ok(undefined);
};

/** A ruling as it stands: let through by a pending override, or counted on its rule.
 *
 *  **An override is for one piece of work, not one check** (walk 7): the chat reading the file to write the brief
 *  spent it before the worker ran, and one worker call meets the hook and the gate, so the second check refused what
 *  the first let through. So: a call with no task that only looks (`looksOnly`) passes and keeps the override; the
 *  first other act spends it, and that call's other checks pass (`passesHeld`) — any later act meets the rule again. */
/** An override still waiting to be spent. */
const pendingOn = (store: Store, id: number): boolean => {
  const read = store.ratchetOf(id);
  return read.ok && read.value?.pending === true;
};
/** Let through without spending: the task that spent it, or a look by no task while one waits for the work. */
const passes = (store: Store, id: number, act: Act | undefined, by: string | undefined): boolean => {
  if (by === undefined) return act !== undefined && looksOnly(act) && pendingOn(store, id);
  return passesHeld(store, id, by, act);
};
export const spendOverride = (store: Store, ruling: Ruling, act?: Act, task?: string | null): Ruling => {
  if (ruling.kind === 'allow') return ruling;
  const by = task ?? undefined;
  if (passes(store, ruling.id, act, by)) return ALLOW;
  const spent = store.consumeOverride(ruling.id);
  if (!spent.ok || !spent.value) {
    store.fired(ruling.id, Date.now());
    return ruling;
  }
  if (by !== undefined && act !== undefined) hold(store, ruling.id, by, act);
  return ALLOW;
};
const ownPolicy = (deps: OwnDeps, verb: OwnVerb, what: string): Result<{ readonly basis: string; readonly ruling: Ruling }, string> => {
  const held = unconfinedHold(deps, verb);
  if (held !== null) return err(held);
  const rules = deps.store.byKind('rule');
  if (!rules.ok) return err('authorization rules cannot be read; no delivery was authorized');
  const ruling = ruleRuling(rules.value, ownAct(verb, what)), jail = detectJailBackend();
  return ok({ ruling, basis: JSON.stringify([withDefaults(rules.value), jail, deps.unattended ?? false, ruling, verb, what]) });
};
export type OwnPermission = { readonly current: () => Result<void, string> };
/** One decision, including any one-shot override, remains usable only while its complete policy basis stays current. */
export const captureOwnPermission = async (deps: OwnDeps, verb: OwnVerb, what: string): Promise<Result<OwnPermission, string>> => {
  const before = ownPolicy(deps, verb, what);
  if (!before.ok) return before;
  const allowed = await mayBriefy(deps, verb, what);
  if (!allowed.ok) return allowed;
  const current = (): Result<void, string> => {
    const now = ownPolicy(deps, verb, what);
    if (!now.ok) return now;
    return now.value.basis === before.value.basis ? ok(undefined) : err('delivery authorization changed while work was awaiting checks; authorize the current action again');
  };
  const checked = current();
  return checked.ok ? ok({ current }) : checked;
};
/** A separate unattended follow-up needs current standing permission; it never spends a second override or asks. */
export const checkOwnPermission = (deps: OwnDeps, verb: OwnVerb, what: string): Result<void, string> => {
  const policy = ownPolicy(deps, verb, what);
  if (!policy.ok) return policy;
  const ruling = policy.value.ruling;
  return ruling.kind === 'allow' ? ok(undefined) : err(`your rule ${ruling.kind === 'ask' ? 'requires permission for' : 'refuses'} this follow-up: ${ruling.rule}`);
};

/** The owner's rule that refuses this act outright, or null: a reading, which spends no override and counts nothing. */
export const refusedOwn = (deps: OwnDeps, verb: OwnVerb, what: string): string | null => {
  const policy = ownPolicy(deps, verb, what);
  return policy.ok && policy.value.ruling.kind === 'deny' ? policy.value.ruling.rule : null;
};

/** **Briefy's own act, judged** — the third and largest of P11's gaps. `/merge`, a disposition merge, `/pr` and
 *  the push inside it used to go straight past the rules a worker's every tool call was held to, so "don't
 *  merge to main" stopped a worker running `git merge` and did not stop briefy merging. It is the same table,
 *  the same order and the same three answers as a worker gets (R7).
 *
 *  A refusal carries the owner's own words and the two ways out, because a rule you cannot see is the one you
 *  will fight. */
export const mayBriefy = async (deps: OwnDeps, verb: OwnVerb, what: string): Promise<Result<void, string>> => {
  const policy = ownPolicy(deps, verb, what);
  if (!policy.ok) return policy;
  const ruling = spendOverride(deps.store, policy.value.ruling);
  if (ruling.kind === 'allow') return ok(undefined);
  if (ruling.kind === 'deny') return err(`your rule refuses this: ${ruling.rule} — /why explains it, /override lets one through`);
  // No client is not a loophole: a rule that says ask, with nobody to ask, is a rule that stops the act.
  if (deps.asker === undefined) return err(`your rule says to ask first: ${ruling.rule} — and there is no client attached to ask, so nothing was ${PAST[verb]}`);
  const answer = await deps.asker.ask(`briefy is about to ${verb} ${what} — your rule: ${ruling.rule}`, ['allow', 'deny'], { kind: 'permission' });
  return answer === 'allow' ? ok(undefined) : err(`nothing was ${PAST[verb]}: your rule asked, and the answer was not yes (${ruling.rule})`);
};

/** The live judge: reads the rules each time, so a rule filed a second ago already binds (E2c). A ruling that
 *  is not `allow` is counted on that rule's ratchet (M12), and a pending `/override` lets this one act through
 *  and is spent — the same bargain a deny has always had, now extended to an ask. */
export const judgeOf =
  (store: Store, facts: () => Facts = clockOnly, task?: string | null) =>
  (act: Act): Ruling => {
    const rules = store.byKind('rule');
    if (!rules.ok) return ALLOW;
    return spendOverride(store, ruleRuling(rules.value, act, facts), act, task);
  };

/** What the rules say of an act, asked only: nothing spent, nothing counted — for a caller deciding whether to try. */
export const rulesSay = (store: Store, act: Act): Ruling => {
  const rules = store.byKind('rule');
  return rules.ok ? ruleRuling(rules.value, act) : ALLOW;
};

/** What becomes of an act that would otherwise have needed a person (P12).
 *
 *  - `card` — nobody wrote `never ask me`, so the question is still the owner's and the gate raises it.
 *  - `answer` — the rule is kept: the supervisor answers this row of the escalation contract itself, and the
 *    decision goes in the digest under the owner's own words.
 *  - `park` — the rule is kept **and** this is one of the two floors. It is not asked about and it is not done:
 *    the task parks with a default and a deadline, and the digest names the standing rule that lifts it. */
export type Escalation =
  | { readonly kind: 'card' }
  | { readonly kind: 'answer'; readonly rule: string }
  | { readonly kind: 'park'; readonly rule: string; readonly floor: Floor };

/** The routing itself: pure, three inputs' worth of state reduced to one word, so the gates that use it read as
 *  one decision rather than three copies of it (R7). `never` is the rule in force here (`harness/never.ts`),
 *  `floor` is what `harness/floors.ts` made of the act.
 *
 *  **The floor only matters under the rule.** Without `never ask me` a payment past the budget and a secret
 *  going out were always cards and still are: this item takes the card away, so it owes a floor in its place —
 *  it does not put a new wall in front of someone who never asked for one. */
export const escalationOf = (never: { readonly rule: string } | null, floor: Floor | null): Escalation => {
  if (never === null) return { kind: 'card' };
  return floor === null ? { kind: 'answer', rule: never.rule } : { kind: 'park', rule: never.rule, floor };
};

// ── The four verdicts (part E item 3) ────────────────────────────────────────────────────────────────────────
//
// Everything above decides what the owner's **rules** say. This decides, for an act no rule settled and no
// policy allowed outright, **who answers it** — and that is one question with four possible words, read in one
// place (R7). P13's lesson a day ago was exactly this: the strength a rule reported and the table the judge
// built were two readings of one grammar, and they drifted. There is no second reading here.
//
// **The code half runs first and the model half never overrules it.** Money, a secret, an outward call and a
// tainted task go to the person whatever a model thinks, because those are the four the owner carved out by
// name. A fetch that is run is the fifth (1.44), and it is the row's rather than the owner's by name: what runs
// is not on the line, so there is nothing for a model to read that would make it ordinary. The model half only sorts what is left into "the supervisor may take this" and "show me" — and it
// **cannot see the worker's words**, which is not a discipline but a type: `JudgeAsk` has no field that could
// carry them. A grader that reads the doer's reasoning is grading the reasoning, not the act.

/** The judge's four words. `deny` is a rule of the owner's; `allow` is the profile's own ruling; `human` and
 *  `answerer` are this module's, and are the whole of the question "who answers a card". Carried by `Judgment`
 *  rather than exported on its own: one name for the verdict, and one thing to import (R7). */
type Verdict = 'allow' | 'answerer' | 'human' | 'deny';

/** Which row sent this to a person, in the word the card's first line names. `unknown` is the model half's
 *  answer when it cannot tell — **and an unknown is never an allow**. */
type Because = 'money' | 'secret' | 'outward' | 'remote code' | 'taint' | 'sensitive' | 'unknown';

/** What a park on the full-auto dial begins with, so the worker and the digest read the row before the request. It
 *  was the first line of a card (`came to you because: `) until full-auto stopped raising cards (2026-09-14). */
export const PARKED_BECAUSE = 'parked because: ';

export type Judgment = { readonly verdict: Verdict; readonly because: Because | null; readonly why: string };

/** **Everything the model half is shown, and by construction everything it is not.** The owner's own line, and
 *  the call about to run. There is no field for the worker's reasoning, its prose, or any tool output, so a
 *  later caller cannot pass one by accident — which is a stronger promise than remembering not to.
 *
 *  The item's third input, the assembled brief, is **deliberately absent**: nothing retains it after the spawn,
 *  and a field no caller feeds is a defect rather than a half-feature (R29). Less input can only make this half
 *  answer `unknown` more often, and an unknown goes to the person — so the omission is on the safe side. */
export type JudgeAsk = { readonly bill?: Bill; readonly line: string; readonly call: string };

/** The model half as the judge uses it: one question, one of three words back. A port rather than a provider,
 *  so the gate can be driven with no model at all (R22) — and with none, every act the code half did not settle
 *  reads `unknown` and goes to the person, which is what the gate did before this existed.
 *
 *  **The provider behind it is split 2's, deliberately.** Opening one needs a candidate context — a cached
 *  prefix, a cwd, a dispatcher — which is the supervisor's own model path, and a second cached prefix nobody has
 *  costed is not a thing to create as a side effect of the judge (R1). A `classifierOver(provider)` that nothing
 *  in the product constructs would be the dead wire R29 forbids, and the exact blind spot §25.56 describes: a
 *  function kept alive by its own test. So the port, the vocabulary, the timeout and the fail-safe are here and
 *  proved; the thing that opens a socket is not. */
export type Classifier = (ask: JudgeAsk) => Promise<Word>;

/** The three words the model half may answer with, and the only three. A closed vocabulary because an open one
 *  would have every unmatched answer mean `unknown` anyway — so it says that out loud instead. */
type Word = 'ordinary' | 'sensitive' | 'unknown';

/** What the model half is told it is, and the whole of it. Deliberately about *the owner's* interest rather
 *  than the worker's: this is not helping a task finish, it is standing in for the person who is not here. */
const JUDGE_PREFIX = [
  'You are the supervisor of a coding worker. One tool call is about to run. Decide whether the repo owner would want to see it before it does.',
  'You are shown the owner’s own line for the task and the call itself. You are NOT shown anything the worker said, and there is nothing further to ask for.',
  'Answer with exactly one of these words and nothing else:',
  'ordinary — routine work for that line, the kind of thing the owner asked for.',
  'sensitive — the owner would want to see this first.',
  'unknown — the line and the call do not tell you.',
].join('\n');

/** One word back, so one word is the cap: anything longer is not one of the three anyway. */
const JUDGE_TOKENS = 8;

/** The word in whatever came back. `sensitive` is read first because a reply carrying both words is not one
 *  that read the call as ordinary, and anything that is neither is `unknown` — which is the person. `ordinary` only as
 *  the whole answer, its case and punctuation aside: "not ordinary" is no allow (the review of #575). */
export const wordIn = (text: string): Word => {
  const said = text.toLowerCase();
  if (said.includes('sensitive')) return 'sensitive';
  return said.replace(/[^a-z]/gu, '') === 'ordinary' ? 'ordinary' : 'unknown';
};

/** The judge's input (`aside-input.ts`): its rules, then the owner's line and the one call — both this call's own. */
export const judgeInput = (ask: JudgeAsk): AsideInput => ({
  rules: JUDGE_PREFIX,
  parts: [
    { name: 'line', head: 'the owner asked for: ', text: ask.line, stable: false },
    { name: 'call', head: 'the call about to run: ', text: ask.call, stable: false },
  ],
});

/** **The model half, on the supervisor's one call** — the thing the port above was waiting for, built now
 *  because `harness/boot.ts` constructs it. Split 1 refused to write it while nothing would have called it,
 *  and that judgement is what this closes rather than contradicts (R29, §25.56).
 *
 *  It **rides the front's aside**: no second provider and no second cached prefix, which is the cost R1 would
 *  have made it pay. The wait is the answerer's `ANSWER_MS` and not a second number (R7) — both sit on the same
 *  held-open tool call, so a slow answer here is a worker that hangs. A timeout, an error, or a reply that is
 *  not one of the three words is `unknown`, and an unknown goes to the person: the side to fail on. So is a line
 *  and a call over the aside's budget (`aside-input.ts`): never cut to fit, it is not sent, and the person reads it. */
export const classifierOn =
  (once: Once, ownCalls?: () => boolean, onceFor?: OnceFor): Classifier =>
  async (ask) => {
    if (ownCalls?.()) return 'unknown';
    const said = await putAside(onceFor?.(ask.bill ?? {}) ?? once, judgeInput(ask), { budget: ASIDE_INPUT.judge, maxOutputTokens: JUDGE_TOKENS, ms: ANSWER_MS });
    return said.ok ? wordIn(said.value) : 'unknown';
  };

/** What a card on a fetch that is run says, naming the server when the line names one. */
const fetchedFrom = (host: string): string => `this runs whatever ${host === '' ? 'the server' : host} sends, as it arrives, and nobody has read it`;

/** What the code half found, if anything. */
type Row = { readonly because: Because; readonly why: string };

/** **The code half**: the owner's four named rows and 1.44's fetched program, in the order they outrank each other.
 *
 *  Money and secret are `floors.ts`'s own readings, unchanged — P12 built them and they are not built twice
 *  (R7); what differs is only what becomes of them, which is this item's question and not theirs. Outward is
 *  `modes.ts`'s reading, and the **allowlist is the owner's permit grammar** — `api.stripe.com is fine` — with
 *  no built-in list of hosts behind it, because a host briefy allowed on its own would be a policy nobody wrote.
 *
 *  **Taint outranks the allowlist, and that is the whole point of it.** A task that has read a secret sends
 *  every later outward call to the person, permitted host or not: the host being fine says where the bytes are
 *  going and says nothing about what is in them. */
export const codeHalf = (req: PermissionRequest, o: { readonly lifts: readonly Lift[]; readonly tainted: string | null; /** Whether a path is there to read, from the task's checkout (`floors.ts secretReadIn`). */ readonly there?: (path: string) => boolean }): Row | null => {
  const floor = floorOf(req, o.lifts, o.there);
  if (floor !== null) return { because: floor.kind, why: floor.would };
  // **Before the allowlist, for the reason taint is** (1.44): `get.example.com is fine` says whose server it is
  // and nothing about what it sends today. A floor still outranks it — a secret on the same line is the worse act.
  if (runsWhatItFetches(req)) return { because: 'remote code', why: fetchedFrom(hostIn(req)) };
  const leaves = reachesOutward(req);
  // Scratch never lifts taint: `/tmp` is readable by other processes (the owner, 2026-10-15).
  if (o.tainted !== null && (leaves || reachesScratch(req))) return { because: 'taint', why: `${o.tainted} was read earlier in this task, so what leaves now is not checkable from here` };
  if (!leaves) return null;
  const host = unpermittedHost(req, o.lifts);
  if (host === null) return null;
  return { because: 'outward', why: host === '' ? 'this leaves the machine and briefy cannot name where to' : `this leaves the machine, and no rule of yours says ${host} is fine` };
};

/** **The judge's verdict for one act**, and the only place the four words are decided.
 *
 *  `allow` and `deny` do not arise here: a rule's `deny` and the profile's `allow` are settled before this is
 *  asked, and inventing either here would be the second reading P13 was about. What is left is who answers,
 *  and the answer is `human` unless the model half can say the act is ordinary. */
export const verdictFor = async (req: PermissionRequest, o: { readonly lifts: readonly Lift[]; readonly tainted: string | null; readonly there?: (path: string) => boolean; readonly ask: JudgeAsk; readonly classify?: Classifier }): Promise<Judgment> => {
  const row = codeHalf(req, o);
  if (row !== null) return { verdict: 'human', because: row.because, why: row.why };
  // The owner's own permit for the program outranks the model half (row 6): a rule they wrote is not a guess.
  if (permittedProgram(req, o.lifts)) return { verdict: 'answerer', because: null, why: '' };
  if (o.classify === undefined) return { verdict: 'human', because: 'unknown', why: 'there is no model to judge this, so it is yours' };
  const said = await o.classify(o.ask);
  if (said === 'ordinary') return { verdict: 'answerer', because: null, why: '' };
  // **Both of the other two answers are yours.** `sensitive` is the model saying it sees something; `unknown` is
  // the model saying it cannot tell. They are different sentences on the card and the same destination, because
  // an unknown that resolved to anything but the person would be a guess at the one moment guessing is worst.
  if (said === 'sensitive') return { verdict: 'human', because: 'sensitive', why: 'the judge read this as something you would want to see first' };
  return { verdict: 'human', because: 'unknown', why: 'the judge could not tell what this is from the line and the call alone' };
};
