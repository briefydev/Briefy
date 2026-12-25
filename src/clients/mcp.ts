// `briefy mcp` (plan step 2b): Briefy as an MCP server on stdin and stdout, for any agent that speaks MCP — the one
// shell line of `briefy say` (T26) as three tools a model calls by itself. `say` hands the front one line and
// answers with the task it filed; `wait` waits on that task, a bounded while at a time, because a host gives one call
// about a minute and a task takes many; `board` reads every task — its state, branch, checkout and pull request —
// and the cards up. Each call is a connection of its own, attached to the folder it names (else the folder the server
// started in): two calls about two repos never share an attachment, and the protocol's modern era is stateless anyway
// (`providers/mcp-rpc.ts`). **No tool answers a card.** A card is the person's word; an agent answering one would be
// the agent approving its own push. The daemon is started when none is, as `briefy say` does.
// A turn's own bridge — the owner file every bridge Briefy starts carries, or a capability handed in-process — serves
// that chat turn's tools instead, through its turn-bound daemon door.
import { textResult } from '../core/tool-text.js';
import { isAbsolute } from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { inside } from '../core/files.js';
import { fit, pageOf, shownOf } from '../core/fit.js';
import { onAbort, withAbort } from '../core/abort.js';
import { paths } from '../core/paths.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { HOST } from '../core/budgets.js';
import { boardResult, frontToolsResult, lineSplitter, prsResult, statusResult, type BoardRow } from '../core/rpc.js';
import { isObject, toJsonSchema } from '../core/schema.js';
import { attachFolder } from '../engine/attach.js';
import { holderOf, type Holder } from '../engine/reconnect.js';
import { failed, mcpSession, RPC, type Served } from '../providers/mcp-rpc.js';
import { OWN_RUNS, type Dispatch, type ToolAnswer, type ToolSpec } from '../providers/types.js';
import type { Client } from '../ui/client.js';
import { runTurn } from '../ui/turn-wire.js';
import { openAgain, sayJson, waitOn, type WaitBudget } from './wait.js';
import { mcpResult } from '../workers/browser-schema.js';

/** One `wait` at most this long: under the minute a host gives one tool call before it gives up on it. */
const WAIT_MS = 50_000;
const BRIEF_CHARS = 160;
const SUMMARY_CHARS = 240;
const TASKS_SHOWN = 30;

const FOLDER = 'Absolute path of the repo this is about. Default: the folder this server was started in.';
const sayInput = z.object({ line: z.string().min(1).describe('One line, as a person types it in Briefy: a task in one sentence, "in the browser, read <url>", "on the phone, check that <claim>", a question, or a slash command. Quote the user\'s words; add no constraints they did not give.'), folder: z.string().optional().describe(FOLDER) });
const waitInput = z.object({ task: z.string().min(1).describe('The task id `say` answered with.'), folder: z.string().optional().describe(FOLDER) });
const boardInput = z.object({ from: z.number().int().nonnegative().default(0).describe('How many of the newest tasks to skip: a `next` the board gave.'), task: z.string().min(1).optional().describe('One task id: that task alone, its brief and summary whole.'), folder: z.string().optional().describe(FOLDER) });

const TOOLS: readonly ToolSpec[] = [
  { name: 'say', description: 'Hand Briefy one line. A task runs in a jail on a branch of its own, tested on another model and reviewed; the answer is Briefy\'s reply and the task it filed (`task`). Then call `wait` with that task — or, where the answer names several in `tasks`, with each of them.', inputSchema: toJsonSchema(sayInput) },
  { name: 'wait', description: 'Wait on a task, up to 50 seconds a call. `status`: `working` (call again: it runs, or Briefy\'s own review of its finished work is still out), `done` (the work is on `branch` at `sha`, and no review of it is still running — where none is due, or it could not be made, it ends unreviewed; a review out of rounds may ask on finished work, which is `asked`), `failed` (`text` says why), `paused` (it stopped — `text` names the `/resume` that carries it on; tell the person), `unreachable` (Briefy\'s daemon went and did not come back), or `asked` — Briefy needs the person\'s answer to `question` (`kind`: permission, question or plan): tell them to answer it in Briefy or on their phone, and never answer it yourself.', inputSchema: toJsonSchema(waitInput) },
  { name: 'board', description: 'Every task Briefy has in the repo — state, branch, the checkout folder it works in, pull request — and the cards waiting on the person\'s answer. The newest 30 tasks of `total` a call; `next` is the `from` that gets the 30 before them. A row shows the first line of its brief and the start of its summary, and says in `more` when either is longer: `task` gets them whole.', inputSchema: toJsonSchema(boardInput) },
];

