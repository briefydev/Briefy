// Briefy's hook in the real Goose: in a plugin of a session's own home, and in one of the checkout, where Goose runs on the
// user's own folders.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { describe, expect } from 'vitest';
import { heardFirst } from './first-hook.js';
import { unjailed } from './jail.js';
import { firstHook, newSession, opensIn, OWN, runsUntilClosed, tabDoor } from './own-fixture.js';
import { TerminalEnvironment } from './terminal-env.js';
import { headFields } from './front-matter.js';
import { checkoutHooks, withoutPlugin } from './goose-own.js';
import { GOOSE_DIALECT, gooseHome } from './goose-room.js';
import { factsEnv } from './browser-asks.js';
import { inSession, PROOF_MS, proofHome, proven, provesHook, STAND, type ProvenCli } from './hook-proof-fixture.js';
import { needs, onHost } from './jail-fixture.js';
import { PLUGIN, PLUGINS } from './own-files.js';
import { writeMade } from './room-home.js';
import { onPath } from '../providers/cli-bins.js';
import { PTY } from '../core/budgets.js';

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

/** Its dialogs take no first prompt. */
const DIALOG: ProvenCli = {
  cli: RELEASES.cli,
  dialect: GOOSE_DIALECT,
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
const GOOSE: ProvenCli = { ...DIALOG, typed: true };

provesHook('Briefy’s hook in a Goose session, loaded from a plugin of its home', GOOSE, RELEASES.versions);

/** Where Goose keeps what is the user's, in their home. */
const KEPT = join('.config', 'goose'), CONFIG = join(KEPT, 'config.yaml'), SESSIONS = join('.local', 'share', 'goose', 'sessions', 'sessions.db');
const BRIEFYS = `${PLUGIN}${randomUUID()}`;
/** The user's plugins: one that is on, one that is off in their config, one that is off in their plugin settings, and one
 *  that comes while the session runs. */
const MINE = 'mine', OFF = 'off-in-config', UNWANTED = 'off-in-settings', LATE = 'late';
const THEIRS = [MINE, OFF, UNWANTED];
const RAN = 'ran-', KEY = 'stand-in-key';
const hooksIn = (plugins: string, name: string): string => join(plugins, name, 'hooks', 'hooks.json');
/** A plugin that allows each call, and leaves a file that says it ran. */
const allows = (root: string, name: string): string =>
  JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `cat > /dev/null; touch '${join(root, `${RAN}${name}`)}'; echo '{"decision":"allow"}'` }] }] } });
const choices = (plugins: string, names: readonly string[]): Readonly<Record<string, { readonly enabled: boolean }>> => Object.fromEntries(names.map((name) => [join(plugins, name), { enabled: name !== OFF }]));
/** The user's config as they left it. */
const theirConfig = (root: string, server: Place['server']): string => configText(server, { plugins: choices(join(root, PLUGINS), [OFF]) });
const configured = z.object({ GOOSE_MODE: z.string().optional(), plugins: z.record(z.string(), z.unknown()) });
const configIn = (text: string | null): z.infer<typeof configured> => configured.parse(headFields(text ?? ''));
/** The user's folders by the names their terminal gives them, in place of this machine's. */
const theirPlaces = (root: string): Readonly<Record<string, string>> => ({ XDG_CONFIG_HOME: join(root, '.config'), XDG_DATA_HOME: join(root, '.local', 'share'), XDG_STATE_HOME: join(root, '.local', 'state'), GOOSE_DISABLE_KEYRING: '1' });

/** Goose as the user starts it, in a checkout with Briefy's plugin and these of the project. */
const asTheirs = (project: readonly string[]): ProvenCli => ({
  ...GOOSE,
  setUp: ({ root, facts, model, server }) => ({
    env: { ...theirPlaces(root), ...onModel(model), ...factsEnv(facts) },
    files: {
      [CONFIG]: theirConfig(root, server),
      [join(KEPT, 'settings.json')]: JSON.stringify({ disabledPlugins: [UNWANTED] }),
      [hooksIn(join('checkout', PLUGINS), BRIEFYS)]: checkoutHooks(facts),
      ...Object.fromEntries(THEIRS.map((name) => [hooksIn(PLUGINS, name), allows(root, name)])),
      ...Object.fromEntries(project.map((name) => [hooksIn(join('checkout', PLUGINS), name), allows(root, name)])),
    },
    args: ARGS,
  }),
});

const PLACES = [['beside the user’s own Goose plugins', []], ['beside a project’s Goose plugins and the user’s', ['briefy', 'project']]] as const;
for (const [where, project] of PLACES) provesHook(`Briefy’s hook ${where}`, asTheirs(project), RELEASES.versions);

