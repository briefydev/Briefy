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
import { gitCallCommands } from '../core/git-calls.js';
import { whereSaid } from '../core/words.js';
import { compileRule } from '../memory/ratchet.js';
import { err, ok, type Result } from '../core/result.js';
import type { Asker } from './ask.js';
import { ruledOn } from './floors.js';
import { plainlyLooks } from './modes.js';
import { detectJailBackend } from '../workers/jail-backend.js';
import { matchersOf, standingOf, toRegex, type Matchers } from '../memory/rules.js';
import type { Memory, Store } from '../memory/store.js';
import { withDefaults } from '../memory/preferences.js';
import { isReport, namedIn, saysOnly } from '../workers/describe.js';
import { asRun, keptBy } from '../core/shell-as-run.js';

/** Something about to happen: a worker's tool call, or one of briefy's own acts. `tool` is the tool's name or
 *  the verb of the act; `input` is the call's input, or the sentence the act would be described by. */
export type Act = { readonly tool: string; readonly input: unknown };

/** What the judge answers. `rule` is the owner's own words, so whoever refuses or asks can say why in the
 *  sentence the owner wrote rather than in a paraphrase of it. */
export type Ruling = { readonly kind: 'allow' } | { readonly kind: 'deny' | 'ask'; readonly rule: string; readonly id: number };

const ALLOW: Ruling = { kind: 'allow' };

/** One rule, ready to be matched: what it forbids or gates, how it decides, and which reading of the act it is tried
 *  on (`memory/rules.ts matchersOf`). A rule binds every day: no day, branch or mode is read out of its words. */
type Compiled = { readonly id: number; readonly rule: string; readonly kind: 'deny' | 'ask'; readonly patterns: readonly RegExp[]; readonly verb: RegExp | null; readonly reads: Matchers['reads']; readonly looks: boolean; readonly runs: boolean; readonly loose: boolean };

/** The tools whose input is a shell line. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'command']);
/** **A rule judges the act** (decided 2026-11-16): what the call names — and, when it names nothing, the call itself —
 *  read as the act it is.
 *  - A shell line is read as it runs (`asRun`, then `floors.ts ruledOn`): "never deploy" refuses `npm run deploy`, and
 *    no `git commit -m "prepare deploy"` or `grep deploy`. Its programs are its own words, so no tool's name is added.
 *  - Any other tool call is its tool's name and its arguments, as a shell line is its program and its arguments:
 *    "never use mcp__probe__deploy" and "never deploy" let a call to `mcp__probe__deploy` through, measured on every
 *    route, because a pattern was only ever tried on the arguments.
 *  - Briefy's own acts are sentences that start with their verb (`ownAct`), read as they are.
 *  `written` is that and the messages a shell line keeps (`keptBy`), for a rule that reads them: the co-author's. */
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
    // What a rule forbids, never where it holds: a row's place is its repo, as in `ratchet.ts compileRule`.
    const standing = standingOf(whereSaid(row.text).line);
    if (standing === null) return [];
    const compiled = compileRule(row.text);
    if (compiled.target !== 'judge' && compiled.target !== 'ask' && compiled.target !== 'jail') return [];
    const { patterns, verb, reads, looks, runs, loose } = matchersOf(standing.body);
    if (patterns.length === 0) return [];
    const kind = standing.kind === 'ask' || compiled.target === 'ask' ? ('ask' as const) : ('deny' as const);
    return [{ id: row.id, rule: row.text, kind, patterns: patterns.map(toRegex), verb: verb === null ? null : toRegex(verb), reads, looks, runs, loose }];
  });

/** **Deny before ask.** Where two rules cover one act, the stricter one is the one the owner meant to be obeyed. */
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
 *  **A report is words about acts, not an act** (S95): the acts it tells of met this table when they ran. */
export const rulingOn = (table: readonly Compiled[], act: Act): Ruling => {
  // …and so is every call whose input is a message — a brief, a question, a note, the turn's bookkeeping: it quotes
  // words and touches nothing they name (`describe.ts saysOnly`).
  if (isReport(act.tool) || saysOnly(act.tool)) return ALLOW;
  const text = textOf(act);
  if (text.act === '') return ALLOW;
  // A rule about changing a thing is not asked of a call that only looks at it, and a loose rule asks of an act with its verb alone (`rules.ts matchersOf`).
  const looking = looksOnly(act);
  const saidTo = (c: Compiled): string => (c.reads === 'act' && SHELL_TOOLS.has(act.tool) ? ruledOn(text.act, c) : text[c.reads]);
  const bindsAs = (c: Compiled, said = saidTo(c)): Ruling['kind'] => ((c.looks || !looking) && (c.verb === null || c.verb.test(`${act.tool} ${said}`)) ? (c.patterns.some((p) => p.test(said)) ? c.kind : c.loose ? 'ask' : 'allow') : 'allow');
  const hit = ORDER.flatMap((kind) => table.flatMap((c) => (bindsAs(c) === kind ? [{ c, kind }] : [])))[0];
  return hit === undefined ? ALLOW : { kind: hit.kind, rule: hit.c.rule, id: hit.c.id };
};

