// Briefy's own state, said: which model answers, what the dial is set to, what this repo has spent, what is running and
// what is on the board, as `/status`, `/model`, `/budget` and `/fleet` say it.
import { TERMINAL } from './landing.js';
import { plural } from '../core/words.js';
import { ownShare, ownShareEver } from '../core/own-calls.js';
import { fleetLine, limitLines } from '../core/limits.js';
import { PROFILES } from './modes.js';
import { dialSaid } from './shadow.js';
import { humanTokens } from '../core/front-format.js';
import { goalRows, type TaskRow, type UsageRow } from '../memory/store.js';
import { endpointsNow } from '../providers/auth.js';
import { keysFromSaid, paidByKey, type CliLogin } from '../providers/keys.js';
import { rowsCalled, severalCalled } from '../providers/front.js';
import { costUsd, PER_MILLION } from '../providers/models.js';
import { ROLE_LABEL } from '../core/roles.js';
import { modelSaid, roleRunsSaid, type RoleRow } from './roles.js';
import { frontAllowance, workerFaces } from '../providers/index.js';
import { dayStart, dayTokens, spentToday, usageOf, USD_DECIMALS } from './spend.js';
import { NOT_A_REPO } from './booted.js';
import { usageLines } from './spend-usage.js';
import type { Front, FrontOptions } from './front.js';
import { waitsSaid } from '../core/wait.js';
import { cardsOf, rowWait } from './row-wait.js';
import { lifecycleState } from '../core/lifecycle.js';
import { titleOf } from '../ui/work-title.js'; import { cliRowOf } from '../ui/screens/model-words.js'; import { noMergeToOffer } from '../core/board-row.js';
import { keepSetting } from '../core/config.js';
import { planWindowLines } from '../ui/usage-readings.js';
import { EVERY } from '../core/setting.js';
import { err, ok, type Result } from '../core/result.js';


/** Every line below reads the same rows the same way, and a store that cannot answer says so in its own words. */
const tasksOf = (o: FrontOptions): { readonly rows: readonly TaskRow[]; readonly failed: string } => {
  const rows = o.store.tasks();
  return rows.ok ? { rows: rows.value, failed: '' } : { rows: [], failed: rows.error.message };
};

/** Which model is answering, and which models a task could run on: asked constantly, and the prefix never said
 *  it, so the question went to the model and it guessed (§13, complaint 9). One line, because the question was
 *  one question (§27 P8) — it used to answer in two, with half of the second one spent saying "in this repo". */
const modelText = (o: Pick<FrontOptions, 'tasks'>, front: Front): string => `chat: ${chatName(front)} · tasks run on: ${workersSaid(o.tasks)}`;

/** The workers a task here runs on — or, where none can start here yet, the ones that will and the pool's own reason
 *  (walk 2, 2026-11-28: "nothing ready here" in a folder not yet a repo, though its first task then ran). */
const names = (ids: readonly string[]): string => [...new Set(ids.map(agentName))].join(' · ');
/** **A folder not yet a repo is made one by its first task's own card** (`offer-init.ts`). The Reel rehearsal,
 *  2026-11-29: read "/init offers to make it one" at the head of every turn, the chat told a new user to type `/init`
 *  instead of handing their Reel over, and the work waited on a command they had never heard of. */
const FIRST_TASK = 'not a git repo yet — your first task makes it one';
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

/** What a turn on a row costs (D18), paid as its CLI's sign-in says where it runs on one (`paidByKey`, as the side panel
 *  reads it): the price per million tokens in and out, or `?` where nothing here knows it. Never a guess. */
const costOf = (c: ReturnType<Front['list']>[number], login: CliLogin | undefined): string => {
  if (c.quota === 'local') return 'cost: $0 · on this machine';
  const input = costUsd(c.model, { input: PER_MILLION, output: 0, cacheRead: 0 }), output = costUsd(c.model, { input: 0, output: PER_MILLION, cacheRead: 0 });
  if (paidByKey({ quota: c.quota, login })) return `cost: ${c.priced && input !== null && output !== null ? `$${String(input)} in · $${String(output)} out per MTok` : '?'}${c.quota === 'api' ? '' : ' · on your API key'}`;
  return login === undefined || login.billing === 'plan' ? 'cost: plan · $0 inside the login\'s window' : 'cost: ? · its sign-in does not say how it pays';
};

