// Briefy's own state, said (§27 P8, M16 16.0). Two things live here and they belong together: the lines that
// answer *what Briefy is doing* — which model answers, what the dial is set to, what this repo has spent, what
// is running, what is on the board — and the filter that decides a typed sentence is asking for one of them.
//
// The filter is the expensive half in both directions. A state question sent to a model costs a turn, and
// before the model was handed the state it came back confidently wrong (one cost the owner 36k and the wrong
// answer); an ordinary question about the repo answered from the store comes back as a status line that answers
// nothing. The commands are the long form of these lines; a **question** gets one line, because a question is
// not a request for a report.
import { TERMINAL } from './landing.js';
import { plural } from '../core/words.js';
import { fleetLine, limitLines } from '../core/limits.js';
import { PROFILES } from './modes.js';
import { dialSaid } from './shadow.js';
import { humanTokens } from './front-format.js';
import { eyeModelRow } from '../browser/eye-said.js';
import type { TaskRow, UsageRow } from '../memory/store.js';
import { endpointsNow } from '../providers/auth.js';
import { keysFromSaid } from '../providers/keys.js';
import { costUsd } from '../providers/models.js';
import { ROLE_LABEL } from '../core/roles.js';
import { roleRunsSaid, type RoleRow } from './roles.js';
import { workerFaces } from '../providers/index.js';
import type { Effort } from './effort.js';
import { TESTS_SAID } from './tests-mode.js';
import { dayStart, dayTokens, measuredSamples, OWNER_BASELINE, spentToday, usageOf } from './spend.js';
import { NOT_A_REPO } from './booted.js';
import { comparisonLines, usageLines } from './spend-usage.js';
import type { Front, FrontOptions } from './front.js';
import { waitsSaid } from '../core/wait.js';
import { cardsOf, rowWait } from './row-wait.js';
import { lifecycleState } from '../core/lifecycle.js';
import { titleOf } from '../ui/work-title.js';

const USD_DECIMALS = 2;
const PER_MILLION = 1_000_000;

/** Every line below reads the same rows the same way, and a store that cannot answer says so in its own words. */
const tasksOf = (o: FrontOptions): { readonly rows: readonly TaskRow[]; readonly failed: string } => {
  const rows = o.store.tasks();
  return rows.ok ? { rows: rows.value, failed: '' } : { rows: [], failed: rows.error.message };
};

/** Which model is answering, and which models a task could run on: asked constantly, and the prefix never said
 *  it, so the question went to the model and it guessed (§13, complaint 9). One line, because the question was
 *  one question (§27 P8) — it used to answer in two, with half of the second one spent saying "in this repo". */
export const modelText = (o: Pick<FrontOptions, 'tasks'>, front: Front): string => `chat: ${chatName(front)} · tasks run on: ${workersSaid(o.tasks)}`;

/** The workers a task here runs on — or, where none can start here yet, the ones that will and the pool's own reason
 *  (walk 2, 2026-11-28: "nothing ready here" in a folder not yet a repo, though its first task then ran). */
const names = (ids: readonly string[]): string => [...new Set(ids.map(agentName))].join(' · ');
/** **A folder not yet a repo is made one by its first task's own card** (`offer-init.ts`). The Reel rehearsal,
 *  2026-11-29: read "/init offers to make it one" at the head of every turn, the chat told a new user to type `/init`
 *  instead of handing their Reel over, and the work waited on a command they had never heard of. */
const FIRST_TASK = 'not a git repo yet — your first task offers to make it one';
const workersSaid = (tasks: FrontOptions['tasks']): string => {
  const here = names(tasks.adapters());
  const not = here === '' ? tasks.notHere() : null;
  if (not === null) return here === '' ? 'nothing ready here' : here;
  const later = names(not.installed);
  if (later === '') return `nothing yet: ${not.why}`;
  return not.why === NOT_A_REPO ? `${later}, but this folder is ${FIRST_TASK}` : `${later}, but not in this folder yet: ${not.why}`;
};

/** **Names a person reads, never ids** (first-time walk, 2026-11-28: `/status` said `front: <the candidate id> · workers:
 *  <adapter ids>`): the chat by the picker's own name for its row, an agent by the sidebar's (`providers/index.ts workerFaces`). */
