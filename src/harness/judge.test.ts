// P11 — the standing rules the supervisor obeys. One table, consulted by a worker's tool call and by briefy's
// own acts alike; a rule that says *ask me*; the verbs the owner actually used; and an ack that says which
// enforcer holds the line rather than "kept".
//
// The owner's two sentences (16:52) are the spine of this file: "don't merge to main without my permission" and
// "don't deploy to cloudflare". Before this item the first was text a worker might read and the second was
// advice, because `merge` and `deploy` were not words the compiler knew.
import { describe, expect, it, vi } from 'vitest';
import { saysOnly } from '../workers/describe.js';
import { tools } from '../tools/index.js';
import { toolCtx } from '../tools/fixture.js';
import { captureOwnPermission, checkOwnPermission, judgeOf, mayBriefy, ownAct, rulingOn } from './judge.js';
import { err } from '../core/result.js';
import { bootHarness, standingTable } from './fixture.js';
import { compileNever } from './never.js';
import { whyText } from './why.js';
import { outbound } from '../clients/outbound.js';
import { ackFor, HELD, readBackOf } from '../memory/rules.js';
import { compileRule } from '../memory/ratchet.js';
import { createCurator } from '../memory/curator.js';
import { keep } from '../memory/keep.js';
import { listMemories, memoryLines, strengthsIn } from '../memory/view.js';
import { createBus } from '../core/events.js';
import { openStore, type Store } from '../memory/store.js';
import { forRepo } from '../memory/store-repo.js';

const OWNER = ["don't merge to main without my permission", "don't deploy to cloudflare"] as const;

const table = standingTable;

