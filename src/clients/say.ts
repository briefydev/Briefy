// `briefy say "<line>" [--wait] [--timeout <s>] [--request-id <id>] [--json]`, or `briefy say --request-id <id>` (T26): one line to the front from a shell, and the answer
// back — one more client of the front over the daemon socket, as Telegram and the panel are (front is the only
// channel). The line is what a person would type in the room: a chat line, a slash command, a task. `--wait` blocks
// until the task the line filed ends and says its branch and sha — the one wait `briefy mcp` waits with too
// (`wait.ts`). A card on the way is answered right here when a person is at the terminal (`say-card.ts`); anywhere
// else it is printed with where the person answers it, and the verb exits 1. `--json` is the machine shape, for
// another coding agent's skill (`skills/`): {text, task, status, branch, sha} — `tasks` too, where the line set several going, each waited on — and a card's {options, question, kind}.
// Exit 0 done or answered · 1 failed, or a card · 2 usage · 69 the daemon cannot be reached · 75 paused, and
// `/resume` carries it on · 124 `--timeout` ran out · 130 ^C at a card. The daemon is started when none is, as
// `briefy` does.
import { WAIT } from '../core/budgets.js';
import { isGoalId, workLabel } from '../core/goal.js';
import { randomUUID } from 'node:crypto';
import { err, ok, type Result } from '../core/result.js';
import { resumeLift } from '../core/words.js';
import { attachFolder } from '../engine/attach.js';
import { holderOf, type Holder } from '../engine/reconnect.js';
import type { TermIo } from '../engine/terminal.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { goingOf, runTurn, type Going } from '../ui/turn-wire.js';
import { USAGE_EXIT } from '../verbs.js';
import { statusResult } from '../core/rpc.js';
import { atCard, bareAnswer } from './say-answer.js';
import { askedAbout, REQUEST_EXIT, requestWords } from './say-request.js';
import { cardElsewhere } from './say-card.js';
import { saysProgress } from './say-progress.js';
import { openAgain, sayJson, waitOn, type Said, type WaitBudget, type WaitOn } from './wait.js';
import { forWord, type Unknown } from '../core/schema.js';

export type SayArgs = {
  readonly line: string;
  readonly wait: boolean;
  readonly json: boolean;
  /** `--timeout`: the longest the wait on the task may take, in ms. It implies `--wait`; 0 looks once. */
  readonly timeoutMs?: number;
  /** `--task`: the line is a task, filed at once as the composer's `+` files one — never read as chat, never put to a
   *  model, whatever its words (front-door E1: "Finish task #1911…" was read as chat and dug at for 26 min). */
  readonly task?: true;
  /** `--request-id`: the caller's own name for the line. A script that lost the answer sends the line again under the
   *  same name and hears the first answer — the line is never run twice (`harness/turn-join.ts`, front-door E1). */
  readonly requestId?: string;
};
const SAY_USAGE = 'usage: briefy say "<line>" [--task] [--wait] [--timeout <seconds>] [--request-id <id>] [--json] — a line to the front; --task files it as a task at once, never read as chat; --wait blocks until the task it filed ends and prints its branch and sha (a card on the way: answered here at a terminal, else printed, exit 1); --timeout bounds the wait (exit 124); --request-id names the line, so a retry under it is answered once, never filed twice — and with no line, says what became of the line sent under it (exit 0 answered, 75 still being answered, 1 refused or cut); --json is the machine shape';

const TIMEOUT = '--timeout';
const REQUEST_ID = '--request-id';
const MS_PER_SECOND = 1000;

/** A flag's word — `--timeout 30` or `--timeout=30` — and the words left once both are taken out; null where it is absent. */
const flagOf = (args: readonly string[], flag: string): { readonly word: string; readonly rest: readonly string[] } | null => {
  const at = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
  if (at < 0) return null;
  const joined = (args[at] ?? '').startsWith(`${flag}=`);
  const word = joined ? (args[at] ?? '').slice(flag.length + 1) : (args[at + 1] ?? '');
  return { word, rest: args.filter((_, i) => i !== at && (joined || i !== at + 1)) };
};

