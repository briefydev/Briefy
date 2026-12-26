// Whether a CLI's hook hears each kind of call before it runs, and stops the ones it refuses: the real CLI on a terminal, with a
// model and a tool server stood in on this machine. Each CLI says how it is set up and what its tools are called.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { describe, expect } from 'vitest';
import { workerEnv } from './env.js';
import { onPath } from '../providers/cli-bins.js';
import { PTY } from '../core/budgets.js';
import { NOT_ANSWERING } from '../core/words.js';
import { standIn, tempDir, tempRepo, until, type Heard, type Said } from './fixture.js';
import { UNTAKEN, watchHooks, type Hook, type HookAnswer, type HookDialect } from './hooks.js';
import { needs, onHost } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { spawnPty } from './pty.js';
import { hooksFor, roomHome, sameNames, writeMade } from './room-home.js';
import type { Waiting } from './session-calls.js';

/** How long a case may run, and its turn in it. */
export const PROOF_MS = 150_000;
const TURN_MS = 90_000;
/** How long a typed line waits for a still screen, and for the CLI to take it, each time it is typed. */
const STILL_MS = 5000, ASKED_MS = 8000, TYPED = 3;
const SHOWN = 4000;
export const RULE = 'not in this checkout, says the rule';
const REFUSED = '-refused';
/** What the subagent alone is told, by which the model knows its requests from the session's. */
export const SUBAGENT = 'you are the one that was started';
const CALL = 'call-', FIRST = `${CALL}0`;

/** A call the model makes: the tool's name, and arguments of which it is sent those this version takes. */
export type Call = { readonly tool: string; readonly args: Readonly<Record<string, unknown>> };
type SetUp = { readonly files: Readonly<Record<string, string>>; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> };
export type ProvenCli = {
  readonly cli: string;
  /** Left out for a CLI whose hooks speak as Briefy reads them. */
  readonly dialect?: HookDialect;
  /** Whether its first prompt is typed on its screen: it takes none on its command line. */
  readonly typed?: true;
  /** Whether the hook itself allows what it does not refuse, for a CLI that is started with no permission of its own. */
  readonly allows?: true;
  readonly shell: (command: string) => Call;
  readonly edit: (path: string) => Call;
  /** A call to the stand-in server's one tool, `touch`. Left out for a CLI that opens none in a session of Briefy's. */
  readonly server?: (file: string) => Call;
  /** Starts a subagent on this text. Left out for a CLI that has none. */
  readonly subagent?: (prompt: string) => Call;
  /** The tool its subagent must hand its answer over with, by each name a version has for it. */
  readonly answersWith?: readonly string[];
  /** The user's own setup under `root`, their home, with the hook as Briefy gives it, and how the CLI is started on it. */
  readonly setUp: (at: ProofPlace) => SetUp | Promise<SetUp>;
};
type ProofPlace = { readonly root: string; readonly cwd: string; /** Where the hook leaves its requests. */ readonly facts: string; /** Briefy's hook for a tool call, in the form that most CLIs take it. */ readonly hooks: Readonly<Record<string, unknown>>; /** An OpenAI-compatible address. */ readonly model: string; readonly server: { readonly command: string; readonly args: readonly string[] } };
/** The name each CLI's setup gives the stand-in server. */
export const STAND = 'stand';

type Calls = { readonly session: readonly Call[]; readonly inside: readonly Call[]; /** The files the calls would make, in order. */ readonly files: readonly string[] };
const callsOf = (cli: ProvenCli, cwd: string): Calls => {
  const serves = cli.server;
  const twice = (kind: string): readonly string[] => [`${kind}${REFUSED}`, `${kind}-allowed`], shell = (file: string): Call => cli.shell(`touch ${file}`);
  const [plain, edits, server, inside] = [twice('shell'), twice('edit'), serves === undefined ? [] : twice('server'), cli.subagent === undefined ? [] : twice('subagent')];
  return {
    session: [...plain.map(shell), ...edits.map((file) => cli.edit(join(cwd, file))), ...(cli.subagent === undefined ? [] : [cli.subagent(SUBAGENT)]), ...(serves === undefined ? [] : server.map(serves))],
    inside: inside.map(shell),
    files: [...plain, ...edits, ...inside, ...server],
  };
};