const chatName = (front: Front): string => {
  const on = front.list().find((c) => c.id === front.candidate);
  if (on !== undefined) return on.short === '' ? on.model : on.short;
  // The stand-in where nothing answers yet (`none:no-model`) is no model at all.
  return front.candidate.startsWith('none:') ? 'none chosen yet' : front.candidate;
};
const agentName = (id: string): string => workerFaces().find((f) => f.id === id)?.name ?? id;

/** What a turn on a row costs, in the words the ledger uses (D18): a plan login's window, a local model's
 *  nothing, the R23 price per million tokens in and out, or the fetched list's where the table has no row (task row
 *  61) — or `?`, where nothing here can know it: an endpoint of the developer's own, a model the key offers that
 *  neither has met. Never a guess. */
const costOf = (c: ReturnType<Front['list']>[number]): string => {
  if (c.quota === 'plan') return 'cost: plan · $0 inside the login\'s window';
  if (c.quota === 'local') return 'cost: $0 · on this machine';
  const input = costUsd(c.model, { input: PER_MILLION, output: 0, cacheRead: 0 });
  const output = costUsd(c.model, { input: 0, output: PER_MILLION, cacheRead: 0 });
  return c.priced && input !== null && output !== null ? `cost: $${String(input)} in · $${String(output)} out per MTok` : 'cost: ?';
};

/** **The supervisor's row says what will actually answer it** (T60 row 2). Every structured call of that role —
 *  the spec compiler's expansion, its coverage pass, the re-derivation an answer buys — climbs the front's
 *  ladder, and the ladder now starts at the model the role table names (`ladder.ts chosenFirst`). Where that
 *  model is not a rung at all — a local model, a candidate with no sealed session — the row names the rung that
 *  will answer instead: on the drive of 2026-09-21 this row read *"follows the model you chose"* while the spec
 *  calls ran on the model the developer had just switched away from, and the row is the only place a developer
 *  could have seen it. `null` where the table and the ladder already agree, which is the ordinary case. */
const answering = (front: Front, model: string): { readonly model: string; readonly by: string; readonly why: string } | null => {
  const rung = front.ladder()[0]?.name ?? '';
  if (rung === model) return null;
  if (rung === '') return { model: '—', why: 'nothing signed in here can answer a structured call', by: 'nothing to run it on' };
  return { model: rung, by: 'answers the structured calls', why: `${model === '' ? 'the model you chose' : model} cannot answer one, so this one does` };
};

/** One role's row: what answers it at each size and why, in the words `/model` says it in (`roles.ts roleRunsSaid`) —
 *  except where the supervisor's is not what the next structured call will really open on. */
const roleLine = (front: Front, r: RoleRow, rows: readonly RoleRow[]): string => {
  const said = r.role === 'supervisor' ? answering(front, r.model) : null;
  if (r.role === 'front') return `${ROLE_LABEL.front}: ${chatName(front)} — /use changes it`;
  return said === null ? roleRunsSaid(r, rows) : `${ROLE_LABEL[r.role]}: ${said.model} · ${said.by} · ${said.why}`;
};

/** The supervisor following Briefy's model: the one case its row is not said (task row 60). Typed off the role table,
 *  so the rule's name cannot drift from the word `roles.ts` decides with. */
const FOLLOWS: RoleRow['by'] = 'follows the model you chose';

/** **The supervisor is Briefy's own brain** (task row 60, the owner): its row is said only where it is not plainly
 *  Briefy's model — the developer chose another, or another answers the structured calls (`answering`, T60 row 2). */
const supervisorShown = (front: Front, rows: readonly RoleRow[]): boolean => rows.some((r) => r.role === 'supervisor' && (r.by !== FOLLOWS || answering(front, r.model) !== null));

/** When the reviewer runs, by the dial (`effort.ts reviewWay`, `review-size.ts`). */
const FULL = 'a full review of every change';
const REVIEW_WHEN: Readonly<Record<Effort, string>> = { low: 'one quick read of every change', medium: 'quick on small changes, full on big ones', high: FULL, xhigh: FULL, max: FULL };

/** One role's row with when it runs (task row 60): the tester by `/tests`, the reviewer by `/review` and the dial —
 *  and Briefy's own row says it plans, where the supervisor's row is not said. */
