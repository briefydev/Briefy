// Test-only: the app-server of an open Codex worker, stood in for: one call of its model's a turn, put to the hook in its
// home first and then asked about as 0.166.0 and 0.177.1 ask, and a command run as Codex runs one.
import { execFileSync } from 'node:child_process';
import type { ChildProcess, SpawnOptions as ProcessOptions } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { vi } from 'vitest';
import { z } from 'zod';
import { err, ok } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import * as binaries from '../providers/cli-bins.js';
import * as homes from '../providers/login-homes.js';
import * as logins from './openai-plan.js';
import * as catalogs from './codex-room-catalog.js';
import { hooksFileIn } from './codex-hooks.js';
import * as skills from './codex-skills.js';
import { fireHook } from './fixture.js';
import { EndedProcess } from './piped-process-fixture.js';
import { emptyReport } from './report.js';

type Params = Readonly<Record<string, unknown>>;
type Ask = { readonly method: string; readonly params: Params };
/** One call: what the hook is given, its item, and what Codex itself asks about it, in turn. */
export type CodexCall = { readonly tool: string; readonly input: Params; readonly item: Params; readonly asks: readonly Ask[] };
const ID = 'call_1', THREAD = 'thread-1', TURN = 'turn-1';
/** `asks`: what Codex says each time it asks; none where its own check lets the call run. */
export const shellCall = (command: string, ...asks: readonly Params[]): CodexCall => ({
  tool: 'Bash', input: { command }, item: { type: 'commandExecution', id: ID, command, status: 'inProgress' },
  asks: asks.map((params) => ({ method: 'item/commandExecution/requestApproval', params: { itemId: ID, command: `/bin/zsh -c ${quoted(command)}`, commandActions: [{ type: 'unknown', command }], ...params } })),
});
/** A patch that adds a file, and takes the one `gone` names away. */
export const patchCall = (path: string, gone?: string): CodexCall => ({
  tool: 'apply_patch', input: { command: `*** Begin Patch\n*** Add File: ${path}\n+x\n${gone === undefined ? '' : `*** Delete File: ${gone}\n`}*** End Patch\n` },
  item: { type: 'fileChange', id: ID, status: 'inProgress', changes: [{ path, kind: { type: 'add' }, diff: '' }, ...(gone === undefined ? [] : [{ path: gone, kind: { type: 'delete' }, diff: '' }])] }, asks: [{ method: 'item/fileChange/requestApproval', params: { itemId: ID } }],
});
export const toolCall = (server: string, tool: string): CodexCall => ({
  tool: `mcp__${server}__${tool}`, input: {}, item: { type: 'mcpToolCall', id: ID, server, tool, arguments: {}, status: 'inProgress' },
  asks: [{ method: 'mcpServer/elicitation/request', params: { serverName: server, _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: {} } } }],
});

/** A call that Codex itself asks nobody about. */
export const otherCall = (tool: string, input: Params, type: string): CodexCall => ({ tool, input, item: { type, id: ID, status: 'inProgress' }, asks: [] });
/** The model's own ask for more access than its sandbox gives. */
export const accessCall = (permissions: Params, reason: string): CodexCall => ({
  ...otherCall('request_permissions', { permissions }, 'dynamicToolCall'), asks: [{ method: 'item/permissions/requestApproval', params: { itemId: ID, reason, permissions } }],
});

