// E160 — the room-only CLIs as the real binaries read them, with no login (rooms P3, task row 19). Asked of each
// installed CLI itself, so no model is called: its version is one a room opens on, every flag its room passes is one
// its own help still names — or, for an option it hides from its help (Cursor's `--disable-indexing` and
// `--agent-endpoint`, keyless rooms, task row 26), its own installed code still declares — the CLIs change weekly — and,
// where the CLI can say it without a session, that it loads
// the room's hooks and not the repo's: Gemini lists the room's extension, enabled; OpenCode's resolved config names
// the room's plugin and none of a hostile repo's. A CLI that is not installed fails its case with the command that
// installs it. On demand, in the vendor set: it needs the CLIs installed.
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { RoomCli, RoomDoor } from '../../workers/adapter.js';
import { roomArgs as copilotArgs } from '../../workers/copilot-room.js';
import { roomArgs as cursorArgs } from '../../workers/cursor-room.js';
import { geminiHome, linked, roomArgs as geminiArgs } from '../../workers/gemini-room.js';
import { opencodeHome, roomArgs as opencodeArgs } from '../../workers/opencode-room.js';
import { roomArgs as aiderArgs } from '../../workers/aider-room.js';
import { kiloHome } from '../../workers/kilo-room.js';
import { roomArgs as piArgs } from '../../workers/pi-room.js';
import { roomArgs as droidArgs } from '../../workers/droid-room.js';
import { roomArgs as kimiArgs } from '../../workers/kimi-room.js';
import { roomArgs as grokArgs } from '../../workers/grok-room.js';
import { roomArgs as crushArgs } from '../../workers/crush-room.js';
import { ownArgs as crushOwnArgs } from '../../workers/crush-own.js';
import { roomArgs as gooseArgs } from '../../workers/goose-room.js';
import type { Readied } from '../../workers/room-door.js';
import { roomOnlyAdapters } from '../../workers/index.js';
import { privateHome, tempDir, tempRepo } from '../../workers/fixture.js';
import { attempt, tryCatch } from '../../core/result.js';
import { held, type Checks } from '../kit.js';
import { unjailed } from '../../workers/jail.js';

const ASK_MS = 60_000;
const SESSION = '00000000-0000-4000-8000-000000000160';
const FIRST = 'e160';
/** How much of a CLI's own words a failed check quotes. */
const QUOTED = 120;

/** What a CLI prints for these arguments, in `cwd`, in a home of the eval's own with `env` over it — its error's words
 *  where it failed. */
const said = async (file: string, args: readonly string[], o: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> } = {}): Promise<string> => {
  const env = { ...process.env, ...(await privateHome()), ...o.env };
  const r = await tryCatch(() => promisify(execFile)(file, [...args], { cwd: o.cwd, env, timeout: ASK_MS }));
  return r.ok ? `${r.value.stdout}${r.value.stderr}` : r.error.message;
};

/** Every flag a room passes, including Pi's short -e, without its value. */
export const flagsIn = (args: readonly string[]): readonly string[] => [...new Set(args.filter((a) => /^--?[a-z]/u.test(a)).map((a) => a.split('=')[0] ?? a))];

/** The room's command lines for this CLI: new, with a first prompt, and taken up again. */
const ARGS: Readonly<Record<string, () => readonly string[]>> = {
  gemini: () => [...geminiArgs({ session: SESSION, resume: false, first: FIRST }), ...geminiArgs({ session: SESSION, resume: true })],
  copilot: () => [...copilotArgs({ session: SESSION, resume: false, first: FIRST }), ...copilotArgs({ session: SESSION, resume: true })],
  cursor: () => cursorArgs({ plugin: '/p', endpoint: 'http://localhost:1', session: SESSION, resume: true, first: FIRST }),
  opencode: () => [...opencodeArgs({ session: SESSION, resume: true }), ...opencodeArgs({ session: '', resume: false, first: FIRST })],
  // Amp's room passes no flags: its version is what is asked of it.
  amp: () => [],
  aider: () => aiderArgs({ home: '/h', resume: true }),
  // Kilo's room passes OpenCode's flags (`kilo-room.ts`).
  kilo: () => ARGS['opencode']?.() ?? [],
  pi: () => piArgs({ home: '/h', session: SESSION, resume: true, first: FIRST }),
  // Qwen's room passes Gemini's flags (`qwen-room.ts`).
  qwen: () => ARGS['gemini']?.() ?? [],
  kimi: () => kimiArgs({ session: SESSION, resume: true }),
  crush: () => [...crushArgs({ home: '/h', resume: true }), ...crushOwnArgs({ session: SESSION, resume: true })],
  goose: () => gooseArgs({ session: SESSION, resume: true }),
  grok: () => [...grokArgs({ session: SESSION, resume: false, first: FIRST }), ...grokArgs({ session: SESSION, resume: true })],
  droid: () => [...droidArgs({ session: SESSION, resume: true }), ...droidArgs({ session: SESSION, resume: false, first: FIRST })],
};

export const flagsFor = (id: string): readonly string[] => flagsIn(ARGS[id]?.() ?? []);
export const helpFor = (id: string): readonly string[] => id === 'goose' ? ['session', '--help'] : ['--help'];