const rowOf = (o: FrontOptions, front: Front, r: RoleRow, at: { readonly rows: readonly RoleRow[]; readonly plans: boolean }): string => {
  const label = ROLE_LABEL[r.role];
  const tests = o.tasks.testsMode();
  if (r.role === 'tester' && tests === 'off') return `${label}: off · /tests on or /tests auto turns it on`;
  if (r.role === 'reviewer' && o.tasks.reviewMode() === 'off') return `${label}: off · /review on turns it on`;
  const when = r.role === 'tester' ? TESTS_SAID[tests] : r.role === 'reviewer' ? REVIEW_WHEN[o.tasks.effort()] : r.role === 'front' && at.plans ? 'plans each task too' : '';
  return when === '' ? roleLine(front, r, at.rows) : `${roleLine(front, r, at.rows)} · ${when}`;
};

/** `/models` (D18: "says which and why"): each shown role's row — what answers it, by which rule, why, and when it
 *  runs — then every model this machine has, the picker's own list with the live one ticked and what a turn on each
 *  costs, and the endpoints of the developer's own that some of them come from. The long form of `/model`'s line. */
export const modelsText = (o: FrontOptions, front: Front): string => {
  const all = o.tasks.roles();
  const plans = o.tasks.ownCalls() || !supervisorShown(front, all);
  const roles = all.filter((r) => r.role !== 'supervisor' || !plans).map((r) => rowOf(o, front, r, { rows: all, plans }));
  const endpoints = [...keysFromSaid(), ...endpointsNow().map((e) => `endpoint ${e.name} · ${e.url}`)];
  const eye = [eyeModelRow()].filter((l) => l !== '');
  const rows = front.list().map((c) => `${c.selected ? '✔' : ' '} ${c.mark} ${c.id} · ${costOf(c)}`);
  const none = rows.length === 0 ? ['nothing to run on: no key, no plan login, no local model, no endpoint — `briefy doctor` says what it can see'] : [];
  return [...roles, ...endpoints, ...eye, ...rows, ...none, '/use <id> changes Briefy’s model · /role <role> <id> chooses for one role · /model add <name> <url> [KEY_ENV] names an endpoint of yours'].join('\n');
};

/** **`/model` and `/model <role>` say the role asked about, one row each** (walk 3, 2026-11-28, the owner: "show only
 *  whats needed"): bare, the chat, the worker and the reviewer; `/model worker` the worker alone. It used to repeat
 *  `/status`'s whole "tasks run on … but not in this folder yet" sentence above them; where tasks run is `/status`'s. */
export const modelRowsText = (o: FrontOptions, front: Front, asked = ''): string => {
  const rows = o.tasks.roles();
  const chat = asked === '' || asked === 'chat' || asked === ROLE_LABEL.front || asked === 'front' ? [`chat: ${chatName(front)} — /use changes it`] : [];
  const roles = rows.filter((r) => r.role !== 'front' && (asked === '' ? r.role === 'worker' || r.role === 'reviewer' : r.role === asked));
  const said = [...chat, ...roles.map((r) => roleLine(front, r, rows))];
  return said.length > 0 ? said.join('\n') : `no such role: ${asked} — /model worker, /model reviewer or /model chat names one · /models lists every model`;
};

/** What is running, in one line: a question about the work is not a request for the board — and, since pass 4
 *  cut `/board`, what `/status` ends on too. The board's listing is the **sidebar** now; this is the sentence.
 *
 *  **What you asked, never a row Briefy stepped aside** (the fifth walk, 2026-11-29: `/status` opened "1 dropped · Check
 *  that Briefy’s controls work on this version of the CLI", Briefy's own check of a CLI version, its title said twice).
 *  Every `dropped` row is Briefy's own and over, neither running nor finished: its CLI check (`route-proof.ts`), a
 *  spec's tester stepped aside (`room-spec.ts`), a line with nothing to change (`spec-expand.ts`), a browser chat's
 *  turn (`chat-browse-owner.ts`). The head is said as `#7 <its title>`: a phone or a chat app draws no titles and
 *  needs the id to `/tell` or `/kill` it by, and the chat says an id its title follows once (`work-title.ts echoed`). */