describe('one table, two kinds of caller (P11)', () => {
  const rules = table(...OWNER);

  // Two walks, 2026-11-28, with `never change package.json` kept: a brief telling a worker to leave that file alone was
  // refused as a change to it, and so was the card asking the owner which one holds.
  it('judges an act and never a message: a brief, a question or a note only say words', () => {
    const kept = table('never change package.json');
    const ruled = (tool: string, input: unknown): string => rulingOn(kept, { tool, input }).kind;
    expect([ruled('Edit', { file_path: 'package.json' }), ruled('Bash', { command: 'npm version minor && git add package.json' })]).toEqual(['deny', 'deny']);
    const brief = { task: 'Add a --json flag to list. Limits: do not change package.json; change only src/cli.ts' };
    expect([ruled('delegate', brief), ruled('mcp__briefy__delegate', brief)]).toEqual(['allow', 'allow']);
    expect(ruled('mcp__briefy__ask_user', { question: 'Your rule forbids a change to package.json. Lift it for this bump?' })).toBe('allow');
    expect([ruled('remember', { text: 'the version lives in package.json; change it only by hand' }), ruled('recall', { query: 'change package.json' })]).toEqual(['allow', 'allow']);
  });

  // The third walk (2026-11-28), with `never change package.json` kept: asked what the file says, the chat's Read of it
  // and `git show HEAD:package.json` were both refused, "forbidden by rule", and it could not answer.
  it('lets a look through a rule about changing, and never through one about reading or touching', () => {
    const ruled = (rule: string, tool: string, input: unknown): string => rulingOn(table(rule), { tool, input }).kind;
    const looks: readonly (readonly [string, unknown])[] = [['Read', { file_path: '/r/package.json' }], ['Grep', { pattern: 'version', path: 'package.json' }], ['Bash', { command: 'git show HEAD:package.json' }], ['Bash', { command: 'cat package.json | head -5' }], ['read_file', { path: 'package.json' }], ['mcp__briefy__read_file', { path: 'package.json' }], ['git', { args: ['show', 'HEAD:package.json'] }]];
    const changes: readonly (readonly [string, unknown])[] = [['Edit', { file_path: 'package.json' }], ['Write', { file_path: 'package.json' }], ['Bash', { command: 'sed -i s/a/b/ package.json' }], ['Bash', { command: 'cat x > package.json' }], ['Bash', { command: 'npm version minor && git add package.json' }], ['git', { args: ['rm', 'package.json'] }],
      // A batch that opens with a look is still the change after it (the review of #591).
      ['git', { args: ['show', 'HEAD:package.json'], then: [['add', 'package.json'], ['commit', '-m', 'bump']] }]];
    for (const rule of ['never change package.json', 'never edit package.json', 'don’t modify package.json', 'never delete or rename package.json']) {
      expect([rule, ...looks.map(([tool, input]) => ruled(rule, tool, input))]).toEqual([rule, ...looks.map(() => 'allow')]);
      expect([rule, ...changes.map(([tool, input]) => ruled(rule, tool, input))]).toEqual([rule, ...changes.map(() => 'deny')]);
    }
    // A rule that names any act but a change holds against a look, and so does a word the grammar does not know; a
    // change word inside the thing's own name ("updates.json") is no act (an independent read, 2026-11-29).
    for (const rule of ['never read package.json', 'never touch package.json', 'never open package.json', 'never read or edit package.json', 'never edit or view package.json', 'never change or show package.json', 'never modify or expose package.json', 'never edit package.json or even look at it', 'never rename "package.json" and do not open it']) {
      expect([rule, ...looks.map(([tool, input]) => ruled(rule, tool, input))]).toEqual([rule, ...looks.map(() => 'deny')]);
    }
    expect([ruled('never show updates.json', 'Read', { file_path: 'updates.json' }), ruled('never print deleted.txt', 'Bash', { command: 'cat deleted.txt' })]).toEqual(['deny', 'deny']);
    // …and a shell line counts as a look only where nothing in it can write or run a program: each of these writes
    // or runs with no redirect, and each is still refused. Another server's tool of a reader's name is no reader.
    const writes = ["sed -n 'w package.json' x", 'sort -opackage.json x', 'sort -uo package.json x', 'uniq x package.json', 'xxd -r h package.json', 'tree -o package.json', 'find . -fprint package.json', 'GIT_EXTERNAL_DIFF=prog git diff package.json', 'git diff --output=package.json', 'git -c core.pager=x show HEAD:package.json', 'rg --pre cat x package.json', './cat package.json'];
    expect(writes.map((command) => [command, ruled('never change package.json', 'Bash', { command })])).toEqual(writes.map((command) => [command, 'deny']));
    expect(ruled('never change package.json', 'mcp__other__search', { pattern: 'package.json' })).toBe('deny');
  });

  // One list (R7), and every tool on one side of it: a tool added later is an act, read by every rule, until this
  // says its input is a message — so a new tool that carries prose cannot be matched on its words unnoticed.
  it('reads as a message exactly the tools the registry marks so, and every tool is one or the other', () => {
    const all = tools().list();
    const names = (of: typeof all): readonly string[] => of.map((t) => t.name).toSorted();
    expect(names(all.filter((t) => saysOnly(t.name)))).toEqual(names(all.filter((t) => t.message)));
    expect(names(all.filter((t) => t.message))).toEqual(['ask_user', 'delegate', 'recall', 'remember']);
    expect(names(all.filter((t) => !t.message))).toEqual(['act', 'board', 'browser', 'device', 'edit_file', 'git', 'github', 'list_files', 'read_file', 'search', 'shell']);
  });

  it('reads the owner’s own two sentences as an ask and a deny', () => {
    expect(rulingOn(rules, { tool: 'Bash', input: { command: 'git merge --no-ff feature into main' } })).toMatchObject({ kind: 'ask', rule: OWNER[0] });
    // A deploy that names no host may be the one the rule is about, so the owner decides it.
    expect(rulingOn(rules, { tool: 'Bash', input: { command: 'npx wrangler deploy --name app' } })).toMatchObject({ kind: 'ask', rule: OWNER[1] });
    expect(rulingOn(rules, { tool: 'Bash', input: { command: 'deploy to cloudflare now' } })).toMatchObject({ kind: 'deny', rule: OWNER[1] });
  });

  // The whole of gap 3. The same rule, the same table, the same verdict — whether the actor is a worker or
  // briefy. Before this, the first line held and the second did not.
  it('gives a worker’s git merge and briefy’s own merge the same answer', () => {
    const worker = rulingOn(rules, { tool: 'Bash', input: { command: 'git merge --no-ff briefy/t4 into main' } });
    const briefy = rulingOn(rules, ownAct('merge', 'briefy/t4 into main'));
    expect(briefy).toEqual(worker);
    expect(briefy.kind).toBe('ask');
  });

  // A card nobody should have seen is worse than no card at all: the object alone ("main") is in half the
  // filenames in a repo, so a rule built on a literal verb needs that verb in the act.
  it('does not fire a merge rule at a worker reading src/main.ts', () => {
    expect(rulingOn(rules, { tool: 'Read', input: { file_path: '/w/src/main.ts' } })).toEqual({ kind: 'allow' });
    expect(rulingOn(rules, { tool: 'Edit', input: { file_path: '/w/main.go' } })).toEqual({ kind: 'allow' });
  });

  // Two rules covering one act: the stricter one wins, or briefy offers to do what another rule forbids.
  it('prefers a deny over an ask when both cover the act', () => {
    const both = table('never deploy to cloudflare', 'ask me before deploy to cloudflare');
    expect(rulingOn(both, ownAct('deploy', 'to cloudflare'))).toMatchObject({ kind: 'deny' });
  });

  it('lets everything else through, and says nothing about an act no rule names', () => {
    expect(rulingOn(rules, { tool: 'Bash', input: { command: 'npm test' } })).toEqual({ kind: 'allow' });
    expect(rulingOn(table(), ownAct('push', 'briefy/t4 to origin'))).toEqual({ kind: 'allow' });
  });
});

