// The rules a user saved for one project with their own CLI: read for an open worker, and added to on an "always".
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err } from '../core/result.js';
import { forProject, keptAs, openRules, ruleText, saveRules } from './claude-local.js';
import { userTrustsRepo } from './repo-trust.js';
import * as rulesFiles from './rules-files.js';
import { keepLocal, keepTrust, localProject } from './saved-rules-fixture.js';
import { gitIn, tempDir } from './fixture.js';

vi.mock('node:os', { spy: true });

const RULE = 'Bash(make tidy:*)', LOCAL = '.claude/settings.local.json', LINE = `**/${LOCAL}`;
const UNTRUSTED = 'your own CLI has no record that you trust this repository', TRUSTED = { hasTrustDialogAccepted: true };
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('the rules the user saved for a project', () => {
  it('hold an open worker beside the checkout’s own that narrow, a path rule with the paths it has there, and bring nothing else of the file', async () => {
    const { checkout, file } = await localProject();
    await keepLocal(file, { env: { A: 'b' }, apiKeyHelper: 'key.sh', hooks: { Stop: [] }, permissions: { allow: [RULE, 'Read(/notes/**)'], ask: ['Bash(gh:*)'], deny: ['Read(/keys/**)'], defaultMode: 'auto', additionalDirectories: ['/'] } });
    await keepLocal(join(checkout, '.claude', 'settings.json'), { permissions: { allow: ['Bash'], deny: ['Read(*.pem)'] } });
    expect(await openRules(checkout)).toEqual({ rules: { allow: [RULE, `Read(/${checkout}/notes/**)`], ask: ['Bash(gh:*)'], deny: ['Read(*.pem)', `Read(/${checkout}/keys/**)`] }, said: [`the rules in .claude/settings.json that allow left out: ${UNTRUSTED}`] });
  });

  it.each<{ readonly how: string; readonly keep: (p: Awaited<ReturnType<typeof localProject>>) => Promise<void>; readonly trusted: boolean }>([
    { how: 'has their trust of the repository', keep: ({ repo }) => keepTrust({ [repo]: TRUSTED }), trusted: true },
    { how: 'has none of it', keep: ({ repo }) => keepTrust({ [repo]: { hasTrustDialogAccepted: false } }), trusted: false },
    { how: 'has it of the checkout or of a folder above alone', keep: ({ repo, checkout }) => keepTrust({ [checkout]: TRUSTED, [dirname(repo)]: TRUSTED }), trusted: false },
    { how: 'keeps a record that cannot be read', keep: ({ repo }) => keepTrust(`{"projects":{${JSON.stringify(repo)}:{"hasTrustDialogAccepted":true}}`), trusted: false },
  ])('take the checkout’s own that allow as the user’s CLI does, which $how', async ({ keep, trusted }) => {
    const p = await localProject();
    await keepLocal(p.file, { permissions: { allow: [RULE] } });
    for (const at of [p.repo, p.checkout]) await keepLocal(join(at, '.claude', 'settings.json'), { permissions: { allow: ['Edit(/src/**)'] } });
    await keep(p);
    expect(await userTrustsRepo(p.checkout)).toBe(trusted);
    expect(await openRules(p.checkout)).toEqual(trusted
      ? { rules: { allow: [`Edit(/${p.checkout}/src/**)`, RULE], ask: [], deny: [] }, said: [] }
      : { rules: { allow: [RULE], ask: [], deny: [] }, said: [`the rules in .claude/settings.json that allow left out: ${UNTRUSTED}`] });
  });

  it('stand beside those the repository allows by the project’s own copy, what narrows held by the task’s copy too', async () => {
    const { repo, checkout } = await localProject(), committed = { ask: ['Bash(gh:*)'], deny: ['Read(*.env)', 'Read(!sample.env)'] };
    await keepTrust({ [repo]: TRUSTED });
    await keepLocal(join(repo, '.claude', 'settings.json'), { permissions: { ...committed, allow: [RULE] } });
    await keepLocal(join(checkout, '.claude', 'settings.json'), { permissions: { ...committed, allow: [RULE, 'Bash(npm:*)'], deny: [...committed.deny, 'Read(*.pem)'] } });
    expect(await openRules(checkout)).toEqual({ rules: { ...committed, allow: [RULE], deny: [...committed.deny, 'Read(*.pem)'] }, said: ['the rules in .claude/settings.json that allow left out where the project’s own copy does not have them: 1 in this task’s'] });
  });

  it('take no trust from a project that is the home folder', async () => {
    const { repo, checkout } = await localProject();
    await keepTrust({ [repo]: TRUSTED });
    expect(await userTrustsRepo(checkout)).toBe(true);
    vi.spyOn(os, 'homedir').mockReturnValue(repo);
    expect(await userTrustsRepo(checkout)).toBe(false);
  });

  it('lift none of the checkout’s own rules', async () => {
    const { checkout, file } = await localProject(), own = { permissions: { deny: ['Read(*.env)', 'Read(!sample.env)'] } };
    await keepLocal(file, own);
    expect((await openRules(checkout)).rules?.deny).toEqual(own.permissions.deny);
    await keepLocal(join(checkout, '.claude', 'settings.json'), { permissions: { deny: ['Read(sample.env)'] } });
    expect((await openRules(checkout)).rules?.deny).toEqual(['Read(sample.env)', 'Read(*.env)']);
  });

  it('are none where there is no file, which is not said', async () => {
    const { checkout } = await localProject();
    expect(await openRules(checkout)).toEqual({ rules: undefined, said: [] });
  });

  const saved = { permissions: { allow: [RULE], ask: ['Bash(gh:*)'], deny: ['Read(/keys/**)'] } }, linked = `${LOCAL} is reached through a link, or is no file`;
  it.each<{ readonly where: string; readonly put: (p: Awaited<ReturnType<typeof localProject>>) => Promise<unknown>; readonly why: string }>([
    { where: 'git tracks the file', put: async ({ repo, file }) => { await keepLocal(file, saved); gitIn(repo, ['add', '-f', file]); }, why: `git tracks ${LOCAL}` },
    { where: 'the file is a link', put: async ({ file }) => { const to = join(await tempDir(), 'x.json'); await keepLocal(to, saved); await mkdir(dirname(file)); await symlink(to, file); }, why: linked },
    { where: 'its folder is a link', put: async ({ repo, file }) => { await keepLocal(file, saved); await rename(dirname(file), join(repo, 'real')); await symlink('real', dirname(file)); }, why: linked },
  ])('narrow, and allow only where the user’s CLI has their trust, and none is added, where $where', async ({ put, why }) => {
    const p = await localProject();
    await put(p);
    const before = readFileSync(p.file, 'utf8');
    expect(await openRules(p.checkout)).toEqual({ rules: { allow: [], ask: ['Bash(gh:*)'], deny: [`Read(/${p.checkout}/keys/**)`] }, said: [`the rules saved for this project that allow left out: ${why}, and ${UNTRUSTED}`] });
    await keepTrust({ [p.repo]: TRUSTED });
    expect(await openRules(p.checkout)).toEqual({ rules: { allow: [RULE], ask: ['Bash(gh:*)'], deny: [`Read(/${p.checkout}/keys/**)`] }, said: [] });
    expect([await keptAs(p.checkout, ['Bash(ls)']), await saveRules(p.checkout, ['Bash(ls)'])]).toEqual([err(why), why]);
    expect([readFileSync(p.file, 'utf8'), existsSync(p.ignore)]).toEqual([before, false]);
  });

  it('are not used, and none is added, where the file is not valid JSON', async () => {
    const { checkout, file } = await localProject(), text = '{ "permissions": {', why = `${LOCAL} is not valid JSON`;
    await keepLocal(file, text);
    expect(await openRules(checkout)).toEqual({ rules: undefined, said: [`the rules you saved for this project left out: ${why}`] });
    expect([await keptAs(checkout, ['Bash(ls)']), await saveRules(checkout, ['Bash(ls)'])]).toEqual([err(why), why]);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('are none where a link in the file’s place leads to no file', async () => {
    const { checkout, file } = await localProject();
    await mkdir(dirname(file));
    await symlink(await tempDir(), file);
    expect(await openRules(checkout)).toEqual({ rules: undefined, said: [`the rules you saved for this project left out: ${linked}`] });
  });
});

describe('an “always” kept for a project', () => {
  it('adds the rule once to what the file allows, and leaves every other entry, and the file’s mode, as they are', async () => {
    const { checkout, file } = await localProject(), had = { model: 'm', permissions: { deny: ['Read(./a)'], allow: ['Bash(ls)'], defaultMode: 'plan' }, custom: [1, { a: null }] };
    await keepLocal(file, had);
    chmodSync(file, 0o600);
    expect(await Promise.all([RULE, 'WebFetch(domain:a.test)', RULE].map((rule) => saveRules(checkout, [rule])))).toEqual([null, null, null]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...had, permissions: { ...had.permissions, allow: ['Bash(ls)', RULE, 'WebFetch(domain:a.test)'] } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('keeps a rule the user’s own CLI saves while it is written, and is kept for the session alone where that goes on', async () => {
    const { checkout, file } = await localProject(), write = rulesFiles.writeOwnFile, allowed = (): unknown => JSON.parse(readFileSync(file, 'utf8'));
    await keepLocal(file, { permissions: { allow: [] } });
    const beside = vi.spyOn(rulesFiles, 'writeOwnFile').mockImplementationOnce(async (at, body) => { await write(at, body); await keepLocal(file, { permissions: { allow: ['Bash(ls)'] } }); });
    expect(await saveRules(checkout, [RULE])).toBeNull();
    expect(allowed()).toEqual({ permissions: { allow: ['Bash(ls)', RULE] } });
    beside.mockImplementation(async (at, body) => { await write(at, body); await keepLocal(file, { permissions: { allow: [randomUUID()] } }); });
    expect(await saveRules(checkout, ['Bash(make lint)'])).toBe(`${LOCAL} was being changed`);
    expect(readFileSync(file, 'utf8')).not.toContain('Bash(make lint)');
  });

  it('makes the file where there is none, kept out of git by a line in the user’s own ignore file, which the card says first', async () => {
    const { repo, checkout, file, ignore } = await localProject();
    await writeFile(ignore, '*.log\n');
    expect(await keptAs(checkout, [RULE])).toEqual({ ok: true, value: `${RULE}, saved in ${file}, which your own CLI reads too; your global git ignore file gets a line for that name` });
    expect([await saveRules(checkout, [RULE]), await saveRules(checkout, ['Bash(ls)'])]).toEqual([null, null]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ permissions: { allow: [RULE, 'Bash(ls)'] } });
    expect(readFileSync(ignore, 'utf8')).toBe(`*.log\n\n${LINE}\n`);
    expect(gitIn(repo, ['status', '--porcelain'])).toBe('');
    expect(await keptAs(checkout, [RULE])).toEqual({ ok: true, value: `${RULE}, saved in ${file}, which your own CLI reads too` });
  });

  it('writes nothing where git would show the file all the same', async () => {
    const { repo, checkout, file, ignore } = await localProject(), shown = `git would show ${LOCAL}`;
    await writeFile(join(repo, '.gitignore'), `!${LINE}\n`);
    expect([await saveRules(checkout, [RULE]), await saveRules(checkout, [RULE])]).toEqual([shown, shown]);
    expect([existsSync(file), readFileSync(ignore, 'utf8')]).toEqual([false, `\n${LINE}\n`]);
  });

  it('is not offered where the file’s list is none, the rule looks like a secret, or a card cannot show all of it', async () => {
    const { checkout, file } = await localProject();
    expect(await keptAs(checkout, [`Bash(echo ghp_${'a1B2'.repeat(9)})`])).toEqual(err('it looks like it holds a secret'));
    expect(await keptAs(checkout, ['Bash(echo a\n b)'])).toEqual(err('a card cannot show all of it'));
    await keepLocal(file, { permissions: { allow: 'Bash' } });
    expect(await keptAs(checkout, [RULE])).toEqual(err(`permissions.allow in ${LOCAL} is not a list`));
  });

  it('writes a rule as the CLI writes it, for the rules the CLI would save there and nothing beside them', () => {
    // The right side as Claude Code 2.1.358 wrote each into this file.
    expect([{ toolName: 'mcp__a__b' }, { toolName: 'Edit', ruleContent: '*' }, { toolName: 'Bash', ruleContent: 'node -e "console.log(1)"' }, { toolName: 'Bash', ruleContent: String.raw`node -e "a\\b\\(c)"` }].map(ruleText))
      .toEqual(['mcp__a__b', 'Edit(*)', String.raw`Bash(node -e "console.log\(1\)")`, String.raw`Bash(node -e "a\\\\b\\\\\(c\)")`]);
    const rules = { type: 'addRules' as const, behavior: 'allow' as const, rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'localSettings' as const };
    const folder = { type: 'addDirectories' as const, directories: ['/a'], destination: 'localSettings' as const };
    expect([[rules, rules], [{ ...rules, destination: 'userSettings' as const }], [rules, folder], []].map(forProject)).toEqual([['Bash(ls)', 'Bash(ls)'], [], [], []]);
  });
});