const INSTRUCTIONS = 'Briefy runs coding tasks for the person in jails on branches of their own, each tested on another model and reviewed, and drives their own browser and phone. Hand it work with `say`, then `wait` on each task it names until it is done. Cards are the person\'s to answer, in Briefy.';

export type McpDeps = { readonly connect: () => Promise<Result<Client, string>>; /** The daemon reached and never started: all a turn's own bridge may do (`turnOf`). Without one, `connect` is used. */ readonly reach?: () => Promise<Result<Client, string>>; readonly cwd: string; readonly waitMs?: number; readonly budget?: WaitBudget; /** The initiating client's opaque capability, also supplied as turn.run's toolOwner. */ readonly toolOwner?: string; readonly signal?: AbortSignal };

const CANCELLED = 'MCP request cancelled';

/** One call on a connection of its own, attached to its folder; the connection closes however the call ends. */
const onConnection = async <T>(d: McpDeps, folder: string | undefined, act: (c: Holder, cwd: string) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  if (d.signal?.aborted === true) return err(CANCELLED);
  if (folder !== undefined && !isAbsolute(folder)) return err('folder must be an absolute path');
  const client = await d.connect();
  if (!client.ok) return err(`cannot reach Briefy: ${client.error}`);
  const c = holderOf(client.value);
  let closed = false;
  const isClosed = (): boolean => closed;
  const close = (): void => { if (!closed) { closed = true; c.close(); } };
  const off = onAbort(d.signal, close);
  try {
    if (isClosed()) return err(CANCELLED);
    const cwd = folder ?? d.cwd;
    const attached = await withAbort(attachFolder(c, cwd), d.signal);
    if (isClosed()) return err(CANCELLED);
    if (!attached.ok) return err(`cannot attach Briefy to ${cwd}: ${attached.error}`);
    return await act(c, cwd);
  } finally { off(); close(); }
};

const rowsOf = async (c: Client): Promise<readonly BoardRow[]> => {
  const r = await c.call('board.list');
  const read = boardResult.safeParse(r.ok ? r.value : null);
  return read.success ? read.data.filter((t) => t.dismissedAt === 0) : [];
};

const cardsOf = async (c: Client): Promise<readonly { readonly task: string; readonly question: string; readonly options: readonly string[] }[]> => {
  const r = await c.call('status');
  const read = statusResult.safeParse(r.ok ? r.value : null);
  return read.success ? read.data.pending.map((p) => ({ task: p.taskId ?? '', question: p.text, options: p.options })) : [];
};

/** The one wait `briefy say --wait` waits with (`wait.ts`), bounded to a host's call: the board first, then rounds
 *  until the task stands somewhere, its socket opened again if it closes. `working` is the clock run out. */
const waitFor = (d: McpDeps, input: z.infer<typeof waitInput>): Promise<Result<unknown, string>> =>
  onConnection(d, input.folder, async (c, cwd) => {
    const end = await waitOn(c, { task: input.task, text: '', cwd, client: 'mcp', connect: d.connect, until: Date.now() + (d.waitMs ?? WAIT_MS), ...(d.budget === undefined ? {} : { budget: d.budget }) });
    return ok(sayJson(end.status === 'working' ? { ...end, text: 'still working — wait again' } : end));
  });

type Shown = { readonly name: string; readonly shown: string; readonly whole: string };
/** What a row left out of its brief and summary, and the call that has them whole; nothing where they are whole. */
const moreOf = (id: string, parts: readonly Shown[]): { readonly more?: string } => {
  const cut = parts.filter((p) => p.shown.length < p.whole.length).map((p) => shownOf({ shown: p.shown.length, total: p.whole.length, unit: `characters of the ${p.name}`, more: `board with task "${id}" has it whole` }));
  return cut.length === 0 ? {} : { more: cut.join(' ') };
};

/** A task as the board shows it: in a list, the first line of its brief and the start of its summary; alone, both whole. */
const rowOf = (t: BoardRow, o: { readonly pr: string | null; readonly whole: boolean }): Readonly<Record<string, unknown>> => {
  const brief = o.whole ? t.brief : fit(t.brief.split('\n')[0] ?? '', BRIEF_CHARS).text;
  const summary = o.whole ? t.summary : fit(t.summary, SUMMARY_CHARS).text;
  return { id: t.id, state: t.state, brief, branch: t.branch, checkout: t.worktree, summary, pr: o.pr, ...moreOf(t.id, [{ name: 'brief', shown: brief, whole: t.brief }, { name: 'summary', shown: summary, whole: t.summary }]) };
};

