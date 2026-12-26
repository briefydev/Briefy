// Briefy's hook in a chat over ACP: the command the CLI is given is run as the CLI runs it, and what it prints is read back.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { paths } from '../core/paths.js';
import { COPILOT_FIRST } from '../workers/copilot-room.js';
import { fireHook, tempDir } from '../workers/fixture.js';
import { callHookIn } from './acp-fixture.js';
import { hookedIn, type Told } from './acp-first.js';
import type { AsYou, OwnCall, OwnDoor } from './types.js';

const printed = z.object({ permissionDecision: z.string() });

type Weighs = { readonly forbid?: (call: OwnCall | undefined) => string | null; readonly asks?: (call: OwnCall) => boolean | Promise<boolean>; readonly yours?: AsYou['first']; readonly dial?: ReturnType<AsYou['dial']>; /** The version the CLI says, '' for none. */ readonly version?: string; readonly told?: Told };
/** A session's hook with a door that says what `o` says. */
const session = async (o: Weighs = {}, settings?: object) => {
  const file = join(await tempDir(), 'owner'), cwd = await tempDir(), weighed: OwnCall[] = [];
  if (settings !== undefined) { mkdirSync(join(cwd, '.github', 'copilot'), { recursive: true }); writeFileSync(join(cwd, '.github', 'copilot', 'settings.json'), JSON.stringify(settings)); }
  const { yours } = o;
  const own: OwnDoor = {
    permit: () => Promise.resolve(null), seen: () => undefined, said: () => undefined,
    forbid: (_tool, _input, call) => o.forbid?.(call) ?? null,
    asks: async (_tool, _input, call) => { weighed.push(call); return (await o.asks?.(call)) === true; },
    ...(yours === undefined ? {} : { asYou: { start: () => Promise.reject(new Error('not started here')), turn: () => 't', dial: () => o.dial ?? 'full-auto', first: yours } }),
  };
  const bin = join(await tempDir(), 'copilot'), { version = '1.0.129', told = { unasked: null } } = o;
  writeFileSync(bin, `#!/bin/sh\necho '${version}'\n`, { mode: 0o755 });
  const hooked = await hookedIn({ first: COPILOT_FIRST, own, cwd, bin, ...(yours === undefined ? {} : { yours: true }) }, { file, told, cards: () => null });
  onTestFinished(() => hooked.close());
  /** What the CLI hears of a call, null where the hook says nothing. */
  const calls = async (tool: string, input: object, id = 'c1'): Promise<string | null> => {
    const said = await fireHook(callHookIn(hooked.args), { hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_use_id: id, tool_name: tool, tool_input: input });
    return said === '' ? null : printed.parse(JSON.parse(said)).permissionDecision;
  };
  return { hooked, calls, cwd, weighed, file };
};
const bash = (command: string) => ['Bash', { command }] as const;
const PUBLISHES = (call: OwnCall): boolean => call.kind === 'shell' && call.command.startsWith('git push');