/** `--timeout 30`, `--timeout=30` or `--timeout 0.5`, in seconds — and the words left once it is taken out. */
const timeoutOf = (args: readonly string[]): Result<{ readonly ms: number | null; readonly rest: readonly string[] }, string> => {
  const flag = flagOf(args, TIMEOUT);
  if (flag === null) return ok({ ms: null, rest: args });
  const seconds = Number(flag.word);
  if (flag.word === '' || !Number.isFinite(seconds) || seconds < 0) return err(`${SAY_USAGE}\n--timeout takes a number of seconds: ${flag.word === '' ? 'none was given' : flag.word}`);
  return ok({ ms: Math.round(seconds * MS_PER_SECOND), rest: flag.rest });
};

/** `--request-id <id>`: a word of its own, never a flag nor nothing. */
const requestOf = (args: readonly string[]): Result<{ readonly id: string | null; readonly rest: readonly string[] }, string> => {
  const flag = flagOf(args, REQUEST_ID);
  if (flag === null) return ok({ id: null, rest: args });
  if (flag.word === '' || flag.word.startsWith('--')) return err(`${SAY_USAGE}\n--request-id takes a name for the line: none was given`);
  return ok({ id: flag.word, rest: flag.rest });
};

/** The flags, then the line: the words that are not flags, joined — `briefy say fix the login bug` works too. */
export const parseSay = (args: readonly string[]): Result<SayArgs, string> => {
  const named = requestOf(args);
  if (!named.ok) return named;
  const timed = timeoutOf(named.value.rest);
  if (!timed.ok) return timed;
  const { ms, rest } = timed.value;
  const stray = rest.find((a) => a.startsWith('--') && a !== '--wait' && a !== '--json' && a !== '--task');
  if (stray !== undefined) return err(`${SAY_USAGE}\nno such flag: ${stray}`);
  const line = rest.filter((a) => !a.startsWith('--')).join(' ').trim();
  const id = named.value.id;
  // A request id and no line asks what became of the line sent under it (`say-request.ts`).
  if (line === '' && id === null) return err(SAY_USAGE);
  return ok({ line, wait: ms !== null || rest.includes('--wait'), json: rest.includes('--json'), ...(ms === null ? {} : { timeoutMs: ms }), ...(rest.includes('--task') ? { task: true as const } : {}), ...(id === null ? {} : { requestId: id }) });
};

type Deps = {
  readonly connect: () => Promise<Result<Client, string>>;
  readonly cwd: string;
  readonly out: (line: string) => void;
  readonly fail: (line: string) => void;
  /** The terminal a person is at: present only where stdin and stdout are both one. A card is answered there. */
  readonly tty?: TermIo;
  readonly budget?: WaitBudget;
};

/** sysexits' EX_UNAVAILABLE: the daemon could not be reached — to begin with, or again after it went. */
const UNREACHABLE_EXIT = 69;
/** sysexits' EX_TEMPFAIL: the task was interrupted — paused, and `/resume` carries it on. */
const PAUSED_EXIT = 75;
/** GNU `timeout`'s own: `--timeout` ran out with the task still going. */
const TIMEOUT_EXIT = 124;
/** 128 + SIGINT, the shell's code for ^C: the say left the card it was drawing, and the card stays open. */
const INTERRUPTED_EXIT = 130;
const FAILED_EXIT = 1;

/** A call that failed, by whether the daemon is still there. */
const failedExit = (error: string): number => (error.startsWith(DISCONNECTED) ? UNREACHABLE_EXIT : FAILED_EXIT);

/** **A failure in the shape asked for** (outside test, 2026-12-11): under `--json` a line no model could answer said
 *  plain words on stderr and nothing on stdout, so a program read no answer at all. The words still go to stderr. */