describe('the verbs and the openers the owner actually types', () => {
  it('covers merge · deploy · publish · release · push · send · email · migrate · drop', () => {
    for (const verb of ['merge', 'deploy', 'publish', 'release', 'push', 'send', 'email', 'migrate', 'drop']) {
      const one = table(`never ${verb} to production`);
      expect(rulingOn(one, { tool: 'Bash', input: { command: `${verb} everything to production` } }).kind, verb).toBe('deny');
    }
  });

  it('takes an object that is a branch, a host, a path or a quoted command', () => {
    expect(rulingOn(table('never merge to release/2026'), { tool: 'Bash', input: { command: 'git merge x into release/2026' } }).kind).toBe('deny');
    expect(rulingOn(table('never deploy to fly.io'), { tool: 'Bash', input: { command: 'flyctl deploy --app fly.io' } }).kind).toBe('deny');
    expect(rulingOn(table('never publish "npm publish --access public"'), { tool: 'Bash', input: { command: 'npm publish --access public' } }).kind).toBe('deny');
    expect(rulingOn(table('never send to ops@example.com'), { tool: 'Bash', input: { command: 'mail send to ops@example.com' } }).kind).toBe('deny');
  });

  it('reads “don’t”, “do not” and “never” as the same opener, and the three ways of asking', () => {
    for (const opener of ['never', "don't", 'do not', 'dont']) expect(rulingOn(table(`${opener} merge to main`), ownAct('merge', 'x into main')).kind, opener).toBe('deny');
    for (const line of ['ask me before merge to main', 'merge to main only with my permission', "don't merge to main without asking me"]) {
      expect(rulingOn(table(line), ownAct('merge', 'x into main')).kind, line).toBe('ask');
    }
  });
});

