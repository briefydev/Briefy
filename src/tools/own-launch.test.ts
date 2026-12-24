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
const NO_COMMANDS = { first: () => Promise.resolve(false), pushNamed: () => Promise.resolve(false) };
/** The door on `ctx`, a checked terminal's turn on full-auto, every card kept and answered `y`. */
const doorOn = (ctx: ToolContext, over: Partial<ToolContext> = {}) => {
  const cards: string[] = [];
  const turn: ToolContext = { ...ctx, turnHere: true, turnLine: 'go on', tasks: { ...ctx.tasks, profile: (): Profile => 'full-auto' }, ask: (text) => { cards.push(text); return Promise.resolve('y'); }, ...over };
  const door = createOwnDoor({ permits: askingPermits, context: () => turn });
  if (door.asYou === undefined) throw new Error('the door has no launch of the person’s own');
  return { cards, door, asYou: door.asYou };
};

/** The person's launch started on a folder with a remote. */
const onRemote = async () => {
  const pair = await remotePair(), on = doorOn(toolCtx(pair.work));
  return { ...pair, ...on, ...await on.asYou.start() };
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

  it('asks about all but a look on plan', async () => {
    const { ctx } = watchedCtx('own-launch'), { asYou } = doorOn(ctx, { tasks: { ...ctx.tasks, profile: () => 'plan' } });
    expect([await asYou.first('u1', line('ls'), false), await asYou.first('u1', line('npm test'), false)]).toEqual([false, true]);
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
    const { work, remote, door, asYou, cards, env, done } = await onRemote();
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

  it('takes a yes for the one push it named: another that starts first asks by itself, and leaves that yes as it was', async () => {
    const { work, remote, door, asYou, cards, env, done } = await onRemote();
    try {
      const approved = line('git push -u origin HEAD:mine');
      await asYou.first('u1', approved, false);
      expect([await door.permit(approved, undefined, 'u1', { reason: '', person: true }), cards.length]).toEqual([null, 1]);
      // The approved command is the only one running here; the push that starts is a script's, left running before it.
      expect(await went(work, ['push', 'origin', 'HEAD:other'], env)).toBe(true);
      expect(cards).toEqual([cards[0], expect.stringContaining('git sends HEAD to refs/heads/other')]);
      expect(await went(work, ['push', '-u', 'origin', 'HEAD:mine'], env)).toBe(true);
      expect([cards.length, branchesIn(remote).split('\n').sort()]).toEqual([2, ['mine', 'other']]);
    } finally { done(); }
  });

  it.each([
    ['asks where a yes to a plain push is followed by one that replaces commits', 'git push origin HEAD:line', ['--force'], 2],
    ['asks the same where the ref itself is forced', 'git push origin HEAD:line', ['+HEAD:line'], 2],
    ['runs the replacing push a yes was given to, by its flag', 'git push --force origin HEAD:line', ['--force'], 1],
    ['…or by its ref', 'git push origin +HEAD:line', ['+HEAD:line'], 1],
    ['asks where the yes was to replace commits at another ref', 'git push --force-with-lease=other origin HEAD:line', ['--force'], 2],
    ['runs a plain push that only adds, after a yes to it', 'git push origin HEAD:line', [], 1],
  ] as const)('%s', async (_what, approved, how, asked) => {
    const { work, door, cards, env, done } = await onRemote();
    const commit = (...more: readonly string[]): Promise<boolean> => went(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two', ...more], {});
    try {
      expect(await commit()).toBe(true);
      expect(await went(work, ['push', 'origin', 'HEAD:line'], {})).toBe(true);
      expect(await commit(...(how.length === 0 ? [] : ['--amend', '-m', 'two again']))).toBe(true);
      expect(await door.permit(line(approved), undefined, 'u1', { reason: '', person: true })).toBeNull();
      const refs = how.filter((h) => h.startsWith('+'));
      expect(await went(work, ['push', ...how.filter((h) => !h.startsWith('+')), 'origin', ...(refs.length === 0 ? ['HEAD:line'] : refs)], env)).toBe(true);
      expect(cards).toHaveLength(asked);
      if (asked === 2) expect(cards[1]).toContain('and replaces commits on the remote at refs/heads/line');
    } finally { done(); }
  });

  it.each([
    ['by the branch’s own name', ['push', '-u', 'origin', 'HEAD'], [], 1],
    ['with nothing named, where the branch has its place', ['push'], ['-u'], 1],
    ['to a second address', ['push', 'origin', 'HEAD:x'], ['elsewhere'], 2],
  ] as const)('knows the push a yes was for %s', async (_how, args, setup, asked) => {
    const { work, remote, door, cards, env, done } = await onRemote();
    try {
      if (setup[0] === '-u') expect(await went(work, ['push', '-u', 'origin', 'HEAD'], {})).toBe(true);
      const call = line(`git ${args.join(' ')}`);
      expect(await door.permit(call, undefined, 'u1', { reason: '', person: true })).toBeNull();
      if (setup[0] === 'elsewhere') {
        expect(await went(work, ['clone', '-q', '--bare', remote, `${remote}-2`], {})).toBe(true);
        expect(await went(work, ['remote', 'set-url', 'origin', `${remote}-2`], {})).toBe(true);
      }
      expect(await went(work, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two'], {})).toBe(true);
      expect(await went(work, args, env)).toBe(true);
      expect(cards).toHaveLength(asked);
    } finally { done(); }
  });
});
