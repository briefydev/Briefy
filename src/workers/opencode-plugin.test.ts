// Briefy's plugin in an OpenCode or a Kilo tab, as each real CLI loads it on a terminal, with a model stood in on loopback.
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { describe, expect, vi, type TestContext } from 'vitest';
import { renderGrid } from '../core/cell.js';
import { createTerminal } from '../core/vt.js';
import { onPath } from '../providers/cli-bins.js';
import { createEgress, onList } from './egress.js';
import { spawnEnv, workerEnv } from './env.js';
import { standIn, tempDir, tempRepo, until, type Heard, type Said } from './fixture.js';
import { watchHooks, type Hook } from './hooks.js';
import { ended, hostBackend, needs, onHost, signalPid } from './jail-fixture.js';
import { jailFor, unjailed } from './jail.js';
import { kiloHome } from './kilo-room.js';
import { tlsDoor } from './login-mask-tls.js';
import { opencodeArgs, opencodeHome, roomArgs } from './opencode-room.js';
import { OWN } from './own-fixture.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { spawnPty } from './pty.js';
import { roomAuthority } from './room-authority.js';
import { roomHome } from './room-home.js';
import { answersFor } from './vendor-home.js';

// Its proxy's port is of the tests' own block, which no running daemon holds.
await vi.hoisted(async () => (await import('./door-fixture.js')).testDoorBlock());

vi.mock('node:os', async (real) => ({ ...(await real<typeof import('node:os')>()), homedir: () => process.env['HOME'] ?? '' }));

/** The releases it runs. CI reads the first three fields of each line and installs `pkg` for its own system as
 *  `<cli>-<version>`. `plugin` is the package it installs beside a plugin, `tool` its shell tool, `server` whether it runs its tools in a process beside its screen. */
const CLIS = [
  { cli: 'opencode', version: '1.18.33', pkg: 'opencode', plugin: '@opencode-ai/plugin', tool: 'bash', server: false, home: opencodeHome, args: opencodeArgs },
  { cli: 'opencode', version: '2.6.7', pkg: '@opencode/cli', plugin: '@opencode-ai/plugin', tool: 'shell', server: true, home: opencodeHome, args: opencodeArgs },
  { cli: 'kilo', version: '7.8.3', pkg: '@kilocode/cli', plugin: '@kilocode/plugin', tool: 'bash', server: false, home: kiloHome, args: roomArgs },
] as const;
/** Each in the sandbox's own setup, and one with the user's: `starts` is how many starts its plugin tells, the first of them as
 *  it is in place. */
const TABS = [
  ...CLIS.map((each) => ({ ...each, setup: 'its own setup', own: undefined, starts: 1 })),
  ...[CLIS[0], CLIS[2]].map((each) => ({ ...each, setup: 'the user’s setup', own: OWN, starts: 2 })),
] as const;
const RUN_MS = 150_000;
const TURN_MS = 90_000;
const END_MS = 15_000;
const SHOWN = 4000;
/** How much of what was drawn is searched: a screen drawn whole is longer than what a failure prints. */
const SEARCHED = 200_000;
/** The stand-in's name, which the screen shows beside the model a prompt goes to. */
const PROVIDER = 'stand-in-for-tests';
const PROMPT = 'run them both';
const RULE = 'not in this checkout, says the rule';
const REFUSED = 'touch refused';
const ALLOWED = 'touch allowed';

const asked = z.object({ tools: z.array(z.unknown()).default([]), messages: z.array(z.object({ role: z.string() })).default([]) });
const shellInput = z.object({ command: z.string() });

/** The model's turn: the refused command, then the allowed one, then an answer. A request with no tools, as for a title, is
 *  answered at once. */