const runningLine = (o: FrontOptions): string => {
  const { rows: all, failed } = tasksOf(o);
  if (failed !== '') return failed;
  const rows = all.filter((r) => r.state !== 'dropped');
  const live = rows.filter((r) => !TERMINAL.has(r.state));
  const counts = [...new Set(live.map((r) => r.state))].map((state) => `${String(live.filter((r) => r.state === state).length)} ${state}`);
  const head = live.find((r) => r.state === 'running') ?? live[0];
  // A goal in play is running work (row 10): "nothing is running · 2 finished" was said while `g3` was `running`
  // and holding the machine awake, because only the task rows were counted.
  const goals = o.store.goals();
  const running = (goals.ok ? goals.value : []).filter((g) => !lifecycleState('goal', g.state) || g.state === 'running' || g.state === 'awaiting' || g.state === 'planning');
  const goalsSaid = running.length === 0 ? '' : ` · ${running.map((g) => `goal ${g.id} ${lifecycleState('goal', g.state) ? g.state : `unknown (${g.state})`}`).join(' · ')}`;
  // It ended "· /board lists them" long after pass 4 cut `/board` (2026-10-01). Nothing is named in its place: the
  // board is the sidebar, and a phone, a script or a direct message has none — the model, asked, reads the board.
  if (head === undefined) return `${rows.length === 0 ? 'Nothing is running · no tasks in this repo yet' : `Nothing is running · ${finishedSaid(rows)}`}${goalsSaid}`;
  return `${counts.join(' · ')}${goalsSaid} · #${head.id} ${titleOf(head.id, o.store) || 'planned work'}`;
};

/** **What was asked, not every step it took** (first-time walk, 2026-11-28: "12 finished" for three things asked): a
 *  task of its own and a piece of planned work count once each; their reviews, plans and fixes are said as the steps. */
export const finishedSaid = (rows: readonly Pick<TaskRow, 'goalId' | 'mode'>[]): string => {
  const asked = rows.filter((r) => r.goalId === null && r.mode !== 'review').length + new Set(rows.flatMap((r) => (r.goalId === null ? [] : [r.goalId]))).size;
  return asked === rows.length || asked === 0 ? `${String(rows.length)} finished` : `${String(asked)} finished (${String(rows.length)} tasks, counting their reviews and plans)`;
};

/** **What each waiting task waits on, by kind, and what lifts each** (E4): the line after `runningLine` in `/status`,
 *  read off the rows as the board reads them (`row-wait.ts`); none while nothing waits. */
const waitsText = (o: FrontOptions): readonly string[] => {
  const cards = cardsOf(o.asker.pending());
  const line = waitsSaid(tasksOf(o).rows.flatMap((r) => rowWait(r, cards) ?? []));
  return line === '' ? [] : [line];
};

/** Dollars only where a vendor reports them. On a plan login the price of a turn is not knowable, and inventing
 *  one would be the same lie as a fabricated headline number (§12). The day goes first, read where the spawn
 *  gate reads it (`spend.ts spentToday`), because this line sits beside the day's ceiling. */
export const costText = (o: Pick<FrontOptions, 'store'>, now: number = Date.now()): string => {
  const rows = o.store.usage({});
  if (!rows.ok) return rows.error.message;
  const priced = rows.value.reduce((n, r) => n + r.costUsd, 0);
  const tokens = rows.value.reduce((n, r) => n + r.input + r.output, 0);
  const unpriced = rows.value.filter((r) => r.costUsd === 0).length;
  const dollars = priced > 0 ? `$${priced.toFixed(USD_DECIMALS)} priced` : 'nothing priced';
  const plan = unpriced === 0 ? '' : ` · ${String(unpriced)} of ${String(rows.value.length)} turns ran where no price is known — a plan login, a local model, an endpoint of yours`;
  return `today (last 24 h): $${spentToday(o.store, now).toFixed(USD_DECIMALS)} priced · all time: ${dollars} · ${humanTokens(tokens)} tokens${cacheSaid(rows.value)} over ${plural(rows.value.length, 'turn')}${plan}`;
};

/** **The cache is most of the work, so it is said** (first-time walk, 2026-11-28): "23k tokens" stood for the new
 *  tokens in and out alone while one worker re-read 221k from its cache, so the line looked a hundred times too
 *  small. The cache's reads and writes ride beside it — and a turn whose cache was never reported says so, never 0. */
