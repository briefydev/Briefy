import { describe, expect, it } from 'vitest';
import { cliCommands, commandsListed } from './cli-commands.js';

const LISTED = { commands: [
  { name: 'hello', description: 'say hello', argumentHint: '<name>' },
  { name: 'code-review', aliases: ['review'], description: `read the diff ${'and more '.repeat(20)}`, argumentHint: '', builtin: true },
  { name: 'clear', aliases: ['new', 'reset'], description: 'start again', argumentHint: '' },
  { name: 'permissions', aliases: ['allowed-tools'], description: 'change what may run', argumentHint: '' }, { name: 'logout', description: 'sign out', argumentHint: '' },
  { name: '__plumbing', description: 'not for people', argumentHint: '' },
] };
const HERE = { kind: 'chat', door: 'here' };
const slashes = cliCommands(() => () => Promise.resolve(commandsListed(LISTED)));

describe('a command of the chat’s own CLI', () => {
  it.each([
    ['one of yours', '/hello sam', true], ['one of the CLI’s', '/code-review', true],
    ['a name Briefy has', '/review', false], ['what empties the conversation', '/clear now', false], ['another name for that', '/new', false],
    ['what changes the CLI’s guards', '/permissions', false], ['another name for that', '/allowed-tools', false], ['what changes its sign-in', '/logout', false],
    ['a name the CLI does not list', '/hell', false], ['a name inside the line', 'run /hello', false], ['a path', '/hello/sam', false],
  ])('is %s: %s is %s', async (_, line, runs) => { expect(await slashes.runs(line, HERE)).toBe(runs); });

  it('runs only for a line typed here by the person', async () => {
    expect(await Promise.all([{ ...HERE, door: 'remote' }, { ...HERE, from: 'a script' }, { ...HERE, kind: 'event' }].map((by) => slashes.runs('/hello', by)))).toEqual([false, false, false]);
  });

  it('is listed under the CLI’s name, without Briefy’s names and the CLI’s plumbing', async () => {
    expect(await slashes.help('Your CLI')).toBe(`Commands of Your CLI, which the chat passes to it as you type them (long descriptions are cut at …):\n/hello <name> — say hello\n/code-review — read the diff ${'and more '.repeat(8)}and…`);
  });

  it('is none where the CLI lists none, says it another way or does not start', async () => {
    const other = [undefined, () => Promise.resolve(commandsListed({ commands: 'hello' })), () => Promise.reject(new Error('no start'))].map((read) => cliCommands(() => read));
    expect(await Promise.all(other.flatMap((o) => [o.runs('/hello', HERE), o.help('x')]))).toEqual([false, '', false, '', false, '']);
  });
});