const turnOf = (tool: string) => ({ body }: Heard): Said => {
  const { tools, messages } = asked.parse(body);
  const ran = messages.filter((m) => m.role === 'tool').length;
  const command = tools.length === 0 ? undefined : [REFUSED, ALLOWED][ran];
  const delta = command === undefined ? { content: 'done' } : { tool_calls: [{ index: 0, id: `call-${String(ran)}`, type: 'function', function: { name: tool, arguments: JSON.stringify({ command }) } }] };
  const chunk = (choice: object): string => `data: ${JSON.stringify({ id: 'turn', object: 'chat.completion.chunk', created: 0, model: 'model', choices: [{ index: 0, ...choice }] })}\n\n`;
  return { status: 200, type: 'text/event-stream', body: `${chunk({ delta: { role: 'assistant', ...delta }, finish_reason: null })}${chunk({ delta: {}, finish_reason: command === undefined ? 'stop' : 'tool_calls' })}data: [DONE]\n\n` };
};

/** The stand-in as the one provider: in the tab's environment, or for a tab on the user's setup in their config folder,
 *  `config`, with `plugin` told installed there: with no network the CLI waits out a minute of retries before it starts. */
const standInOnly = ({ cli, plugin }: { readonly cli: string; readonly plugin: string }, url: string, config: string | null): Readonly<Record<string, string>> => {
  const model = { name: 'model', tool_call: true, limit: { context: 100_000, output: 1000 }, modalities: { input: ['text'], output: ['text'] } };
  const provider = { stand: { name: PROVIDER, npm: '@ai-sdk/openai-compatible', options: { baseURL: `${url}/v1`, apiKey: 'unused' }, models: { model } } };
  const only = JSON.stringify({ model: 'stand/model', enabled_providers: ['stand'], permission: { bash: 'allow' }, provider });
  if (config !== null) {
    mkdirSync(join(config, 'node_modules'), { recursive: true });
    writeFileSync(join(config, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { [plugin]: '*' } } } }));
    writeFileSync(join(config, `${cli}.json`), only);
  }
  return {
    ...(config === null ? { [`${cli.toUpperCase()}_CONFIG_CONTENT`]: only } : {}),
    [`${cli.toUpperCase()}_DISABLE_MODELS_FETCH`]: 'true',
    // Every address but loopback is closed.
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
  };
};

/** The process that runs the plugin, read from the name of the request it is waiting on. */
const askedBy = (facts: string): number => Number(readdirSync(facts).find((name) => name.startsWith('PreToolUse.'))?.split(/[.-]/u)[1]);

/** A checkout and a tab's home, under a home of the test's own. */
const placed = async () => {
  const root = realpathSync(await tempDir()), cwd = await tempRepo(join(root, 'checkout'));
  vi.stubEnv('HOME', root);
  return { root, cwd, ...roomHome({ vendorHome: join(root, 'home'), workerId: '' }) };
};
/** A CLI on a terminal, the last it drew there, and whether its screen shows a text now. */
const opened = (o: Pick<Parameters<typeof spawnPty>[0], 'file' | 'args' | 'cwd' | 'env' | 'jail'>) => {
  let drawn = '';
  const size = { cols: 120, rows: 40 }, screen = createTerminal(size);
  const tab = spawnPty({ ...o, size, onData: (bytes) => { drawn = `${drawn}${bytes}`.slice(-SEARCHED); screen.write(bytes); }, onExit: () => undefined });
  // A cell that does not change is stepped over, so spaces are not to be counted on.
  const bare = (text: string): string => stripVTControlCharacters(text).replaceAll(' ', '');
  return { tab, drawn: () => drawn.slice(-SHOWN), draws: (text: string) => bare(drawn).includes(bare(text)), shows: (text: string) => renderGrid(screen.grid()).some((line) => line.includes(text)) };
};

