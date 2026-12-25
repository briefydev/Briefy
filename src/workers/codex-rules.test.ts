import { describe, expect, it } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layRules } from './codex-rules.js';
import { tempDir } from './fixture.js';

/** A Codex home of the user's with these command rules. */
const yours = async (rules: Readonly<Record<string, string>>): Promise<string> => {
  const home = await tempDir();
  mkdirSync(join(home, 'rules'));
  for (const [name, text] of Object.entries(rules)) writeFileSync(join(home, 'rules', name), text);
  return home;
};
const laid = (home: string): Readonly<Record<string, string>> => Object.fromEntries(readdirSync(join(home, 'rules')).sort().map((name) => [name, readFileSync(join(home, 'rules', name), 'utf8')]));

describe('the command rules of an open Codex worker', () => {
  it('are the user’s as they now stand, and one for the line Briefy puts before each command', async () => {
    const home = await tempDir(), kept = await yours({ 'kept.rules': 'kept' }), from = await yours({ 'default.rules': 'theirs', 'notes.txt': 'none' });
    symlinkSync(join(kept, 'rules', 'kept.rules'), join(from, 'rules', 'linked.rules'));
    expect(await layRules(home, '/state/w1-commands', from)).toBeNull();
    expect(laid(home)).toEqual({ 'briefy-first-line.rules': 'prefix_rule(pattern=[".", "/state/w1-commands"], decision="allow")\n', 'default.rules': 'theirs', 'linked.rules': 'kept' });
    expect(await layRules(home, undefined, await yours({ 'other.rules': 'other' }))).toBeNull();
    expect(laid(home)).toEqual({ 'other.rules': 'other' });
  });

  it('are none where the user has none', async () => {
    expect(await layRules(await tempDir(), undefined, await tempDir())).toBeNull();
  });

  it('stop its start where one of the user’s cannot be read', async () => {
    const from = await yours({});
    symlinkSync(join(from, 'gone'), join(from, 'rules', 'lost.rules'));
    expect(await layRules(await tempDir(), undefined, from)).toContain('could not give this Codex worker your own command rules');
  });
});