/** One role's row: what answers it at each size and why, in the words `/model` says it in (`roles.ts roleRunsSaid`). */
const roleLine = (front: Front, r: RoleRow, rows: readonly RoleRow[]): string =>
  r.role === 'front' ? `${ROLE_LABEL.front}: ${chatName(front)} — /use changes it` : roleRunsSaid(r, rows);

/** One role's row with when it runs: the reviewer by `/review` —
 *  and Briefy's own row says it plans: workers and code rules do the supervisor's work, so it has no row. */
const rowOf = (o: FrontOptions, front: Front, r: RoleRow, at: { readonly rows: readonly RoleRow[] }): string => {
  const label = ROLE_LABEL[r.role];
  if (r.role === 'reviewer' && o.tasks.reviewMode() === 'off') return `${label}: off · /review on turns it on`;
  return r.role === 'front' ? `${roleLine(front, r, at.rows)} · plans each task too` : roleLine(front, r, at.rows);
};

/** `/models` (D18: "says which and why"): each shown role's row — what answers it, by which rule, why, and when it
 *  runs — then every model this machine has, the picker's own list with the live one ticked and what a turn on each
 *  costs, and the endpoints of the developer's own that some of them come from. The long form of `/model`'s line. */
export const modelsText = async (o: FrontOptions, front: Front): Promise<string> => {
  const all = o.tasks.roles();
  const roles = all.filter((r) => r.role !== 'supervisor').map((r) => rowOf(o, front, r, { rows: all }));
  const endpoints = [...keysFromSaid(), ...endpointsNow().map((e) => `endpoint ${e.name} · ${e.url}`)];
  const logins = await front.loginStatus(), rows = front.list().map((c) => `${c.selected ? '✔' : ' '} ${c.mark} ${c.id} · ${costOf(c, logins[c.id] ?? logins[cliRowOf(c.id)])}`);
  const none = rows.length === 0 ? ['nothing to run on: no key, no plan login, no local model, no endpoint — `briefy doctor` says what it can see'] : [];
  return [...roles, ...endpoints, ...rows, ...none, '/use <id> changes Briefy’s model · /role <role> <id> chooses for one role · /model add <name> <url> [KEY_ENV] names an endpoint of yours'].join('\n');
};

/** A word that names no role, read as `/use` reads it, so what this says to type is what `/use` takes. */
const noRole = (front: Front, asked: string): string => {
  const rows = rowsCalled(front.list(), asked);
  if (rows.length > 1) return severalCalled(asked, rows, undefined, front.logins());
  return rows.length === 1 ? `/model only shows what answers · /use ${asked} changes the chat’s model` : `“${asked}” is not a model in the list · /models lists them · /model worker, /model reviewer or /model chat shows one role`;
};

/** `/model` says the chat, the worker and the reviewer, one row each; `/model worker` the worker alone. */
export const modelRowsText = (o: { readonly tasks: Pick<FrontOptions['tasks'], 'roles'> }, front: Front, asked = ''): string => {
  const rows = o.tasks.roles();
  const chat = asked === '' || asked === 'chat' || asked === ROLE_LABEL.front || asked === 'front' ? [`chat: ${chatName(front)} — /use changes it`] : [];
  const roles = rows.filter((r) => r.role !== 'front' && (asked === '' ? r.role === 'worker' || r.role === 'reviewer' : r.role === asked));
  const said = [...chat, ...roles.map((r) => roleLine(front, r, rows))];
  return said.length > 0 ? said.join('\n') : noRole(front, asked);
};

/** What is running, in one line: a question about the work is not a request for the board — and, since pass 4
 *  cut `/board`, what `/status` ends on too. The board's listing is the **sidebar** now; this is the sentence.
 *
 *  **What you asked, never a row Briefy stepped aside** (the fifth walk, 2026-11-29: `/status` opened "1 dropped · Check
 *  that Briefy’s controls work on this version of the CLI", Briefy's own check of a CLI version, its title said twice).
 *  Every `dropped` row is Briefy's own and over, neither running nor finished: its CLI check (`route-proof.ts`), a line with nothing to change (`spec-expand.ts`), a browser chat's
 *  turn (`chat-browse-owner.ts`). The head is said as `#7 <its title>`: a phone or a chat app draws no titles and
 *  needs the id to `/tell` or `/kill` it by, and the chat says an id its title follows once (`work-title.ts echoed`). */
