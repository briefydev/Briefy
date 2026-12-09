// The command line is read in one place (M15, the launch audit 2026-09-14): `briefy help`, `briefy status` and a
// typo'd flag each opened the full-screen client and started a daemon, because every verb was found by
// `argv.includes` and anything unmatched fell through to the client.
import { describe, expect, it } from 'vitest';
import { HELP, parseVerb } from './verbs.js';

describe('parseVerb', () => {
  it('opens the client on a bare briefy, and on the flags the client itself reads', () => {
    expect(parseVerb([])).toEqual({ kind: 'verb', verb: 'open' });
    expect(parseVerb(['--tui'])).toEqual({ kind: 'verb', verb: 'open' });
    expect(parseVerb(['pick', '--tui'])).toEqual({ kind: 'verb', verb: 'pick' });
  });

  it.each(['status', 'init', 'halp', 'Doctor'])('refuses the unknown word %s instead of opening the client', (word) => {
    expect(parseVerb([word])).toEqual({ kind: 'unknown', word });
  });

  it('refuses a flag the client does not read, on a bare briefy and after pick', () => {
    expect(parseVerb(['--verison'])).toEqual({ kind: 'unknown', word: '--verison' });
    expect(parseVerb(['pick', 'now'])).toEqual({ kind: 'unknown', word: 'now' });
  });

  it('reads the verb from the first word only, so a later argument never picks a different one', () => {
    expect(parseVerb(['memory', 'export', 'doctor'])).toEqual({ kind: 'verb', verb: 'memory' });
    expect(parseVerb(['screens', 'K1', '--theme', 'paper'])).toEqual({ kind: 'verb', verb: 'screens' });
    expect(parseVerb(['relay', 'keys'])).toEqual({ kind: 'verb', verb: 'relay' });
  });

  it('answers help and version wherever the flag stands, and help as a word', () => {
    expect(parseVerb(['doctor', '--help'])).toEqual({ kind: 'verb', verb: 'help' });
    expect(parseVerb(['help'])).toEqual({ kind: 'verb', verb: 'help' });
    expect(parseVerb(['-v'])).toEqual({ kind: 'verb', verb: 'version' });
  });

  it('reads --host and its machine for the client and pick, and for nothing else', () => {
    expect(parseVerb(['--host', 'dev@box'])).toEqual({ kind: 'verb', verb: 'open', host: 'dev@box' });
    expect(parseVerb(['--tui', '--host', 'box'])).toEqual({ kind: 'verb', verb: 'open', host: 'box' });
    expect(parseVerb(['pick', '--host', 'box'])).toEqual({ kind: 'verb', verb: 'pick', host: 'box' });
    expect(parseVerb(['say', '--host', 'box', 'hi'])).toEqual({ kind: 'verb', verb: 'say' });
    expect(parseVerb(['socket'])).toEqual({ kind: 'verb', verb: 'socket' });
    expect(HELP).toContain('briefy --host <machine>');
  });

  it('refuses --host with no machine, or an option where the machine should be, and a stray word beside it', () => {
    for (const args of [['--host'], ['--host', '-oProxyCommand=sh'], ['pick', '--host']]) expect(parseVerb(args)).toEqual({ kind: 'unknown', word: '--host with no machine after it (briefy --host user@machine)' });
    expect(parseVerb(['--host', 'box', 'now'])).toEqual({ kind: 'unknown', word: 'now' });
  });

  it('knows stop and restart, and the help names both', () => {
    expect(parseVerb(['stop', '--force'])).toEqual({ kind: 'verb', verb: 'stop' });
    expect(parseVerb(['restart'])).toEqual({ kind: 'verb', verb: 'restart' });
    expect(HELP).toContain('briefy stop');
    expect(HELP).toContain('briefy restart');
  });
});
