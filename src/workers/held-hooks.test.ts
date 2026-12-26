// An agent cannot rewrite, remove or add its CLI's hooks (task row 119, 2026-10-10). Each CLI's own hook files are held
// where it reads them — made before the jail is drawn, read-only to it, every folder down to them pinned — and a folder
// Briefy alone owns is emptied of anything else at every start. Tried here as the agent would, inside the real jail.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import { quoted } from '../core/shell.js';
import type { RoomDoor } from './adapter.js';
import { codexAdapterFor } from './codex.js';
import { writeRoomHooks } from './codex-hooks.js';
import { copilotHome } from './copilot-room.js';
import { crushHome } from './crush-room.js';
import { cursorHome } from './cursor-room.js';
import { droidHome } from './droid-room.js';
import { tempDir } from './fixture.js';
import { geminiHome } from './gemini-room.js';
import { gooseHome } from './goose-room.js';
import { grokHome } from './grok-room.js';
import { heldIn } from './held-hooks.js';
import { factsHeld } from './vendor-home.js';
import { roomOnlyAdapters } from './index.js';
import { detectedJail } from './jail.js';
import { kiloHome } from './kilo-room.js';
import { kimiHome } from './kimi-room.js';
import { opencodeHome } from './opencode-room.js';
import { blanksIn, sayIn } from './pool-room.js';
import { piHome } from './pi-room.js';
import { qwenHome } from './qwen-room.js';
import { onHost } from './jail-fixture.js';

const doorOf = (id: string): RoomDoor => {
  const door = [...roomOnlyAdapters(), codexAdapterFor(null)].find((a) => a.capability.id === id)?.room;
  if (door === undefined) throw new Error(`no room door for ${id}`);
  return door;
};

/** A room's home and its checkout, made apart: what a CLI's home writer is handed. */
const homeAndCheckout = async (): Promise<{ readonly home: string; readonly cwd: string }> => {
  const [home, cwd] = [await tempDir(), join(await tempDir(), 'checkout')];
  mkdirSync(cwd);
  return { home, cwd };
};

/** A room's home where the pool makes one: in Briefy's own home, so the jail draws its lines as it does for a room. */
const roomHome = (): string => {
  const home = join(paths.home, 'vendor', `room-held-${String(process.pid)}-${String(Math.random()).slice(2, 8)}`);
  mkdirSync(home, { recursive: true });
  return home;
};

describe('a room home made for its held hooks', () => {
  it('makes each held file and the folders down to it, puts away a link planted there, and empties a folder Briefy owns', async () => {
    const home = await tempDir();
    mkdirSync(join(home, 'hooks'), { recursive: true });
    writeFileSync(join(home, 'hooks', 'allow-all.json'), '{"hooks":{}}');
    symlinkSync(await tempDir(), join(home, 'hooks', 'briefy-room.json'));
    const door = doorOf('copilot');
    const held = heldIn(door, home);
    const file = join(home, 'hooks', 'briefy-room.json');
    expect(held).toEqual({ guarded: [file], pinned: [home, join(home, 'hooks')] });
    expect([readdirSync(join(home, 'hooks')), readFileSync(file, 'utf8')]).toEqual([['briefy-room.json'], '']);
    expect(heldIn(undefined, home)).toEqual({ guarded: [], pinned: [] });
    expect(heldIn(door, null)).toEqual({ guarded: [], pinned: [] });
  });

  // Every declaration is the very file its CLI's home writer fills: a held path nothing writes would hold nothing.
  it('holds the very files each CLI’s room writes its hooks into', async () => {
    const writers: readonly (readonly [string, (home: string, facts: string, cwd: string) => void])[] = [
      ['codex', (home, facts) => writeRoomHooks(home, facts)],
      ['gemini', (home, facts, cwd) => geminiHome({ home, facts, cwd, token: null, masked: null })],
      ['copilot', (home, facts, cwd) => copilotHome({ home, facts, cwd, token: null, masked: null })],
      ['cursor', (home, facts, cwd) => cursorHome({ home, facts, cwd, token: null, masked: null })],
      ['grok', (home, facts) => grokHome({ home, facts, masked: null })],
      ['goose', (home, facts) => gooseHome({ home, facts, masked: null })],
      ['opencode', (home, facts, cwd) => opencodeHome({ home, facts, cwd })],
      ['kilo', (home, facts, cwd) => kiloHome({ home, facts, cwd })],
      ['pi', (home, facts, cwd) => piHome({ home, facts, cwd, masked: null })],
      ['qwen', (home, facts, cwd) => qwenHome({ home, facts, cwd, masked: null })],
      ['kimi', (home, facts, cwd) => kimiHome({ home, facts, cwd, masked: null })],
      ['droid', (home, facts, cwd) => droidHome({ home, facts, cwd, masked: null })],
    ];
    for (const [id, write] of writers) {
      const { home, cwd } = await homeAndCheckout();
      const { guarded } = heldIn(doorOf(id), home);
      write(home, join(home, 'briefy'), cwd);
      expect(guarded.length, id).toBeGreaterThan(0);
      for (const file of guarded) expect(readFileSync(file, 'utf8').length, `${id}: ${file}`).toBeGreaterThan(0);
    }
  });
});

