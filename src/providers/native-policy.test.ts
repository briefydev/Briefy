// Native startup refuses unsupported values and linked config before any inspection process can run.
import { describe, expect, it, vi, type TestContext } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { profileSafety, profileStamp, nativePolicy } from './native-policy.js';
import { standIn, tempDir, tempRepo } from '../workers/fixture.js';
import { needs, onHost } from '../workers/jail-fixture.js';
import { onPath, shippedCodex } from './cli-bins.js';
import { NATIVE_RUNTIME_IDENTITY, nativeRuntime, verifyRuntime } from './native-runtime.js';
import * as sockets from './codex-socket.js';
import { nativeOwner, stopNativeOwner } from './native-owner.js';
import { codexDynamicSettings } from './codex-dynamic.js';
import { codexThreadProvider } from './codex-thread.js';
import type { AppServer } from './codex-app.js';
import { err, ok } from '../core/result.js';
import { configFlags } from '../workers/openai-plan.js';
import { collectText } from './stream.js';
import { nativeExecutor, type ExecutorExit } from '../workers/native-executor.js';
import * as pids from '../pid.js';
import { jailFor } from '../workers/jail.js';
import type { SpawnOptions } from '../workers/adapter.js';
import * as processes from 'node:child_process';
import * as channels from '../browser/channel.js';
import { rawSpawn } from '../workers/fixture.js';
import { nativeFence, pipedNativeProcess, scriptedNativeServer } from '../workers/native-fixture.js';
import { nativeSlot } from '../workers/native-slot.js';
import { openNativeLease, retireNativeLease } from '../workers/native-lease.js';
import * as logging from '../core/log.js';
import { createBus, stampedSchema, type Stamped } from '../core/events.js';
import { freshStore } from '../harness/fixture.js';
import { fakeDone } from '../harness/completion-fixture.js';
import { recordExecutorExit, rowNews } from '../harness/row-news.js';
import { boardRowOf } from '../harness/board-list.js';
import { openStore, taskIn } from '../memory/store.js';
import { recordOf } from '../core/schema.js';
import { recordLog } from '../harness/keep-log.js';
import { formOf } from '../ui/forms.js';
import { marked } from '../engine/resume-room.js';

vi.mock('node:child_process', async (load) => {
  const actual = await load<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const execFile = vi.fn(actual.execFile);
  Object.defineProperty(execFile, promisify.custom, { value: vi.fn().mockImplementation(promisify(actual.execFile)) });
  return { ...actual, execFile };
});

/** A one-pixel PNG. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const sse = (o: Readonly<Record<string, unknown>>): string => `event: ${String(o['type'])}\ndata: ${JSON.stringify(o)}\n\n`;
const USAGE = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
/** What the tool calls gave back, as a request carries them to the model. */
const givenBack = (body: Readonly<Record<string, unknown>> | undefined): unknown[] => (Array.isArray(body?.['input']) ? (body['input'] as { readonly type?: string; readonly output?: unknown }[]) : []).filter((i) => i.type === 'function_call_output').map((i) => i.output);
/** The model stood in: it makes each call in turn, then ends the turn. */
const calling = (name: string, calls: readonly Readonly<Record<string, unknown>>[]): ReturnType<typeof standIn> => standIn(({ body }) => {
  const n = givenBack(body).length, call = calls[n];
  const item = call === undefined
    ? { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'seen' }] }
    : { type: 'function_call', id: `fc${String(n)}`, call_id: `c${String(n)}`, name, status: 'completed', arguments: JSON.stringify(call) };
  return { status: 200, type: 'text/event-stream', body: [{ type: 'response.created', response: { id: 'r' } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id: 'r', usage: USAGE, output: [item] } }].map(sse).join('') };
});
/** One turn of `thread`, run to its end. */
const oneTurn = async (server: AppServer, thread: string, text: string): Promise<void> => {
  const ended = new Promise<void>((resolve) => { server.watch((n) => { if (n.method === 'turn/completed') resolve(); }); });
  expect((await server.call('turn/start', { threadId: thread, input: [{ type: 'text', text }] })).ok).toBe(true);
  await ended;
};
/** Whether the Codex this machine finds is the pinned release, byte for byte: what `nativeRuntime` copies from. */
const pinnedHere = async (): Promise<boolean> => {
  const entry = onPath('codex');
  const source = entry === null ? shippedCodex() : shippedCodex(await realpath(entry));
  return source !== null && (await verifyRuntime(source, NATIVE_RUNTIME_IDENTITY.sha256)).ok;
};
/** CI installs the pinned release beside its Apple Silicon tests (`ci.yml`): there a missing one fails the case. */
const INSTALLED_FOR_US = process.env['CI'] === 'true';
/** A case that starts the pinned runtime itself, asked before it starts anything: the platform the native login is
 *  proven on, and the exact release found. Another Codex on a developer's machine leaves the case out, said so. */
