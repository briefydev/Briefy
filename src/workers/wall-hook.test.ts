// Task row 106: Claude Code's file tools run outside the jail, and the wall they meet is answered over HTTP — on the CLI's
// own connection, where nothing in the jail can answer for Briefy.
import { beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { tempDir } from './fixture.js';
import { roomHookSettings } from './hooks.js';
import { jailRules } from './jail.js';
import { wallHook, wallHookReady } from './wall-hook.js';

/** A home with a key in it, a worktree beside it, and a door held to the jail's lines over them. */
const opened = async (): Promise<{ readonly home: string; readonly worktree: string; readonly door: ReturnType<typeof wallHook> }> => {
  const root = await tempDir();
  const [home, worktree] = [join(root, 'home'), join(root, 'wt')];
  mkdirSync(join(home, '.ssh'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'a key');
  mkdirSync(worktree);
  const rules = jailRules({ backend: 'seatbelt', worktree, writable: [], net: 'none', home, denied: [], guarded: [], vendor: [] });
  return { home, worktree, door: wallHook({ rules, cwd: worktree }) };
};

const hookShape = z.object({ url: z.string(), headers: z.record(z.string(), z.string()) });
const deniedShape = z.object({ hookSpecificOutput: z.object({ hookEventName: z.literal('PreToolUse'), permissionDecision: z.literal('deny'), permissionDecisionReason: z.string() }) });
const settingsShape = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.object({ type: z.string() })) }))) });

/** The door's hook as a CLI's settings carry it. */
const hookOf = (door: ReturnType<typeof wallHook>): z.infer<typeof hookShape> => hookShape.parse(door.hooks[0]);

/** The door's hook as the CLI would send it, with the headers it carries — or others. */
const sent = async (door: ReturnType<typeof wallHook>, body: string, o: { readonly token?: string; readonly url?: string } = {}): Promise<{ readonly status: number; readonly text: string }> => {
  const hook = hookOf(door);
  const res = await fetch(o.url ?? hook.url, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: o.token ?? hook.headers['Authorization'] ?? '' }, body });
  return { status: res.status, text: await res.text() };
};

/** The reason a refusal gives, read in its shape. */
const reasonOf = (text: string): string => deniedShape.parse(JSON.parse(text)).hookSpecificOutput.permissionDecisionReason;

const call = (tool: string, input: Record<string, unknown>): string => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '', tool_name: tool, tool_input: input });

beforeAll(async () => {
  await wallHookReady();
});

describe('the wall, over HTTP', () => {
  it('refuses a call the jail closes, in the CLI’s own words, and says nothing of one it opens', async () => {
    const { home, worktree, door } = await opened();
    const shut = await sent(door, call('Read', { file_path: join(home, '.ssh', 'id_ed25519') }));
    expect(shut.status).toBe(200);
    expect(reasonOf(shut.text)).toContain("Briefy's jail keeps");
    // Nothing said is the CLI's success with no output: the command hook beside it decides the rest.
    expect(await sent(door, call('Read', { file_path: join(worktree, 'a.ts') }))).toEqual({ status: 200, text: '' });
  });

  it('refuses a call it cannot read — it is the wall', async () => {
    const { door } = await opened();
    expect(reasonOf((await sent(door, 'not json')).text)).toContain('could not read');
  });

  it('refuses a call whose check fails — it is the wall', async () => {
    const { worktree } = await opened();
    const failing = wallHook({ rules: { reads: () => { throw new Error('a check that fails'); }, writes: () => true, searches: () => true }, cwd: worktree });
    expect(reasonOf((await sent(failing, call('Read', { file_path: join(worktree, 'a.ts') }))).text)).toBe('briefy could not check this call');
    failing.close();
  });

  it('answers no one without its door’s token, at its door’s path, while it is open', async () => {
    const { home, door } = await opened();
    const secret = call('Read', { file_path: join(home, '.ssh', 'id_ed25519') });
    expect((await sent(door, secret, { token: 'Bearer forged' })).status).toBe(404);
    expect((await sent(door, secret, { url: hookOf(door).url.replace(/[0-9a-f]{12}$/u, '000000000000') })).status).toBe(404);
    door.close();
    expect((await sent(door, secret)).status).toBe(404);
  });

  it('stands beside the tool call’s command hook in a room’s settings, and nowhere else', async () => {
    const { door } = await opened();
    const { hooks } = settingsShape.parse(JSON.parse(roomHookSettings('/facts', {}, door.hooks)));
    expect(hooks['PreToolUse']?.[0]?.hooks.map((h) => h.type)).toEqual(['command', 'http']);
    expect(hooks['Stop']?.[0]?.hooks.map((h) => h.type)).toEqual(['command']);
  });
});