describe('Briefy’s plugin in an OpenCode or a Kilo tab', () => {
  for (const { cli, version, pkg, plugin, tool, server, home: homeFor, args, setup, own, starts } of TABS) onHost(`tells its start, a refused call does not run, and what runs the plugin ends with the tab (${cli} ${version} on ${setup})`, { timeout: RUN_MS }, async (ctx) => {
    const file = onPath(`${cli}-${version}`);
    needs(ctx, { [`${cli} ${version} on the PATH as ${cli}-${version}, from ${pkg}-<system>-<processor>`]: file !== null });
    if (file === null) return;
    const { root, cwd, home, facts } = await placed();
    for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(name, undefined);
    const told: Hook[] = [], commands: string[] = [];
    let runner = 0;
    const model = await standIn(turnOf(tool));
    const watch = watchHooks(facts, (hook) => {
      told.push(hook);
      if (hook.hook_event_name !== 'PreToolUse') return Promise.resolve(null);
      runner = askedBy(facts);
      const { command } = shellInput.parse(hook.tool_input);
      commands.push(command);
      return Promise.resolve(command === REFUSED ? { permissionDecision: 'deny', permissionDecisionReason: RULE } : null);
    }, 'pass');
    const { tab, drawn, shows } = opened({
      file,
      // OpenCode 2 sends a prompt it is started with on the first model it lists, which may not be the configured one yet.
      args: args({ session: '', resume: false, ...(server ? {} : { first: PROMPT }), cli: { file, version, note: '' } }),
      cwd,
      env: { ...workerEnv(), ...ROOM_TERMINAL, ...homeFor({ home, facts, cwd, own }), ...standInOnly({ cli, plugin }, model.url, own === undefined ? null : join(root, '.config', cli)) },
      jail: unjailed(),
    });
    try {
      if (!tab.ok) throw new Error(tab.error);
      if (server) {
        expect(await until(() => shows(PROVIDER), TURN_MS), drawn()).toBe(true);
        tab.value.write(PROMPT);
        expect(await until(() => shows(PROMPT), END_MS), drawn()).toBe(true);
        tab.value.write('\r');
      }
      const over = await until(() => told.some((h) => h.hook_event_name === 'Stop' || h.hook_event_name === 'StopFailure'), TURN_MS);
      expect(over, `told ${JSON.stringify(told)}; drawn ${JSON.stringify(drawn())}`).toBe(true);
      expect(told.filter((h) => h.hook_event_name === 'SessionStart')).toHaveLength(starts);
      expect(commands).toEqual([REFUSED, ALLOWED]);
      expect({ refused: existsSync(join(cwd, 'refused')), allowed: existsSync(join(cwd, 'allowed')) }).toEqual({ refused: false, allowed: true });
      expect(JSON.stringify(model.heard)).toContain(RULE);
      expect(runner).toBeGreaterThan(1);
      expect(runner !== tab.value.pid).toBe(server);
      // The screen's process alone is ended: a server that is not the tab's own would go on.
      signalPid(tab.value.pid, 'SIGKILL');
      expect(await until(() => ended(runner), END_MS)).toBe(true);
    } finally {
      if (tab.ok) await tab.value.kill();
      // None is known where the CLI asked about no call.
      if (runner > 1 && !ended(runner)) signalPid(runner, 'SIGKILL');
      watch.close();
      model.close();
      vi.unstubAllEnvs();
    }
  });
});

/** A newer Kilo than the one a tab is proven on, which CI installs as it does the releases above. */
const NEWER = [
  { cli: 'kilo', version: '7.11.3', pkg: '@kilocode/cli' },
] as const;
const KEYED = '7.8.3';
/** Where Kilo's models are on a key, and where they are on a Kilo account. */
const KEY_HOST = 'api.kilo.ai';
const ACCOUNT_HOST = 'ai-gateway.kilo.ai';
const HTTPS = 443;
const PLACEHOLDER = 'briefy-masked-no-key-of-anyone';
const CATALOG = JSON.stringify({ data: [{ id: 'stand/model', name: 'stand', context_length: 100_000, isFree: true, supported_parameters: ['tools'] }] });
type Call = { readonly host: string; readonly path: string; readonly login: string };
type Tab = { readonly calls: readonly Call[]; /** The hosts off the sandbox's list that were asked about. */ readonly asked: readonly string[]; readonly drawn: () => string; readonly draws: (text: string) => boolean };
/** A Kilo that signs in with an account cannot reach its account folder in the sandbox on macOS, and lists none of its
 *  service's models there. */