type Settings = { /** The version this Codex says; null where it says none. */ readonly version?: string | null; /** A request it answers with an error. */ readonly fails?: string; /** A request it never answers. */ readonly silent?: string; readonly config?: Params; readonly layers?: readonly unknown[]; readonly requirements?: Params; /** How this Codex lists the hook in the worker's home, where it does not run it. */ readonly unrun?: { readonly enabled: boolean; readonly trustStatus: string } };
type Script = Settings & { readonly calls?: readonly (CodexCall | null)[]; /** The thread that makes the calls: the worker's own, or a sub-agent's. */ readonly by?: string; /** What the server says while a turn runs. */ readonly during?: (tell: (method: string, params: Params) => void) => void };
const HOOKS = z.object({ hooks: z.object({ PreToolUse: z.tuple([z.object({ hooks: z.tuple([z.object({ command: z.string() })]) })]) }) });
const VERDICT = z.object({ hookSpecificOutput: z.object({ permissionDecision: z.string(), permissionDecisionReason: z.string().optional(), updatedInput: z.object({ command: z.string() }).optional() }) });
const SHELL = z.object({ config: z.object({ shell_environment_policy: z.object({ set: z.record(z.string(), z.string()) }) }) });
const WIRE = z.object({ id: z.unknown().optional(), method: z.string().optional(), params: z.record(z.string(), z.unknown()).default({}), result: z.record(z.string(), z.unknown()).optional() });

/** One start of it: what it was asked, and what its calls came to. */
export class CodexServer extends EndedProcess {
  readonly asked: { readonly method: string; readonly params: Params }[] = [];
  /** What became of each call: the hook's reason, its answer to Codex's ask, or what the command gave. */
  readonly said: string[] = [];
  private readonly waiting = new Map<unknown, (reply: Params) => void>();
  private thread: unknown;
  private asks = 0;
  private turns = 0;
  constructor(private readonly script: Script, /** What it was started with. */ readonly args: readonly string[], private readonly options: ProcessOptions) {
    super();
    createInterface({ input: this.stdin }).on('line', (line) => {
      const { id, method, params, result } = WIRE.parse(JSON.parse(line));
      if (method === undefined) { this.waiting.get(id)?.(result ?? {}); return; }
      this.asked.push({ method, params });
      if (id === undefined) return;
      if (method.startsWith('thread/') && 'approvalPolicy' in params) this.thread = params;
      this.answer(id, method, params);
      if (method === 'turn/interrupt') this.tell('turn/completed', { threadId: params['threadId'], turn: { id: params['turnId'], status: 'interrupted' } });
    });
  }
  named(method: string): readonly Params[] { return this.asked.filter((a) => a.method === method).map((a) => a.params); }
  tell(method: string, params: Params): void { this.write({ method, params: { threadId: THREAD, ...params } }); }
  private write(message: unknown): void { this.stdout.write(`${JSON.stringify(message)}\n`); }
  private answer(id: unknown, method: string, params: Params): void {
    if (method === this.script.silent) return;
    this.write(method === this.script.fails ? { id, error: { code: -32_000, message: 'not now' } } : { id, result: this.replyTo(method, params) });
    if (method === 'turn/start') void this.turn();
  }
  private hooksFile(): string { return hooksFileIn(this.options.env?.['CODEX_HOME'] ?? ''); }
  private replyTo(method: string, params: Params): Params {
    const { config = {}, layers = [], requirements = null, unrun = { enabled: true, trustStatus: 'trusted' } } = this.script;
    const hook = { key: 'briefy', eventName: 'preToolUse', source: 'user', sourcePath: realpathSync(this.hooksFile()), ...unrun };
    const opened = { thread: { id: THREAD }, approvalPolicy: params['approvalPolicy'], sandbox: { type: 'workspaceWrite', networkAccess: false } };
    return { 'config/read': { config, layers }, 'configRequirements/read': { requirements }, 'hooks/list': { data: [{ hooks: [hook] }] }, 'thread/start': opened, 'thread/resume': opened, 'turn/start': { turn: { id: TURN } } }[method] ?? {};
  }
  private ask({ method, params }: Ask, threadId: string): Promise<Params> {
    const id = `ask-${String(this.asks += 1)}`;
    this.write({ id, method, params: { threadId, turnId: TURN, ...params } });
    return new Promise((resolve) => { this.waiting.set(id, resolve); });
  }
  /** The hook's word on a call: why it does not run, or the call as it runs. */
  private async hooked({ tool, input }: CodexCall): Promise<{ readonly why: string } | { readonly input: Params }> {
    const { hooks: { PreToolUse: [{ hooks: [{ command }] }] } } = HOOKS.parse(JSON.parse(readFileSync(this.hooksFile(), 'utf8'))), cwd = isObject(this.thread) ? this.thread['cwd'] : '';
    const out = await fireHook(command, { session_id: THREAD, turn_id: TURN, transcript_path: '/rollout.jsonl', cwd, hook_event_name: 'PreToolUse', model: 'm', permission_mode: 'default', tool_name: tool, tool_input: input, tool_use_id: ID });
    if (out === '') return { input };
    const { permissionDecision, permissionDecisionReason = '', updatedInput } = VERDICT.parse(JSON.parse(out)).hookSpecificOutput;
    return permissionDecision === 'deny' ? { why: permissionDecisionReason } : { input: updatedInput ?? input };
  }
  private async make(call: CodexCall, threadId: string): Promise<void> {
    const hooked = await this.hooked(call);
    if ('why' in hooked) { this.said.push(hooked.why); return; }
    this.tell('item/started', { threadId, item: call.item });
    let runs = true;
    for (const ask of call.asks) {
      const reply = await this.ask(ask, threadId);
      this.said.push(JSON.stringify(reply));
      runs = !['decline', 'cancel'].some((no) => no === reply['decision'] || no === reply['action']);
      if (!runs) break;
    }
    if (runs && call.tool === 'Bash') {
      const { set } = SHELL.parse(this.thread).config.shell_environment_policy;
      this.said.push(execFileSync('/bin/sh', ['-c', String(hooked.input['command'])], { env: { ...this.options.env, ...set }, encoding: 'utf8' }));
    }
    this.tell('item/completed', { threadId, item: { ...call.item, status: runs ? 'completed' : 'declined' } });
  }
  private async turn(): Promise<void> {
    const { calls = [], by = THREAD, during } = this.script, call = calls[this.turns];
    this.turns += 1;
    this.tell('turn/started', { turn: { id: TURN } });
    during?.((method, params) => { this.tell(method, params); });
    if (call !== undefined && call !== null) await this.make(call, by);
    this.tell('item/completed', { item: { id: 'report', type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(emptyReport({ summary: 'done' })) } });
    this.tell('turn/completed', { turn: { id: TURN, status: 'completed', items: [], error: null } });
  }
}