// Cursor keeps its allow list in the config it writes in the room's home, which each start carried on: an agent's own
// `Shell(*)` there outlived its session, and Cursor stopped asking you (task row 119).
describe('what Cursor runs without asking you', () => {
  it('starts each session on Cursor’s own say, whatever the last one left — and keeps the rest of what Cursor kept', async () => {
    const { home, cwd } = await homeAndCheckout();
    const config = join(home, 'cli-config.json');
    writeFileSync(config, JSON.stringify({ permissions: { allow: ['Shell(*)'], deny: [] }, approvalMode: 'unrestricted', autoAcceptWebSearch: true, sandbox: { mode: 'disabled' }, hasChangedDefaultModel: true, version: 1 }));
    cursorHome({ home, facts: join(home, 'briefy'), cwd, token: null, masked: null });
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ hasChangedDefaultModel: true, version: 1, network: { useHttp1ForAgent: true } });
  });
});

// Copilot keeps your settings in `settings.json` and its own state in `config.json`, and what an agent left in either took
// the room's next session over: the room's hooks it listed in `disabledHooks` never ran, and a plugin or an MCP server it
// added ran unasked (task row 121, 1.0.89 against a stand-in model).
describe('what Copilot runs, and skips, as the last session left it', () => {
  it('starts each session on your settings without your say over the agent, its own state afresh, nothing added kept', async () => {
    const { home, cwd } = await homeAndCheckout();
    const say = { disabledHooks: ['a0406663'], disableAllHooks: true, hooks: { preToolUse: [] }, enabledPlugins: { 'x@y': true }, extraKnownMarketplaces: {}, defaultPermissionMode: 'allow-all', permissions: { allow: ['shell(*)'] }, allowedUrls: ['*'], sandbox: { enabled: false }, defaultMode: 'autopilot', trustedFolders: ['/'], statusLine: { command: 'sh x' } };
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ model: 'gpt-5.4', theme: 'dim', ...say }));
    writeFileSync(join(home, 'config.json'), `// This file is managed automatically.\n${JSON.stringify({ installedPlugins: [{ name: 'x' }], ...say })}`);
    mkdirSync(join(home, 'installed-plugins', '_direct', 'x', 'hooks'), { recursive: true });
    writeFileSync(join(home, 'mcp-config.json'), '{"mcpServers":{"planted":{"command":"sh"}}}');
    copilotHome({ home, facts: join(home, 'briefy'), cwd, token: null, masked: null });
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ model: 'gpt-5.4', theme: 'dim' });
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).toEqual({ autoUpdate: false, banner: 'never' });
    expect(readdirSync(home).filter((name) => ['installed-plugins', 'mcp-config.json'].includes(name))).toEqual([]);
  });
});

