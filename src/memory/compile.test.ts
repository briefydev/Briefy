// Task row 114: what an agent is handed is what it can act on — said once, true now, in plain words. The owner's own
// store gave its agents "new rules apply to every project" beside "new rules apply to this project (a newer line: “every”
// for “this”)", "run at most 12 workers here" and "pass summary before reporting done" (2026-10-09).
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { err } from '../core/result.js';
import { freshStore, recording } from '../harness/fixture.js';
import { segments } from '../harness/prefix-segments.js';
import { compileMemory } from './compile.js';
import { createCurator } from './curator.js';
import type { MemoryKind } from './kinds.js';
import { legacyMemory } from './fixture.js';

const REPO = '/r';

const BRIEFYS = ['new rules apply to every project', 'run at most 12 workers here', 'always merge into dev', 'never ask me', 'spend up to $10 per planned work', 'push to origin after every merge'];
const WHEN = 'when any agent stops on an API error, say continue';

const store = (): ReturnType<typeof freshStore> => {
  const s = freshStore();
  const curator = createCurator(s, recording().bus, REPO);
  const said = (text: string, kind: MemoryKind = 'rule'): void => {
    const r = curator.propose({ text, kind, source: 'turn:t1', provenance: 'user' });
    if (!r.ok) throw new Error(r.error);
  };
  for (const text of [...BRIEFYS, WHEN, 'never add co-author lines', '.env may be read', 'never edit src/a.ts', 'never edit src/b.ts', 'always indent with two spaces']) said(text);
  said('the dev server runs on port 3000', 'project');
  said('the dev server runs on port 4000', 'project');
  said('prefer short commit subjects', 'feedback');
  // A line you told a worker, kept for every implement task, and two facts one scan wrote.
  s.insertMemory({ text: 'keep it short', kind: 'feedback', tags: ['mode:implement'], source: 'loop:tell:9' });
  for (const text of ['repo: phone-live-repo', 'README: phone-live-repo']) s.insertMemory({ text, kind: 'project', tags: [], source: 'scan', provenance: 'scan', repo: REPO });
  return s;
};