const next: { script: Script; readonly started: CodexServer[] } = { script: {}, started: [] };
/** The stand-in, where `args` start an app-server; else null, and the program runs as it is. */
export const codexServerFor = (args: readonly string[], options: ProcessOptions): ChildProcess | null => {
  if (!args.includes('app-server')) return null;
  const server = new CodexServer(next.script, args, options);
  next.started.push(server);
  return server;
};
/** Every start from here follows `script`; the list it gives holds them as they come. Nothing of the user's own Codex is read. */
export const codexServers = (script: Script): readonly CodexServer[] => {
  next.script = script; next.started.length = 0;
  vi.spyOn(binaries, 'codexBinary').mockReturnValue(ok('/opt/codex/bin/codex'));
  vi.spyOn(binaries, 'cliVersion').mockResolvedValue(script.version === null ? err('no answer') : ok(script.version ?? '0.177.1'));
  vi.spyOn(catalogs, 'readRoomCatalog').mockResolvedValue(ok('{"models":[]}'));
  vi.spyOn(homes, 'codexHome').mockReturnValue('/nobody/.codex');
  vi.spyOn(logins, 'codexOnToken').mockReturnValue({ config: {}, env: { BRIEFY_OPENAI_TOKEN: 'placeholder' }, forget: () => undefined });
  vi.spyOn(skills, 'handSkills').mockResolvedValue([]);
  return next.started;
};
