// A command the model's own harness runs, through the real door and the real dial: an ordinary one runs with no card, as
// in its own CLI, and only what publishes, reads a secret, deletes past the project or changes the machine asks.
import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import type { Profile } from '../core/profile.js';
import { lastUndo } from '../core/undo.js';
import { askingPermits } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import type { OwnCall, OwnDoor } from '../providers/types.js';
import { watchedCtx } from './fixture.js';
import type { ToolContext } from './types.js';

type Asked = { readonly door: OwnDoor; readonly cards: string[] } & Pick<ReturnType<typeof watchedCtx>, 'dir' | 'events'>;
/** The door on a project folder at `dial`, every card it raises kept and answered `answer`. */
const at = (dial: Profile, over: Partial<ToolContext> = {}, answer = 'n', offered: (readonly string[])[] = []): Asked => {
  const { dir, ctx, events } = watchedCtx('own-shell');
  mkdirSync(join(dir, '.git'));
  const cards: string[] = [];
  const turn: ToolContext = { ...ctx, ...over, tasks: { ...ctx.tasks, profile: () => dial }, ask: (text, options) => { cards.push(text); offered.push(options); return Promise.resolve(answer); } };
  return { dir, events, cards, door: createOwnDoor({ permits: askingPermits, context: () => turn }) };
};
const line = (command: string): OwnCall => ({ kind: 'shell', command });

/** The call ends: said once, with no card, and ^Z holds it. */
const ranUnasked = async ({ door, cards, events }: Pick<ReturnType<typeof at>, 'door' | 'cards' | 'events'>): Promise<void> => {
  door.said('u1', '', false);
  await vi.waitFor(() => { expect(events.filter((e) => e.type === 'chat.ran')).toHaveLength(1); });
  expect(cards).toEqual([]);
  expect(lastUndo(events).kind).toBe('call');
};

describe('a command let outside the sandbox', () => {
  const outside = (command: string): OwnCall => ({ kind: 'shell', command, jailed: true, outside: true });

  it('asks once for a line given an "always", on that exact line alone, and again in another project', async () => {
    const one = at('full-auto', {}, 'always'), other = at('full-auto');
    for (const command of ['gh pr list', 'gh pr list', 'gh pr list --state all']) expect(await one.door.permit(outside(command), undefined, command)).toBeNull();
    expect(one.cards.map((c) => c.split('Run ')[1])).toEqual(['“gh pr list”?', '“gh pr list --state all”?']);
    expect(await other.door.permit(outside('gh pr list'))).toBe('denied by user: shell');
    // In the sandbox the same line needs no yes, and gives none.
    expect(await one.door.permit({ kind: 'shell', command: 'gh pr list', jailed: true })).toBeNull();
    expect(one.cards).toHaveLength(2);
  });

  it('offers "always" on any line but one that publishes, reads a secret or deletes a file of yours, wherever in the line it does', async () => {
    const offered: (readonly string[])[] = [], { door, dir } = at('full-auto', {}, 'n', offered);
    writeFileSync(join(dir, 'deploy.sh'), '#!/bin/sh\n');
    const offers = async (command: string): Promise<boolean> => { await door.permit(outside(command)); return offered.at(-1)?.includes('always') === true; };
    for (const command of ['docker ps', './deploy.sh', 'make deploy', 'ssh host uptime', 'sudo ls']) expect(await offers(command), command).toBe(true);
    for (const command of ['git push origin main', 'npm publish', 'ssh host uptime && npm publish', 'sudo rm -f /etc/hosts', `security find-generic-password -s x`]) expect(await offers(command), command).toBe(false);
  });
});

describe('a command in the model’s own harness', () => {
  it.each(['auto-edits', 'full-auto'] as const)('runs the project’s everyday commands at %s with no card', async (dial) => {
    const { door, cards } = at(dial);
    for (const command of ['ls -la', 'git status', 'git log --oneline -3 | head', 'npm run build', 'node -e "console.log(1)"', 'mkdir -p out && touch out/a.txt', 'git add -A && git commit -m "one"']) {
      expect(await door.permit(line(command), undefined, command), command).toBeNull();
    }
    expect(cards).toEqual([]);
  });

  it('asks on full-auto before it publishes, acts as administrator, or deletes past the project', async () => {
    const { door, cards } = at('full-auto');
    // A file that is there, past the project and past temp: one in temp is the turn's own to delete (`yours.ts`).
    const commands = ['git push origin main', 'gh pr create --fill', 'sudo ls', 'rm -f /etc/hosts'];
    for (const command of commands) expect(await door.permit(line(command)), command).toBe('denied by user: shell');
    expect(cards).toHaveLength(commands.length);
    // Why it asks stands first: a long command filled the card and cut its reason off.
    expect(cards[0]).toBe('It publishes. Run “git push origin main”?');
  });

  // The owner, 2026-12-16: on full-auto nothing waits on a card for a look or a secret, on any route. This CLI runs its
  // own command, so nothing here can keep Briefy's own home read-only for it: the call is answered at once instead.
  it('answers at once on full-auto for a secret, a file where keys are kept and Briefy’s own home, with no card', async () => {
    const { dir, door, cards } = at('full-auto');
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    expect(await door.permit(line('cat .env'))).toBe('not run: it reads a secret, and on full-auto nobody is asked. The user can run it themselves. Say so once in your answer and carry on with the rest.');
    expect(await door.permit(line('cat ~/.zshrc'))).toContain('not run: it opens a folder where keys and logins are kept, and on full-auto nobody is asked. The user can run it themselves.');
    expect(await door.permit(line(`ls ${paths.home}`))).toContain('not run: it opens Briefy’s own settings and records, and on full-auto nobody is asked. Look there with read_file or Briefy’s own tools instead');
    expect(await door.permit({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') })).toContain('holds secrets, and on full-auto nobody is asked');
    // A file of Briefy's own records is no secret to read, and a folder of keys only named opens nothing.
    expect([await door.permit({ kind: 'read', path: paths.db }), await door.permit(line('ls ~/.ssh'))]).toEqual([null, null]);
    expect(cards).toEqual([]);
  });

  it('asks for the same below full-auto, where somebody is asked', async () => {
    const { dir, door, cards } = at('auto-edits');
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    for (const command of ['cat .env', `ls ${paths.home}`]) expect(await door.permit(line(command)), command).toBe('denied by user: shell');
    expect(await door.permit({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') })).toBe('denied by user: read_file');
    expect(cards.slice(0, 2)).toEqual(['It reads a secret. Run “cat .env”?', `It opens Briefy’s own settings and records. Run “ls ${paths.home}”?`]);
    expect(cards).toHaveLength(3);
  });

  it('only looks without asking at manual, and for a line the person did not type', async () => {
    for (const { door, cards } of [at('manual'), at('full-auto', { turnFrom: 'a script' })]) {
      expect(await door.permit(line('ls'))).toBeNull();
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
    await ranUnasked({ door, cards, events });
    const ran = events.find((e) => e.type === 'chat.ran');
    expect(ran?.type === 'chat.ran' ? ran.changed : 0).toBe(1);
  });

  it('keeps the project before a command left running that may delete, and asks nothing', async () => {
    const { dir, door, cards, events } = at('full-auto');
    const call: OwnCall = { kind: 'shell', command: 'rm a.txt', background: true };
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    door.seen('u1', call, { name: 'shell', input: { command: 'rm a.txt' } });
    expect(await door.permit(call, undefined, 'u1')).toBeNull();
    rmSync(join(dir, 'a.txt'));
    await ranUnasked({ door, cards, events });
  });
});
