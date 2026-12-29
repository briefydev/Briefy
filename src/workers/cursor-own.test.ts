// Briefy's hook in the user's own Cursor: the entry as Cursor runs it, and the one question about it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { heldConfig, writeConfig } from '../core/config.js';
import { value } from '../harness/restart-proof-fixture.js';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import type { Ask, First } from '../providers/acp-first.js';
import { CURSOR_FIRST, CURSOR_HOOK, cursorHook } from './cursor-own.js';
import { tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';

vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => process.env['HOME'] ?? os.homedir() }; });
beforeEach(async () => {
  vi.stubEnv('HOME', await tempDir());
  await writeConfig(paths.config, { hookIn: {} });
});

const entry = z.object({ version: z.number(), hooks: z.object({ preToolUse: z.array(z.object({ command: z.string(), timeout: z.number() })).length(1) }) });
const command = (): string => entry.parse(JSON.parse(CURSOR_HOOK.put(null) ?? '')).hooks.preToolUse[0]?.command ?? '';
/** The entry run by a shell as Cursor runs it, with `more` in its environment. */
const run = (more: Readonly<Record<string, string>> = {}, shell = '/bin/sh') => {
  const r = spawnSync(shell, ['-c', command()], { input: '{"tool_name":"Shell"}', env: { PATH: process.env['PATH'], ...more }, encoding: 'utf8' });
  return { said: r.stdout, code: r.status };
};

describe('the entry in the user’s Cursor', () => {
  onHost('says nothing and lets every call go on in a Cursor that Briefy did not start', () => {
    expect([run(), run({ BRIEFY_CURSOR_HOOK: '' }), run({}, '/bin/bash')]).toEqual(Array(3).fill({ said: '', code: 0 }));
  });

  onHost('runs the chat’s script, given what Cursor sent', async () => {
    const script = join(await tempDir(), 'a hook');
    writeFileSync(script, 'echo "heard $(cat)"\n');
    expect(run({ BRIEFY_CURSOR_HOOK: script })).toEqual({ said: 'heard {"tool_name":"Shell"}\n', code: 0 });
  });

  onHost('never ends in the code that blocks a call where the script is gone', () => {
    expect(run({ BRIEFY_CURSOR_HOOK: '/gone/cursor-hook' })).toEqual({ said: '', code: 0 });
  });
});

const YES = 'Add the entry', NO = 'Use it without the entry';
const { enters, settles } = z.object({ enters: z.custom<NonNullable<First['enters']>>(), settles: z.custom<NonNullable<First['settles']>>() }).parse(CURSOR_FIRST);
const answering = (said: Awaited<ReturnType<Ask>>) => vi.fn<Ask>(() => Promise.resolve(said));
const kept = async (): Promise<string | undefined> => (await heldConfig(paths.config)).hookIn['cursor'];

describe('whether Briefy may add it', () => {
  it('is asked once, before anything is written, and a yes holds from then on', async () => {
    const { file } = cursorHook(), ask = answering(ok(YES));
    expect([await settles(null), await settles(ask), await settles(ask), await settles(null)]).toEqual([false, true, true, true]);
    expect([ask.mock.calls.length, await kept(), existsSync(file)]).toEqual([1, 'yes', false]);
    const lent = value(await enters());
    expect(readFileSync(file, 'utf8')).toContain('BRIEFY_CURSOR_HOOK');
    await lent.close();
    expect(existsSync(file)).toBe(false);
  });

  it('writes nothing after a no, and does not ask again', async () => {
    const ask = answering(ok(NO));
    expect([await settles(ask), await settles(ask), await enters()]).toEqual([true, true, err(expect.stringContaining('You chose to leave'))]);
    expect([ask.mock.calls.length, await kept(), existsSync(cursorHook().file)]).toEqual([1, 'no', false]);
  });

  it.each([['a card nobody answered', answering(err('stopped'))], ['other words', answering(ok('maybe later'))], ['a line from elsewhere', null]])('stays open after %s', async (_what, ask) => {
    expect([await settles(ask), await enters()]).toEqual([false, err(expect.stringContaining('no saved answer from you'))]);
    expect([await kept(), existsSync(cursorHook().file)]).toEqual([undefined, false]);
  });

  it('says why where the file cannot take it, and leaves the file', async () => {
    const { file } = cursorHook();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{ "hooks": {} }');
    await settles(answering(ok(YES)));
    expect(await enters()).toEqual(err(expect.stringContaining(file)));
    expect(readFileSync(file, 'utf8')).toBe('{ "hooks": {} }');
  });
});

describe('Cursor’s calls', () => {
  it.each([
    ['Shell', { command: 'ls', cwd: '/r' }, [{ kind: 'shell', command: 'ls', asYou: true, from: '/r' }]],
    ['Shell', { command: 'ls', cwd: '' }, [{ kind: 'shell', command: 'ls', asYou: true }]],
    ['Read', { file_path: '/r/.env' }, [{ kind: 'read', path: '/r/.env' }]],
    ['Write', { file_path: '/r/a', content: 'x' }, [{ kind: 'edit', path: '/r/a' }]],
    ['Delete', { file_path: '/r/a' }, [{ kind: 'edit', path: '/r/a', does: 'delete' }]],
    ['Fetch', { url: 'https://example.com' }, []],
  ])('of %s are read by the names its hooks have', (tool, input, calls) => {
    expect(CURSOR_FIRST.reads.callsIn(tool, input, '')).toEqual(calls);
  });
});
