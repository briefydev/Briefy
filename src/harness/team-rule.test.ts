// **A rule for the team** (task row 93): a line said "for the team" is written into the repo's `.briefy.json`, committed on
// its own, and held for the repo at once; a line the team's file would drop is said back, and nothing is written.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCurator } from '../memory/curator.js';
import { preferencesFor } from '../memory/preferences.js';
import { attachTo, quietWorker } from '../evals/kit.js';
import { NO_AUTH } from '../evals/scripted.js';
import type { Store } from '../memory/store.js';
import { commitFiles, fixtureRepo, tempRepo } from '../workers/fixture.js';
import { bootShared } from './boot.js';
import { DECLARATION, declaredSelf } from './checks.js';
import { bootHarness } from './fixture.js';
import { git } from './task-fixture.js';
import { keptFor, teamRulesAt } from './team-rule.js';

describe('a rule said for the team (row 93)', () => {
  it('is written to .briefy.json and committed alone — your other changes stay yours — and holds for the repo at once', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, 'NOTES.md'), 'mine, not committed\n');
    const h = bootHarness();
    const said = await keptFor({ repo, curator: createCurator(h.store, h.bus, repo) }, 't1', 'for the team: never merge into master');
    expect(said).toMatch(/^kept m\d+ for \S+: never merge into master — .* · for your team: written to \.briefy\.json and committed \([0-9a-f]{8}\) — everyone who pulls it holds to it$/u);
    expect(JSON.parse(git(repo, ['show', 'HEAD:.briefy.json']))).toEqual({ checks: [], ask: ['never merge into master'] });
    expect(git(repo, ['status', '--porcelain'])).toBe('?? NOTES.md\n');
    expect((await declaredSelf(repo)).ask).toEqual(['never merge into master']);
    // Said again, it is the team's already: nothing new is written.
    expect(await keptFor({ repo, curator: createCurator(h.store, h.bus, repo) }, 't2', 'never merge into master for the team')).toMatch(/· for your team: already in \.briefy\.json$/u);
  });

  it('takes a preference, which the file keeps too, and refuses prose, a folder with no repo and nothing else', async () => {
    const repo = await tempRepo();
    const h = bootHarness();
    const curator = createCurator(h.store, h.bus, repo);
    expect(await keptFor({ repo, curator }, 't1', 'always squash merges for the team')).toMatch(/for your team: written to \.briefy\.json/u);
    expect(preferencesFor(h.store, repo).way?.value).toBe('squash');
    expect((await declaredSelf(repo)).ask).toEqual(['always squash merges']);
    const before = readFileSync(join(repo, '.briefy.json'), 'utf8');
    expect(await keptFor({ repo, curator }, 't2', 'for the team: keep functions short')).toBe('not kept: .briefy.json holds a "never …", an "ask me before …" or a setting like "always squash merges" — it would drop this line');
    expect(readFileSync(join(repo, '.briefy.json'), 'utf8')).toBe(before);
    expect(await keptFor({ repo: '', curator: createCurator(h.store, h.bus) }, 't3', 'for the team: never push to main')).toBe("not kept: a rule for the team lives in a repo's .briefy.json, and this folder is not a git repo");
  });

  /** The line said for the team, with nothing written to the team's file, committed or held as a rule. */
  const keptNoTeamRule = async (input: string): Promise<{ readonly said: string; readonly h: ReturnType<typeof bootHarness>; readonly repo: string }> => {
    const repo = await tempRepo();
    const h = bootHarness();
    const team = (): readonly string[] => [git(repo, ['rev-parse', 'HEAD']), readFileSync(join(repo, '.briefy.json'), 'utf8')];
    const before = team();
    const said = await keptFor({ repo, curator: createCurator(h.store, h.bus, repo) }, 't1', input);
    expect(team()).toEqual(before);
    expect(h.store.byKind('rule', repo)).toEqual({ ok: true, value: [] });
    return { said, h, repo };
  };

  // S47/S67/S108, "when unsure, ask once": a line unsure of its kind is asked about, for the team as anywhere, and
  // nothing is written to the team's file or kept until the owner answers.
  it('asks which kind an unsure line is, and writes nothing until it is answered', async () => {
    const { said } = await keptNoTeamRule('Not sure whether this is a rule or a fact: never merge into master for the team');
    expect(said).toBe('Nothing kept yet: keep “never merge into master for the team” as a rule, or as a fact about this project?');
  });

  // The "As a fact" chip answers that question (`ui/offer.ts`): the line is kept as a project fact, and no team rule
  // is written, committed or held.
  it('keeps the fact chip’s answer as a fact, and writes no rule for the team', async () => {
    const { said, h, repo } = await keptNoTeamRule('remember as a fact: never merge into master for the team');
    expect(said).toMatch(/^kept m\d+$/u);
    const facts = h.store.byKind('project', repo);
    expect(facts.ok && facts.value.map((m) => m.text)).toEqual(['never merge into master for the team']);
  });
});