const runningLine = (o: FrontOptions): string => {
  const { rows: all, failed } = tasksOf(o);
  if (failed !== '') return failed;
  const rows = all.filter((r) => r.state !== 'dropped');
  const live = rows.filter((r) => !TERMINAL.has(r.state));
  const counts = [...new Set(live.map((r) => r.state))].map((state) => `${String(live.filter((r) => r.state === state).length)} ${state}`);
  const head = live.find((r) => r.state === 'running') ?? live[0];
  // A goal in play is running work, as much as a task row is: it holds the machine awake.
  const running = goalRows(o.store).filter((g) => !lifecycleState('goal', g.state) || g.state === 'running' || g.state === 'awaiting' || g.state === 'planning');
  const goalsSaid = running.length === 0 ? '' : ` · ${running.map((g) => `goal ${g.id} ${lifecycleState('goal', g.state) ? g.state : `unknown (${g.state})`}`).join(' · ')}`;
  // No board is named: it is the sidebar, and a phone, a script or a direct message has none.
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
  const unpriced = rows.value.filter((r) => r.costUsd === 0).length, own = ownShareEver(rows.value.length, o.store.ownUsage({}));
  const dollars = priced > 0 ? `$${priced.toFixed(USD_DECIMALS)} priced` : 'nothing priced';
  const plan = unpriced === 0 ? '' : ` · ${String(unpriced)} of ${String(rows.value.length)} turns ran where no price is known — a plan login, a local model, an endpoint of yours`;
  return `last 24 hours: $${spentToday(o.store, now).toFixed(USD_DECIMALS)} priced · all time: ${dollars} · ${humanTokens(tokens)} tokens${cacheSaid(rows.value)} over ${plural(rows.value.length, 'turn')}${own === '' ? '' : `, ${own}`}${plan}`;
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

/** **The day's usage**: the tokens by kind and model, the tool calls and cache hits since `dayStart` — the day `costText`'s
 *  dollars are counted over, so the two lines reconcile. A ledger unread is its error, said. */
export const usageText = (o: Pick<FrontOptions, 'store'>, now: number = Date.now()): string => {
  const since = dayStart(now);
  const day = usageOf(o.store, { since }), rows = o.store.usage({ since }), own = rows.ok ? ownShare(rows.value.length, o.store.ownUsage({ since })) : '';
  const lines = [...(day.ok ? usageLines(day.value) : [day.error.message]), ...(own === '' ? [] : [`of these turns, ${own}`])];
  return [`usage, last 24 hours: ${lines[0] ?? ''}`, ...lines.slice(1).map((l) => `  ${l}`)].join('\n');
};

/** `/budget [day] [usd]`: a ceiling kept as a setting for every project (`core/setting.ts`) — planned work's, or with
 *  `day` the day's — then what has been spent here and the ceilings in force. The dollars are billed money and the
 *  tokens the line where nothing is billed (task row 75), so it says which is which. */
export const budgetSaid = async (o: FrontOptions, rest: readonly string[]): Promise<Result<string, string>> => {
  const day = rest[0] === 'day';
  const said = (day ? rest[1] : rest[0]) ?? '';
  if (said !== '') {
    const usd = Number(said.replace(/^\$/u, ''));
    if (!Number.isFinite(usd) || usd <= 0) return err(`"${said}" is not an amount`);
    const kept = await keepSetting(EVERY, day ? { dayUsd: usd } : { goalUsd: usd });
    if (!kept.ok) return err(kept.error);
  }
  const { rows } = tasksOf(o);
  const spent = rows.reduce((n, r) => n + r.costUsd, 0);
  const { goalUsd, dayUsd } = o.fleet().view.limits;
  return ok([
    `Spent in this repo: $${spent.toFixed(USD_DECIMALS)} over ${String(rows.length)} task${rows.length === 1 ? '' : 's'}`,
    `Limits: $${goalUsd.toFixed(USD_DECIMALS)} per planned work · $${dayUsd.toFixed(USD_DECIMALS)} a day of billed money (an API key or a plan's extra usage) · past either, work stops and asks · work billed to a key also stops at ${humanTokens(dayTokens(dayUsd))} tokens a day, which rises with the dollar limit · on a plan with nothing billed, nothing stops for what it used`,
    '/budget <usd> sets the limit for planned work, /budget day <usd> the day’s',
  ].join('\n'));
};

/** The fleet, and the six limits behind it: how many workers run out of how many, and what the limits are. A
 *  limit silently lowered is one the user misreads for weeks, so the ceiling note reads both numbers back, and a fleet
 *  pressed below its limit says what presses it: "0/1 running" over "6 workers at once" says nothing. */
export const fleetText = (o: Pick<FrontOptions, 'fleet'>): string => {
  const f = o.fleet();
  const pressed = f.slowed === undefined || f.slowed === '' ? '' : ` · slowed: ${f.slowed}`;
  return [`fleet · ${fleetLine(f.wip)}${pressed}${f.quota === '' ? '' : ` · ${f.quota}`}`, `reviews · ${fleetLine(f.reviews)}`, ...limitLines(f.view)].join('\n');
};

/** The dial said in words, with where this repo's full-auto stands on the same line. Every route **the daemon**
 *  says the dial's words by is this one — `/mode`, `/status` and a question — so on none of them does a repo in
 *  shadow read as full-auto in force (R20 pass 6 review; R7). The client draws the bare word in places that do not
 *  come through here — the status bar's dial item and the new-task dialog's `runs on … · full-auto` — and those
 *  still say full-auto in shadow; they are the ui's to carry (R20 pass 6, second review, routed). */
export const modeText = (o: Pick<FrontOptions, 'tasks'>, choices = false): string => dialSaid(`Mode: ${o.tasks.profile()}${choices ? ` · ${PROFILES.join(' · ')}` : ''}`, o.tasks.shadow());

/** Where the chat and the tasks run, by the model each really runs on; `modelText` has the long form. */
const whereShort = (o: Pick<FrontOptions, 'tasks'>, front: Front): string => {
  const here = names(o.tasks.adapters());
  const not = here === '' ? o.tasks.notHere() : null;
  const worker = o.tasks.roles().find((r) => r.role === 'worker');
  const runs = worker === undefined || worker.model === '' ? here : modelSaid(worker);
  const tasks = not === null ? `Tasks: ${here === '' ? 'nothing ready here' : runs}` : not.why === NOT_A_REPO ? `Tasks: ${FIRST_TASK}` : `Tasks: ${not.why}`;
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
  return `Last 24 hours: ${used} · /status details for more`;
};

/** The overview in a few rows — what runs or waits, where chat and tasks run, the dial, today; `/status details` has the rest. */
export const statusText = (o: FrontOptions, front: Front, view = ''): string => {
  if (view !== '' && view !== 'details') return `unknown status view: ${view} — use /status or /status details`;
  // The plan's windows only at the user's own terminal: no other door says the plan's share.
  if (view === 'details') return [modelText(o, front), modeText(o, true), fleetText(o), ...(o.setHere === true ? planWindowLines(front.list(), frontAllowance, Date.now()) : []), costText(o), usageText(o), runningLine(o), ...waitsText(o)].join('\n');
  const quota = o.fleet().quota;
  return [runningLine(o), ...chatWaitsText(o, front), ...waitsText(o), ...readyText(o), ...(quota === '' ? [] : [quota]), whereShort(o, front), modeText(o), todayShort(o)].join('\n');
};

/** The chat's own open card, and the lines waiting behind the turn it holds. */
const chatWaitsText = (o: FrontOptions, front: Front): readonly string[] => {
  const card = o.asker.here().find((q) => q.taskId === undefined);
  const n = front.waiting().length;
  const lines = n === 1 ? '1 line waits' : `${String(n)} lines wait`;
  if (card !== undefined) return [`Waiting on your card: ${card.text.split('\n')[0] ?? ''}${n === 0 ? '' : ` · ${lines} behind it`}`];
  return n === 0 ? [] : [`${lines} for the chat's turn`];
};

/** **Work done and waiting on your merge, in one row** (walk 7, 2026-11-29: `/status` said `1 running` while #24 and #25
 *  stood done and ready to land): a task of its own that has something to merge; a goal's tasks land with their goal. */
const readyText = (o: FrontOptions): readonly string[] => {
  const ready = tasksOf(o).rows.filter((r) => r.state === 'done' && r.goalId === null && r.dismissedAt === 0 && r.mode !== 'plan' && !noMergeToOffer(r)).map((r) => `#${r.id}`);
  const done = goalRows(o.store).filter((g) => g.state === 'done').map((g) => g.id);
  const all = [...ready, ...done];
  const first = all[0];
  return first === undefined ? [] : [`Ready to merge: ${all.join(', ')} · /merge ${first.replace(/^#/u, '')}`];
};