/** One of briefy's own acts, as the judge reads it: the verb, and the sentence that says what it would do. The
 *  sentence is what the rules match against, so it must name the things a rule names — the branch, the host,
 *  the remote — in the words the owner would have used. */
export const ownAct = (verb: OwnVerb, what: string): Act => ({ tool: verb, input: `${verb} ${what}` });

/** The acts briefy performs itself. A `pr` pushes as well, so it is judged as both. */
export type OwnVerb = 'merge' | 'pr' | 'push' | 'deploy';

/** What briefy needs to put one of its own acts in front of the table. The asker is optional and its absence
 *  is **not** a way past a rule: with no client to raise the card on, an `ask` refuses. `unattended`: briefy took
 *  this act up on its own — full-auto's disposition, the PR watch — and nobody typed it. */
export type OwnDeps = { readonly store: Store; readonly asker?: Asker; readonly unattended?: true; /** The chat's call this act is made in: an override spent at its door lets it through here too (`refusedCall`). */ readonly call?: string | undefined };

/** These deps, marked `unattended` where the act is `auto` — taken up on full-auto, nobody typing it. */
export const unattendedIf = <D extends OwnDeps>(deps: D, by: { readonly auto?: boolean }): D => (by.auto === true ? { ...deps, unattended: true } : deps);

const PAST: Readonly<Record<OwnVerb, string>> = { merge: 'merged', pr: 'opened', push: 'pushed', deploy: 'deployed' };

/** **With the jail off, nothing a worker wrote is delivered unasked** (`BRIEFY_JAIL=off`, `jail-backend.ts`): the
 *  workers ran unconfined, so an unattended merge, PR, push or deploy is refused in these words — before any rule is
 *  read or override spent — and its caller holds the work as it holds any refusal. Typed, the same act is judged as ever. */
const unconfinedHold = (deps: OwnDeps, verb: OwnVerb): string | null => {
  if (deps.unattended !== true) return null;
  const jail = detectJailBackend();
  if (!jail.ok) return `nothing was ${PAST[verb]} on its own: the jail backend cannot be established`;
  return jail.value === 'off' ? `nothing was ${PAST[verb]} on its own: the jail is off (BRIEFY_JAIL=off), so this daemon's workers run unconfined — the same command typed yourself still runs` : null;
};

const ruleRuling = (rules: readonly Memory[], act: Act): Ruling => rulingOn(compileStanding(withDefaults(rules).map((m) => ({ id: m.id, text: m.text }))), act);
/** Who holds a spent override, per store, by rule and task. `whole`: one act of Briefy's own, whose every check
 *  is that act's, held until its call ends. Otherwise a plain `/override`, spent by one call of that task: "the next action it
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
  if (by !== undefined) hold(store, ruling.id, by, act);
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
  const ruling = spendOverride(deps.store, policy.value.ruling, undefined, deps.call);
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
  (store: Store, task?: string | null) =>
  (act: Act): Ruling => {
    const rules = store.byKind('rule');
    if (!rules.ok) return ALLOW;
    return spendOverride(store, ruleRuling(rules.value, act), act, task);
  };

/** **The rules on a call of Briefy's own tools, at the one door every route's calls pass** (`dispatch.ts`): the rule that
 *  refuses it, or null. An override it spends holds for that whole call, so an act that reads the rules again where it
 *  pushes (`mayBriefy`) is not refused behind the door. `act` reads them there alone, in the words of what it does. */
export const refusedCall = (store: Store, tool: string, input: unknown, call: string): string | null => {
  const rules = store.byKind('rule');
  if (!rules.ok || tool === 'act') return null;
  const act = tool === 'shell' ? { tool: 'Bash', input } : ownGitRun(tool, input);
  const ruling = ruleRuling(rules.value, act);
  // A rule that asks is asked where the act is made: a command's in `hard-limit.ts`, a push's in `mayBriefy`.
  if (ruling.kind !== 'deny') return null;
  const left = looksOnly(act) ? spendOverride(store, ruling, act) : spendOverride(store, ruling, undefined, call);
  return left.kind === 'deny' ? `your rule refuses this: ${left.rule} — /override m${String(left.id)} <why> lets one through` : null;
};

/** What the rules say of an act, asked only: nothing spent, nothing counted — for a caller deciding whether to try. */
export const rulesSay = (store: Store, act: Act): Ruling => {
  const rules = store.byKind('rule');
  return rules.ok ? ruleRuling(rules.value, act) : ALLOW;
};
