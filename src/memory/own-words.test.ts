// P13 — rules in the owner's own words. The grammar P11 and P12 built is the **compiled form**, never the form
// the owner has to type: whatever the line looks like, it is understood once, at save time, read back in one
// line, and only what came out of that is ever enforced.
//
// The owner (16:57): *"A user can write memory in his own way; the supervisor should be smart enough to follow
// it."*
import { describe, expect, it } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import { bootHarness, standingTable } from '../harness/fixture.js';
import { compileStanding, judgeOf, rulingOn, type Facts } from '../harness/judge.js';
import { asMemory, contradicts, readOwnWords, standingLine } from './own-words.js';
import { route } from '../core/router.js';
import { splitCondition } from './conditions.js';
import { compileRule } from './ratchet.js';
import { createBus } from '../core/events.js';
import { createCurator } from './curator.js';
import { keep } from './keep.js';
import { liftOf, pushLeaveOf, standingOf } from './rules.js';
import { neverPaths } from '../harness/never.js';

const forms = (line: string): readonly string[] => readOwnWords(line).map((r) => `${r.text} [${r.strength}]`);
const one = (line: string): string => forms(line).join(' · ');

describe('the compiled form, not the form the owner types (P13)', () => {
  // The item's own five examples, which is the whole of what it promises to understand.
  it('reads the owner’s five phrasings into the grammar', () => {
    expect(one("plz don't touch the prod db")).toBe('never touch the prod db [judge]');
    expect(one('no deploys on fridays')).toBe('never deploy on fridays [judge]');
    expect(one('cloudflare is off limits')).toBe('never touch cloudflare [judge]');
    expect(one('merge only when tests are green')).toBe('never merge unless tests are green [judge]');
    expect(one('ask before pushing anything shared')).toBe('ask me before push when anything shared [ask]');
  });

  it('reads "without asking me" as one clause, leaving no stray "me" on the rule (2026-09-24 drive)', () => {
    expect(one('never change the on-disk format of tally.json without asking me')).toBe('ask me before change the on-disk format of tally.json [ask]');
  });

  // **Ten wordings of one rule** — the item's own check for the first Accept line. Every one of them is the
  // owner's sentence said differently, and every one lands on the same compiled rule.
  it('lands ten wordings of one rule on one compiled form', () => {
    const said = [
      'never merge to main',
      "don't merge to main",
      'do not merge to main',
      'no merges to main',
      'you cannot merge to main',
      'we never merge to main',
      'main is off limits',
      'nunca fusionar a main',
      'ne jamais fusionner a main',
      'please never merge to main',
    ];
    const compiled = new Set(said.map((line) => readOwnWords(line)[0]?.text));
    expect([...compiled]).toEqual(['never merge to main', 'never touch main']);
    // Nine of the ten are the merge; "main is off limits" is a wider rule and says so rather than pretending
    // to be the narrower one — reading more into a line than it holds is the failure next door to reading less.
    expect(said.filter((line) => readOwnWords(line)[0]?.text === 'never merge to main')).toHaveLength(9);
  });

  it('keeps the compiled form, saying historical spending rules in planned-work words', () => {
    for (const line of ['never touch /etc/hosts', 'never run rm -rf', 'never deploy to cloudflare', 'spend up to $100 per planned work', 'spend up to $100 a day', '.env may be read', 'always run npm test before every commit', 'never ask me in this repo']) {
      expect(readOwnWords(line)[0]?.text).toBe(line);
    }
    expect(one('spend up to $100 a goal')).toBe('spend up to $100 per planned work [permit]');
  });

  it('splits one sentence that holds two rules, and never splits one that holds one', () => {
    expect(forms("don't deploy to cloudflare and ask before pushing anything shared")).toEqual(['never deploy to cloudflare [judge]', 'ask me before push when anything shared [ask]']);
    // Two hosts in one permission, and two branches in one denial, are each one rule (P12).
    expect(forms('api.stripe.com and s3.amazonaws.com are fine')).toEqual(['api.stripe.com and s3.amazonaws.com are fine [permit]']);
    expect(forms('never merge to main and release/*')).toEqual(['never merge to main and release/* [judge]']);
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
    expect(one('never push without asking')).toBe('ask me before push [ask]');
  });
});

