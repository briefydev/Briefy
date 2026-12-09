// **Briefy does what it says it will** (plan step 3, 2026-10-13). Asked "how is it doing", the front found why the goal's
// checks failed and ended its turn on "let me file the vitest fix now" — and filed nothing: turn t15 called no tool. An
// answer that ends promising an act it never made is given one more round, once: do it now, or say why not. And a turn
// whose rounds ran out, or whose answer had no words, says what it did and what is left (S66, `unfinished`).

import type { ToolCall } from '../providers/types.js';

/** The acts a front says it will take, and the same as it narrates them. "edit, then test, then commit" was never
 *  heard (S7/S60): none of its three verbs was here. */
const ACTS = 'file|start|run|fix|resume|delegate|open|create|retry|launch|restart|tell|write|add|do|edit|change|update|test|commit|push|merge|check|build|apply|install|verify|rerun|patch|finish|make|read|move|rename|remove|delete';
const DOING = 'filing|starting|running|fixing|resuming|delegating|opening|creating|retrying|launching|restarting|writing|adding|editing|changing|updating|testing|committing|pushing|merging|checking|building|applying|installing|verifying|rerunning|patching|finishing|making|reading|moving|renaming|removing|deleting';
/** A sentence that says the front is about to act: "let me file…", "I'll resume…", "I'm going to run…", "we'll commit…". */
const PROMISE = new RegExp(`\\b(?:let me|i['’]ll|i will|i['’]m going to|i am going to|we['’]ll)\\s+(?:now\\s+|go ahead and\\s+|also\\s+|then\\s+)?(?:${ACTS})\\b`, 'iu');
/** …or narrates the act as it starts it, and the turn ends there (S7/S60): "Next, I commit.", or a gerund heading the
 *  sentence — "Now running the tests.", "Committing now.", "Committing…". A bare "Then run npm test." is advice to the
 *  reader, not the front's act, and is left alone. */
const NARRATED = new RegExp(`^(?:now|next|then)\\b[,:]?\\s+(?:i|we)\\s+(?:${ACTS})\\b`, 'iu');
const GERUND = new RegExp(`^(?:(now|next|then)\\b[,:]?\\s+)?(?:${DOING})\\b(.*)$`, 'iu');
/** Without "now", "next" or "then" before it, the gerund's sentence says it is starting: it ends on "now" or trails off. */
const STARTING = /(?:\bnow[.!]?|…|\.{3})$/u;
/** A sentence the gerund is only part of, so it says what is, not what the front is doing (the review of task #686): a
 *  verb of its own ("Checking the logs shows the suite passes now.", "Now testing is covered by the new case."), or a
 *  clause after a comma ("Reading the diff, everything looks fine now."). ", then testing" goes on with the plan. */
const FINISHED = /\b(?:is|are|was|were|has|have|had|does|did|shows|looks|seems|passes|works|fails|means|says|reads|stays|holds|covers|needs|gets|goes|turns|remains|will|would|can|could|should|may|might|must)\b|[;:]|,(?!\s*(?:and|then|now)\b)/iu;
/** A gerund that names no act: "Making sense of it now." */
const IDLE = /^(?:(?:now|next|then)\b[,:]?\s+)?making\s+(?:sense|progress|headway)\b/iu;
const narrates = (s: string): boolean => {
  if (NARRATED.test(s)) return true;
  const m = GERUND.exec(s);
  if (m === null || IDLE.test(s)) return false;
  const rest = m[2] ?? '';
  return (m[1] !== undefined || STARTING.test(rest)) && !FINISHED.test(rest);
};
/** …and not one that waits on the user first: a question, or a condition that is theirs ("once you say yes"). A condition
 *  on the world is no wait — "let me file the fix now, so tests fall back when home is locked" was the promise t15 broke. */
const WAITS = /\?\s*$|\b(?:if|once|when|after|unless) you\b|\b(?:should i|want me|shall i|would you|do you)\b/iu;
const acts = (s: string): boolean => (PROMISE.test(s) || narrates(s)) && !WAITS.test(s);
/** Where a promise is looked for: the answer's last two sentences. */
const LAST_SENTENCES = 2;

