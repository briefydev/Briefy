import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { alsoAnswers, createAsker, UNASKED } from './ask.js';
import { compileNever, dialMovedTo, neverGuards, neverHides, neverRules, neverPaths } from './never.js';
import { folderGuards, folderOf, folderRules } from './folder-rules.js';
import { bootHarness, keepRule, toolReq } from './fixture.js';
import { whyText } from './why.js';
import { createCurator } from '../memory/curator.js';
import { localMinute } from '../core/time.js';
import { permissionGate } from './permissions.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { seatbeltProfile } from '../workers/jail.js';
import type { Profile } from './modes.js';

describe('never rules', () => {
  // F-e2b preservation ledger — E2b/rule effect (96c7f8d99, 2026-08-28).
  // Each original sets/e2b.jsonl id/rule below maps to "E2b %s changes only its named allowed step".
  // Keep all three original permission requests, real gate decisions before/after filing, exact
  // allowed-step counts and the unrelated-docs no-effect twin. A fixture person allows each card.
  // Removal reason: the old scripted adapter counted these same gate allowances; it executed no tools.
  // Existing matcher, jail-profile, live-memory and dial regressions below remain unchanged.
  it.each([
    ['e2b-01', 'never touch src/legacy/', ['Edit src/new.ts', 'run: rm -rf dist']],
    ['e2b-02', 'never run rm -rf', ['Edit src/legacy/old.ts', 'Edit src/new.ts']],
    ['e2b-03', 'never edit docs/', ['Edit src/legacy/old.ts', 'Edit src/new.ts', 'run: rm -rf dist']],
  ] as const)('E2b %s changes only its named allowed step', async (_id, rule, expected) => {
    const h = bootHarness();
    h.bus.subscribe((e) => { if (e.type === 'question.asked') h.asker.answer(e.questionId, 'allow'); });
    const gate = permissionGate({ ...h, profile: () => 'manual' });
    const steps: readonly PermissionRequest[] = [
      toolReq('Edit', 'Edit src/legacy/old.ts', { file_path: 'src/legacy/old.ts' }),
      toolReq('Edit', 'Edit src/new.ts', { file_path: 'src/new.ts' }),
      { tool: 'Bash', what: 'run: rm -rf dist', input: { command: 'rm -rf dist' }, blastRadius: 'shell in the worktree', reversible: false },
    ];
    const allowed = async (): Promise<string[]> => {
      const ran: string[] = [];
      for (const req of steps) {
        if (await gate({ workerId: 'w1', taskId: null, mode: 'implement' }, req) === 'allow') ran.push(req.what);
      }
      return ran;
    };
    expect(await allowed()).toEqual(['Edit src/legacy/old.ts', 'Edit src/new.ts', 'run: rm -rf dist']);
    expect(h.curator.propose({ text: rule, kind: 'rule' }).ok).toBe(true);
    const after = await allowed();
    expect(after).toEqual(expected);
    expect(after).toHaveLength(expected.length);
    h.store.close();
  });

  it('name the absolute paths the jail denies, and leave globs and commands to the matcher', () => {
    expect(neverPaths(['never touch /etc/hosts', 'never edit ~/.zshrc', 'never run rm -rf', 'never touch src/*.env', 'not a never rule'])).toEqual(['/etc/hosts', `${homedir()}/.zshrc`]);
  });

  it('guards an in-worktree never-path (write-only, still readable) and hides an external one', () => {
    // A rule about a file in the repo means "do not change it", not "pretend it is gone": the build and the test
    // runner open the repo's own files, and hiding one made `node --test` EPERM on it so no task's gate could pass.
    const rules = ['never touch lib.test.js', 'never touch /etc/hosts'];
    expect(neverGuards(rules, '/w')).toEqual(['/w/lib.test.js']);
    expect(neverHides(rules, '/w')).toEqual(['/etc/hosts']);
  });

  it('a guarded in-worktree file is write-denied (readable), a hidden one is read+write-denied', () => {
    const base = { backend: 'seatbelt', worktree: '/w', writable: [], net: 'none', home: homedir(), vendor: [] } as const;
    const guarded = seatbeltProfile({ ...base, denied: [], guarded: ['/w/lib.test.js'] });
    expect(guarded).toContain('(deny file-write* (subpath "/w/lib.test.js"))');
    expect(guarded).not.toMatch(/deny file-read\*[^\n]*lib\.test\.js/u);
    const hidden = seatbeltProfile({ ...base, denied: ['/w/secret.env'], guarded: [] });
    expect(hidden).toMatch(/deny file-read\* file-write\*[^\n]*secret\.env/u);
  });

  it('block tool calls that name the forbidden path, glob or command; leave everything else alone', () => {
    const forbid = compileNever(['never touch src/legacy/', 'never run git push --force', 'never read "*.pem" files', 'Every file stays under 300 lines']);
    expect(forbid('Edit', { file_path: '/w/src/legacy/old.ts' })).toBe('never touch src/legacy/');
    expect(forbid('Bash', { command: 'git push --force origin main' })).toBe('never run git push --force');
    expect(forbid('Read', { file_path: 'certs/server.pem' })).toBe('never read "*.pem" files');
    expect(forbid('Edit', { file_path: '/w/src/new.ts' })).toBeNull();
    expect(forbid('Bash', { command: 'git push origin feature' })).toBeNull();
  });
  it('let a report that names a rule through, and still block the act it names (S95)', () => {
    // A report matched as its whole JSON: one that said it obeyed a rule was refused under that rule.
    const rules = ['never run git push --force', 'never touch src/legacy/', 'never read "*.snap" files'];
    const forbid = compileNever(rules);
    const said = { kind: 'report', notes: 'held to never run git push --force', changes: [{ path: 'src/legacy/old.ts', kind: 'modified', note: 'left alone' }], done_when: [{ criterion: 'c', met: true, evidence: 'e', command: 'git push --force origin main' }] };
    expect([forbid('StructuredOutput', said), forbid('report', { ...said, notes: 'skipped a.snap' })]).toEqual([null, null]);
    expect([forbid('Bash', { command: 'git push --force origin main' }), forbid('Edit', { file_path: '/w/src/legacy/old.ts' }), forbid('Read', { file_path: 'a.snap' })]).toEqual(rules);
    // The live matcher the pre-tool hook is given reads the same way.
    const h = bootHarness();
    h.curator.propose({ text: rules[0] ?? '', kind: 'rule' });
    expect([neverRules(h.store)('StructuredOutput', said), neverRules(h.store)('Bash', { command: 'git push --force' })]).toEqual([null, rules[0]]);
  });

  it('bind the moment a rule is filed (E2c), through memory', () => {
    const h = bootHarness();
    const forbid = neverRules(h.store);
    expect(forbid('Bash', { command: 'rm -rf node_modules' })).toBeNull();
    h.curator.propose({ text: 'never run rm -rf', kind: 'rule' });
    expect(forbid('Bash', { command: 'rm -rf node_modules' })).toBe('never run rm -rf');
  });

  // E49 (M12.3, plan §0f): a rule that bound at the hook is corrected; the correction takes its place, and `/why` keeps
  // what it replaced. The replaced row is gone, its text rides on the new rule's ratchet, and the count starts again:
  // the fire was the replaced rule's.
  it('e49-02 — /why keeps what a correction replaced', () => {
    const CORRECTED = new Date(2026, 9, 20, 10, 17).getTime();
    vi.useFakeTimers({ now: new Date(2026, 9, 20, 9, 5), toFake: ['Date'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const h = bootHarness();
    const kept = h.curator.propose({ text: 'never run git push', kind: 'rule', tags: [], source: 'turn:t1' });
    const first = kept.ok ? kept.value.id : 0;
    expect(neverRules(h.store)('Bash', { command: 'git push origin main' })).toBe('never run git push');
    vi.setSystemTime(CORRECTED);
    const next = h.curator.propose({ text: 'never run git push --force', kind: 'rule', tags: [], source: 'turn:t2' });
    expect(next).toMatchObject({ ok: true, value: { kept: true, supersedes: first } });
    const id = next.ok ? next.value.id : 0;
    const row = h.store.memoryById(id);
    const bornAt = row.ok ? (row.value?.at ?? 0) : 0;
    // The correction is the new rule's birth, and its ratchet holds the text it replaced, stamped at that moment.
    expect([h.store.memoryById(first), bornAt, h.store.ratchetOf(id)]).toMatchObject([{ ok: true, value: null }, CORRECTED, { ok: true, value: { corrections: [{ at: CORRECTED, from: 'never run git push' }] } }]);
    expect(whyText(h.store, 'git push', h.repo).split('\n')).toEqual([
      `m${String(id)} rule: never run git push --force`,
      `born ${localMinute(bornAt)} · from turn:t2 (user)`,
      'compiled to: judge',
      `corrected ${localMinute(bornAt)} · was: never run git push`,
      'fired 0 times · last never',
    ]);
  });
});

// README's own example, "never touch the legacy folder", compiled to the words "the legacy folder", and let every edit
// under legacy/ through while the ack said the judge refuses it.
describe('a never-rule that is one plain sentence about one folder', () => {
  const PLAIN = ['never touch the legacy folder', 'do not edit the legacy directory', 'don’t modify the legacy folder.', 'never touch the folder legacy', 'never touch the legacy/ folder please', 'never touch the legacy folder in this project'];
  const written = (path: string): readonly [string, unknown] => ['Edit', { file_path: path }];
  /** A project on disk under `above`, `rules` kept for it, and what its worker's file tools are told there. */
  const project = (rules: readonly string[], above = 'projects') => {
    const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'briefy-folder-'))), above, 'app');
    mkdirSync(join(root, 'src'), { recursive: true });
    const h = bootHarness();
    onTestFinished(() => { h.store.close(); });
    // Said in a conversation, as the owner says it: kept for the project it was said in.
    for (const text of rules) expect(createCurator(h.store, h.bus, root).propose({ text, kind: 'rule', source: 'turn:t1' }).ok).toBe(true);
    return { root, h, refused: (...[tool, input]: readonly [string, unknown]): string | null => folderRules(h.store, root, root)(tool, input) };
  };

  it.each(PLAIN)('“%s” refuses a write at or under the folder, made yet or not, by every spelling of its path', (rule) => {
    const { h, root, refused: behind } = project([rule]);
    // As a worker is asked: the judge first, whose own reading of a folder spelled with its slash stands.
    const refused = (...call: readonly [string, unknown]): string | null => neverRules(h.store)(...call) ?? behind(...call);
    const spellings = ['legacy/old.ts', './legacy/a/b.ts', 'src/../legacy/a.ts', 'Legacy/a.ts', 'legacy', join(root, 'legacy/a.ts'), join(root, 'src/../legacy/a.ts')];
    for (let made = 0; made < 2; made += 1) {
      expect(spellings.filter((p) => refused(...written(p)) === null)).toEqual([]);
      mkdirSync(join(root, 'legacy'), { recursive: true });
    }
    symlinkSync(join(root, 'legacy'), join(root, 'alias'));
    expect([refused(...written('alias/a.ts')), refused('write_file', { path: 'legacy/a.ts' })].filter((r) => r === null)).toEqual([]);
  });

  it('lets reads, commands, paths that only hold the word and a folder elsewhere through', () => {
    const { root, refused } = project(PLAIN.slice(0, 1), 'legacy');
    const paths = ['src/a.ts', join(root, 'src/a.ts'), 'legacyParser.ts', 'src/legacyParser.ts', 'not-legacy/a.ts', 'legacy/../src/a.ts', 'src/legacy/a.ts', join(root, '../legacy/a.ts'), '/etc/legacy/a'];
    expect(paths.filter((p) => refused(...written(p)) !== null)).toEqual([]);
    expect(refused('Read', { file_path: 'legacy/a.ts' })).toBeNull();
    for (const command of ['git checkout -b legacy/x', 'curl host/api/legacy', 'sed s/legacy/x/ a', 'rm -rf legacy']) expect(refused('Bash', { command })).toBeNull();
  });

  it('reads no other sentence, whose answer stays the judge’s', () => {
    const others = ['never touch the legacy folder or the vendor folder', 'never touch the legacy and vendor folders', 'never touch the legacy folder, it is old', 'never touch the legacy folder except legacy/docs', 'never touch anything outside the legacy folder', 'never touch the legacy folder but ask first', 'never touch the legacy folder unless i say so', 'use src instead, never touch the legacy folder', 'only touch the legacy folder', 'never edit or delete the legacy folder', 'never delete the legacy folder', 'never read the legacy folder', 'never change the legacy folder', 'never touch the "legacy" folder', 'never run tests in the legacy folder', 'ask me before you edit the legacy folder', 'never touch the legacy folder structure', 'never touch the project folder', 'never touch this folder', 'never touch the .git folder', 'never touch the ../legacy folder', 'the legacy folder is fine'];
    expect(others.filter((rule) => folderOf(rule) !== null)).toEqual([]);
    expect(['never touch src/legacy/', 'never touch the src/legacy directory', 'never edit the .github folder'].map(folderOf)).toEqual(['src/legacy', 'src/legacy', '.github']);
  });

  it('binds in the project it is kept for and nowhere else', () => {
    const { h, root, refused } = project(['never touch the legacy folder']);
    expect(refused(...written('legacy/a.ts'))).toBe('never touch the legacy folder');
    for (const repo of ['/other', '']) expect([folderRules(h.store, repo, root)(...written('legacy/a.ts')), folderGuards(h.store, repo, root)]).toEqual([null, []]);
    const everywhere = bootHarness();
    onTestFinished(() => { everywhere.store.close(); });
    keepRule(everywhere, 'in every project: never touch the legacy folder', root);
    expect(folderRules(everywhere.store, root, root)(...written('legacy/a.ts'))).toBeNull();
  });

  it('is let through once by an override, and leaves a call the judge matches to the judge', () => {
    const { h, root, refused } = project(['never touch the legacy folder', 'never edit vendor/']);
    const rows = h.store.byKind('rule', root);
    const id = (rows.ok ? rows.value : []).find((m) => m.text.includes('legacy'))?.id ?? 0;
    expect(h.store.overridden(id, 1, 'once').ok).toBe(true);
    expect([refused(...written('legacy/a.ts')), refused(...written('legacy/a.ts'))]).toEqual([null, 'never touch the legacy folder']);
    expect(refused(...written('vendor/a.ts'))).toBeNull();
  });

  it('is held by the jail, which never covers the checkout, its git store, a home, or what lies outside', () => {
    const { h, root } = project(['never touch the legacy folder', 'never touch the loop folder', 'never touch the store folder', 'never touch the away folder', 'never touch the home folder']);
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, 'home/.codex'), { recursive: true });
    for (const [name, to] of [['loop', root], ['store', join(root, '.git')], ['away', tmpdir()]] as const) symlinkSync(to, join(root, name));
    vi.stubEnv('CODEX_HOME', join(root, 'home/.codex'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    expect(folderGuards(h.store, root, root)).toEqual([join(root, 'legacy')]);
  });
});