const PUSH = 'never push to main';
const DEPLOY = 'ask me before deploy to production';
/** The team's file with this `ask` list, as its text. */
const asking = (ask: readonly string[]): string => `${JSON.stringify({ checks: [], ask })}\n`;
/** The rules a repo holds from its team's file: each row's id and words. */
const teamRows = (store: Pick<Store, 'byKind'>, repo: string): readonly { readonly id: number; readonly text: string }[] => {
  const rows = store.byKind('rule', repo);
  return (rows.ok ? rows.value : []).filter((m) => m.source === DECLARATION && m.repo === repo).map((m) => ({ id: m.id, text: m.text }));
};
type Harness = ReturnType<typeof bootHarness>;
type Rows = ReturnType<typeof teamRows>;
/** Where a repo stands: the rows it holds from its team's file, and what was said of each rule that left with its line. */
type Stand = readonly [Rows, readonly string[]];
const gone = (text: string): string => `the team’s .briefy.json no longer holds this rule, here or on main: “${text}” — it no longer applies`;

/** A repo whose team wrote these lines on main and a store that attached to it once, holding `held`. `attach` is what
 *  the boot does with the file each time the folder attaches (`boot.ts`); `again` attaches and says where the repo
 *  stands; `team` commits a new list on the branch checked out, and `after` attaches again once it has. `on` checks
 *  out: `older`, a branch cut where main began, is there to go to. */
type Team = { readonly repo: string; readonly h: Harness; readonly held: Rows; readonly attach: (h?: Harness) => Promise<void>; readonly again: () => Promise<Stand>; readonly team: (ask: readonly string[]) => Promise<void>; readonly after: (ask: readonly string[]) => Promise<Stand>; readonly on: (...to: readonly string[]) => void };
const attached = async (ask: readonly string[]): Promise<Team> => {
  const repo = await fixtureRepo({ [DECLARATION]: asking(ask) }, 'the team’s rules');
  const h = bootHarness();
  const attach = async (into = h): Promise<void> => { teamRulesAt({ repo, store: into.store, curator: createCurator(into.store, into.bus, repo), bus: into.bus }, await declaredSelf(repo)); };
  const again = async (): Promise<Stand> => {
    await attach();
    return [teamRows(h.store, repo), h.seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'declared' ? [e.detail] : []))];
  };
  const team = (list: readonly string[]): Promise<void> => commitFiles(repo, { [DECLARATION]: asking(list) }, 'the team changes its file');
  git(repo, ['branch', 'older']);
  await attach();
  return { repo, h, held: teamRows(h.store, repo), attach, again, team, after: async (list) => { await team(list); return again(); }, on: (...to) => { git(repo, ['checkout', '-q', ...to]); } };
};

