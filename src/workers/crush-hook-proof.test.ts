// Briefy's hook in the real Crush, in the config of a session's own home.
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect } from 'vitest';
import { quoted } from '../core/shell.js';
import { OWN_DOOR, ownArgs } from './crush-own.js';
import { crushHome, roomArgs } from './crush-room.js';
import { inSession, PROOF_MS, proven, provesHook, STAND, SUBAGENT, type Call, type Judge, type ProvenCli } from './hook-proof-fixture.js';
import { unjailed } from './jail.js';
import { onHost } from './jail-fixture.js';
import { OWN, written } from './own-fixture.js';
import { DECISION_DIALECT, textIn } from './room-home.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `crush-<version>`. */
const RELEASES = { cli: 'crush', pkg: '@charmland/crush', versions: ['1.1.0', '1.2.1'] } as const;

const MODEL = { provider: STAND, model: 'model' };
/** The user's own choices, on the stand-in model at this address. */
const theirs = (model: string) => ({
  providers: { [STAND]: { type: 'openai-compat', base_url: model, api_key: 'none', models: [{ id: MODEL.model, name: MODEL.model, context_window: 200_000, default_max_tokens: 4096 }] } },
  models: { large: MODEL, small: MODEL },
});

const CRUSH: ProvenCli = {
  cli: RELEASES.cli,
  dialect: DECISION_DIALECT,
  typed: true,
  shell: (command) => ({ tool: 'bash', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'write', args: { file_path: path, content: 'made\n' } }),
  server: (file) => ({ tool: `mcp__${STAND}__touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'agent_dispatch', args: { prompt, label: 'maker' } }),
  setUp: ({ root, cwd, facts, model, server }) => {
    const home = join(root, 'home');
    return {
      env: { ...crushHome({ home, facts, cwd, masked: null }), CRUSH_DISABLE_DEFAULT_PROVIDERS: '1' },
      files: {
        // The user's own choices, where Crush keeps them, and a project it has opened before.
        'home/data/crush/crush.json': JSON.stringify({ ...theirs(model), mcp: { [STAND]: { type: 'stdio', ...server } } }),
        'home/data/project/init': '',
      },
      args: [...roomArgs({ resume: false, home }), '--yolo'],
    };
  },
};

provesHook('Briefy’s hook in a Crush session, loaded from the config of its home', CRUSH, RELEASES.versions);

/** Where hooks of the user's own keep each call they hear and each question of Crush's, and where a plugin says that it was loaded. */
const LOGS = { calls: 'their-calls.log', questions: 'their-questions.log', plugin: 'their-plugin.log' } as const;
const PLUGIN = '.crush/plugins/a__b/theirs.sh';
/** On the user's own Crush, with Briefy's hook in the settings folder of a session with no sandbox. The user's own script
 *  leaves early and clears the hooks before it, their checkout is another folder than the tab's, and the project's plugin
 *  is linked as Briefy links it: with its folder, or alone in a folder that git tracks. `data`: the project's data folder, which its settings name where it is not the usual one. */
const ownCrush = (data = '.crush'): ProvenCli => ({
  ...CRUSH,
  allows: true,
  setUp: async ({ root, cwd, facts, model, server }) => {
    const home = join(root, 'home'), main = join(root, 'theirs'), keeps = (log: string): string => `cat >> ${quoted(join(root, log))}`;
    const typed = { HOME: root, XDG_CONFIG_HOME: join(root, '.config'), XDG_DATA_HOME: join(root, '.local', 'share') };
    written(cwd, { 'crush.json': JSON.stringify(data === '.crush' ? {} : { options: { data_directory: data } }), '.crush/.gitignore': '*\n' });
    written(main, { [PLUGIN]: `echo loaded >> ${quoted(join(root, LOGS.plugin))}\n` });
    const link = data === '.crush' ? '.crush/plugins' : PLUGIN;
    mkdirSync(dirname(join(cwd, link)), { recursive: true });
    symlinkSync(join(main, link), join(cwd, link));
    const own = { ...OWN, trusts: main }, environment = TerminalEnvironment.from(typed);
    await OWN_DOOR.prepare({ home, cwd, file: '/cli', jail: unjailed(), reads: () => true, own, environment });
    return {
      env: { ...typed, CRUSH_DISABLE_DEFAULT_PROVIDERS: '1', ...crushHome({ home, facts, cwd, masked: null, own, environment }) },
      files: {
        '.config/crush/crush.json': JSON.stringify({ ...theirs(model), mcp: { [STAND]: { type: 'stdio', ...server } }, hooks: { PreToolUse: [{ command: keeps(LOGS.calls) }] } }),
        '.config/crush/crushrc': `hook remove PreToolUse\nsource ./questions.sh\nexit 0\n`,
        '.config/crush/questions.sh': `hook add PermissionRequest --command ${quoted(keeps(LOGS.questions))}\n`,
        [`theirs/${data}/init`]: '',
      },
      args: ownArgs({ session: '', resume: false }),
    };
  },
});

provesHook('Briefy’s answer in a Crush session on the user’s own settings, with no question of Crush’s', ownCrush(), RELEASES.versions);

describe('a Crush session on the user’s own settings', () => {
  const touch = (file: string): Call => CRUSH.shell(`touch ${file}`), named = (text: string, files: readonly string[]): readonly string[] => files.filter((file) => text.includes(file));
  for (const [version, data] of RELEASES.versions.flatMap((each) => [[each, '.crush'], [each, '.state']] as const)) {
    onHost(`asks about a call that Briefy says nothing of and about no other, beside the user’s own hooks, plugin and conversations in ${data} (${version})`, { timeout: PROOF_MS }, (ctx) => {
      const allowed = ['shell', 'edited', 'inner'], files = [...allowed, 'unsaid'];
      const calls = (cwd: string) => ({ session: [touch('shell'), CRUSH.edit(join(cwd, 'edited')), { tool: 'agent_dispatch', args: { prompt: SUBAGENT, label: 'maker' } }, touch('unsaid')], inside: [touch('inner')], files });
      const judge: Judge = ({ tool_input }) => Promise.resolve(JSON.stringify(tool_input).includes('unsaid') ? null : { permissionDecision: 'allow' });
      return inSession(ctx, { version, cli: ownCrush(data), calls, judge }, async (run) => {
        const said = (log: keyof typeof LOGS): string => textIn(join(run.root, LOGS[log])) ?? '';
        await proven(run, () => said('questions') !== '' && allowed.every(run.made));
        expect({ asked: named(said('questions'), files), made: files.filter(run.made), theirs: named(said('calls'), files) }, run.told()).toEqual({ asked: ['unsaid'], made: allowed, theirs: files });
        expect([run.hooks[0]?.hook_event_name, said('plugin') !== '', existsSync(join(run.root, 'theirs', data, 'crush.db'))], run.told()).toEqual(['Notification', true, true]);
      });
    });
  }
});