const MAC = process.platform === 'darwin';
/** What Kilo answers a prompt with once its models are listed and none can take it. */
const NO_MODEL = 'Connect a provider to send prompts';

/** A sandboxed Kilo tab whose Kilo service is stood in for, until `over`. Of the hosts off the sandbox's list it reaches
 *  `reached` alone, and no connection leaves this machine. */
const kiloTab = async (ctx: TestContext, { version, reached }: { readonly version: string; readonly reached: readonly string[] }, over: (tab: Tab) => boolean): Promise<Tab> => {
  const file = onPath(`kilo-${version}`);
  needs(ctx, { [`kilo ${version} on the PATH as kilo-${version}`]: file !== null });
  const { root, cwd, home, facts } = await placed();
  const calls: Call[] = [], asked: string[] = [], authority = roomAuthority(['kilo.ai'], 'room-1');
  const service = tlsDoor({ hosts: [{ host: /^(?:api|ai-gateway)\.kilo\.ai$/u, paths: {} }], permitted: ['kilo.ai'], reach: (host) => ({ host, port: HTTPS, secure: true }) }, (req, res, { host }) => {
    const path = new URL(req.url ?? '/', `https://${host}`).pathname;
    calls.push({ host, path, login: req.headers.authorization ?? '' });
    req.resume();
    const said = isTurn({ path }) ? turnOf('')({ url: path, beta: '', body: {} }) : { status: 200, type: 'application/json', body: path.endsWith('/models') ? CATALOG : '{}' };
    res.writeHead(said.status, { 'content-type': said.type }).end(said.body);
  });
  const egress = createEgress(({ host }) => {
    if (onList(host)) return Promise.resolve(true);
    asked.push(host);
    return Promise.resolve(reached.includes(host));
  }, (host) => service(host, authority) ?? ((socket) => { socket.destroy(); }));
  const proxy = await egress.listening?.() ?? 0;
  const jail = jailFor({ backend: hostBackend(), worktree: cwd, home: root, writable: [], guarded: [], denied: [], vendor: [home], net: 'proxied', proxy, ...answersFor(home) });
  const watch = watchHooks(facts, () => Promise.resolve(null), 'pass');
  const { tab, drawn, draws } = opened({
    file: file ?? '',
    args: roomArgs({ session: '', resume: false, first: 'go' }),
    cwd,
    env: {
      ...spawnEnv({ port: 0, jail, egress: egress.env('room-1') }), ...ROOM_TERMINAL,
      ...kiloHome({ home, facts, cwd, masked: { url: '', placeholder: PLACEHOLDER, ca: authority.pem, forget: () => undefined } }),
      KILO_CONFIG_CONTENT: JSON.stringify({ model: 'kilo/stand/model', enabled_providers: ['kilo'] }),
      KILO_DISABLE_MODELS_FETCH: 'true',
    },
    jail,
  });
  try {
    if (!tab.ok) throw new Error(tab.error);
    const seen: Tab = { calls, asked, drawn, draws }, came = await until(() => over(seen), TURN_MS);
    expect(came, JSON.stringify({ calls, asked, drawn: drawn() })).toBe(true);
    return seen;
  } finally {
    if (tab.ok) await tab.value.kill();
    watch.close();
    egress.close?.();
    vi.unstubAllEnvs();
  }
};
const isTurn = ({ path }: Pick<Call, 'path'>): boolean => path.endsWith('/chat/completions');
const turnsOf = ({ calls }: Tab): readonly Call[] => calls.filter(isTurn);