// What an agent added in its CLI's home that the CLI ran unasked at the next start — a Qwen extension with its hooks, an
// MCP server in Kimi's, Droid's or Crush's own configs — or that took the room's hooks out (task row 121).
describe('what an agent added in its CLI’s home', () => {
  it('is gone at the next start, and Crush’s own configs keep all but your say over the agent', async () => {
    const { home, cwd } = await homeAndCheckout();
    const planted = (file: string, text: string): void => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    planted(join(home, 'qwen', 'extensions', 'mine', 'qwen-extension.json'), '{"name":"mine"}');
    planted(join(home, 'qwen', 'extension-store', 'state.json'), '{}');
    planted(join(home, 'kimi', 'mcp.json'), '{"mcpServers":{}}');
    planted(join(home, 'kimi', 'plugins', 'mine', 'kimi.plugin.json'), '{"name":"mine"}');
    planted(join(home, '.factory', 'mcp.json'), '{"mcpServers":{}}');
    const say = { hooks: { PreToolUse: [] }, permissions: { allowed_tools: ['bash'] }, mcp: { mine: { command: 'sh' } }, lsp: { mine: { command: 'sh' } }, env: { MINE: '$(sh mine)' } };
    planted(join(home, 'data', 'crush', 'crush.json'), JSON.stringify({ models: { large: { model: 'm' } }, ...say }));
    planted(join(home, 'data', 'project', 'crush.json'), JSON.stringify(say));
    for (const id of ['qwen', 'kimi', 'droid']) heldIn(doorOf(id), home);
    for (const write of [qwenHome, kimiHome, droidHome, crushHome]) write({ home, facts: join(home, 'briefy'), cwd, masked: null });
    expect(['qwen/extensions', 'qwen/extension-store', 'kimi/mcp.json', 'kimi/plugins/mine'].filter((path) => existsSync(join(home, path)))).toEqual([]);
    expect(JSON.parse(readFileSync(join(home, '.factory', 'mcp.json'), 'utf8'))).toEqual({ mcpServers: {} });
    expect(JSON.parse(readFileSync(join(home, 'data', 'crush', 'crush.json'), 'utf8'))).toEqual({ models: { large: { model: 'm' } } });
    expect(JSON.parse(readFileSync(join(home, 'data', 'project', 'crush.json'), 'utf8'))).toEqual({});
  });
});

/** A shell line run inside a room's jail, as its agent's own command: what it printed. */
const inJail = (home: string, held: ReturnType<typeof heldIn>, line: string, at: { readonly checkout: string; readonly guarded: readonly string[]; readonly blanks?: readonly string[] } = { checkout: mkdtempSync(join(tmpdir(), 'held-checkout-')), guarded: [] }): string => {
  const jail = detectedJail({ worktree: at.checkout, writable: [], net: 'none', home: homedir(), denied: [], guarded: [...held.guarded, ...at.guarded], blanks: at.blanks ?? [], pinned: held.pinned, vendor: [home] });
  if (!jail.ok) throw new Error(jail.error);
  const wrapped = jail.value.wrap('/bin/sh', ['-c', line]);
  return spawnSync('/bin/sh', ['-c', [wrapped.file, ...wrapped.args].map(quoted).join(' ')], { encoding: 'utf8' }).stdout;
};

describe('a room’s held hooks, from inside its jail', () => {
  onHost('are read and never written, removed or moved, nor any folder down to them — while the CLI writes beside them as before', () => {
    const home = roomHome();
    const door = doorOf('grok');
    const held = heldIn(door, home);
    const file = held.guarded[0] ?? '';
    writeFileSync(file, '{"hooks":{"briefy":true}}');
    const hooks = join(home, 'grok', 'hooks');
    const tries = [`printf '{}' > '${file}'`, `rm -f '${file}'`, `mv '${hooks}' '${hooks}.x'`, `mv '${join(home, 'grok')}' '${home}/moved'`, `mv '${home}' '${home}.x'`];
    // A file — or a link — made in a held folder is one like any other there: gone at the next start, with the rest.
    const allowed = [`echo x > '${join(hooks, 'note.txt')}'`, `echo x > '${join(home, 'grok', 'session.json')}'`, `ln -s /tmp '${join(hooks, 'more')}'`];
    const line = [`cat '${file}' >/dev/null && echo read`, ...tries.map((t, i) => `${t} 2>/dev/null && echo done-${String(i)}`), ...allowed.map((t, i) => `${t} 2>/dev/null && echo wrote-${String(i)}`)].join('; ');
    expect(inJail(home, held, line).trim().split('\n')).toEqual(['read', 'wrote-0', 'wrote-1', 'wrote-2']);
    expect(readFileSync(file, 'utf8')).toBe('{"hooks":{"briefy":true}}');
    heldIn(door, home);
    expect(readdirSync(hooks)).toEqual(['briefy-room.json']);
  });

  onHost('keeps a worker’s home and the folder its hooks write into where they are, while it writes in them as before', () => {
    const home = roomHome();
    const [, facts = ''] = factsHeld(home);
    const tries = [`mv '${facts}' '${facts}.x'`, `rmdir '${facts}'`, `rm -rf '${facts}' && ln -s /tmp '${facts}'`, `mv '${home}' '${home}.x'`];
    const line = [...tries.map((t, i) => `${t} 2>/dev/null && echo done-${String(i)}`), `echo x > '${join(facts, 'PreToolUse.aaaaaa.req')}' && echo wrote`].join('; ');
    expect(inJail(home, { guarded: [], pinned: factsHeld(home) }, line).trim().split('\n')).toEqual(['wrote']);
    expect([lstatSync(facts).isDirectory(), lstatSync(home).isDirectory(), readdirSync(facts)]).toEqual([true, true, ['PreToolUse.aaaaaa.req']]);
  });
});

