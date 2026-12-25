// A Codex room's hooks (rooms P1b, task row 5): written as Codex normalizes them, trusted by the hash Codex computes.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isObject } from '../core/schema.js';
import { hookHash, writeRoomHooks, trustFlags } from './codex-hooks.js';
import { LONGEST_S } from './hooks.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import { CASES, hookChecks } from '../evals/shared/hook-contracts.js';

/** The open test's command (2026-09-27): for these two definitions `codex app-server`'s `hooks/list` said the two
 *  hashes below, on 0.149.1, 0.154.0 and 0.157.1 alike. */
const probe = (event: string): string => `f=$(mktemp "$BRIEFY_FACTS/${event}.XXXXXX") && cat >"$f" && mv "$f" "$f.req"`;
const SESSION_START = 'sha256:8b898dddebbbb27ad7ec8944366bff80a45a23561d71f825868ffa62631526c0';
const STOP = 'sha256:6e92925c46bd71f465e888539944312288dff5c6709f0d243db547447cfc473c';

describe('a Codex hook’s hash', () => {
  it('is the one Codex computes for the same definition', () => {
    expect(hookHash('SessionStart', { type: 'command', command: probe('SessionStart'), timeout: 30, async: false })).toBe(SESSION_START);
    expect(hookHash('Stop', { type: 'command', command: probe('Stop'), timeout: 30, async: true })).toBe(STOP);
  });

  it('does not depend on the order the definition was written in', () => {
    expect(hookHash('Stop', { async: true, timeout: 30, command: probe('Stop'), type: 'command' })).toBe(STOP);
  });
});

/** The handlers in a written hooks file, by event. */
const handlersIn = (home: string): ReadonlyMap<string, Record<string, unknown>> => {
  const file: unknown = JSON.parse(readFileSync(join(home, 'hooks.json'), 'utf8'));
  const hooks = isObject(file) && isObject(file['hooks']) ? file['hooks'] : {};
  const first = (groups: unknown): unknown => (Array.isArray(groups) && isObject(groups[0]) && Array.isArray(groups[0]['hooks']) ? groups[0]['hooks'][0] : null);
  return new Map(Object.entries(hooks).flatMap(([event, groups]) => {
    const handler = first(groups);
    return isObject(handler) ? [[event, handler] as const] : [];
  }));
};

describe('a Codex room’s hooks file', () => {
  it('declares each hook as Codex normalizes it, waited on: the two short ones at 3 s', async () => {
    const home = await tempDir();
    writeRoomHooks(home, join(home, 'briefy'));
    const handlers = handlersIn(home);
    expect([...handlers.keys()].sort()).toEqual(['Interrupt', 'PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
    expect(handlers.get('SessionEnd')).toMatchObject({ timeout: 3 });
    expect(handlers.get('Interrupt')).toMatchObject({ timeout: 3 });
    expect(handlers.get('Stop')).toMatchObject({ timeout: 5 });
    expect(handlers.get('PreToolUse')).toMatchObject({ timeout: LONGEST_S });
    expect([...handlers.values()].every((h) => h['async'] === false)).toBe(true);
  });

  it('names the facts folder in every command, since Codex runs a hook with its environment cleared', async () => {
    const home = await tempDir();
    writeRoomHooks(home, join(home, 'briefy'));
    for (const handler of handlersIn(home).values()) expect(String(handler['command'])).toContain(join(home, 'briefy'));
  });

  it('names each hook on, on the command line, whatever the config says of it', async () => {
    const home = await tempDir(), [, said = ''] = trustFlags(writeRoomHooks(home, join(home, 'briefy')));
    expect(said.match(/"trusted_hash" = "sha256:[0-9a-f]+", "enabled" = true/gu)).toHaveLength(handlersIn(home).size);
  });

  it('trusts each hook by its place in the file, named by the file’s real path, at the hash of what was written', async () => {
    const home = await tempDir();
    const trust = writeRoomHooks(home, join(home, 'briefy'));
    const at = realpathSync(join(home, 'hooks.json'));
    for (const [event, handler] of handlersIn(home)) {
      const snake = event.replace(/(?<=[a-z])(?=[A-Z])/gu, '_').toLowerCase();
      expect(trust[`${at}:${snake}:0:0`]).toEqual({ trusted_hash: hookHash(event, handler), enabled: true });
    }
    expect(Object.keys(trust)).toHaveLength(handlersIn(home).size);
  });
});

describe('the installed-Codex trust contract (task row 5, 2026-09-27; F-e156)', () => {
  it.each([
    ['e156-trusted', 'recorded', 'trusted', 'untrusted'],
    ['e156-untrusted', 'left out', 'untrusted', 'trusted'],
  ] as const)('%s rejects missing, extra, wrongly trusted and hostile hooks', async (_id, hashes, trustStatus, opposite) => {
    const home = await tempDir();
    const facts = join(home, 'briefy');
    writeRoomHooks(home, facts);
    const hooks = [...handlersIn(home).values()].map((h) => ({ source: 'user', trustStatus, command: String(h['command']) }));
    const checks = (listed: typeof hooks): readonly boolean[] => hookChecks({ data: [{ hooks: listed }] }, { facts, hashes, version: '0.160.0' }).map(([, ok]) => ok);
    expect(checks(hooks)).toEqual([true, true]);
    expect(checks(hooks.slice(1))).toEqual([false, true]);
    expect(checks([...hooks, ...hooks])).toEqual([false, true]);
    expect(checks([])).toEqual([false, true]);
    for (const index of hooks.keys()) {
      expect(checks(hooks.map((h, i) => i === index ? { ...h, trustStatus: opposite } : h))).toEqual([false, true]);
      expect(checks(hooks.map((h, i) => i === index ? { ...h, command: 'touch unrelated' } : h))).toEqual([false, true]);
    }
    expect(checks([...hooks, { source: 'project', trustStatus: opposite, command: 'touch repo-hook-ran' }])).toEqual([true, false]);
  });

  // These are E156's actual app-server exchanges, not a hash equality or a simulated hooks/list.
  for (const [id, run] of CASES) onHost(id, { timeout: 60_000 }, async () => {
    expect(await run()).toMatchObject({ ok: true });
  });
});
