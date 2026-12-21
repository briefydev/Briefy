// P13 — rules in the owner's own words. The grammar P11 and P12 built is the **compiled form**, never the form
// the owner has to type: whatever the line looks like, it is understood once, at save time, read back in one
// line, and only what came out of that is ever enforced.
//
// The owner (16:57): *"A user can write memory in his own way; the supervisor should be smart enough to follow
// it."*
import { describe, expect, it } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootHarness, standingTable } from '../harness/fixture.js';
import { compileStanding, judgeOf, rulingOn } from '../harness/judge.js';
import { contradicts, readOwnWords, standingLine } from './own-words.js';
import { compileRule } from './ratchet.js';
import { createBus } from '../core/events.js';
import { createCurator } from './curator.js';
import { keep } from './keep.js';
import { liftOf, pushLeaveOf, standingOf } from './rules.js';
import { neverPaths } from '../harness/never.js';

const forms = (line: string): readonly string[] => readOwnWords(line).map((r) => `${r.text} [${r.strength}]`);
const one = (line: string): string => forms(line).join(' · ');

describe('a rule is kept in the words it was said', () => {
  it('rewrites nothing: no spelling, verb form, language or clause of a line is changed', () => {
    const said = ["plz don't touch the prod db", 'no deploys on fridays', 'cloudflare is off limits', 'merge only when tests are green', 'nunca fusionar a main', "don't deploy to cloudflare and ask before pushing anything shared"];
    for (const line of said) expect(readOwnWords(line).map((r) => r.text)).toEqual([line]);
    expect(one('never change the on-disk format of tally.json without asking me')).toBe('never change the on-disk format of tally.json without asking me [ask]');
  });

  it('keeps the compiled form, saying historical spending rules in planned-work words', () => {
    for (const line of ['never touch /etc/hosts', 'never run rm -rf', 'never deploy to cloudflare', 'spend up to $100 per planned work', 'spend up to $100 a day', '.env may be read', 'always run npm test before every commit', 'never ask me in this repo']) {
      expect(readOwnWords(line)[0]?.text).toBe(line);
    }
    expect(one('spend up to $100 a goal')).toBe('spend up to $100 per planned work [permit]');
  });

});

describe('what cannot be compiled is advice, and says so (P13)', () => {
  // The failure this half exists to remove, and it has happened twice here: a line announced as held by an
  // enforcer that had never heard of it.
  it('keeps a line nothing can enforce in the owner’s own words, as advice', () => {
    for (const line of ['keep functions short', 'i dont want this old screen', 'these hosts are fine', 'no silent wrong answers', 'run at most 3 workers here']) {
      expect(one(line)).toBe(`${line} [advice]`);
    }
  });

  it('says advice plainly in the ack, and never says kept over it', () => {
    const h = bootHarness();
    const kept = h.curator.propose({ text: 'keep functions short', kind: 'rule', tags: [], source: 'test' });
    expect(kept.ok && kept.value.ack).toContain('nothing can enforce');
    expect(kept.ok && kept.value.held).toBe('advice');
  });

  // P11's own headline example of the third target, and P12's headline rule: both said "the judge holds this"
  // and the judge had never heard of either. `matchersOf` is now the one reading (§25).
  it('no longer announces an enforcer for a rule that binds nothing', () => {
    expect(compileRule('never spend up to $100 a goal').target).toBe('advice');
    expect(compileStanding([{ id: 1, text: 'never spend up to $100 a goal' }])).toEqual([]);
    // …and the two that *do* bind now bind, rather than being dropped from the table in silence.
    expect(compileStanding([{ id: 1, text: 'ask me before you deploy' }])).toHaveLength(1);
    expect(compileStanding([{ id: 1, text: 'never deploy on fridays' }])).toHaveLength(1);
  });

  it('refuses a scope it cannot honour rather than widening it (P12, still)', () => {
    expect(one('never ask me about the schema')).toBe('never ask me about the schema [advice]');
  });
});

