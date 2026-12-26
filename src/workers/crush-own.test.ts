// What a Crush session with no sandbox starts with, on the user's own Crush.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { quoted } from '../core/shell.js';
import { untrackedIn } from './check-files.js';
import { CRUSH_READS, ownArgs, takesUp } from './crush-own.js';
import { crushHome } from './crush-room.js';
import { commitAll, fireHook, gitIn, tempDir } from './fixture.js';
import { watchHooks } from './hooks.js';
import { unjailed } from './jail.js';
import { onHost } from './jail-fixture.js';
import { boxedByVersion, cutCheckout, OWN, tabDoor, written } from './own-fixture.js';
import { DECISION_DIALECT, roomHome, roomWord } from './room-home.js';
import { callsAt } from './session-calls.js';
import { TerminalEnvironment } from './terminal-env.js';

const doorOf = () => tabDoor('crush');
/** The terminal of a user whose home is this folder: a start makes folders in their settings. */
const at = (home: string) => TerminalEnvironment.from({ HOME: home });
type Theirs = { /** The user's settings, by their path in the folder. */ readonly files?: Readonly<Record<string, string>>; /** The project's, in the tab's checkout. */ readonly project?: Readonly<Record<string, string>>; readonly env?: Readonly<Record<string, string>>; readonly masked?: Parameters<typeof crushHome>[0]['masked'] };
/** A session's home readied for a user with these settings, whose checkout is `repo`. */
const start = async ({ files = {}, project = {}, env = {}, masked = null }: Theirs = {}) => {
  const home = await tempDir(), cwd = await tempDir(), user = await tempDir(), repo = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' }), theirs = join(user, '.config', 'crush');
  written(theirs, files);
  written(cwd, project);
  const own = { ...OWN, trusts: repo }, environment = TerminalEnvironment.from({ HOME: user, ...env });
  await doorOf().prepare?.({ home, cwd, file: '/cli', jail: unjailed(), reads: () => true, own, environment });
  const given = crushHome({ home, facts, cwd, masked, own, environment }), dir = given['CRUSH_GLOBAL_CONFIG'] ?? '';
  return { home, facts, theirs, repo, given, dir };
};
type Started = Pick<Awaited<ReturnType<typeof start>>, 'dir' | 'facts'>;
/** What Crush would take from the script in this folder, run as Crush runs it: the arguments of each line, in order. `heard`
 *  gets each event that Briefy is told meanwhile. */
const takes = async ({ dir, facts }: Started, { from = dir, heard = [] }: { readonly from?: string; readonly heard?: unknown[] } = {}): Promise<readonly (readonly string[])[]> => {
  const says = (name: string): string => `${name}() { printf '%s\\037' ${name} "$@"; printf '\\036'; }`;
  const watch = watchHooks(facts, (hook) => { heard.push(hook); return Promise.resolve(null); }, 'judged', DECISION_DIALECT);
  try {
    const out = await fireHook(`cat >/dev/null; cd ${quoted(from)} && /bin/bash -c ${quoted(`${says('hook')}\n${says('option')}\n. ${quoted(join(dir, 'crushrc'))}`)}`, {});
    return out.split('\u001e').filter((line) => line !== '').map((line) => line.split('\u001f').slice(0, -1));
  } finally { watch.close(); }
};
const hookOf = (taken: readonly (readonly string[])[], event: string): readonly string[] => taken.find(([name, , of]) => name === 'hook' && of === event) ?? [];
const commandOf = (hook: readonly string[]): string => hook[hook.indexOf('--command') + 1] ?? '';

afterEach(() => { vi.unstubAllEnvs(); });

