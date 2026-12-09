// What Briefy saves into the project (`kept-saved.ts`): a real repo, a store of the test's own, a task whose completion's
// checks kept files — and the folder read back afterwards, its names, bytes and modes, never the code's own words for them.
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBus, type EventBus, type KeptFile, type Stamped } from '../core/events.js';
import { CHECKS_RED, madeAsk, madeForReview, madeLines, madeReady, madeShort, NO_CHECKED_COMMIT, NOT_CHECKED, NOT_CHECKED_ALONE } from '../core/made.js';
import { gitIn, tempDir, tempRepo } from '../workers/fixture.js';
import { fakeDone } from './completion-fixture.js';
import { recording } from './fixture.js';
import { carriedDraft, saveDraft, saveFinal } from './kept-saved.js';
import { madeOf } from './made-of.js';
import { filedTask, keptBy, keptInStore } from './task-fixture.js';
import { verifiedCheck, verifiedRows } from './verified-check.js';
import { BROUGHT, type Check } from './verify.js';

type Calls = NonNullable<NonNullable<Parameters<typeof saveDraft>[3]>['calls']>;
/** A name taken between the look and the link — another daemon on this repo — the first time only. */
const takenAhead = (): Calls => {
  let ahead = true;
  return { link: async (from, to) => { if (ahead) await writeFile(to, 'theirs'); ahead = false; await link(from, to); } };
};
/** Noon on 29 November where the test runs: the day a save names its files by. */
const DAY = new Date(2026, 10, 29, 12).getTime();
const NEXT_DAY = new Date(2026, 10, 30, 12).getTime();
const TALL = { seconds: 3, width: 1080, height: 1920, sound: false };
/** The commit a completion checked, and the one a take landed. */
const HEAD = 'a'.repeat(40);
/** A process that is not running: what a daemon that stopped mid-save left its temporaries under. */
const GONE = 99_999_999;
const sha = (bytes: string): string => createHash('sha256').update(bytes).digest('hex');

/** A project folder of this name with git in it, and what each room of its Exports holds now, hidden files too. */
const project = async (name: string) => {
  const repo = await tempRepo(join(await tempDir(), name));
  const exports = join(await realpath(repo), 'Exports');
  const room = (of: 'Drafts' | 'Final') => ({ held: async (): Promise<readonly string[]> => (await readdir(join(exports, of)).catch(() => [])).sort(), bytesOf: (file: string) => readFile(join(exports, of, file), 'utf8') });
  return { repo, exports, drafts: room('Drafts'), finals: room('Final') };
};
type Project = Awaited<ReturnType<typeof project>>;

type At = { readonly store: string; readonly bus?: EventBus; readonly now?: number; readonly calls?: Calls; readonly pid?: number; readonly head?: string; readonly deadline?: number };
const options = (at: At) => {
  const ms = at.deadline;
  return { store: at.store, now: () => at.now ?? DAY, ...(at.calls === undefined ? {} : { calls: at.calls }), ...(at.pid === undefined ? {} : { pid: at.pid }), ...(ms === undefined ? {} : { deadline: () => ms }) };
};
/** The completion of `head` a build writes after its verdict (`completion-run.ts`): what a take before drafts reads. */
const doneAt = (bus: EventBus, taskId: string, head: string, disposition: 'passing' | 'accepted' = 'passing'): void => {
  bus.emit({ type: 'task.done', taskId, summary: 'rendered it', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, completion: { receipt: head, head, tree: head, disposition } });
};
/** A task whose completion's checks kept `files` — its render passed, beside a red check where it is `red` — its draft
 *  saved and its take kept as final, and every `task.saved` its records said. */
const taken = (files: readonly KeptFile[], o: { readonly red?: true } = {}) => {
  const t = filedTask('render the film');
  const done = fakeDone(t.store, t.id, { summary: 'rendered it' });
  if (!done.ok) throw done.error;
  const { bus, seen } = recording(t.store);
  const saves = (): readonly Extract<Stamped, { type: 'task.saved' }>['files'][] => seen.flatMap((e) => (e.type === 'task.saved' ? [e.files] : []));
  return {
    saves,
    store: t.store,
    id: t.id,
    /** Its verdict and the completion after it, as a build before drafts left them: the film kept, and no draft saved. */
    verified: (): void => {
      bus.emit({ type: 'task.verified', taskId: t.id, passed: true, checks: keptBy(files, o).checks.map(verifiedCheck) });
      doneAt(bus, t.id, HEAD);
    },
    draft: (repo: string, at: At): Promise<void> => saveDraft({ store: t.store, bus: at.bus ?? bus }, repo, { taskId: t.id, head: at.head ?? HEAD, v: keptBy(files, o) }, options(at)),
    final: (repo: string, at: At): Promise<string> => saveFinal({ store: t.store, bus: at.bus ?? bus }, repo, { id: t.id, kind: 'task' }, { ...options(at), tip: at.head ?? HEAD }),
  };
};

/** A task whose cut A is drafted at its own commit — or, `before`, kept by a build before drafts, with no draft — and its
 *  review's fix whose cut B (30 s) is drafted at the fix's. */