// Row 53, proven 2026-10-03 over the notes a CLI keeps: "X without asking" grants X, and it was kept as its opposite,
// "ask me before X" — a card on every push the owner had just said needs none, and no leave to push at all.
describe('a leave said "without asking" is never an ask (row 53)', () => {
  it('reads the leave the grammar already has, and keeps the rest as advice, never inverted', () => {
    expect(one('push to origin without asking')).toBe('push to origin without asking [advice]');
    expect(pushLeaveOf('push to origin without asking') !== null).toBe(true);
    expect(one('run the tests without asking')).toBe('run the tests without asking [advice]');
    expect(one('merge to dev without asking')).toBe('merge to dev without asking [advice]');
    expect(one('deploy to staging without my approval')).toBe('deploy to staging without my approval [advice]');
    expect(one('spend up to $100 a goal without asking')).toBe('spend up to $100 per planned work [permit]');
    expect([one('.env may be read without asking'), liftOf('.env may be read without asking')]).toEqual(['.env may be read without asking [permit]', { kind: 'permit', names: ['.env'] }]);
  });

  it('still asks where a negative says it', () => {
    expect(one('never push without asking')).toBe('never push without asking [ask]');
  });
});

// R20 review of row 53: a negative anywhere before "without asking" still asks — only a line that forbids nothing is the
// leave — and "it is forbidden to X" is about X, never "never touch it", a matcher on every call that says "it".
describe('a negative said any way still asks (row 53 review)', () => {
  it('asks behind "must not", "should never", "under no circumstances" and "n\'t"', () => {
    for (const line of ['You MUST NOT push to main without approval', 'agents must not merge pull requests without approval', 'should never push to main without asking', 'under no circumstances push to main without asking', "you shouldn't push to main without asking"]) {
      expect(forms(line).map((f) => f.endsWith('[ask]')), line).toEqual([true]);
    }
  });

  it('asks where "it is forbidden to X" says "without my permission"', () => {
    expect(one('it is forbidden to merge to main without my permission')).toBe('it is forbidden to merge to main without my permission [ask]');
    expect(one('it is not allowed to deploy without approval')).toBe('it is not allowed to deploy without approval [ask]');
    expect(one('it is off limits')).toBe('it is off limits [advice]');
  });

  it('still reads a line that forbids nothing as the leave it gives', () => {
    expect(one('push to origin without asking, not to main')).toBe('push to origin without asking, not to main [advice]');
  });
});

// Row 53: the rule is its own clause. What follows it — why, or what to do instead — is kept in the owner's words and
// binds nothing: this note's explanation named ~/.briefy, and the jail denied it.
describe('what is said after a rule rides with it and binds nothing (row 53)', () => {
  const NOTE = "never run an eval with bare `npx tsx src/evals/eN/run.ts` — it uses the owner's ~/.briefy and adopts/stops their own-Chrome; set BRIEFY_HOME or use scripts/evals.sh";

  it('keeps the explanation in the compiled text, and reads the act off the rule alone', () => {
    expect(forms(NOTE)).toEqual([`${NOTE} [judge]`]);
    // "deploy" is the explanation's word: read as the rule's verb, the rule bound only a call that says "deploy".
    const READ = 'never touch .env — it is read by the deploy';
    expect(forms(READ)).toEqual([`${READ} [judge]`]);
    expect(rulingOn(standingTable(READ), { tool: 'Bash', input: { command: 'cat .env' } })).toMatchObject({ kind: 'deny' });
  });
});

const table = standingTable;

// Audit 12: "never touch the friday report" was read as "only on Fridays". A rule's words are matched as written, and
// no clock, branch, check or mode is read out of them.
describe('no day, branch or mode is read out of a rule', () => {
  it('holds a rule that names a day on every day, as its words say', () => {
    expect(readOwnWords('never touch the friday report')).toEqual([{ text: 'never touch the friday report', strength: 'judge' }]);
    const report = { tool: 'Edit', input: { file_path: '/repo/docs/the friday report.md' } };
    expect(rulingOn(table('never touch the friday report'), report)).toMatchObject({ kind: 'deny' });
  });

  it('keeps a path a rule names a path, whatever day the rule names', () => {
    expect(compileRule('never touch /etc/hosts on fridays')).toMatchObject({ target: 'jail', paths: ['/etc/hosts'] });
  });

  it('turns no qualifier into a card', () => {
    expect(compileRule('never push when the moon is full').target).toBe('judge');
  });
});

