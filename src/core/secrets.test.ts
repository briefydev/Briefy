// What a first commit must never swallow without it being said out loud (bugs.md row 4: a live `.env` and a
// private key went into "first commit (briefy initialised this repo)" with nothing but a count on screen).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ignoreFor } from './ignore.js';
import { credentialsHidden, fileHolds, riskOf } from './secrets.js';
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

  it('hides a model vendor’s sk- key, and leaves a hyphenated name that only starts like one', () => {
    for (const key of [`sk-proj-${'Ab3'.repeat(20)}`, `sk-ant-api03-${'x9Y'.repeat(30)}`, `sk-${'0f'.repeat(16)}`, 'sk-ZiNIy6AbB7a8tVAYKX-yAQ']) expect(credentialsHidden(`use ${key} now`, []), key).toBe('use [secret hidden] now');
    expect(credentialsHidden('<div class="sk-folding-cube sk-chasing-dots-wrapper">', [])).toBe('<div class="sk-folding-cube sk-chasing-dots-wrapper">');
  });
});

describe('a key in what git would commit', () => {
  it('reads a plain file in pieces, a link by its own text, and nothing else', async () => {
    const dir = await tempDir(), key = 'k3y-held-by-briefy', at = (name: string): string => join(dir, name);
    await writeFile(at('across'), `${'x'.repeat(65_536 - 4)}${key}`);
    await writeFile(at('clean'), 'nothing here');
    await symlink(at('across'), at('to-file'));
    await symlink(key, at('named'));
    const holds = await Promise.all(['across', 'clean', 'to-file', 'named', 'gone'].map((name) => fileHolds(at(name), [key])));
    expect(holds).toEqual([true, false, false, true, false]);
  });

  onHost('never opens a pipe, so a planted one cannot hang the save', async () => {
    const pipe = join(await tempDir(), 'pipe');
    execFileSync('mkfifo', [pipe]);
    expect(await fileHolds(pipe, ['k3y-held-by-briefy'])).toBe(false);
  });
});