const withFix = async (name: string, o: { readonly before?: true } = {}) => {
  const store = await tempDir(), p = await project(name), t = filedTask('render the film'), deps = { store: t.store, bus: recording(t.store).bus };
  const fix = t.store.addTask('fix what the review found', 'implement');
  if (!fix.ok) throw fix.error;
  t.store.updateTask(fix.value, { reviewOf: t.id });
  const [a, b] = [await keptInStore(store, 'out/final.mp4', 'cut A, the task’s own', TALL), await keptInStore(store, 'out/final.mp4', 'cut B, the fix’s', { ...TALL, seconds: 30 })];
  const [own, fixed] = ['1'.repeat(40), '2'.repeat(40)];
  if (o.before === true) {
    deps.bus.emit({ type: 'task.verified', taskId: t.id, passed: true, checks: keptBy([a]).checks.map(verifiedCheck) });
    doneAt(deps.bus, t.id, own);
  } else await saveDraft(deps, p.repo, { taskId: t.id, head: own, v: keptBy([a]) }, options({ store }));
  await saveDraft(deps, p.repo, { taskId: fix.value, head: fixed, v: keptBy([b]) }, options({ store }));
  const ask = (seconds: string, version: string): string => `Your film is ready — ${seconds} · 1080×1920 · no sound — saved as a draft: Exports/Drafts/${name}_9x16_2026-11-29_${version}.mp4. Keep it as final?`;
  const final = (tip: string): Promise<string> => saveFinal(deps, p.repo, { id: t.id, kind: 'task' }, { ...options({ store }), tip });
  return { store, p, t, deps, fix: fix.value, own, fixed, a, b, ask, final };
};
/** The fix's draft carried onto the task's branch: said at once as the task's second version. */
const carriedFix = (w: Awaited<ReturnType<typeof withFix>>): void => {
  carriedDraft(w.deps, { taskId: w.t.id, fixId: w.fix, head: w.fixed });
  expect(madeAsk(madeOf(w.t.store, w.t.id))).toBe(w.ask('30.0 s', 'v02'));
};
/** Another task's save holding the repo's lock until `release`: a big film copying to a slow disk. */
const holding = async (repo: string, store: string): Promise<{ readonly release: () => void; readonly busy: Promise<void> }> => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const busy = taken([await keptInStore(store, 'out/final.mp4', 'a big film on a slow disk')]).draft(repo, { store, calls: { copy: async (from, to) => { await held; await copyFile(from, to); } }, deadline: 60_000 });
  return { release, busy };
};

/** The project's render, which kept `kept`; and a render a task's own `.briefy.json` added beside it, which kept `own`. */
const projectRender = (kept: readonly KeptFile[]): Check => ({ name: 'render', ok: true, evidence: 'rendered', kept: [...kept] });
const ownRender = (own: KeptFile, name = 'render-short'): Check => ({ name, ok: true, evidence: 'rendered', kept: [own] });
/** A new task whose verdict ran the project's `checks` and the task's `own` — `ungated` where none of the project's ran for
 *  real — said as its runner says it, its draft saved as its runner saves it, and its record of what it made. */
const verifiedTask = async (repo: string, store: string, o: { readonly checks: readonly Check[]; readonly own?: readonly Check[]; readonly ungated?: true }) => {
  const t = filedTask('make a 30-second short'), deps = { store: t.store, bus: recording(t.store).bus };
  const v = { passed: true, checks: o.checks, ...(o.own === undefined ? {} : { own: o.own }), ...(o.ungated === undefined ? {} : { ungated: o.ungated }) };
  deps.bus.emit({ type: 'task.verified', taskId: t.id, passed: true, ungated: o.ungated === true, ...verifiedRows(v) });
  await saveDraft(deps, repo, { taskId: t.id, head: HEAD, v }, options({ store }));
  return { ...t, deps, record: () => madeOf(t.store, t.id) };
};

/** `path`, committed on the repo's own branch: a file git tracks. */
const tracked = async (repo: string, path: string): Promise<void> => {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), 'mine\n');
  gitIn(repo, ['add', '-f', '--', path]);
  gitIn(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', `add ${path}`]);
};