const cacheSaid = (rows: readonly Pick<UsageRow, 'cacheRead' | 'cacheWrite' | 'cacheKnown'>[]): string => {
  const cache = rows.reduce((n, r) => n + r.cacheRead + r.cacheWrite, 0);
  const unknown = rows.some((r) => r.cacheKnown === false);
  if (cache === 0 && !unknown) return '';
  return ` in and out, plus ${humanTokens(cache)} read from or written to the cache${unknown ? ' (some turns did not report theirs)' : ''},`;
};

/** **The day's usage, and the owner's baseline beside it** (the 2026-10-16 usage accounting): the tokens by kind
 *  and model, the tool calls and cache hits since `dayStart` — the day `costText`'s dollars are counted over, so
 *  the two lines reconcile — then, once a dated baseline is recorded, each comparison (with none, six "unavailable"
 *  lines in inside words ended `/status details`: developer drive, 2026-12-10). A ledger unread is its error, said. */
export const usageText = (o: Pick<FrontOptions, 'store'>, now: number = Date.now()): string => {
  const since = dayStart(now);
  const day = usageOf(o.store, { since });
  const lines = day.ok ? usageLines(day.value) : [day.error.message];
  return [`usage today (last 24 h): ${lines[0] ?? ''}`, ...lines.slice(1).map((l) => `  ${l}`), ...(OWNER_BASELINE === null ? [] : comparisonLines(OWNER_BASELINE, measuredSamples(o.store, since), 'last 24 h'))].join('\n');
};

/** What has been spent here, then the ceilings actually in force (2026-09-24 drive). It opened on a goal ceiling
 *  a developer asking what things cost had not asked about, and `/budget 10` answered "set for this repo" while
 *  nothing stored it: a goal's ceiling is set by a rule the floors enforce (P12), so it says that rule. The dollars
 *  are billed money and the tokens the line where nothing is billed (task row 75), so it says which is which — and
 *  the day's tokens hold only work that can bill a key (S115), so a plan's day is never told to raise a dollar rule. */
export const budgetText = (o: FrontOptions, said: string): string => {
  const { rows } = tasksOf(o);
  const spent = rows.reduce((n, r) => n + r.costUsd, 0);
  const { goalUsd, dayUsd, taskRequestTokens, goalRequestTokens } = o.fleet().view.limits;
  const asked = Number(said.replace(/^\$/u, ''));
  const raise = said === '' ? [] : [Number.isFinite(asked) && asked > 0 ? `To set the limit for planned work, say "spend up to $${asked.toFixed(USD_DECIMALS)} per planned work". It is kept as a rule, and your newest one counts.` : `"${said}" is not an amount`];
  return [
    `Spent in this repo: $${spent.toFixed(USD_DECIMALS)} over ${String(rows.length)} task${rows.length === 1 ? '' : 's'}`,
    `Limits: $${goalUsd.toFixed(USD_DECIMALS)} per planned work · $${dayUsd.toFixed(USD_DECIMALS)} a day of billed money (an API key or a plan's extra usage) · past either, work stops and asks · work billed to a key also stops at ${humanTokens(dayTokens(dayUsd))} tokens a day, which rises with the dollar limit · on a plan with nothing billed, only the request limit below applies`,
    // One request, one budget (the architecture plan; decisions 19 and 20): its line, by kind, and what happens at it.
    `Each request may spend ${humanTokens(taskRequestTokens)} weighted tokens, or ${humanTokens(goalRequestTokens)} for planned work. A request is a line you type and every task, review, fix and call it leads to. At the limit no new step starts, the work is kept, and you are asked whether to continue (full-auto stays paused). Change them in ~/.briefy/config.json: "limits": { "taskRequestTokens": n, "goalRequestTokens": n }`,
    ...raise,
  ].join('\n');
};

/** The fleet, and the six limits behind it (P14): how many workers run out of how many, and what the limits are. A
 *  limit silently lowered is one the owner misreads for weeks, so the ceiling note reads both numbers back, and a fleet
 *  pressed below its limit says what presses it: "0/1 running" over "6 workers at once" said nothing (2026-12-10). */