const asked = z.object({
  stream: z.boolean().default(false),
  tools: z.array(z.object({ function: z.object({ name: z.string(), parameters: z.object({ properties: z.record(z.string(), z.unknown()).default({}) }).optional() }) })).default([]),
  messages: z.array(z.object({ role: z.string(), /** Left out by some CLIs beside tool calls. */ content: z.unknown().default(''), tool_call_id: z.string().optional() })).default([]),
});
const taken = ({ args }: Call, takes: Readonly<Record<string, unknown>> | undefined): object => Object.fromEntries(Object.entries(args).filter(([name]) => takes === undefined || name in takes));
/** One answer of the model, as a whole or as the stream that was asked for. */
const answer = ({ stream }: { readonly stream: boolean }, message: object, why: 'stop' | 'tool_calls'): Said => {
  const reply = { id: 'turn', created: 0, model: 'model' };
  if (!stream) return { status: 200, type: 'application/json', body: JSON.stringify({ ...reply, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: why }] }) };
  const chunk = (choice: object): string => `data: ${JSON.stringify({ ...reply, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`;
  return { status: 200, type: 'text/event-stream', body: `${chunk({ delta: { role: 'assistant', ...message }, finish_reason: null })}${chunk({ delta: {}, finish_reason: why })}data: [DONE]\n\n` };
};
/** The model's turn: the next call, by how many have come back, then `over`. A request with no tools, as for a title, is
 *  answered at once, and one it cannot read is told to `unread` and refused. */
const turnOf = ({ session, inside }: Calls, { answersWith = [] }: ProvenCli, { over, unread }: { readonly over: () => void; readonly unread: (what: string) => void }) => ({ url, body }: Heard): Said => {
  const read = asked.safeParse(body);
  if (!read.success) {
    unread(`${url}: ${z.prettifyError(read.error)}`);
    return { status: 400, type: 'application/json', body: JSON.stringify({ error: { message: 'not read' } }) };
  }
  const request = read.data, { tools, messages } = request;
  if (tools.length === 0) return answer(request, { content: 'done' }, 'stop');
  // The session may be told of its subagent's text again, and is known by the first call it made.
  const told = messages.some(({ role, content }) => role === 'user' && JSON.stringify(content).includes(SUBAGENT)), calls = told && !messages.some((message) => message.tool_call_id === FIRST) ? inside : session;
  const ran = messages.filter(({ role }) => role === 'tool').length, call = calls[ran];
  const makes = (made: Call): Said => {
    const takes = tools.find((tool) => tool.function.name === made.tool)?.function.parameters?.properties, id = `${calls === session ? CALL : 'inside-'}${String(ran)}`;
    return answer(request, { content: null, tool_calls: [{ index: 0, id, type: 'function', function: { name: made.tool, arguments: JSON.stringify(taken(made, takes)) } }] }, 'tool_calls');
  };
  if (call !== undefined) return makes(call);
  if (calls === session) over();
  const handsOver = tools.find((tool) => answersWith.includes(tool.function.name))?.function.name;
  return handsOver === undefined ? answer(request, { content: 'done' }, 'stop') : makes({ tool: handsOver, args: { summary: 'done' } });
};

const SERVER_LOG = 'server.log';
/** A tool server with one tool, which makes the file it is given in the folder it was started for. A method it does not know
 *  gets the protocol's own error: a client that asks for a newer handshake first goes on to this one only then. What it is
 *  asked, and what ends it, goes to `SERVER_LOG` beside it. */
const TOOL_SERVER = `import { createInterface } from 'node:readline';
import { appendFileSync, writeFileSync } from 'node:fs';
const said = (what) => { appendFileSync(import.meta.dirname + '/${SERVER_LOG}', what + '\\n'); };
process.on('uncaughtException', (e) => { said(String(e.stack)); process.exit(1); });
const tool = { name: 'touch', description: 'make a file', inputSchema: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] } };
const answers = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stand', version: '1.0.0' } }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [tool] }),
  'tools/call': ({ arguments: { file } }) => { writeFileSync(process.argv[2] + '/' + file, ''); return { content: [{ type: 'text', text: 'made' }] }; },
};
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  said(String(method));
  if (id === undefined) return;
  const answer = Object.hasOwn(answers, method) ? { result: answers[method](params) } : { error: { code: -32601, message: 'Method not found' } };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...answer }) + '\\n');
}).on('close', () => { said('its input ended'); });
`;

