// Briefy's extension in a Gemini tab, as the real Gemini CLI loads it inside Briefy's own sandbox.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { PTY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import { agentReads } from './agent-homes.js';
import { listenLocal } from './env.js';
import { rawSpawn, tempDir } from './fixture.js';
import { heardFirst } from './first-hook.js';
import { egressOutside } from './forward.js';
import { installedGemini } from './gemini-fixture.js';
import { GEMINI_DIALECT, geminiHome, linked } from './gemini-room.js';
import { shimmed } from './hook-clock-fixture.js';
import { UNTAKEN, watchHooks } from './hooks.js';
import { hostBackend, needs, onHost, sandboxBuilt } from './jail-fixture.js';
import { jailFor, unjailed } from './jail.js';
import { roomOnlyAdapters } from './index.js';
import { firstHook, OWN } from './own-fixture.js';
import { roomHome } from './room-home.js';
import { execOff } from './spawn-off.js';
import { terminalWith } from './terminal-env-fixture.js';
import { answersFor } from './vendor-home.js';

/** The releases it is proven on, the oldest a tab opens on and the first that asks for a record. CI installs each of them, as
 *  `gemini-<version>`, from this line. */
const GEMINIS = ['0.61.0', '0.74.1'] as const;
const RUN_MS = 90_000;
const LAST_CHARS = 4000;
const RULE = 'not in this checkout, says the rule';
const TOOL = 'list_directory';

/** Gemini's API for one turn: a call, of `TOOL` unless named, then an answer. Its requests are kept. What it asks without a stream, such as
 *  which model to use, has to be JSON: it tries again for a minute where it is not. */
const standIn = async (call: Readonly<Record<string, unknown>> = { name: TOOL, args: { dir_path: '.' } }): Promise<{ readonly port: number; readonly asked: readonly string[]; readonly close: () => void }> => {
  const asked: string[] = [];
  let called = false;
  const server = createServer((req, res) => void (async () => {
    const body = await text(req), streams = req.url?.includes('stream') === true, calls = streams && !called;
    asked.push(body);
    called ||= streams;
    const part = calls ? { functionCall: call } : { text: streams ? 'done' : '{}' };
    const answer = JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
    res.setHeader('content-type', streams ? 'text/event-stream' : 'application/json').end(streams ? `data: ${answer}\n\n` : answer);
  })());
  const port = await listenLocal(server);
  return { port, asked, close: () => { server.closeAllConnections(); server.close(); } };
};

/** Runs Gemini to its end. One that fails says how it ended, and the last it wrote. */
const ranToEnd = async (file: string, args: readonly string[], o: Parameters<typeof execOff>[2]): ReturnType<typeof execOff> => {
  const ran = await tryCatch(() => execOff(file, args, o));
  if (ran.ok) return ran.value;
  const said = Object.assign({ code: null, signal: null, killed: false, stdout: '', stderr: '' }, ran.error), last = (text: string): string => text.slice(-LAST_CHARS);
  throw new Error(`Gemini failed: code ${String(said.code)}, signal ${String(said.signal)}, killed ${String(said.killed)}\nthe last of its stdout:\n${last(said.stdout)}\nthe last of its stderr:\n${last(said.stderr)}`, { cause: ran.error });
};

const placed = async (): Promise<{ readonly root: string; readonly home: string; readonly cwd: string }> => {
  const root = realpathSync(await tempDir()), home = join(root, 'home'), cwd = join(root, 'checkout');
  for (const dir of [home, cwd]) mkdirSync(dir);
  return { root, home, cwd };
};

