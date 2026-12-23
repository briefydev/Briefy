import { describe, expect, it } from 'vitest';
import { cliCommands, commandsListed } from './cli-commands.js';
import { helpText } from './commands.js';

const LISTED = { commands: [
  { name: 'hello', description: 'say hello', argumentHint: '<name>' },
  { name: 'code-review', aliases: ['review'], description: `read the diff ${'and more '.repeat(20)}`, argumentHint: '', builtin: true },
  { name: 'clear', aliases: ['new', 'reset'], description: 'start again', argumentHint: '' },
  { name: 'permissions', aliases: ['allowed-tools'], description: 'change what may run', argumentHint: '' }, { name: 'logout', description: 'sign out', argumentHint: '' },
  { name: 'init', description: 'write the notes', argumentHint: '' }, { name: 'commit', description: 'your own commit', argumentHint: '' }, { name: 'model', description: 'change the model', argumentHint: '<model>' },
  { name: '__plumbing', description: 'not for people', argumentHint: '' },
] };
const HERE = { kind: 'chat', door: 'here' };
const slashes = cliCommands(() => ({ cli: 'Your CLI', commands: () => Promise.resolve(commandsListed(LISTED)) }));

describe('a command of the chat’s own CLI', () => {
  it.each([
    ['one of yours', '/hello sam', true], ['one of the CLI’s', '/code-review', true],
    ['a name Briefy has', '/review', false], ['what empties the conversation', '/clear now', false], ['another name for that', '/new', false],
    ['what changes the CLI’s guards', '/permissions', false], ['another name for that', '/allowed-tools', false], ['what changes its sign-in', '/logout', false],
    ['a name the CLI does not list', '/hell', false], ['a name inside the line', 'run /hello', false], ['a path', '/hello/sam', false],
  ])('is %s: %s is %s', async (_, line, runs) => { expect(await slashes.line(line, HERE)).toBe(runs ? line : null); });

  it.each([
    ['a name both have', '/cli init now', '/init now'], ['another name for one', '/cli review 7', '/review 7'], ['a name Briefy had', '/cli commit', '/commit'], ['one only the CLI has', '/cli hello sam', '/hello sam'],
    ['the conversation', '/cli clear', null], ['another name for that', '/cli new', null], ['the chat’s model', '/cli model x', null], ['the CLI’s guards', '/cli permissions', null], ['its sign-in', '/cli logout', null],
    ['a name the CLI does not list', '/cli nothing', null], ['no name', '/cli ', null],
  ])('is typed after /cli for %s: %s', async (_, line, sent) => { expect(await slashes.line(line, HERE)).toBe(sent); });

  it('runs only for a line typed here by the person', async () => {
    expect(await Promise.all([{ ...HERE, door: 'remote' }, { ...HERE, from: 'a script' }, { ...HERE, kind: 'event' }].map((by) => slashes.line('/hello', by)))).toEqual([null, null, null]);
  });

  it('is listed under the CLI’s name, without Briefy’s names and the CLI’s plumbing', async () => {
    expect((await slashes.help('all')).split('\n\n').at(-1)).toBe(`Commands of Your CLI, which the chat passes to it as you type them (long descriptions are cut at …):\n/hello <name> — say hello\n/code-review — read the diff ${'and more '.repeat(8)}and…\n/cli init — write the notes\n/cli commit — your own commit`);
  });

  it('has a row each in the menu, and its whole description by its name', async () => {
    expect((await slashes.menu())[0]).toEqual({ value: '/hello', label: '/hello <name>', description: '(Your CLI) say hello' });
    expect((await slashes.menu()).map((c) => c.value)).toEqual(['/hello', '/code-review', '/cli init', '/cli commit']);
    expect(await slashes.help('/cli init')).toContain('/cli init — write the notes');
    expect(await slashes.help('/init')).toBe(helpText('/init'));
    expect(await slashes.help('/code-review')).toContain('and more '.repeat(20));
    expect(await slashes.help('/review')).toBe(helpText('/review'));
    expect(await slashes.help('nothing')).toBe(helpText('nothing'));
  });

  it('is none where the CLI lists none, says it another way or does not start', async () => {
    const other = [undefined, () => Promise.resolve(commandsListed({ commands: 'hello' })), () => Promise.reject(new Error('no start'))].map((commands) => cliCommands(() => ({ cli: 'Your CLI', commands })));
    expect(await Promise.all(other.flatMap((o) => [o.line('/hello', HERE), o.menu()]))).toEqual([null, [], null, [], null, []]);
    expect(await other[0]?.help('all')).toBe(helpText('all'));
  });
});