const boardOf = (d: McpDeps, input: z.infer<typeof boardInput>): Promise<Result<unknown, string>> =>
  onConnection(d, input.folder, async (c) => {
    const prs = prsResult.safeParse(await c.call('prs.list').then((r) => (r.ok ? r.value : null)));
    const prOf = (t: BoardRow): string | null => (prs.success ? prs.data : []).find((p) => p.workId === t.id)?.url ?? null;
    const rows = await rowsOf(c);
    if (input.task !== undefined) {
      const one = rows.find((t) => t.id === input.task);
      return one === undefined ? err(`no task ${input.task} on the board`) : ok({ tasks: [rowOf(one, { pr: prOf(one), whole: true })] });
    }
    // Counted from the newest, shown oldest first, as the board reads.
    const { items, ...page } = pageOf(rows.toReversed(), input.from, TASKS_SHOWN);
    return ok({ tasks: items.toReversed().map((t) => rowOf(t, { pr: prOf(t), whole: false })), ...page, cards: await cardsOf(c) });
  });

/** Each tool's input read by its own schema, and the call made. */
const dispatchOf = (base: McpDeps): Dispatch => async (name, input, signal) => {
  const d = signal === undefined ? base : { ...base, signal };
  if (name === 'say') {
    const p = sayInput.safeParse(input);
    return p.success ? onConnection(d, p.data.folder, async (c, cwd) => runTurn(c, { input: p.data.line, via: 'mcp' }, () => openAgain(c, { connect: d.connect, cwd }))) : err('say needs {line}');
  }
  if (name === 'wait') {
    const p = waitInput.safeParse(input);
    return p.success ? waitFor(d, p.data) : err('wait needs {task}');
  }
  const p = boardInput.safeParse(input);
  return p.success ? boardOf(d, p.data) : err('board takes {folder}');
};

/** **Whether this server is Briefy's own tools** (`TOOLS`) rather than a turn's registry: any launch that is no turn's
 *  bridge — a person's own `briefy mcp` in another agent's settings — serves `say`, `wait` and `board`. Every bridge
 *  Briefy starts carries its turn's owner file (`core/runtime.ts turnBridge`). */
const servesTools = (d: McpDeps, ownerFile: string | undefined): boolean => d.toolOwner === undefined && ownerFile === undefined;

/** **A turn's bridge serves the Briefy that wrote its owner file, and no other.** The CLI that starts this process
 *  hands it a short list of variables of its own, and `BRIEFY_HOME` is not on it: on 2026-11-15 a bench Briefy in a
 *  home of its own had eight such bridges attach its folders to the daemon in `~/.briefy` (that daemon's log,
 *  18:01–18:06 UTC). The file a bridge is handed always lies in its own Briefy's `tool-owners`, and no CLI can drop
 *  that: a file from another home is refused before anything is reached. A turn that has ended has taken its file
 *  with it (ENOENT, as before). */
const ownerIn = async (file: string): Promise<string> => {
  const owner = (await readFile(file, 'utf8')).trim();
  const own = await tryCatch(() => realpath(paths.toolOwners));
  if (own.ok && inside(own.value, await realpath(file)).ok) return owner;
  throw new Error(`this chat’s tools belong to another Briefy: ${file} is not in ${paths.toolOwners}. The bridge was started without that Briefy’s BRIEFY_HOME, and it reaches no other Briefy’s daemon.`);
};

/** A turn's bridge starts no daemon: one begun here could not know the turn, and would be a second Briefy on a home
 *  whose own is running in another process (an eval's, a test's). */
const reaching = (d: McpDeps): McpDeps => {
  const { reach } = d;
  if (reach === undefined) return d;
  return { ...d, connect: async () => {
    const client = await reach();
    return client.ok ? client : err(`the Briefy that opened this chat is not answering (${client.error}) — a turn’s tools are served only while it runs, so none was started`);
  } };
};

/** The turn this bridge serves, and the way it reaches its Briefy: a capability handed in-process, the file an
 *  outside CLI's bridge is started with (`servesTools`). */
const turnOf = async (d: McpDeps, ownerFile: string | undefined): Promise<{ readonly owner: string | undefined; readonly via: McpDeps }> => {
  if (d.toolOwner !== undefined || ownerFile === undefined) return { owner: d.toolOwner, via: d };
  return { owner: await ownerIn(ownerFile), via: reaching(d) };
};

const NO_TURN = 'no chat turn is running in this folder';
/** An owner file names nobody between turns, or goes with its turn: a call that comes then belongs to none. */
const lateSaid = (e: Error): string => ('code' in e && e.code === 'ENOENT' ? NO_TURN : e.message);

