// A terminal's environment is held for the work typed there, and none of its values is seen by anything that prints it.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { CLAUDE_NAMES } from './claude-terminal.js';
import { onHost } from './jail-fixture.js';
import { CODEX_NAMES } from './openai-plan.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';
import { apartSaid, givenBack, openFirst, TerminalEnvironment, terminalEnv } from './terminal-env.js';

const VALUE = 'a-value-nobody-prints', SENT = { DEPLOY_TOKEN: VALUE, EMPTY: '', PATH: '/usr/bin:/bin' };

describe('the environment of a terminal', () => {
  it('gives every variable it was sent, an empty one too, and is changed by nobody who read it', () => {
    const held = TerminalEnvironment.from(SENT), read = held?.variables();
    expect(read).toEqual(SENT);
    Object.assign(read ?? {}, { PATH: '/elsewhere' });
    expect(held?.variables()).toEqual(SENT);
  });

  it('shows no variable where it is printed, copied or made into JSON', () => {
    const held = TerminalEnvironment.from(SENT);
    if (held === undefined) throw new Error('nothing was held');
    const shown = [JSON.stringify({ held }), JSON.stringify(Object.assign({}, held)), JSON.stringify(structuredClone(held)), inspect({ held }, { showHidden: true, depth: 9 })];
    expect(shown.filter((text) => text.includes(VALUE) || text.includes('DEPLOY_TOKEN'))).toEqual([]);
    expect(Reflect.ownKeys(held)).toEqual([]);
  });

  it('shows no variable to the runtime’s own console and inspector', () => {
    const script = `import(${JSON.stringify(join(import.meta.dirname, 'terminal-env.ts'))}).then(({ TerminalEnvironment }) => {
      const held = TerminalEnvironment.from(${JSON.stringify(SENT)});
      console.log(held, { held }, [held]);
      console.log(Bun.inspect({ held }, { depth: 9 }));
      console.log('variables held: ' + Object.keys(held.variables()).length);
    })`;
    const shown = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    expect(shown).toContain('variables held: 3');
    expect([VALUE, 'DEPLOY_TOKEN'].filter((text) => shown.includes(text))).toEqual([]);
  });

  it.each([
    ['no object', 'PATH=/bin'], ['nothing', undefined], ['a value that is no text', { PATH: 1 }], ['a variable with no name', { '': 'x' }],
    ['a name that holds an equals sign', { 'A=B': 'x' }], ['a name that holds a NUL', { 'A\0B': 'x' }], ['a value that holds a NUL', { A: 'x\0y' }],
  ])('is not taken from %s', (_what, sent) => {
    expect(TerminalEnvironment.from(sent)).toBeUndefined();
  });
});

