// A command the model's own harness runs, through the real door and the real dial: an ordinary one runs with no card, as
// in its own CLI, and only what publishes, reads a secret, deletes past the project or changes the machine asks.
import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { GRANT } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import type { Profile } from '../core/profile.js';
import { lastUndo, saysTo } from '../core/undo.js';
import { askingPermits } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import type { OwnCall, OwnDoor } from '../providers/types.js';
import { watchedCtx } from './fixture.js';
import type { ToolContext } from './types.js';

type Asked = { readonly door: OwnDoor; readonly cards: string[]; readonly turn: ToolContext } & Pick<ReturnType<typeof watchedCtx>, 'dir' | 'events'>;
/** The door on a project folder at `dial`, every card it raises kept and answered `answer`. */
const at = (dial: Profile, over: Partial<ToolContext> = {}, answer = 'n'): Asked => {
  const { dir, ctx, events } = watchedCtx('own-shell');
  mkdirSync(join(dir, '.git'));
  const cards: string[] = [];
  const turn: ToolContext = { ...ctx, ...over, tasks: { ...ctx.tasks, profile: () => dial, dialledHere: () => true }, ask: (text) => { cards.push(text); return Promise.resolve(answer); } };
  return { dir, events, cards, turn, door: createOwnDoor({ permits: askingPermits, context: () => turn }) };
};
const line = (command: string): OwnCall => ({ kind: 'shell', command });

/** The call ends: said once, with no card, and ^Z holds it. */
const ranUnasked = async ({ door, cards, events }: Pick<ReturnType<typeof at>, 'door' | 'cards' | 'events'>): Promise<void> => {
  door.said('u1', '', false);
  await vi.waitFor(() => { expect(events.filter((e) => e.type === 'chat.ran')).toHaveLength(1); });
  expect(cards).toEqual([]);
  expect(lastUndo(events).kind).toBe('call');
};