/** A sentence without the markdown that wraps it: `**Next step:** let me…` reads as its words. */
const MARKS: ReadonlySet<string> = new Set(['*', '_']);
const unmarked = (s: string): string => {
  let from = 0;
  let to = s.length;
  while (from < to && MARKS.has(s.charAt(from))) from += 1;
  while (to > from && MARKS.has(s.charAt(to - 1))) to -= 1;
  return s.slice(from, to).trim();
};

const sentencesOf = (text: string): readonly string[] => text.trim().split(/(?<=[.!?])\s+|\n+/u).map((s) => unmarked(s.trim())).filter((s) => s !== '');

/** The promise the answer ends on, or null. */
export const promised = (text: string): string | null => sentencesOf(text).slice(-LAST_SENTENCES).find(acts) ?? null;

/** **The act the answer ends in the middle of**, or null: "Now running the tests.", "Committing now." — said as under
 *  way, by an answer that is over. Never "I'll file it": on a path whose vendor runs its own tools that is how an
 *  answer hands the next move to its reader (`turn.ts wordOf`). */
export const narrated = (text: string): string | null => sentencesOf(text).slice(-LAST_SENTENCES).find((s) => narrates(s) && !WAITS.test(s)) ?? null;

/** **A plan of steps** (S7/S60): "I'll edit word-kept.ts, then test, then commit", said beside the first step's call.
 *  Its later steps are owed after the edit cards are answered. `steps` are the acts it names, in order — `edit`, `test`,
 *  `commit`; `left` those no call has taken yet. */
export type Plan = { readonly said: string; readonly steps: readonly string[]; readonly left: readonly string[] };
const THEN = /\bthen\b/iu;
const ACTED: ReadonlySet<string> = new Set(ACTS.split('|'));
/** A word's act as a call would say it: "edit", or "committing" → "commit", "writing" → "write". Null for any other word. */
const actOfWord = (word: string): string | null => {
  const w = word.toLowerCase();
  if (ACTED.has(w)) return w;
  const stem = w.endsWith('ing') ? w.slice(0, -'ing'.length) : '';
  return stem === '' ? null : ([stem, `${stem}e`, stem.slice(0, -1)].find((b) => ACTED.has(b)) ?? null);
};
/** The act a step names: its first word that is one. */
const actOf = (step: string): string | null => step.split(/[^\p{L}]+/u).map(actOfWord).find((a) => a !== null) ?? null;
/** The last promise of more than one step the words make, anywhere in them, with none of it done yet. */
export const planned = (text: string): Plan | null => {
  const said = sentencesOf(text).findLast((s) => acts(s) && THEN.test(s)) ?? null;
  const steps = said === null ? [] : said.split(THEN).map(actOf).filter((a) => a !== null);
  return said === null || steps.length <= 1 ? null : { said, steps, left: steps };
};
/** The commands whose bare words after them are acts they run, and how many: a subcommand (`git commit`, `cargo test`,
 *  `docker build`), the tool a package runner runs and its subcommand (`npx playwright test`), or every target
 *  (`make build`, `mvn clean test`). Past those a word is the act's argument — `git log edit` logs, `git checkout test`
 *  checks out a branch. Any other command's words are its arguments — `echo edit test commit` only prints them. */
const SUBCOMMAND = 1;
const TOOL_AND_SUBCOMMAND = 2;
const RUNNERS: ReadonlyMap<string, number> = new Map([
  ...['git', 'cargo', 'go', 'pip', 'pip3', 'dotnet', 'npm', 'bun', 'yarn', 'pnpm', 'deno', 'gh', 'docker'].map((c) => [c, SUBCOMMAND] as const),
  ...['npx', 'bunx'].map((c) => [c, TOOL_AND_SUBCOMMAND] as const),
  ...['make', 'just', 'mvn', 'gradle'].map((c) => [c, Infinity] as const),
]);
/** The subcommands that run one more word, by command: a package runner's script (`npm run test:near` tests, `deno task
 *  build` builds — `npm view test` only names one), or a group of subcommands (`gh pr merge`, `docker compose up`).
 *  Any other subcommand's words are what it acts on — `docker inspect commit` inspects a resource named commit. */