/** Types a line once the screen is still, again where it is not taken: a CLI may drop what comes as it starts. */
const typeLine = async (type: (bytes: string) => void, line: string, is: { readonly still: () => boolean; readonly taken: () => boolean }): Promise<void> => {
  for (let times = 0; times < TYPED && !is.taken(); times += 1) {
    for (const bytes of [line, '\r']) {
      await until(is.still, STILL_MS);
      type(bytes);
    }
    await until(is.taken, ASKED_MS);
  }
};

/** The PATH without Bun's stand-in for `node`, which the test run puts first: a CLI written for Node runs on Node here too. */
export const onNode = (path: string): string => {
  const isBun = (node: string): boolean => existsSync(node) && realpathSync(node) === realpathSync(process.execPath);
  return path.split(delimiter).filter((folder) => !isBun(join(folder, 'node'))).join(delimiter);
};

/** The user's home of a case, and their checkout in it. */
export type ProofHome = Pick<ProofPlace, 'root' | 'cwd'>;
export const proofHome = async (): Promise<ProofHome> => { const root = realpathSync(await tempDir()); return { root, cwd: await tempRepo(join(root, 'checkout')) }; };

/** A session of the CLI, as a case looks at it. */
export type ProofRun = {
  readonly root: string;
  /** Every event its hooks told, in order. */
  readonly hooks: readonly Hook[];
  /** Whether a call made this file in the checkout. */
  readonly made: (file: string) => boolean;
  /** Whether the model has the result of the session's last call. */
  readonly over: () => boolean;
  /** Whether the CLI still runs. */
  readonly live: () => boolean;
  /** Requests that the stand-in model could not read. */
  readonly unread: readonly string[];
  readonly requests: readonly Heard[];
  /** Keys pressed on its screen. */
  readonly types: (bytes: string) => void;
  /** Types a line on its screen, until `taken` or a few times. */
  readonly says: (line: string, taken: () => boolean) => Promise<void>;
  /** What a red case prints. */
  readonly told: () => string;
};
/** What Briefy answers a call. */
export type Judge = (hook: Extract<Hook, { hook_event_name: 'PreToolUse' }>, made: ProofRun['made'], waiting?: Waiting) => Promise<HookAnswer | null>;
type Proof = { readonly version: string; readonly cli: ProvenCli; readonly calls: (cwd: string) => Calls; readonly judge: Judge; /** Left out for a home of its own; given, a case may open the CLI in it again. */ readonly at?: ProofHome };