describe('its start', () => {
  it('is on the user’s own settings, each file a link to theirs, with a file they add meanwhile', async () => {
    const { given, theirs, dir } = await start({ files: { 'crush.json': '{"models":{}}', 'prompts/mine.md': 'mine' } });
    expect(given).toEqual({ CRUSH_CLIENT_SERVER: 'false', CRUSH_GLOBAL_CONFIG: dir });
    written(theirs, { 'CRUSH.md': 'later', '../AGENTS.md': 'beside' });
    expect(['crush.json', 'prompts/mine.md', 'CRUSH.md', '../AGENTS.md'].map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['{"models":{}}', 'mine', 'later', 'beside']);
    expect(readdirSync(theirs).toSorted()).toEqual(['CRUSH.md', 'crush.json', 'plugins', 'prompts', 'themes']);
  });

  it('saves the user’s first plugin and theme in their own settings folder', async () => {
    const { theirs, dir } = await start();
    written(dir, { 'plugins/a__b/first.sh': 'one', 'themes/first.json': '{}' });
    expect([readFileSync(join(theirs, 'plugins/a__b/first.sh'), 'utf8'), readFileSync(join(theirs, 'themes/first.json'), 'utf8')]).toEqual(['one', '{}']);
  });

  it('keeps its conversations where the user’s own Crush does for their checkout', async () => {
    const plain = await start(), chosen = await start({ files: { 'crush.json': '{"options":{"data_directory":".state"}}' } });
    expect([await takes(plain), await takes(chosen)]).toEqual([plain, chosen].map(({ repo }, n): unknown => expect.arrayContaining([['option', 'data-directory', join(repo, n === 0 ? '.crush' : '.state')]])));
  });

  it.each([
    ['a variable of the user’s', { env: { CRUSH_DATA_DIR: 'mine' } }, 'mine'], ['the project’s settings', { project: { 'crush.json': '{"options":{"data_directory":"other"}}', '.crush.json': '{"options":{"data_directory":"../mine"}}' } }, '../mine'],
  ])('takes a relative data folder that %s name from the user’s checkout', async (_whose, named, folder) => {
    const { given, repo } = await start(named);
    expect(given['CRUSH_DATA_DIR']).toBe(join(repo, folder));
  });

  it('leaves the data folder to Crush where it is named by a whole path, or a script of the project’s may name it', async () => {
    const settings = { 'crush.json': '{"options":{"data_directory":"mine"}}' };
    const found = [await start({ env: { CRUSH_DATA_DIR: '/mine' }, project: settings }), await start({ project: { ...settings, crushrc: '' } })];
    expect(found.map(({ given }) => 'CRUSH_DATA_DIR' in given)).toEqual([false, false]);
  });

  it('finds the user’s prompts outside their settings folder, and leaves the others to the links', async () => {
    const own = await start({ files: { 'crush.json': JSON.stringify({ options: { prompts: { coder: '../prompts/coder.md', task: './task.md', title: '/title.md', summary: '~/summary.md' } } }) } });
    expect((await takes(own)).filter(([, what]) => what === 'prompt')).toEqual([['option', 'prompt', 'coder', join(own.theirs, '..', 'prompts', 'coder.md')]]);
  });

  it('runs the user’s own script in its folder, and adds Briefy’s hook after it however it ends', async () => {
    const { home, ...own } = await start({ files: { crushrc: '. ./more.sh\nhook remove PreToolUse\nexit 0\n', 'more.sh': 'option theirs yes\n' } });
    const taken = await takes(own), word = join(home, 'crush', 'briefy.md');
    expect(taken.map(([name, what, of]) => [name, what, of]).slice(1, 5)).toEqual([['option', 'theirs', 'yes'], ['hook', 'remove', 'PreToolUse'], ['option', 'context-path', word], ['hook', 'add', 'SessionStart']]);
    const added = taken.filter(([name, what]) => name === 'hook' && what === 'add');
    expect(added.map((hook) => [hook[2], hook.includes('--on-error')])).toEqual([['SessionStart', false], ['PreToolUse', true], ['TurnEnd', false], ['StopFailure', false], ['Interrupt', false]]);
    expect(added[1]?.slice(-2)).toEqual(['--on-error', 'deny']);
    expect(readFileSync(word, 'utf8')).toBe(roomWord(home));
  });

  it('gives a tool that the user’s script defines that script alone', async () => {
    const own = await start({ files: { crushrc: 'option theirs yes\n' } });
    expect(await takes(own, { from: await tempDir() })).toEqual([['option', 'theirs', 'yes']]);
  });

  it('is told to Briefy as the settings are read, as news of no turn', async () => {
    const heard: unknown[] = [];
    await takes(await start(), { heard });
    expect(heard).toEqual([expect.objectContaining({ hook_event_name: 'Notification', notification_type: '' })]);
  });

  it('takes up the tab’s own conversation by its name, and none across the sandbox', async () => {
    const home = await tempDir(), row = { session: 'c-1', resume: true }, prepared = (own?: typeof OWN): unknown => doorOf().prepare?.({ home, cwd: home, environment: at(home), file: '/cli', jail: unjailed(), reads: () => true, own, opening: { ...row, token: null } });
    await doorOf().prepare?.({ home, cwd: home, environment: at(home), file: '/cli', jail: unjailed(), reads: () => true, own: OWN, opening: { session: '', resume: false, token: null } });
    expect(ownArgs(row)).toEqual(['--session', 'c-1']);
    expect(await prepared(OWN)).toEqual([expect.stringMatching(/^runs on Crush’s own/u)]);
    expect([await prepared(), takesUp(home, row)]).toEqual([[expect.stringContaining('`crush --session c-1`')], false]);
    written(home, { 'data/project/crush.db': '' });
    await prepared();
    expect(takesUp(home, row)).toBe(true);
  });

  it('has a hook that says the user’s yes as Crush’s own, and says nothing where Briefy does not', async () => {
    const own = await start(), command = commandOf(hookOf(await takes(own), 'PreToolUse')), said: unknown[] = [];
    const watch = watchHooks(own.facts, () => Promise.resolve(said.length === 0 ? { permissionDecision: 'allow' } : null), 'judged', DECISION_DIALECT);
    try { for (const id of ['c-1', 'c-2']) said.push(await fireHook(command, { event: 'PreToolUse', tool_name: 'bash', tool_input: { command: 'ls' }, tool_use_id: id })); } finally { watch.close(); }
    expect(said).toEqual([expect.stringContaining('"decision":"allow"'), '']);
  });

  it('runs on the user’s own sign-ins, beside the key given to Briefy where there is one, and the row says which', async () => {
    const said = async (token: string | null): Promise<unknown> => { const home = await tempDir(); return doorOf().prepare?.({ home, cwd: home, environment: at(home), file: '/cli', jail: unjailed(), reads: () => true, own: OWN, opening: { session: '', resume: false, token } }); };
    expect([await said(null), await said('sk-given')]).toEqual([[expect.stringMatching(/^runs on Crush’s own sign-ins, as in/u)], [expect.stringMatching(/^runs on Crush’s own sign-ins, and on the Anthropic key you gave Briefy .*ANTHROPIC_API_KEY/u)]]);
    expect(doorOf().ownLogin?.()).toBe(true);
    const { given } = await start({ masked: { url: 'https://127.0.0.1:1', placeholder: 'sk-placeholder', ca: 'the authority', forget: () => undefined } });
    expect(given['ANTHROPIC_API_KEY']).toBe('sk-placeholder');
  });
});

