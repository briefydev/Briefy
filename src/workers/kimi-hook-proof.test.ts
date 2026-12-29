// Briefy's hook in the real Kimi Code: in a plugin of a session's own home, and in one of the user's list, where Kimi runs on
// the user's own home.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, vi } from 'vitest';
import { z } from 'zod';
import { writeConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { ROOM_BROWSER_NOTE } from './browser-asks.js';
import { callsTo, casesOf, heardOnce, proven, provesHook, silent, STAND, type ProvenCli } from './hook-proof-fixture.js';
import { KIMI_DIALECT, KIMI_OWN, kimiPlugin, onOwnHome, writePlugin } from './kimi-own.js';
import { lastRan } from './kimi-record.js';
import { kimiHome } from './kimi-room.js';
import { unjailed } from './jail.js';
import { OWN } from './own-fixture.js';
import { TerminalEnvironment } from './terminal-env.js';

/** CI reads this line and installs each as `kimi-<version>`: the oldest one that Briefy opens, and a later one. */
const RELEASES = { cli: 'kimi', pkg: '@moonshot-ai/kimi-code', versions: ['2.1.1', '2.11.0'] } as const;

/** Where Kimi keeps that the user trusts a folder: by its name and the start of its path's hash. */
const trustOf = (cwd: string, home = 'home/kimi'): string => `${home}/workspace-trust/wd_${basename(cwd)}_${createHash('sha256').update(cwd).digest('hex').slice(0, 12)}`;

const onModel = (url: string): Readonly<Record<string, string>> => ({ KIMI_MODEL_NAME: 'model', KIMI_MODEL_API_KEY: 'none', KIMI_MODEL_PROVIDER_TYPE: 'openai', KIMI_MODEL_BASE_URL: url, KIMI_MODEL_CAPABILITIES: 'tool_use' });
const KIMI: ProvenCli = {
  cli: RELEASES.cli,
  typed: true,
  shell: (command) => ({ tool: 'Bash', args: { command, description: 'make a file' } }),
  edit: (path) => ({ tool: 'Write', args: { path, content: 'made\n' } }),
  server: (file) => ({ tool: `mcp__${STAND}__touch`, args: { file } }),
  subagent: (prompt) => ({ tool: 'Agent', args: { prompt, description: 'make files' } }),
  setUp: ({ root, cwd, facts, model, server }) => ({
    env: {
      ...kimiHome({ home: join(root, 'home'), facts, cwd, masked: null }),
      ...onModel(model),
    },
    files: {
      [trustOf(cwd)]: JSON.stringify({ root: cwd, trustedAt: 1 }),
      'home/kimi/mcp.json': JSON.stringify({ mcpServers: { [STAND]: server } }),
    },
    args: ['--auto'],
  }),
};

provesHook('Briefy’s hook in a Kimi session, loaded from a plugin of its home', KIMI, RELEASES.versions);

/** Those whose model is given what a hook says at a session's start. */
const TOLD_AT_START: readonly string[] = ['2.11.0'];
/** The user's own Kimi, in their home. */
const THEIRS = '.kimi-code';
/** Where the user's own plugin notes each start of a session. */
const STARTS = 'mine-started';
/** Kimi on the user's own home, with Briefy's plugin in their list beside one of theirs. `tab`: whether Briefy started it. */
const onTheirs = (mode: string, { tab }: { readonly tab: boolean } = { tab: true }): ProvenCli => ({
  ...KIMI,
  dialect: KIMI_DIALECT,
  setUp: ({ root, cwd, facts, model, server }) => {
    writePlugin();
    const mine = join(root, 'mine'), at = '2026-01-01T00:00:00.000Z';
    const list = JSON.stringify({ version: 1, plugins: [{ id: 'mine', root: mine, source: 'local-path', enabled: true, installedAt: at, updatedAt: at, originalSource: mine }] }, null, 2);
    return {
      env: { ...(tab ? onOwnHome({ home: join(root, 'home'), facts }) : { KIMI_CODE_NO_AUTO_UPDATE: '1' }), ...onModel(model) },
      files: {
        [`${THEIRS}/plugins/installed.json`]: kimiPlugin(join(root, THEIRS)).put(list) ?? '',
        'mine/kimi.plugin.json': JSON.stringify({ name: 'mine', version: '1.0.0', description: 'mine', hooks: [
          { event: 'PreToolUse', command: `cat >/dev/null; touch '${join(root, 'mine-ran')}'`, timeout: 30 },
          { event: 'SessionStart', command: `cat >/dev/null; echo started >>'${join(root, STARTS)}'`, timeout: 30 },
        ] }),
        [trustOf(cwd, THEIRS)]: JSON.stringify({ root: cwd, trustedAt: 1 }),
        [`${THEIRS}/mcp.json`]: JSON.stringify({ mcpServers: { [STAND]: server } }),
      },
      args: [mode],
    };
  },
});
for (const mode of ['--auto', '--yolo']) provesHook(`Briefy’s hook in the user’s own Kimi, with ${mode}`, onTheirs(mode), RELEASES.versions);

describe.each(RELEASES.versions)('a Kimi session with no sandbox (%s)', (version) => {
  const { holds, refusesUntaken, waitsForCard } = casesOf(version), cli = onTheirs('--auto');
  waitsForCard(cli, 12_000);
  refusesUntaken(cli, 'in the user’s own Kimi');
  holds('tells the model Briefy’s word where this version passes it on, runs the user’s own plugin, and has its last call in Kimi’s record', { cli, calls: [cli.shell('touch one'), cli.shell('touch two')], judge: silent }, async (run) => {
    await proven(run, () => run.over() && run.made('two'));
    expect(JSON.stringify(run.requests).includes(JSON.stringify(ROOM_BROWSER_NOTE).slice(1, 60))).toBe(TOLD_AT_START.includes(version));
    const last = run.hooks.findLast((hook) => hook.hook_event_name === 'PreToolUse'), session = run.hooks.find((hook) => hook.hook_event_name === 'SessionStart')?.session_id ?? '';
    const read = lastRan(join(run.root, THEIRS, 'sessions'), 0);
    await vi.waitFor(async () => { expect(await read(session), run.told()).toBe(last?.tool_use_id); }, { timeout: 10_000, interval: 200 });
    expect(existsSync(join(run.root, 'mine-ran'))).toBe(true);
  });
  const calls = [cli.shell('touch one')];
  holds('is heard again after another Kimi wrote the list without Briefy’s plugin, and the row says it meanwhile', { cli, calls }, async (run) => {
    const { root, hooks, says, made } = run, home = join(root, 'home'), kimi = join(root, THEIRS), entry = kimiPlugin(kimi), env = { KIMI_CODE_HOME: kimi };
    const list = (): string => readFileSync(entry.file, 'utf8'), session = (): string => hooks.find((hook) => hook.hook_event_name === 'SessionStart')?.session_id ?? '';
    const row = (): Promise<string | null> => KIMI_OWN.hookOff({ env, home, session, heard: new Set(hooks.flatMap((hook) => (hook.hook_event_name === 'PreToolUse' ? [hook.tool_use_id ?? ''] : []))) });
    const starts = (): number => (existsSync(join(root, STARTS)) ? readFileSync(join(root, STARTS), 'utf8').split('\n').length : 0);
    // A reload starts the session again, on the list as it is then. Kimi refuses one while a turn is ending, and it is typed again.
    const reloads = async (): Promise<void> => {
      const before = starts();
      await says('/reload', () => starts() > before);
      expect(starts(), run.told()).toBeGreaterThan(before);
    };
    const calling = async (file: string): Promise<void> => { calls.push(cli.shell(`touch ${file}`)); await says('go', () => made(file)); };
    await proven(run, () => run.over() && made('one'));
    await writeConfig(paths.config, { hookIn: { kimi: 'yes' } });
    await KIMI_OWN.prepare({ home, cwd: root, file: '', jail: unjailed(), reads: () => true, own: OWN, environment: TerminalEnvironment.from(env) });
    const { plugins } = z.object({ plugins: z.array(z.looseObject({ id: z.string() })) }).parse(JSON.parse(list())), mine = plugins.filter(({ id }) => id === 'mine');
    writeFileSync(entry.file, JSON.stringify({ version: 1, plugins: [...mine, ...mine.map((each) => ({ ...each, id: 'newer' }))] }));
    await reloads();
    await calling('two');
    expect([made('two'), callsTo(hooks, 'two')], run.told()).toEqual([true, 0]);
    await vi.waitFor(async () => { expect(await row(), run.told()).toMatch(/did not tell of/u); }, { timeout: 10_000, interval: 200 });
    expect(['mine', 'newer', 'briefy-tab'].filter((id) => !list().includes(`"id":"${id}"`))).toEqual([]);
    await reloads();
    await calling('three');
    await heardOnce(run, 'three');
    await vi.waitFor(async () => { expect(await row(), run.told()).toBe(null); }, { timeout: 10_000, interval: 200 });
    expect(await KIMI_OWN.ended({ home })).toEqual([]);
    expect(['mine', 'newer', 'briefy-tab'].map((id) => list().includes(`"id":"${id}"`))).toEqual([true, true, false]);
  });
  holds('says and stops nothing in a Kimi that Briefy did not start', { cli: onTheirs('--auto', { tab: false }), calls: [cli.shell('touch outside')], judge: () => Promise.reject(new Error('heard')) }, async (run) => {
    await proven(run, () => run.over() && run.made('outside'));
    expect(run.hooks, run.told()).toEqual([]);
  });
});
