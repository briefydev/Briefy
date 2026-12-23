// What a first commit must never swallow without it being said out loud (bugs.md row 4: a live `.env` and a
// private key went into "first commit (briefy initialised this repo)" with nothing but a count on screen).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ignoreFor } from './ignore.js';
import { credentialsHidden, fileHolds, knownIn, knownSaidHidden, riskOf, secretFiles } from './secrets.js';
import { tempDir } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';

describe('what is risky in a working tree', () => {
  it('knows a secret by its name, wherever it sits', () => {
    for (const p of ['.env', '.env.local', 'server.pem', 'deploy.key', 'config/id_rsa', 'app/.ssh/known_hosts', 'gcp-credentials.json', 'service-account-x.json', '.netrc']) {
      expect(riskOf(p), p).toBe('secret');
    }
  });

  it('knows bulk from a secret, and leaves ordinary files alone', () => {
    expect(riskOf('node_modules/x/index.js')).toBe('bulk');
    expect(riskOf('target/debug/app')).toBe('bulk');
    // A secret inside a bulk directory is still a secret.
    for (const p of ['vendor/.env', 'build/credentials.json', 'dist/id_rsa', 'node_modules/x/server.pem']) expect(riskOf(p), p).toBe('secret');
    expect(riskOf('src/index.ts')).toBe(null);
    expect(riskOf('README.md')).toBe(null);
    // `.env.example` is the one everybody commits on purpose; the ignore file un-ignores it by name.
    expect(ignoreFor({ manifests: [], dirs: [] })).toContain('!.env.example');
  });
});