describe('a vendor’s CLI started in a terminal’s environment', () => {
  /** A quote, a dollar, spaces and a line break that starts as a carried name does. */
  const ODD = 'it\'s "$HOME" `id`\nBRIEFY_TYPED_OPENAI_API_KEY=x ';
  const THEIRS = { MY_API_URL: 'http://mine', DOCKER_HOST: 'tcp://theirs', HTTPS_PROXY: 'http://proxy.example', NO_PROXY: 'corp.example' };
  const CLIS = [
    { who: 'Claude Code', cli: CLAUDE_NAMES, key: 'ANTHROPIC_API_KEY', address: 'ANTHROPIC_BASE_URL', set: { ANTHROPIC_API_KEY: 'placeholder', ANTHROPIC_BASE_URL: 'http://forwarder' } },
    { who: 'Codex', cli: CODEX_NAMES, key: 'OPENAI_API_KEY', address: 'OPENAI_BASE_URL', set: { BRIEFY_OPENAI_TOKEN: 'placeholder' } },
  ] as const;
  const SHELLS = ['/bin/sh', '/bin/bash', '/bin/zsh'].filter((shell) => existsSync(shell));
  /** The environment a command run by `shell` hands on, after the lines a worker's command starts with. */
  const inCommand = (shell: string, lines: string, env: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
    Object.fromEntries(execFileSync(shell, ['-c', `${lines}env -0`], { env, encoding: 'utf8' }).split('\0').filter((line) => line !== '').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

  onHost.each(CLIS.flatMap((c) => SHELLS.map((shell) => ({ ...c, shell }))))('keeps the user’s key from $who, and gives it back as it was to a command $shell runs', ({ cli, key, address, set, shell }) => {
    const terminal = terminalWith({ ...THEIRS, [key]: ODD }), started: Readonly<Record<string, string>> = { ...terminalEnv(terminal, cli), ...set }, lines = givenBack(terminal, cli);
    expect(started[key]).not.toBe(ODD);
    expect(lines).not.toContain('$HOME');
    // Twice over: a command can itself start a CLI whose commands run the same lines.
    const command = inCommand(shell, lines + lines, started);
    expect(command).toMatchObject({ ...THEIRS, [key]: ODD });
    expect(Object.keys(command).filter((name) => name === address || name === 'no_proxy' || name === 'BRIEFY_OPENAI_TOKEN' || name.startsWith('BRIEFY_TYPED'))).toEqual([]);
  });

  it.each(CLIS)('leaves $who every variable that is not its vendor’s, and keeps this machine off the terminal’s proxy', ({ cli }) => {
    const loopback = 'localhost,127.0.0.1,::1', proxied = (more: Readonly<Record<string, string>>): readonly unknown[] => { const env = terminalEnv(terminalWith(more), cli); return [env['NO_PROXY'], env['no_proxy']]; };
    expect(terminalEnv(terminalWith(THEIRS), cli)).toMatchObject({ ...THEIRS, NO_PROXY: `corp.example,${loopback}` });
    expect([proxied({}), proxied({ NO_PROXY: 'corp.example' }), proxied({ no_proxy: 'a', NO_PROXY: 'b' }), proxied({ no_proxy: '*' })])
      .toEqual([[loopback, loopback], [`corp.example,${loopback}`, `corp.example,${loopback}`], [`b,${loopback}`, `a,${loopback}`], ['*', '*']]);
  });

  onHost.each([{ cli: CLAUDE_NAMES, who: 'Claude Code' }, { cli: CODEX_NAMES, who: 'Codex' }])('gives a command, of every name Briefy sets for $who alone, the terminal’s value or none', ({ cli }) => {
    const sets = cli.sets.filter((name) => name !== 'PATH'), first = sets.find((name) => !name.startsWith('BRIEFY_')) ?? '', others = sets.filter((name) => name !== first), theirs = { [first]: 'terminal', CODEX_CA_CERTIFICATE: '/ca.pem' }, terminal = terminalWith(theirs);
    const command = inCommand('/bin/sh', givenBack(terminal, cli), { ...terminalEnv(terminal, cli), ...Object.fromEntries(sets.map((name) => [name, 'briefy'])) });
    expect(command).toMatchObject(theirs);
    expect(others.filter((name) => name in command)).toEqual([]);
  });

  onHost.each(CLIS)('gives a command nothing Briefy sets for $who alone where no terminal is held: unset, not empty', ({ cli }) => {
    const asYou = launchWith({ start: () => Promise.reject(new Error('nothing is started')) });
    const sets = cli.sets.filter((name) => name !== 'PATH'), lines = openFirst({ asYou }, cli) ?? '';
    const command = inCommand('/bin/sh', lines + lines, { ...THEIRS, PATH: '/usr/bin:/bin', ...Object.fromEntries(sets.map((name) => [name, 'briefy'])) });
    expect(command).toMatchObject({ ...THEIRS, PATH: '/usr/bin:/bin' });
    expect(sets.filter((name) => name in command)).toEqual([]);
    expect(openFirst({}, cli)).toBeUndefined();
  });

  it('leaves Codex the certificate its connections are checked against', () => {
    expect(terminalEnv(terminalWith({ CODEX_CA_CERTIFICATE: '/ca.pem' }), CODEX_NAMES)).toMatchObject({ CODEX_CA_CERTIFICATE: '/ca.pem' });
  });

  onHost('gives a command no login of the terminal’s where that asks Claude Code to strip them, and says so', () => {
    const typed = { ANTHROPIC_API_KEY: 'terminal-key', CLAUDE_CONFIG_DIR: '/theirs', MY_API_URL: 'http://mine' }, scrubs = 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', terminal = terminalWith({ ...typed, [scrubs]: '1' });
    const started = { ...terminalEnv(terminal, CLAUDE_NAMES), ANTHROPIC_API_KEY: 'placeholder', CLAUDE_CONFIG_DIR: '/briefy' }, command = inCommand('/bin/sh', givenBack(terminal, CLAUDE_NAMES), started);
    expect(command).toMatchObject({ CLAUDE_CONFIG_DIR: '/theirs', MY_API_URL: 'http://mine', [scrubs]: '1' });
    expect([command, started].filter((env) => Object.values(env).includes('terminal-key')).concat('ANTHROPIC_API_KEY' in command ? [command] : [])).toEqual([]);
    expect(apartSaid(terminal, CLAUDE_NAMES, started)).toEqual([expect.stringContaining('CLAUDE_CONFIG_DIR — its commands have'), expect.stringContaining(`ANTHROPIC_API_KEY — its commands do not have the terminal’s either, as ${scrubs} is set there`)]);
  });

  it('names what the terminal sets and the CLI is started without or with another value, and shows no value', () => {
    const terminal = terminalWith({ ANTHROPIC_MODEL: VALUE, ANTHROPIC_CUSTOM_HEADERS: VALUE, CLAUDE_CODE_SHELL_PREFIX: VALUE, DISABLE_AUTOUPDATER: '1', MY_API_URL: VALUE });
    const said = apartSaid(terminal, CLAUDE_NAMES, { ...terminalEnv(terminal, CLAUDE_NAMES), CLAUDE_CODE_SHELL_PREFIX: '/briefy', DISABLE_AUTOUPDATER: '1' });
    expect(said).toEqual([expect.stringContaining(': ANTHROPIC_MODEL, ANTHROPIC_CUSTOM_HEADERS, CLAUDE_CODE_SHELL_PREFIX — ')]);
    expect(said.join('')).not.toContain(VALUE);
    expect(apartSaid(undefined, CLAUDE_NAMES, {})).toEqual([]);
  });
});
