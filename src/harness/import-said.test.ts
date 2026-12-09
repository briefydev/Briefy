// `/import` (task row 52): what you taught your own CLIs, shown on a card before a word of it is kept, then kept
// through the curator — the one writer — and said back as kept, already known and not kept.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BRIEF } from '../core/budgets.js';
import { compileMemory } from '../memory/compile.js';
import { createCurator, type Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import { listMemories } from '../memory/view.js';
import { tempDir } from '../workers/fixture.js';
import { writeRulesFiles } from '../workers/rules-files.js';
import type { TaughtHere } from '../workers/taught.js';
import { buildBrief } from './brief.js';
import { bootHarness } from './fixture.js';
import { importSaid, taughtLines } from './import-said.js';

const REPO = '/r/app';
const OTHER = '/r/site';

/** What the readers found: the repo's own file, a global one that repeats a line of it, and two notes a CLI kept for
 *  the repo. The repo's file and the notes are taught for it alone (`here`); yours holds everywhere (row 53). */
const FOUND: TaughtHere = {
  taught: [
    { place: '~/r/app/AGENTS.md', file: '~/r/app/AGENTS.md', text: '# How we work\n\nDo not touch plan.md.\n\n- Tests need the database\n  running first.\n- !!! ???', kind: null, here: true },
    { place: '~/.codex/AGENTS.md', file: '~/.codex/AGENTS.md', text: 'Answers stay short.\n\nDo not touch plan.md.', kind: null, here: false },
    { place: '~/.cli/memory', file: '~/.cli/memory/role.md', text: 'The owner builds terminal UIs', kind: 'user', here: true },
    { place: '~/.cli/memory', file: '~/.cli/memory/tracker.md', text: 'Bugs live in the INGEST issue tracker', kind: 'reference', here: true },
  ],
  left: ['3 project notes in ~/.cli/memory — work in flight, which goes stale'],
};

type Card = { readonly text: string; readonly options: readonly string[] };

/** A harness whose curator writes for this repo, and a card that answers `answer` and keeps what it was shown. */
const standing = (answer: string): { readonly curator: Curator; readonly store: Store; readonly cards: Card[]; readonly ask: (text: string, options: readonly string[]) => Promise<string> } => {
  const h = bootHarness();
  const cards: Card[] = [];
  return {
    curator: createCurator(h.store, h.bus, REPO),
    store: h.store,
    cards,
    ask: (text, options) => {
      cards.push({ text, options });
      return Promise.resolve(answer);
    },
  };
};

describe('the lines a file teaches', () => {
  it('are its paragraphs and list items, each one line — never a heading, code, a comment, a table or one word', () => {
    const file = [
      '# Rules',
      'Intro paragraph that',
      'wraps over two lines.',
      '',
      '<!-- a comment',
      'over two lines -->',
      '```sh',
      'npm test',
      '```',
      '- item one',
      '  continues here',
      '* item two',
      '1. **Bold lead.** Numbered item',
      '   wrapping.',
      '- **Never** edit `src/**/*.gen.ts` or `__init__.py` by hand',
      '',
      '    tasks/tasks_YYYY-MM-DD.md      e.g. tasks/tasks_2026-09-16.md',
      '',
      '| a | b |',
      '|---|---|',
      '@AGENTS.md',
      '',
      '---',
    ].join('\n');
    // A bold lead-in is markup; a `**` or a `__` anywhere else is the line's own — a glob, a file's name.
    expect(taughtLines(file)).toEqual(['Intro paragraph that wraps over two lines.', 'item one continues here', 'item two', 'Bold lead. Numbered item wrapping.', 'Never edit `src/**/*.gen.ts` or `__init__.py` by hand']);
  });
});

describe('/import', () => {
  // A rule is shown as what it will be held as, read now and written by nothing: the enforcer is seen before it is
  // installed, not only read back after (P13).
  it('shows every line on a card first, a rule with what it becomes, and keeps nothing when the answer is no', async () => {
    const s = standing('not now');
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => FOUND });
    expect(s.cards.map((c) => c.options)).toEqual([['import', 'not now']]);
    const card = s.cards[0]?.text ?? '';
    // Each place says where its lines will hold: the repo's own file and the notes kept for it, here alone (row 53).
    for (const line of ['~/r/app/AGENTS.md — kept for app', '  rule · Do not touch plan.md.', '      → never touch plan.md — the judge refuses it — a worker’s call and briefy’s own act alike', '  feedback · Tests need the database running first.', '~/.codex/AGENTS.md — kept everywhere', '  feedback · Answers stay short.', '~/.cli/memory — kept for app', '  user · The owner builds terminal UIs', '  reference · Bugs live in the INGEST issue tracker', 'left out: 3 project notes in ~/.cli/memory — work in flight, which goes stale', 'no file of yours is changed']) {
      expect(card, line).toContain(line);
    }
    // The same line taught in two places is one line to keep, shown once — and where your own file says it too, it is
    // yours and holds everywhere, under that file.
    expect(card.split('Do not touch plan.md.')).toHaveLength(2);
    expect(card.indexOf('  rule · Do not touch plan.md.')).toBeGreaterThan(card.indexOf('~/.codex/AGENTS.md'));
    expect(listMemories(s.store)).toEqual([]);
    expect(said).toBe('nothing was kept — what you taught stays only where you wrote it');
  });

  it('keeps each line through the curator, a rule compiled as a typed one is, and says what came of each', async () => {
    const s = standing('import');
    const typed = s.curator.propose({ text: 'Answers stay short.', kind: 'feedback', source: 'turn:t1' });
    expect(typed.ok && typed.value.id).toBe(1);
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => FOUND });
    const rows = listMemories(s.store);
    const of = (text: string): unknown => rows.find((m) => m.text === text);
    // The rule went through the owner's-own-words path: kept in its compiled form, the line itself as its why — from
    // your own file, which holds it everywhere.
    expect(of('never touch plan.md')).toMatchObject({ kind: 'rule', why: 'Do not touch plan.md', provenance: 'user', source: 'import:~/.codex/AGENTS.md', repo: null, expiresAt: null });
    expect(of('Tests need the database running first')).toMatchObject({ kind: 'feedback', source: 'import:~/r/app/AGENTS.md', repo: REPO });
    expect(of('The owner builds terminal UIs')).toMatchObject({ kind: 'user', source: 'import:~/.cli/memory/role.md', repo: REPO });
    expect(of('Bugs live in the INGEST issue tracker')).toMatchObject({ kind: 'reference', source: 'import:~/.cli/memory/tracker.md', repo: REPO });
    expect(rows).toHaveLength(5);
    const rule = rows.find((m) => m.kind === 'rule');
    expect(s.store.ratchetOf(rule?.id ?? 0)).toMatchObject({ ok: true, value: { target: 'judge' } });
    expect(said.split('\n').slice(0, 2)).toEqual(['imported what your CLIs were taught: 4 kept · 1 already known · 1 not kept — /memory lists them, /forget <id> takes one back', 'in a brief: 1 of 1 rules · 1 of 1 feedback lines · 1 of 1 lines about you']);
    expect(said).toContain('  kept everywhere: m3 never touch plan.md (refused by the judge)');
    expect(said).toContain('kept m2 · feedback: Tests need the database running first.');
    expect(said).toContain('already known (m1): Answers stay short.');
    expect(said).toContain('not kept: !!! ??? — no letters or digits in that');
  });

  // A segment of the brief keeps its newest lines first, and an import is newer than every line you typed: sixty
  // imported notes took the feedback cap, and every brief and every checkout's rules file lost your own words.
  it('never pushes a line you typed out of the brief: what it imports ranks below yours', async () => {
    const s = standing('import');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 60_000);
    s.curator.propose({ text: 'Say the result first, then the details.', kind: 'feedback', source: 'turn:t1' });
    clock.mockRestore();
    const notes = Array.from({ length: 60 }, (_, i) => ({ place: '~/.cli/memory', file: `~/.cli/memory/n${String(i)}.md`, text: `Before step ${String(i)} of a release, run check ${String(i)} and read its whole output first.`, kind: 'feedback' as const, here: true }));
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => ({ taught: notes, left: [] }) });
    const { feedback } = compileMemory(s.store, REPO);
    expect(feedback).toContain('- Say the result first, then the details\n');
    expect(feedback).toContain('run check 59');
    // …and the answer says how many of them a brief carries, out of how many, and why the rest wait (row 53). Steps 0
    // to 9 differ by a one-letter word, which the curator does not read, so they are kept as one line, corrected nine times.
    const imported = listMemories(s.store, { kind: 'feedback', repo: REPO }).filter((m) => m.source.startsWith('import:'));
    const fit = imported.filter((m) => feedback.split('\n').includes(`- ${m.text}`)).length;
    expect([imported.length, fit < imported.length]).toEqual([51, true]);
    expect(said.split('\n')[1]).toBe(`in a brief: ${String(fit)} of 51 feedback lines (${String(BRIEF.feedback)}-token cap) — what you typed goes first`);
  });

  // Rules, feedback and who you are were global by kind, so a line of this repo's own instruction file, or a CLI's note
  // kept for it, reached every other repo's briefs (row 53). Kept for this repo, it reaches this repo's alone.
  it('keeps what this repo taught for it alone and yours everywhere: no other repo’s compile, brief or rules file carries it', async () => {
    const s = standing('import');
    await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => FOUND });
    for (const [repo, carries] of [[REPO, true], [OTHER, false]] as const) {
      const c = compileMemory(s.store, repo);
      const compiled = [c.rules, c.card, c.feedback, c.profile].join('\n');
      const brief = buildBrief(s.store, { line: 'file the crash in the INGEST issue tracker', repo }).text;
      const dir = await tempDir();
      expect((await writeRulesFiles(c, dir, 'app')).ok).toBe(true);
      const file = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
      expect([compiled.includes('never touch plan.md'), file.includes('never touch plan.md')], repo).toEqual([true, true]);
      expect([compiled.includes('Tests need the database'), compiled.includes('The owner builds'), file.includes('Tests need the database'), brief.includes('Bugs live in')], repo).toEqual([carries, carries, carries, carries]);
    }
  });

  it('reads nothing in a folder that is not a repo', async () => {
    const s = standing('import');
    const said = await importSaid({ repo: '', store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => { throw new Error('read'); } });
    expect(said).toBe('this folder is not a git repo — /import reads what your CLIs were taught for a repo; start briefy inside one');
    expect(s.cards).toEqual([]);
  });

  it('raises no card when nothing was taught, and says what it left out', async () => {
    const s = standing('import');
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, taught: () => ({ taught: [], left: FOUND.left }) });
    expect(said).toBe('nothing to import: no instruction file of yours here or in your CLIs’ homes, and no note of theirs for this repo · left out: 3 project notes in ~/.cli/memory — work in flight, which goes stale');
    expect(s.cards).toEqual([]);
  });
});
