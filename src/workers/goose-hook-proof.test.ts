// Briefy's hook in the real Goose, in a plugin of a session's own home: one that holds nothing of the user's, and one that
// links to what they keep.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { expect } from 'vitest';
import { headFields } from './front-matter.js';
import { GOOSE_DIALECT, gooseHome, pluginHooks } from './goose-room.js';
import { provesHook, STAND, type ProvenCli } from './hook-proof-fixture.js';

/** CI reads this line and installs each as `goose-<version>`, from the archives named in `.github/clis`. */
const RELEASES = { cli: 'goose', pkg: 'aaif-goose/goose', versions: ['1.55.0', '1.64.0'] } as const;

type Place = Parameters<ProvenCli['setUp']>[0];
/** The user's own choices, in Goose's config: JSON is YAML too. */
const configText = ({ command, args }: Place['server'], more: object = {}): string => JSON.stringify({
  GOOSE_TELEMETRY_ENABLED: false,
  extensions: { [STAND]: { enabled: true, type: 'stdio', name: STAND, description: 'makes files', cmd: command, args } },
  ...more,
});
/** A session of Briefy's names Anthropic as the provider; the stand-in model speaks as OpenAI's. */
const ARGS = ['session', '--provider', 'openai', '--model', 'model', '--name', STAND];
const onModel = (model: string): Readonly<Record<string, string>> => ({ OPENAI_BASE_URL: model, OPENAI_API_KEY: 'none' });

const GOOSE: ProvenCli = {
  cli: RELEASES.cli,
  dialect: GOOSE_DIALECT,
  typed: true,
  shell: (command) => ({ tool: 'shell', args: { command } }),
  edit: (path) => ({ tool: 'write', args: { path, content: 'made\n' } }),
  server: (file) => ({ tool: `${STAND}__touch`, args: { file } }),
  subagent: (instructions) => ({ tool: 'delegate', args: { instructions } }),
  answersWith: ['recipe__final_output', 'final_output'],
  setUp: ({ root, facts, model, server }) => ({
    env: { ...gooseHome({ home: join(root, 'home'), facts, masked: null }), ...onModel(model) },
    files: { 'home/goose/config/config.yaml': configText(server) },
    args: ARGS,
  }),
};

provesHook('Briefy’s hook in a Goose session, loaded from a plugin of its home', GOOSE, RELEASES.versions);

const HOME = join('home', 'goose'), PLUGINS = join('.agents', 'plugins'), SETTINGS = join('.config', 'goose', 'settings.json');
/** The session's name for each of the user's own, and where the user keeps it. */
const KEPT = { config: join('.config', 'goose'), data: join('.local', 'share', 'goose'), state: join('.local', 'state', 'goose') };
const CONFIG = join(KEPT.config, 'config.yaml');
const BRIEFYS = `briefy-${randomUUID()}`;
/** The user's plugins: one that is on, one that is off in their config, and one that is off in their plugin settings. */
const MINE = 'mine', OFF = 'off-in-config', UNWANTED = 'off-in-settings';
const THEIRS = [MINE, OFF, UNWANTED];
const RAN = 'ran-';
const hooksIn = (plugin: string): string => join(plugin, 'hooks', 'hooks.json');
/** A plugin that allows each call, and leaves a file that says it ran. */
const allows = (root: string, name: string): string =>
  JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `cat > /dev/null; touch '${join(root, `${RAN}${name}`)}'; echo '{"decision":"allow"}'` }] }] } });
const choicesOf = (root: string): Readonly<Record<string, { readonly enabled: boolean }>> => ({ [join(root, PLUGINS, OFF)]: { enabled: false } });
const configured = z.object({ GOOSE_MODE: z.string().optional(), plugins: z.unknown() });
const configIn = (root: string): z.infer<typeof configured> => configured.parse(headFields(readFileSync(join(root, CONFIG), 'utf8')));

/** Goose on a home that links to the user's config, sessions and plugins, in a project with these plugins of its own. */
const onTheirs = (project: readonly string[]): ProvenCli => ({
  ...GOOSE,
  setUp: ({ root, cwd, facts, model, server }) => {
    const links = { ...KEPT, [SETTINGS]: SETTINGS, ...Object.fromEntries(THEIRS.map((name) => [join(PLUGINS, name), join(PLUGINS, name)])) };
    for (const folder of Object.values(KEPT)) mkdirSync(join(root, folder), { recursive: true });
    for (const [name, theirs] of Object.entries(links)) {
      mkdirSync(dirname(join(root, HOME, name)), { recursive: true });
      symlinkSync(join(root, theirs), join(root, HOME, name));
    }
    const choices = [...[...THEIRS, BRIEFYS].map((name) => [join(root, HOME, PLUGINS, name), { enabled: name !== OFF }]), ...project.map((name) => [join(cwd, PLUGINS, name), { enabled: true }])];
    return {
      env: { GOOSE_PATH_ROOT: join(root, HOME), GOOSE_DISABLE_KEYRING: '1', PLUGINS: JSON.stringify(Object.fromEntries(choices)), ...onModel(model) },
      files: {
        [CONFIG]: configText(server, { plugins: choicesOf(root) }),
        [SETTINGS]: JSON.stringify({ disabledPlugins: [UNWANTED] }),
        [hooksIn(join(HOME, PLUGINS, BRIEFYS))]: pluginHooks(facts),
        ...Object.fromEntries(THEIRS.map((name) => [hooksIn(join(PLUGINS, name)), allows(root, name)])),
        ...Object.fromEntries(project.map((name) => [hooksIn(join('checkout', PLUGINS, name)), allows(root, name)])),
      },
      args: ARGS,
    };
  },
  after: async ({ root }, says) => {
    await says('/mode approve', () => configIn(root).GOOSE_MODE === 'approve');
    const { GOOSE_MODE: mode, plugins } = configIn(root);
    expect({
      mode, plugins,
      links: Object.keys(KEPT).map((name) => readlinkSync(join(root, HOME, name))),
      sessions: existsSync(join(root, KEPT.data, 'sessions', 'sessions.db')),
      ran: readdirSync(root).filter((name) => name.startsWith(RAN)).sort(),
    }).toEqual({
      mode: 'approve', plugins: choicesOf(root),
      links: Object.values(KEPT).map((folder) => join(root, folder)),
      sessions: true,
      ran: [MINE, ...project].map((name) => `${RAN}${name}`).sort(),
    });
  },
});

provesHook('Briefy’s hook beside the user’s own Goose plugins, where the settings and sessions that Goose saves are theirs', onTheirs([]), RELEASES.versions);
provesHook('Briefy’s hook beside a project’s Goose plugins and the user’s', onTheirs(['briefy', 'project']), RELEASES.versions);
