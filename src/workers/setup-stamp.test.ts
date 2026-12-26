import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { holdSettings } from '../core/setting.js';
import { tempDir } from './fixture.js';
import { codexAdapterFor } from './codex.js';
import { codexNativeAdapterFor } from './codex-native.js';
import { codexSetup } from './codex-skills.js';
import { setupNow } from './setup-stamp.js';
import { setupStamp } from './worker-setup.js';

const put = (file: string, text = 'x'): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

/** Which of `changes` move the stamp, each made on top of the ones before it. */
const moves = async (stamp: () => Promise<string>, changes: Readonly<Record<string, () => void>>): Promise<Readonly<Record<string, boolean>>> => {
  const seen: Record<string, boolean> = {};
  let was = await stamp();
  for (const [name, change] of Object.entries(changes)) {
    change();
    const now = await stamp();
    seen[name] = now !== was;
    was = now;
  }
  return seen;
};

describe('the stamp of the setup a worker’s home is laid out from', () => {
  it('moves with what a Claude worker copies of yours and of a repo you trust, and with nothing else', async () => {
    const [from, cwd] = [await tempDir(), await tempDir()], dir = join(from, '.claude'), env = { CLAUDE_CONFIG_DIR: from };
    const trust = (more: object = {}): void => { put(join(from, '.claude.json'), JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: true } }, ...more })); };
    put(join(cwd, '.claude', 'skills', 'ship', 'SKILL.md'));
    put(join(dir, 'skills', 'deploy', 'SKILL.md'));
    put(join(dir, 'skills', 'deploy', 'data', 'big.txt'));
    trust();
    expect(await moves(() => setupStamp(cwd, from, env), {
      nothing: () => undefined,
      instructions: () => { put(join(dir, 'CLAUDE.md'), 'Be brief.'); },
      setting: () => { put(join(dir, 'settings.json'), '{"model":"opus"}'); },
      'the same setting, written again': () => { put(join(dir, 'settings.json'), '{ "model": "opus" }'); },
      'new skill': () => { put(join(dir, 'skills', 'review', 'SKILL.md')); },
      'edited skill': () => { put(join(dir, 'skills', 'deploy', 'SKILL.md'), 'longer'); },
      'a skill’s own data, read live': () => { put(join(dir, 'skills', 'deploy', 'data', 'big.txt'), 'longer'); },
      'removed skill': () => { rmSync(join(dir, 'skills', 'review'), { recursive: true }); },
      'nested command': () => { put(join(dir, 'commands', 'git', 'tidy.md')); },
      'a folder that leads back to itself': () => { symlinkSync(join(dir, 'commands'), join(dir, 'commands', 'loop')); },
      'a file manager’s own file': () => { put(join(dir, 'commands', '.DS_Store')); },
      server: () => { trust({ mcpServers: { docs: { command: 'docs' } } }); },
      'what the CLI counts for itself': () => { trust({ mcpServers: { docs: { command: 'docs' } }, numStartups: 7 }); },
      'the repo’s skill': () => { put(join(cwd, '.claude', 'skills', 'ship', 'SKILL.md'), 'longer'); },
      'the repo’s settings, which no worker kept warm is given': () => { put(join(cwd, '.claude', 'settings.json'), '{"permissions":{"deny":["Read(*.pem)"]}}'); },
      transcript: () => { put(join(dir, 'projects', 'p', 's.jsonl')); },
    })).toEqual({
      nothing: false, instructions: true, setting: true, 'the same setting, written again': false, 'new skill': true, 'edited skill': true,
      'a skill’s own data, read live': false, 'removed skill': true, 'nested command': true, 'a folder that leads back to itself': true,
      'a file manager’s own file': false, server: true, 'what the CLI counts for itself': false, 'the repo’s skill': true,
      'the repo’s settings, which no worker kept warm is given': false, transcript: false,
    });
  });

  it('moves with the context size, so that no worker kept warm starts a task on the old one', async () => {
    onTestFinished(() => { holdSettings({}); });
    const [from, cwd] = [await tempDir(), await tempDir()], changes = { size: () => { holdSettings({ '': { contextSize: 200_000 } }); }, 'the CLI’s own again': () => { holdSettings({}); } };
    expect(await moves(() => setupStamp(cwd, from, { CLAUDE_CONFIG_DIR: from }), changes)).toEqual({ size: true, 'the CLI’s own again': true });
    vi.stubEnv('CODEX_HOME', join(from, 'codex'));
    try { expect(await moves(() => codexSetup('', from), changes)).toEqual({ size: true, 'the CLI’s own again': true }); }
    finally { vi.unstubAllEnvs(); }
  });

  it('moves with the skills and plugins a Codex worker is handed', async () => {
    expect([codexAdapterFor(null).setup, codexNativeAdapterFor(null).setup]).toEqual([codexSetup, codexSetup]);
    const from = await tempDir(), codex = join(from, 'codex');
    vi.stubEnv('CODEX_HOME', codex);
    try {
      expect(await moves(() => codexSetup('', from), {
        'your own skill': () => { put(join(codex, 'skills', 'deploy', 'SKILL.md')); },
        'an installer’s skill': () => { put(join(from, '.agents', 'skills', 'draw', 'SKILL.md')); },
        plugin: () => { put(join(codex, 'plugins', 'cache', 'm', 'kit', '1.0.0', 'skills', 'cut', 'SKILL.md')); put(join(codex, 'config.toml'), '[plugins."kit@m"]\nenabled = true\n'); },
        'a session': () => { put(join(codex, 'sessions', 's.jsonl')); },
      })).toEqual({ 'your own skill': true, 'an installer’s skill': true, plugin: true, 'a session': false });
    } finally { vi.unstubAllEnvs(); }
  });

  it('is empty for an adapter that lays none out, and where it cannot be read', async () => {
    expect([await setupNow({}, '/w'), await setupNow({ setup: () => Promise.reject(new Error('unreadable')) }, '/w')]).toEqual(['', '']);
  });
});