const needsPinned = async (ctx: Pick<TestContext, 'skip'>): Promise<void> => {
  needs(ctx, {
    'macOS on Apple Silicon': process.platform === 'darwin' && process.arch === 'arm64',
    [`Codex ${NATIVE_RUNTIME_IDENTITY.version} on the PATH`]: INSTALLED_FOR_US || await pinnedHere(),
  });
};
/** The pinned runtime's owner on a fresh profile, under the startup policy, its model at `base`. */
const policyOwner = async (base: string, launch?: (bin: string) => Promise<string>): Promise<{ readonly bin: string; readonly profile: string; readonly server: AppServer }> => {
  const runtime = await nativeRuntime(await tempDir());
  if (!runtime.ok) throw new Error(runtime.error);
  const profile = await tempDir();
  await writeFile(join(profile, 'config.toml'), '');
  const policy = await nativePolicy(runtime.value.bin, profile);
  if (!policy.ok) throw new Error(policy.error);
  const owner = await nativeOwner({ profile, bin: launch === undefined ? runtime.value.bin : await launch(runtime.value.bin), generation: runtime.value.generation, config: { ...policy.value.config, model_provider: 'stand', model_providers: { stand: { name: 'stand', base_url: base, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false, request_max_retries: 0, stream_max_retries: 0 } } } });
  if (!owner.ok) throw new Error(owner.error);
  return { bin: runtime.value.bin, profile, server: owner.value };
};

/** The real row writer and row-news path, with no turn observing the process. */
const exitRecording = async () => {
  const database = join(await tempDir(), 'executor-exit.sqlite');
  const store = freshStore(database), bus = createBus((event) => store.nextSeq(event)), events: Stamped[] = [];
  let closed = false;
  store.ensureTask('1', 'retain executor exit evidence', 'implement');
  store.updateTask('1', { repo: '/executor' });
  const off = rowNews(store, bus, () => true);
  bus.subscribe((event) => { events.push(event); });
  const onExecutorExit = vi.fn<NonNullable<SpawnOptions['onExecutorExit']>>((exit) => {
    recordExecutorExit({ store, bus }, { workerId: 'raw-1', taskId: '1', mode: 'implement' }, exit);
  });
  return {
    onExecutorExit,
    verify: (expected: ExecutorExit): void => {
      const alerts = events.flatMap((event) => event.type === 'task.alert' ? [event] : []);
      // An end Briefy asked for is kept on the row only; an unexpected one is also said, once.
      const meant = ['caller', 'lease-retired', 'owner-ended'].includes(expected.closedBy);
      const line = `${expected.closedBy} · code ${String(expected.code)} · signal ${expected.signal ?? 'none'}`;
      expect(alerts.map((event) => event.detail)).toEqual(meant ? [] : [`Executor ended · ${line}`]);
      // Later activity and task outcomes cannot erase the retained process evidence.
      expect(fakeDone(store, '1', { summary: 'work complete', lastAction: '' }).ok).toBe(true);
      const row = taskIn(store, '1');
      expect(row).toMatchObject({ state: 'done', summary: 'work complete' });
      const saved = row?.executorExit ?? '';
      expect(recordOf(saved)).toMatchObject({ workerId: 'raw-1', ...expected });
      if (!meant) expect(alerts[0]?.why).toBe(saved);
      // The board carries the one line, never the output tails the kept row holds.
      expect(events.filter((event) => event.type === 'task.row')).toMatchObject([{
        type: 'task.row', taskId: '1', row: { executorExit: line },
      }]);
      expect(store.tasksIn('/executor')).toMatchObject({ ok: true, value: { rows: [{ executorExit: saved }] } });
      store.close(); closed = true;
      const reopened = freshStore(database);
      try {
        const restored = taskIn(reopened, '1');
        if (restored === undefined) throw new Error('executor task row missing after reopen');
        expect(boardRowOf(restored, undefined).executorExit).toBe(line);
      } finally { reopened.close(); }
    },
    close: (): void => { off(); if (!closed) store.close(); },
  };
};

