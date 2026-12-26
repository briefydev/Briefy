// What `scripts/stop-timed.mts` times a stop on: the real CLIs through the chat's own providers, and a key's turn through
// `runTurn`, all against a stand-in model on loopback, with homes of the run's own and no login.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { delimiter, dirname, join } from 'node:path';
import { bodyOf } from '../browser/channel.js';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { isObject, recordOf } from '../core/schema.js';
import { runTurn } from '../harness/turn.js';
import { eventStream, type StreamedEvent } from '../workers/fixture.js';
import { portOf } from '../workers/mask-fixture.js';
import { anthropicProvider } from './anthropic.js';
import { installedWith } from './claude-binary.js';
import { claudeChatProvider } from './claude-chat.js';
import { wholeHarness } from './claude-own.js';
import { claudeExecutable, cliVersion, codexBinary } from './cli-bins.js';
import { codexThreadProvider } from './codex-thread.js';
import type { ManagedTool, OwnDoor, Provider, ToolAnswer } from './types.js';

/** A tool that ignores its signal outlasts the 10 s a session waits for a stopped turn. */
const HOLD_MS = 12_000;
const WORD_MS = 50;
const HTTP = { ok: 200, notFound: 404 } as const;
const PREFIX = 'You answer in short.';
const KEY_MODEL = 'claude-opus-5-5';
const MOST_TOKENS = 1000;

type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> | string };
export type Reply = 'words' | 'thought' | 'done' | Call;
/** One vendor's stream, a piece at a time. */
type Wire = { readonly opens: readonly StreamedEvent[]; readonly thinks: readonly StreamedEvent[]; readonly speaks: readonly StreamedEvent[]; readonly word: StreamedEvent; readonly done: readonly StreamedEvent[]; readonly calls: (call: Call, id: string) => readonly StreamedEvent[] };

const block = (content: Readonly<Record<string, unknown>>, delta: Readonly<Record<string, unknown>>): readonly StreamedEvent[] => [
  { type: 'content_block_start', index: 0, content_block: content }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 },
];
const closing = (reason: string): readonly StreamedEvent[] => [{ type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }];
const TEXT = { type: 'text', text: '' };
const MESSAGES: Wire = {
  opens: [{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: KEY_MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }],
  thinks: [{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }],
  speaks: [{ type: 'content_block_start', index: 0, content_block: TEXT }],
  word: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'word ' } },
  done: [...block(TEXT, { type: 'text_delta', text: 'done' }), ...closing('end_turn')],
  calls: ({ name, input }, id) => [...block({ type: 'tool_use', id, name, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(input) }), ...closing('tool_use')],
};

