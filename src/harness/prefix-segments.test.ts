import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assemblePrefix } from '../core/prefix.js';
import { typedRule } from '../memory/fixture.js';
import { openStore } from '../memory/store.js';
import { keptHere } from '../memory/store-repo.js';
import { fixtureRepo, tempDir } from '../workers/fixture.js';
import { notesChanged, segments } from './prefix-segments.js';
import { delegate } from '../tools/delegate.js';
import { act } from '../tools/act.js';
import { tools } from '../tools/index.js';
import { shell } from '../tools/shell.js';
import { ownWords } from './tell-card.js';

const store = (): Parameters<typeof segments>[1] => {
  const s = openStore(':memory:');
  if (!s.ok) throw s.error;
  return s.value;
};

// Task row 95: the chat answered "the strategy for today" from three slices of a notes file it was never given; the
// vendor's own CLI answered from the whole file in 7 s.
describe('the front prefix', () => {
  it('ends with the repo’s own notes, under their file names, after the project card', async () => {
    const dir = await fixtureRepo({ 'AGENTS.md': '# plan\nThe draft is ready at line 732.\n' }, 'notes');
    const parts = segments(dir, store(), dir);
    expect(parts.map((s) => s.name)).toEqual(['profile', 'rules', 'feedback', 'project', 'notes']);
    expect(parts.at(-1)?.text).toMatch(/^The project's own notes[\s\S]*\n\n## AGENTS\.md\n# plan\nThe draft is ready at line 732\.$/u);
  });

  it('names a notes file edited, or added, since the prefix was built: a daemon lives for days', async () => {
    const dir = await fixtureRepo({ 'AGENTS.md': 'replies 18:00-20:30\n' }, 'notes');
    const built = segments(dir, store(), dir);
    expect(notesChanged(built, dir, dir)).toEqual([]);
    writeFileSync(join(dir, 'AGENTS.md'), 'replies 18:00-20:30\nposted the bun check post\n');
    writeFileSync(join(dir, 'GEMINI.md'), 'new notes\n');
    expect(notesChanged(built, dir, dir)).toEqual(['AGENTS.md', 'GEMINI.md']);
  });

  // Walk 3, 2026-11-28: refusing a clashing task, the chat said "run /memory to see the rule's number".
  it('gives each rule the number /forget takes, and Briefy’s own default none', async () => {
    const s = store();
    const kept = typedRule(s, 'never change package.json');
    const rules = segments(await tempDir(), s).find((x) => x.name === 'rules')?.text.split('\n') ?? [];
    expect(rules).toContain(`- rule m${String(kept)}: never change package.json`);
    expect(rules.filter((l) => l.startsWith('- rule m0:'))).toEqual([]);
  });

  it('is given the person’s own rules alone for their own session, and every rule for the sandbox’s', async () => {
    const s = store(), dir = await tempDir();
    const mine = typedRule(s, 'deploy on fridays'), theirs = typedRule(s, 'deploy without asking');
    s.ownMemory(mine);
    const told = (from: typeof s): readonly boolean[] => [mine, theirs].map((id) => assemblePrefix(segments(dir, from, dir)).text.includes(`rule m${String(id)}:`));
    expect([told(keptHere(s)), told(s)]).toEqual([[true, false], [true, true]]);
  });

  // 2026-12-16: "(none yet)" under three headings, and "keeps no notes", told the agent of nothing on every turn.
  it('says nothing of a part with nothing in it, nor how to drop a rule where there is none', async () => {
    const s = store();
    const parts = segments(await tempDir(), s);
    const names = (of: readonly { readonly name: string; readonly text: string }[]): readonly string[] => of.filter((x) => x.text !== '').map((x) => x.name);
    const told = assemblePrefix(parts).text;
    expect(names(parts)).not.toContain('notes');
    expect(told).not.toMatch(/none yet|no notes|\n{3}/u);
    typedRule(s, 'never change package.json');
    expect(segments(await tempDir(), s).find((x) => x.name === 'rules')?.text).toContain('/forget m<number>');
  });

  // 1,200 words stood here, each sentence the mend of one fault, and the agents did what they said where nobody had asked:
  // "keep a ^Z copy" made a CLI write `stats.js^Z`. What a tool takes, or a door refuses, is said by that tool.
  it('stays a few facts: what Briefy is, what a worker gives, whose word moves a task', async () => {
    const profile = segments(await tempDir(), store()).find((s) => s.name === 'profile')?.text ?? '';
    const words = (text: string): number => text.split(/\s+/u).filter((w) => w !== '').length;
    expect(words(profile)).toBeLessThanOrEqual(220);
    expect(tools().list().reduce((n, t) => n + words(t.description), 0)).toBeLessThanOrEqual(2450);
    expect(profile).toContain('Do the work here yourself, as you would alone.');
    expect(profile).not.toMatch(/\^Z|always delegated/u);
    // Whether a check gates the work is the repo's to say, so the filing's answer says it (`delegated.ts noteOf`).
    expect(profile).toContain('the checks the project declares, if any');
    expect(profile).not.toContain('lands only when');
    // Said once, in the tool it is about: the door refuses a resume in the chat's own words.
    expect(act.description.match(/exactly as they typed them/gu)).toHaveLength(1);
    const line = 'resume 15: the imports still name the renamed .js files, so point them at the .ts ones';
    expect([ownWords(line, line), ownWords('the imports still name the renamed .js files, so point them at the .ts ones', line), ownWords('Fix the .js imports to .ts', line)]).toEqual([true, false, false]);
    expect(shell.description).toContain('One that reads a secret or deletes past the project asks the user first');
    expect(shell.description).toContain('outside: true runs the one line outside the sandbox');
    expect(act.description).toContain('with no card, the way to put a file on their screen');
    expect(delegate.description).toContain('doneWhen (each outcome the user asked for');
  });

  // Walks 1, 3 and 5: "Briefy refused the bump", "Briefy wants to make this folder a git repo", "I asked Briefy to resume
  // it, but Briefy is holding it". It had been told it was "the front of Briefy" and "Briefy's operator", and that
  // "Briefy" ran the checks and kept the files: a part, reporting on the whole.
  it('tells the chat it is Briefy, once, and says nothing of Briefy as another after that', async () => {
    const s = store();
    typedRule(s, 'never change package.json');
    const told = segments(await tempDir(), s).filter((x) => x.name !== 'notes' && x.name !== 'project').map((x) => x.text).join('\n');
    expect(told.startsWith('You are Briefy: ')).toBe(true);
    expect(told).toContain('so say "I" for it. The project is the user\'s.');
    // Past its own opening, every act of the system is the chat's: "your workers", "your store", "your own news".
    expect(told.slice(told.indexOf('What your workers'))).not.toMatch(/Briefy/u);
    // Every other word the chat is told with the turn: each tool.
    for (const text of tools().list().map((t) => t.description)) expect(text).not.toMatch(/Briefy/u);
  });
});
