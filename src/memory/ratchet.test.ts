import { homedir } from 'node:os';
import { openDb } from './db.js';
import { describe, expect, it } from 'vitest';
import { compileNever } from '../harness/never.js';
import { compileRule, RATCHET_V17, ratchetStore } from './ratchet.js';
import { openStore } from './store.js';

describe('the ratchet compiles a rule to the strongest form that can enforce it', () => {
  it('a path becomes a jail deny, a command a judge deny, a run-before-commit a check, prose advice', () => {
    expect(compileRule('never touch /etc/hosts')).toMatchObject({ target: 'jail', paths: ['/etc/hosts'] });
    expect(compileRule('never edit ~/.zshrc or "/opt/secrets"')).toMatchObject({ target: 'jail', paths: [`${homedir()}/.zshrc`, '/opt/secrets'] });
    expect(compileRule('never write "/opt/a" then ~/.b')).toMatchObject({ paths: ['/opt/a', `${homedir()}/.b`] });
    expect(compileRule('never run git push --force')).toMatchObject({ target: 'judge', paths: [], rule: 'never run git push --force' });
    expect(compileRule('never touch src/*.env')).toMatchObject({ target: 'judge' });
    expect(compileRule('never touch src/legacy/')).toMatchObject({ target: 'judge', paths: [] });
    expect(compileRule('never touch src/legacy/', '/wt')).toMatchObject({ target: 'jail', paths: ['/wt/src/legacy'] });
    expect(compileRule('always run npm run lint before every commit')).toMatchObject({ target: 'check', check: { name: 'npm run', run: 'npm run lint' } });
    expect(compileRule('run cargo clippy before commit')).toMatchObject({ target: 'check', check: { run: 'cargo clippy' } });
    expect(compileRule('keep the tests green')).toMatchObject({ target: 'check', check: null });
    expect(compileRule('Every file stays under 300 lines')).toMatchObject({ target: 'advice', paths: [], check: null, rule: null });
  });

  // P11's third target. A rule that says *ask me* forbids nothing — the act still happens, it just never
  // happens silently — so it must never be promoted to a deny, not even when it names a path the jail could
  // mount over.
  it('an “ask me” rule compiles to ask, and outranks the jail path it names', () => {
    expect(compileRule('ask me before deploy to cloudflare')).toMatchObject({ target: 'ask', rule: 'ask me before deploy to cloudflare' });
    expect(compileRule("don't merge to main without my permission")).toMatchObject({ target: 'ask' });
    expect(compileRule('merge to main only with my permission')).toMatchObject({ target: 'ask' });
    expect(compileRule('never touch /etc/hosts without my permission')).toMatchObject({ target: 'ask', paths: [] });
  });

  // The owner's own two sentences were advice before this item, because `merge` and `deploy` were not words the
  // compiler knew and `don't` was not an opener it read.
  it('knows the verbs and the openers the owner actually used', () => {
    expect(compileRule("don't deploy to cloudflare")).toMatchObject({ target: 'judge' });
    expect(compileRule('never merge to main')).toMatchObject({ target: 'judge' });
    for (const verb of ['publish', 'release', 'send', 'email', 'migrate', 'drop']) expect(compileRule(`never ${verb} to production`).target, verb).toBe('judge');
  });
});

// Row 53, proven 2026-10-03: a note's paths came from its explanation and its alternative, never its rule — the jail
// denied the owner's ~/.briefy, and over a worktree scripts/evals.sh, the very file the note says to use.
describe('a rule binds only what its own clause names (row 53)', () => {
  const NOTE = "never run an eval with bare `npx tsx src/evals/eN/run.ts` — it uses the owner's ~/.briefy and adopts/stops their own-Chrome; set BRIEFY_HOME or use scripts/evals.sh";
  const own = (paths: readonly string[]): readonly string[] => paths.filter((p) => !p.includes('src/evals/eN/run.ts'));

  it('reads no path or target out of an explanation or an alternative', () => {
    expect(compileRule(NOTE)).toMatchObject({ target: 'judge', paths: [] });
    expect(own(compileRule(NOTE, '/wt').paths)).toEqual([]);
    const forbid = compileNever([NOTE]);
    expect([forbid('Bash', { command: 'scripts/evals.sh e49' }), forbid('Bash', { command: 'ls ~/.briefy' })]).toEqual([null, null]);
    expect(forbid('Bash', { command: 'npx tsx src/evals/eN/run.ts' })).toBe(NOTE);
  });

  // One line per way of saying it: the path after each is what the rule is not about.
  it('ends the rule where "because", "— it", "; it uses", "use X instead" or "set Y or use Z" begins', () => {
    for (const [line, path] of [
      ['never touch /srv/app/.env because /srv/app/deploy.sh reads it', '/srv/app/.env'],
      ['never touch /srv/app/.env — it is read by /srv/app/deploy.sh', '/srv/app/.env'],
      ['never edit /srv/app/gen.ts; it uses /srv/app/spec.yaml', '/srv/app/gen.ts'],
      ['never call /srv/app/api.sh directly, use /srv/app/proxy.sh instead', '/srv/app/api.sh'],
      ['never run /srv/app/seed.sh bare; set SEED_HOME or use /srv/app/seed-safe.sh', '/srv/app/seed.sh'],
    ] as const) {
      expect([line, compileRule(line).paths]).toEqual([line, [path]]);
    }
  });

  it('reads no condition out of the explanation', () => {
    expect(compileRule('never deploy to prod — it fails when the tests are red')).toEqual({ target: 'judge', paths: [], check: null, rule: 'never deploy to prod — it fails when the tests are red' });
  });

  // A stop before anything else goes on naming the rule's own objects: a list, a file named like a word, a command.
  it('still names its own objects past a stop that opens nothing', () => {
    expect(compileRule('never touch ~/.ssh, ~/.aws or /etc/hosts').paths).toEqual([`${homedir()}/.ssh`, `${homedir()}/.aws`, '/etc/hosts']);
    expect(compileRule('never touch these: ~/.ssh').paths).toEqual([`${homedir()}/.ssh`]);
    expect(compileRule('never edit build.sh, run.sh or use-cases.md', '/wt').paths).toEqual(['/wt/build.sh', '/wt/run.sh', '/wt/use-cases.md']);
    expect(compileRule('never run `cd /srv; set -e; /srv/x.sh`').paths).toContain('/srv/x.sh');
  });
});

