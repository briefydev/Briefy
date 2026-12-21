// What a person already taught their own CLIs, read off throwaway folders laid out the way each CLI keeps them on
// this machine (task row 52) — never the owner's real files.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportManagedSection, writeRulesFiles } from './rules-files.js';
import { writeMade } from './room-home.js';
import { gitIn, tempDir, tempRepo } from './fixture.js';
import { projectKey } from './claude-memory.js';
import { taughtFor } from './taught.js';
import { onHost } from './jail-fixture.js';

/** A note in the shape Claude Code 2.1.287 writes one (`f8n` in its binary: bun's `YAML.stringify` of name,
 *  description and metadata, then the body). `description` is the line as it sits in the file, quotes and all. */
const note = (description: string, type: string): string => `---\nname: n\ndescription: ${description}\nmetadata:\n  node_type: memory\n  type: ${type}\n  originSessionId: 0f0e\n---\n\nThe body, with **Why:** and **How to apply:** lines.\n`;

const RULES = { rules: '- never push to main', card: '', feedback: '', profile: '', settings: '', dropped: {} };

/** A home and a repo inside it, so every place reads as `~/…`. */
const laidOut = async (): Promise<{ readonly home: string; readonly repo: string }> => {
  const home = await tempDir();
  return { home, repo: await tempRepo(join(home, 'code', 'app')) };
};

/** Every file under a folder, with its bytes and its time: what "read-only" is checked against. */
const snapshot = (dir: string): readonly string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((name) => join(dir, name))
    .filter((file) => statSync(file).isFile())
    .map((file) => `${file} ${String(statSync(file).mtimeMs)} ${readFileSync(file, 'utf8')}`);

