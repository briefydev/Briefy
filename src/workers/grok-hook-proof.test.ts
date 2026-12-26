// Briefy's hook in the real Grok, given as a plugin folder on its command line.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect } from 'vitest';
import { onPath } from '../providers/cli-bins.js';
import { PTY } from '../core/budgets.js';
import { heardElsewhere, heardFirst } from './first-hook.js';
import { tempDir, tempRepo } from './fixture.js';
import { grokRecord } from './grok-answers.js';
import { GROK_READS } from './grok-own.js';
import { GROK_DIALECT } from './grok-room.js';
import { ALLOW, asksOfIt, callsTo, casesOf, heardOnce, proven, provesHook, REFUSE, RULE, silent, STAND, type Call, type ProofRun, type ProvenCli } from './hook-proof-fixture.js';
import { LONGEST_S, type HookAnswer } from './hooks.js';
import { needs, onHost } from './jail-fixture.js';
import { firstHook, newSession, opensIn, OWN, runsUntilClosed, tabDoor, written } from './own-fixture.js';
import { hooksFor, sameNames } from './room-home.js';
import { asksOnCard, readsAt } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `grok-<version>`: the oldest one in which a hook's question waits for the user in every mode, and a later one. */
const RELEASES = { cli: 'grok', pkg: '@xai-official/grok', versions: ['1.0.113', '1.0.116'] } as const;

type Handler = { readonly command: string; readonly timeout: number };
type Mode = 'ask' | 'auto' | 'always-approve';
/** The user's own Grok home. `call`: the hook of a call, in the place of Briefy's own. */
type Home = { readonly mode?: Mode; readonly files?: Readonly<Record<string, string>>; readonly call?: (root: string) => Handler; /** Grok has no record that the user trusts the folder. */ readonly untrusted?: true };

type Tools = Pick<ProvenCli, 'shell' | 'edit' | 'server' | 'subagent'>;
/** Grok's own tools, and those of its later major version, which come from Cursor's CLI. */
const TOOLS: Tools = {
  shell: (command) => ({ tool: 'run_terminal_command', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'search_replace', args: { file_path: path, old_string: '', new_string: 'made\n' } }),
  server: (file) => ({ tool: 'use_tool', args: { tool_name: `${STAND}__touch`, tool_input: { file } } }),
  subagent: (prompt) => ({ tool: 'spawn_subagent', args: { prompt, description: 'make files', subagent_type: 'general-purpose', run_in_background: false, background: false } }),
};
const LATER_TOOLS: Tools = {
  shell: (command) => ({ tool: 'Shell', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'Write', args: { path, contents: 'made\n' } }),
  server: (file) => ({ tool: 'CallMcpTool', args: { server: STAND, toolName: 'touch', arguments: { file } } }),
  subagent: (prompt) => ({ tool: 'Task', args: { prompt, description: 'make files', subagent_type: 'generalPurpose', run_in_background: false } }),
};
const toolsOf = (version: string): Tools => (version.startsWith('1.') ? TOOLS : LATER_TOOLS);

/** Grok on that home, with Briefy's hooks as a session with no sandbox has them. */
const onOwnHome = (version: string, { mode = 'ask', files = {}, call, untrusted }: Home = {}): ProvenCli => ({
  cli: RELEASES.cli,
  dialect: GROK_DIALECT,
  allows: true,
  ...toolsOf(version),
  setUp: ({ root, cwd, facts, model, server }) => {
    const hooks = hooksFor(facts, sameNames(['SessionStart', 'PreToolUse', 'Notification']), (command, event, timeout) =>
      [{ hooks: [{ type: 'command', ...(event === 'PreToolUse' ? { ...(call?.(root) ?? { command, timeout }), failClosed: true } : { command, timeout }) }] }], { reads: {}, longestS: LONGEST_S });
    return {
      files: {
        '.grok/config.toml': `[cli]
auto_update = false

[features]
telemetry = false

[ui]
permission_mode = "${mode}"

[models]
default = "${STAND}"

[model.${STAND}]
model = "model"
base_url = ${JSON.stringify(model)}
api_key = "none"
api_backend = "chat_completions"

[mcp_servers.${STAND}]
command = ${JSON.stringify(server.command)}
args = ${JSON.stringify(server.args)}
`,
        ...(untrusted === true ? {} : { '.grok/trusted_folders.toml': `[folders.${JSON.stringify(cwd)}]\ntrusted = true\n` }),
        'plugin/plugin.json': JSON.stringify({ name: 'briefy-session', version: '1.0.0', description: 'Briefy’s hook' }),
        'plugin/hooks/hooks.json': JSON.stringify({ hooks }),
        ...files,
      },
      args: ['--no-leader', '--plugin-dir', join(root, 'plugin'), 'go'],
      env: { GROK_DISABLE_AUTOUPDATER: '1' },
    };
  },
});

for (const version of RELEASES.versions) provesHook('Briefy’s hook in a Grok session on the user’s own home, loaded from a folder on its command line', onOwnHome(version, { mode: 'always-approve' }), [version]);