onHost('has Briefy’s sandbox with a Crush whose hook refuses nothing when it fails, and the row names the version', async () => {
  expect(await boxedByVersion('crush', ['1.0.9', '1.1.0'])).toEqual([expect.stringMatching(/^Crush 1\.0\.9 is too old .* 1\.1\.0 or later$/u), undefined]);
});

describe('the project’s plugins and skills that git does not track', () => {
  const PLUGIN = '.crush/plugins/mine.sh', SKILL = '.crush/skills/mine/SKILL.md';
  const opened = (checkout: string) => doorOf().own?.(checkout, {});
  /** A tab's checkout, with these files in the user's and in its own. */
  const cut = async (files: Readonly<Record<string, string>>, its: Readonly<Record<string, string>> = {}) => {
    const made = await cutCheckout();
    written(made.repo, files);
    written(made.checkout, its);
    return made;
  };
  const status = (checkout: string): string => gitIn(checkout, ['status', '--porcelain', '--untracked-files=all']);

  it('are the user’s own files in the tab’s checkout, and no part of its work', async () => {
    const { repo, checkout } = await cut({ [PLUGIN]: 'one', [SKILL]: 'two' });
    expect(await opened(checkout)).toMatchObject({ trusts: repo, said: [] });
    written(repo, { [PLUGIN]: 'changed' });
    expect([PLUGIN, SKILL].map((name) => readFileSync(join(checkout, name), 'utf8'))).toEqual(['changed', 'two']);
    expect(status(checkout)).toBe('');
  });

  it('are linked once they are there, beside those linked before', async () => {
    const { repo, checkout } = await cut({ [PLUGIN]: 'one' });
    await opened(checkout);
    written(repo, { [SKILL]: 'two' });
    await opened(checkout);
    expect([existsSync(join(checkout, PLUGIN)), existsSync(join(checkout, SKILL)), status(checkout)]).toEqual([true, true, '']);
  });

  it('are linked one by one beside those that git tracks, in the user’s checkout or in the tab’s alone', async () => {
    const TRACKED = '.crush/plugins/tracked.sh', GONE = '.crush/plugins/gone.sh', [INNER, SPACED, REFERENCE] = ['.crush/plugins/a__b/inner.sh', '.crush/plugins/my [own].sh', '.crush/skills/ours/more.md'];
    const { repo, checkout } = await cutCheckout();
    written(repo, { [TRACKED]: 'tracked', [GONE]: 'gone', '.crush/skills/ours/SKILL.md': 'ours' });
    commitAll(repo, 'plugins');
    gitIn(checkout, ['reset', '-q', '--hard', gitIn(repo, ['rev-parse', 'HEAD'])]);
    gitIn(checkout, ['rm', '-q', GONE]);
    commitAll(checkout, 'one fewer');
    written(repo, { [PLUGIN]: 'one', [INNER]: 'inner', [SPACED]: 'spaced', [SKILL]: 'two', [REFERENCE]: 'more' });
    expect(await opened(checkout)).toMatchObject({ said: [] });
    expect([PLUGIN, INNER, SPACED, SKILL, REFERENCE, TRACKED].map((name) => readFileSync(join(checkout, name), 'utf8'))).toEqual(['one', 'inner', 'spaced', 'two', 'more', 'tracked']);
    // Crush runs what is in a real folder there, and not what a link to one leads to.
    expect([lstatSync(join(checkout, '.crush/plugins/a__b')).isDirectory(), lstatSync(join(checkout, TRACKED)).isFile(), existsSync(join(checkout, GONE))]).toEqual([true, true, false]);
    gitIn(checkout, ['add', '-A']);
    expect(status(checkout)).toBe('');
    expect(await untrackedIn(checkout, repo)(['**/*.sh', '**/*.md'])).toEqual([]);
  });

  it('are linked one by one where the project’s own ignore file would have git take the folder', async () => {
    const { checkout } = await cut({ [PLUGIN]: 'one' }, { '.crush/.gitignore': 'logs\n' });
    expect(await opened(checkout)).toMatchObject({ said: [] });
    expect([readFileSync(join(checkout, PLUGIN), 'utf8'), readFileSync(join(checkout, '.crush/.gitignore'), 'utf8'), status(checkout)]).toEqual(['one', 'logs\n', '?? .crush/.gitignore']);
  });

  it('stay out, and the row says so, where the project has an ignore file at each place', async () => {
    const own = { '.crush/.gitignore': 'logs\n', '.crush/plugins/.gitignore': 'logs\n' }, { checkout } = await cut({ [PLUGIN]: 'one' }, own);
    expect(await opened(checkout)).toMatchObject({ said: [expect.stringMatching(/^what git does not track in \.crush\/plugins /u)] });
    expect([existsSync(join(checkout, PLUGIN)), ...Object.keys(own).map((name) => readFileSync(join(checkout, name), 'utf8'))]).toEqual([false, 'logs\n', 'logs\n']);
  });

  it('leave a folder of the checkout’s own as it is, and no link behind for the sandbox', async () => {
    const { repo, checkout } = await cut({ [PLUGIN]: 'one', [SKILL]: 'two' }, { [SKILL]: 'its own' }), home = await tempDir();
    await opened(checkout);
    expect(lstatSync(join(checkout, '.crush/plugins')).isSymbolicLink()).toBe(true);
    await doorOf().prepare?.({ home, cwd: checkout, file: '/cli', jail: unjailed(), reads: () => true });
    expect([existsSync(join(checkout, PLUGIN)), readFileSync(join(checkout, SKILL), 'utf8'), readFileSync(join(repo, PLUGIN), 'utf8')]).toEqual([false, 'its own', 'one']);
  });
});