export const fleetText = (o: Pick<FrontOptions, 'fleet'>): string => {
  const f = o.fleet();
  const pressed = f.slowed === undefined || f.slowed === '' ? '' : ` · slowed: ${f.slowed}`;
  return [`fleet · ${fleetLine(f.wip)}${pressed}${f.quota === '' ? '' : ` · ${f.quota}`}`, ...limitLines(f.view)].join('\n');
};

/** The dial said in words, with where this repo's full-auto stands on the same line. Every route **the daemon**
 *  says the dial's words by is this one — `/mode`, `/status` and a question — so on none of them does a repo in
 *  shadow read as full-auto in force (R20 pass 6 review; R7). The client draws the bare word in places that do not
 *  come through here — the status bar's dial item and the new-task dialog's `runs on … · full-auto` — and those
 *  still say full-auto in shadow; they are the ui's to carry (R20 pass 6, second review, routed). */
export const modeText = (o: Pick<FrontOptions, 'tasks'>, choices = false): string => dialSaid(`Mode: ${o.tasks.profile()}${choices ? ` · ${PROFILES.join(' · ')}` : ''}`, o.tasks.shadow());

/** Where the chat and the tasks run, in the overview's few words (walk 3, 2026-11-28, the owner: "show only whats
 *  needed"): the long sentence with the pool's whole reason is `modelText`, kept for `/status details` and a question. */
const whereShort = (o: Pick<FrontOptions, 'tasks'>, front: Front): string => {
  const here = names(o.tasks.adapters());
  const not = here === '' ? o.tasks.notHere() : null;
  const tasks = not === null ? `Tasks: ${here === '' ? 'nothing ready here' : here}` : not.why === NOT_A_REPO ? `Tasks: ${FIRST_TASK}` : `Tasks: ${not.why}`;
  return `Chat: ${chatName(front)} · ${tasks}`;
};

/** The day's usage in one phrase (walk 3: the overview's spend row ran to three rows of all-time totals and turns
 *  priced nowhere): the tokens, the cache beside them as `cacheSaid` keeps it honest, the billed dollars where any. */
const todayShort = (o: Pick<FrontOptions, 'store'>, now: number = Date.now()): string => {
  const rows = o.store.usage({ since: dayStart(now) });
  if (!rows.ok) return rows.error.message;
  const tokens = rows.value.reduce((n, r) => n + r.input + r.output, 0);
  const cache = rows.value.reduce((n, r) => n + r.cacheRead + r.cacheWrite, 0);
  const billed = spentToday(o.store, now);
  const used = rows.value.length === 0 ? 'nothing used yet' : `${humanTokens(tokens)} tokens${cache === 0 ? '' : ` + ${humanTokens(cache)} cache`}${billed > 0 ? ` · $${billed.toFixed(USD_DECIMALS)} billed` : ''}`;
  return `Today: ${used} · /status details for more`;
};

/** **The overview is what this user needs now, in at most four rows** (walk 3, 2026-11-28, the owner, marked
 *  important: "no user wants to see or read such big history"): what runs, where the chat and the tasks run, the dial,
 *  the day's usage. A wait or a plan's quota rides in only while there is one. Every longer reading — the all-time
 *  ledger, the cache counts, the turns no price is known for, the fleet and its limits — is `/status details`. */
export const statusText = (o: FrontOptions, front: Front, view = ''): string => {
  if (view !== '' && view !== 'details') return `unknown status view: ${view} — use /status or /status details`;
  if (view === 'details') return [modelText(o, front), modeText(o, true), fleetText(o), costText(o), usageText(o), runningLine(o), ...waitsText(o)].join('\n');
  const quota = o.fleet().quota;
  return [runningLine(o), ...waitsText(o), ...readyText(o), ...(quota === '' ? [] : [quota]), whereShort(o, front), modeText(o), todayShort(o)].join('\n');
};

/** **Work done and waiting on your merge, in one row** (walk 7, 2026-11-29: `/status` said `1 running` while #24 and #25
 *  stood done and ready to land): a task of its own that has something to merge; a goal's tasks land with their goal. */