const besideAnswer = z.object({ value: z.unknown().optional(), news: z.string().optional() });
type Answered = z.infer<typeof besideAnswer>;
/** A call of a turn's tool, asking for Briefy's news beside its answer where the daemon can say it. */
const answered = async (c: Holder, { news }: { readonly news?: true | undefined }, call: Record<string, unknown>): Promise<Result<Answered, string>> => {
  const r = await c.call('front.tools', { ...call, ...(news === undefined ? {} : { news }) });
  if (!r.ok) return r;
  return ok(news === undefined ? { value: r.value } : besideAnswer.parse(r.value));
};
const withNews = (r: Result<Answered, string>): ToolAnswer => {
  if (!r.ok) return r;
  const { value, news } = r.value;
  return { ...ok(value), ...(news === undefined ? {} : { news: () => news }) };
};

export const served = async (d: McpDeps): Promise<Served> => {
  const projectFolder = d.cwd;
  // As on the existing HTTP bridge, the capability stays out of command lines and process environments.
  const ownerFile = process.env['BRIEFY_TOOL_OWNER_FILE'];
  if (servesTools(d, ownerFile)) return { tools: TOOLS, dispatch: dispatchOf(d), name: 'briefy', eras: 'both', instructions: INSTRUCTIONS };
  if (!isAbsolute(d.cwd)) throw new Error('chat tools need an absolute folder');
  const { via } = await turnOf(d, ownerFile);
  // A bridge outlives a turn: the turn it serves is read as each call arrives, and between turns it serves none.
  const ownerNow = async (): Promise<string | undefined> => (await turnOf(d, ownerFile)).owner;
  const list = async (c: Holder, owner: string | undefined) => {
    const r = await c.call('front.tools', { action: 'list', ...(owner === undefined ? {} : { owner }) });
    if (!r.ok) return r;
    const parsed = frontToolsResult.safeParse(r.value);
    return parsed.success ? ok(parsed.data) : err('front.tools returned an invalid registry');
  };
  const first = await ownerNow();
  const listed = await onConnection(via, projectFolder, (c) => list(c, first));
  if (!listed.ok) throw new Error(listed.error);
  const twins = process.env['BRIEFY_OWN_TOOLS'] === '1' ? OWN_RUNS : new Set<string>();
  const tools = listed.value.tools.filter((t) => !twins.has(t.name));
  return {
    tools, name: 'briefy', eras: 'both', rawArguments: true,
    result: listed.value.mcpResults === true ? mcpResult : textResult,
    instructions: tools.length === 0 ? 'No chat tools are available in this folder.' : 'These are your own tools for this turn. Cards are the person’s to answer, on their screen.',
    dispatch: async (name, input, signal) => {
      if (!tools.some((t) => t.name === name)) return err(`no tool named ${name}`);
      const folder = isObject(input) ? input['folder'] : undefined;
      if (folder !== undefined && (typeof folder !== 'string' || !isAbsolute(folder))) return err('folder must be an absolute path');
      const mine = await tryCatch(ownerNow);
      if (!mine.ok) return err(lateSaid(mine.error));
      const owner = mine.value;
      if (owner === '') return err(NO_TURN);
      const request = signal === undefined ? via : { ...via, signal };
      const called = await tryCatch(() => onConnection(request, typeof folder === 'string' ? folder : projectFolder, async (c, cwd) => {
        if (cwd !== projectFolder) return err('this chat turn has ended or belongs to another folder');
        const current = await list(c, owner);
        if (signal?.aborted === true) return err(CANCELLED);
        if (!current.ok) return current;
        if (current.value.turn === null) return err(NO_TURN);
        return answered(c, current.value, { action: 'call', ...(owner === undefined ? {} : { owner }), turn: current.value.turn, name, input });
      }));
      return called.ok ? withNews(called.value) : err(called.error.message);
    },
  };
};

/** The server on two streams: a message a line in, a message a line out, each call answered as it ends — a long
 *  `wait` never holds a `board` behind it. It ends when its input does. */
export const serveStdio = async (s: Served, io: { readonly input: Readable; readonly output: Writable }): Promise<void> => {
  const split = lineSplitter();
  const session = mcpSession(s);
  const write = (reply: unknown): void => { io.output.write(`${JSON.stringify(reply)}\n`); };
  const handle = async (line: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      write(failed(null, RPC.parse, 'not JSON'));
      return;
    }
    const reply = await session.reply(parsed);
    if (reply !== null) write(reply);
  };
  const running = new Set<Promise<void>>();
  io.input.setEncoding('utf8');
  try {
    for await (const chunk of io.input) {
      const { lines, overflowed } = split(String(chunk));
      for (const line of lines) {
        const call = handle(line).finally(() => { running.delete(call); });
        running.add(call);
      }
      if (overflowed) write(failed(null, RPC.parse, `a message may be ${String(HOST.lineChars)} characters at most: this one was not read`));
    }
  } finally {
    session.close();
    await Promise.all(running);
  }
};
