// The launch the person's own line gets: what the CLI starts with, what Briefy asks about before the CLI's own check,
// and a push asked at git's own signal, whatever started it.
import { BORN } from '../workers/owner-mark.js';
import { branchesIn, remotePair, toolCtx, watchedCtx, went } from './fixture.js';
import { ownLaunch } from './own-launch.js';
import type { ToolContext } from './types.js';
import type { OwnCall } from '../providers/types.js';
import { createOwnDoor } from '../harness/own-door.js';
import { askingPermits } from '../harness/dispatch.js';
import { lastUndo } from '../core/undo.js';
import type { Profile } from '../core/profile.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const line = (command: string): OwnCall => ({ kind: 'shell', command, asYou: true });
const NO_COMMANDS = { first: () => Promise.resolve(false), pushNamed: () => false };
/** The door on `ctx`, a checked terminal's turn on full-auto, every card kept and answered `y`. */
const doorOn = (ctx: ToolContext, over: Partial<ToolContext> = {}) => {
  const cards: string[] = [];
  const turn: ToolContext = { ...ctx, turnHere: true, turnLine: 'go on', tasks: { ...ctx.tasks, profile: (): Profile => 'full-auto' }, ask: (text) => { cards.push(text); return Promise.resolve('y'); }, ...over };
  const door = createOwnDoor({ permits: askingPermits, context: () => turn });
  if (door.asYou === undefined) throw new Error('the door has no launch of the person’s own');
  return { cards, door, asYou: door.asYou };
};

describe('the person’s own launch', () => {
  it('is marked as a process the daemon started, so nothing it runs is taken for the person', async () => {
    const { env, done } = await doorOn(watchedCtx('own-launch').ctx).asYou.start();
    done();
    expect(env[BORN]).toBe('1');
  });

  it('is not given where git asks at no push', async () => {
    const launch = ownLaunch({ context: () => watchedCtx('own-launch').ctx, commands: NO_COMMANDS, asks: () => Promise.resolve(false) });
    await expect(launch.start()).rejects.toThrow('this git runs no hook set in config');
  });

  it.each(['full-auto', 'auto-edits', 'manual', 'plan'] as const)('has the CLI check as %s says', (dial) => {
    const { ctx } = watchedCtx('own-launch');
    expect(doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => dial } }).asYou.dial()).toBe(dial);
  });

  it('asks before the CLI’s check at a publish and a secret, and leaves every other call to it', async () => {
    const { dir, ctx } = watchedCtx('own-launch'), { asYou } = doorOn(ctx);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    const first = (call: OwnCall, drifted = false): Promise<boolean> => asYou.first('u1', call, drifted);
    expect([await first(line('git push origin main')), await first(line('cat .env')), await first({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') })]).toEqual([true, true, true]);
    expect([await first(line('ls')), await first(line('npm test')), await first({ kind: 'read', path: 'a.ts' }), await first({ kind: 'edit', path: 'a.ts' })]).toEqual([false, false, false, false]);
    // In another mode than the dial's, all but a look is asked.
    expect([await first(line('ls'), true), await first(line('npm test'), true), await first({ kind: 'edit', path: 'a.ts' }, true)]).toEqual([false, true, true]);
  });

  it('keeps the project before a command that may write, so ^Z reaches it with no card', async () => {
    const { dir, ctx, events } = watchedCtx('own-launch'), { door, asYou, cards } = doorOn(ctx);
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'notes.md'), 'mine\n');
    door.seen('u1', line('rm notes.md'), { name: 'shell', input: { command: 'rm notes.md' } });
    expect(await asYou.first('u1', line('rm notes.md'), false)).toBe(false);
    rmSync(join(dir, 'notes.md'));
    door.said('u1', '', false);
    await vi.waitFor(() => { expect(events.filter((e) => e.type === 'chat.ran')).toHaveLength(1); });
    expect([cards, lastUndo(events).kind]).toEqual([[], 'call']);
  });

  it('asks at a push whatever started it, and once where the command’s own card already named it', async () => {
    const { work, remote } = await remotePair(), { door, asYou, cards } = doorOn(toolCtx(work));
    const { env, done } = await asYou.start();
    try {
      expect(await went(work, ['push', 'origin', 'HEAD:by-a-script'], env)).toBe(true);
      expect(cards).toEqual([expect.stringContaining('it publishes: git sends HEAD to refs/heads/by-a-script')]);
      const named = line('git push origin HEAD:named');
      expect(await asYou.first('u2', named, false)).toBe(true);
      expect(await door.permit(named, undefined, 'u2', { reason: '', person: true })).toBeNull();
      expect(cards).toHaveLength(2);
      expect(await went(work, ['push', 'origin', 'HEAD:named'], env)).toBe(true);
      expect(cards).toHaveLength(2);
      // The yes was for that one push.
      expect(await went(work, ['push', 'origin', 'HEAD:another'], env)).toBe(true);
      expect(cards).toHaveLength(3);
      expect(branchesIn(remote).split('\n').sort()).toEqual(['another', 'by-a-script', 'named']);
    } finally { done(); }
  });
});