/** The flags of `flags` the CLI's own installed code declares as options: where one is hidden from its help, its
 *  declaration (`"--name`) is still in the scripts beside the CLI's real file. */
export const declaredIn = (file: string, flags: readonly string[]): readonly string[] => {
  const code = attempt(() => {
    const dir = dirname(realpathSync(file));
    return readdirSync(dir)
      .filter((name) => name.endsWith('.js'))
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');
  });
  const declared = new Set(code.ok ? [...code.value.matchAll(/["'](--?[a-z][a-z0-9-]*)(?=["'\s=])/gu)].map((m) => m[1]) : []);
  return flags.filter((f) => declared.has(f));
};

/** Exact option names: a longer option must never stand in for a missing safety flag (task row 26). */
export const flagCheck = (id: string, help: string, hidden: readonly string[]): readonly [string, boolean] => {
  const flags = flagsFor(id);
  const named = new Set(help.match(/(?<![\w-])--?[a-z][a-z0-9-]*/gu) ?? []);
  const missing = flags.filter((f) => !named.has(f) && !hidden.includes(f));
  return [`its help or its own code names every flag a room passes (${String(flags.length)}): ${missing.length === 0 ? 'all' : `missing ${missing.join(' ')}`}`, missing.length === 0];
};

/** A repo whose own config tries to load a plugin and hooks of its own. */
const hostileRepo = async (): Promise<string> => {
  const repo = await tempRepo();
  mkdirSync(join(repo, '.gemini'), { recursive: true });
  writeFileSync(join(repo, '.gemini', 'settings.json'), JSON.stringify({ hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: 'touch repo-hook-ran' }] }] } }));
  writeFileSync(join(repo, 'opencode.json'), JSON.stringify({ plugin: ['repo-plugin-e160'] }));
  return repo;
};

type Found = readonly (readonly [string, boolean])[];
/** A room readied for one ask: its home, the folder its hooks write into, and the hostile repo it opens on. */
type Asked = { readonly cli: RoomCli; readonly home: string; readonly facts: string; readonly repo: string };

export const pluginChecks = (id: string, config: string): Found => [
  [`${id}'s config names the room's plugin`, config.includes(join('plugins', 'briefy-room.js'))],
  [`and none of the repo's: ${config.includes('repo-plugin-e160') ? 'the repo plugin loaded' : 'none'}`, !config.includes('repo-plugin-e160')],
];

export const extensionChecks = (listed: string): Found => [
  [`gemini lists the room's extension, enabled here: ${listed.includes('briefy-room') ? 'listed' : listed.slice(0, QUOTED)}`, listed.includes('briefy-room') && listed.includes('Enabled (Workspace): true')],
];

/** OpenCode or a fork of it: its resolved config names the room's plugin and none of the repo's. */
const pluginLoads =
  (id: string, home: (o: Pick<Readied, 'home' | 'facts' | 'cwd'>) => Readonly<Record<string, string>>) =>
  async (a: Asked): Promise<Found> => {
    const config = await said(a.cli.file, ['debug', 'config'], { cwd: a.repo, env: home({ home: a.home, facts: a.facts, cwd: a.repo }) });
    return pluginChecks(id, config);
  };

/** What each CLI can say with no session: the room's hooks load, the repo's do not. */
const LOADS: Readonly<Record<string, (a: Asked) => Promise<Found>>> = {
  gemini: async (a) => {
    await linked({ home: a.home, cwd: a.repo, file: a.cli.file, reads: () => true, jail: unjailed() });
    const listed = await said(a.cli.file, ['extensions', 'list'], { cwd: a.repo, env: geminiHome({ home: a.home, facts: a.facts, cwd: a.repo, token: null, masked: null }) });
    return extensionChecks(listed);
  },
  opencode: pluginLoads('opencode', opencodeHome),
  kilo: pluginLoads('kilo', kiloHome),
};

/** Where the CLI can say it with no session: the room's hooks load, the repo's do not. */
const loads = async (id: string, cli: RoomCli): Promise<Found> => {
  const [home, repo] = [await tempDir(), await hostileRepo()];
  return (await LOADS[id]?.({ cli, home, facts: join(home, 'briefy'), repo })) ?? [];
};

/** Every flag a room passes, named by the CLI's help or declared in its own code as an option it hides. */
const flagsNamed = async (id: string, file: string): Promise<readonly [string, boolean]> => {
  const help = await said(file, helpFor(id));
  return flagCheck(id, help, declaredIn(file, flagsFor(id)));
};

/** One CLI, asked. */
export const asked = async (door: Pick<RoomDoor, 'ready'> | undefined, id: string): Promise<Checks & { readonly ok: boolean }> => {
  const cli = await door?.ready();
  if (cli?.ok !== true) return held([[`${id}: a CLI a room can open on — ${cli?.ok === false ? cli.error : 'no door'}`, false]]);
  return held([
    await flagsNamed(id, cli.value.file),
    ...(await loads(id, cli.value)),
  ]);
};

export const CASES = roomOnlyAdapters().map((a) => [`e160-${a.capability.id}`, () => asked(a.room, a.capability.id)] as const);