// No day, check or branch is read out of a rule, so the words that said when became its pattern — /fridays/, /when checks
// are/ — which no act names: each of these was announced as held by the judge and allowed every act it was about.
describe('a rule that says when binds its act every day, or is kept as advice', () => {
  const HELD_EVERY_DAY = [
    ['never deploy on fridays', './deploy.sh prod'],
    ['never merge to main on fridays', 'git merge feature'],
    ['never push when checks are red', 'git push origin main'],
    ['never push to main unless tests are green', 'git push origin main'],
    ['never push after 18:00', 'git push origin main'],
  ] as const;

  it.each(HELD_EVERY_DAY)('“%s” raises a card on `%s`, and its ack says so', (rule, command) => {
    expect(compileRule(rule).target).toBe('judge');
    expect(rulingOn(table(rule), { tool: 'Bash', input: { command } })).toEqual({ kind: 'ask', rule, id: 0 });
    expect(ackFor({ id: 1, strength: 'judge', text: rule, where: '' })).toMatch(/; any other (deploy|merge|push) raises a card that quotes it; /u);
  });

  it('holds briefy’s own act alike, and leaves an act without its verb alone', () => {
    expect(rulingOn(table('never merge to main on fridays'), ownAct('merge', 'briefy/t4 into main')).kind).toBe('ask');
    expect(rulingOn(table('never deploy on fridays'), ownAct('deploy', 'site to cloudflare')).kind).toBe('ask');
    expect(rulingOn(table(...HELD_EVERY_DAY.map(([rule]) => rule)), { tool: 'Bash', input: { command: 'npm publish' } })).toEqual({ kind: 'allow' });
  });

  it('still refuses an act that names what the rule names, and asks before the same verb on anything else', () => {
    expect(rulingOn(table('never push to main'), { tool: 'Bash', input: { command: 'git push origin main' } }).kind).toBe('deny');
    expect(rulingOn(table('never push to main'), ownAct('push', 'briefy/t4 to origin')).kind).toBe('ask');
    // An object spelled as an act spells it — a path, a glob, a quote — is exact: nothing else is asked about.
    expect(rulingOn(table('never merge to release/*'), { tool: 'Bash', input: { command: 'git merge feature' } }).kind).toBe('allow');
  });

  it('keeps a rule whose act cannot be read as advice, and no surface says anything holds it', () => {
    const rule = 'no deploys on fridays';
    expect(compileRule(rule).target).toBe('advice');
    expect(table(rule)).toEqual([]);
    expect(ackFor({ id: 1, strength: 'advice', text: rule, where: '' })).toBe(`kept m1 as advice everywhere — nothing can enforce “${rule}”, so it rides in the worker’s rules file and that is all`);
    expect(readBackOf([{ id: 1, text: rule, strength: 'advice' }], '')).toContain(`m1 ${rule} (nothing can enforce it)`);
  });
});

// Decided 2026-11-16: an owner's rule judges the act, read as the shell runs it — as the guard does since PR #229. On
// main before, "never deploy" refused `git commit -m "prepare deploy"`, and "never edit .env" a commit whose message
// said .env.
describe('an owner’s rule judges the act as it runs, never the words a message keeps', () => {
  const bash = (command: string): { readonly tool: string; readonly input: unknown } => ({ tool: 'Bash', input: { command } });
  const kindOf = (rule: string, command: string): string => rulingOn(table(rule), bash(command)).kind;

  it('“never deploy” still refuses a real deploy, and not a commit whose message says deploy', () => {
    for (const command of ['npm run deploy', 'wrangler deploy --env production', '"vercel" deploy']) expect([command, kindOf('never deploy', command)]).toEqual([command, 'deny']);
    for (const command of ['git commit -m "prepare deploy"', "git commit -q -F - <<'EOF'\nprepare the deploy\nEOF"]) expect([command, kindOf('never deploy', command)]).toEqual([command, 'allow']);
    expect(compileNever(['never deploy'])('Bash', { command: 'git commit -m "prepare deploy"' })).toBeNull();
  });

  it('a rule naming a file still refuses the command that touches it, however the file is quoted', () => {
    for (const command of ['sed -i s/a/b/ .env', "sed -i 's/a/b/' \".env\"", 'git add .env && git commit -m "x"']) expect([command, kindOf('never edit .env', command)]).toEqual([command, 'deny']);
    expect(kindOf('never edit .env', 'git commit -m "stop tracking .env"')).toBe('allow');
  });

  // Measured on every route (2026-11-16): neither rule refused a context tool's call, because a pattern was only tried
  // on the call's arguments; "never deploy to prod" did, by its `prod` argument.
  it('a tool call is its tool’s name and its arguments: a rule naming either refuses it, another rule does not', () => {
    const call = { tool: 'mcp__probe__deploy', input: { target: 'staging' } };
    for (const rule of ['never use mcp__probe__deploy', 'never deploy']) expect([rule, rulingOn(table(rule), call).kind]).toEqual([rule, 'deny']);
    for (const rule of ['never push to main', 'never use mcp__probe__status']) expect([rule, rulingOn(table(rule), call).kind]).toEqual([rule, 'allow']);
    // Its verb with an object the judge cannot place: a card, never a silent allow.
    expect(rulingOn(table('never deploy to prod'), call).kind).toBe('ask');
    expect(compileNever(['never deploy'])(call.tool, call.input)).toBe('never deploy');
  });
});