// R20 review of row 53: a negative anywhere before "without asking" still asks — only a line that forbids nothing is the
// leave — and "it is forbidden to X" is about X, never "never touch it", a matcher on every call that says "it".
describe('a negative said any way still asks (row 53 review)', () => {
  it('asks behind "must not", "should never", "under no circumstances" and "n\'t"', () => {
    for (const line of ['You MUST NOT push to main without approval', 'agents must not merge pull requests without approval', 'should never push to main without asking', 'under no circumstances push to main without asking', "you shouldn't push to main without asking"]) {
      expect(forms(line).map((f) => f.endsWith('[ask]')), line).toEqual([true]);
    }
    expect(one('You MUST NOT push to main without approval')).toBe('ask me before push to main [ask]');
    expect(one("you shouldn't push to main without asking")).toBe('ask me before push to main [ask]');
  });

  it('reads "it is forbidden to X" as X, and asks where it says "without my permission"', () => {
    expect(one('it is forbidden to merge to main without my permission')).toBe('ask me before merge to main [ask]');
    expect(one('it is not allowed to deploy without approval')).toBe('ask me before deploy [ask]');
    expect(one('it is not allowed to deploy')).toBe('never deploy [judge]');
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

const FACTS: Facts = { now: 0, branch: '', checks: '', mode: '' };
// Local time, because a clock condition is read in the owner's own: noon UTC is a different weekday in half
// the world, and a rule about Friday means their Friday.
const FRIDAY = new Date(2026, 8, 11, 12, 0).getTime();
const MONDAY = new Date(2026, 8, 14, 12, 0).getTime();
const table = standingTable;
const DEPLOY = { tool: 'Bash', input: { command: 'npx wrangler deploy --name app' } };

describe('conditions are the judge’s, settled from facts and never from a model (P13)', () => {
  it('reads a clock, a check, a branch, a mode — and one it cannot read at all', () => {
    expect(splitCondition('deploy on fridays')).toEqual({ body: 'deploy', condition: { kind: 'clock', value: 'friday', negated: false } });
    expect(splitCondition('merge only when tests are green')).toEqual({ body: 'merge', condition: { kind: 'check', value: 'green', negated: true } });
    expect(splitCondition('merge when on main')).toEqual({ body: 'merge', condition: { kind: 'branch', value: 'main', negated: false } });
    expect(splitCondition('merge when in full-auto')).toEqual({ body: 'merge', condition: { kind: 'mode', value: 'full-auto', negated: false } });
    expect(splitCondition('push when the moon is full')).toEqual({ body: 'push', condition: { kind: 'unknown', value: 'the moon is full', negated: false } });
  });

  // "never merge to main" names a branch as its **object**; a bare `to main` must never be read as a condition,
  // or a rule about a branch would stop binding on every other day of the week.
  it('leaves an object that happens to be a branch alone', () => {
    expect(splitCondition('merge to main').condition).toBeNull();
    expect(splitCondition('touch /etc/hosts').condition).toBeNull();
  });

  it('binds on friday and not on monday', () => {
    const rules = table('never deploy on fridays');
    expect(rulingOn(rules, DEPLOY, { ...FACTS, now: FRIDAY })).toMatchObject({ kind: 'deny' });
    expect(rulingOn(rules, DEPLOY, { ...FACTS, now: MONDAY })).toEqual({ kind: 'allow' });
  });

  it('binds on a red tree and not on a green one', () => {
    const rules = table('never merge unless tests are green');
    const merge = { tool: 'Bash', input: { command: 'git merge --no-ff briefy/t4' } };
    expect(rulingOn(rules, merge, { ...FACTS, checks: 'red' })).toMatchObject({ kind: 'deny' });
    expect(rulingOn(rules, merge, { ...FACTS, checks: 'green' })).toEqual({ kind: 'allow' });
  });

  it('binds on the branch it names and not on another', () => {
    const rules = table('never push when on main');
    const push = { tool: 'Bash', input: { command: 'git push origin HEAD' } };
    expect(rulingOn(rules, push, { ...FACTS, branch: 'main' })).toMatchObject({ kind: 'deny' });
    expect(rulingOn(rules, push, { ...FACTS, branch: 'briefy/t4' })).toEqual({ kind: 'allow' });
    // Whole names only: `main` is not `main-fix`, and a refusal nobody wrote is the worst answer available.
    expect(rulingOn(rules, push, { ...FACTS, branch: 'main-fix' })).toEqual({ kind: 'allow' });
  });

  // **The item's own line.** A condition briefy cannot check must not quietly allow the act and must not become
  // a denial the owner never wrote: it raises a card. Both the nonsense condition and the fact briefy simply
  // does not hold take that road.
  it('makes a condition it cannot evaluate ask, never allow and never deny', () => {
    expect(compileRule('never push when the moon is full').target).toBe('ask');
    const nonsense = table('never push when the moon is full');
    expect(rulingOn(nonsense, { tool: 'Bash', input: { command: 'git push origin HEAD' } }, FACTS)).toMatchObject({ kind: 'ask' });
    // A real condition over a fact this caller does not have: the same answer, for the same reason.
    const branch = table('never push when on main');
    expect(rulingOn(branch, { tool: 'Bash', input: { command: 'git push origin HEAD' } }, FACTS)).toMatchObject({ kind: 'ask' });
  });

  // The jail is a list of paths fixed at spawn: it knows nothing of a clock, so a conditional rule that names a
  // path must not become a mount point, or it would be denied every day of the week.
  it('never turns a conditional rule into a jail path', () => {
    expect(compileRule('never touch /etc/hosts').target).toBe('jail');
    expect(compileRule('never touch /etc/hosts on fridays')).toMatchObject({ target: 'judge', paths: [] });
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
    expect(second.ok && second.value.ack).toMatch(/^replaced m1 “never merge to main” from \d{4}-\d{2}-\d{2} — kept everywhere: /u);
    // The newer wins by default: the older row is gone, so the judge is never left holding two rules that give
    // opposite answers to one act (deny-before-ask would otherwise pick for the owner, in silence).
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.map((m) => m.text)).toEqual(['ask me before merge to main']);
  });
});

describe('the read-back, and what is kept (P13)', () => {
  const curatorOn = () => {
    const h = bootHarness();
    return { h, curator: createCurator(h.store, createBus(), '/repos/api') };
  };

  it('reads the compiled rules back in one line, naming the enforcer for each', () => {
    const { curator } = curatorOn();
    const kept = curator.propose({ text: "don't deploy to cloudflare and ask before pushing anything shared", kind: 'rule', tags: [], source: 'test' });
    expect(kept.ok && kept.value.ack).toBe('kept everywhere: m1 never deploy to cloudflare (refused by the judge) · m2 ask me before push when anything shared (a card every time). Right? — say it again differently to correct it');
  });

  it('keeps the compiled form and carries the owner’s own sentence as its why', () => {
    const { h, curator } = curatorOn();
    curator.propose({ text: "plz don't touch the prod db", kind: 'rule', tags: [], source: 'test' });
    const rules = h.store.byKind('rule');
    expect(rules.ok && rules.value.map((m) => [m.text, m.why])).toEqual([['never touch the prod db', "plz don't touch the prod db"]]);
  });

  // A line already in the grammar is its own compiled form, and P11's ack already reads it back and names its
  // enforcer: a second wording of the same sentence would be two acks for one fact (R7).
  it('leaves P11’s ack alone where the owner typed the compiled form, and names the scope it truly has', () => {
    const { h, curator } = curatorOn();
    const kept = curator.propose({ text: 'never deploy to cloudflare', kind: 'rule', tags: [], source: 'test' });
    // A bare rule holds everywhere (`store-memories.ts`), so the ack says so — not "for api", the repo it was typed
    // in (row 41: a repo-local ack over a rule that binds every repo was the discrepancy).
    expect(kept.ok && kept.value.ack).toBe('kept m1 everywhere: never deploy to cloudflare — the judge refuses it — a worker’s call and briefy’s own act alike; /why explains it');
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

  // The whole point of compiling once: what the judge reads afterwards is the compiled sentence, so a rule the
  // owner wrote in their own words binds a worker's call without anything re-reading the prose.
  it('binds a worker’s call from a line the grammar could not read before', () => {
    const h = bootHarness();
    h.curator.propose({ text: 'cloudflare is off limits', kind: 'rule', tags: [], source: 'test' });
    expect(judgeOf(h.store)({ tool: 'Bash', input: { command: 'npx wrangler deploy --name app --route cloudflare' } })).toMatchObject({ kind: 'deny', rule: 'never touch cloudflare' });
  });
});

describe('the owner\u2019s words reach the curator at all (P13)', () => {
  const lands = (line: string): boolean => route(line).kind === 'memory' || asMemory(route(line).kind, line);

  // Before this, "don't merge to main" was filed as a **task** and a worker was spawned to go and merge it
  // (§25). The grammar is what tells a preference from a piece of work, because it is what can enforce one.
  it('reads a preference as memory however it was written', () => {
    for (const line of ["don't merge to main", "plz don't touch the prod db", 'cloudflare is off limits', 'no deploys on fridays', 'merge only when tests are green', 'spend up to $100 a goal', 'hands off .env', 'nunca toques .env']) {
      expect([line, lands(line)]).toEqual([line, true]);
    }
  });

  // …and the failure next door: a task or a remark stolen from the router and filed as a rule nothing holds.
  it('leaves work and remarks exactly where the router put them', () => {
    for (const line of ['fix the login bug', "don't worry about the tests", 'never mind, carry on', 'deploy to cloudflare', 'remove the legacy folder', 'keep functions short', 'i dont want this old screen']) {
      expect([line, asMemory(route(line).kind, line)]).toEqual([line, false]);
    }
  });

  // S47/S67/S108: "Not that edit: keep the retry loop …" was kept as the rule "never that edit: keep the retry loop …".
  it('never reads a correction of the last edit as a standing rule', () => {
    for (const line of ['Not that edit: keep the retry loop and drop the new flag', 'not that change, never touch the lockfile']) {
      expect([line, standingLine(line), lands(line)]).toEqual([line, false, false]);
    }
  });
});

// The owner's speed drive, 2026-09-25: an order about one task, written in full sentences, was kept as a standing rule
// ("never Stop #92 now … unless the shell is merged … a card every time") and #92 ran on.
describe('an order is not a rule', () => {
  const ORDER = 'Stop #92 now - main has no scaffold or shell yet, it would build on nothing. Then open a PR for g4 so the scaffold goes up as PR 1, and merge it. Then resume #86 for the shell as the next PR. Only after the shell is merged, re-file Overview on top of main.';

  it('a line that names a task by its number is an order about it, never kept', () => {
    expect(asMemory('task', ORDER)).toBe(false);
    expect(asMemory('chat', 'stop #7, it is looping')).toBe(false);
  });

  it('"only after" makes a rule of an act the grammar knows, and of nothing else', () => {
    expect(asMemory('chat', 'deploy only after the tests are green')).toBe(true);
    expect(asMemory('chat', 'Stop the scaffold now and only after the shell is merged file the overview')).toBe(false);
  });
});

// 2026-10-01: one 200 KB chat line held the daemon's loop for 89 s in this grammar. Every line is offered to it
// before any model (`front.ts forcedKind`), and a paste is a line too.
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