const failedSaid = (d: Pick<Deps, 'out' | 'fail'>, a: Pick<SayArgs, 'json'>, error: string, exit: number = failedExit(error)): number => {
  d.fail(error);
  if (a.json) d.out(JSON.stringify(sayJson({ text: error, task: null, status: exit === UNREACHABLE_EXIT ? 'unreachable' : 'failed', branch: '', sha: '', card: null })));
  return exit;
};

/** **A card the line's own turn stops on ends the say** (outside test, 2026-12-11): the first line in a new folder asked
 *  which CLI chats, and `say` sat on that card with no word and no end. A card of this repo's chat — one no task or goal
 *  holds — is said with where it is answered, and stays open in briefy; the turn goes on there once it is. */
type Card = { readonly questionId: string; readonly text: string; readonly options: readonly string[]; readonly kind?: 'permission' | 'question' | 'plan' | Unknown | undefined; readonly here?: true | undefined; readonly taskId?: string | undefined; readonly goalId?: string | undefined; readonly repo?: string | undefined };
const chatCard = (q: Card, repo: string): Said | null => q.taskId !== undefined || q.goalId !== undefined || q.repo !== repo ? null :
  { text: q.text, task: null, status: 'asked', branch: '', sha: '', card: { questionId: q.questionId, text: q.text, options: [...q.options], ...(q.kind === undefined ? {} : { kind: q.kind }), ...(q.here === true ? { here: true } : {}) } };
type Turn = Awaited<ReturnType<typeof runTurn>>;
type Sent = { readonly repo: string; /** The name the line went out under: what the daemon keeps it by. */ readonly ref: string; /** `--task`: filed at once, behind no line — only a card asked after it went can be its own. */ readonly task: boolean };

/** **A card never unsays a line that was sent**: the say ended on any card of the chat's with no task named, though the
 *  daemon had taken the line and went on to file its task. What became of the line is read back from what the daemon
 *  keeps of it (`action.get`): its turn's own answer where it has one, else the card — with what the line filed by now
 *  and the id it is kept under, so a script asks again rather than sends again. */
const heldBy = async (c: Holder, ref: string, card: Said): Promise<Turn | Said> => {
  const row = await askedAbout(c, ref);
  if (!row.ok) return card;
  const going = goingOf(row.value.filed, row.value.goal, row.value.tasks);
  return row.value.phase === 'answered' ? ok({ text: row.value.answer, ...going }) : { ...card, ...going, request: ref };
};

const orCard = async (c: Holder, sent: Sent, turn: Promise<Turn>): Promise<Turn | Said> => {
  let off = (): void => undefined;
  const card = new Promise<Said>((resolve) => {
    const up = (q: Card): void => { const said = chatCard(q, sent.repo); if (said !== null) resolve(said); };
    off = c.onEvent((e) => { if (e.type === 'question.asked') up(e); });
    // A card already open here holds a line of the chat's as well: it waits its turn behind the one that asked.
    if (!sent.task) void c.call('status').then((r) => { const st = r.ok ? statusResult.safeParse(r.value) : null; for (const q of st?.success === true ? st.data.pending : []) up(q); });
  });
  try {
    const first = await Promise.race([turn, card]);
    return 'status' in first ? await heldBy(c, sent.ref, first) : first;
  } finally {
    off();
  }
};

/** Every way a `say` ends, as its exit code — the old meanings kept: 0 answered or done, 1 failed or a card. */
const EXIT: Readonly<Record<Said['status'], number>> = { answered: 0, done: 0, failed: FAILED_EXIT, asked: FAILED_EXIT, paused: PAUSED_EXIT, unreachable: UNREACHABLE_EXIT, working: TIMEOUT_EXIT };

/** How a paused task is carried on from the shell. */
const fromShell = (taskId: string): string => `\nto carry it on from this shell: briefy say "${resumeLift(taskId)}"`;

/** The tasks done beside the one named, where the line set several going. */
const others = (s: Said): string => (s.tasks === undefined ? '' : `\nalso done: ${s.tasks.filter((t) => t !== s.task).map(workLabel).join(', ')}`);