// R20 review of row 53: an aside that names the rule's object is part of the rule. Cut as an explanation, each of these
// lost the jail or the guard it had on c1ad80c2, and the rules kept before row 53 lost theirs at the next spawn.
describe('a rule keeps the object its aside names (row 53 review)', () => {
  it('reads what "they live in", "it\'s", "(it\'s in …)" and "(that includes …)" name as the rule\'s own', () => {
    expect(compileRule('never delete the backups, they live in /var/backups')).toMatchObject({ target: 'jail', paths: ['/var/backups'] });
    expect(compileRule("never edit generated code — it's src/gen/, regenerate it instead", '/wt')).toMatchObject({ target: 'jail', paths: ['/wt/src/gen'] });
    expect(compileRule("never touch the client data (it's in ~/clients/)")).toMatchObject({ target: 'jail', paths: [`${homedir()}/clients`] });
    expect(compileRule('never commit secrets (that includes .env and *.pem)', '/wt')).toMatchObject({ target: 'jail', paths: ['/wt/.env'] });
    const forbid = compileNever(['never delete the backups, they live in /var/backups', "never edit generated code — it's src/gen/, regenerate it instead"]);
    expect(forbid('Bash', { command: 'rm -rf /var/backups/db' })).not.toBeNull();
    expect(forbid('Edit', { file_path: 'src/gen/api.ts' })).not.toBeNull();
  });

  it('keeps what a reason names where the rule names no object of its own — never what an alternative names', () => {
    expect(compileRule('never touch the db; we keep it in /data/db').paths).toEqual(['/data/db']);
    expect(compileRule('never touch the db; use /data/copy instead').paths).toEqual([]);
  });
});

describe('the ratchet table', () => {
  const open = (): ReturnType<typeof ratchetStore> => {
    const db = openDb(':memory:');
    for (const sql of RATCHET_V17) db.exec(sql);
    return ratchetStore(db);
  };

  it('keeps the target, counts what fired, keeps the corrections, and breaks an override run when the rule binds again', () => {
    const r = open();
    expect(r.setRatchet(7, 'judge', [{ at: 1, from: 'never run git push' }]).ok).toBe(true);
    expect(r.ratchetOf(7)).toEqual({ ok: true, value: { memoryId: 7, target: 'judge', fired: 0, lastFiredAt: null, overrides: 0, pending: false, lastOverride: null, corrections: [{ at: 1, from: 'never run git push' }] } });
    r.fired(7, 100);
    r.fired(7, 200);
    expect(r.ratchetOf(7)).toMatchObject({ value: { fired: 2, lastFiredAt: 200 } });
    expect(r.overridden(7, 300, 'this one push is fine')).toEqual({ ok: true, value: 1 });
    expect(r.overridden(7, 400, 'and this one')).toEqual({ ok: true, value: 2 });
    expect(r.consumeOverride(7)).toEqual({ ok: true, value: true });
    expect(r.consumeOverride(7)).toEqual({ ok: true, value: false });
    r.fired(7, 500);
    // The run breaks; the last override given stays on the record (walk 7: /why said "0 overridden").
    expect(r.ratchetOf(7)).toMatchObject({ value: { overrides: 0, fired: 3, pending: false, lastOverride: { at: 400, why: 'and this one' } } });
    // A rewrite keeps the counters and adds to the lineage.
    r.setRatchet(7, 'jail', [{ at: 1, from: 'never run git push' }, { at: 600, from: 'never run git push --force' }]);
    expect(r.ratchetOf(7)).toMatchObject({ value: { target: 'jail', fired: 3, corrections: [{ at: 1, from: 'never run git push' }, { at: 600, from: 'never run git push --force' }] } });
    expect(r.ratchetOf(8)).toEqual({ ok: true, value: null });
  });
});

// A5: a ratchet outlived the fact it belonged to. SQLite reuses a rowid, so the next rule filed inherited a
// dead rule's fired count, overrides and corrections — and that is the history `/why` printed back.
describe('a ratchet dies with its memory', () => {
  it('is gone once the fact is forgotten, so the next id inherits nothing', () => {
    const store = openStore(':memory:');
    if (!store.ok) throw new Error('no store');
    const s = store.value;
    const filed = s.insertMemory({ kind: 'rule', text: 'never use --no-verify', source: 't' });
    if (!filed.ok) throw new Error('no memory');
    const id = filed.value;
    s.setRatchet(id, 'jail', []);
    s.fired(id, Date.now());
    const before = s.ratchetOf(id);
    expect(before.ok && before.value?.fired).toBe(1);
    s.deleteMemory(id);
    const after = s.ratchetOf(id);
    expect(after.ok && after.value).toBe(null);
  });
});