const completed = (item: Readonly<Record<string, unknown>>): readonly StreamedEvent[] => [
  { type: 'response.output_item.done', output_index: 0, item },
  { type: 'response.completed', response: { id: 'r', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
];
const adds = (item: Readonly<Record<string, unknown>>): readonly StreamedEvent[] => [{ type: 'response.output_item.added', output_index: 0, item }];
const RESPONSES: Wire = {
  opens: [{ type: 'response.created', response: { id: 'r' } }],
  thinks: adds({ type: 'reasoning', id: 'rs1', summary: [] }),
  speaks: adds({ type: 'message', id: 'm1', role: 'assistant', status: 'in_progress', content: [] }),
  word: { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'word ' },
  done: completed({ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done' }] }),
  calls: ({ name, input }, id) => completed({ type: 'custom_tool_call', id: `ct${id}`, call_id: id, name, status: 'completed', input }),
};

/** The lines this script sends name themselves, so a request says which line it answers: the last one it holds. */
const LINE = /(?:go|next|also)-\w+-\w+-\d+\./gu;
export type Model = { readonly url: string; readonly answers: (line: string, reply: Reply) => void; /** When the first request for a line came. */ readonly asked: (line: string) => Promise<number> };

/** The model stood in. `workers/fixture.ts standIn` ends every answer at once; a stop needs one that is still open. */
const standInModel = async (): Promise<Model> => {
  const replies = new Map<string, Reply>(), came = new Map<string, PromiseWithResolvers<number>>();
  let calls = 0;
  const at = (line: string): PromiseWithResolvers<number> => {
    const known = came.get(line) ?? Promise.withResolvers<number>();
    came.set(line, known);
    return known;
  };
  const replyTo = (body: Readonly<Record<string, unknown>>): Reply => {
    // A CLI's request beside the turn (a title) offers the model no tool.
    if ('messages' in body && !(Array.isArray(body['tools']) && body['tools'].length > 0)) return 'done';
    const line = [...JSON.stringify(body['messages'] ?? body['input'] ?? '').matchAll(LINE)].at(-1)?.[0] ?? '';
    at(line).resolve(performance.now());
    const reply = replies.get(line) ?? 'done';
    replies.delete(line);
    return reply;
  };
  const speak = (res: ServerResponse, wire: Wire, reply: Reply): void => {
    const write = (events: readonly StreamedEvent[]): void => { res.write(eventStream(events).body); };
    res.writeHead(HTTP.ok, { 'content-type': 'text/event-stream' });
    write(wire.opens);
    if (reply === 'thought') { write(wire.thinks); return; }
    if (reply === 'words') {
      write(wire.speaks);
      const words = setInterval(() => { write([wire.word]); }, WORD_MS);
      res.once('close', () => { clearInterval(words); });
      return;
    }
    write(reply === 'done' ? wire.done : wire.calls(reply, `call_${String(calls += 1)}`));
    res.end();
  };
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { pathname } = new URL(req.url ?? '/', 'http://model'), raw = await bodyOf(req, Number.MAX_SAFE_INTEGER);
    const parsed = recordOf(raw), body = isObject(parsed) ? parsed : {};
    if (pathname.endsWith('/count_tokens')) { res.writeHead(HTTP.ok, { 'content-type': 'application/json' }).end('{"input_tokens":10}'); return; }
    if (req.method !== 'POST' || !(pathname.endsWith('/messages') || pathname.endsWith('/responses'))) { res.writeHead(HTTP.notFound).end(); return; }
    speak(res, pathname.endsWith('/messages') ? MESSAGES : RESPONSES, replyTo(body));
  };
  const port = await portOf(createServer((req, res) => { void answer(req, res); }));
  return { url: `http://127.0.0.1:${String(port)}`, answers: (line, reply) => { replies.set(line, reply); }, asked: (line) => at(line).promise };
};

/** What the tool call of the run now does: its start is told, and it ends on its signal or holds on past it. */
export type Held = { begun: () => void; ends: boolean; signalled: boolean };
const holding = (held: Held, signal: AbortSignal | undefined): Promise<ToolAnswer> => new Promise((resolve) => {
  const end = (): void => { resolve(ok('held')); };
  setTimeout(end, HOLD_MS);
  signal?.addEventListener('abort', () => { held.signalled = true; if (held.ends) end(); }, { once: true });
  held.begun();
});
const HOLD: ManagedTool = { name: 'hold', description: 'Holds for a while.', inputSchema: { type: 'object', properties: {} }, shape: {} };

const folder = (root: string, name: string): string => { const dir = join(root, name); mkdirSync(dir); return dir; };

type Saying = { readonly signal?: AbortSignal; readonly heard?: () => void };
/** One chat on one path. `say` runs a line to its turn's end and gives why it failed, or nothing. */
export type Chat = { readonly say: (line: string, o?: Saying) => Promise<string>; readonly steer: (line: string) => Promise<boolean>; readonly renew: () => Promise<void> };
export type Path = { readonly name: string; readonly open: (lane: string, held: Held) => Chat; readonly hold: Call; readonly shell?: (command: string) => Call };

const chatOf = (open: () => Provider): Chat => {
  let provider = open();
  return {
    say: async (line, { signal, heard } = {}) => {
      let why = '';
      for await (const e of provider.stream({ model: 'default', prefix: PREFIX, messages: [{ role: 'user', content: line }], tools: [], maxOutputTokens: MOST_TOKENS }, signal)) {
        if (e.type === 'delta') heard?.();
        if (e.type === 'error') why = e.message;
      }
      return why;
    },
    steer: async (line) => (await provider.steer?.(line, line)) === true,
    renew: async () => { const old = provider; provider = open(); await old.close(); },
  };
};
/** The chat's own harness with every call let through, outside Briefy's sandbox, as the user's own lines run. */
const door: OwnDoor = { permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined };

const claude = (root: string): Path => ({
  name: 'claude',
  hold: { name: 'mcp__briefy__hold', input: {} },
  shell: (command) => ({ name: 'Bash', input: { command, description: 'Waits' } }),
  open: (lane, held) => {
    const cwd = folder(root, `claude-${lane}`);
    return chatOf(() => claudeChatProvider({
      model: 'default', prefix: PREFIX, cwd, effort: 'none', thinks: true, on: { resume: null }, tools: [HOLD],
      dispatch: (_name, _input, signal) => holding(held, signal), harness: wholeHarness(door, PREFIX, cwd),
    }, installedWith(() => ({ ANTHROPIC_AUTH_TOKEN: 'stand-in' }))));
  },
});
const codex = (root: string): Path => ({
  name: 'codex',
  hold: { name: 'exec', input: 'text(JSON.stringify(await tools.mcp__briefy__hold({})));' },
  shell: (command) => { const text = JSON.stringify(command); return { name: 'exec', input: `text(JSON.stringify(await (tools.exec_command ? tools.exec_command({ cmd: ${text} }) : tools.shell_command({ command: ${text} }))));` }; },
  open: (lane, held) => {
    const cwd = folder(root, `codex-${lane}`);
    return chatOf(() => codexThreadProvider({ model: null, prefix: PREFIX, cwd, tools: [HOLD], dispatch: (_name, _input, signal) => holding(held, signal), own: door }));
  },
});
const key = (): Path => ({
  name: 'key',
  hold: { name: 'hold', input: {} },
  open: (_lane, held) => {
    const provider = anthropicProvider('stand-in');
    return {
      say: async (line, { signal, heard } = {}) => {
        const bus = createBus();
        bus.subscribe((e) => { if (e.type === 'turn.delta') heard?.(); });
        const r = await runTurn({
          turnId: 't1', kind: 'chat', input: line, provider, history: [], bus, dispatcher: { call: () => holding(held, signal) }, ...(signal === undefined ? {} : { signal }),
          request: { model: KEY_MODEL, prefix: PREFIX, tools: [HOLD], maxOutputTokens: MOST_TOKENS, effort: 'none' },
        });
        return r.ok ? '' : r.error;
      },
      steer: () => Promise.resolve(false),
      renew: () => Promise.resolve(),
    };
  },
});

export type Stand = { readonly model: Model; /** The CLIs, each with a shell of its own. */ readonly clis: readonly Path[]; readonly key: Path; readonly versions: readonly string[] };

/** The three paths on one stand-in model, every home of theirs under `root`. */
export const standFor = async (root: string): Promise<Stand> => {
  const model = await standInModel(), codexHome = folder(root, 'codex');
  Object.assign(process.env, {
    CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: folder(root, 'claude'), ANTHROPIC_BASE_URL: model.url, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // The stand-in calls the tool at once, which a CLI that lists its tools late would refuse.
    ENABLE_TOOL_SEARCH: 'false',
  });
  writeFileSync(join(codexHome, 'config.toml'), `model = "gpt-6.1-sol"\nmodel_provider = "stand"\n[model_providers.stand]\nname = "stand"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
  const { pathToClaudeCodeExecutable: claudeFile } = claudeExecutable(), codexFile = codexBinary();
  if (claudeFile === undefined || !codexFile.ok) throw new Error('both CLIs beside the installed SDKs are needed: npm ci');
  // The chat's driver runs the `claude` it finds on the PATH.
  process.env['PATH'] = [dirname(claudeFile), process.env['PATH'] ?? ''].join(delimiter);
  const versions = await Promise.all([claudeFile, codexFile.value].map(async (file) => { const v = await cliVersion(file); return `${file}: ${v.ok ? v.value : v.error}`; }));
  return { model, versions, clis: [claude(root), codex(root)], key: key() };
};