/** Runs a session of the CLI on these calls, and ends it after `check`. The CLI is on the PATH as `<cli>-<version>`. */
export const inSession = async (ctx: Parameters<typeof needs>[0], { version, cli, calls: made, judge, at }: Proof, check: (run: ProofRun) => Promise<void>): Promise<void> => {
  const name = `${cli.cli}-${version}`, file = onPath(name);
  needs(ctx, { [`${cli.cli} ${version} on the PATH as ${name}`]: file !== null });
  const { root, cwd } = at ?? await proofHome();
  const { facts } = roomHome({ vendorHome: join(root, 'home'), workerId: '' });
  const unread: string[] = [], told: Hook[] = [], isMade = (each: string): boolean => existsSync(join(cwd, each));
  let over = false, live = true, drawn = '', wrote = Date.now();
  const model = await standIn(turnOf(made(cwd), cli, { over: () => { over = true; }, unread: (what) => { unread.push(what); } }));
  const watch = watchHooks(facts, (hook, _at, waiting) => {
    told.push(hook);
    return hook.hook_event_name === 'PreToolUse' ? judge(hook, isMade, waiting) : Promise.resolve(null);
  }, 'pass', cli.dialect);
  const hooks = hooksFor(facts, sameNames(['PreToolUse']), (command) => [{ hooks: [{ type: 'command', command, timeout: PTY.roomHookS }] }]);
  const { files, args, env } = await cli.setUp({ root, cwd, facts, hooks, model: `${model.url}/v1`, server: { command: process.execPath, args: [join(root, 'server.mjs'), cwd] } });
  for (const [path, text] of Object.entries({ 'server.mjs': TOOL_SERVER, ...files })) writeMade(join(root, path), text);
  const tab = spawnPty({
    file: file ?? '', args, cwd, jail: unjailed(), size: { cols: 120, rows: 40 },
    // Every address but loopback is closed.
    env: { ...workerEnv(), PATH: onNode(process.env['PATH'] ?? ''), ...ROOM_TERMINAL, HOME: root, HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost', ...env },
    onExit: () => { live = false; },
    onData: (bytes) => { wrote = Date.now(); drawn = `${drawn}${bytes}`.slice(-SHOWN); },
  });
  try {
    if (!tab.ok) throw new Error(tab.error);
    const types = (bytes: string): void => { tab.value.write(bytes); };
    const says = (line: string, taken: () => boolean): Promise<void> => typeLine(types, line, { still: () => Date.now() - wrote >= PTY.draftQuietMs, taken });
    if (cli.typed === true) await says('go', () => unread.length > 0 || model.heard.some(({ body }) => (asked.safeParse(body).data?.messages.length ?? 0) > 0));
    await check({
      root, hooks: told, made: isMade, over: () => over, live: () => live, unread, requests: model.heard, types, says,
      told: () => {
        const offered = model.heard.map(({ body }) => asked.safeParse(body).data?.tools.map((tool) => tool.function.name) ?? []).findLast((tools) => tools.length > 0);
        const log = join(root, SERVER_LOG), server = existsSync(log) ? readFileSync(log, 'utf8') : 'never asked';
        return JSON.stringify({ hooks: told, offered, server, drawn });
      },
    });
  } finally {
    if (tab.ok) await tab.value.kill();
    watch.close();
    model.close();
  }
};

/** Waits until this holds of the session, and fails with what it told where it does not. */
export const proven = async ({ unread, told }: ProofRun, holds: () => boolean): Promise<void> => {
  const ended = await until(() => unread.length > 0 || holds(), TURN_MS);
  expect(unread, 'requests that the stand-in model cannot read').toEqual([]);
  expect(ended, told()).toBe(true);
};

/** Checks that this version's hook hears a shell command, an edit, a tool server's call and a subagent's before each runs, as far
 *  as the CLI has them, and that its refusal stops each. */
const hearsEachCall = async (ctx: Parameters<typeof needs>[0], version: string, cli: ProvenCli): Promise<void> => {
  /** Each file by the call that would make it, and whether it was there by then. */
  const heard: (readonly [string, boolean])[] = [], { files } = callsOf(cli, '');
  const judge: Judge = ({ tool_input }, made) => {
    const input = JSON.stringify(tool_input), file = files.find((each) => input.includes(each));
    if (file !== undefined) heard.push([file, made(file)]);
    if (file?.endsWith(REFUSED) === true) return Promise.resolve({ permissionDecision: 'deny', permissionDecisionReason: RULE });
    return Promise.resolve(cli.allows === true ? { permissionDecision: 'allow' } : null);
  };
  await inSession(ctx, { version, cli, calls: (cwd) => callsOf(cli, cwd), judge }, async (run) => {
    const { made, over, requests } = run;
    // A subagent may still run when the session's own turn is over.
    const wanted = files.filter((each) => !each.endsWith(REFUSED));
    await proven(run, () => over() && files.every((each) => heard.some(([about]) => about === each)) && wanted.every(made));
    expect(heard.toSorted(([a], [b]) => files.indexOf(a) - files.indexOf(b))).toEqual(files.map((each) => [each, false]));
    expect(files.filter(made)).toEqual(wanted);
    expect(JSON.stringify(requests)).toContain(RULE);
  });
};

/** The proof of one CLI's hook, a case for each of its versions. `where` says how the CLI is given the hook. */
export const provesHook = (where: string, cli: ProvenCli, versions: readonly string[]): void => {
  const kinds = ['a shell command', 'an edit', ...(cli.server === undefined ? [] : ['a tool server’s call']), ...(cli.subagent === undefined ? [] : ['a subagent’s'])];
  const heard = `${kinds.slice(0, -1).join(', ')} and ${kinds.slice(-1).join('')}`;
  describe(where, () => {
    for (const version of versions) onHost(`hears ${heard} before each runs, and its refusal stops each (${version})`, { timeout: PROOF_MS }, (ctx) => hearsEachCall(ctx, version, cli));
  });
};

export const ALLOW: HookAnswer = { permissionDecision: 'allow' };
export const REFUSE: HookAnswer = { permissionDecision: 'deny', permissionDecisionReason: RULE };
const allows: Judge = () => Promise.resolve(ALLOW);
/** Briefy has no word on the call, so the CLI goes by its own rules. */
export const silent: Judge = () => Promise.resolve(null);
/** Whether the CLI has put a question to the user. */
export const asks = ({ hooks }: Pick<ProofRun, 'hooks'>): boolean => hooks.some((hook) => hook.hook_event_name === 'Notification' && hook.notification_type === 'permission_prompt');
export const callsTo = (hooks: readonly Hook[], file: string): number => hooks.filter((hook) => hook.hook_event_name === 'PreToolUse' && JSON.stringify(hook.tool_input).includes(file)).length;
/** The one call to this file was heard, and it ran. */
export const heardOnce = (run: ProofRun, file: string): Promise<void> => proven(run, () => callsTo(run.hooks, file) === 1 && run.made(file));
/** The CLI asks the user about the call to the file `asked`, and does not run it before. */
export const asksOfIt = async (run: ProofRun): Promise<void> => {
  await proven(run, () => asks(run) || run.over());
  expect([asks(run), run.made('asked')], run.told()).toEqual([true, false]);
};

type Holds = { readonly cli: ProvenCli; readonly calls: readonly Call[]; readonly judge?: Judge };
type Cases = {
  readonly holds: (what: string, on: Holds, check: (run: ProofRun) => Promise<void>) => void;
  /** A question of Briefy's is the user's to answer, and a call it did not take is not made. */
  readonly keepsTo: (cli: ProvenCli, where: string) => void;
  readonly refusesUntaken: (cli: ProvenCli, where: string) => void;
  /** `cardMs`: longer than the CLI gives a hook where it is told nothing else. */
  readonly waitsForCard: (cli: ProvenCli, cardMs: number) => void;
};
/** Cases of one version's sessions, in which the model makes these calls, each allowed where nothing else is said. */
export const casesOf = (version: string): Cases => {
  const holds: Cases['holds'] = (what, { cli, calls, judge = allows }, check) => {
    onHost(`${what} (${version})`, { timeout: PROOF_MS }, (ctx) => inSession(ctx, { version, cli, calls: () => ({ session: calls, inside: [], files: [] }), judge }, check));
  };
  const refusesUntaken: Cases['refusesUntaken'] = (cli, where) => {
    holds(`makes no call that Briefy did not take, and tells the model, ${where}`, { cli, calls: [cli.shell('touch untaken')], judge: () => new Promise(() => undefined) }, async (run) => {
      await proven(run, run.over);
      expect(run.made('untaken'), run.told()).toBe(false);
      expect(JSON.stringify(run.requests)).toContain(UNTAKEN.silent);
    });
  };
  return {
    holds, refusesUntaken,
    keepsTo: (cli, where) => {
      holds(`asks the user where Briefy says to ask, ${where}`, { cli, calls: [cli.shell('touch asked')], judge: () => Promise.resolve({ permissionDecision: 'ask', permissionDecisionReason: NOT_ANSWERING }) }, asksOfIt);
      refusesUntaken(cli, where);
    },
    waitsForCard: (cli, cardMs) => {
      holds('waits for the user’s answer on a card of Briefy’s', { cli, calls: [cli.shell('touch answered')], judge: async (_hook, _made, waiting) => { waiting?.asked(); await sleep(cardMs); return ALLOW; } }, async (run) => {
        await proven(run, () => run.over() && run.made('answered'));
        expect(asks(run), run.told()).toBe(false);
      });
    },
  };
};