const NOTHING_TO_MERGE: ReadonlySet<string> = new Set(['investigate', 'review', 'plan']);
const readyText = (o: FrontOptions): readonly string[] => {
  const ready = tasksOf(o).rows.filter((r) => r.state === 'done' && r.goalId === null && r.dismissedAt === 0 && !NOTHING_TO_MERGE.has(r.mode)).map((r) => `#${r.id}`);
  const goals = o.store.goals();
  const done = (goals.ok ? goals.value : []).filter((g) => g.state === 'done').map((g) => g.id);
  const all = [...ready, ...done];
  const first = all[0];
  return first === undefined ? [] : [`Ready to merge: ${all.join(', ')} · /merge ${first.replace(/^#/u, '')}`];
};

/** **A line is answered from Briefy's own state only when it can mean nothing else** (2026-10-01). The filter
 *  used to want a question word and a topic word, and on any line of six words or fewer not even an address:
 *  offline, 20 of 23 ordinary questions about a repo came back as a canned line — "what branch am I on?" as
 *  "nothing is running", "what mode does vim start in?" as the dial, "what's the model field in package.json?"
 *  as the model answering you. Every topic word means one thing about Briefy and another about a repo (`model`,
 *  `mode`, `running`, `status`, `cost`), so no word decides it. A line is canned when its **whole shape** is one
 *  of the few below — said to Briefy ("you", "your", "briefy"; "we" and "our" only for what we spent), asking one
 *  of four things, naming nothing else — or is one of the whole-line status phrases. Everything else reaches the
 *  model, which is handed the same state at every turn (`front-state.ts`): a miss costs a model turn, a wrong
 *  canned line costs the answer. Selective on purpose — abstain when unsure; `front-self.test.ts` is the corpus. */
const LEAD = /^(?:(?:hey|hi|ok|okay|so|and|btw|briefy)\b[,:!]?\s*)+/u;
/** What a line is said with behind it, longest first so "right now" is never read as "now". Taken off from the end
 *  by hand, not by a regex: a pattern ending in `[\s?!.]*$` is searched from every position, and a long run of `?`
 *  makes that quadratic (the lint ratchet caught it). */
const TAIL_WORDS: readonly string[] = ['at the moment', 'right now', 'currently', 'briefy', 'now'];
const END_MARKS = ' ?!.';
const SEPARATORS = ' ,';

/** `s` without the characters of `marks` at its end. */
const trimmedEnd = (s: string, marks: string): string => {
  let end = s.length;
  while (end > 0 && marks.includes(s[end - 1] ?? '')) end -= 1;
  return s.slice(0, end);
};

/** The line without its tail: the marks at the very end, then each tail word with the separator before it. */
const untailed = (line: string): string => {
  let s = trimmedEnd(line, END_MARKS);
  for (;;) {
    const word = TAIL_WORDS.find((w) => s.length > w.length && s.endsWith(w) && SEPARATORS.includes(s[s.length - w.length - 1] ?? ''));
    if (word === undefined) return s;
    s = trimmedEnd(s.slice(0, -word.length), SEPARATORS);
  }
};

/** The line without what it is said with: case, a curly apostrophe, a greeting or the name in front, the name,
 *  "now" and the question mark behind. Nothing it asks is taken off. */