describe('a rule outranks the profile, and the hook only ever hears the denials', () => {
  // `compileNever` is what the vendor's pre-tool hook consults, and a hook has nowhere to put a question.
  it('gives the hook a deny and hides an ask from it, rather than turning the ask into a refusal', () => {
    const forbid = compileNever([...OWNER]);
    expect(forbid('Bash', { command: 'deploy to cloudflare' })).toBe(OWNER[1]);
    expect(forbid('Bash', { command: 'git merge x into main' })).toBeNull();
  });
});

/** A store and the curator that writes into it, in the repo named. One helper, because the ack names the repo
 *  and half these tests care which one. */
const curatorIn = (repo: string): { readonly store: Store; readonly curator: ReturnType<typeof createCurator> } => {
  const store = openStore(':memory:');
  if (!store.ok) throw new Error('no store');
  return { store: store.value, curator: createCurator(store.value, createBus(), repo) };
};

const seeded = (...rules: readonly string[]): Store => {
  const { store, curator } = curatorIn('/repo');
  for (const text of rules) curator.propose({ text, kind: 'rule', tags: [], source: 'turn:t1' });
  return store;
};

// The chat's own ledger is gone (2026-12-13): the conversation is the CLI's, and a standing rule still reaches the one
// table the judge reads through `remember`.
describe('a standing rule kept with remember', () => {
  it('still makes the judge refuse the act it forbids and ask before the act it asks about', async () => {
    const ctx = toolCtx('/repo');
    for (const text of ['never deploy to cloudflare', "don't merge to main without my permission"]) expect((await tools().call('remember', { text, kind: 'rule' }, ctx)).ok).toBe(true);
    const judge = judgeOf(ctx.store);
    expect(judge({ tool: 'Bash', input: { command: 'deploy to cloudflare now' } }).kind).toBe('deny');
    expect(judge({ tool: 'Bash', input: { command: 'git merge --no-ff feature into main' } }).kind).toBe('ask');
    expect(judge({ tool: 'Bash', input: { command: 'npm test' } }).kind).toBe('allow');
  });
});

describe('a rule kept for one repo binds there alone (row 53)', () => {
  // The judge lists the rules through the repo's own view of the store (`store-repo.ts`). Listed for every repo, a rule
  // `/import` kept for one refused the same act in all of them, where `/memory` did not list it and `/forget` could not
  // reach it.
  it('refuses the act in its own repo and lets it through in another', () => {
    const { store, curator } = curatorIn('/r/api');
    curator.propose({ text: 'never deploy to cloudflare', kind: 'rule', source: 'import:~/r/api/AGENTS.md', here: true });
    const act = { tool: 'Bash', input: { command: 'deploy to cloudflare now' } };
    expect([judgeOf(forRepo(store, '/r/api'))(act).kind, judgeOf(forRepo(store, '/r/site'))(act).kind]).toEqual(['deny', 'allow']);
  });
});