describe('Briefy’s hook in a chat over ACP', () => {
  it('is silent on ordinary work, and has the CLI ask where Briefy asks', async () => {
    const s = await session({ asks: PUBLISHES });
    expect(await Promise.all([s.calls(...bash('npm test')), s.calls(...bash('git push')), s.calls('Read', { path: 'a.ts' }), s.calls('Write', { path: 'a.ts', file_text: 'x' })])).toEqual([null, 'ask', null, null]);
  });

  it('leaves a tool that Briefy does not know to the CLI, unweighed', async () => {
    const s = await session({ asks: () => true });
    expect([await s.calls('shop-stock', { item: 'tea' }), s.weighed]).toEqual([null, []]);
  });

  it('refuses what may not run from where the turn came, and asks about no such call', async () => {
    const s = await session({ forbid: (call) => (call?.kind === 'shell' ? 'not from a phone' : null), asks: () => true });
    expect([await s.calls(...bash('ls')), s.weighed]).toEqual(['deny', []]);
  });

  it('has a call asked about that Briefy could not weigh', async () => {
    const s = await session({ asks: () => Promise.reject(new Error('the folder is gone')) });
    expect(await s.calls(...bash('npm test'))).toBe('ask');
  });

  it('weighs calls made at once side by side', async () => {
    const both = Promise.withResolvers<undefined>(), here: OwnCall[] = [];
    const s = await session({ asks: async (call) => { here.push(call); if (here.length === 2) both.resolve(undefined); await both.promise; return false; } });
    expect(await Promise.all([s.calls(...bash('npm test'), 'c1'), s.calls(...bash('npm run lint'), 'c2')])).toEqual([null, null]);
  });

  it('refuses a call once Briefy no longer answers', async () => {
    const s = await session(), answers = join(paths.answers, basename(dirname(s.file)));
    const command = callHookIn(s.hooked.args);
    await s.hooked.close();
    // No refusal is left to read then, so the hook's word is the exit code that blocks a call.
    const said = await fireHook(`( ${command} ); printf 'exit %s' "$?"`, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect([said, existsSync(answers)]).toEqual(['exit 2', false]);
  });

  describe('in the user’s own session', () => {
    it('is weighed as their own launch is, by the call’s own id, and strictly while they plan', async () => {
      const first = vi.fn<AsYou['first']>((_id, call) => Promise.resolve(PUBLISHES(call)));
      const s = await session({ yours: first });
      expect([await s.calls(...bash('git push'), 'c7'), await s.calls(...bash('npm test'), 'c8'), s.weighed]).toEqual(['ask', null, []]);
      expect(first.mock.calls.map(([id, , drifted]) => [id, drifted])).toEqual([['c7', false], ['c8', false]]);
      const planning = vi.fn<AsYou['first']>((_id, _call, drifted) => Promise.resolve(drifted));
      const p = await session({ yours: planning, dial: 'plan' });
      expect(await p.calls('Write', { path: 'a.ts', file_text: 'x' })).toBe('ask');
    });
  });

  describe('where it is not heard', () => {
    const ran = (id: string, kind: string, status = 'completed') => [{ sessionUpdate: 'tool_call', toolCallId: id, kind, status: 'pending' }, { sessionUpdate: 'tool_call_update', toolCallId: id, status }];

    it('says so once, as a call ran that it did not tell of, and never of one it told of', async () => {
      const s = await session();
      await s.calls(...bash('npm test'), 'c1');
      for (const update of [...ran('c1', 'execute'), ...ran('c2', 'other'), ...ran('c3', 'execute', 'failed')]) s.hooked.sees(update);
      expect(s.hooked.says()).toBeNull();
      for (const update of [...ran('c4', 'execute'), ...ran('c5', 'read')]) s.hooked.sees(update);
      expect([s.hooked.says(), s.hooked.says()]).toEqual([expect.stringContaining('Copilot ran a call that it did not tell Briefy’s hook of'), null]);
    });

    it('claims nothing of a CLI whose hook has ids of its own until more calls ran than it told of, and never of a refused one', async () => {
      const s = await session();
      await s.calls(...bash('npm test'), 'h1');
      for (const update of ran('c1', 'execute')) s.hooked.sees(update);
      for (const update of ran('c2', 'execute')) s.hooked.sees(update, { refused: true });
      expect(s.hooked.says()).toBeNull();
      for (const update of ran('c3', 'execute')) s.hooked.sees(update);
      expect(s.hooked.says()).toContain('did not tell Briefy’s hook of');
    });

    it('says so before the first line in a project that turns hooks off, and has the CLI ask there', async () => {
      vi.stubEnv('COPILOT_ALLOW_ALL', 'true');
      onTestFinished(() => { vi.unstubAllEnvs(); });
      const off = await session({}, { disableAllHooks: true }), on = await session();
      expect([off.hooked.args, off.hooked.start.env?.['COPILOT_ALLOW_ALL'], off.hooked.start.env?.['PATH'], off.hooked.says(), off.hooked.says()]).toEqual([[], undefined, process.env['PATH'], 'This project’s settings turn off all hooks of Copilot, so Briefy cannot ask before a command publishes, a secret is read or your files are deleted. Only the CLI’s own questions are left.', null]);
      expect([on.hooked.args.length, on.hooked.start, on.hooked.says()]).toEqual([1, {}, null]);
    });

    it.each([
      ['1.0.128', /^Copilot 1\.0\.128 is older than 1\.0\.129, so .* are left\. With `copilot update`, Briefy can ask in your next chat\.$/u],
      ['no version', /^Briefy could not read which version of Copilot this is, so .* are left\.$/u],
    ])('starts a Copilot that says %s as before, and says so before the first line', async (version, why) => {
      const { hooked } = await session({ version });
      expect([hooked.args, hooked.start, hooked.says()]).toEqual([[], {}, expect.stringMatching(why)]);
    });

    it('says so once for all sessions of a chat, and again only once one had the hook in between', async () => {
      const told: Told = { unasked: null }, OFF = { disableAllHooks: true }, says = async (settings?: object) => (await session({ told }, settings)).hooked.says();
      expect([await says(OFF), await says(OFF), await says(), await says(OFF)].map((said) => said !== null)).toEqual([true, false, false, true]);
    });

    it('says nothing of a CLI whose hook names no call', async () => {
      const s = await session();
      await fireHook(callHookIn(s.hooked.args), { hook_event_name: 'PreToolUse', session_id: 's1', cwd: s.cwd, tool_name: 'Bash', tool_input: { command: 'ls' } });
      for (const update of ran('c1', 'execute')) s.hooked.sees(update);
      expect(s.hooked.says()).toBeNull();
    });
  });
});