const bare = (input: string): string => untailed(input.trim().toLowerCase().replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ').replace(LEAD, ''));

/** Which model answers: "what model are you on", "which model is answering me", "what's your model". */
const ASKS_MODEL: readonly RegExp[] = [
  /^(?:what|which) (?:model|llm) (?:are you|is briefy)(?: (?:on|using|running|running on|based on))?$/u,
  /^(?:what|which) (?:model|llm) (?:do you|does briefy) (?:use|run on)$/u,
  /^(?:what|which) (?:model|llm) (?:is (?:answering|replying to|talking to) me|am i (?:talking|speaking|chatting) (?:to|with))$/u,
  /^(?:what's|whats|what is) your (?:current )?(?:model|llm)$/u,
  /^what are you running on$/u,
];

/** The dial: "what mode are you in", "what are your permissions", "are you in plan mode" — the four names spelled
 *  as the dial spells them, a space allowed for the hyphen. */
const DIALS = PROFILES.map((p) => p.replace('-', '[- ]')).join('|');
const ASKS_MODE: readonly RegExp[] = [
  /^(?:what|which) (?:mode|dial) (?:are you|is briefy)(?: (?:in|on|set to|using))?$/u,
  /^(?:what's|whats|what is) your (?:current )?(?:mode|dial|permission mode)(?: set to)?$/u,
  /^what are your permissions(?: set to)?$/u,
  new RegExp(`^are you (?:in )?(?:${DIALS})(?: mode)?$`, 'u'),
];

/** What has been spent, the one thing "we" may ask: the line is the whole ledger, so a day, a task or a vendor
 *  named in it ("…on hosting this month") is a question the line does not answer — and "our bill" or "our cost"
 *  is as often the cloud's as Briefy's. */
const ASKS_SPENT: readonly RegExp[] = [
  /^how much (?:money )?(?:have|has|did) (?:you|we|briefy) (?:spent|spend|cost)(?: (?:me|us))?(?: so far| in total)?$/u,
  /^how much (?:are|is) (?:you|we|briefy) (?:spending|costing)(?: (?:me|us))?$/u,
  /^what (?:have|did) (?:you|we) spen[dt](?: so far| in total)?$/u,
  /^(?:what's|whats|what is) (?:your (?:total )?(?:spend|spending|cost|bill)|our (?:total )?spend(?:ing)?)(?: so far)?$/u,
  /^how many tokens (?:have|did) (?:you|we) (?:used|use|burned|spent)(?: so far| in total)?$/u,
];

/** What is running: the whole-line phrases — "status", "what's running", "anything running?", "what's going on?"
 *  — and what Briefy is doing, asked of Briefy. "what's running on this machine" names a machine and is not one. */
const ASKS_RUNNING: readonly RegExp[] = [
  /^(?:status|(?:is (?:there )?)?anything running|(?:what's|whats|what is) (?:running|going on))$/u,
  /^(?:what are you|(?:what's|whats|what is) briefy) (?:doing|working on)$/u,
  /^(?:what's|whats|what is) your status$/u,
  /^are you busy$/u,
];

/** The one line a question about Briefy's own state is worth (§27 P8), by the command it resolved to. A question
 *  is not a request for a report: "what model are you on" used to come back as the `/model` block, and "what is
 *  running" as the whole of `/status` — the model line, the dial line, the spend line and every row of the board.
 *  The commands themselves are unchanged: typed, they are the long form, and that is what typing them asks for. */
/** One line for a question about Briefy's own work: what is running, **and what it has cost**. `/cost` folded
 *  into `/status` when it was cut (pass 4 §1), so a question about money and a question about the work are now
 *  the same question with the same answer — they used to be two commands. Without the spend here, "how much
 *  have we spent" came back "nothing is running", which answers a question nobody asked (found by re-running
 *  the filter's own cases after the cut). */
const statusLine = (o: FrontOptions): string => `${runningLine(o)} · ${costText(o)}`;

const SELF_LINE = {
  '/model': (o: FrontOptions, front: Front) => modelText(o, front),
  '/mode': (o: FrontOptions) => modeText(o),
  // **`/cost` and `/board` are no longer targets** (pass 4 §1): both were cut, and both folded into `/status` —
  // the spend into its line and onto the action bar, the board into the sidebar. So a question about money and
  // a question about what is running are the same question here, answered by the one command that still exists.
  // A target with no command is how `selfCommand` would route a sentence to a handler that is not there (R7).
  '/status': (o: FrontOptions) => statusLine(o),
} as const;

/** The commands a question may resolve to. Typed this way so the table above is **total**: a filter that routed
 *  a question to a command with no line here would send it to a model instead, which is the whole bug (M16 16.0). */
type SelfCommand = keyof typeof SELF_LINE;

/** What a question about Briefy's own state is answered with — `null` when the line is not one. */
export const selfAnswer = (o: FrontOptions, front: Front, input: string): string | null => {
  const said = selfCommand(input);
  return said === null ? null : SELF_LINE[said](o, front);
};

/** Each shape and the command whose one line answers it. */
const SHAPES: readonly (readonly [readonly RegExp[], SelfCommand])[] = [
  [ASKS_MODEL, '/model'],
  [ASKS_MODE, '/mode'],
  [ASKS_SPENT, '/status'],
  [ASKS_RUNNING, '/status'],
];

export const selfCommand = (input: string): SelfCommand | null => {
  const line = bare(input);
  return SHAPES.find(([shapes]) => shapes.some((s) => s.test(line)))?.[1] ?? null;
};