/** A line the daemon took whose turn has not answered: what it filed by now, and how to ask what became of it. */
const taken = (s: Said): string => (s.request === undefined ? '' : `
your line was taken${s.task === null ? '' : ` and filed ${workLabel(s.task)}`} — briefy say --request-id ${s.request} says what became of it; sending it again is not needed`);

/** The words for a person, each way a `say` ends: the reply; waited for, the branch and its sha, the card and where
 *  it is answered, how a paused task goes on, or why the wait stopped. */
const WORDS: Readonly<Record<Said['status'], (s: Said, cwd: string) => string>> = {
  answered: (s) => s.text,
  done: (s) => `${workLabel(s.task ?? '')} done${s.branch === '' ? '' : ` · ${s.branch} ${s.sha}`}${s.text === '' ? '' : `\n${s.text}`}${others(s)}`,
  failed: (s) => `${workLabel(s.task ?? '')} failed: ${s.text}`,
  asked: (s, cwd) => (s.card === null ? s.text : `${cardElsewhere(s.card, cwd)}${taken(s)}`),
  paused: (s) => isGoalId(s.task ?? '') ? `${s.task ?? ''} ${s.text}` : `${workLabel(s.task ?? '')} ${s.text}${fromShell(s.task ?? '')}`,
  unreachable: (s) => `${workLabel(s.task ?? '')}: ${s.text} — the task is kept, and briefy shows it once its daemon is back`,
  working: (s) => `${s.tasks === undefined ? `${workLabel(s.task ?? '')} is still working` : `${s.tasks.map(workLabel).join(', ')} are not all done`} — the wait ran out, and the work goes on in briefy`,
};

/** A connection held for one `say` act and closed however the act ends. It
 *  is a holder (`engine/reconnect.ts`): a wait that opens the socket again swaps it in underneath, and the close at
 *  the end is the socket it is on by then. */
const holding = async <T>(client: Client, act: (c: Holder) => Promise<T>): Promise<T> => {
  const holder = holderOf(client);
  try {
    return await act(holder);
  } finally {
    holder.close();
  }
};

/** ^C at this task's card. */
type Quit = { readonly quit: string | null };

/** The wait on the task the line filed — and, at a terminal, every card on its way answered there, the wait going on
 *  after each. A card still up when `--timeout` runs out ends the wait as a card does anywhere else. */
const waited = async (c: Holder, on: WaitOn, at: { readonly io: TermIo | undefined; readonly fail: (line: string) => void }): Promise<Said | Quit> => {
  for (;;) {
    const s = await waitOn(c, on);
    if (s.status !== 'asked' || s.card === null || at.io === undefined || Date.now() >= on.until) return s;
    const settled = await atCard(at.io, c, s.card, { task: s.task ?? on.task, until: on.until, roundMs: (on.budget ?? WAIT).roundMs, fail: at.fail });
    if (settled === 'quit') return { quit: s.task };
  }
};

type Saying = { readonly a: SayArgs; readonly d: Deps; readonly io: TermIo | undefined };

/** After the turn: the task it filed waited on, where `--wait` asked for that, else the reply as it stands. The
 *  clock of `--timeout` starts here — a turn is the front's to finish, and a task filed under it is never let go. */
const afterTurn = (c: Holder, first: { readonly text: string } & Going, o: Saying): Promise<Said | Quit> | Said => {
  const { text, task, tasks } = first;
  const several = tasks === undefined ? {} : { tasks };
  if (!o.a.wait || task === null) return { text, task, ...several, status: 'answered', branch: '', sha: '', card: null };
  const until = o.a.timeoutMs === undefined ? Number.POSITIVE_INFINITY : Date.now() + o.a.timeoutMs;
  return waited(c, { task, ...several, text, cwd: o.d.cwd, connect: o.d.connect, until, ...(o.d.budget === undefined ? {} : { budget: o.d.budget }) }, { io: o.io, fail: o.d.fail });
};