// The owner, 2026-11-25: "A rule deleted from the team's .briefy.json stops applying the next time the folder attaches."
describe('a rule the team took out of .briefy.json', () => {
  it('is out of force the next time the folder attaches, and a line still there keeps its row', async () => {
    const repo = await fixtureRepo({ [DECLARATION]: asking([PUSH, DEPLOY]) }, 'the team’s rules');
    const shared = await bootShared({ cwd: repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null });
    if (!shared.ok) throw new Error(shared.error);
    const first = await attachTo(shared.value, repo, [quietWorker()]);
    const held = teamRows(first.store, repo);
    expect(held.map((m) => m.text)).toEqual([PUSH, DEPLOY]);
    await first.stop();
    await commitFiles(repo, { [DECLARATION]: asking([DEPLOY]) }, 'the team drops a rule');
    const second = await attachTo(shared.value, repo, [quietWorker()]);
    expect(teamRows(second.store, repo)).toEqual(held.filter((m) => m.text === DEPLOY));
    await second.stop();
    await shared.value.close();
  });

  // Forgotten the one way anything is (`curator.forget`): nothing starts, resumes or is answered for it, so a task the
  // rule had parked stays parked, as it does after `/forget`.
  it('is said once, in plain words, and a task the rule had parked is left as /forget leaves it', async () => {
    const t = await attached([PUSH, DEPLOY]);
    const parked = t.h.store.addTask('push the release to main', 'implement');
    if (!parked.ok) throw parked.error;
    expect(t.h.store.updateTask(parked.value, { state: 'blocked' }).ok).toBe(true);
    const before = t.h.seen.length;
    expect(await t.after([DEPLOY])).toEqual([t.held.filter((m) => m.text === DEPLOY), [gone(PUSH)]]);
    expect(t.h.seen.slice(before).map((e) => e.type)).toEqual(['memory.forgotten', 'task.alert', 'memory.duplicate']);
    expect(t.h.seen[before]).toMatchObject({ type: 'memory.forgotten', id: t.held[0]?.id, text: PUSH, here: true, quiet: true });
    const rows = t.h.store.tasks();
    expect(rows.ok && rows.value.map((r) => [r.id, r.state])).toEqual([[parked.value, 'blocked']]);
    expect((await t.again())[1]).toEqual([gone(PUSH)]);
  });

  /** HEAD moved to a branch that was never born: git can show nothing of it, and list nothing. */
  const unborn = (repo: string): Promise<void> => {
    git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/nowhere']);
    return Promise.resolve();
  };
  type Change = (repo: string) => Promise<void>;
  const broken: Change = (repo) => commitFiles(repo, { [DECLARATION]: 'not json at all' }, 'a broken file');
  const noList: Change = (repo) => commitFiles(repo, { [DECLARATION]: '{"checks":[],"ask":"never push to main"}\n' }, 'a list that is none');
  const UNREAD: readonly (readonly [string, Change])[] = [['does not parse', broken], ['is no declaration', noList], ['is one git cannot read', unborn]];
  it.each(UNREAD)('keeps every rule where the file %s: nothing falls out of force over a file nobody read', async (_why, unread) => {
    const t = await attached([PUSH, DEPLOY]);
    await unread(t.repo);
    expect(await declaredSelf(t.repo)).toMatchObject({ ask: [], listed: null });
    expect(await t.again()).toEqual([t.held, []]);
  });

  it('reads a file the team deleted as holding no rule only once git lists HEAD without it', async () => {
    const t = await attached([PUSH]);
    // Gone from the folder and still committed: HEAD is what the team holds, and it holds the line.
    rmSync(join(t.repo, DECLARATION));
    expect((await declaredSelf(t.repo)).listed).toEqual([PUSH]);
    expect((await t.again())[0]).toEqual(t.held);
    git(t.repo, ['commit', '-q', '-am', 'the team deletes its file']);
    expect((await declaredSelf(t.repo)).listed).toEqual([]);
    expect(await t.again()).toEqual([[], [gone(PUSH)]]);
  });

  it('touches no rule of yours, of another source or of another repo that declares the same line', async () => {
    const t = await attached([PUSH, DEPLOY]);
    const other = await attached([PUSH]);
    await other.attach(t.h);
    const here = createCurator(t.h.store, t.h.bus, t.repo);
    here.propose({ text: 'never merge into master in this project', kind: 'rule', source: 'turn:t1', provenance: 'user' });
    here.propose({ text: 'never commit to release', kind: 'rule', source: 'AGENTS.md', provenance: 'scan', here: true });
    const all = (): readonly string[] => { const rows = t.h.store.byKind('rule'); return (rows.ok ? rows.value : []).map((m) => `#${String(m.id)} ${m.source} ${m.repo === t.repo ? 'here' : 'there'}: ${m.text}`); };
    const before = all();
    const [, said] = await t.after([]);
    expect(all()).toEqual(before.filter((line) => !line.includes(`${DECLARATION} here`)));
    expect(teamRows(t.h.store, other.repo).map((m) => m.text)).toEqual([PUSH]);
    expect(said).toEqual([gone(PUSH), gone(DEPLOY)]);
  });

  const MOVES: readonly (readonly [string, readonly (readonly string[])[], readonly string[], readonly string[]])[] = [
    ['a line edited in place leaves, and the line it became is held', [['never push to master', DEPLOY]], ['never push to master', DEPLOY], [gone(PUSH)]],
    ['a line turned into its opposite leaves, and the opposite is held', [['ask me before pushing to main', DEPLOY]], ['ask me before push to main', DEPLOY], [gone(PUSH)]],
    ['a line removed and added back is held again', [[DEPLOY], [DEPLOY, PUSH]], [PUSH, DEPLOY], [gone(PUSH)]],
  ];
  it.each(MOVES)('%s', async (_name, files, texts, said) => {
    const t = await attached([PUSH, DEPLOY]);
    let stand: Stand = [t.held, []];
    for (const ask of files) stand = await t.after(ask);
    expect(stand[0].map((m) => m.text).sort()).toEqual([...texts].sort());
    // The line the team never touched keeps its own row through every move.
    expect(stand[0].filter((m) => m.text === DEPLOY)).toEqual(t.held.filter((m) => m.text === DEPLOY));
    expect(stand[1]).toEqual(said);
  });

  it('keeps the row of a line the team gave an end, or says another way', async () => {
    const t = await attached([PUSH, DEPLOY]);
    for (const push of ['never push to main until friday', 'don’t push to main', 'Never push to main.']) expect(await t.after([push, DEPLOY])).toEqual([t.held, []]);
  });

  it('keeps each clause of a longer line while the line stands, and takes them all when it goes', async () => {
    const both = await attached(['never push to main and never merge into master']);
    expect(both.held.map((m) => m.text)).toEqual([PUSH, 'never merge into master']);
    expect(await both.again()).toEqual([both.held, []]);
    expect(await both.after([])).toEqual([[], [gone(PUSH), gone('never merge into master')]]);
  });

  // The independent read of this change: the file was read at HEAD alone, so a branch cut before the team added a line,
  // a bisect or a stopped rebase forgot a rule main still holds — and said the team's file no longer held it.
  it('keeps a rule main still holds while a branch without its line is checked out, and drops it once main lets it go', async () => {
    const t = await attached([PUSH, DEPLOY]);
    t.on('older');
    expect(await t.after([DEPLOY])).toEqual([t.held, []]);
    t.on('main');
    await t.team([DEPLOY]);
    t.on('older');
    const left = [t.held.filter((m) => m.text === DEPLOY), [gone(PUSH)]];
    expect(await t.again()).toEqual(left);
    expect(await t.again()).toEqual(left);
  });

  it('reads a detached HEAD as its own commit’s file beside main’s', async () => {
    const t = await attached([PUSH, DEPLOY]);
    await t.team([DEPLOY]);
    // Main let the line go one commit on; the commit checked out still holds it.
    t.on('--detach', 'HEAD~1');
    expect(await t.again()).toEqual([t.held, []]);
    t.on('--detach', 'main');
    const [, said] = await t.again();
    expect(said).toEqual([gone(PUSH)]);
  });

  /** A change made to main's file from the branch checked out, which is checked out again after it. */
  const onMain = (change: Change): Change => async (repo) => {
    git(repo, ['checkout', '-q', 'main']);
    await change(repo);
    git(repo, ['checkout', '-q', '-']);
  };
  const noMain: Change = (repo) => {
    git(repo, ['branch', '-q', '-D', 'main']);
    return Promise.resolve();
  };
  const deleted: Change = (repo) => {
    git(repo, ['rm', '-q', DECLARATION]);
    git(repo, ['commit', '-q', '-m', 'the team deletes its file']);
    return Promise.resolve();
  };
  const NO_MAIN: readonly (readonly [string, Change])[] = [['is not here', noMain], ['holds a file that does not parse', onMain(broken)], ['holds a file that is no declaration', onMain(noList)]];
  it.each(NO_MAIN)('keeps every rule where main %s, whatever the branch checked out holds', async (_why, spoil) => {
    const t = await attached([PUSH, DEPLOY]);
    t.on('older');
    await t.team([]);
    await spoil(t.repo);
    const read = await declaredSelf(t.repo);
    expect([read.ask, read.listed, read.landsOn, await t.again()]).toEqual([[], null, 'main', [t.held, []]]);
  });

  it('reads a file main deleted as holding no rule only once git lists main without it', async () => {
    const t = await attached([PUSH]);
    t.on('older');
    expect(await t.after([])).toEqual([t.held, []]);
    expect(await onMain(deleted)(t.repo).then(() => t.again())).toEqual([[], [gone(PUSH)]]);
  });

  // A line `addDeclaredRule` found in the folder's file is held before any commit holds it (`keptFor`).
  it('keeps a rule the file in the folder holds and no commit does, and every rule while that file does not read', async () => {
    const t = await attached([DEPLOY]);
    writeFileSync(join(t.repo, DECLARATION), asking([DEPLOY, PUSH]));
    expect(await keptFor({ repo: t.repo, curator: createCurator(t.h.store, t.h.bus, t.repo) }, 't1', `for the team: ${PUSH}`)).toMatch(/· for your team: already in \.briefy\.json$/u);
    const both = teamRows(t.h.store, t.repo);
    expect(both.map((m) => m.text)).toEqual([DEPLOY, PUSH]);
    expect(await t.again()).toEqual([both, []]);
    writeFileSync(join(t.repo, DECLARATION), '{ "checks": [], "ask": [');
    expect(await t.again()).toEqual([both, []]);
    t.on('--', DECLARATION);
    expect(await t.again()).toEqual([t.held, [gone(PUSH)]]);
  });

  // `preferences.ts teamRefuses`: the team's stored `never` outranks your `allow`, so it has to leave with its line.
  it('lets your own allow hold once the team’s never has left its file, as the settings dialog reads it', async () => {
    const t = await attached(['never add co-author lines']);
    createCurator(t.h.store, t.h.bus, t.repo).propose({ text: 'allow co-author lines in this project', kind: 'rule', source: 'settings' });
    const held = (): readonly unknown[] => { const c = preferencesFor(t.h.store, t.repo).coauthor; return [c?.value, c?.source]; };
    expect(held()).toEqual(['off', DECLARATION]);
    await t.after([]);
    expect(held()).toEqual(['on', 'settings']);
  });
});