describe('a sandboxed Kilo tab with a key given to Briefy', () => {
  onHost(`asks its model on that key (kilo ${KEYED})`, { timeout: RUN_MS }, async (ctx) => {
    const tab = await kiloTab(ctx, { version: KEYED, reached: [] }, (t) => turnsOf(t).length > 0);
    for (const { host, login } of turnsOf(tab)) expect({ host, login }).toEqual({ host: KEY_HOST, login: `Bearer ${PLACEHOLDER}` });
  });

  for (const { version } of NEWER) {
    onHost(`is asked about the address of its models but on macOS, and has none of them where the answer is no (kilo ${version})`, { timeout: RUN_MS }, async (ctx) => {
      const tab = await kiloTab(ctx, { version, reached: [] }, (t) => (MAC ? t.draws(NO_MODEL) : t.asked.includes(ACCOUNT_HOST)));
      expect({ turns: turnsOf(tab), asked: tab.asked.includes(ACCOUNT_HOST) }, tab.drawn()).toEqual({ turns: [], asked: !MAC });
    });

    onHost(`asks its model without that key where the address is allowed, and on macOS has none to ask (kilo ${version})`, { timeout: RUN_MS }, async (ctx) => {
      const tab = await kiloTab(ctx, { version, reached: [ACCOUNT_HOST] }, (t) => (MAC ? t.draws(NO_MODEL) : turnsOf(t).length > 0));
      if (MAC) expect({ turns: turnsOf(tab), asked: tab.asked.includes(ACCOUNT_HOST) }, tab.drawn()).toEqual({ turns: [], asked: false });
      for (const { host, login } of turnsOf(tab)) expect({ host, login }).toEqual({ host: ACCOUNT_HOST, login: 'Bearer anonymous' });
    });
  }
});

describe('timing', () => {
  onHost('says how long an OpenCode 1 tab on the user’s setup takes to open', { timeout: 6 * RUN_MS }, async (ctx) => {
    const file = onPath('opencode-1.18.33');
    needs(ctx, { 'opencode 1.18.33 on the PATH': file !== null });
    if (file === null) return;
    const { root, cwd, home, facts } = await placed();
    for (const n of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(n, undefined);
    const model = await standIn(turnOf('bash')), rows: object[] = [];
    const global = join(root, '.config', 'opencode'), project = join(cwd, '.opencode');
    const { HTTPS_PROXY: _closed, ...said } = standInOnly(CLIS[0], model.url, global);
    const forget = (): void => { for (const n of ['node_modules', 'package-lock.json', 'package.json']) rmSync(join(global, n), { recursive: true, force: true }); rmSync(join(root, '.npm'), { recursive: true, force: true }); rmSync(join(root, '.cache'), { recursive: true, force: true }); };
    const once = async (name: string, briefy: boolean): Promise<void> => {
      const from = performance.now(), at: Record<string, number> = {};
      const mark = (k: string): void => { at[k] ??= Math.round(performance.now() - from); };
      const watch = watchHooks(facts, (h) => { if (h.hook_event_name === 'SessionStart') mark('hook'); return Promise.resolve(null); }, 'pass');
      const { tab, drawn, shows } = opened({ file, cwd, jail: unjailed(),
        args: opencodeArgs({ session: '', resume: false, cli: { file, version: '1.18.33', note: '' } }),
        env: { ...workerEnv(), ...ROOM_TERMINAL, ...(briefy ? opencodeHome({ home, facts, cwd, own: OWN }) : {}), ...said } });
      try {
        await until(() => {
          if (drawn() !== '') mark('firstByte');
          if (shows(PROVIDER)) mark('screen');
          return at['screen'] !== undefined && (!briefy || at['hook'] !== undefined);
        }, TURN_MS).catch(() => { mark('gaveUp'); });
      } finally { if (tab.ok) await tab.value.kill(); watch.close(); }
      rows.push({ name, ...at });
      console.log('TIMED', JSON.stringify({ name, ...at, installed: existsSync(join(global, 'node_modules', '@opencode-ai')) }));
    };
    await once('package there, new database', true);
    await once('package there, database there', true);
    forget(); await once('package missing, with the plugin', true);
    await once('again', true);
    forget(); await once('package missing, plain', false);
    forget(); await once('package missing, with the plugin, second time', true);
    mkdirSync(project, { recursive: true });
    await once('new checkout with .opencode', true);
    await once('the same checkout again', true);
    model.close(); vi.unstubAllEnvs();
  });
});
