import { describe, expect, it } from 'vitest';
import { cliSaid, commandPlain, plainOf, plainPush } from './plain-card.js';
import { personal, readAs } from '../tools/worker-launch.js';
import { describePermission, heldBy } from './describe.js';

const TOKEN = `ghp_${'c'.repeat(36)}`;

describe('a permission card’s plain line', () => {
  it('says the kind of call and where it acts, from the call’s data alone', () => {
    expect([plainOf('Edit', 'worktree'), plainOf('Write', 'outside'), plainOf('Read', 'own'), plainOf('WebFetch', null)]).toEqual([
      { plain: 'Change a file inside the project folder' }, { plain: 'Change a file OUTSIDE the project folder' }, { plain: 'Read a file in this worker’s own home' }, { plain: 'Reach the network' },
    ]);
    // A tool whose name says no kind Briefy knows gets no plain line: the card stays as it is.
    expect(plainOf('mcp__site__post', null)).toEqual({});
  });

  // A command starts in a folder and reaches what its walls allow: a place is said only where a jail holds that very call.
  it('says a command is in the sandbox only where a jail that confines holds it', () => {
    const jail = { backend: 'seatbelt' } as const, off = { backend: 'off' } as const;
    expect([heldBy({ jail }), heldBy({ jail: off }), heldBy({ jail, asYou: 'yours' })]).toEqual([{ held: true }, {}, {}]);
    expect([describePermission('Bash', { command: 'make' }, '/w', { held: true }).plain, describePermission('Bash', { command: 'make' }, '/w').plain]).toEqual(['Run a command in the sandbox', 'Run a command']);
  });

  // The chat's own command says the sandbox only where its call says a jail holds it, and as you only where it runs so.
  it('says a command of the chat’s own CLI by what its call says of where it runs', () => {
    expect([commandPlain({ jailed: true }), commandPlain({ asYou: true }), commandPlain({})]).toEqual(['Run a command in the sandbox', 'Run a command, as you, with no sandbox', 'Run a command']);
  });

  it('keeps the place of a call run as the person, and says the run after it', () => {
    expect([
      personal(describePermission('Write', { file_path: '/etc/hosts' }, '/w')).plain,
      personal(describePermission('Bash', { command: 'swift build' }, '/w', { held: true })).plain,
    ]).toEqual(['Change a file OUTSIDE the project folder, as you, with no sandbox', 'Run a command, as you, with no sandbox']);
  });

  it('says a read Briefy shows as a command as the read it is, and a push by its remote', () => {
    expect(readAs('/etc/hosts', '/w').plain).toBe('Read a file OUTSIDE the project folder');
    expect([plainPush('origin', { sends: 1, deletes: 0 }), plainPush('origin', { sends: 0, deletes: 1 }), plainPush(null, { sends: 2, deletes: 1 })]).toEqual([
      'Send commits to origin', 'Delete a branch on origin', 'Send commits to a remote whose address is not shown, and delete a branch there',
    ]);
  });
});

describe('what the CLI says a call does', () => {
  it('is one line in the CLI’s own name, with nothing that turns text around and no secret', () => {
    expect(cliSaid('claude-code', { command: 'x', description: 'Install' }).said?.by).toBe('Claude Code');
    const text = cliSaid('claude-code', { description: `Install\nthe\u202e packages with ${TOKEN}` }).said?.text ?? '';
    expect([text.startsWith('Install the packages with '), text.includes(TOKEN), /[\n\u202e]/u.test(text)]).toEqual([true, false, false]);
  });

  // An invisible character inside a key is taken out where it stands: as a space, it split the key past its masking.
  it('hides a key an invisible character was put inside', () => {
    const split = `${TOKEN.slice(0, 10)}\u200b${TOKEN.slice(10)}`;
    expect(cliSaid('claude-code', { description: `use ${split}` }).said?.text.includes(TOKEN.slice(10))).toBe(false);
  });

  it('says where it was cut, and is nothing with no CLI to name or no description', () => {
    const LENGTH = 500;
    expect(cliSaid('claude-code', { description: 'a'.repeat(LENGTH) }).said?.text.endsWith(`… (cut: ${String(LENGTH)} characters in all)`)).toBe(true);
    expect([cliSaid(undefined, { description: 'x' }), cliSaid('claude-code', { description: 7 }), cliSaid('claude-code', { description: ' \n ' })]).toEqual([{}, {}, {}]);
  });
});