/** The end said — the machine shape or a person's words — and its exit code. */
const spoken = (s: Said | Quit, o: Saying & { readonly task: string | null }): number => {
  if ('quit' in s) {
    o.d.fail(`stopped waiting — #${s.quit ?? o.task ?? ''}'s card is still open: briefy here, or your phone, answers it`);
    return INTERRUPTED_EXIT;
  }
  o.d.out(o.a.json ? JSON.stringify(sayJson(s)) : WORDS[s.status](s, o.d.cwd));
  return EXIT[s.status];
};

/** What became of the line sent under `ref`: said, and the task it filed waited on where `--wait` asks for that. */
const lookedUp = async (c: Holder, ref: string, o: Saying): Promise<number> => {
  const row = await askedAbout(c, ref);
  if (!row.ok) return failedSaid(o.d, o.a, row.error, FAILED_EXIT);
  const going = goingOf(row.value.filed, row.value.goal, row.value.tasks);
  if (o.a.wait && row.value.phase === 'answered' && going.task !== null) return spoken(await afterTurn(c, { text: row.value.answer, ...going }, o), { ...o, task: going.task });
  o.d.out(o.a.json ? JSON.stringify(row.value) : requestWords(row.value));
  return forWord(REQUEST_EXIT, row.value.phase, FAILED_EXIT);
};

/** `briefy say`, end to end: connect, attach here, the bare answer or the turn, the wait; what was said goes to
 *  `out`, the exit code comes back. `--json` is a program's whatever its streams are: no card is drawn for it, and
 *  no bare line answers one. */
/** The line sent: answered bare at a terminal where it can be, else its turn — or the card that turn stopped on. */
const sentLine = async (c: Holder, o: Saying, at: { readonly folder: string; readonly repo: string }): Promise<Turn | Said> => {
  const { a, d } = o;
  const bare = o.io === undefined || a.task === true ? null : await bareAnswer(c, at.folder, a.line);
  const ref = a.requestId ?? randomUUID();
  if (bare !== null) return bare;
  const quiet = o.io === undefined ? undefined : saysProgress(c, a.line, d.fail);
  // Said and over, the say lets its socket go: the turn still waiting there is no reason to open another.
  let over = false;
  const back = (): Promise<string | null> => (over ? Promise.resolve('the say is over') : openAgain(c, d));
  return orCard(c, { repo: at.repo, ref, task: a.task === true }, runTurn(c, { input: a.line, via: 'say', ...(a.task === true ? { kind: 'task' as const } : {}), ref }, back)).finally(() => { over = true; quiet?.(); });
};

export const sayLine = async (a: SayArgs, d: Deps): Promise<number> => {
  const client = await d.connect();
  if (!client.ok) return failedSaid(d, a, `cannot reach the daemon: ${client.error}`, UNREACHABLE_EXIT);
  const o: Saying = { a, d, io: a.json ? undefined : d.tty };
  return holding(client.value, async (c) => {
    const at = await attachFolder(c, d.cwd);
    if (!at.ok) return failedSaid(d, a, at.error);
    if (a.line === '' && a.requestId !== undefined) return lookedUp(c, a.requestId, o);
    const first = await sentLine(c, o, at.value);
    if ('status' in first) return spoken(first, { ...o, task: null });
    if (!first.ok) return failedSaid(d, a, first.error);
    return spoken(await afterTurn(c, first.value, o), { ...o, task: first.value.task });
  });
};

/** `briefy say` from the command line: parsed, run, the exit code set. A person is at a terminal only where both
 *  ends are one — a pipe on either side is a program's (clig.dev). */
export const sayVerb = async (args: readonly string[], connect: Deps['connect']): Promise<number> => {
  const parsed = parseSay(args);
  if (!parsed.ok) {
    process.stderr.write(`${parsed.error}\n`);
    return USAGE_EXIT;
  }
  const tty = process.stdin.isTTY && process.stdout.isTTY ? { tty: { stdin: process.stdin, stdout: process.stdout } } : {};
  return sayLine(parsed.value, { connect, cwd: process.cwd(), out: (l) => process.stdout.write(`${l}\n`), fail: (l) => process.stderr.write(`${l}\n`), ...tty });
};