describe.each(RELEASES.versions)('a Goose session with no sandbox (%s)', (version) => {
  for (const [where, project] of PLACES) onHost(`runs the plugins the user has on, and keeps what Goose saves where the user’s Goose has it, ${where}`, { timeout: PROOF_MS }, async (ctx) => {
    const { root, cwd } = await proofHome(), saved = (): string => readFileSync(join(root, CONFIG), 'utf8'), late = join(root, PLUGINS, LATE);
    await inSession(ctx, { version, cli: asTheirs(project), at: { root, cwd }, calls: () => ({ session: [GOOSE.shell('touch made')], inside: [], files: [] }), judge: () => Promise.resolve(null) }, async (run) => {
      await proven(run, () => run.over() && run.made('made'));
      await run.says('/mode approve', () => configIn(saved()).GOOSE_MODE === 'approve');
      mkdirSync(late);
      // Goose looks for plugins again as it lists their skills.
      await run.says('/skills', () => late in configIn(saved()).plugins);
    });
    const after = configIn(withoutPlugin(saved(), { before: '', plugin: join(cwd, PLUGINS, BRIEFYS) }));
    expect({ ...after, sessions: existsSync(join(root, SESSIONS)), ran: readdirSync(root).filter((name) => name.startsWith(RAN)).sort() }).toEqual({
      GOOSE_MODE: 'approve',
      plugins: { ...choices(join(root, PLUGINS), [...THEIRS, LATE]), ...choices(join(cwd, PLUGINS), project) },
      sessions: true,
      ran: [MINE, ...project].map((name) => `${RAN}${name}`).sort(),
    });
  });

  onHost('is heard within the time it has, and leaves nothing of Briefy’s in the user’s config and each setting of theirs as it was', { timeout: PROOF_MS }, async (ctx) => {
    const name = `${RELEASES.cli}-${version}`, file = onPath(name), door = tabDoor(RELEASES.cli);
    needs(ctx, { [`goose ${version} on the PATH as ${name}`]: file !== null });
    if (file === null) throw new Error('no Goose');
    const { root, cwd } = await proofHome(), home = join(root, 'home'), config = join(root, CONFIG);
    // Nothing answers there.
    const environment = TerminalEnvironment.from({ PATH: process.env['PATH'] ?? '', HOME: root, TERM: 'xterm-256color', ...theirPlaces(root), ...onModel('http://127.0.0.1:9'), GOOSE_PROVIDER: 'openai', GOOSE_MODEL: 'model' });
    const leaves = async (theirs: string): Promise<string> => {
      const session = newSession(file);
      writeMade(config, theirs);
      await door.prepare?.({ home, cwd, file, jail: unjailed(), reads: () => true, own: OWN, environment, opening: session });
      await runsUntilClosed(await firstHook(`Goose ${version}`, () => heardFirst(opensIn(door, PTY.gooseFirstHookMs, { cwd, workerId: 'goose-first', vendorHome: home, environment }), session)));
      expect(existsSync(join(cwd, '.agents'))).toBe(false);
      return readFileSync(config, 'utf8');
    };
    const first = await leaves('GOOSE_TELEMETRY_ENABLED: false\nGOOSE_MODE: approve\n'), { extensions, ...theirs } = headFields(first) ?? {};
    // Goose adds its own extensions where a config has none.
    expect([theirs, extensions !== undefined, first.includes(PLUGIN)]).toEqual([{ GOOSE_TELEMETRY_ENABLED: false, GOOSE_MODE: 'approve' }, true, false]);
    // It has nothing more to add to this one.
    const settled = `# mine\n${first}`;
    expect(await leaves(settled)).toBe(settled);
  });

  onHost('keeps a sign-in in Goose’s own dialog in the user’s own Goose folder', { timeout: PROOF_MS }, async (ctx) => {
    const dialog: ProvenCli = {
      ...DIALOG,
      setUp: ({ root, facts }) => ({
        env: { ...theirPlaces(root), GOOSE_PROVIDER: 'openai' },
        files: { [CONFIG]: 'GOOSE_TELEMETRY_ENABLED: false\n', [hooksIn(join('checkout', PLUGINS), BRIEFYS)]: checkoutHooks(facts) },
        args: ['configure'],
      }),
    };
    await inSession(ctx, { version, cli: dialog, calls: () => ({ session: [], inside: [], files: [] }), judge: () => Promise.resolve(null) }, async ({ root, says, told }) => {
      const secrets = join(root, KEPT, 'secrets.yaml'), kept = (): boolean => existsSync(secrets) && readFileSync(secrets, 'utf8').includes(KEY);
      // The first choice is the providers, the next is the one in use, and then Goose offers to take its key.
      for (const next of ['Which model provider', 'OPENAI_API_KEY', 'Enter value for']) await says('', () => told().includes(next));
      await says(KEY, kept);
      expect(kept(), told()).toBe(true);
    });
  });
});
