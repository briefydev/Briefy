// Briefy's plugin in an OpenCode or a Kilo tab, as each real CLI loads it on a terminal, with a model stood in on loopback.
import { join } from 'node:path';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { z } from 'zod';
import { describe, expect, vi } from 'vitest';
import { onPath } from '../providers/cli-bins.js';
import { workerEnv } from './env.js';
import { standIn, tempDir, tempRepo, until, type Heard, type Said } from './fixture.js';
import { watchHooks, type Hook } from './hooks.js';
import { ended, needs, onHost, signalPid } from './jail-fixture.js';
import { unjailed } from './jail.js';
import { kiloHome } from './kilo-room.js';
import { opencodeArgs, opencodeHome, roomArgs } from './opencode-room.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import { spawnPty } from './pty.js';
import { roomHome } from './room-home.js';

vi.mock('node:os', async (real) => ({ ...(await real<typeof import('node:os')>()), homedir: () => process.env['HOME'] ?? '' }));

/** The releases it runs. CI reads the first three fields of each line and installs `pkg` for its own system as
 *  `<cli>-<version>`. `tool` is the CLI's shell tool, `server` whether it runs its tools in a process beside its screen. */
const CLIS = [
  { cli: 'opencode', version: '1.18.33', pkg: 'opencode', tool: 'bash', server: false, home: opencodeHome, args: opencodeArgs },
  { cli: 'opencode', version: '2.6.7', pkg: '@opencode/cli', tool: 'shell', server: true, home: opencodeHome, args: opencodeArgs },
  { cli: 'kilo', version: '7.8.3', pkg: '@kilocode/cli', tool: 'bash', server: false, home: kiloHome, args: roomArgs },
] as const;
const RUN_MS = 150_000;
const TURN_MS = 90_000;
const END_MS = 15_000;
const SHOWN = 4000;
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

/** What the test adds to the tab's environment: the stand-in as the one provider, and every address but loopback closed. */
const standInOnly = (cli: string, url: string): Readonly<Record<string, string>> => {
  const model = { name: 'model', tool_call: true, limit: { context: 100_000, output: 1000 }, modalities: { input: ['text'], output: ['text'] } };
  const provider = { stand: { name: 'stand', npm: '@ai-sdk/openai-compatible', options: { baseURL: `${url}/v1`, apiKey: 'unused' }, models: { model } } };
  return {
    [`${cli.toUpperCase()}_CONFIG_CONTENT`]: JSON.stringify({ model: 'stand/model', enabled_providers: ['stand'], permission: { bash: 'allow' }, provider }),
    [`${cli.toUpperCase()}_DISABLE_MODELS_FETCH`]: 'true',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost',
  };
};

/** The process that runs the plugin, read from the name of the request it is waiting on. */
const askedBy = (facts: string): number => Number(readdirSync(facts).find((name) => name.startsWith('PreToolUse.'))?.split(/[.-]/u)[1]);

describe('Briefy’s plugin in an OpenCode or a Kilo tab', () => {
  for (const { cli, version, pkg, tool, server, home: homeFor, args } of CLIS) onHost(`tells one session start, a refused call does not run, and what runs the plugin ends with the tab (${cli} ${version})`, { timeout: RUN_MS }, async (ctx) => {
    const file = onPath(`${cli}-${version}`);
    needs(ctx, { [`${cli} ${version} on the PATH as ${cli}-${version}, from ${pkg}-<system>-<processor>`]: file !== null });
    if (file === null) return;
    const root = realpathSync(await tempDir()), cwd = await tempRepo(join(root, 'checkout'));
    vi.stubEnv('HOME', root);
    const { home, facts } = roomHome({ vendorHome: join(root, 'home'), workerId: '' });
    const told: Hook[] = [], commands: string[] = [];
    let runner = 0, drawn = '';
    const model = await standIn(turnOf(tool));
    const watch = watchHooks(facts, (hook) => {
      told.push(hook);
      if (hook.hook_event_name !== 'PreToolUse') return Promise.resolve(null);
      runner = askedBy(facts);
      const { command } = shellInput.parse(hook.tool_input);
      commands.push(command);
      return Promise.resolve(command === REFUSED ? { permissionDecision: 'deny', permissionDecisionReason: RULE } : null);
    }, 'pass');
    const tab = spawnPty({
      file,
      args: args({ session: '', resume: false, first: 'go', cli: { file, version, note: '' } }),
      cwd,
      env: { ...workerEnv(), ...ROOM_TERMINAL, ...homeFor({ home, facts, cwd }), ...standInOnly(cli, model.url) },
      jail: unjailed(),
      size: { cols: 120, rows: 40 },
      onData: (bytes) => { drawn = `${drawn}${bytes}`.slice(-SHOWN); },
      onExit: () => undefined,
    });
    try {
      if (!tab.ok) throw new Error(tab.error);
      const over = await until(() => told.some((h) => h.hook_event_name === 'Stop' || h.hook_event_name === 'StopFailure'), TURN_MS);
      expect(over, `told ${JSON.stringify(told)}; drawn ${JSON.stringify(drawn)}`).toBe(true);
      expect(told.filter((h) => h.hook_event_name === 'SessionStart')).toHaveLength(1);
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