describe('the ignore file a folder gets before its first commit', () => {
  it('always covers the secrets, whatever the folder is', () => {
    const plain = ignoreFor({ manifests: [], dirs: [] });
    for (const line of ['.env', '*.pem', '*.key', 'id_rsa']) expect(plain).toContain(line);
  });

  it('adds what the ecosystem needs, from the manifests actually present', () => {
    expect(ignoreFor({ manifests: ['package.json'], dirs: [] })).toContain('node_modules/');
    expect(ignoreFor({ manifests: ['Cargo.toml'], dirs: [] })).toContain('target/');
    expect(ignoreFor({ manifests: ['pyproject.toml'], dirs: [] })).toContain('.venv/');
    expect(ignoreFor({ manifests: ['Cargo.toml'], dirs: [] })).not.toContain('node_modules/');
  });

  // A `node_modules` with no `package.json` beside it is still thousands of files nobody meant to commit.
  it('covers bulk it can see even when no manifest explains it', () => {
    expect(ignoreFor({ manifests: [], dirs: ['node_modules', 'src'] })).toContain('node_modules/');
  });

  it('says once what it is, and repeats no line', () => {
    const both = ignoreFor({ manifests: ['package.json'], dirs: ['node_modules'] });
    const lines = both.split('\n').filter((l) => l !== '' && !l.startsWith('#'));
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe('a credential in words someone typed', () => {
  it('is hidden by its format or as a held key, and the words around it stay', () => {
    const token = `ghp_${'c'.repeat(36)}`, pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbg==\n-----END OPENSSH PRIVATE KEY-----';
    expect(credentialsHidden(`push with ${token} please`, [])).toBe('push with [secret hidden] please');
    expect(credentialsHidden(`key:\n${pem}\nthanks`, [])).toBe('key:\n[secret hidden]\nthanks');
    expect(credentialsHidden('use held-value-1 and bun test token', ['held-value-1'])).toBe('use [secret hidden] and bun test token');
  });

  // Real formats with their length and charset; a word that only starts like a key is none, and a key with no
  // published format is followed by where it came from instead.
  it('hides a credential in its vendor’s published format, and leaves a word that only starts like one', () => {
    const keys = [
      `sk-ant-api03-${'x9Y-'.repeat(23)}qAA`, `sk-proj-${'Ab3'.repeat(10)}T3BlbkFJ${'Zx9'.repeat(10)}`, `sk-${'a1B2'.repeat(5)}T3BlbkFJ${'c3D4'.repeat(5)}`,
      `github_pat_${'A1b_'.repeat(20)}xy`, `xoxb-1234567890-0987654321-${'aB3d'.repeat(6)}`, 'AKIAIOSFODNN7EXAMPLE',
      `sk-ant-oat01-${'Qw3-'.repeat(23)}xAA`, `sk-ant-ort01-${'Qw3_'.repeat(10)}`, `sk-or-v1-${'0f'.repeat(32)}`, `sk-${'0f'.repeat(16)}`,
    ];
    // Each prefix is joined to its body here, so no scanner takes this file for a leak.
    const made = (prefix: readonly string[], unit: string, length: number, end = ''): string => `${prefix.join('')}${unit.repeat(length).slice(0, length)}${end}`;
    keys.push(
      made(['sk', '_live_'], 'aB3', 24), made(['sk', '_test_'], 'aB3', 99), made(['rk', '_live_'], 'aB3', 99), made(['sk', '_org_live_'], 'aB3', 99),
      made(['npm', '_'], 'aB3', 36), made(['AI', 'za'], 'aB-3_', 35), made(['gl', 'pat-'], 'aB-3_', 20), made(['gl', 'rt-t1_'], 'aB3', 20), made(['gl', 'ptt-'], 'a1', 40),
      made(['gl', 'pat-'], 'aB-3_', 40, '.0zabc1234'), made(['gl', 'pat-'], 'aB-3_', 300, '.01.0zabc1234'),
    );
    for (const key of keys) expect(credentialsHidden(`use ${key} now`, []), key).toBe('use [secret hidden] now');
    const names = [made(['pk', '_live_'], 'aB3', 99), 'sk_test_helper_for_the_checkout_page', 'npm_config_registry', 'npm_package_config_something_long', 'AIza-shaped-placeholder', 'glpat-token', 'glpat-this-is-a-placeholder-for-docs'];
    for (const word of [...names, 'sk-learn-pipeline-v2', 'sk-folding-cube-2', `sk-${'0f'.repeat(15)}`, 'sk-ant-oat01-short', `sk-ant-api03-${'x9Y'.repeat(30)}`, 'ghp_short1','<div class="sk-folding-cube sk-chasing-dots-wrapper">']) {
      expect(credentialsHidden(`use ${word} now`, []), word).toBe(`use ${word} now`);
    }
  });
});

describe('a secret known by where it came from', () => {
  const known = [{ said: 'the value of DB_PASSWORD', value: 'p@ss/word+9"x!Q-0123' }];
  it('is followed as it is, percent-encoded in either case of hex, and escaped in a JSON string', () => {
    const forms = ['p@ss/word+9"x!Q-0123', 'p%40ss%2Fword%2B9%22x!Q-0123', 'p%40ss%2fword%2b9%22x%21Q-0123', 'p@ss/word+9\\"x!Q-0123', 'p@ss\\/word+9\\"x!Q-0123'];
    for (const form of forms) expect([knownIn({ url: `postgres://admin:${form}@db/app` }, known)?.said, knownSaidHidden(`a ${form} b`, known)], form).toEqual(['the value of DB_PASSWORD', 'a [secret hidden] b']);
    expect(knownIn('p@ss word 0123', known)).toBeUndefined();
  });
});

describe('a key in what git would commit', () => {
  it('reads a plain file in pieces, a link by its own text, and nothing else', async () => {
    const dir = await tempDir(), key = 'k3y-held-by-briefy', at = (name: string): string => join(dir, name);
    await writeFile(at('across'), `${'x'.repeat(65_536 - 4)}${key}`);
    await writeFile(at('clean'), 'nothing here');
    await writeFile(at('token'), `${'x '.repeat(32_766)}ghp_${'c'.repeat(36)}`);
    await symlink(at('across'), at('to-file'));
    await symlink(key, at('named'));
    const holds = await Promise.all(['across', 'clean', 'to-file', 'named', 'gone'].map((name) => fileHolds(at(name), { keys: [key] })));
    expect(holds).toEqual([true, false, false, true, false]);
    expect(await Promise.all(['token', 'clean', 'across'].map((name) => fileHolds(at(name), { keys: [], formats: true })))).toEqual([true, false, false]);
  });

  it('takes a secret-named file gone from disk as a removal, keeps one holding a held key out without stopping, and sorts what the rest hold', async () => {
    const dir = await tempDir(), known = 'kept-out/value+0123456789', held = 'k3y-held-by-briefy';
    const files = { '.env': 'X=1', '.env.local': `KEY=${held}`, 'config.yml': known, 'url.txt': `db://u:${encodeURIComponent(known)}@h`, 'a.txt': held, 'deploy.txt': '-----BEGIN RSA PRIVATE KEY-----\nMIIE\n', 'b.txt': 'plain' };
    await Promise.all(Object.entries(files).map(([name, body]) => writeFile(join(dir, name), body)));
    const found = await secretFiles(dir, ['id_rsa', ...Object.keys(files)], { known: [known, held], held: [held] });
    expect([found.secret.map((f) => `${f.path}: ${f.why}`), found.keyed]).toEqual([[
      '.env: named as secrets are', '.env.local: holds a key Briefy holds', 'config.yml: holds a value of your environment no worker is given', 'url.txt: holds a value of your environment no worker is given',
      'a.txt: holds a value of your environment no worker is given', 'deploy.txt: holds a credential in its vendor’s format',
    ], ['a.txt']]);
  });

  onHost('never opens a pipe, so a planted one cannot hang the save', async () => {
    const pipe = join(await tempDir(), 'pipe');
    execFileSync('mkfifo', [pipe]);
    expect(await fileHolds(pipe, { keys: ['k3y-held-by-briefy'], formats: true })).toBe(false);
  });
});