/** `rm notes.md` runs through the door as call u1, and the file is gone. */
const deletes = async (door: OwnDoor, dir: string): Promise<void> => {
  const file = join(dir, 'notes.md'), call = line('rm notes.md');
  writeFileSync(file, 'mine\n');
  door.seen('u1', call, { name: 'shell', input: { command: 'rm notes.md' } });
  expect(await door.permit(call, undefined, 'u1')).toBeNull();
  rmSync(file);
};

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

  it('asks each time before a coding CLI’s own push, on every dial, and says its commits were not read for secrets', async () => {
    const push = 'qwen autofix-pr push 5';
    for (const dial of ['manual', 'auto-edits', 'full-auto'] as const) {
      const { door, cards } = at(dial, {}, 'y');
      for (const command of [push, push, 'git push origin main']) expect(await door.permit(line(command)), dial).toBeNull();
      const card = `Briefy could not check these commits for secrets. It publishes. Run “${push}”?`;
      expect(cards, dial).toEqual([card, card, 'It publishes. Run “git push origin main”?']);
    }
  });

  it('keeps the project for a line that posts through a coding CLI, once it has its yes', async () => {
    const command = 'copilot -p hi --share-gist', { door, dir, events } = at('full-auto', {}, 'y');
    writeFileSync(join(dir, 'notes.md'), 'mine\n');
    door.seen('u1', line(command), { name: 'shell', input: { command } });
    expect(await door.permit(line(command), undefined, 'u1')).toBeNull();
    writeFileSync(join(dir, 'notes.md'), 'edited\n');
    door.said('u1', '', false);
    await vi.waitFor(() => { expect(lastUndo(events).kind).toBe('call'); });
  });

  // The owner, 2026-12-16: on full-auto nothing waits on a card for a look or a secret, on any route. This CLI runs its
  // own command, so nothing here can keep Briefy's own home read-only for it: the call is answered at once instead.
  it('answers at once on full-auto for a secret, a file where keys are kept and Briefy’s own home, with no card', async () => {
    const { dir, door, cards } = at('full-auto');
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    expect(await door.permit(line('cat .env'))).toBe('not run: it reads a secret, and on full-auto nobody is asked. The user can run it themselves. Say so once in your answer and carry on with the rest.');
    for (const both of ['cat .env && qwen autofix-pr push 5', 'qwen autofix-pr push 5 && cat .env']) expect(await door.permit(line(both))).toContain('not run: it reads a secret, and on full-auto nobody is asked');
    expect(await door.permit(line('cat ~/.zshrc'))).toContain('not run: it opens a folder where keys and logins are kept, and on full-auto nobody is asked. The user can run it themselves.');
    expect(await door.permit(line(`ls ${paths.home}`))).toContain('not run: it opens Briefy’s own settings and records, and on full-auto nobody is asked. Look there with read_file or Briefy’s own tools instead');
    expect(await door.permit({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') })).toContain('holds secrets, and on full-auto nobody is asked');
    // A file of Briefy's own records is no secret to read, and a folder of keys only named opens nothing.
    expect([await door.permit({ kind: 'read', path: paths.db }), await door.permit(line('ls ~/.ssh'))]).toEqual([null, null]);
    expect(cards).toEqual([]);
  });

  it('puts a command the CLI’s own check hands to the person on a card on full-auto, a secret’s too, and keeps the project for ^Z', async () => {
    const asked = { reason: 'The CLI asks first: it looks risky', person: true };
    const no = at('full-auto');
    writeFileSync(join(no.dir, '.env'), 'KEY=1\n');
    expect(await no.door.permit(line('cat .env'), undefined, 'u1', asked)).toBe('denied by user: shell');
    expect(no.cards).toEqual(['The CLI asks first: it looks risky\nIt reads a secret. Run “cat .env”?']);
    const yes = at('full-auto', {}, 'y');
    expect(await yes.door.permit(line('touch a.txt'), undefined, 'u1', asked)).toBeNull();
    expect(yes.cards).toEqual(['The CLI asks first: it looks risky\nrun “touch a.txt”?']);
    expect(await yes.door.measured?.('u1')).toContain('^Z puts back');
  });

  it('offers an “always” for a command whose words show its effect, and asks each time for one that sets git’s own hooks or includes', async () => {
    const { door: whole, cards, turn } = at('full-auto', {}, 'always'), door = whole.apart?.(() => true, 'yours');
    if (door === undefined) throw new Error('the door has no session of its own');
    const lasting = ['npm test', 'git -c user.name=x status', 'GIT_CONFIG_NOSYSTEM=1 git status'];
    const each = ['git -c hook.name.enabled=true status', 'git -c core.hooksPath=own status', 'git -c CORE.HOOKSPATH=own status', 'git --config-env=core.hooksPath=OWN status', 'git --config-env core.hookspath=OWN status', 'git -c include.path=own.cfg status', 'git --config-env=includeIf.gitdir:/w/.path=OWN status', 'GIT_CONFIG_COUNT=1 npm test'];
    const asks = async (command: string): Promise<number> => { cards.length = 0; for (const id of ['u1', 'u2']) expect(await door.permit(line(command), undefined, id, { reason: 'it may write', person: true })).toBeNull(); return cards.length; };
    for (const command of lasting) expect(await asks(command), command).toBe(1);
    // A kept answer is not used for such a command.
    const createdAt = Date.now(), kept = { repo: turn.repo, tool: 'shell', createdAt, expiresAt: createdAt + GRANT.ttlMs, source: 'chat' };
    for (const command of each) {
      turn.store.grant({ ...kept, target: `as you: ${command}` });
      expect(await asks(command), command).toBe(2);
    }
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
    await deletes(door, dir);
    expect(await door.measured?.('u1')).toContain('^Z puts back');
    await ranUnasked({ door, cards, events });
    const ran = events.find((e) => e.type === 'chat.ran');
    expect(ran?.type === 'chat.ran' ? ran.changed : 0).toBe(1);
  });

  it.each([['yours', 'take back “rm notes.md”: 1 file goes'], ['sandbox', 'take back a command not known to be the user’s own: 1 file goes']] as const)('has an undo of a command the %s session ran tell the person’s session: %s, and quotes it on the card', async (launch, said) => {
    const { dir, door: whole, cards, events } = at('full-auto'), door = whole.apart?.(() => true, launch);
    if (door === undefined) throw new Error('the door has no sessions of its own');
    await deletes(door, dir);
    await ranUnasked({ door, cards, events });
    const undo = lastUndo(events);
    expect([await saysTo(undo, {}, () => Promise.resolve('here')), undo.kind === 'call' && undo.confirm]).toEqual([`${said} back as it was before it ran`, expect.stringContaining('Take back “rm notes.md”?')]);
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
