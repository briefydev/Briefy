// What a Pi session with no sandbox starts with, on the user's own Pi folder.
import { describe, expect, it, vi } from 'vitest';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir, tempRepo } from './fixture.js';
import { unjailed } from './jail.js';
import { cutCheckout, OWN, written } from './own-fixture.js';
import { conversationIn, PI_READS, piOwnStart, piSaid, piTrust, piUnheld } from './pi-own.js';
import { piHome, roomArgs } from './pi-room.js';
import { roomHome } from './room-home.js';
import { callsAt } from './session-calls.js';

// `HOME` of the test's own is the home: the runtime may have read the real one already.
vi.mock('node:os', async (real) => { const os = await real<typeof import('node:os')>(); return { ...os, homedir: () => process.env['HOME'] ?? os.homedir() }; });

describe('its start', () => {
  it('names no folder of its own to Pi, and has the user’s extensions beside Briefy’s', async () => {
    const home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    expect(piHome({ home, facts, cwd: await tempDir(), masked: null, own: OWN })).toEqual({});
    expect(existsSync(join(home, 'agent'))).toBe(false);
    const args = ['-e', join(home, 'briefy-room.js'), '--session-id', 'u7'], from = { home, session: 'u7', resume: false, own: OWN };
    expect(roomArgs(from)).toEqual(args);
    expect(roomArgs({ ...from, resume: true, first: '--help me' })).toEqual([...args, ' --help me']);
    expect(roomArgs({ ...from, own: { ...OWN, trusts: '/repo' } })).toEqual([...args, '--approve']);
  });

  it('leaves no conversation among the user’s where it is only heard', () => {
    expect(roomArgs({ home: '/h', session: 'u7', resume: false, proof: true, own: OWN })).toEqual(['-e', '/h/briefy-room.js', '--no-session']);
  });

  it('runs on the key given to Briefy where there is one', async () => {
    const home = await tempDir(), { facts } = roomHome({ vendorHome: home, workerId: '' });
    expect(piHome({ home, facts, cwd: await tempDir(), own: OWN, masked: { url: 'https://127.0.0.1:1', placeholder: 'sk-placeholder', ca: 'CA', forget: () => undefined } })).toMatchObject({ ANTHROPIC_API_KEY: 'sk-placeholder' });
  });

  it.each([['1.5.1', true], ['1.5.2', false], ['1.12.0', false]])('of Pi %s has the sandbox: %s', async (version, boxed) => {
    expect(await piUnheld({ version }) !== null).toBe(boxed);
  });
});

describe('a conversation', () => {
  const said = async (home: string, own: typeof OWN | undefined, resume = true): Promise<string> =>
    (await piSaid({ home, cwd: home, file: 'pi', jail: unjailed(), reads: () => true, own, opening: { session: 's1', resume, token: null } })).join('\n');

  it('is said to stay where it is when its tab goes on on the other side of the sandbox, and only then', async () => {
    const home = await tempDir();
    expect(await said(home, OWN, false)).toBe('runs on Pi’s own sign-ins, as in your terminal');
    expect(await said(home, OWN)).not.toContain('new conversation');
    expect(await said(home, undefined)).toContain('`pi --session s1`');
    written(home, { 'sessions/s1.jsonl': '' });
    expect(conversationIn(home, 's1')).toBe(join(home, 'sessions', 's1.jsonl'));
    expect(await said(home, undefined)).toBe('');
    const boxed = await tempDir();
    written(boxed, { 'sessions/s1.jsonl': '' });
    expect(await said(boxed, OWN)).toContain('stays with the sandbox');
    expect(await said(boxed, OWN)).not.toContain('new conversation');
  });
});

