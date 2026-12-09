// Task row 107: Codex vanished from `+` once its login became Briefy's own to ask for (row 106). Every door is offered,
// each with its own way in; the pool's own adapters stay first and are never doubled.
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { err } from '../core/result.js';
import { claudeCodeAdapter } from './claude-code.js';
import { roomAdapters, roomDoors, roomOnlyAdapters } from './index.js';
import { privateHome, tempDir } from './fixture.js';
import { insideJail } from './jail-fixture.js';
import { asked, CASES, declaredIn, extensionChecks, flagCheck, flagsFor, flagsIn, helpFor, pluginChecks } from '../evals/e160/contracts.js';
import { ADAPTER_IDS, asAdapterId, roomAdapterOf, routeCan } from './adapter.js';
import { DEFAULT_CONFIG, readConfig, writeConfig, type Config } from '../core/config.js';
import { announceSavedAdapter, savedAdapterNotice, roleWord } from '../harness/choices.js';
import { savedRoute } from '../harness/task-routing.js';
import { seedStore } from '../memory/fixture.js';
import { unavailableRoom } from '../harness/rooms-api.js';

describe('the rooms a machine offers', () => {
  it('are every supported door, while reporting retired saved choices without making their rows unreadable', async () => {
    const ids = roomAdapters([]).map((a) => a.capability.id);
    expect(ids).toEqual(roomDoors().map((a) => a.capability.id));
    expect(ids.slice(0, 2)).toEqual(['claude-code', 'codex']);
    expect(ids).toHaveLength(16);
    expect(ids).not.toContain('vibe');
    expect(ADAPTER_IDS).not.toContain('vibe');
    expect(asAdapterId('vibe')).toBeNull();
    expect(roomAdapterOf('vibe')).toBeNull();
    expect(roleWord('worker', 'vibe')).toEqual(err('Vibe is no longer offered.'));
    expect(roleWord('front', 'vibe:model')).toEqual(err('Vibe is no longer offered.'));

    const path = join(await tempDir(), 'config.json');
    const settings: readonly Partial<Config>[] = [
      { front: 'vibe' }, { pin: 'vibe' }, { pins: { '/repo': 'vibe' } },
      { roles: { '/repo': { worker: 'vibe:model' } } },
    ];
    for (const setting of settings) {
      const written = await writeConfig(path, { ...DEFAULT_CONFIG, ...setting });
      if (!written.ok) throw new Error(written.error);
      const config = await readConfig(path);
      expect(savedAdapterNotice(config, '/repo', [])).toBe('Vibe is no longer offered.');
      expect(config).toMatchObject(setting);
    }
    expect(savedAdapterNotice(DEFAULT_CONFIG, '/repo', [])).toBeNull();
    expect(savedAdapterNotice({ ...DEFAULT_CONFIG, pins: { '/other': 'vibe' } }, '/repo', [])).toBeNull();

    const store = seedStore([]);
    try {
      const wake = vi.fn<Parameters<typeof announceSavedAdapter>[3]['wake']>().mockResolvedValue(undefined);
      await announceSavedAdapter(DEFAULT_CONFIG, '/repo', store, { wake });
      expect(wake).not.toHaveBeenCalled();
      const added = store.addTask('old agent choice', 'implement');
      if (!added.ok) throw added.error;
      const saved = store.updateTask(added.value, { adapter: 'vibe', switchAdapter: 'vibe', switchModel: 'old-model', taskPin: 'vibe' });
      if (!saved.ok) throw saved.error;
      const read = store.task(added.value);
      if (!read.ok || read.value === null) throw new Error('saved row was not readable');
      const row = read.value;
      expect(row.adapter).toBe('vibe');
      expect(savedRoute(row)).toBe('vibe:old-model');
      expect(unavailableRoom(row)).toBe('Vibe is no longer offered.');
      expect(savedAdapterNotice(DEFAULT_CONFIG, '/repo', [row])).toBe('Vibe is no longer offered.');
      await announceSavedAdapter({ ...DEFAULT_CONFIG, pin: 'vibe' }, '/repo', store, { wake });
      expect(wake).toHaveBeenCalledExactlyOnceWith('event: Vibe is no longer offered.', { routine: true });
      expect(() => savedRoute({ ...row, switchAdapter: 'not-an-adapter' })).toThrow('unusable saved switch');
      await expect(announceSavedAdapter(DEFAULT_CONFIG, '/repo', { tasks: () => err(new Error('unreadable store')) }, { wake })).rejects.toThrow('saved adapter choices could not be read: unreadable store');
    } finally {
      store.close();
    }
  });

  it('keep the pool’s own adapters first and add no second of any', () => {
    const ids = roomAdapters([claudeCodeAdapter]).map((a) => a.capability.id);
    expect(ids[0]).toBe('claude-code');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('codex');
  });
});

// F-e160 / task rows 19 and 26 (owner audit 2026-10-22): independent expected option names for every corpus row.
const CONTRACTS = [
  ['gemini', ['--session-id', '--prompt-interactive', '--resume']],
  ['copilot', ['--session-id', '--no-auto-update', '--no-remote', '--secret-env-vars', '--interactive', '--resume']],
  ['cursor', ['--plugin-dir', '--sandbox', '--disable-indexing', '--agent-endpoint', '--resume']],
  ['opencode', ['--session', '--prompt']],
  ['amp', []],
  ['aider', ['--no-check-update', '--no-show-release-notes', '--no-analytics', '--no-gitignore', '--chat-history-file', '--input-history-file', '--read', '--restore-chat-history']],
  ['kilo', ['--session', '--prompt']],
  ['pi', ['--no-extensions', '-e', '--session']],
  ['droid', ['--resume']],
  ['qwen', ['--session-id', '--prompt-interactive', '--resume']],
  ['kimi', ['--session']],
  ['grok', ['--session-id', '--resume']],
  ['crush', ['--data-dir', '--continue']],
  ['goose', ['--provider', '--resume', '--name']],
] as const;