const SCRIPTS = ['run', 'task'];
const DOCKER_GROUPS = ['builder', 'buildx', 'compose', 'config', 'container', 'context', 'image', 'manifest', 'network', 'node', 'plugin', 'scout', 'secret', 'service', 'stack', 'swarm', 'system', 'trust', 'volume'];
const GH_GROUPS = ['alias', 'attestation', 'auth', 'cache', 'codespace', 'config', 'extension', 'gist', 'issue', 'label', 'org', 'pr', 'project', 'release', 'repo', 'ruleset', 'run', 'search', 'secret', 'variable', 'workflow'];
const DEEPER: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...['npm', 'bun', 'yarn', 'pnpm', 'deno'].map((c) => [c, new Set(SCRIPTS)] as const),
  ['docker', new Set(DOCKER_GROUPS)],
  ['gh', new Set(GH_GROUPS)],
]);
/** Words that run the command after them: `time npm test` tests, `sudo git commit` commits, and so does `CI=1 npm test`. */
const WRAPPERS: ReadonlySet<string> = new Set(['time', 'sudo', 'env', 'nohup', 'nice', 'exec', 'command']);
const ASSIGNED = /^\w+=\S*$/u;
/** One part's command, past its wrappers, and the bare words it runs — up to the first that is no bare word: a flag, a
 *  path, a quoted message. */
const ranBy = (words: readonly string[]): readonly string[] => {
  const from = words.findIndex((w) => !WRAPPERS.has(w) && !ASSIGNED.test(w));
  const rest = from < 0 ? [] : words.slice(from);
  const to = rest.findIndex((w) => !/^\p{L}+(?::[\w-]*)?$/u.test(w));
  const bare = rest.slice(0, to < 0 ? rest.length : to).map((w) => w.split(':')[0] ?? '');
  const command = bare[0] ?? '';
  const reach = (RUNNERS.get(command) ?? 0) + (DEEPER.get(command)?.has(bare[1] ?? '') === true ? 1 : 0);
  return bare.slice(0, 1 + reach);
};
/** A command's words in each of its parts — `npm run test:near && git commit -m "…"` says npm, run, test, git, commit.
 *  Past the command itself, a word counts only where the command runs it. */
const leading = (line: string): readonly string[] => line.split(/&&|\|\||[;|\n]/u).flatMap((part) => ranBy(part.trim().split(/\s+/u)));
/** The input fields that say what a call does, never what it is about: shell's `command`, git's `args`, act's `verb`. */
const DOES = ['command', 'args', 'verb'] as const;
const lineOf = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((a) => typeof a === 'string').join(' ') : '');
/** The acts a call does: its tool's first word (`edit_file` edits, `read_file` reads) and its command's leading words. A
 *  path, a query or a message that names an act does none — a read of `edit-test-commit.ts` takes no step (the review
 *  of fix #717). */
const doneBy = (call: Pick<ToolCall, 'name' | 'input'>): ReadonlySet<string> => {
  const input: Partial<Record<string, unknown>> = typeof call.input === 'object' && call.input !== null ? call.input : {};
  const words = [call.name.split(/[^\p{L}]+/u)[0] ?? '', ...DOES.flatMap((k) => leading(lineOf(input[k])))];
  return new Set(words.map(actOfWord).filter((a) => a !== null));
};
/** The plan after a round's calls: the steps they took no longer left. A round may take none (a read before the edit)
 *  or several (calls side by side); a step is counted by the call, never the round. */
export const taken = (plan: Plan, calls: readonly Pick<ToolCall, 'name' | 'input'>[]): Plan => {
  const done = new Set(calls.flatMap((c) => [...doneBy(c)]));
  return { ...plan, left: plan.left.filter((act) => !done.has(act)) };
};
/** The plan, where steps of it are still owed; null once a call has taken each. */
export const owed = (plan: Plan | null): Plan | null => (plan !== null && plan.left.length > 0 ? plan : null);