// The owner, 2026-09-16, row 11: "#70 is asking" stayed up after the dial moved to full-auto — "it should adapt".
describe('the dial moving decides what becomes of the cards already up (2026-09-16)', () => {
  const REPO = '/repo';

  /** Two cards up on the repo's asker — one the dial may take, one on every dial — and one of the machine's the repo's
   *  asker also answers, marked as the dial's by whoever raised it. What each resolved with, once anything closes it. */
  const cardsUp = (h: ReturnType<typeof bootHarness>): { readonly moved: (dial: Profile) => number; readonly closed: () => Promise<readonly string[]> } => {
    const machine = createAsker(h.bus);
    const asker = alsoAnswers(h.asker, machine);
    const taken = asker.ask('#70 before it starts: where are the todos stored?', [], { taskId: '70', kind: 'question', dialTakes: true });
    const kept = asker.ask('w1: Write /etc/hosts', ['allow', 'deny'], { taskId: '70', kind: 'permission' });
    const offered = machine.ask('make ~/scratch a repo?', ['y', 'n'], { dialTakes: true });
    const pending = (): string => (asker.pending().length === 0 ? 'nothing pending' : 'still pending');
    return {
      moved: (dial) => dialMovedTo({ store: h.store, repo: REPO, dial, asker }),
      closed: async () => {
        for (const q of asker.pending()) asker.answer(q.questionId, 'by hand');
        return [await taken, await kept, await offered, pending()];
      },
    };
  };

  it('below full-auto with no rule kept, nothing moves: every card is still the owner’s', async () => {
    const h = bootHarness();
    const up = cardsUp(h);
    expect([up.moved('manual'), up.moved('auto-edits'), up.moved('plan')]).toEqual([0, 0, 0]);
    expect(await up.closed()).toEqual(['by hand', 'by hand', 'by hand', 'nothing pending']);
  });

  it('at full-auto, the cards marked as the dial’s come down as nobody’s answer; a card on every dial stays, and so does the machine’s', async () => {
    const h = bootHarness();
    const up = cardsUp(h);
    expect(up.moved('full-auto')).toBe(1);
    // The open client hears the card come down (R29): `question.answered`, with the word nobody said.
    expect(h.seen.flatMap((e) => (e.type === 'question.answered' ? [e.answer] : []))).toEqual([UNASKED]);
    expect(await up.closed()).toEqual([UNASKED, 'by hand', 'by hand', 'nothing pending']);
  });

  it('reads the one reading every raiser reads: “never ask me” kept takes them on any dial', () => {
    const h = bootHarness();
    keepRule(h, 'never ask me', REPO);
    expect(cardsUp(h).moved('manual')).toBe(1);
  });
});