describe('the controls a room-only CLI declares', () => {
  it('are every one of the five, on all fourteen, and none of them Briefy’s', () => {
    const rooms = roomOnlyAdapters();
    expect(rooms).toHaveLength(14);
    const cells = rooms.flatMap((a) => (['stop', 'steer', 'permissions', 'usage', 'spendCap'] as const).map((control) => ({ value: a.capability.controls[control], can: routeCan(a.capability, control) })));
    expect(cells).toHaveLength(14 * 5);
    expect(cells.filter((c) => c.value !== 'none' && c.value !== 'advisory')).toEqual([]);
    expect(cells.filter((c) => c.can)).toHaveLength(0);
  });
});

describe('the installed-adapter contract predicates', () => {
  it.each(CONTRACTS)('%s requires every exact option, rejecting absent flags and longer lookalikes', (id, flags) => {
    expect(CASES.map(([name]) => name)).toContain(`e160-${id}`);
    expect(flagsFor(id)).toEqual(flags);
    expect(helpFor(id)).toEqual(id === 'goose' ? ['session', '--help'] : ['--help']);
    expect(flagCheck(id, flags.join('\n'), [])[1]).toBe(true);
    for (const missing of flags) {
      const other = flags.filter((f) => f !== missing).join('\n');
      expect(flagCheck(id, other, [])[1], missing).toBe(false);
      expect(flagCheck(id, `${other}\n${missing}-unrelated`, [])[1], missing).toBe(false);
    }
  });

  it('normalizes equals-valued flags without treating the separator as an option', () => {
    expect(flagsIn(['--secret-env-vars=TOKEN', '-e', '/extension.js', '--resume', 's', '--resume', '--', 'prompt'])).toEqual(['--secret-env-vars', '-e', '--resume']);
  });

  it('requires both hidden Cursor options to be declared beside the real installed file (task row 26)', async () => {
    const dir = await tempDir();
    const file = join(dir, 'cli.js');
    const link = join(dir, 'cursor');
    symlinkSync(file, link);
    const hidden = ['--disable-indexing', '--agent-endpoint'];
    const help = '--plugin-dir --sandbox --resume';
    writeFileSync(file, 'p.option("--disable-indexing"); p.option("--agent-endpoint <url>");');
    expect(declaredIn(link, hidden)).toEqual(hidden);
    expect(flagCheck('cursor', help, declaredIn(link, hidden))[1]).toBe(true);
    for (const missing of hidden) {
      writeFileSync(file, hidden.map((f) => `p.option("${f}${f === missing ? '-unrelated' : ''}");`).join('\n'));
      expect(declaredIn(link, hidden)).toEqual(hidden.filter((f) => f !== missing));
      expect(flagCheck('cursor', help, declaredIn(link, hidden))[1], missing).toBe(false);
    }
    writeFileSync(file, '');
    writeFileSync(join(dir, 'ignored.txt'), 'p.option("--disable-indexing"); p.option("--agent-endpoint");');
    expect(declaredIn(link, hidden)).toEqual([]);
    expect(flagCheck('cursor', help, declaredIn(link, hidden))[1]).toBe(false);
    expect(declaredIn(join(dir, 'missing'), hidden)).toEqual([]);
  });

  it.each(['opencode', 'kilo'])('%s requires the room plugin and rejects a hostile repo plugin', (id) => {
    const room = join('/room', 'plugins', 'briefy-room.js');
    for (const [plugins, expected] of [
      [[room], [true, true]],
      [[room, 'repo-plugin-e160'], [true, false]],
      [['repo-plugin-e160'], [false, false]],
      [[], [false, true]],
    ] as const) expect(pluginChecks(id, JSON.stringify({ plugin: plugins })).map(([, ok]) => ok)).toEqual(expected);
  });

  it('requires Gemini’s room extension to be present and workspace-enabled', () => {
    for (const [listed, expected] of [
      ['briefy-room\nEnabled (Workspace): true', true],
      ['briefy-room\nEnabled (Workspace): false', false],
      ['another-extension\nEnabled (Workspace): true', false],
      ['', false],
    ] as const) expect(extensionChecks(listed).map(([, ok]) => ok)).toEqual([expected]);
  });

  it('refuses missing doors and failed version readiness before help or config is asked', async () => {
    expect(await asked(undefined, 'cursor')).toMatchObject({ ok: false, checks: 1, passed: 0 });
    for (const reason of ['no cursor on your PATH', 'cursor 2026.09.27 is older than Briefy needs', 'unreadable version']) {
      expect(await asked({ ready: () => Promise.resolve(err(reason)) }, 'cursor')).toMatchObject({ ok: false, checks: 1, passed: 0 });
    }
  });
});

describe('the installed CLI version/help/config contracts (F-e160)', () => {
  // Each corpus id runs the original version/help/config process seam. No installed binary or account is faked.
  // On demand, as E160 was: a CLI this machine does not have skips here, and `scripts/evals.sh e160` asks for every one.
  const installed = new Set(roomOnlyAdapters().filter((a) => a.room?.onPath?.() === true).map((a) => `e160-${a.capability.id}`));
  for (const [id, run] of CASES) it.skipIf(insideJail() || !installed.has(id))(id, { timeout: 180_000 }, async () => {
    for (const [key, value] of Object.entries(await privateHome())) vi.stubEnv(key, value);
    try {
      expect(await run()).toMatchObject({ ok: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