describe('briefy’s own acts go through the judge (P11 gap 3)', () => {
  it('refuses briefy’s merge in the owner’s own words, and counts the rule as fired', () => {
    const store = seeded('never merge to main');
    const judged = judgeOf(store)(ownAct('merge', 'briefy/t4 into main'));
    expect(judged.kind).toBe('deny');
    expect(store.ratchetOf(judged.kind === 'allow' ? 0 : judged.id)).toMatchObject({ value: { fired: 1, target: 'judge' } });
  });

  it('raises a card for an ask rule and does the act only on yes', async () => {
    const store = seeded("don't merge to main without my permission");
    const asked: string[] = [];
    const asker = (answer: string) => ({ ask: (text: string) => { asked.push(text); return Promise.resolve(answer); }, answer: () => true, pending: () => [], denyAll: () => 0, withdraw: () => 0, waitedOn: () => [], unask: () => 0, closed: () => undefined });
    const yes = await mayBriefy({ store, asker: asker('allow') }, 'merge', 'briefy/t4 into main');
    expect(yes.ok).toBe(true);
    expect(asked[0]).toContain('briefy is about to merge briefy/t4 into main');
    // The card names the rule in the words it was said.
    expect(asked[0]).toContain("your rule: don't merge to main without my permission");
    const no = await mayBriefy({ store, asker: asker('deny') }, 'merge', 'briefy/t4 into main');
    expect(no.ok).toBe(false);
    expect(no.ok ? '' : no.error).toContain('nothing was merged');
  });

  // No client is not a loophole. A rule that says ask, with nobody to ask, stops the act.
  it('refuses rather than proceeds when there is no client to raise the card on', async () => {
    const store = seeded('ask me before merge to main');
    const alone = await mayBriefy({ store }, 'merge', 'briefy/t4 into main');
    expect(alone.ok).toBe(false);
    expect(alone.ok ? '' : alone.error).toContain('no client attached to ask');
  });

  it('says nothing at all about an act no rule covers', async () => {
    const store = seeded('never deploy to cloudflare');
    expect((await mayBriefy({ store }, 'merge', 'briefy/t4 into main')).ok).toBe(true);
  });

  // With the jail off the workers ran unconfined: a delivery nobody typed is held before the table — no card raised,
  // no rule fired — while the same act typed, an act that delivers nothing, and the jail on are judged as ever.
  it('holds an unattended merge, PR, push or deploy while the jail is off, and nothing typed', async () => {
    const store = seeded('ask me before merge to main');
    const asked: string[] = [];
    const asker = { ask: (text: string) => { asked.push(text); return Promise.resolve('allow'); }, answer: () => true, pending: () => [], denyAll: () => 0, withdraw: () => 0, waitedOn: () => [], unask: () => 0, closed: () => undefined };
    vi.stubEnv('BRIEFY_JAIL', 'off');
    try {
      for (const verb of ['merge', 'pr', 'push', 'deploy'] as const) {
        const held = await mayBriefy({ store, asker, unattended: true }, verb, 'briefy/t4 into main');
        expect(held.ok ? '' : held.error, verb).toContain('the jail is off (BRIEFY_JAIL=off)');
      }
      expect(asked).toEqual([]);
      const rules = store.byKind('rule');
      const ids = rules.ok ? rules.value.map((r) => r.id) : [];
      expect(ids).toHaveLength(1);
      for (const id of ids) expect(store.ratchetOf(id)).not.toMatchObject({ value: { fired: 1 } });
      expect((await mayBriefy({ store, asker }, 'merge', 'briefy/t4 into main')).ok).toBe(true);
      expect(asked).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); }
    vi.stubEnv('BRIEFY_JAIL', '');
    try { expect((await mayBriefy({ store: seeded(), unattended: true }, 'merge', 'briefy/t4 into main')).ok).toBe(true); } finally { vi.unstubAllEnvs(); }
  });
});

