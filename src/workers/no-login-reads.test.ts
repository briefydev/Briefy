// **No Briefy code reads a CLI's own login** (task row 106, the owner's proof, ORDER 4). Anthropic: "developers may not
// collect, store, or intermediate Claude.ai credentials or session tokens"; OpenAI: "treat `~/.codex/auth.json` like a
// password". Each line of Briefy's own source is read here — comments aside, tests aside — for the ways it once read
// them: the Keychain item through `security`, a CLI's login file opened, a long-lived Claude token handed to a CLI.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..');

/** Every source file of the product: tests, fixtures and evals left out — an eval may plant a stand-in to prove a jail. */
const sources = (): readonly string[] =>
  readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.includes('fixture'))
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => !file.includes(join(SRC, 'evals')));

/** A file's code lines, its comments gone. */
const codeOf = (file: string): readonly string[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/u, ''))
    .filter((line) => !/^\s*(?:\*|\/\*\*?)/u.test(line));

/** Where a line of code does what `pattern` names: `file:line`. */
const where = (pattern: RegExp): readonly string[] => sources().flatMap((file) => codeOf(file).flatMap((line, i) => (pattern.test(line) ? [`${file.slice(SRC.length + 1)}:${String(i + 1)}`] : [])));

describe('Briefy’s own code', () => {
  it('never asks the Keychain for an item — Claude Code’s, Cursor’s, Copilot’s or any', () => {
    expect(where(/find-generic-password|['"]security['"]\s*,\s*\[/u)).toEqual([]);
  });

  it('never opens Claude Code’s or Codex’s login file', () => {
    expect(where(/(?:readFile|readFileSync|createReadStream|open)\([^)]*(?:\.credentials\.json|auth\.json)/u)).toEqual([]);
    expect(where(/join\((?:claudeHome|codexHome)\(\)[^)]*(?:\.credentials\.json|auth\.json)/u)).toEqual([]);
  });

  it('never hands a CLI a Claude.ai token of its own making', () => {
    expect(where(/CLAUDE_CODE_OAUTH_TOKEN|sk-ant-oat/u)).toEqual([]);
  });

  it('has not lost the files it scans', () => {
    expect(sources().length).toBeGreaterThan(500);
  });
});