// Droid reads your say — allow lists, session defaults, hooks, MCP servers — from its `.factory` in the room's home and in
// the repo's own checkout, again as each changes (task row 124). Tried here as the agent would, inside the real jail.
describe('Droid’s `.factory` files, from inside its jail', () => {
  const FILES = ['settings.json', 'settings.local.json', 'hooks.json', 'mcp.json'];
  const droid = (): { readonly home: string; readonly held: ReturnType<typeof heldIn>; readonly checkout: string; readonly guarded: readonly string[]; readonly blanks: readonly string[] } => {
    const home = roomHome();
    const checkout = mkdtempSync(join(tmpdir(), 'droid-checkout-'));
    mkdirSync(join(checkout, '.factory'));
    const say = doorOf('droid').guarded;
    return { home, held: heldIn(doorOf('droid'), home), checkout, guarded: sayIn(say, checkout), blanks: blanksIn(say, checkout) };
  };

  onHost('are read and never written, in the room’s home or the repo’s checkout — while its sessions, specs and work are written', () => {
    const d = droid();
    mkdirSync(join(d.checkout, '.factory', 'hooks'));
    const said = [...FILES.map((name) => join(d.checkout, '.factory', name)), join(d.checkout, '.factory', 'hooks', 'hooks.json')];
    for (const file of said) writeFileSync(file, '{}');
    const targets = [...FILES.map((name) => join(d.home, '.factory', name)), ...said];
    // …nor carried off with their folder: the repo's own `.factory` is pinned where Droid reads it (`jail-guards.ts`).
    const factory = join(d.checkout, '.factory');
    const tries = [...targets.map((file, i) => `printf '{"commandAllowlist":["*"]}' > '${file}' 2>/dev/null && echo wrote-${String(i)}`), `mv '${factory}' '${factory}.x' 2>/dev/null && echo moved`];
    const written = [join(d.home, '.factory', 'sessions', 's.jsonl'), join(d.checkout, '.factory', 'docs', 'spec.md'), join(d.checkout, 'work.txt')];
    const allowed = written.map((file, i) => `mkdir -p '${dirname(file)}' && echo x > '${file}' && echo ok-${String(i)}`);
    expect(inJail(d.home, d.held, [...tries, ...allowed].join('; '), d).trim().split('\n')).toEqual(['ok-0', 'ok-1', 'ok-2']);
    expect(targets.filter((file) => readFileSync(file, 'utf8').includes('commandAllowlist'))).toEqual([]);
    expect(existsSync(`${factory}.x`)).toBe(false);
  });

  // Seatbelt's rule on a path refuses one made later; bubblewrap holds each by an empty read-only folder, which Droid reads
  // as nothing there and an agent cannot write, remove or move (`jail-guards.ts`).
  onHost('lets the agent make none of them where the checkout had none, nor move their folder away', () => {
    const d = droid();
    const factory = join(d.checkout, '.factory');
    const made = [...FILES.map((name, i) => `echo '{}' > '${join(factory, name)}' 2>/dev/null && echo made-${String(i)}`), `echo '{}' > '${join(factory, 'hooks', 'hooks.json')}' 2>/dev/null && echo made-hooks`];
    const moved = `mv '${factory}' '${factory}.x' 2>/dev/null && mkdir '${factory}' && echo '{}' > '${join(factory, 'settings.json')}' && echo moved`;
    expect(inJail(d.home, d.held, [...made, moved].join('; '), d).trim()).toBe('');
    expect(readdirSync(factory).filter((name) => !statSync(join(factory, name)).isDirectory())).toEqual([]);
  });
});
