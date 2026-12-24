// What a `briefy` hands the daemon from its shell (2026-12-11): the key variables Briefy reads, and only for a vendor whose
// calls the shell does not send to another server.
import { describe, expect, it } from 'vitest';
import { KEYS } from './keys.js';
import { SHELL_KEYS, shellEnvOf, shellKeysIn } from './shell-keys.js';

describe('the keys a shell hands over', () => {
  it('are the key variables set in it, and nothing else of the shell', () => {
    expect(shellKeysIn({ ANTHROPIC_API_KEY: 'a-key', OPENAI_API_KEY: 'o-key', HOME: '/home/someone', GITHUB_TOKEN: 'gh' })).toEqual({ ANTHROPIC_API_KEY: 'a-key', OPENAI_API_KEY: 'o-key' });
    expect(shellKeysIn({ ANTHROPIC_API_KEY: '', PATH: '/bin' })).toEqual({});
  });

  it('leave out a key whose shell sends that vendor\'s calls to another server: that key is the other server\'s', () => {
    expect(shellKeysIn({ OPENAI_API_KEY: 'router-key', OPENAI_BASE_URL: 'https://router.example/v1', ANTHROPIC_API_KEY: 'a-key' })).toEqual({ ANTHROPIC_API_KEY: 'a-key' });
    expect(shellKeysIn({ ANTHROPIC_API_KEY: 'proxy-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4000' })).toEqual({});
    expect(shellKeysIn({ OPENAI_API_KEY: 'o-key', OPENAI_BASE_URL: '' })).toEqual({ OPENAI_API_KEY: 'o-key' });
  });

  it('are the very variables the key ring reads', () => {
    expect(Object.values(SHELL_KEYS).map((k) => k.env)).toEqual(KEYS.map((k) => k.env));
  });
});

it('hands over a shell’s environment whole, a variable set to nothing too', () => {
  expect(shellEnvOf({ PATH: '/bin', NO_PROXY: '', GONE: undefined })).toEqual({ PATH: '/bin', NO_PROXY: '' });
});