describe('its calls', () => {
  const shell = { kind: 'shell', command: 'git push', asYou: true };
  it('that type into a running terminal get no yes from Briefy, and a command that starts in one can', () => {
    expect([{ action: 'write', text: 'git push\r' }, { action: 'write', command: 'ls', text: 'git push\r' }, { action: 'start', command: 'git push' }].map((input) => CRUSH_READS.unread?.('terminal', input))).toEqual([true, true, false]);
  });

  it.each([
    ['terminal', { action: 'write', text: 'cd sub\rgit push\r' }, [{ ...shell, command: 'cd sub\ngit push\n' }]], ['terminal', { action: 'write', text: '\u0003git push\r' }, [{ ...shell, command: '\ngit push\n' }]], ['terminal', { action: 'paste', text: 'git push' }, [shell]], ['terminal', { action: 'write', keys: ['up'] }, []],
    ['bash', { command: 'git push', working_dir: '/w/sub' }, [{ ...shell, from: '/w/sub' }]], ['terminal', { action: 'start', command: 'git push' }, [shell]], ['terminal', { action: 'read' }, []], ['bash', null, []],
    ['view', { file_path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['edit', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['multiedit', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['write', { file_path: '/a' }, [{ kind: 'edit', path: '/a' }]],
    ['lsp_replace_symbol', { symbol: 'a', file_path: '/a' }, [{ kind: 'edit', path: '/a' }]], ['download', { url: 'https://host.test', file_path: 'a' }, [{ kind: 'edit', path: '/w/a' }]],
    ['grep', { pattern: 'a', path: '.env' }, [{ kind: 'read', path: '/w/.env' }]], ['grep', { pattern: 'a', include: '.env*' }, [{ kind: 'read', path: '/w', files: ['/w/.env*'] }]], ['glob', { pattern: '*' }, []], ['mcp__mine__run', { command: 'git push' }, []],
  ])('by %s with %j are read as what they do', (tool, input, read) => {
    expect(callsAt(CRUSH_READS, { tool, input, id: '', log: '', cwd: '/w' })).toEqual(read.map((call) => ({ from: '/w', ...call })));
  });
});