describe('what a task made is saved into the project’s Exports', () => {
  it('saves a passing completion’s film as a draft at once — the project’s, its shape, the day, v01 — and the take as final under its name', async () => {
    const store = await tempDir(), p = await project('Coffee Cart');
    const film = await keptInStore(store, 'out/final.mp4', 'the coffee cart film', TALL);
    const take = taken([film]), name = 'Coffee-Cart_9x16_2026-11-29_v01.mp4';
    await take.draft(p.repo, { store });
    expect([await p.drafts.held(), sha(await p.drafts.bytesOf(name)), (await stat(join(p.exports, 'Drafts', name))).mode & 0o777]).toEqual([[name], film.sha256, 0o644]);
    expect(take.saves()).toEqual([[{ ...film, as: 'draft', saved: `Exports/Drafts/${name}`, why: '' }]]);
    // The take keeps the version its completion checked, under its draft's name; taken again, nothing is written.
    expect(await take.final(p.repo, { store })).toBe(`kept as final in your Coffee Cart folder: Exports/Final/${name}`);
    expect(await take.final(p.repo, { store })).toBe(`already in your folder: Exports/Final/${name}`);
    expect([await p.finals.held(), sha(await p.finals.bytesOf(name))]).toEqual([[name], film.sha256]);
    expect((await readFile(join(p.repo, '.git', 'info', 'exclude'), 'utf8')).split('\n').filter((line) => line === '/Exports/')).toHaveLength(1);
    expect(gitIn(p.repo, ['status', '--porcelain'])).toBe('');
  });

  it('names each file by the project, what it is, a film’s shape and the day — never “final”, and by its path where two would match', async () => {
    const store = await tempDir(), p = await project('Q4 Budget');
    const files = await Promise.all([
      keptInStore(store, 'out/model.xlsx', 'a workbook'),
      keptInStore(store, 'out/deck.pdf', 'a deck'),
      keptInStore(store, 'out/wide.mp4', 'a wide film', { seconds: 3, width: 2560, height: 1080, sound: true }),
      keptInStore(store, 'out/Final_Cut.MOV', 'a cut'),
      keptInStore(store, 'out/render.mp4', 'one render'),
      keptInStore(store, 'out/0001.mp4', 'another render'),
    ]);
    await taken(files).draft(p.repo, { store });
    expect(await p.drafts.held()).toEqual([
      'Q4-Budget_Cut_2026-11-29_v01.mov',
      'Q4-Budget_deck_2026-11-29_v01.pdf',
      'Q4-Budget_model_2026-11-29_v01.xlsx',
      'Q4-Budget_out-0001_2026-11-29_v01.mp4',
      'Q4-Budget_out-render_2026-11-29_v01.mp4',
      'Q4-Budget_wide_2560x1080_2026-11-29_v01.mp4',
    ]);
  });

  it.each([
    ['Spring Sale, 2026!', 'Spring-Sale-2026'],
    ['Ünïcode 東京​café', 'Ünïcode-東京café'],
    ['Long '.repeat(12), 'Long-Long-Long-Long-Long-Long-Long-Long'],
    ['!!!', 'Briefy'],
  ])('names the project %j as %s', async (folder, said) => {
    const store = await tempDir(), p = await project(folder);
    await taken([await keptInStore(store, 'out/final.mp4', `the film of ${folder}`, { ...TALL, width: 1920, height: 1080 })]).draft(p.repo, { store });
    expect(await p.drafts.held()).toEqual([`${said}_16x9_2026-11-29_v01.mp4`]);
  });

  it('never replaces a file: a new version is the next one past both rooms, beside yours, and the count goes on from day to day', async () => {
    const store = await tempDir(), p = await project('Reel');
    const [first, second, third, fourth] = (await Promise.all(['take one', 'take two', 'take three', 'take four'].map((bytes) => keptInStore(store, 'out/final.mp4', bytes)))).map((film) => taken([film]));
    if (first === undefined || second === undefined || third === undefined || fourth === undefined) throw new Error('no takes');
    const named = (version: string, day = '2026-11-29'): string => `Reel_${day}_v${version}.mp4`;
    await first.draft(p.repo, { store });
    // A file of yours at the next name, in the other room: Briefy goes past it, and leaves it as it is.
    await mkdir(join(p.exports, 'Final'));
    await writeFile(join(p.exports, 'Final', named('02')), 'mine');
    await second.draft(p.repo, { store });
    // A name taken between the look and the link — another daemon on this repo — is passed over too.
    const meanwhile = takenAhead();
    await third.draft(p.repo, { store, calls: meanwhile });
    await fourth.draft(p.repo, { store, now: NEXT_DAY });
    await second.draft(p.repo, { store });
    expect(second.saves().at(-1)).toMatchObject([{ already: true, saved: `Exports/Drafts/${named('03')}` }]);
    const held = await p.drafts.held();
    expect(held).toEqual([named('01'), named('03'), named('04'), named('05'), named('06', '2026-11-30')]);
    expect(await Promise.all(held.map(async (file) => sha(await p.drafts.bytesOf(file))))).toEqual(['take one', 'take two', 'theirs', 'take three', 'take four'].map(sha));
    expect(await p.finals.bytesOf(named('02'))).toBe('mine');
  });

  it.each([
    ['a link', async (p: Project, away: string) => { await symlink(away, p.exports); }, 'Exports is a link, so Briefy wrote nothing there'],
    ['a file', async (p: Project) => { await writeFile(p.exports, 'a note'); }, 'Exports is a file, not a folder, so Briefy wrote nothing there'],
    ['a folder whose Drafts is a link', async (p: Project, away: string) => { await mkdir(p.exports); await symlink(away, join(p.exports, 'Drafts')); }, 'Exports/Drafts is a link, so Briefy wrote nothing there'],
  ])('writes nothing, and says why, where Exports is %s', async (_what, shape, why) => {
    const store = await tempDir(), away = await tempDir(), p = await project('Shapes');
    await shape(p, away);
    // Every file in the project, ignored or not: a save that wrote one, or the ignore line, would change it.
    const all = (): string => gitIn(p.repo, ['status', '--porcelain', '--ignored', '--untracked-files=all']);
    const before = all(), film = await keptInStore(store, 'out/final.mp4', 'a film with nowhere to go'), take = taken([film]);
    await take.draft(p.repo, { store });
    expect(take.saves()).toEqual([[{ ...film, as: 'draft', saved: null, why }]]);
    expect([await readdir(away), all()]).toEqual([[], before]);
  });

  it.each([
    ['is gone', async (store: string, film: KeptFile): Promise<KeptFile> => { await rm(join(store, film.at ?? '')); return film; }, 'Briefy’s copy of out/final.mp4 is gone from its store'],
    ['is named outside the store', (_store: string, film: KeptFile): Promise<KeptFile> => Promise.resolve({ ...film, at: join('..', 'elsewhere', 'final.mp4') }), 'Briefy’s record of out/final.mp4 names a place outside its store, so nothing was copied'],
    ['no longer matches its fingerprint', async (store: string, film: KeptFile): Promise<KeptFile> => { await writeFile(join(store, film.at ?? ''), 'other bytes, other film'); return film; }, 'Briefy’s copy of out/final.mp4 no longer matches its fingerprint, so it was not saved'],
  ])('refuses a record whose copy %s, and Exports holds nothing new', async (_what, spoil, why) => {
    const store = await tempDir(), p = await project('Spoilt');
    const film = await spoil(store, await keptInStore(store, 'out/final.mp4', 'the film, as it was kept')), take = taken([film]);
    await take.draft(p.repo, { store });
    expect([take.saves(), await p.drafts.held()]).toEqual([[[{ ...film, as: 'draft', saved: null, why, gone: true }]], []]);
  });

  // The store keeps a file 30 days after its task ends (PR #514): a take after that copies the person's own draft.
  it('keeps as final from the person’s draft where Briefy’s copy is gone, and saves nothing where neither is there', async () => {
    const store = await tempDir(), p = await project('Late Take');
    const film = await keptInStore(store, 'out/final.mp4', 'a film taken late', TALL), take = taken([film]), name = 'Late-Take_9x16_2026-11-29_v01.mp4';
    await take.draft(p.repo, { store });
    await rm(join(store, film.at ?? ''));
    expect(await take.final(p.repo, { store })).toBe(`kept as final in your Late Take folder: Exports/Final/${name}`);
    expect(sha(await p.finals.bytesOf(name))).toBe(film.sha256);
    await rm(join(p.exports, 'Drafts', name));
    await rm(join(p.exports, 'Final', name));
    expect(await take.final(p.repo, { store })).toBe('not saved to your folder: Briefy’s copy of out/final.mp4 is gone from its store · /report 1');
    expect(await p.finals.held()).toEqual([]);
  });

  it('saves nothing of a completion taken over a red check, and says why at the draft and at the take', async () => {
    const store = await tempDir(), p = await project('Accepted');
    const take = taken([await keptInStore(store, 'out/final.mp4', 'accepted over red')], { red: true });
    await take.draft(p.repo, { store });
    expect(await take.final(p.repo, { store })).toBe(`not saved to your folder: ${CHECKS_RED} — Briefy’s store keeps it at least 30 days after the task ends · /report 1`);
    expect([take.saves().map((files) => files.map((f) => [f.as, f.saved, f.why])), await p.drafts.held(), await p.finals.held()]).toEqual([[[['draft', null, CHECKS_RED]], [['final', null, CHECKS_RED]]], [], []]);
  });

  const full = (): Promise<void> => Promise.reject(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
  const failing: Readonly<Record<'copy' | 'link', Calls>> = { copy: { copy: full }, link: { link: full } };
  it.each(['copy', 'link'] as const)('leaves nothing behind where the %s fails, and says why', async (step) => {
    const store = await tempDir(), p = await project('Full'), take = taken([await keptInStore(store, 'out/final.mp4', 'a film for a full disk')]);
    await take.draft(p.repo, { store, calls: failing[step] });
    expect([take.saves().flat().map((f) => [f.saved, f.why, f.gone]), await p.drafts.held()]).toEqual([[[null, 'the disk is full', undefined]], []]);
  });

  // A stuck disk — a share gone, a drive that stopped answering — gives up at its time, and holds no later save.
  it('gives up on a disk that does not answer, says so, and holds no later save of the repo', async () => {
    const store = await tempDir(), p = await project('Stuck');
    const stuck = taken([await keptInStore(store, 'out/final.mp4', 'a film for a stuck disk')]);
    await stuck.draft(p.repo, { store, calls: { copy: () => new Promise<void>(() => undefined) }, deadline: 100 });
    expect(stuck.saves().flat().map((f) => [f.saved, f.why])).toEqual([[null, 'the disk did not answer in time']]);
    await taken([await keptInStore(store, 'out/final.mp4', 'the next film')]).draft(p.repo, { store });
    expect(await p.drafts.held()).toEqual(['Stuck_2026-11-29_v01.mp4']);
  });

  // A name made after the save's time ran out is Briefy's own new file: it goes again, and the record says not saved.
  it('removes a name its save made after its time ran out, and says it was not saved', async () => {
    const store = await tempDir(), p = await project('Late'), name = 'Late_2026-11-29_v01.mp4';
    let gone = (): void => undefined, givenUp = (): void => undefined;
    const removed = new Promise<void>((resolve) => { gone = resolve; }), up = new Promise<void>((resolve) => { givenUp = resolve; });
    // The link lands only once the save has given up on it: a name made after its time, whatever the machine's speed.
    const slow: Calls = {
      link: async (from, to) => { await up; await link(from, to); },
      remove: async (file) => { await rm(file, { force: true }); if (file.endsWith(name)) gone(); },
    };
    const take = taken([await keptInStore(store, 'out/final.mp4', 'a film that landed late')]);
    await take.draft(p.repo, { store, calls: slow, deadline: 3000 });
    givenUp();
    await removed;
    expect([take.saves().flat().map((f) => [f.saved, f.why]), await p.drafts.held()]).toEqual([[[null, 'the disk did not answer in time']], []]);
  });

  // A task finished before drafts were saved has none: its take keeps the final from Briefy's own copy, and says so.
  it('keeps as final from Briefy’s own copy a task that has no draft, named by the same rule, and says so', async () => {
    const store = await tempDir(), p = await project('Old Task'), take = taken([await keptInStore(store, 'out/final.mp4', 'a film from before drafts', TALL)]);
    take.verified();
    expect(await take.final(p.repo, { store })).toBe('kept as final in your Old Task folder: Exports/Final/Old-Task_9x16_2026-11-29_v01.mp4 — from Briefy’s own copy, as no draft was saved first');
    expect([await p.finals.held(), await p.drafts.held()]).toEqual([['Old-Task_9x16_2026-11-29_v01.mp4'], []]);
    // A landing no completion checked — another tip — keeps nothing as final, and says so.
    expect(await take.final(p.repo, { store, head: 'b'.repeat(40) })).toBe(`not saved to your folder: ${NOT_CHECKED_ALONE} — Briefy’s store keeps it at least 30 days after the task ends · /report 1`);
  });

  // Before drafts, a task's newest completion was accepted over a red lint: a take of its commit kept an older cut, of
  // another commit, as final (the second review of PR #513). Each completion's own verdict is the version of its commit.
  it('keeps as final what the completion that checked the landed commit kept — never another completion’s', async () => {
    const store = await tempDir(), p = await project('Old Reel'), t = filedTask('render the film'), { bus } = recording(t.store);
    const [a, b] = [await keptInStore(store, 'out/final.mp4', 'cut A, of the first commit', TALL), await keptInStore(store, 'out/final.mp4', 'cut B, over a red lint', TALL)];
    const [first, second] = ['1'.repeat(40), '2'.repeat(40)];
    bus.emit({ type: 'task.verified', taskId: t.id, passed: true, checks: keptBy([a]).checks.map(verifiedCheck) });
    doneAt(bus, t.id, first);
    bus.emit({ type: 'task.verified', taskId: t.id, passed: false, checks: keptBy([b], { red: true }).checks.map(verifiedCheck) });
    doneAt(bus, t.id, second, 'accepted');
    const final = (tip: string): Promise<string> => saveFinal({ store: t.store, bus }, p.repo, { id: t.id, kind: 'task' }, { ...options({ store }), tip });
    expect([await final(second), await p.finals.held()]).toEqual([`not saved to your folder: ${CHECKS_RED} — Briefy’s store keeps it at least 30 days after the task ends · /report ${t.id}`, []]);
    expect(await final(first)).toBe('kept as final in your Old Reel folder: Exports/Final/Old-Reel_9x16_2026-11-29_v01.mp4 — from Briefy’s own copy, as no draft was saved first');
    expect(sha(await p.finals.bytesOf('Old-Reel_9x16_2026-11-29_v01.mp4'))).toBe(a.sha256);
  });

  // A fix's draft is no version of the task it fixes until the task's branch takes it (the second review of PR #513: the
  // offer named a fix's cut the take then did not keep). Carried, it is the task's, and the take of it keeps it.
  it('says a fix’s draft as the task’s only once the task’s branch takes it, and the take then keeps that one', async () => {
    const w = await withFix('Reel');
    expect(madeAsk(madeOf(w.t.store, w.t.id))).toBe(w.ask('3.0 s', 'v01'));
    carriedFix(w);
    expect(await w.final(w.fixed)).toBe('kept as final in your Reel folder: Exports/Final/Reel_9x16_2026-11-29_v02.mp4');
    expect(sha(await w.p.finals.bytesOf('Reel_9x16_2026-11-29_v02.mp4'))).toBe(w.b.sha256);
  });

  // A carry is said the moment the branch moves, never behind another task's copy: the offer named the old cut for as long
  // as a film copied, and a stop then lost the record (the review of round 2).
  it('says a carried fix’s draft at once, while another task’s save holds the repo', async () => {
    const w = await withFix('Clip'), other = await holding(w.p.repo, w.store);
    carriedFix(w);
    other.release();
    await other.busy;
  });

  // A project's second film (2026-11-29): the task for a 30-second Short made the first Reel again, to the same bytes,
  // beside the Short, and the take offered the old Reel's seconds and its old draft. It offers the film saved new.
  it('offers the film a task saved new before one whose bytes were in the folder already, and counts the rest', async () => {
    const store = await tempDir(), p = await project('Two Films');
    const reel = await keptInStore(store, 'out/final.mp4', 'the first reel, rendered again', TALL);
    await taken([reel]).draft(p.repo, { store });
    const short = await keptInStore(store, 'out/short.mp4', 'the 30-second short', { ...TALL, seconds: 30 }), second = taken([reel, short]);
    await second.draft(p.repo, { store });
    const [oldDraft, newDraft] = ['Exports/Drafts/Two-Films_9x16_2026-11-29_v01.mp4', 'Exports/Drafts/Two-Films_short_9x16_2026-11-29_v01.mp4'];
    expect(second.saves()).toEqual([[{ ...reel, as: 'draft', saved: oldDraft, why: '', already: true }, { ...short, as: 'draft', saved: newDraft, why: '' }]]);
    const record = madeOf(second.store, second.id);
    expect([madeAsk(record), madeReady(record)]).toEqual([`Your film is ready — 30.0 s · 1080×1920 · no sound — saved as a draft: ${newDraft} (and 1 more file). Keep it as final?`, `saved as a draft: ${newDraft}`]);
  });

  // The read of the first build: the Reel came out in other bytes beside the new Short, so both were saved new, and the
  // offer led with the Reel's seconds again. And the read of the second build: the task's own check wrote the Short to the
  // very path the project's render wrote the old Reel to; a file counted as the task's own by its path, so both did, and
  // the old Reel led again. It leads with the bytes a check of the task's own kept.
  it.each([
    { at: 'out/short.mp4', draft: 'Two-Cuts_short_9x16_2026-11-29_v01.mp4' },
    { at: 'out/final.mp4', draft: 'Two-Cuts_out_9x16_2026-11-29_v02.mp4' },
  ])('offers first what a check the task added kept, whatever the project’s own render made beside it, its Short at $at', async ({ at, draft }) => {
    const store = await tempDir(), p = await project('Two Cuts');
    const [reel, short] = [await keptInStore(store, 'out/final.mp4', 'the first reel, in other bytes', TALL), await keptInStore(store, at, 'the 30-second short', { ...TALL, seconds: 30 })];
    const t = await verifiedTask(p.repo, store, { checks: [projectRender([reel])], own: [ownRender(short)] });
    expect(madeAsk(t.record())).toBe(`Your film is ready — 30.0 s · 1080×1920 · no sound — saved as a draft: Exports/Drafts/${draft} (and 1 more file). Keep it as final?`);
  });

  // The read of the second build: the project's render made the new film and a check of the task's own kept the same
  // file, so it was saved twice; the second save found the first's copy, and the offer said no new film was made.
  it('saves a film the project’s check and the task’s own both kept once, and offers it as ready', async () => {
    const store = await tempDir(), p = await project('One Film'), name = 'One-Film_9x16_2026-11-29_v01.mp4';
    const film = await keptInStore(store, 'out/final.mp4', 'the new film, kept by both', { ...TALL, seconds: 30 });
    const t = await verifiedTask(p.repo, store, { checks: [projectRender([film])], own: [ownRender(film, 'film-length')] });
    expect([await p.drafts.held(), madeAsk(t.record())]).toEqual([[name], `Your film is ready — 30.0 s · 1080×1920 · no sound — saved as a draft: Exports/Drafts/${name}. Keep it as final?`]);
  });

  // The read of the first build: a Short whose project render did not apply. Nothing of the project's vouched, so the
  // verdict is ungated — and what the check the task added kept still reaches Drafts, and its take keeps it as final.
  it('saves what a passing check the task added kept where no check of the project’s vouched', async () => {
    const store = await tempDir(), p = await project('Short Only'), name = 'Short-Only_short_9x16_2026-11-29_v01.mp4';
    const short = await keptInStore(store, 'out/short.mp4', 'the 30-second short', { ...TALL, seconds: 30 });
    const t = await verifiedTask(p.repo, store, { checks: [{ name: 'render', ok: true, ungated: true, evidence: 'not applicable' }], own: [ownRender(short)], ungated: true });
    const final = await saveFinal(t.deps, p.repo, { id: t.id, kind: 'task' }, { ...options({ store }), tip: HEAD });
    expect([await p.drafts.held(), final]).toEqual([[name], `kept as final in your Short Only folder: Exports/Final/${name}`]);
  });

  // 2026-11-29: the task for a 30-second Short kept only the first Reel again, the very bytes already in Drafts; the offer
  // said "Your film is ready — 15.0 s", and the review passed it. Work that made nothing new says so, and names the file.
  it('says plainly that no new film was made where all a task kept is already in the folder, and names that file', async () => {
    const store = await tempDir(), p = await project('Same Reel'), earlier = 'Exports/Drafts/Same-Reel_9x16_2026-11-29_v01.mp4';
    const reel = await keptInStore(store, 'out/final.mp4', 'the first reel', TALL);
    await taken([reel]).draft(p.repo, { store });
    const brought = { name: 'checks', ok: true, evidence: `no checks — commit and summary are the gate · ${BROUGHT} render, run as the gate` };
    const t = await verifiedTask(p.repo, store, { checks: [brought, projectRender([reel])] });
    const none = `new film was made: its checks kept the one already in your folder, ${earlier}`;
    expect([madeAsk(t.record()), madeReady(t.record())]).toEqual([
      `No ${none} — 3.0 s · 1080×1920 · no sound. Keep the work anyway?`,
      `no ${none}`,
    ]);
    expect(madeForReview(t.record(), '/home/artifacts')).toContain(` No new film was made: what its checks kept has the very bytes of what is already in the person's folder (out/final.mp4 is ${earlier}).`);
  });

  // A take of a commit no completion checked says not kept the task's own version — never a fix's that stayed off its
  // branch, which its report then described (the review of round 2).
  it('says the task’s own film not kept where nothing checked the landed commit, never an uncarried fix’s', async () => {
    const w = await withFix('Tweak');
    expect(await w.final('5'.repeat(40))).toBe(`not saved to your folder: ${NOT_CHECKED} — Briefy’s store keeps it at least 30 days after the task ends · /report ${w.t.id}`);
    expect([madeLines(madeOf(w.t.store, w.t.id))[0], madeShort(madeOf(w.t.store, w.t.id))]).toEqual([expect.stringContaining('3.0 s'), 'draft in your folder']);
  });

  // A task finished before drafts, whose review fix drafted after the update and was never carried: its take keeps the
  // film its own completion of the landed commit kept — never an empty record (the read of round 3).
  it('keeps a task’s own film where only an uncarried fix of it has a draft', async () => {
    const w = await withFix('Before', { before: true });
    expect(await w.final(w.own)).toBe('kept as final in your Before folder: Exports/Final/Before_9x16_2026-11-29_v02.mp4 — from Briefy’s own copy, as no draft was saved first');
    expect(sha(await w.p.finals.bytesOf('Before_9x16_2026-11-29_v02.mp4'))).toBe(w.a.sha256);
  });

  // A carry onto a commit no completion of the fix checked: a take of it says that commit was not checked by itself —
  // never that its checks failed, as none did (the review of round 2).
  it('says a carried commit no completion checked was not checked, never that its checks failed', async () => {
    const w = await withFix('Carry'), moved = '6'.repeat(40);
    carriedDraft(w.deps, { taskId: w.t.id, fixId: w.fix, head: moved });
    expect(await w.final(moved)).toBe(`not saved to your folder: ${NOT_CHECKED} — Briefy’s store keeps it at least 30 days after the task ends · /report ${w.t.id}`);
  });

  // An empty file under a version's name may be yours — an editor's export in its first moment: a save never removes it
  // (the review of round 2: a clean-up of empty name-holders did, in both rooms).
  it('never removes an empty file of yours named like a version', async () => {
    const store = await tempDir(), p = await project('Promo'), take = taken([await keptInStore(store, 'out/final.mp4', 'a promo', TALL)]);
    await mkdir(join(p.exports, 'Drafts'), { recursive: true });
    await mkdir(join(p.exports, 'Final'), { recursive: true });
    await writeFile(join(p.exports, 'Drafts', 'Interview_2026-11-01_v01.mov'), '');
    await writeFile(join(p.exports, 'Final', 'Promo-Teaser_2026-11-02_v03.mp4'), '');
    await take.draft(p.repo, { store });
    expect(await take.final(p.repo, { store })).toBe('kept as final in your Promo folder: Exports/Final/Promo_9x16_2026-11-29_v01.mp4');
    expect([await p.drafts.held(), await p.finals.held()]).toEqual([['Interview_2026-11-01_v01.mov', 'Promo_9x16_2026-11-29_v01.mp4'], ['Promo-Teaser_2026-11-02_v03.mp4', 'Promo_9x16_2026-11-29_v01.mp4']]);
  });

  // A work that conflicted lands through its fix, which merged your branch in (`land-fix.ts carried`): the work's final is
  // the version that landed, the very file the fix's own take keeps — never the work's draft from before the conflict.
  it('keeps as a conflicted work’s final the version its fix landed: one file for the one take', async () => {
    const store = await tempDir(), p = await project('Merge'), t = filedTask('render the film'), deps = { store: t.store, bus: recording(t.store).bus };
    const fix = t.store.addTask('Bring your branch into this work', 'implement');
    if (!fix.ok) throw fix.error;
    const [a, b] = [await keptInStore(store, 'out/final.mp4', 'film A, before the conflict', TALL), await keptInStore(store, 'out/final.mp4', 'film A, your branch in', TALL)];
    const [cut, landed] = ['1'.repeat(40), '3'.repeat(40)], name = 'Merge_9x16_2026-11-29_v02.mp4';
    await saveDraft(deps, p.repo, { taskId: t.id, head: cut, v: keptBy([a]) }, options({ store }));
    await saveDraft(deps, p.repo, { taskId: fix.value, head: landed, v: keptBy([b]) }, options({ store }));
    expect(await saveFinal(deps, p.repo, { id: fix.value, kind: 'task' }, { ...options({ store }), tip: landed })).toBe(`kept as final in your Merge folder: Exports/Final/${name}`);
    expect(await saveFinal(deps, p.repo, { id: t.id, kind: 'task' }, { ...options({ store }), tip: landed, with: [fix.value] })).toBe(`already in your folder: Exports/Final/${name}`);
    expect([await p.finals.held(), sha(await p.finals.bytesOf(name))]).toEqual([[name], b.sha256]);
  });

  // Before 2026-11-09 no completion said which commit it checked: a take of such a task cannot tell its version, and says
  // that — never that a version "was not checked", nor drafts it never had (the second review of PR #513).
  it('says Briefy has no record of the commit where no completion of the task named one', async () => {
    const store = await tempDir(), p = await project('Older'), t = filedTask('render the film'), { bus } = recording(t.store);
    bus.emit({ type: 'task.verified', taskId: t.id, passed: true, checks: keptBy([await keptInStore(store, 'out/final.mp4', 'a film from long ago', TALL)]).checks.map(verifiedCheck) });
    bus.emit({ type: 'task.done', taskId: t.id, summary: 'rendered it', confidence: 1, workerId: 'w1', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
    expect(await saveFinal({ store: t.store, bus }, p.repo, { id: t.id, kind: 'task' }, { ...options({ store }), tip: HEAD })).toBe(`not saved to your folder: ${NO_CHECKED_COMMIT} — Briefy’s store keeps it at least 30 days after the task ends · /report ${t.id}`);
  });

  // ^Z can land while the take's final is still being copied: its record then comes after the undo, and the task is not
  // said to be final (the second review of PR #513).
  it('says no final where the take was undone before its final was saved', async () => {
    const store = await tempDir(), p = await project('Undone'), take = taken([await keptInStore(store, 'out/final.mp4', 'a film taken, then undone', TALL)]);
    await take.draft(p.repo, { store });
    const { bus } = recording(take.store);
    bus.emit({ type: 'task.merged', taskId: take.id, branch: 'b', files: [], auto: false });
    bus.emit({ type: 'task.reverted', taskId: take.id, branch: 'b', summary: 'taken back' });
    expect(await take.final(p.repo, { store, bus })).toBe('kept as final in your Undone folder: Exports/Final/Undone_9x16_2026-11-29_v01.mp4');
    expect(madeShort(madeOf(take.store, take.id))).toBe('draft in your folder');
  });

  // Work that made no file waits on nobody's copy: another task's save may hold the repo's lock for minutes.
  it('takes work that made no file at once, while another task’s save holds the repo', async () => {
    const store = await tempDir(), p = await project('Busy'), other = await holding(p.repo, store);
    const code = filedTask('fix the login form');
    expect(await saveFinal({ store: code.store, bus: recording(code.store).bus }, p.repo, { id: code.id, kind: 'task' }, { ...options({ store }), tip: HEAD })).toBe('');
    other.release();
    await other.busy;
  });

  // The store's clean-up (PR #514) can take Briefy's copy between the take's look and its copy: the draft's bytes serve.
  it('keeps as final from the draft where Briefy’s copy goes while the take copies it', async () => {
    const store = await tempDir(), p = await project('Gone Late'), film = await keptInStore(store, 'out/final.mp4', 'a film whose store copy goes', TALL), take = taken([film]);
    await take.draft(p.repo, { store });
    const fromStore = async (from: string, to: string): Promise<void> => { if (from.startsWith(store)) await rm(from); await copyFile(from, to); };
    expect(await take.final(p.repo, { store, calls: { copy: fromStore } })).toBe('kept as final in your Gone Late folder: Exports/Final/Gone-Late_9x16_2026-11-29_v01.mp4');
    expect(sha(await p.finals.bytesOf('Gone-Late_9x16_2026-11-29_v01.mp4'))).toBe(film.sha256);
  });

  // A take a month on: the store's clean-up let Briefy's copy go, and the final cannot be saved — the line and the report
  // promise no copy the store no longer has (the read of PR #514's fix round).
  it('promises no store copy that is gone where a final cannot be saved', async () => {
    const store = await tempDir(), p = await project('Month On'), film = await keptInStore(store, 'out/final.mp4', 'a film taken a month on', TALL), take = taken([film]);
    await take.draft(p.repo, { store });
    await rm(join(store, film.at ?? ''));
    await writeFile(join(p.exports, 'Final'), 'a file where the room would be');
    recording(take.store).bus.emit({ type: 'task.merged', taskId: take.id, branch: 'b', files: [], auto: false });
    expect(await take.final(p.repo, { store })).toBe(`not saved to your folder: Exports/Final is a file, not a folder, so Briefy wrote nothing there · /report ${take.id}`);
    expect(madeLines(madeOf(take.store, take.id))).toContain('Briefy’s copy is gone from its store');
  });

  it('saves where the disk keeps no modes, and names the file by a rename where it has no hard links', async () => {
    const store = await tempDir(), p = await project('Stick');
    const refused = (code: string) => (): Promise<void> => Promise.reject(Object.assign(new Error(`${code}: refused`), { code }));
    await taken([await keptInStore(store, 'out/final.mp4', 'a film for an old stick')]).draft(p.repo, { store, calls: { chmod: refused('EPERM'), link: refused('ENOTSUP') } });
    expect(await p.drafts.held()).toEqual(['Stick_2026-11-29_v01.mp4']);
  });
});

/** Each write a save makes, in its order, as the plan's crash-after-write-N test steps through them (plan line 83) — and,
 *  on a disk with no hard links, the empty file that holds the name and the rename onto it. */
const STEPS = ['the ignore line', 'the copy', 'the chmod', 'the link', 'the name held', 'the rename', 'the temporary’s removal', 'the record'] as const;
const NO_LINK: Calls = { link: () => Promise.reject(Object.assign(new Error('ENOTSUP: no hard links here'), { code: 'ENOTSUP' })) };

// The plan of 2026-11-30 (PR-C items 1-2): a project that keeps its own files in a tracked Exports got no film at all —
// "git tracks files in Exports" refused every save, and "Keep it as final?" kept nothing. Briefy's files go in beside
// yours, each kept out of git by its own exact line before it is named: never committed, never over a file.
describe('a project whose Exports git tracks', () => {
  /** The repo's own ignore list, line by line. */
  const lines = async (p: Project): Promise<readonly string[]> => (await readFile(join(p.repo, '.git', 'info', 'exclude'), 'utf8')).split('\n');

  it.each(['Exports/notes.txt', 'exports/notes.txt'])('saves the draft into Drafts and the take into Final beside %s, each by its own ignore line, and never commits either', async (mine) => {
    const store = await tempDir(), p = await project('Tracked Reel');
    await tracked(p.repo, mine);
    const film = await keptInStore(store, 'out/final.mp4', 'the tracked reel', TALL);
    const take = taken([film]), name = 'Tracked-Reel_9x16_2026-11-29_v01.mp4';
    await take.draft(p.repo, { store });
    expect([await p.drafts.held(), sha(await p.drafts.bytesOf(name))]).toEqual([[name], film.sha256]);
    expect([(await lines(p)).filter((line) => line.includes(name)), (await lines(p)).filter((line) => line === '/Exports/')]).toEqual([[`/Exports/Drafts/${name}`], []]);
    expect(gitIn(p.repo, ['status', '--porcelain'])).toBe('');
    // The merge card's commit of a dirty checkout (`results.ts commitCheckout`): its `git add -A` stages nothing of Briefy's.
    gitIn(p.repo, ['add', '-A']);
    expect(gitIn(p.repo, ['diff', '--cached', '--name-only'])).toBe('');
    expect(await take.final(p.repo, { store })).toBe(`kept as final in your Tracked Reel folder: Exports/Final/${name}`);
    expect([await p.finals.held(), sha(await p.finals.bytesOf(name))]).toEqual([[name], film.sha256]);
    expect((await lines(p)).filter((line) => line.includes(name))).toEqual([`/Exports/Drafts/${name}`, `/Exports/Final/${name}`]);
    expect(gitIn(p.repo, ['status', '--porcelain'])).toBe('');
  });

  it('never takes a name git tracks — there or deleted — nor one of yours, and hides neither from git', async () => {
    const store = await tempDir(), p = await project('Reel');
    const named = (version: string): string => `Reel_2026-11-29_v${version}.mp4`;
    await tracked(p.repo, `Exports/Drafts/${named('01')}`);
    await tracked(p.repo, `Exports/Drafts/${named('02')}`);
    await rm(join(p.exports, 'Drafts', named('02')));
    await writeFile(join(p.exports, 'Drafts', named('03')), 'mine, not committed');
    const film = await keptInStore(store, 'out/final.mp4', 'a new take');
    await taken([film]).draft(p.repo, { store });
    expect([await p.drafts.held(), sha(await p.drafts.bytesOf(named('04')))]).toEqual([[named('01'), named('03'), named('04')], film.sha256]);
    expect([await p.drafts.bytesOf(named('01')), await p.drafts.bytesOf(named('03'))]).toEqual(['mine\n', 'mine, not committed']);
    expect((await lines(p)).filter((line) => line.startsWith('/Exports/Drafts/Reel'))).toEqual([`/Exports/Drafts/${named('04')}`]);
    // `gitIn` trims the first line's leading space: ` D` is a tracked file deleted from the disk.
    expect(gitIn(p.repo, ['status', '--porcelain']).split('\n')).toEqual([`D Exports/Drafts/${named('02')}`, `?? Exports/Drafts/${named('03')}`]);
  });

  // The read of PR #563: a line left for a name no file was made under hid a file the person later saved there from git.
  it('takes back the ignore line of a name it made no file under: a disk that refused it, or a name taken meanwhile', async () => {
    const store = await tempDir(), p = await project('Reel'), named = (version: string): string => `Reel_2026-11-29_v${version}.mp4`;
    await tracked(p.repo, 'Exports/notes.txt');
    const refused: Calls = { link: () => Promise.reject(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })) };
    await taken([await keptInStore(store, 'out/final.mp4', 'a film the disk refused')]).draft(p.repo, { store, calls: refused });
    expect([await p.drafts.held(), (await lines(p)).filter((line) => line.startsWith('/Exports/Drafts/Reel'))]).toEqual([[], []]);
    const meanwhile = takenAhead();
    await taken([await keptInStore(store, 'out/final.mp4', 'a film whose name was taken')]).draft(p.repo, { store, calls: meanwhile });
    expect([await p.drafts.held(), (await lines(p)).filter((line) => line.startsWith('/Exports/Drafts/Reel'))]).toEqual([[named('01'), named('02')], [`/Exports/Drafts/${named('02')}`]]);
    expect(gitIn(p.repo, ['status', '--porcelain', '--untracked-files=all'])).toBe(`?? Exports/Drafts/${named('01')}`);
  });

  it('asks no take of a file no save is recorded of without saying it is not in the folder, and why', async () => {
    const store = await tempDir(), take = taken([await keptInStore(store, 'out/final.mp4', 'a film from before drafts', TALL)]);
    take.verified();
    expect(madeAsk(madeOf(take.store, take.id))).toBe('Your film is ready — 3.0 s · 1080×1920 · no sound — not in your folder: no save of it is recorded — Briefy still keeps it. Keep it as final?');
  });
});

describe('a save stopped at any write', () => {
  it.each(STEPS)('stopped at %s, leaves no half-made file in sight and no record that says saved; the next save tidies up and counts no part', async (step) => {
    const store = await tempDir(), p = await project('Crash');
    const film = await keptInStore(store, 'out/final.mp4', 'a film cut short');
    let stopped = (): void => undefined;
    const reached = new Promise<void>((resolve) => { stopped = resolve; });
    // The daemon stops here: the call never returns, and nothing after it runs.
    const stop = (): Promise<never> => { stopped(); return new Promise<never>(() => undefined); };
    const stops: Readonly<Record<(typeof STEPS)[number], Calls>> = {
      'the ignore line': { exclude: stop },
      'the copy': { copy: async (_from, to) => { await writeFile(to, 'a film'); return stop(); } },
      'the chmod': { chmod: stop },
      'the link': { link: stop },
      'the name held': { ...NO_LINK, reserve: stop },
      // The name is held by its empty file, and the daemon stops before the rename: in sight is that empty file, no part
      // of the film — which stays, as nothing tells it from a file of yours, and counts as a used version.
      'the rename': { ...NO_LINK, rename: stop },
      'the temporary’s removal': { remove: stop },
      'the record': {},
    };
    // The record is the last write: a store that cannot keep it is the daemon stopping just before it.
    const lost = createBus((e) => { if (e.type === 'task.saved') throw new Error('the store is gone'); return 1; });
    const lostSaid: Stamped[] = [];
    lost.subscribe((e) => lostSaid.push(e));
    const take = taken([film]);
    await Promise.race([reached, take.draft(p.repo, { store, calls: stops[step], pid: GONE, ...(step === 'the record' ? { bus: lost } : {}) })]);
    const shown = (await p.drafts.held()).filter((name) => !name.startsWith('.'));
    // In sight is never part of the film: each file is all of it — or, stopped before the rename, the empty file that holds
    // its name and nothing else.
    const bytes = await Promise.all(shown.map((name) => p.drafts.bytesOf(name))), some = bytes.filter((b) => b !== '');
    expect([bytes.length - some.length, some.map((b) => sha(b))]).toEqual([step === 'the rename' ? 1 : 0, some.map(() => film.sha256)]);
    // Neither bus the save spoke on heard a record: the one it would have kept, nor the one that could not keep it.
    expect([take.saves(), lostSaid.filter((e) => e.type === 'task.saved')]).toEqual([[], []]);
    // The next save, by a daemon of its own — one that holds no lock of the stopped one's, which a real stop takes with it:
    // the part the gone one left is removed, and is no version. An empty file left under a name stays — nothing tells it
    // from yours — and that version is used.
    await take.draft(`${p.repo}/`, { store });
    const next = step === 'the rename' ? 'Crash_2026-11-29_v02.mp4' : 'Crash_2026-11-29_v01.mp4';
    expect(take.saves().flat().map((f) => f.saved)).toEqual([`Exports/Drafts/${next}`]);
    expect([await p.drafts.held(), sha(await p.drafts.bytesOf(next))]).toEqual([step === 'the rename' ? ['Crash_2026-11-29_v01.mp4', next] : [next], film.sha256]);
  });
});