describe('a new rule that contradicts a kept one (P13)', () => {
  it('knows the opposite answer over one act from two rules that merely overlap', () => {
    expect(contradicts('ask me before merge to main', 'never merge to main')).toBe(true);
    expect(contradicts('never merge to main', 'never merge to release/*')).toBe(false);
    expect(contradicts('ask me before merge to main', 'never deploy to cloudflare')).toBe(false);
  });

  it('says both back and lets the newer win', () => {
    const h = bootHarness();
    expect(h.curator.propose({ text: 'never merge to main', kind: 'rule', tags: [], source: 'test' }).ok).toBe(true);
    const second = h.curator.propose({ text: "don't merge to main without my permission", kind: 'rule', tags: [], source: 'test' });
    // What went is said first, with its day. "keep both? write the older one again" is gone: the older one written
    // again replaces the newer (2026-10-03), so it offered what no line could do (row 52).
    expect(second.ok && second.value.ack).toMatch(/^replaced m1 “never merge to main” from \d{4}-\d{2}-\d{2} with m2 everywhere: don't merge to main without my permission — /u);
    // The newer wins by default: the older row is gone, so the judge is never left holding two rules that give
    // opposite answers to one act (deny-before-ask would otherwise pick for the owner, in silence).
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.map((m) => m.text)).toEqual(["don't merge to main without my permission"]);
  });
});

describe('the read-back, and what is kept (P13)', () => {
  const curatorOn = () => {
    const h = bootHarness();
    return { h, curator: createCurator(h.store, createBus(), '/repos/api') };
  };

  it('keeps one row in the owner’s own sentence, never split or rewritten', () => {
    const { h, curator } = curatorOn();
    curator.propose({ text: "don't deploy to cloudflare and ask before pushing anything shared", kind: 'rule', tags: [], source: 'test' });
    curator.propose({ text: "plz don't touch the prod db", kind: 'rule', tags: [], source: 'test' });
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.map((m) => [m.text, m.why]).sort()).toEqual([["don't deploy to cloudflare and ask before pushing anything shared", ''], ["plz don't touch the prod db", '']]);
  });

  // A line already in the grammar is its own compiled form, and P11's ack already reads it back and names its
  // enforcer: a second wording of the same sentence would be two acks for one fact (R7).
  it('leaves P11’s ack alone where the owner typed the compiled form, and names the scope it truly has', () => {
    const { h, curator } = curatorOn();
    const kept = curator.propose({ text: 'never deploy to cloudflare', kind: 'rule', tags: [], source: 'test' });
    // A bare rule holds everywhere (`store-memories.ts`), so the ack says so — not "for api", the repo it was typed
    // in (row 41: a repo-local ack over a rule that binds every repo was the discrepancy).
    expect(kept.ok && kept.value.ack).toBe('kept m1 everywhere: never deploy to cloudflare — the judge refuses it — a worker’s call and briefy’s own act alike; any other deploy raises a card that quotes it; /why explains it');
    const elsewhere = h.store.byKind('rule', '/repos/other');
    expect(elsewhere.ok && elsewhere.value.map((m) => m.text)).toEqual(['never deploy to cloudflare']);
  });

  it('names the repo in the ack only for a rule that is actually scoped to it', () => {
    const { h, curator } = curatorOn();
    const kept = curator.propose({ text: 'never ask me in this repo', kind: 'rule', tags: [], source: 'test' });
    expect(kept.ok && kept.value.ack).toContain('for api');
    // …and it binds only there: another repo does not see it.
    const elsewhere = h.store.byKind('rule', '/repos/other');
    expect(elsewhere.ok && elsewhere.value).toEqual([]);
  });

  it('keeps a line it cannot read as advice the worker is told, and blocks nothing on it', () => {
    const h = bootHarness();
    const kept = h.curator.propose({ text: 'cloudflare is off limits', kind: 'rule', tags: [], source: 'test' });
    expect(kept.ok && kept.value.held).toBe('advice');
    expect(judgeOf(h.store)({ tool: 'Bash', input: { command: 'npx wrangler deploy --name app --route cloudflare' } })).toEqual({ kind: 'allow' });
  });
});