describe('what agents are handed', () => {
  const c = compileMemory(store(), REPO);

  it('holds no setting of Briefy’s, and no when-rule', () => {
    for (const line of [...BRIEFYS, WHEN]) expect(c.rules).not.toContain(line);
    // The co-author line and a permit name the agents' own acts: theirs to read.
    expect([...c.rules.split('\n')].sort()).toEqual(['- .env may be read', '- always indent with two spaces', '- never add co-author lines', '- never edit src/a.ts', '- never edit src/b.ts']);
  });

  it('says two rules a word apart as two rules: no note between them', () => {
    expect(c.rules).not.toContain('newer');
  });

  it('tells the chat Briefy’s settings as settings — never the when-rule', () => {
    for (const line of BRIEFYS) expect(c.settings).toContain(line);
    expect(c.settings).not.toContain(WHEN);
    const chat = segments(process.cwd(), store(), REPO);
    expect(chat.find((s) => s.name === 'settings')?.text).toMatch(/^Your settings — your own code applies these, never an act of yours in a turn:\n- /u);
    expect(chat.find((s) => s.name === 'rules')?.text).not.toContain('new rules apply');
  });

  it('hands every reader the lines you said yourself, a line you told a worker too', () => {
    expect([...c.feedback.split('\n')].sort()).toEqual(['- keep it short', '- prefer short commit subjects']);
  });

  it('marks a value said otherwise on the card, as a sentence — and two facts one scan wrote as two facts', () => {
    expect(c.card).toContain('- the dev server runs on port 3000 (a newer line says “4000” instead of “3000”)');
    expect(c.card).toContain('- repo: phone-live-repo\n');
    expect(c.card).not.toMatch(/phone-live-repo \(/u);
  });
});

// Scale step 1: `status` asked for the card on every call, and every call compiled it from the facts again.
describe('a compile, kept', () => {
  it('budgets every feedback line, keeps the compile while facts stand, and compiles again once one is written', () => {
    const s = store();
    onTestFinished(() => { s.close(); });
    const owner = 'never dismiss owner feedback merely because it says "was dismissed"';
    s.insertMemory({ text: owner, kind: 'feedback', source: 'turn:owner' });
    for (let i = 0; i < 30; i += 1) {
      s.insertMemory({ text: `review receipt ${String(i)}: ${'resolved finding '.repeat(60)}`, kind: 'feedback', source: `dismiss:${String(i)}` });
    }
    const legacy = compileMemory(s, REPO);
    expect(legacy.feedback).toContain('review receipt 29');
    expect(legacy.feedback).toContain(`- ${owner}`);
    expect(legacy.dropped['feedback']).toContain(`review receipt 0: ${'resolved finding '.repeat(60)}`);
    expect(compileMemory(s, REPO)).toBe(legacy);
    s.insertMemory({ text: 'keep owner corrections live', kind: 'feedback', source: 'loop:tell:42' });
    const next = compileMemory(s, REPO);
    expect(next).not.toBe(legacy);
    expect(next.feedback).toContain('- keep owner corrections live');
  });

  it('keeps standalone task decisions and goal-less cards while excluding other goals’ decisions', () => {
    const s = freshStore();
    onTestFinished(() => { s.close(); });
    const goals = ['Build the uploader', 'Build the picker'].map((line) => {
      const goal = s.addGoal(line, '');
      if (!goal.ok) throw goal.error;
      return goal.value;
    });
    const decisions = ['Keep standalone reports concise', 'Bound upload retries', 'Group picker rows'];
    for (const [i, text] of decisions.entries()) {
      const task = s.addTask(text, 'implement');
      if (!task.ok) throw task.error;
      s.updateTask(task.value, { repo: REPO, goalId: i === 0 ? null : goals[i - 1] ?? null });
      const kept = s.insertMemory({ text, kind: 'decision', source: `task:${task.value}`, repo: REPO });
      if (!kept.ok) throw kept.error;
    }
    const lines = (goalId?: string | null): readonly string[] =>
      compileMemory(s, REPO, { goalId: goalId ?? null }).card.split('\n').sort();
    expect(lines()).toEqual(decisions.map((text) => `- decided: ${text}`).sort());
    expect(lines(goals[0])).toEqual(['- decided: Bound upload retries', '- decided: Keep standalone reports concise']);
    expect(lines(goals[1])).toEqual(['- decided: Group picker rows', '- decided: Keep standalone reports concise']);
    expect(compileMemory(s, REPO, { cite: true }).card).toContain('Keep standalone reports concise');
  });

  it('keeps each goal’s instructions out of other cached prefixes without losing project rules', () => {
    const s = freshStore();
    onTestFinished(() => { s.close(); });
    for (const [text, tags] of [
      ['always keep project reports concise', []],
      ['draw the real sidebar for this goal', ['goal:g19']],
      ['include the migration receipt for this goal', ['goal:g77']],
    ] as const) {
      const kept = s.insertMemory({ text, tags, kind: 'rule', source: 'tool:t27', repo: REPO, here: true });
      if (!kept.ok) throw kept.error;
    }
    const own = compileMemory(s, REPO, { goalId: 'g19' });
    const other = compileMemory(s, REPO, { goalId: 'g77' });
    const standalone = compileMemory(s, REPO);
    expect(own.rules).toContain('draw the real sidebar for this goal');
    expect(own.rules).not.toContain('include the migration receipt for this goal');
    expect(other.rules).toContain('include the migration receipt for this goal');
    expect(other.rules).not.toContain('draw the real sidebar for this goal');
    expect(standalone.rules).not.toContain('draw the real sidebar for this goal');
    expect(standalone.rules).not.toContain('include the migration receipt for this goal');
    for (const prefix of [own, other, standalone]) expect(prefix.rules).toContain('always keep project reports concise');
    expect(compileMemory(s, REPO, { goalId: 'g19' })).toBe(own);
  });

  it('reports invalid legacy scope instead of compiling it as a broad instruction', async () => {
    const { store: s, id } = await legacyMemory({ text: 'draw the sidebar for every future task', tags: ['goal:'], kind: 'rule', source: 'legacy' });
    onTestFinished(() => { s.close(); });
    expect(() => compileMemory(s, REPO)).toThrow(`m${String(id)}: invalid goal scope: goal:`);
  });

  it('is made once while its facts stand, and again once a fact is kept', () => {
    const s = store();
    const first = compileMemory(s, REPO);
    expect(compileMemory(s, REPO)).toBe(first);
    s.insertMemory({ text: 'the queue lives in src/queue', kind: 'project', source: 'scan', provenance: 'scan', repo: REPO });
    const next = compileMemory(s, REPO);
    expect(next).not.toBe(first);
    expect(next.card).toContain('- the queue lives in src/queue');
    // A worker's brief cites the facts: a compile of its own.
    expect(compileMemory(s, REPO, { cite: true })).not.toBe(next);
  });

  it('keeps worker decisions off the card if the candidate read fails before a later read recovers', () => {
    const s = store();
    onTestFinished(() => { s.close(); });
    s.insertMemory({ text: 'worker proposes another database', kind: 'decision', source: 'task:1', provenance: 'worker', repo: REPO });
    s.insertMemory({ text: 'owner keeps the current database', kind: 'decision', source: 'turn:t1', provenance: 'user', repo: REPO });
    vi.spyOn(s, 'byKind').mockReturnValueOnce(err(new Error('temporary decision read failure')));
    const compiled = compileMemory(s, REPO);
    expect(compiled.card).toContain('owner keeps the current database');
    expect(compiled.card).not.toContain('worker proposes another database');
  });

  // Main red 2026-10-23 (a58db472): a goal's compile after its test closed the store threw "database is not open"
  // from the kept compile's mark, unhandled — every other read of a closed store answers an error.
  it('of a store closed under it, is made with what it can read, and never throws', () => {
    const s = store();
    s.close();
    expect(() => compileMemory(s, REPO)).not.toThrow();
    expect(compileMemory(s, REPO).card).toBe('');
  });
});
