// Briefy's hook in the real Copilot, given as a plugin folder on its command line.
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect } from 'vitest';
import { PTY } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { NOT_ANSWERING } from '../core/words.js';
import { onPath } from '../providers/cli-bins.js';
import { COPILOT_READS } from './copilot-own.js';
import { COPILOT_DIALECT } from './copilot-room.js';
import { heardElsewhere } from './first-hook.js';
import { tempDir, tempRepo } from './fixture.js';
import { inSession, PROOF_MS, proven, provesHook, RULE, STAND, type Call, type Judge, type ProofRun, type ProvenCli } from './hook-proof-fixture.js';
import { LONGEST_S, UNTAKEN, type Hook, type HookAnswer } from './hooks.js';
import { roomOnlyAdapters } from './index.js';
import { needs, onHost } from './jail-fixture.js';
import { firstHook, newSession, opensIn, runsUntilClosed } from './own-fixture.js';
import { hooksFor, sameNames } from './room-home.js';
import { ALLOWED, sessionCalls } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `copilot-<version>`: the oldest one that Briefy opens, and a later one. */
const RELEASES = { cli: 'copilot', pkg: '@github/copilot', versions: ['1.0.89', '1.0.129'] } as const;

const COPILOT: ProvenCli = {
  cli: RELEASES.cli,
  dialect: COPILOT_DIALECT,
  shell: (command) => ({ tool: 'bash', args: { command, description: 'make a file', mode: 'sync' } }),
  edit: (path) => ({ tool: 'create', args: { path, file_text: 'made\n' } }),
  server: (file) => ({ tool: `${STAND}-touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'task', args: { agent_type: 'general-purpose', name: 'maker', description: 'make files', prompt, mode: 'sync' } }),
  setUp: ({ root, cwd, hooks, model, server }) => ({
    files: {
      // The user trusts the checkout, and has the server.
      '.copilot/config.json': JSON.stringify({ trustedFolders: [cwd], banner: 'never' }),
      '.copilot/mcp-config.json': JSON.stringify({ mcpServers: { [STAND]: { type: 'local', ...server, tools: ['*'] } } }),
      'plugin/plugin.json': JSON.stringify({ name: 'briefy-session', version: '1.0.0', description: 'Briefy’s hook' }),
      'plugin/hooks.json': JSON.stringify({ version: 1, hooks }),
    },
    args: [`--plugin-dir=${join(root, 'plugin')}`, '--allow-all-tools', '--no-auto-update', '--interactive=go'],
    env: { COPILOT_HOME: join(root, '.copilot'), COPILOT_AUTO_UPDATE: 'false', COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_TYPE: 'openai', COPILOT_PROVIDER_BASE_URL: model, COPILOT_MODEL: 'model' },
  }),
};

provesHook('Briefy’s hook in a Copilot session, loaded from a folder on its command line', COPILOT, RELEASES.versions);

/** The release that a session on the user's own home is proven on. */
const [, OWN] = RELEASES.versions;

type Handler = { readonly command: string; readonly timeout: number };
/** The user's own Copilot home. `call`: the hook of a call, in the place of Briefy's own. */
type Home = { readonly settings?: Readonly<Record<string, unknown>>; readonly files?: (cwd: string) => Readonly<Record<string, string>>; readonly call?: (root: string) => Handler; /** Copilot has no record that the user trusts the folder. */ readonly untrusted?: true };
/** Copilot on that home with no permission on its command line, and with Briefy's hooks as a session with no sandbox has them. */
const onOwnHome = ({ settings = {}, files = () => ({}), call, untrusted }: Home = {}): ProvenCli => ({
  ...COPILOT,
  allows: true,
  setUp: (at) => {
    const { files: given, env } = COPILOT.setUp(at);
    const hooks = hooksFor(at.facts, sameNames(['SessionStart', 'PreToolUse', 'Notification']), (command, event, timeout) =>
      [{ hooks: [{ type: 'command', ...(event === 'PreToolUse' && call !== undefined ? call(at.root) : { command, timeout }) }] }], { reads: {}, longestS: LONGEST_S });
    return {
      files: {
        ...given,
        ...(untrusted === true ? { '.copilot/config.json': '{}' } : {}),
        '.copilot/settings.json': JSON.stringify({ defaultPermissionMode: 'manual', ...settings }),
        'plugin/hooks.json': JSON.stringify({ version: 1, hooks }),
        ...files(at.cwd),
      },
      args: [`--plugin-dir=${join(at.root, 'plugin')}`, '--no-auto-update', '--interactive=go'],
      env: Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'COPILOT_HOME')),
    };
  },
});

const touch = (file: string): Call => COPILOT.shell(`touch ${file}`);
const session = (...calls: readonly Call[]) => () => ({ session: calls, inside: [], files: [] });
const ALLOW: HookAnswer = { permissionDecision: 'allow' };
const REFUSE: HookAnswer = { permissionDecision: 'deny', permissionDecisionReason: RULE };
const allows: Judge = () => Promise.resolve(ALLOW);
/** Whether Copilot has put a question to the user. */
const asks = ({ hooks }: Pick<ProofRun, 'hooks'>): boolean => hooks.some((hook) => hook.hook_event_name === 'Notification' && hook.notification_type === 'permission_prompt');
const callsTo = (hooks: readonly Hook[], file: string): number => hooks.filter((hook) => hook.hook_event_name === 'PreToolUse' && JSON.stringify(hook.tool_input).includes(file)).length;
/** The one call to this file was heard, and it ran. */
const heardOnce = (run: ProofRun, file: string): Promise<void> => proven(run, () => callsTo(run.hooks, file) === 1 && run.made(file));

provesHook('Briefy’s answer in a Copilot session on the user’s own home, with no question of Copilot’s', onOwnHome(), [OWN]);

describe('a Copilot session on the user’s own home', () => {
  const holds = (what: string, { cli, calls, judge = allows }: { readonly cli: ProvenCli; readonly calls: readonly Call[]; readonly judge?: Judge }, check: (run: ProofRun) => Promise<void>): void => {
    onHost(`${what} (${OWN})`, { timeout: PROOF_MS }, (ctx) => inSession(ctx, { version: OWN, cli, calls: session(...calls), judge }, check));
  };

  /** The hook of a call that Briefy has not answered when Copilot stops waiting. */
  const late = (root: string): Handler => ({ command: `touch '${join(root, 'started')}'; sleep 60`, timeout: 2 });
  const askedFirst = async (run: ProofRun): Promise<void> => {
    await proven(run, () => asks(run));
    expect([existsSync(join(run.root, 'started')), run.made('unanswered'), run.over()], run.told()).toEqual([true, false, false]);
  };
  holds('asks the user before a call that Briefy has not answered', { cli: onOwnHome({ call: late }), calls: [touch('unanswered')] }, askedFirst);

  const asksOfIt = async (run: ProofRun): Promise<void> => {
    await proven(run, () => asks(run) || run.over());
    expect([asks(run), run.made('asked')], run.told()).toEqual([true, false]);
  };
  // The modes in which Copilot itself asks the user about no call, or about few.
  for (const defaultPermissionMode of ['allow-all', 'assisted']) {
    const home = onOwnHome({ settings: { defaultPermissionMode } }), where = `where the user’s settings say ${defaultPermissionMode}`;
    holds(`asks the user where Briefy says to ask, ${where}`, { cli: home, calls: [touch('asked')], judge: () => Promise.resolve({ permissionDecision: 'ask', permissionDecisionReason: NOT_ANSWERING }) }, asksOfIt);
    holds(`makes no call that Briefy did not take, ${where}`, { cli: home, calls: [touch('untaken')], judge: () => new Promise(() => undefined) }, async (run) => {
      await proven(run, run.over);
      expect(run.made('untaken'), run.told()).toBe(false);
      expect(JSON.stringify(run.requests)).toContain(UNTAKEN.silent);
    });
  }

  holds('makes no call that Briefy did not take, and tells the model', { cli: onOwnHome(), calls: [touch('untaken')], judge: () => new Promise(() => undefined) }, async (run) => {
    await proven(run, run.over);
    expect([run.made('untaken'), asks(run)], run.told()).toEqual([false, false]);
    expect(JSON.stringify(run.requests)).toContain(UNTAKEN.silent);
  });

  // Copilot gives a hook 30 seconds where it is told nothing else.
  holds('waits for the user’s answer on a card of Briefy’s', { cli: onOwnHome(), calls: [touch('answered')], judge: async (_hook, _made, waiting) => { waiting?.asked(); await sleep(35_000); return ALLOW; } }, async (run) => {
    await proven(run, () => run.over() && run.made('answered'));
    expect(asks(run), run.told()).toBe(false);
  });

  // Briefy has no word on these calls, so Copilot goes by its own rules.
  const silent: Judge = () => Promise.resolve(null);
  const approved = (cwd: string): Readonly<Record<string, string>> => ({ '.copilot/permissions-config.json': JSON.stringify({ locations: { [cwd]: { tool_approvals: [{ kind: 'commands', commandIdentifiers: ['touch:*'] }] } } }) });
  holds('goes by what the user has approved for the project', { cli: onOwnHome({ files: approved }), calls: [touch('approved')], judge: silent }, async (run) => {
    await proven(run, () => run.over() && run.made('approved'));
    expect(asks(run), run.told()).toBe(false);
  });
  /** Briefy's answer in a session on this home whose daemon says yes to each call, as it does on full-auto. */
  const fullAuto: Judge = async ({ tool_name: tool, tool_input: input, cwd = '' }) => {
    const at = { cwd, env: { COPILOT_HOME: join(dirname(cwd), '.copilot') } };
    const calls = sessionCalls({ workerId: 'room-1', ask: () => Promise.resolve(ok(ALLOWED)), reads: COPILOT_READS, at, weigh: () => Promise.resolve(null), whole: () => true, slow: () => undefined, asks: () => undefined });
    return await calls({ tool, input, id: '', log: '', cwd }) === null ? null : ALLOW;
  };
  holds('is asked nothing on full-auto', { cli: onOwnHome(), calls: [touch('told')], judge: fullAuto }, async (run) => {
    await heardOnce(run, 'told');
    expect(asks(run), run.told()).toBe(false);
  });
  // The file is made before the address is asked for, so it shows whether the command ran.
  const FETCHES = COPILOT.shell('touch fetched; curl -s http://denied.example/');
  holds('runs no command with an address that the user denies, on full-auto too', { cli: onOwnHome({ settings: { deniedUrls: ['denied.example'] } }), calls: [FETCHES], judge: fullAuto }, async (run) => {
    await proven(run, () => asks(run) || run.over());
    expect([callsTo(run.hooks, 'fetched'), run.made('fetched')], run.told()).toEqual([1, false]);
  });
  holds('asks once for a command that the user then allows for the session', { cli: onOwnHome(), calls: [touch('first'), touch('second')], judge: silent }, async (run) => {
    await proven(run, () => asks(run));
    expect(run.made('first'), run.told()).toBe(false);
    // The second answer to Copilot's question is a yes for the session.
    for (const keys of ['\x1b[B', '\r']) { await sleep(PTY.draftQuietMs); run.types(keys); }
    await proven(run, () => run.over() && run.made('first') && run.made('second'));
    expect(run.hooks.filter((hook) => hook.hook_event_name === 'Notification' && hook.notification_type === 'permission_prompt'), run.told()).toHaveLength(1);
  });
  holds('is heard where the user’s settings turn hooks off', { cli: onOwnHome({ settings: { disableAllHooks: true } }), calls: [touch('told')] }, (run) => heardOnce(run, 'told'));

  const started = ({ hooks }: ProofRun): boolean => hooks.some((hook) => hook.hook_event_name === 'SessionStart');
  holds('runs nothing until the user has said that they trust the folder, and is heard from its start after that', { cli: onOwnHome({ untrusted: true }), calls: [touch('told')] }, async (run) => {
    await sleep(10_000);
    expect([run.hooks, run.made('told'), run.requests.length], run.told()).toEqual([[], false, 0]);
    run.types('\r');
    await heardOnce(run, 'told');
    expect(started(run), run.told()).toBe(true);
  });
  onHost(`is heard in an empty folder within the time it has, and then runs in the checkout (${OWN})`, { timeout: 3 * PTY.copilotFirstHookMs }, async (ctx) => {
    const file = onPath(`copilot-${OWN}`), door = roomOnlyAdapters().find((each) => each.capability.id === 'copilot')?.room;
    needs(ctx, { [`Copilot ${OWN} on the PATH as copilot-${OWN}`]: file !== null });
    if (file === null || door === undefined) throw new Error('Copilot has no sessions');
    const root = realpathSync(await tempDir()), cwd = await tempRepo(join(root, 'checkout'));
    const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: root, TERM: 'xterm-256color' });
    const o = opensIn(door, PTY.copilotFirstHookMs, { cwd, workerId: 'copilot-first', vendorHome: join(root, 'home'), environment });
    await runsUntilClosed(await firstHook(`Copilot ${OWN}`, () => heardElsewhere(o, newSession(file))));
  });

  holds('is heard in a folder that the user trusts for this session', { cli: { ...onOwnHome({ untrusted: true }), typed: true }, calls: [touch('told')] }, (run) => heardOnce(run, 'told'));

  const theirs = (answer: HookAnswer) => () => ({ '.copilot/hooks/theirs.json': JSON.stringify({ version: 1, hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `cat > /dev/null; echo ran >> "$HOME/theirs"; printf '%s' '${JSON.stringify(answer)}'` }] }] } }) });
  holds('runs the user’s hook beside Briefy’s, whose refusal stands', { cli: onOwnHome({ files: theirs(ALLOW) }), calls: [touch('refused'), touch('allowed')], judge: (hook) => Promise.resolve(JSON.stringify(hook.tool_input).includes('refused') ? REFUSE : ALLOW) }, async (run) => {
    await proven(run, () => run.over() && run.made('allowed'));
    expect([existsSync(join(run.root, 'theirs')), callsTo(run.hooks, 'refused'), callsTo(run.hooks, 'allowed'), run.made('refused')], run.told()).toEqual([true, 1, 1, false]);
  });

  holds('asks the user where a hook of theirs says to ask, on full-auto too', { cli: onOwnHome({ files: theirs({ permissionDecision: 'ask', permissionDecisionReason: RULE }) }), calls: [touch('asked')], judge: fullAuto }, asksOfIt);

  const RUNS = 'run_program';
  // A refused call does not throw in there: the program is given a result that says so.
  const code = `const said = [];
for (const file of ['refused', 'allowed']) said.push(await tools.call('bash', { command: 'touch ' + file, description: 'make a file', mode: 'sync' }));
return said;`;
  const written: Call = { tool: RUNS, args: { code } };
  holds('is heard on each call of a program that Copilot runs', { cli: onOwnHome({ settings: { programmaticToolCalling: true } }), calls: [written], judge: (hook) => Promise.resolve(hook.tool_name !== RUNS && JSON.stringify(hook.tool_input).includes('refused') ? REFUSE : ALLOW) }, async (run) => {
    await proven(run, run.over);
    const inside = run.hooks.filter((hook) => hook.hook_event_name === 'PreToolUse' && hook.tool_name !== RUNS), evidence = JSON.stringify({ told: run.told(), requests: run.requests });
    expect([callsTo(inside, 'refused'), callsTo(inside, 'allowed'), run.made('refused'), run.made('allowed')], evidence).toEqual([1, 1, false, true]);
  });
});