/** How a line of the turn's own opens, so the model does not read it as the user's. Never "Briefy:": the chat is
 *  Briefy (`prefix-segments.ts IDENTITY`), and a line signed so reads as someone else's. */
const NOT_TYPED = 'Not from the user: ';

/** What the next round is told: the promise — or the plan, and how far it got — and the two ways it may end. */
export const keepWord = (promise: string, plan?: Plan): string =>
  plan === undefined
    ? `${NOT_TYPED}your answer ended on “${promise}” and called no tool. Do it now with your tools, or say in one line why you cannot.`
    : `${NOT_TYPED}you said “${promise}”, and your answer ended after ${String(plan.steps.length - plan.left.length)} of its ${String(plan.steps.length)} steps. Do the rest now with your tools, or say in one line what is left and why.`;

/** A tool's name as the words may say it: what a registry names, nothing longer or stranger — a model may invent one. */
const NAME = /^[\w.:-]{1,64}$/u;

/** Each tool once, with how often: `recall ×3, board`. */
const counted = (names: readonly string[]): string => {
  const times = new Map<string, number>();
  for (const name of names) if (NAME.test(name)) times.set(name, (times.get(name) ?? 0) + 1);
  return [...times].map(([name, n]) => (n === 1 ? name : `${name} ×${String(n)}`)).join(', ');
};

/** **A turn never ends in silence** (S66). Its tool rounds spent with the model still calling, or its last answer
 *  without a word, it says what it ran — the calls, by name — and what is left: the calls it asked for and was not
 *  let run, the act it promised, or the answer itself. Names only: a call's input may hold a key, and none goes into
 *  the words or the history. `rounds` is the cap the turn hit, null where it hit none. */
const whyOf = (o: { readonly promise: string | null; readonly rounds: number | null }): string => {
  if (o.rounds !== null) return `Out of tool rounds (${String(o.rounds)}) before the answer was done.`;
  return o.promise === null ? 'The answer came back with no words.' : 'The turn ended before a step it said it would take.';
};

export const unfinished = (o: { readonly ran: readonly string[]; readonly unrun: readonly string[]; readonly promise: string | null; readonly rounds: number | null }): string => {
  const ran = counted(o.ran);
  const unrun = counted(o.unrun);
  const why = whyOf(o);
  const wanted = [o.promise === null ? '' : `“${o.promise}”`, unrun === '' ? '' : `${unrun} (asked for, not run)`].filter((s) => s !== '');
  const left = wanted.length === 0 ? 'the answer itself, from what ran' : wanted.join(' — ');
  return `${why} Ran: ${ran === '' ? 'no tool' : ran}. Left: ${left}. Say “go on” to carry it on.`;
};

const MS_PER_S = 1000;
/** **A cut turn says it was cut, and what it had done** (S55): a new line cut the chat's running turn, 54 s of work
 *  lost, and the turn ended on a bare word. `why` is how it was cut; then how long it had run, the tools it ran — by
 *  name, as `unfinished` says them — and whether the words it had said stand. */
/** `open`: the calls the cut found still running, said apart: a call waiting on a card ran nothing, and "Ran: delegate"
 *  over one told the chat — and through it the owner — that a task had been filed (the third walk, 2026-11-28). */
export const cut = (o: { readonly why: string; readonly ran: readonly string[]; readonly open?: readonly string[]; readonly said: boolean; readonly ms: number }): string => {
  const ran = counted(o.ran);
  const open = counted(o.open ?? []);
  const unfinishedCalls = open === '' ? '' : ` Not finished: ${open} — nothing came of it.`;
  return `${o.why}, ${String(Math.round(o.ms / MS_PER_S))} s in. Ran: ${ran === '' ? 'no tool' : ran}.${unfinishedCalls} ${o.said ? 'Its words so far stand.' : 'It had said nothing yet.'}`;
};
