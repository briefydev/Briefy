// A command the model's own harness runs, through the real door and the real dial: an ordinary one runs with no card, as
// in its own CLI, and only what publishes, reads a secret, deletes past the project or changes the machine asks.
import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Profile } from '../core/profile.js';
import { lastUndo } from '../core/undo.js';
import { askingPermits } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import type { OwnCall, OwnDoor } from '../providers/types.js';
import { watchedCtx } from './fixture.js';
import type { ToolContext } from './types.js';

type Asked = { readonly door: OwnDoor; readonly cards: string[] } & Pick<ReturnType<typeof watchedCtx>, 'dir' | 'events'>;
/** The door on a project folder at `dial`, every card it raises kept and answered `answer`. */
const at = (dial: Profile, over: Partial<ToolContext> = {}, answer = 'n'): Asked => {
  const { dir, ctx, events } = watchedCtx('own-shell');
  mkdirSync(join(dir, '.git'));
  const cards: string[] = [];
  const turn: ToolContext = { ...ctx, ...over, tasks: { ...ctx.tasks, profile: () => dial }, ask: (text) => { cards.push(text); return Promise.resolve(answer); } };
  return { dir, events, cards, door: createOwnDoor({ permits: askingPermits, context: () => turn }) };
};
const line = (command: string): OwnCall => ({ kind: 'shell', command });

describe('a command in the model’s own harness', () => {
  it.each(['auto-edits', 'full-auto'] as const)('runs the project’s everyday commands at %s with no card', async (dial) => {
    const { door, cards } = at(dial);
    for (const command of ['ls -la', 'git status', 'git log --oneline -3 | head', 'npm run build', 'node -e "console.log(1)"', 'mkdir -p out && touch out/a.txt', 'git add -A && git commit -m "one"']) {
      expect(await door.permit(line(command), undefined, command), command).toBeNull();
    }
    expect(cards).toEqual([]);
  });

  it('asks on full-auto before it publishes, reads a secret, acts as administrator, or deletes past the project', async () => {
    const other = mkdtempSync(join(tmpdir(), 'own-shell-other-'));
    const { door, cards } = at('full-auto');
    const commands = ['git push origin main', 'gh pr create --fill', 'cat ~/.ssh/id_rsa', 'sudo ls', `rm -rf ${other}`];
    for (const command of commands) expect(await door.permit(line(command)), command).toBe('denied by user: shell');
    expect(cards).toHaveLength(commands.length);
    expect(cards[0]).toBe('run “git push origin main”? It publishes.');
  });

  it('only looks without asking at manual, and for a line the person did not type', async () => {
    for (const { door, cards } of [at('manual'), at('full-auto', { turnFrom: 'a script' })]) {
      expect(await door.permit(line('git status'))).toBeNull();
      expect(await door.permit(line('touch made.txt'))).toBe('denied by user: shell');
      expect(cards).toEqual(['run “touch made.txt”?']);
    }
  });

  it('runs no program for a phone’s turn, on the hook every call passes too', async () => {
    const { door, cards } = at('full-auto', { turnDoor: 'remote' });
    expect(await door.permit(line('ls'))).toContain('phone');
    expect(await door.forbid('Bash', { command: 'ls' }, line('ls'))).toContain('phone');
    expect(cards).toEqual([]);
  });

  it('keeps the project before a delete inside it, and ^Z reaches the line', async () => {
    const { dir, door, cards, events } = at('full-auto');
    const file = join(dir, 'notes.md');
    writeFileSync(file, 'mine\n');
    const call = line('rm notes.md');
    door.seen('u1', call, { name: 'shell', input: { command: 'rm notes.md' } });
    expect(await door.permit(call, undefined, 'u1')).toBeNull();
    rmSync(file);
    expect(await door.measured?.('u1')).toContain('^Z puts back');
    door.said('u1', '', false);
    await vi.waitFor(() => { expect(events.filter((e) => e.type === 'chat.ran')).toHaveLength(1); });
    expect(cards).toEqual([]);
    expect(lastUndo(events).kind).toBe('call');
    const ran = events.find((e) => e.type === 'chat.ran');
    expect(ran?.type === 'chat.ran' ? ran.changed : 0).toBe(1);
  });

  it('asks before a command left running that may delete: no copy made now holds what it does later', async () => {
    const { dir, door, cards } = at('full-auto');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    expect(await door.permit({ kind: 'shell', command: 'rm a.txt', background: true })).toBe('denied by user: shell');
    expect(cards).toHaveLength(1);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('a\n');
  });
});