describe('Briefy’s extension in a Gemini tab', () => {
  for (const version of GEMINIS) onHost(`is loaded in Briefy’s own sandbox, and its hook asks Briefy before a call (${version})`, { timeout: RUN_MS }, async (ctx) => {
    needs(ctx, { 'Briefy’s sandbox': sandboxBuilt() });
    const file = installedGemini(ctx, version), { root, home, cwd } = await placed();
    const model = await standIn(), carried = process.platform === 'linux' ? egressOutside(model.port) : null;
    const { facts } = roomHome({ vendorHome: home, workerId: '' }), heard: string[] = [];
    const watch = watchHooks(facts, (hook) => {
      if (hook.hook_event_name !== 'PreToolUse') return Promise.resolve(null);
      heard.push(hook.tool_name);
      return Promise.resolve({ permissionDecision: 'deny', permissionDecisionReason: RULE });
    }, 'deny', GEMINI_DIALECT);
    try {
      const jail = jailFor({ backend: hostBackend(), worktree: cwd, home: root, writable: [home], net: 'proxied', proxy: model.port, doors: [model.port], denied: [], guarded: [], vendor: [], shared: await agentReads(root), ...answersFor(home) });
      expect(await linked({ home, cwd, file, reads: () => true, jail })).toEqual([]);
      const env = { PATH: process.env['PATH'], HOME: root, ...geminiHome({ home, facts, cwd, token: null, masked: { url: `http://127.0.0.1:${String(model.port)}`, placeholder: `AIza${'x'.repeat(35)}`, forget: () => undefined } }) };
      const run = (args: readonly string[], over: Readonly<Record<string, string>> = {}): ReturnType<typeof execOff> => { const at = jail.wrap(file, args); return ranToEnd(at.file, at.args, { cwd, env: { ...env, ...over }, timeout: RUN_MS }); };
      const { stdout, stderr } = await run(['extensions', 'list']);
      expect(`${stdout}${stderr}`).toMatch(/briefy-room[\s\S]*Enabled \(Workspace\): true/u);
      // With no terminal Gemini runs only in a trusted folder; an extension's hooks run in every folder.
      await run(['--prompt', 'go'], { GEMINI_CLI_TRUST_WORKSPACE: 'true' });
      expect(heard).toEqual([TOOL]);
      expect(model.asked.join('\n')).toContain(RULE);
    } finally { watch.close(); carried?.(); model.close(); }
  });

  for (const version of GEMINIS) onHost(`refuses a call of a session with no sandbox once its card has waited for as long as it may (${version})`, { timeout: RUN_MS }, async (ctx) => {
    const file = installedGemini(ctx, version), { root, home, cwd } = await placed();
    const model = await standIn({ name: 'run_shell_command', args: { command: 'touch ran' } }), { facts } = roomHome({ vendorHome: home, workerId: '' }), own = { ...OWN, trusts: cwd };
    // The hook's clock goes 100 seconds a look once its card is up, so its wait is over in a few.
    const clock = await shimmed({ sleeps: true, step: 100, paused: true });
    let cards = 0;
    // A card that nobody answers.
    const watch = watchHooks(facts, (hook, _at, waiting) => {
      if (hook.hook_event_name !== 'PreToolUse') return Promise.resolve(null);
      cards += 1;
      waiting?.asked();
      clock.start();
      return new Promise(() => undefined);
    }, 'pass', GEMINI_DIALECT);
    try {
      expect(await linked({ home, cwd, file, reads: () => true, jail: unjailed(), own })).toEqual([]);
      const env = { PATH: process.env['PATH'], HOME: root, ...geminiHome({ home, facts, cwd, token: null, own, masked: { url: `http://127.0.0.1:${String(model.port)}`, placeholder: `AIza${'x'.repeat(35)}`, forget: () => undefined } }) };
      const at = join(home, '.gemini', 'briefy-room', 'hooks', 'hooks.json');
      writeFileSync(at, JSON.stringify(JSON.parse(readFileSync(at, 'utf8')), (key, value: unknown) => (key === 'command' && typeof value === 'string' ? clock.on(value) : value)));
      await ranToEnd(file, ['--approval-mode', 'yolo', '--prompt', 'go'], { cwd, env, timeout: RUN_MS });
      expect([cards, existsSync(join(cwd, 'ran'))]).toEqual([1, false]);
      expect(model.asked.join('\n')).toContain(UNTAKEN.unanswered);
    } finally { watch.close(); model.close(); }
  });

  for (const version of GEMINIS) onHost(`is heard from a session with no sandbox and no key within the time it has (${version})`, { timeout: RUN_MS }, async (ctx) => {
    const file = installedGemini(ctx, version), { root, home, cwd } = await placed(), door = roomOnlyAdapters().find((a) => a.capability.id === 'gemini')?.room;
    if (door === undefined) throw new Error('Gemini has no sessions');
    // With `CI` set, as GitHub sets it, Gemini shows no screen and ends.
    const environment = terminalWith({ GEMINI_CLI_HOME: root });
    await door.prepare?.({ home, cwd, file, jail: unjailed(), reads: () => true, own: OWN, environment });
    const options = { ...rawSpawn({ cwd, onPermission: () => Promise.resolve('deny') }), workerId: 'gemini-first', vendorHome: home, environment };
    const worker = await firstHook(`Gemini ${version}`, () => heardFirst({ door, waitMs: PTY.geminiFirstHookMs, options, at: { closes: new AbortController().signal, shows: () => undefined } }, { session: randomUUID(), resume: false, cli: { file, version, note: '' }, token: null, told: () => undefined, own: OWN }));
    expect(worker.screen?.live()).toBe(true);
    await worker.close();
  });
});