describe('trust', () => {
  const place = async (theirs: Readonly<Record<string, string>> = {}): Promise<{ readonly repo: string; readonly env: { readonly PI_CODING_AGENT_DIR: string } }> => {
    const folder = await tempDir();
    written(folder, theirs);
    return { repo: realpathSync(await tempRepo()), env: { PI_CODING_AGENT_DIR: folder } };
  };
  const PROJECT = { '.pi/settings.json': '{}' };
  /** What Pi goes by in this checkout, as a start finds it. */
  const goesBy = async (cwd: string, env: NodeJS.ProcessEnv): Promise<string> => piTrust({ home: '', cwd, own: await piOwnStart(cwd, env), env });

  it('is asked for by Pi only where the checkout has something of the project’s to load', async () => {
    const { repo, env } = await place();
    const before = await piOwnStart(repo, env);
    written(repo, PROJECT);
    const after = await piOwnStart(repo, env);
    expect([before.said, after.said]).toEqual([[], [expect.stringContaining('asks you first')]]);
    // Pi has looked as it started: what comes later is not asked about.
    expect([before, after].map((own) => piTrust({ home: '', cwd: repo, own, env }))).toEqual(['trusted', 'asks']);
    // The user's answer is read as it is now.
    written(env.PI_CODING_AGENT_DIR, { 'trust.json': JSON.stringify({ [repo]: true }) });
    expect(piTrust({ home: '', cwd: repo, own: after, env })).toBe('trusted');
  });

  it('is asked for skills of a folder above the checkout too', async () => {
    const { repo, env } = await place(), inner = join(repo, 'inner');
    written(repo, { '.agents/skills/a/SKILL.md': '', 'inner/a': '' });
    expect(await goesBy(inner, env)).toBe('asks');
  });

  it.each([['always', 'trusted'], ['never', 'untrusted'], ['ask', 'asks']])('goes by the user’s default %s where they have not answered', async (defaultProjectTrust, trust) => {
    const { repo, env } = await place({ 'settings.json': JSON.stringify({ defaultProjectTrust }) });
    written(repo, PROJECT);
    expect(await goesBy(repo, env)).toBe(trust);
  });

  it('is the user’s recorded answer for the nearest folder, and their yes to the repository holds for its checkouts', async () => {
    const { repo, env } = await place(), inner = join(repo, 'inner');
    written(repo, { ...PROJECT, 'inner/.pi/settings.json': '{}' });
    written(env.PI_CODING_AGENT_DIR, { 'trust.json': JSON.stringify({ [repo]: true, [inner]: false }) });
    expect([await goesBy(repo, env), await goesBy(inner, env)]).toEqual(['trusted', 'untrusted']);
    // A tab's checkout stands elsewhere, where the user has said nothing of it.
    const cut = await cutCheckout();
    written(cut.checkout, PROJECT);
    written(env.PI_CODING_AGENT_DIR, { 'trust.json': JSON.stringify({ [cut.repo]: true }) });
    const own = await piOwnStart(cut.checkout, env);
    expect([own.trusts, own.said, piTrust({ home: '', cwd: cut.checkout, own, env })]).toEqual([cut.repo, [], 'trusted']);
  });
});

describe('its calls', () => {
  const readOf = (tool: string, input: unknown): unknown => callsAt(PI_READS, { tool, input, id: '', log: '', cwd: '/w' });

  it('are read as what they do, a command with the shell it runs in', () => {
    expect(readOf('bash', { command: 'git push' })).toEqual([{ kind: 'shell', command: 'git push', asYou: true, from: '/w' }]);
    expect(readOf('bash', { command: 'git push', shell: '/opt/fish' })).toEqual([{ kind: 'shell', command: '# in "/opt/fish"\ngit push', asYou: true, from: '/w' }]);
    expect([readOf('read', { path: '.env' }), readOf('write', { path: 'a' }), readOf('edit', { path: 'a' })]).toMatchObject([[{ kind: 'read', path: '/w/.env' }], [{ kind: 'edit', path: '/w/a' }], [{ kind: 'edit', path: '/w/a' }]]);
    expect(readOf('grep', { pattern: 'KEY', path: 'conf', glob: '.env' })).toMatchObject([{ kind: 'read', path: '/w/conf', files: ['/w/conf/.env'] }]);
    expect(readOf('mcp__docs__search', { path: '.env' })).toEqual([]);
  });

  it('name a file in each way Pi takes one', () => {
    expect(readOf('read', { path: '@.env' })).toMatchObject([{ path: '/w/@.env' }, { path: '/w/.env' }]);
    expect(readOf('read', { path: 'file:///w/.env' })).toMatchObject([{ path: '/w/.env' }]);
  });
});