describe('what you taught your CLIs, as it sits on this machine', () => {
  it('reads the repo’s instruction files without Briefy’s own writing, then yours from each CLI’s home', async () => {
    const { home, repo } = await laidOut();
    // A file Briefy wrote whole is sealed (`writeRulesFiles`): it is Briefy's own compile, never something you taught.
    expect((await writeRulesFiles(RULES, repo, 'app')).ok).toBe(true);
    writeMade(join(repo, 'AGENTS.md'), 'Use pnpm here, never npm.\n');
    writeMade(join(repo, 'CLAUDE.md'), '# Notes\n\nTests need Docker running.\n');
    // `/export` leaves its managed section in a file of yours: that part is Briefy's, the rest is yours.
    expect((await exportManagedSection(RULES, repo, 'app')).ok).toBe(true);
    writeMade(join(repo, 'CLAUDE.local.md'), 'My database listens on port 5433.\n');
    writeMade(join(home, '.claude', 'CLAUDE.md'), 'Keep answers short.\n');
    // Codex reads the override first and the plain file only without one (`codex_home::instructions`, 0.157.1).
    writeMade(join(home, '.codex', 'AGENTS.override.md'), 'Explain in plain English.\n');
    writeMade(join(home, '.codex', 'AGENTS.md'), 'Never read this one.\n');
    writeMade(join(home, '.gemini', 'GEMINI.md'), '   \n');
    const before = snapshot(home);
    const found = taughtFor(repo, { home, env: {} });
    // The repo's own files are taught for it alone; yours in each CLI's home, for every repo (row 53).
    expect(found.taught).toEqual([
      { place: '~/code/app/AGENTS.md', file: '~/code/app/AGENTS.md', text: 'Use pnpm here, never npm.', kind: 'rule', here: true },
      { place: '~/code/app/CLAUDE.md', file: '~/code/app/CLAUDE.md', text: '# Notes\n\nTests need Docker running.', kind: 'rule', here: true },
      { place: '~/code/app/CLAUDE.local.md', file: '~/code/app/CLAUDE.local.md', text: 'My database listens on port 5433.', kind: 'rule', here: true },
      { place: '~/.claude/CLAUDE.md', file: '~/.claude/CLAUDE.md', text: 'Keep answers short.', kind: 'rule', here: false },
      { place: '~/.codex/AGENTS.override.md', file: '~/.codex/AGENTS.override.md', text: 'Explain in plain English.', kind: 'rule', here: false },
    ]);
    expect(found.left).toEqual([]);
    expect(snapshot(home)).toEqual(before);
  });

  it('reads the CLIs’ homes where their variables move them', async () => {
    const { home, repo } = await laidOut();
    writeMade(join(home, 'cc', 'CLAUDE.md'), 'Moved home.\n');
    writeMade(join(home, 'cx', 'AGENTS.md'), 'Moved too.\n');
    writeMade(join(home, 'gm', '.gemini', 'GEMINI.md'), 'And this one.\n');
    const found = taughtFor(repo, { home, env: { CLAUDE_CONFIG_DIR: join(home, 'cc'), CODEX_HOME: join(home, 'cx'), GEMINI_CLI_HOME: join(home, 'gm') } });
    expect(found.taught.map((t) => t.file)).toEqual(['~/cc/CLAUDE.md', '~/cx/AGENTS.md', '~/gm/.gemini/GEMINI.md']);
  });

  onHost('keeps the notes that stay true and says how many it left out, and why', async () => {
    const { home, repo } = await laidOut();
    const folder = join(home, '.claude', 'projects', projectKey(repo), 'memory');
    // Each description as it was found in a real folder (2026-10-03): quoted with escapes, quoted with its inner
    // quotes left bare (not YAML at all), and plain with a `: ` and a ` #` that YAML would cut it at.
    writeMade(join(folder, 'suite.md'), note('"Run the full suite before a merge — \\"npm run check\\", not a hand-picked few"', 'feedback'));
    writeMade(join(folder, 'probe.md'), note('"Never type blind into a vendor TUI (owner: "update now" took the Enter)"', 'feedback'));
    writeMade(join(folder, 'role.md'), note('Owner’s role (row 9): core engineer of terminal UIs since PR #1', 'user'));
    writeMade(join(folder, 'tracker.md'), note('Bugs are tracked in the INGEST project of the issue tracker', 'reference'));
    writeMade(join(folder, 'handoff-2026-09-30.md'), note('"Row 22 merged 92884ebd = dev = main; lane free"', 'project'));
    writeMade(join(folder, 'unnamed.md'), '---\nname: x\nmetadata:\n  type: feedback\n---\nno description line\n');
    writeMade(join(folder, 'MEMORY.md'), '- [Run the suite](suite.md) — before a merge\n');
    const before = snapshot(home);
    const found = taughtFor(repo, { home, env: {} });
    const place = `~/.claude/projects/${projectKey(repo)}/memory`;
    // Notes the CLI kept for this repo are this repo's alone, whatever their kind (row 53).
    expect(found.taught).toEqual([
      { place, file: `${place}/probe.md`, text: 'Never type blind into a vendor TUI (owner: "update now" took the Enter)', kind: 'feedback', here: true },
      { place, file: `${place}/role.md`, text: 'Owner’s role (row 9): core engineer of terminal UIs since PR #1', kind: 'user', here: true },
      { place, file: `${place}/suite.md`, text: 'Run the full suite before a merge — "npm run check", not a hand-picked few', kind: 'feedback', here: true },
      { place, file: `${place}/tracker.md`, text: 'Bugs are tracked in the INGEST project of the issue tracker', kind: 'reference', here: true },
    ]);
    expect(found.left).toEqual([`1 project note in ${place} — work in flight, which goes stale`, `1 note there with no one-line description`]);
    expect(snapshot(home)).toEqual(before);
  });

  onHost('finds the notes under the main checkout when Briefy runs in a linked worktree, as the CLI keys them', async () => {
    const { home, repo } = await laidOut();
    const linked = join(home, 'code', 'app-wt');
    gitIn(repo, ['worktree', 'add', '-q', '-b', 'wt', linked]);
    writeMade(join(home, '.claude', 'projects', projectKey(repo), 'memory', 'short.md'), note('Keep it short', 'feedback'));
    expect(taughtFor(linked, { home, env: {} }).taught.map((t) => t.text)).toEqual(['Keep it short']);
  });
});
