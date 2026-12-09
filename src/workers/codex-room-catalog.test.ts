import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRoomCatalog, roomCatalog } from './codex-room-catalog.js';
import { tempDir } from './fixture.js';

afterEach(() => { vi.unstubAllEnvs(); });

const CATALOG = {
  revision: 'vendor-revision',
  models: [
    { slug: 'gpt-6.1-sol', supports_reasoning_effort_updates: true, supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }], tool_mode: 'code_mode_only' },
    { slug: 'gpt-5.5', supports_reasoning_effort_updates: false, context_window: 200000 },
    { slug: 'a-future-model', default_reasoning_level: 'high', experimental_supported_tools: ['clock'] },
  ],
};

describe('Codex models on the sharing connection', () => {
  it('keeps every model, effort and tool while removing the unsupported input capability across the catalog', () => {
    const text = roomCatalog(JSON.stringify(CATALOG));
    expect(text).not.toBeNull();
    const parsed: unknown = JSON.parse(text ?? 'null');
    expect(parsed).toEqual({ ...CATALOG, models: CATALOG.models.map((m) => ({ ...m, supports_reasoning_effort_updates: false })) });
    expect(CATALOG.models[0]?.supports_reasoning_effort_updates).toBe(true);
    expect(roomCatalog(text ?? '')).toBe(text);
  });

  it.each(['', '{}', '{"models":[]}', '{"models":[null]}', '{"models":[{}]}', '{"models":[{"slug":"ok"},4]}'])('refuses an unreadable or incomplete catalog: %s', (text) => {
    expect(roomCatalog(text)).toBeNull();
  });

  it('inspects the selected executable without user credentials, config or a repository', async () => {
    const dir = await tempDir();
    const file = join(dir, 'codex');
    const seen = join(dir, 'seen.json');
    vi.stubEnv('OPENAI_API_KEY', 'must-not-reach-inspection');
    vi.stubEnv('CODEX_HOME', '/user/codex');
    writeFileSync(file, `#!${process.execPath}\nconst fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME, codex: process.env.CODEX_HOME, key: process.env.OPENAI_API_KEY ?? null, config: fs.existsSync(process.env.CODEX_HOME + '/config.toml') }));\nprocess.stdout.write(${JSON.stringify(JSON.stringify(CATALOG))});\n`, { mode: 0o755 });
    const result = await readRoomCatalog(file);
    expect(result).toEqual({ ok: true, value: roomCatalog(JSON.stringify(CATALOG)) });
    const inspected = z.object({ args: z.array(z.string()), cwd: z.string(), home: z.string(), codex: z.string(), key: z.string().nullable(), config: z.boolean() }).parse(JSON.parse(readFileSync(seen, 'utf8')));
    expect(inspected.args).toEqual(['debug', 'models']);
    expect(inspected.cwd).toBe(inspected.home);
    expect(inspected.codex).toBe(inspected.home);
    expect([inspected.key, inspected.config, existsSync(inspected.home)]).toEqual([null, false, false]);
  });

  it('refuses opening when the executable cannot supply its catalog and gives a retry action', async () => {
    const file = join(await tempDir(), 'codex');
    writeFileSync(file, '#!/bin/sh\nprintf "{}"\n', { mode: 0o755 });
    expect(await readRoomCatalog(file)).toEqual({ ok: false, error: 'Could not check Codex’s model settings. Reopen the agent tab to retry.\nCodex did not return a valid model catalog.' });
  });
});