describe('the native Codex startup policy', () => {
  it.each([true, false])('reports exit evidence when the row and event store cannot write (persisted: %s)', async (persisted) => {
    const database = join(await tempDir(), 'readonly.sqlite');
    const writer = freshStore(database);
    writer.ensureTask('1', 'retain executor exit evidence', 'implement');
    // A kept event before the store stopped writing: a client attaching now holds it in its tail.
    const kept = createBus((event) => writer.nextSeq(event)).emit({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'kept before the store stopped writing' });
    writer.close();
    if (kept === null) throw new Error('the writable store kept no event');
    const opened = openStore(database, undefined, { reading: true });
    if (!opened.ok) throw opened.error;
    const store = opened.value, events: Stamped[] = [], other: Stamped[] = [];
    const forwarded = vi.fn();
    // Built as the daemon builds it (`boot.ts`): a store that cannot write from the start never tells a whole seq.
    const root = createBus((event) => store.nextSeq(event), forwarded, { told: store.lastSeq() }), bus = root.forRepo('/executor');
    const transcript = recordLog(store, root, { persisted });
    const append = vi.spyOn(store, 'appendEvent'), update = vi.spyOn(store, 'updateTask');
    root.subscribe((event) => { events.push(event); });
    root.forRepo('/other').subscribe((event) => { other.push(event); });
    const exit: ExecutorExit = { code: null, signal: 'SIGKILL', closedBy: 'health-timeout', error: null, stdout: 'last stdout\n', stderr: 'executor stopped\n', outputComplete: true };
    try {
      recordExecutorExit({ store, bus }, { workerId: 'warm', taskId: null, mode: 'implement' }, exit);
      expect(update).not.toHaveBeenCalled();
      expect(() => { recordExecutorExit({ store, bus }, { workerId: 'worker', taskId: '1', mode: 'implement' }, exit); }).not.toThrow();
      expect(events).toMatchObject([{ type: 'task.alert', repo: '/executor', taskId: '1' }]);
      const alert = events[0];
      const why = alert?.type === 'task.alert' ? alert.why ?? '' : '';
      expect(recordOf(why)).toMatchObject({ workerId: 'worker', ...exit });
      expect(formOf(stampedSchema.parse(alert))).toMatchObject({
        why, subject: 'Executor exit evidence could not be saved: attempt to write a readonly database',
      });
      const marks = { seq: 7, at: 1 };
      marked(marks, events);
      expect(marks).toEqual({ seq: 7, at: 1 });
      // A client attaching while it arrives keeps what is heard past its tail (`attach.ts fetchAttachment`): the
      // unsaved alert sorts after the kept event and before the next counted seq, or it is lost to that client.
      const tail = store.events('1', 10);
      const read = (tail.ok ? tail.value : []).reduce((top, e) => Math.max(top, e.seq), -1);
      expect(read).toBe(kept.seq);
      expect(events.filter((e) => e.seq > read)).toEqual([alert]);
      expect(alert?.seq).toBeLessThan(kept.seq + 1);
      recordExecutorExit({ store, bus }, { workerId: 'next-worker', taskId: '1', mode: 'implement' }, exit);
      expect(events).toHaveLength(2);
      expect(events[1]?.seq).not.toBe(alert?.seq);
      expect(other).toEqual([]);
      expect(append).not.toHaveBeenCalled();
      expect(forwarded).not.toHaveBeenCalled();
      expect(store.events('1', 10)).toMatchObject({ ok: true, value: [{ type: 'task.alert', seq: kept.seq }] });
    } finally { transcript.close(); }
  });

  it.each([
    { scope: 'executor', when: 'before' }, { scope: 'executor', when: 'during' },
    { scope: 'slot', when: 'before' }, { scope: 'slot', when: 'during' },
  ])('finishes $scope teardown and reports group failure on exit $when close', async ({ scope, when }) => {
    const child = pipedNativeProcess();
    const { code, signal, closedBy } = when === 'before'
      ? { code: 17, signal: null, closedBy: 'external' as const }
      : { code: null, signal: 'SIGTERM' as const, closedBy: 'caller' as const };
    const exit = (): void => {
      child.stdout.end('last stdout\n');
      child.stderr.write(`${'older output\n'.repeat(1000)}before exit\n`);
      child.exitCode = code; child.emit('exit', code, signal);
      queueMicrotask(() => {
        child.stderr.end('last stderr after exit\n');
        child.emit('close', code, signal);
      });
    };
    const logged = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    const recording = await exitRecording();
    const peerClose = vi.fn(), bridgeClose = vi.fn(() => {
      if (when === 'during') exit();
      return Promise.resolve();
    });
    vi.spyOn(processes, 'spawn').mockReturnValueOnce(child);
    vi.spyOn(channels, 'listenChannel').mockImplementationOnce((options) => {
      options.onPeer({ origin: '', path: '/', send: () => undefined, close: peerClose, onText: () => undefined, onClose: () => undefined });
      return Promise.resolve(ok({ port: 1, close: bridgeClose }));
    });
    const o = rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') });
    const failure = Object.assign(new Error('executor group signal refused'), { code: 'EPERM' });
    vi.spyOn(pids, 'endedGroup').mockResolvedValue(false);
    vi.spyOn(process, 'kill').mockImplementation(() => { throw failure; });
    const fenceClose = nativeFence();
    const server = scriptedNativeServer();
    try {
      const options = { ...o, onExecutorExit: recording.onExecutorExit, vendorHome: await tempDir(), jail: { ...o.jail, backend: 'seatbelt' as const, wrapWorker: (file: string, args: readonly string[]) => ({ file, args }) } };
      const executor = scope === 'slot'
        ? await nativeSlot(options, { bin: '/stand-in/executor', profile: o.cwd, server })
        : await nativeExecutor(options, '/stand-in/executor');
      if (!executor.ok) throw new Error(executor.error);
      if (when === 'before') expect(exit).not.toThrow();
      await expect(executor.value.close()).rejects.toThrow('executor group signal refused');
      const expected: ExecutorExit = {
        code, signal, closedBy, error: null,
        stdout: 'last stdout\n', stderr: `${'older output\n'.repeat(5)}before exit\nlast stderr after exit\n`, outputComplete: true,
      };
      expect(await executor.value.gone).toEqual(expected);
      expect(recording.onExecutorExit).toHaveBeenCalledExactlyOnceWith(expected);
      recording.verify(expected);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]?.[0]).toContain(`"workerId":"${o.workerId}"`);
      expect(logged.mock.calls[0]?.[0]).toContain(`"code":${String(code)},"signal":${JSON.stringify(signal)}`);
      expect(logged.mock.calls[0]?.[0]).toContain('"stderr":"older output\\nolder output\\nolder output\\nolder output\\nolder output\\nbefore exit\\nlast stderr after exit\\n"');
      expect(executor.value.alive()).toBe(false);
      expect(peerClose).toHaveBeenCalledTimes(1);
      expect(bridgeClose).toHaveBeenCalledTimes(1);
      expect(child.stdout.listenerCount('data')).toBe(0);
      if (scope === 'slot') expect(fenceClose).toHaveBeenCalledTimes(1);
    } finally { recording.close(); child.emit('error', new Error('fixture cleanup')); vi.restoreAllMocks(); }
  });

  it('enables worker image viewing, keeps front tools off and preserves command inspection', async () => {
    const inspect = vi.mocked(promisify(execFile));
    const passthrough = inspect.getMockImplementation();
    inspect.mockResolvedValueOnce({ stdout: 'view_image stable true\nshell_tool stable true\nhooks stable true\nimage_generation stable true\n', stderr: '' });
    inspect.mockResolvedValueOnce({ stdout: '{"models":[]}', stderr: '' });
    try {
      const policy = await nativePolicy('/stand-in/codex', await tempDir());
      if (!policy.ok) throw new Error(policy.error);
      const flags = configFlags(policy.value.config).join(' ');
      for (const said of ['--enable view_image', '--enable shell_tool', '--enable unified_exec', '--disable hooks', '--disable code_mode_host', '--disable image_generation']) expect(flags).toContain(said);
      expect(flags).not.toContain('features.');
      for (const mcp of [undefined, true] as const) {
        // The owner says the features its policy names; a chat thread starts from all of them (`codex-sealed.ts onOwner`).
        const call = vi.fn<AppServer['call']>((method) => Promise.resolve(method === 'config/read' ? ok({ config: { features: policy.value.config['features'] }, layers: [] }) : err('startup captured')));
        const server = scriptedNativeServer({ call });
        const front = codexThreadProvider({
          model: null, prefix: '', cwd: process.cwd(), toolOwner: () => 'stand-in-owner-for-this-front-turn',
          native: { before: () => Promise.resolve(ok(undefined)), connect: () => Promise.resolve(ok(server)), ...(mcp === undefined ? {} : { mcp }) },
        });
        try {
          expect(await collectText(front, { model: '', prefix: '', messages: [], tools: [], maxOutputTokens: 1, effort: 'none' }, AbortSignal.timeout(1000))).toEqual(err('codex-thread: startup captured'));
          const start = call.mock.calls.find(([method]) => method === 'thread/start');
          expect(start?.[1]).toMatchObject({ config: { features: {
            view_image: false, shell_tool: false, unified_exec: false, hooks: false, image_generation: false,
          } } });
        } finally { await front.close(); }
      }
    } finally { inspect.mockClear(); }
    expect(inspect.getMockImplementation()).toBe(passthrough);
  });

  onHost('a writable native thread never persists project trust or breaks the next profile validation', async (ctx) => {
    await needsPinned(ctx);
    // No login and no model turn: any provider traffic can reach only a closed loopback port.
    const { profile, server } = await policyOwner('http://127.0.0.1:9/v1');
    const cwd = await tempRepo();
    try {
      for (let lease = 0; lease < 2; lease += 1) {
        const settings = codexDynamicSettings({ cwd, prefix: '', tools: [], effort: 'none', config: {} });
        const opened = await server.call('thread/start', { ...settings, model: 'gpt-6.1-sol', sandbox: 'danger-full-access' });
        expect(opened.ok, opened.ok ? '' : opened.error).toBe(true);
        expect(await readFile(join(profile, 'config.toml'), 'utf8')).toBe('');
        expect((await profileStamp(profile)).ok).toBe(true);
      }
    } finally { expect((await stopNativeOwner(server)).ok).toBe(true); }
  }, 30000);

  // 2026-10-28, after a restart under load 40: the owner's cold start on a grown profile listened after 2.5 s, and the
  // owner was killed at 2 s as "did not start safely" — no native worker could run.
  onHost('waits for an owner slow to listen while it lives', async (ctx) => {
    await needsPinned(ctx);
    const slow = async (bin: string): Promise<string> => {
      const file = join(await tempDir(), 'codex');
      await writeFile(file, `#!/bin/sh\nsleep 3\nexec '${bin}' "$@"\n`);
      await chmod(file, 0o700);
      return file;
    };
    const { server } = await policyOwner('http://127.0.0.1:9/v1', slow);
    expect((await stopNativeOwner(server)).ok).toBe(true);
  }, 30000);

  onHost('takes control from the daemon that started it alone, and keeps its token out of the profile', async (ctx) => {
    await needsPinned(ctx);
    const joins = vi.spyOn(sockets, 'codexSocket');
    const { profile, server } = await policyOwner('http://127.0.0.1:9/v1');
    try {
      const [url = '', token = ''] = joins.mock.lastCall ?? [];
      expect(token).toHaveLength(64);
      expect((await sockets.codexSocket(url, 'b'.repeat(64))).ok).toBe(false);
      expect((await server.call('model/list', {})).ok).toBe(true);
      const kept = (await readdir(profile, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
      expect(kept.length).toBeGreaterThan(0);
      expect((await Promise.all(kept.map(async (file) => [file, (await readFile(file)).includes(token)] as const))).filter(([, has]) => has)).toEqual([]);
    } finally { joins.mockRestore(); expect((await stopNativeOwner(server)).ok).toBe(true); }
  }, 30000);

  // #2300 (2026-10-28): a native worker said "this session cannot display local images" of the frames it drew, and fetched a
  // 12 GB local vision model to look at them — the policy turned `view_image` off with every other feature listed on.
  onHost('lets a native worker view a picture in its checkout, and none its jail keeps from it', async (ctx) => {
    await needsPinned(ctx);
    const cwd = await tempRepo(), closed = await tempDir(), vendor = await tempDir();
    const [inside, outside] = [join(cwd, 'frame.png'), join(closed, 'frame.png')];
    await Promise.all([writeFile(inside, PIXEL), writeFile(outside, PIXEL)]);
    const jail = jailFor({ backend: 'seatbelt', worktree: cwd, writable: [vendor], net: 'none', home: homedir(), denied: [closed], guarded: [], vendor: [vendor] });
    const cat = jail.wrap('/bin/cat', [outside]);
    expect(() => execFileSync(cat.file, [...cat.args], { stdio: 'pipe' })).toThrow();
    const model = await calling('view_image', [{ path: inside }, { path: outside }]);
    const { bin, server } = await policyOwner(`${model.url}/v1`);
    const executor = await nativeExecutor({ cwd, jail, vendorHome: vendor, context: [], port: 0, sessionAuthority: () => ok(undefined) } as unknown as SpawnOptions, bin);
    if (!executor.ok) throw new Error(executor.error);
    try {
      expect((await server.call('environment/add', { environmentId: 'slot', execServerUrl: executor.value.url, authBearerToken: executor.value.token })).ok).toBe(true);
      const opened = await server.call('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'danger-full-access', model: 'gpt-6.1-sol', allowProviderModelFallback: false, environments: [{ environmentId: 'slot', cwd }] });
      const thread = opened.ok ? (opened.value['thread'] as { readonly id: string }).id : opened.error;
      await oneTurn(server, thread, 'look at both frames');
      const [seen, kept] = givenBack(model.heard.at(-1)?.body);
      expect(seen).toEqual([{ type: 'input_image', image_url: `data:image/png;base64,${PIXEL.toString('base64')}` }]);
      expect(String(kept)).toContain('Operation not permitted');
    } finally {
      await executor.value.close();
      expect((await stopNativeOwner(server)).ok).toBe(true);
      model.close();
    }
  }, 60000);

  onHost('tells a native worker of its repo’s packs, and its jailed shell reads the skill named', async (ctx) => {
    await needsPinned(ctx);
    const cwd = await tempRepo(), hidden = await tempDir(), vendor = await tempDir();
    const pack = join(hidden, 'video'), skill = join(pack, 'skills', 'cut-footage', 'SKILL.md');
    await mkdir(join(pack, 'skills', 'cut-footage'), { recursive: true });
    await writeFile(skill, '---\nname: cut-footage\ndescription: Use when the task is to cut clips.\n---\nCUT WITH CARE');
    const jail = jailFor({ backend: 'seatbelt', worktree: cwd, writable: [vendor], net: 'none', home: homedir(), denied: [hidden], shared: [pack], guarded: [], vendor: [vendor] });
    const model = await calling('exec_command', [{ cmd: `cat '${skill}'` }]);
    const { bin, profile, server } = await policyOwner(`${model.url}/v1`);
    try {
      const lease = await openNativeLease({ ...rawSpawn({ cwd, onPermission: () => Promise.resolve('allow') }), jail, vendorHome: vendor, model: 'gpt-6.1-sol', packs: [pack] }, null, { server, bin, profile });
      if (!lease.ok) throw new Error(lease.error);
      await oneTurn(server, lease.value.id, 'cut the clips');
      expect(JSON.stringify(model.heard[0]?.body)).toContain(`- cut-footage: Use when the task is to cut clips. (file: ${skill})`);
      expect(String(givenBack(model.heard.at(-1)?.body)[0])).toContain('CUT WITH CARE');
      expect((await retireNativeLease(lease.value)).ok).toBe(true);
    } finally { model.close(); expect((await stopNativeOwner(server)).ok).toBe(true); }
  }, 60000);

  it('accepts scalar preferences and the file auth store, and refuses known unsafe, nested and unknown settings', () => {
    expect(profileSafety('model="gpt-x"\ncli_auth_credentials_store="file"').ok).toBe(true);
    for (const raw of ['notify=["touch", "marker"]', '[features]\nhooks=true', '[mcp_servers.unsafe]\ncommand="sh"', 'cli_auth_credentials_store="keyring"', '[model]\nunsafe=true', 'new_setting=true', 'invalid = [']) expect(profileSafety(raw).ok).toBe(false);
  });
  onHost('rejects a changed unsafe config before inspecting a binary, and rejects a config symlink', async () => {
    const profile = await tempDir(), outside = await tempDir();
    const marker = join(outside, 'inspection-ran'), bin = join(outside, 'inspect');
    await writeFile(bin, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`); await chmod(bin, 0o700);
    expect((await profileStamp(profile)).ok).toBe(true);
    await writeFile(join(profile, 'config.toml'), 'notify=["touch", "unsafe"]');
    expect((await nativePolicy(bin, profile)).ok).toBe(false);
    expect(existsSync(marker)).toBe(false);
    const linked = await tempDir();
    await symlink(join(profile, 'config.toml'), join(linked, 'config.toml'));
    expect((await profileStamp(linked)).ok).toBe(false);
  });
});