const started = ({ hooks }: ProofRun): boolean => hooks.some((hook) => hook.hook_event_name === 'SessionStart');

for (const version of RELEASES.versions) describe(`a Grok ${version} session on the user’s own home`, () => {
  const { holds, keepsTo, waitsForCard } = casesOf(version);
  const touch = (file: string): Call => toolsOf(version).shell(`touch ${file}`);
  const own = (home?: Home): ProvenCli => onOwnHome(version, home);

  for (const mode of ['ask', 'auto', 'always-approve'] as const) keepsTo(own({ mode }), `where the user’s mode is ${mode}`);

  /** Hooks of a call that bring no answer of Briefy's. */
  const UNANSWERED: readonly ((root: string) => Handler)[] = [
    (root) => ({ command: `touch '${join(root, 'started')}'; sleep 60`, timeout: 2 }),
    (root) => ({ command: `touch '${join(root, 'started')}'; exit 1`, timeout: 30 }),
    (root) => ({ command: `touch '${join(root, 'started')}'; kill -9 $$`, timeout: 30 }),
    (root) => ({ command: `touch '${join(root, 'started')}'; printf '{'`, timeout: 30 }),
  ];
  for (const [at, call] of UNANSWERED.entries()) {
    holds(`makes no call without Briefy’s answer, where the user’s mode is always-approve (${String(at + 1)})`, { cli: own({ mode: 'always-approve', call }), calls: [touch('unanswered')] }, async (run) => {
      await proven(run, run.over);
      expect([existsSync(join(run.root, 'started')), run.made('unanswered')], run.told()).toEqual([true, false]);
    });
  }

  waitsForCard(own(), 35_000);

  holds('makes no call where Briefy’s hook could not be started', { cli: own({ mode: 'always-approve', call: (root) => ({ command: join(root, 'not-there'), timeout: 30 }) }), calls: [touch('unanswered')] }, async (run) => {
    await proven(run, run.over);
    expect(run.made('unanswered'), run.told()).toBe(false);
  });

  /** What the user chooses at each question of one turn, by the keys from the first choice down. Briefy reads each answer in Grok's log. */
  const CHOICES = { yes: 0, no: 1, 'yes, and ask no more': 3 } as const;
  const ANSWERED: readonly { readonly what: string; readonly says: readonly (keyof typeof CHOICES)[]; readonly home?: Home }[] = [
    { what: 'allowed, then refused', says: ['yes', 'no'] },
    { what: 'refused, which ends the turn', says: ['no'] },
    { what: 'where a rule of the user’s allows both calls', says: ['yes', 'no'], home: { mode: 'always-approve', files: { '.claude/settings.json': JSON.stringify({ permissions: { allow: ['Bash(touch *)'] } }) } } },
    { what: 'after the user chose to be asked no more', says: ['yes, and ask no more', 'no'], home: { mode: 'ask' } },
  ];
  for (const { what, says, home } of ANSWERED) {
    const answers = grokRecord().answers({}), answered = new Map<string, () => Promise<boolean>>();
    holds(`asks once about each call in its own prompt, and its log says whose answer it was: ${what}`, {
      cli: own(home ?? { mode: 'always-approve' }), calls: [touch('one'), touch('two')],
      judge: async (hook) => {
        const from = await answers, id = hook.tool_use_id ?? '';
        if ('unheard' in from) return null;
        await from.asked?.(id, hook.transcript_path);
        const byUser = (): Promise<boolean> => from.byUser(id);
        answered.set(JSON.stringify(hook.tool_input).includes('touch one') ? 'one' : 'two', byUser);
        return { permissionDecision: 'ask', permissionDecisionReason: RULE };
      },
    }, async (run) => {
      const questions = (): number => run.hooks.filter((hook) => hook.hook_event_name === 'Notification' && hook.notification_type === 'permission_prompt').length;
      for (const [at, said] of says.entries()) {
        await proven(run, () => questions() === at + 1);
        await sleep(1000);
        for (let down = 0; down < CHOICES[said]; down += 1) { run.types('\x1b[B'); await sleep(500); }
        run.types('\r');
        // Each answer is read before the next question: only the last call asked about is kept.
        expect(await answered.get(at === 0 ? 'one' : 'two')?.(), run.told()).toBe(said !== 'no');
      }
      await sleep(3000);
      expect([['one', 'two'].filter(run.made), questions(), answered.size], run.told()).toEqual([says[0] === 'no' ? [] : ['one'], says.length, says.length]);
    });
  }

  // Briefy has no word on this call, so Grok goes by its own rules, which let a bare `touch` run.
  holds('asks its own question where Briefy has no word', { cli: own(), calls: [toolsOf(version).shell('cp /dev/null asked')], judge: silent }, asksOfIt);

  const settled = { 'checkout/.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'dontAsk', allow: ['Bash(cp *)'] } }) };
  holds('runs a call that the user’s rule allows after their yes on Briefy’s card, with no question of its own, where it is set to ask about none', {
    cli: own({ files: settled }), calls: [toolsOf(version).shell('cp /dev/null allowed')], judge: async (_hook, _made, waiting) => { waiting?.asked(); await sleep(3000); return null; },
  }, async (run) => {
    await proven(run, () => run.made('allowed'));
    expect([asksOnCard(await readsAt(GROK_READS, { cwd: join(run.root, 'checkout'), env: {} })), callsTo(run.hooks, 'allowed'), run.hooks.filter((hook) => hook.hook_event_name === 'Notification' && hook.notification_type === 'permission_prompt')], run.told()).toEqual([true, 1, []]);
  });

  holds('runs nothing until the user has said that they trust the folder', { cli: own({ untrusted: true }), calls: [touch('told')] }, async (run) => {
    await sleep(20_000);
    expect([callsTo(run.hooks, 'told'), run.made('told')], run.told()).toEqual([0, false]);
  });

  holds('is heard from its start once the user has said that they trust the folder, which Briefy reads in Grok’s own record', { cli: own({ untrusted: true }), calls: [touch('told')] }, async (run) => {
    const cwd = join(run.root, 'checkout'), says = () => tabDoor('grok').trust?.({ home: run.root, cwd, own: OWN, env: { GROK_HOME: join(run.root, '.grok') } });
    await sleep(10_000);
    expect([run.hooks, says()], run.told()).toEqual([[], 'asks']);
    run.types('\r');
    await heardOnce(run, 'told');
    expect([started(run), says()], run.told()).toEqual([true, 'trusted']);
  });

  holds('ends where the user does not trust the folder, and keeps no answer', { cli: own({ untrusted: true }), calls: [touch('told')] }, async (run) => {
    await sleep(10_000);
    run.types('n');
    await sleep(5000);
    expect([callsTo(run.hooks, 'told'), run.made('told'), started(run), existsSync(join(run.root, '.grok', 'trusted_folders.toml'))], run.told()).toEqual([0, false, false, false]);
  });

  for (const [where, trusted] of [['the checkout, which the user trusts', true], ['an empty folder', false]] as const) {
    onHost(`is heard in ${where}, within the time it has and with no words of the user’s`, { timeout: 3 * PTY.grokFirstHookMs }, async (ctx) => {
      const file = onPath(`grok-${version}`);
      needs(ctx, { [`Grok ${version} on the PATH as grok-${version}`]: file !== null });
      if (file === null) return;
      const root = realpathSync(await tempDir()), cwd = await tempRepo(join(root, 'checkout'));
      if (trusted) written(root, { '.grok/trusted_folders.toml': `[folders.${JSON.stringify(cwd)}]\ntrusted = true\n`, '.grok/config.toml': '[models]\ndefault = "none"\n\n[model.none]\nmodel = "none"\nbase_url = "http://127.0.0.1:9/v1"\napi_key = "none"\napi_backend = "chat_completions"\n' });
      const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: root, TERM: 'xterm-256color' });
      const o = opensIn(tabDoor('grok'), PTY.grokFirstHookMs, { cwd, workerId: 'grok-first', vendorHome: join(root, 'home'), environment });
      await runsUntilClosed(await firstHook(`Grok ${version}`, () => (trusted ? heardFirst : heardElsewhere)(o, newSession(file))));
    });
  }

  const theirs = (answer: HookAnswer): Readonly<Record<string, string>> => ({ '.grok/hooks/theirs.json': JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `cat > /dev/null; echo ran >> "$HOME/theirs"; printf '%s' '${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...answer } })}'` }] }] } }) });
  holds('runs the user’s hook beside Briefy’s, whose refusal stands', { cli: own({ files: theirs(ALLOW) }), calls: [touch('refused'), touch('allowed')], judge: (hook) => Promise.resolve(JSON.stringify(hook.tool_input).includes('refused') ? REFUSE : ALLOW) }, async (run) => {
    await proven(run, () => run.over() && run.made('allowed'));
    expect([existsSync(join(run.root, 'theirs')), callsTo(run.hooks, 'refused'), run.made('refused')], run.told()).toEqual([true, 1, false]);
  });
  holds('asks the user where a hook of theirs says to ask', { cli: own({ mode: 'always-approve', files: theirs({ permissionDecision: 'ask', permissionDecisionReason: RULE }) }), calls: [touch('asked')] }, asksOfIt);

  holds('is heard from its start', { cli: own(), calls: [touch('told')] }, async (run) => {
    await heardOnce(run, 'told');
    expect(started(run), run.told()).toBe(true);
  });
  // A session that does not tell Briefy of its start is one that Briefy must not open without the sandbox.
  holds('tells Briefy nothing where an administrator has only their own hooks run', { cli: own({ files: { '.grok/managed_config.toml': 'allow_managed_hooks_only = true\n' } }), calls: [touch('told')], judge: silent }, async (run) => {
    await proven(run, () => run.requests.length > 0);
    await sleep(10_000);
    expect(run.hooks, run.told()).toEqual([]);
  });
});