describe('the ack says which enforcer holds it (P11 gap 4)', () => {
  const OTHER_DEPLOY = 'any other deploy raises a card that quotes it';
  it('names the enforcer for each of the five strengths', () => {
    expect(ackFor({ id: 3, strength: 'judge', text: 'never deploy to cloudflare', where: 'F_0' })).toBe(`kept m3 for F_0: never deploy to cloudflare — ${HELD.judge}; ${OTHER_DEPLOY}; /why explains it`);
    expect(ackFor({ id: 3, strength: 'judge', text: 'never deploy to fly.io', where: '' })).toBe(`kept m3 everywhere: never deploy to fly.io — ${HELD.judge}; /why explains it`);
    expect(ackFor({ id: 4, strength: 'ask', text: 'ask me before merge to main', where: '' })).toContain(HELD.ask);
    expect(ackFor({ id: 5, strength: 'jail', text: 'never touch /etc/hosts', where: 'repo' })).toContain(HELD.jail);
    expect(ackFor({ id: 6, strength: 'check', text: 'always run npm test before every commit', where: '' })).toContain(HELD.check);
  });

  // The failure this half of the item exists to remove: "kept" over a line nothing can enforce.
  it('says plainly when nothing can enforce it, and never calls it kept', () => {
    const said = ackFor({ id: 7, strength: 'advice', text: 'keep functions short', where: '' });
    expect(said).toContain('as advice');
    expect(said).toContain('nothing can enforce');
    expect(said).toContain('keep functions short');
  });

  it('the curator hands the ack and the enforcer back with the id', () => {
    const { curator } = curatorIn('/code/F_0');
    const rule = curator.propose({ text: 'never deploy to cloudflare', kind: 'rule', tags: [], source: 'turn:t1' });
    expect(rule.ok && rule.value.held).toBe('judge');
    // Said in the conversation with no place, a rule stays in its project (task row 97) — and the ack says so.
    expect(rule.ok ? rule.value.ack : '').toBe(`kept m${rule.ok ? String(rule.value.id) : ''} for F_0: never deploy to cloudflare — ${HELD.judge}; ${OTHER_DEPLOY}; /why explains it`);
    // Every other kind is a fact, not a rule: calling one `advice` would read as a rule that failed to compile.
    const fact = curator.propose({ text: 'the deploy script lives in scripts/', kind: 'project', tags: [], source: 'turn:t2' });
    expect(fact.ok && fact.value.held).toBeNull();
  });

  it('the compiler and the ack agree about every rule, so the word is never guessed twice', () => {
    for (const text of [...OWNER, 'never touch /etc/hosts', 'always run npm test before every commit', 'keep functions short']) {
      const strength = compileRule(text).target;
      expect(ackFor({ id: 1, strength, text, where: '' }), text).toContain(strength === 'advice' ? 'nothing can enforce' : HELD[strength]);
    }
  });

  // Row 41: a rule that acts past its strength was said by its strength alone. The opt-in that pushes main to origin
  // after every merge was kept "as advice — nothing can enforce it … and that is all", and a worker limit read so on
  // the phone and in `/memory` while the fleet held it. Every surface that says what holds a rule says what it does.
  it('says what a rule does past its strength, wherever it says what holds one', () => {
    const PUSHES = 'it lets briefy push landed work to origin after every merge';
    const DOES: Readonly<Record<string, string>> = {
      'push task branches to origin': PUSHES,
      'push to origin is fine': PUSHES,
      'run at most 3 workers here': 'the fleet holds it: at most 3 workers at once, from the next task',
      'never deploy on fridays': OTHER_DEPLOY,
    };
    for (const [text, does] of Object.entries(DOES)) {
      const h = bootHarness();
      const ack = keep(h.curator, { text, kind: 'rule', source: 'turn:t1' });
      const rows = listMemories(h.store, { kind: 'rule' });
      const phone = h.seen.flatMap((e) => outbound(e)?.text ?? []);
      const said = [ack, ...phone, ...memoryLines(rows, Date.now(), strengthsIn(h.store)), whyText(h.store, `m${String(rows[0]?.id)}`, h.repo)];
      expect([text, said.length, said.filter((s) => !s.includes(does))]).toEqual([text, 4, []]);
    }
    // A strength that holds the rule as well keeps its own words, and the effect follows them.
    expect(ackFor({ id: 2, strength: 'permit', text: 'push to origin is fine', where: '' })).toBe(`kept m2 everywhere: push to origin is fine — ${HELD.permit}; ${PUSHES}; /why explains it`);
    // The read-back carries several rules on one row, each in a few words.
    expect(readBackOf([{ id: 1, text: 'push task branches to origin', strength: 'advice' }, { id: 2, text: 'run at most 3 workers here', strength: 'advice' }], 'F_0')).toBe(
      'kept for F_0: m1 push task branches to origin (lets briefy push landed work) · m2 run at most 3 workers here (held by the fleet). Right? — say it again differently to correct it',
    );
  });
});


