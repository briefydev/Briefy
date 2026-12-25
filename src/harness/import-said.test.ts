// `/import` (task row 52): what you taught your own CLIs, shown on a card before a word of it is kept, then kept
// through the curator — the one writer — and said back as kept, already known and not kept.
import type { Asker } from './ask.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BRIEF } from '../core/budgets.js';
import { compileMemory } from '../memory/compile.js';
import { createCurator, forOwner, type Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import { keptHere } from '../memory/store-repo.js';
import { listMemories } from '../memory/view.js';
import { tempDir } from '../workers/fixture.js';
import { writeRulesFiles } from '../workers/rules-files.js';
import type { TaughtHere } from '../workers/taught.js';
import { buildBrief } from './brief.js';
import { bootHarness } from './fixture.js';
import type { ContextServer } from '../workers/context-servers.js';
import type { ContextDeps } from './context-said.js';
import { importSaid, taughtLines } from './import-said.js';

const REPO = '/r/app';
const OTHER = '/r/site';

/** What the readers found: the repo's own file, a global one that repeats a line of it, and two notes a CLI kept for
 *  the repo. The repo's file and the notes are taught for it alone (`here`); yours holds everywhere (row 53). */
const FOUND: TaughtHere = {
  taught: [
    { place: '~/r/app/AGENTS.md', file: '~/r/app/AGENTS.md', text: '# How we work\n\nDo not touch plan.md.\n\n- Tests need the database\n  running first.\n- !!! ???', kind: 'rule', here: true },
    { place: '~/.codex/AGENTS.md', file: '~/.codex/AGENTS.md', text: 'Answers stay short.\n\nDo not touch plan.md.', kind: 'rule', here: false },
    { place: '~/.cli/memory', file: '~/.cli/memory/role.md', text: 'The owner builds terminal UIs', kind: 'user', here: true },
    { place: '~/.cli/memory', file: '~/.cli/memory/tracker.md', text: 'Bugs live in the INGEST issue tracker', kind: 'reference', here: true },
  ],
  left: ['3 project notes in ~/.cli/memory — work in flight, which goes stale'],
};

type Card = { readonly text: string; readonly options: readonly string[] };

/** A harness whose curator writes for this repo, and a card that answers `answer` and keeps what it was shown. */
const standing = (answer: string, here?: true): { readonly curator: Curator; readonly store: Store; readonly cards: Card[]; readonly ask: Asker['ask'] } => {
  const h = bootHarness();
  const cards: Card[] = [];
  return {
    curator: createCurator(h.store, h.bus, REPO),
    store: h.store,
    cards,
    ask: (text, options, extra) => {
      cards.push({ text, options });
      if (here === true) extra?.answeredHere?.();
      return Promise.resolve(answer);
    },
  };
};

/** The context servers kept in a config, as the command reads and writes them. */
const serversOf = (servers: readonly ContextServer[] = []): { readonly context: ContextDeps; readonly kept: () => readonly ContextServer[] } => {
  let kept = servers;
  return { context: { servers: () => kept, keep: (next) => { kept = next; return Promise.resolve(); } }, kept: () => kept };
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
  it('shows every line on a card first with the kind it is kept as, and keeps nothing when the answer is no', async () => {
    const s = standing('not now');
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => FOUND });
    expect(s.cards.map((c) => c.options)).toEqual([['import', 'not now']]);
    const card = s.cards[0]?.text ?? '';
    // Each place says where its lines will hold: the repo's own file and the notes kept for it, here alone (row 53).
    for (const line of ['~/r/app/AGENTS.md — kept for app', '  rule · Tests need the database running first.', '~/.codex/AGENTS.md — kept everywhere', '  rule · Answers stay short.', '  rule · Do not touch plan.md.', '~/.cli/memory — kept for app', '  user · The owner builds terminal UIs', '  reference · Bugs live in the INGEST issue tracker', 'left out: 3 project notes in ~/.cli/memory — work in flight, which goes stale', 'no file of yours is changed']) {
      expect(card, line).toContain(line);
    }
    // The same line taught in two places is one line to keep, shown once — and where your own file says it too, it is
    // yours and holds everywhere, under that file.
    expect(card.split('Do not touch plan.md.')).toHaveLength(2);
    expect(card.indexOf('  rule · Do not touch plan.md.')).toBeGreaterThan(card.indexOf('~/.codex/AGENTS.md'));
    expect(listMemories(s.store)).toEqual([]);
    expect(said).toBe('nothing was kept — what you taught stays only where you wrote it');
  });

  it('keeps each line through the curator and says what came of each', async () => {
    const s = standing('import');
    const typed = s.curator.propose({ text: 'Answers stay short.', kind: 'rule', source: 'turn:t1' });
    expect(typed.ok && typed.value.id).toBe(1);
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => FOUND });
    const rows = listMemories(s.store);
    const of = (text: string): unknown => rows.find((m) => m.text === text);
    // A line of your own file holds everywhere; one of the repo's file, for the repo alone.
    expect(of('Do not touch plan.md')).toMatchObject({ kind: 'rule', why: '', provenance: 'user', source: 'import:~/.codex/AGENTS.md', repo: null, expiresAt: null });
    expect(of('Tests need the database running first')).toMatchObject({ kind: 'rule', source: 'import:~/r/app/AGENTS.md', repo: REPO });
    expect(of('The owner builds terminal UIs')).toMatchObject({ kind: 'user', source: 'import:~/.cli/memory/role.md', repo: REPO });
    expect(of('Bugs live in the INGEST issue tracker')).toMatchObject({ kind: 'reference', source: 'import:~/.cli/memory/tracker.md', repo: REPO });
    expect(rows).toHaveLength(5);
    expect(said.split('\n').slice(0, 2)).toEqual(['imported what your CLIs were taught: 4 kept · 1 already known · 1 not kept — /memory lists them, /forget <id> takes one back', 'in a brief: 2 of 2 rules · 1 of 1 lines about you']);
    expect(said).toContain('kept m3 everywhere: Do not touch plan.md — every worker and the chat are told it');
    expect(said).toContain('kept m2 for app: Tests need the database running first — every worker and the chat are told it');
    expect(said).toContain('already known (m1): Answers stay short.');
    expect(said).toContain('not kept: !!! ??? — no letters or digits in that');
  });

  it('keeps the lines as the person’s own on a yes at their terminal here, and on one from elsewhere keeps them all the same and says they are not', async () => {
    for (const [here, owner] of [[true, true], [undefined, undefined]] as const) {
      const s = standing('import', here);
      const said = await importSaid({ repo: REPO, store: s.store, curator: forOwner(s.curator, s.store), asker: { ask: s.ask }, context: serversOf().context, taught: () => FOUND });
      expect(listMemories(s.store).map((m) => m.owner)).toEqual([owner, owner, owner, owner, owner]);
      expect(said.split('\n').filter((l) => l.startsWith('These lines count as yours only once'))).toHaveLength(here === true ? 0 : 1);
    }
  });

  it('shows what was kept before anybody was asked who keeps a line, and makes it the person’s as it stands on a yes at their terminal here alone', async () => {
    for (const [here, told, says] of [[true, ['decide by numbers', 'deploy on fridays'], 'counted as yours from now on: m1, m2'], [undefined, [], 'not counted as yours yet: m1, m2 — run /import']] as const) {
      const s = standing('mine', here), before = { owner: true, before: true } as const;
      s.store.insertMemory({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', why: 'the team is in', ...before });
      s.store.insertMemory({ text: 'decide by numbers', kind: 'user', source: 'turn:t1', provenance: 'chat', ...before });
      s.store.insertMemory({ text: 'the api has no tests', kind: 'project', source: 'task:7', provenance: 'worker', repo: REPO, ...before });
      s.store.insertMemory({ text: 'kept by another', kind: 'rule', source: 'turn:t2' });
      // Learned from a pull request or a review, whoever approved it.
      for (const [i, source] of ['github:pr-12', 'github:pr#5 @ana', 'dismiss:7'].entries()) s.store.insertMemory({ text: `taught by a review ${String(i)}`, kind: 'feedback', source, ...before });
      const run = (): Promise<string> => importSaid({ repo: REPO, store: s.store, curator: forOwner(s.curator, s.store), asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught: [], left: [] }) });
      const said = await run(), card = s.cards[0]?.text ?? '';
      expect(card.split('\n').filter((l) => l.startsWith('  m'))).toEqual(['  m1 rule · deploy on fridays — why: the team is in · from turn:t1', '  m2 user · decide by numbers · from turn:t1']);
      expect(said).toContain(says);
      expect(listMemories(keptHere(s.store, REPO)).map((m) => m.text).sort()).toEqual(told);
      expect(s.store.memoryById(1)).toMatchObject({ ok: true, value: { why: 'the team is in' } });
      // Once they are the person's there is nothing left to ask.
      expect((await run()).startsWith('nothing to import')).toBe(here === true);
    }
  });

  it('lists the context servers not recorded as the person’s, and marks them only on a yes at their own terminal here', async () => {
    const code = { name: 'code', command: ['index-server', '--stdio'], url: '' }, hosted = { name: 'hosted', command: [], url: 'https://context.example/mcp' }, theirs = { ...hosted, name: 'theirs', here: true } as const;
    for (const here of [undefined, true] as const) {
      const s = standing('mine', here), held = serversOf([code, hosted, theirs]);
      const said = await importSaid({ repo: REPO, store: s.store, curator: forOwner(s.curator, s.store), context: held.context, taught: () => ({ taught: [], left: [] }), asker: { ask: async (text, options, extra) => {
        // One of them is replaced while the card is up: what is there now was not shown.
        await held.context.keep([code, { ...hosted, url: 'https://other.example/mcp' }, theirs]);
        return s.ask(text, options, extra);
      } } });
      expect(s.cards.map((c) => c.text.split('\n').filter((line) => line.startsWith('  ')))).toEqual([['  code → index-server --stdio', '  hosted → https://context.example/mcp']]);
      expect(held.kept().map((each) => [each.name, each.here])).toEqual([['code', here], ['hosted', undefined], ['theirs', true]]);
      expect(said.split('\n')).toEqual([...(here === true ? ['counted as yours from now on: code'] : []), `not counted as yours yet: ${here === true ? '' : 'code, '}hosted — run /import and answer it in Briefy’s own terminal window on this machine`]);
    }
  });

  it('asks of the lines kept before apart from what the CLIs were taught, so a yes to either says nothing of the other', async () => {
    for (const [yes, before, imported] of [['mine', undefined, false], ['import', true, true]] as const) {
      const s = standing(yes, true);
      s.store.insertMemory({ text: 'deploy on fridays', kind: 'rule', source: 'turn:t1', owner: true, before: true });
      await importSaid({ repo: REPO, store: s.store, curator: forOwner(s.curator, s.store), asker: { ask: s.ask }, context: serversOf().context, taught: () => FOUND });
      expect(s.cards.map((c) => c.options)).toEqual([['mine', 'not now'], ['import', 'not now']]);
      expect(s.cards.map((c) => c.text.includes('deploy on fridays'))).toEqual([true, false]);
      const row = s.store.memoryById(1);
      expect(row.ok && row.value?.before).toBe(before);
      expect(listMemories(s.store).some((m) => m.source.startsWith('import:'))).toBe(imported);
    }
  });

  it('forgets a line its file no longer says, on the card first, and no line of another file or of yours', async () => {
    const s = standing('import');
    const file = (name: string, text: string): TaughtHere['taught'][number] => ({ place: name, file: name, text, kind: 'rule', here: true });
    const run = (taught: TaughtHere['taught']): Promise<string> => importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught, left: [] }) });
    s.curator.propose({ text: 'Deploys go out on Mondays.', kind: 'rule', source: 'turn:t1' });
    await run([file('A.md', 'Tests run on node 20.\n\nNever touch plan.md.'), file('B.md', 'Logs go to the vault.')]);
    const old = listMemories(s.store).find((m) => m.text === 'Tests run on node 20')?.id;
    const said = await run([file('A.md', 'Tests run on node 24.\n\nNever touch plan.md.')]);
    expect(s.cards[1]?.text).toContain(`forgotten, as its file no longer says it: m${String(old)} Tests run on node 20`);
    expect(said).toContain(`forgotten, as its file no longer says it (m${String(old)}): Tests run on node 20`);
    expect(listMemories(s.store).map((m) => m.text).sort()).toEqual(['Deploys go out on Mondays', 'Logs go to the vault', 'Never touch plan.md', 'Tests run on node 24']);
    // A file left with no line of its own teaches none.
    await run([file('A.md', '# Nothing here')]);
    expect(listMemories(s.store).map((m) => m.text).sort()).toEqual(['Deploys go out on Mondays', 'Logs go to the vault']);
  });

  it('leaves a line you said yourself, whatever its file drops: typed after the import, or by correcting another to it', async () => {
    const s = standing('import');
    const run = (text: string): Promise<string> => importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught: [{ place: 'A.md', file: 'A.md', text, kind: 'rule', here: true }], left: [] }) });
    await run('Never touch plan.md.\n\nTests run on node 20.\n\nLogs go to the vault.');
    // A line you type is kept by the chat, in its own word; one a worker reports is not yours.
    s.curator.propose({ text: 'never touch plan.md', kind: 'rule', source: 'turn:t2', provenance: 'chat' });
    const old = s.curator.propose({ text: 'Tests run on node 18.', kind: 'rule', source: 'turn:t3', provenance: 'chat' });
    s.curator.propose({ text: 'Tests run on node 20.', kind: 'rule', source: 'turn:t4', provenance: 'chat', replaces: old.ok ? old.value.id : 0 });
    s.curator.propose({ text: 'Logs go to the vault.', kind: 'rule', source: 'task:7', provenance: 'worker' });
    await run('Deploys go out on Mondays.');
    expect(listMemories(s.store).map((m) => [m.text, m.source]).sort()).toEqual([['Deploys go out on Mondays', 'import:A.md'], ['Never touch plan.md', 'you'], ['Tests run on node 20', 'you']]);
  });

  it('forgets nothing when the answer is no', async () => {
    const s = standing('not now');
    s.curator.propose({ text: 'Tests run on node 20.', kind: 'rule', source: 'import:A.md', here: true });
    await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught: [{ place: 'A.md', file: 'A.md', text: 'Tests run on node 24.', kind: 'rule', here: true }], left: [] }) });
    expect(listMemories(s.store).map((m) => m.text)).toEqual(['Tests run on node 20']);
  });

  // A segment of the brief keeps its newest lines first, and an import is newer than every line you typed: sixty
  // imported notes took the feedback cap, and every brief and every checkout's rules file lost your own words.
  it('never pushes a line you typed out of the brief: what it imports ranks below yours', async () => {
    const s = standing('import');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 60_000);
    s.curator.propose({ text: 'Say the result first, then the details.', kind: 'feedback', source: 'turn:t1' });
    clock.mockRestore();
    const notes = Array.from({ length: 60 }, (_, i) => ({ place: '~/.cli/memory', file: `~/.cli/memory/n${String(i)}.md`, text: `Before step ${String(i)} of a release, run check ${String(i)} and read its whole output first.`, kind: 'feedback' as const, here: true }));
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught: notes, left: [] }) });
    const { feedback } = compileMemory(s.store, REPO);
    expect(feedback).toContain('- Say the result first, then the details\n');
    expect(feedback).toContain('run check 59');
    // …and the answer says how many of them a brief carries, out of how many, and why the rest wait (row 53).
    const imported = listMemories(s.store, { kind: 'feedback', repo: REPO }).filter((m) => m.source.startsWith('import:'));
    const fit = imported.filter((m) => feedback.split('\n').includes(`- ${m.text}`)).length;
    expect([imported.length, fit < imported.length]).toEqual([60, true]);
    expect(said.split('\n')[1]).toBe(`in a brief: ${String(fit)} of 60 feedback lines (${String(BRIEF.feedback)}-token cap) — what you typed goes first`);
  });

  // Rules, feedback and who you are were global by kind, so a line of this repo's own instruction file, or a CLI's note
  // kept for it, reached every other repo's briefs (row 53). Kept for this repo, it reaches this repo's alone.
  it('keeps what this repo taught for it alone and yours everywhere: no other repo’s compile, brief or rules file carries it', async () => {
    const s = standing('import');
    await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => FOUND });
    for (const [repo, carries] of [[REPO, true], [OTHER, false]] as const) {
      const c = compileMemory(s.store, repo);
      const compiled = [c.rules, c.card, c.feedback, c.profile].join('\n');
      const brief = buildBrief(s.store, { line: 'file the crash in the INGEST issue tracker', repo }).text;
      const dir = await tempDir();
      expect((await writeRulesFiles(c, dir, 'app')).ok).toBe(true);
      const file = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
      expect([compiled.includes('Do not touch plan.md'), file.includes('Do not touch plan.md')], repo).toEqual([true, true]);
      expect([compiled.includes('Tests need the database'), compiled.includes('The owner builds'), file.includes('Tests need the database'), brief.includes('Bugs live in')], repo).toEqual([carries, carries, carries, carries]);
    }
  });

  it('reads nothing in a folder that is not a repo', async () => {
    const s = standing('import');
    const said = await importSaid({ repo: '', store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => { throw new Error('read'); } });
    expect(said).toBe('this folder is not a git repo — /import reads what your CLIs were taught for a repo; start briefy inside one');
    expect(s.cards).toEqual([]);
  });

  it('raises no card when nothing was taught, and says what it left out', async () => {
    const s = standing('import');
    const said = await importSaid({ repo: REPO, store: s.store, curator: s.curator, asker: { ask: s.ask }, context: serversOf().context, taught: () => ({ taught: [], left: FOUND.left }) });
    expect(said).toBe('nothing to import: no instruction file of yours here or in your CLIs’ homes, and no note of theirs for this repo · left out: 3 project notes in ~/.cli/memory — work in flight, which goes stale');
    expect(s.cards).toEqual([]);
  });
});