describe('what a kept line compiles to (P13)', () => {
  // Kept by the chat's model with `remember` (developer drive, 2026-12-10), never by this grammar before it: the
  // grammar still tells a preference it can enforce from a piece of work, whoever keeps the line.
  it('reads a rule off the words as typed, and rewrites none into one', () => {
    for (const line of ["don't merge to main", 'spend up to $100 a goal']) expect([line, standingLine(line)]).toEqual([line, true]);
    for (const line of ["plz don't touch the prod db", 'cloudflare is off limits', 'no deploys on fridays', 'merge only when tests are green', 'hands off .env', 'nunca toques .env']) {
      expect([line, standingLine(line)]).toEqual([line, false]);
    }
  });

  // …and the failure next door: a task or a remark read as a rule nothing holds.
  it('reads no rule in work or a remark', () => {
    for (const line of ['fix the login bug', "don't worry about the tests", 'never mind, carry on', 'deploy to cloudflare', 'remove the legacy folder', 'keep functions short', 'i dont want this old screen']) {
      expect([line, standingLine(line)]).toEqual([line, false]);
    }
  });
});

// The owner's speed drive, 2026-09-25: an order about one task, written in full sentences, was kept as a standing rule
// ("never Stop #92 now … unless the shell is merged … a card every time") and #92 ran on.
describe('an order is not a rule', () => {
  const ORDER = 'Stop #92 now - main has no scaffold or shell yet, it would build on nothing. Then open a PR for g4 so the scaffold goes up as PR 1, and merge it. Then resume #86 for the shell as the next PR. Only after the shell is merged, re-file Overview on top of main.';

  it('a line that names a task by its number is an order about it, never kept', () => {
    expect(standingLine(ORDER)).toBe(false);
    expect(standingLine('stop #7, it is looping')).toBe(false);
  });

  it('"only after" makes no rule', () => {
    expect(standingLine('deploy only after the tests are green')).toBe(false);
    expect(standingLine('Stop the scaffold now and only after the shell is merged file the overview')).toBe(false);
  });
});

// 2026-10-01: one 200 KB chat line held the daemon's loop for 89 s in this grammar. A kept line is read by it, and a
// paste is a line too.
describe('a rule is a sentence', () => {
  const sized = (chars: number): string => `never touch ${'a'.repeat(chars - 'never touch '.length)}`;

  it('reads a rule as long as a sentence gets, and a paste past that as advice, as typed', () => {
    expect(forms(sized(MEMORY.ruleChars))).toEqual([`${sized(MEMORY.ruleChars)} [judge]`]);
    const paste = sized(MEMORY.ruleChars + 1);
    expect(readOwnWords(`  ${paste}\n`)).toEqual([{ text: paste, strength: 'advice' }]);
    expect(standingLine(paste)).toBe(false);
  });

  // Row 41: a paste that opens the way a rule does ("never …", "# …") is filed as memory by the router itself, and
  // the curator held it as a rule — a 200 KB one was a judge's table of 15,080 matchers, rebuilt on every call.
  const pasted = `never touch ~/.ssh and merge to main ${"'main' src/a.ts ".repeat(40)}`;

  it('keeps a paste the router filed as memory as advice: no judge, jail or floor reads it', () => {
    const h = bootHarness();
    expect(keep(h.curator, { text: pasted, source: 'turn:t1' })).toContain('as advice');
    const rows = h.store.byKind('rule');
    expect(compileStanding(rows.ok ? rows.value : [])).toEqual([]);
    expect(neverPaths([pasted])).toEqual([]);
    expect(liftOf(`${"'main' src/a.ts ".repeat(40)} is fine`)).toBeNull();
  });

  it('never lets a paste replace the rule it seems to contradict', () => {
    const h = bootHarness();
    keep(h.curator, { text: 'ask me before merge to main', source: 'turn:t1' });
    keep(h.curator, { text: pasted, source: 'turn:t2' });
    const rows = h.store.byKind('rule');
    expect(rows.ok ? rows.value.map((m) => m.text) : []).toContain('ask me before merge to main');
  });

  // A refusal is one however long it runs, and a paste is never leave to push (`rules.ts pushLeaveOf`).
  it('still reads a pasted refusal as a refusal', () => {
    expect(standingOf(pasted)?.kind).toBe('never');
  });
});