describe('own delivery permission through awaited work', () => {
  it('consumes a one-shot override once while rechecking the approved policy without another consumption', async () => {
    const store = seeded('ask me before merge to main');
    const rules = store.byKind('rule');
    if (!rules.ok || rules.value[0] === undefined) throw new Error('missing rule');
    expect(store.overridden(rules.value[0].id, 1, 'this merge is allowed').ok).toBe(true);
    const consume = vi.spyOn(store, 'consumeOverride');
    try {
      const allowed = await captureOwnPermission({ store }, 'merge', 'work into main');
      expect(allowed.ok).toBe(true);
      if (!allowed.ok) throw new Error(allowed.error);
      expect([allowed.value.current().ok, allowed.value.current().ok]).toEqual([true, true]);
      expect(checkOwnPermission({ store }, 'merge', 'work into main').ok).toBe(false);
      expect(consume).toHaveBeenCalledTimes(1);
    } finally { consume.mockRestore(); store.close(); }
  });

  it('refuses missing rule reads both before authorization and after an allowed decision', async () => {
    const store = seeded('never deploy to production');
    const allowed = await captureOwnPermission({ store }, 'merge', 'work into main');
    if (!allowed.ok) throw new Error(allowed.error);
    const read = vi.spyOn(store, 'byKind').mockReturnValue(err(new Error('rules unavailable')));
    try {
      expect((await mayBriefy({ store }, 'merge', 'work into main')).ok).toBe(false);
      expect((await captureOwnPermission({ store }, 'merge', 'work into main')).ok).toBe(false);
      expect(allowed.value.current()).toEqual(err('authorization rules cannot be read; no delivery was authorized'));
    } finally { read.mockRestore(); store.close(); }
  });
});

// Walk 7: `/override m20` was spent by the chat reading package.json to write the brief, and a worker call meets the
// hook and the gate, so the worker was refused and `/why` said "0 overridden".
describe('an override is for one piece of work, not one check', () => {
  const readPkg = { tool: 'Read', input: { file_path: '/repo/package.json' } };
  const editPkg = { tool: 'Edit', input: { file_path: '/repo/package.json', old_string: 'a', new_string: 'b' } };
  const ruleId = (store: Store): number => {
    const rows = store.byKind('rule');
    return rows.ok ? (rows.value[0]?.id ?? 0) : 0;
  };

  it('lets the chat look without spending it, then lets the spending call through both its checks, and nothing more', async () => {
    const store = seeded('never touch package.json');
    const id = ruleId(store);
    try {
      expect(judgeOf(store)(readPkg).kind).toBe('deny');
      expect(store.overridden(id, 1, 'add the stats script').ok).toBe(true);
      // The chat reads to write the brief: let through, the override kept for the work.
      expect([judgeOf(store)(readPkg).kind, judgeOf(store)(readPkg).kind]).toEqual(['allow', 'allow']);
      // The task's first call spends it at its hook — on the light route as `write_file {path}` — and its gate, later and
      // as `Write {file_path}`, passes too. "Once" means once: the same act again, or any other, is refused.
      const task = judgeOf(store, '22');
      expect(task({ tool: 'write_file', input: { path: '/repo/package.json', content: 'x' } }).kind).toBe('allow');
      await Promise.resolve();
      const gate = { tool: 'Write', input: { file_path: '/repo/package.json' } };
      expect([task(gate).kind, task(gate).kind, task(editPkg).kind]).toEqual(['allow', 'deny', 'deny']);
      // Another task, and the chat once it is spent, meet the rule again.
      expect([judgeOf(store, '23')(editPkg).kind, judgeOf(store)(readPkg).kind]).toEqual(['deny', 'deny']);
      const after = store.ratchetOf(id);
      expect(after.ok && after.value !== null ? [after.value.pending, after.value.lastOverride?.why] : null).toEqual([false, 'add the stats script']);
      expect(whyText(store, `m${String(id)}`, '/repo')).toContain('last overridden');
    } finally { store.close(); }
  });

  it('is spent by the chat’s own change, which holds nothing for a task', () => {
    const store = seeded('never touch package.json');
    try {
      store.overridden(ruleId(store), 1, 'once');
      expect([judgeOf(store)(editPkg).kind, judgeOf(store)(editPkg).kind]).toEqual(['allow', 'deny']);
    } finally { store.close(); }
  });

  it('lets every file of the one patch that spent it through, and nothing after it', async () => {
    const store = seeded('never touch package.json');
    try {
    store.overridden(ruleId(store), 1, 'one patch');
    // A Codex patch is checked file by file in one go: one call.
    const task = judgeOf(store, '22');
    const lock = { tool: 'Edit', input: { file_path: '/repo/sub/package.json' } };
    expect([task(editPkg).kind, task(lock).kind]).toEqual(['allow', 'allow']);
    await Promise.resolve();
    expect([task(lock).kind, task({ tool: 'Edit', input: { file_path: '/repo/x/package.json' } }).kind]).toEqual(['allow', 'deny']);
    } finally { store.close(); }
  });
});
