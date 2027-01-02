import { fakeDone } from './completion-fixture.js';
// Briefy's co-author line: one reading of your setting and the repo's `attribution` (`credit.ts creditOf`), one way of
// putting the line in (`withCredit`), and every landing honouring a repo hook that refuses it — in short, said once,
// one commit.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { err } from '../core/result.js';
import { BRIEFY_COAUTHOR } from '../workers/coauthor.js';
import * as daemonGitModule from '../workers/daemon-git.js';
import { headSha, NO_RULES, tempRepo } from '../workers/fixture.js';
import { createWorktree } from '../workers/worktree.js';
import { holdSettings } from '../core/setting.js';
import { seedStore } from '../memory/fixture.js';
import { taskRows, type Store } from '../memory/store.js';
import { coauthorOut, creditedWhereTaken, creditOf, leasedCredit, withCredit } from './credit.js';
import { openGoal } from './integrate.js';
import { createLanding } from './landing.js';
import { worded } from './merge-way.js';
import { git as inRepo, mergeTask } from './results.js';
import { landingTitleOf } from '../ui/work-title.js';
import { commitMore, git, readyTask, roomDoneAt, type Ready } from './task-fixture.js';
import { reportJson } from './fixture.js';

/** The repo's committed `.briefy.json` with this `attribution` and Briefy's `identity` — the fixture's own, which names
 *  neither, where both are `undefined`. */
const declaring = (attribution: string | undefined, identity?: string) => (repo: string): void => {
  if (attribution === undefined && identity === undefined) return;
  writeFileSync(join(repo, '.briefy.json'), `${JSON.stringify({ checks: [], attribution, identity })}\n`);
  git(repo, ['commit', '-q', '-am', 'declare']);
};

/** The co-author trailer's own word, read off Briefy's line: this repo's pre-commit hook keeps it to `src/workers` (R18). */
const COAUTHOR_WORD = BRIEFY_COAUTHOR.slice(0, BRIEFY_COAUTHOR.indexOf(':') + 1).toLowerCase();

/** Whether a message carries any co-author line, the CLI's or Briefy's. */
const coauthored = (message: string): boolean => message.toLowerCase().split('\n').some((l) => l.startsWith(COAUTHOR_WORD));

/** Where the refusing hook below counts the times it was run. */
const askedFile = (repo: string): string => join(repo, '.git', 'asked');
const askedTimes = (repo: string): number => (existsSync(askedFile(repo)) ? readFileSync(askedFile(repo), 'utf8').split('\n').length - 1 : 0);

/** The repo's own commit-msg hook, refusing any co-author line — and `word` too, where given — and counting every time
 *  it is run. */
const refusingCoauthor = (repo: string, word?: string): void => {
  const also = word === undefined ? '' : `if grep -q '${word}' "$1"; then echo 'no ${word} here' >&2; exit 1; fi\n`;
  writeHook(repo, `#!/bin/sh\necho run >> '${askedFile(repo)}'\n${also}if grep -qi '^${COAUTHOR_WORD}' "$1"; then echo 'no co-author lines here' >&2; exit 1; fi\n`);
};

/** `script` as the repo's own commit-msg hook. */
const writeHook = (repo: string, script: string): void => {
  const hook = join(repo, '.git', 'hooks', 'commit-msg');
  writeFileSync(hook, script);
  chmodSync(hook, 0o755);
};

/** Your co-author setting for every project, as the settings dialog keeps it (`null`: never set), for this test. */
type Coauthor = 'on' | 'off' | null;
const coauthorSet = (value: Coauthor): void => {
  holdSettings(value === null ? {} : { '': { coauthor: value } });
  onTestFinished(() => { holdSettings({}); });
};

/** A task ready to land in a repo declaring `attribution`, with your co-author setting, and the repo's hook refusing
 *  co-author lines where `refused`. */
const landable = async (o: { readonly attribution: string | undefined; readonly coauthor: Coauthor; readonly refused?: true; readonly identity?: string | undefined }): Promise<Awaited<ReturnType<typeof readyTask>>> => {
  const r = await readyTask({ before: declaring(o.attribution, o.identity) });
  coauthorSet(o.coauthor);
  if (o.refused === true) refusingCoauthor(r.repo);
  return r;
};

/** `/merge` of that task: its line, thrown where it did not land. */
const merged = async (r: Awaited<ReturnType<typeof readyTask>>): Promise<string> => {
  const done = await mergeTask({ store: r.store, bus: createBus() }, r.repo, r.id);
  if (!done.ok) throw new Error(done.error);
  return done.value;
};

const times = (text: string, part: string): number => text.split(part).length - 1;
const commits = (repo: string): number => Number(git(repo, ['rev-list', '--count', 'HEAD']).trim());
const lastMessage = (repo: string): string => git(repo, ['log', '-1', '--format=%B']).trim();

describe('Briefy’s co-author line in a message', () => {
  it('goes last, once, into the trailer block a message ends with or a paragraph of its own — never the subject’s', () => {
    const on = { coauthor: true };
    expect(withCredit('Fix: the parser', on)).toBe(`Fix: the parser\n\n${BRIEFY_COAUTHOR}`);
    expect(withCredit('Merge task #7\n\nBriefy-Task: 7', on)).toBe(`Merge task #7\n\nBriefy-Task: 7\n${BRIEFY_COAUTHOR}`);
    expect(withCredit('Merge task #7\n\nDid it. And more.', on)).toBe(`Merge task #7\n\nDid it. And more.\n\n${BRIEFY_COAUTHOR}`);
    expect(withCredit(withCredit('Merge task #7', on), on)).toBe(`Merge task #7\n\n${BRIEFY_COAUTHOR}`);
    expect(withCredit('Merge task #7\n\nBriefy-Task: 7', { coauthor: false })).toBe('Merge task #7\n\nBriefy-Task: 7');
  });
});

describe('the credit a repo’s commits carry', () => {
  it.each([
    ['your setting on, the repo asking for Briefy’s lines', 'on', 'briefy', true],
    ['your setting on, the repo asking for the model too', 'on', 'model', true],
    ['your setting on, the repo declaring no attribution — your setting decides', 'on', undefined, true],
    ['your setting on, the repo declaring none — its no wins', 'on', 'none', false],
    ['your setting on, the repo declaring a word nothing reads — no ask', 'on', 'everything', false],
    ['your setting off', 'off', 'briefy', false],
    ['your setting off, the repo declaring no attribution', 'off', undefined, false],
    ['no setting at all, the repo declaring no attribution', null, undefined, false],
  ] as const)('%s', async (_, coauthor, attribution, credited) => {
    const r = await landable({ attribution, coauthor });
    expect((await creditOf(r.repo)).coauthor).toBe(credited);
  });

  it.each([
    ['its attribution', 'on', { attribution: 'none' }, 'attribution'],
    ['its identity', 'on', { attribution: 'briefy', identity: 'no address' }, 'identity'],
    ['nothing, where the line goes in', 'on', { attribution: undefined }, null],
    ['nothing, where the setting is off already', 'off', { attribution: 'none' }, null],
  ] as const)('names what in the repo’s file keeps the allowed line out: %s', async (_, coauthor, declared, out) => {
    const r = await landable({ ...declared, coauthor });
    expect(await coauthorOut(r.repo)).toBe(out);
  });

  it('where nothing falls back to a short form, asks the repo’s hook first: refused, the line is left out and said why', async () => {
    const r = await landable({ attribution: 'briefy', coauthor: 'on' });
    const o = { git: inRepo, store: r.store, repo: r.repo };
    expect(await creditedWhereTaken(o, 'Land task #7 on goal/x')).toEqual({ message: `Land task #7 on goal/x\n\n${BRIEFY_COAUTHOR}`, omitted: '' });
    refusingCoauthor(r.repo);
    const refused = await creditedWhereTaken(o, 'Land task #7 on goal/x');
    expect(refused).toEqual({ message: 'Land task #7 on goal/x', omitted: "without Briefy’s co-author line: the repo's commit-msg hook refused it (no co-author lines here)" });
  });

  // The review of task #328: refused without the line too, it was kept for a room's commit, which has no short form.
  it('refused with the line and without it, keeps the line only for a caller that lands in short', async () => {
    const r = await landable({ attribution: 'briefy', coauthor: 'on' });
    refusingCoauthor(r.repo, 'goal/x');
    const o = { git: inRepo, store: r.store, repo: r.repo };
    expect(await creditedWhereTaken(o, 'Land task #7 on goal/x')).toEqual({ message: 'Land task #7 on goal/x', omitted: "without Briefy’s co-author line: the repo's commit-msg hook refused it (no goal/x here)" });
    expect(await creditedWhereTaken({ ...o, inShort: true }, 'Land task #7 on goal/x')).toEqual({ message: `Land task #7 on goal/x\n\n${BRIEFY_COAUTHOR}`, omitted: '' });
  });
});

describe('a /merge with Briefy’s co-author line', () => {
  it.each([['asked for Briefy’s lines', 'briefy'], ['declares no attribution', undefined]] as const)('lands it once where your setting is on and the repo %s', async (_, attribution) => {
    const r = await landable({ attribution, coauthor: 'on' });
    expect(await merged(r)).not.toContain('co-author line');
    expect(times(lastMessage(r.repo), BRIEFY_COAUTHOR)).toBe(1);
  });

  it.each([
    ['your setting off', 'off', 'briefy'],
    ['no setting at all', null, 'briefy'],
    ['a repo declaring none', 'on', 'none'],
  ] as const)('adds no co-author line with %s', async (_, coauthor, attribution) => {
    const r = await landable({ attribution, coauthor });
    await merged(r);
    expect(coauthored(lastMessage(r.repo))).toBe(false);
  });

  it('lands once, in short, without it where the repo’s hook refuses it — and says so once', async () => {
    const r = await landable({ attribution: 'briefy', coauthor: 'on', refused: true });
    const before = commits(r.repo);
    const said = await merged(r);
    expect(commits(r.repo)).toBe(before + 1);
    expect(coauthored(lastMessage(r.repo))).toBe(false);
    expect(times(said, 'Briefy’s co-author line')).toBe(1);
    expect(said).toContain("the repo's commit-msg hook refused the landing message (no co-author lines here), so it landed in short — dropped:");
  });
});

/** `own`: this repo's own commit-msg hook in the repo, each task's brief naming the vendor it refuses and each commit
 *  citing the IDs that hook asks for. `refusing`: a word of the brief the refusing hook refuses too. */
type Setting = { readonly attribution: string | undefined; readonly coauthor: Coauthor; readonly refused?: true; readonly refusing?: string; readonly own?: true };

/** This repo's own commit-msg hook, and the first vendor its R18 refuses, read off it: the pre-commit hook keeps the word
 *  itself out of this file (R18). */
const OWN_HOOK = readFileSync(new URL('../../.githooks/commit-msg', import.meta.url), 'utf8');
const VENDOR = /grep -qiE '([a-z]+)\|/u.exec(OWN_HOOK)?.[1] ?? '';

/** A fresh repo declaring `attribution`, with your co-author setting. */
const settled = async (o: Setting): Promise<{ readonly repo: string; readonly store: Store }> => {
  const repo = await tempRepo();
  declaring(o.attribution)(repo);
  const store = seedStore([]);
  coauthorSet(o.coauthor);
  return { repo, store };
};

/** A bus, and what it said as `read` words each event it heard — none where `read` gives null. */
type Bus = ReturnType<typeof createBus>;
const listening = (read: (e: Parameters<Parameters<Bus['subscribe']>[0]>[0]) => string | null): { readonly bus: Bus; readonly said: readonly string[] } => {
  const bus = createBus();
  const said: string[] = [];
  bus.subscribe((e) => {
    const line = read(e);
    if (line !== null) said.push(line);
  });
  return { bus, said };
};

/** A goal of two finished tasks landed on its branch, as `goals.ts` lands them: each landing's message, and what the
 *  goal's card was told of each. The repo's hook goes in last, where `refused`, so only the landings ask it. */
const goalLanded = async (o: Setting): Promise<{ readonly messages: readonly string[]; readonly said: readonly string[]; readonly repo: string; readonly branch: string }> => {
  const { repo, store } = await settled(o);
  const goal = await openGoal(repo, 'two files, landed', NO_RULES);
  if (!goal.ok) throw goal.error;
  for (const n of ['1', '2']) {
    const w = await createWorktree(repo, `feat/credit-${n}`, NO_RULES, { fresh: true });
    if (!w.ok) throw w.error;
    writeFileSync(join(w.value.path, `WORK${n}.md`), 'the worker wrote this\n');
    git(w.value.path, ['add', `WORK${n}.md`]);
    // Under the repo's own hook the work's commit names the vendor, so the landing titled by it does (`merge-way.ts workSubject`).
    git(w.value.path, ['commit', '-q', ...(o.own === true ? ['-m', `Launch on ${VENDOR}'s own login`, '-m', 'R19. M11.'] : ['-m', `work ${n}`])]);
    const filed = store.addTask(o.own === true ? `Launch on ${VENDOR}'s own login. Write WORK${n}.md.` : `write WORK${n}.md`, 'implement');
    if (!filed.ok) throw filed.error;
    expect(fakeDone(store, filed.value, { branch: w.value.branch }).ok).toBe(true);
  }
  if (o.refused === true) refusingCoauthor(repo);
  if (o.own === true) writeHook(repo, OWN_HOOK);
  const { bus, said } = listening((e) => (e.type === 'goal.landed' ? `${e.outcome}: ${e.detail}` : null));
  const landing = createLanding({ bus, rowsOf: () => taskRows(store), stateOf: (r) => r.state, letGo: () => false, fileTask: () => err('no fix task here'), titleOf: (row) => landingTitleOf(row.id, store), credit: (m) => creditedWhereTaken({ git: inRepo, store, repo, inShort: true }, m), worded: (m, at) => worded(inRepo, repo, { message: m, ...at }) });
  await landing.land('g1', goal.value);
  const messages = git(repo, ['log', '--merges', '--format=%B%x00', goal.value.branch]).split('\0').map((m) => m.trim()).filter((m) => m !== '');
  return { messages, said, repo, branch: goal.value.branch };
};

const ON = 'on';
const OFF = 'off';

describe('a goal’s landings with Briefy’s co-author line', () => {
  it.each([
    ['carry it once each with your setting on and a repo declaring no attribution', { attribution: undefined, coauthor: ON }, [1, 0, 0]],
    ['carry it once each with your setting on and a repo asking for Briefy’s lines', { attribution: 'briefy', coauthor: ON }, [1, 0, 0]],
    ['carry no co-author line with your setting off', { attribution: undefined, coauthor: OFF }, [0, 0, 0]],
    ['carry no co-author line in a repo declaring none', { attribution: 'none', coauthor: ON }, [0, 0, 0]],
    // Asked of the line once, with it and without; then each landing's own message, as it goes in (S126).
    ['land without it where the repo’s hook refuses it — asked of the line once, the goal saying so once', { attribution: undefined, coauthor: ON, refused: true }, [0, 1, 4]],
  ] as const)('%s', async (_, setting: Setting, [each, notices, asked]) => {
    const g = await goalLanded(setting);
    expect(g.said.map((s) => s.split(':')[0])).toEqual(['landed', 'landed']);
    expect(g.messages.map((m) => times(m, BRIEFY_COAUTHOR))).toEqual([each, each]);
    expect(g.messages.filter(coauthored)).toHaveLength(each === 0 ? 0 : 2);
    expect(times(g.said.join('\n'), 'without Briefy’s co-author line')).toBe(notices);
    expect(askedTimes(g.repo)).toBe(asked);
  });

  // S126: task #319's landing on its goal branch quoted its brief, a vendor's name in it, past the repo's hook. The short
  // form it lands in keeps Briefy's line where the credit put it in, and the hook takes it (R19).
  it.each([
    ['keeping Briefy’s line with your setting on', ON, `\n${BRIEFY_COAUTHOR}`],
    ['with no co-author line with your setting off', OFF, ''],
  ] as const)('land in short under the repo’s own hook where the work’s commit names a vendor, %s: no vendor in the message, said why', async (_, coauthor, line) => {
    const g = await goalLanded({ attribution: undefined, coauthor, own: true });
    // Every form that says what changed names the vendor, so it lands as what it does alone, its trace saying which
    // work it was: a subject names no id (`merge-way.ts`).
    expect(g.messages).toEqual(['2', '1'].map((n) => `Land the task's work\n\nR19. M11.\n\nBriefy-Task: ${n}${line}`));
    expect(g.messages.filter((m) => m.toLowerCase().includes(VENDOR))).toEqual([]);
    expect(g.said.map((s) => s.includes("the repo's commit-msg hook refused the landing message (blocked (R18): commit message mentions the vendor tool), so it landed in short — dropped:"))).toEqual([true, true]);
    expect(g.said.map((s) => times(s, 'Briefy’s co-author line'))).toEqual([0, 0]);
  });
});

/** This repo's own commit-msg hook in `repo`, counting every time it is run. */
const ownHook = (repo: string): void => {
  writeHook(repo, OWN_HOOK.replace('#!/bin/sh\n', `#!/bin/sh\necho run >> '${askedFile(repo)}'\n`));
};

/** `/merge` of a task whose brief is `brief`, summed up as `summary`, under this repo's own hook — run with no UTF-8
 *  locale, as a daemon started with none runs it, so its R20 counts a subject's bytes — and the message it landed with,
 *  what it said, and how many times the hook was asked. */
const mergedUnderOwnHook = async (coauthor: Coauthor, task: { readonly work: string; readonly brief: string; readonly summary: string; readonly cites?: string }): Promise<{ readonly message: string; readonly said: string; readonly asked: number }> => {
  const r = await landable({ attribution: undefined, coauthor });
  // A branch of two commits, the work's then a leg's: the landing is titled by what the task was asked (`merge-way.ts
  // workSubject`), never by the leg or the report.
  git(r.path, ['commit', '-q', '--amend', '-m', task.work]);
  commitMore(r.path, ...(task.cites === undefined ? [] : [task.cites]));
  const completed = fakeDone(r.store, r.id, { brief: task.brief, summary: task.summary, report: reportJson(['WORK.md'], task.summary) });
  if (!completed.ok) throw completed.error;
  ownHook(r.repo);
  const locale = process.env['LC_ALL'];
  process.env['LC_ALL'] = 'C';
  try {
    const said = await merged(r);
    return { message: lastMessage(r.repo), said, asked: askedTimes(r.repo) };
  } finally {
    if (locale === undefined) delete process.env['LC_ALL'];
    else process.env['LC_ALL'] = locale;
  }
};

describe('a /merge under this repo’s own hook', () => {
  // A subject cut at git's 72 was refused R20 (max 60) on every long brief, and the landing went in short.
  it.each([
    ['carries Briefy’s line once with your setting on', ON, 1],
    ['carries no co-author line with your setting off', OFF, 0],
  ] as const)('lands a title over 60 columns whole on the first attempt, and %s', async (_, coauthor, lines) => {
    const said = 'Held every landing to the hook of the repo it lands in, and kept the owner’s credit on it';
    const m = await mergedUnderOwnHook(coauthor, { work: 'Hold landings to the hook', brief: `${said}. Write WORK.md.`, summary: 'Held it; the review was wrong', cites: 'R7, M11.' });
    const [subject = ''] = m.message.split('\n');
    expect([subject, m.message.includes(said), m.said.includes('landed in short'), m.asked]).toEqual(['Held every landing to the hook of the repo it lands in…', true, false, 1]);
    expect([times(m.message, BRIEFY_COAUTHOR), coauthored(m.message)]).toEqual([lines, lines > 0]);
  });

  // Its short form dropped every trailer, Briefy's line with them, though the hook takes that line (R19).
  it.each([
    ['keeps Briefy’s line, last, with your setting on', ON, `\n${BRIEFY_COAUTHOR}`],
    ['carries no co-author line with your setting off', OFF, ''],
  ] as const)('lands in short where the hook refuses its words, and the short form %s', async (_, coauthor, line) => {
    const m = await mergedUnderOwnHook(coauthor, { work: `Hold landings to the plan ${VENDOR} logs in with`, brief: `Held every landing to the owner’s own plan and credit, as ${VENDOR} logs in. Write WORK.md.`, summary: 'Held it', cites: 'R19. M11.' });
    // Asked 6 times: the refused commit, the full message, the full message with the IDs its commits cite, the one titled
    // by its first commit (both refused for their words too, `merge-way.ts worded`), the short form, and the commit that
    // lands it.
    // Compare the trailer literally: the App's address contains regex syntax (`+` and brackets).
    expect(/^Held every landing to the owner’s own plan…\n\nR19\. M11\.\n\nBriefy-Task: \d+([\s\S]*)$/u.exec(m.message)?.[1]).toBe(line);
    expect([m.message.toLowerCase().includes(VENDOR), coauthored(m.message), m.said.includes('so it landed in short'), times(m.said, 'Briefy’s co-author line'), m.asked]).toEqual([false, line !== '', true, 0, 6]);
  });
});

const LEFT_WITHOUT = 'committed what the CLI left without Briefy’s co-author line:';

describe('a room’s /done committing what its CLI left', () => {
  it.each([
    ['carries it once with your setting on and a repo declaring no attribution', { attribution: undefined, coauthor: ON }, 1, []],
    ['carries no co-author line, and says nothing of it, with your setting off', { attribution: undefined, coauthor: OFF }, 0, []],
    ['carries no co-author line, and says nothing of it, in a repo declaring none', { attribution: 'none', coauthor: ON }, 0, []],
    ['commits without it where the repo’s hook refuses it, and says so once', { attribution: undefined, coauthor: ON, refused: true }, 0, [`${LEFT_WITHOUT} the repo's commit-msg hook refused it (no co-author lines here)`]],
    // The review of task #328: refused without the line too, it went in all the same, through a git that runs no hook.
    ['commits without it where the repo’s hook refuses its words too, and says so once', { attribution: undefined, coauthor: ON, refused: true, refusing: 'LEFT' }, 0, [`${LEFT_WITHOUT} the repo's commit-msg hook refused it (no LEFT here)`]],
  ] as const)('%s', async (_, setting: Setting, lines, notices) => {
    const { repo, store } = await settled(setting);
    git(repo, ['checkout', '-qb', 'fix/room']);
    const base = headSha(repo);
    writeFileSync(join(repo, 'LEFT.md'), 'the CLI left this\n');
    if (setting.refused === true) refusingCoauthor(repo, setting.refusing);
    // A long first line: its subject is cut and says so, the line whole under it.
    const brief = 'write LEFT.md, the note the CLI left behind in the folder, with every word of it kept as written';
    const { said } = await roomDoneAt({ store, repo, branch: 'fix/room', base, brief, claimed: 'wrote LEFT.md' });
    const message = git(repo, ['log', '-1', '--format=%B', 'fix/room']).trim();
    expect(message.split('\n\n').slice(0, 2)).toEqual(['write LEFT.md, the note the CLI left behind in the folder…', brief]);
    expect(times(message, BRIEFY_COAUTHOR)).toBe(lines);
    expect(coauthored(message)).toBe(lines > 0);
    expect(said.filter((s) => s.startsWith(LEFT_WITHOUT))).toEqual(notices);
  });
});

// `add -A` takes Briefy's own files with the CLI's work, and a reset takes them back out: where that reset fails,
// nothing is committed, and the next /done commits the work without them.
describe('a room’s /done whose own files could not be taken back out', () => {
  it('commits nothing, says what is staged, and the next /done commits the work without them', async () => {
    const { repo, store } = await settled({ attribution: undefined, coauthor: OFF });
    git(repo, ['checkout', '-qb', 'fix/room']);
    const base = headSha(repo), LOCKED = 'fatal: Unable to create index.lock: File exists.', real = daemonGitModule.daemonGit;
    writeFileSync(join(repo, 'LEFT.md'), 'the CLI left this\n');
    mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'node_modules', 'x.js'), 'installed\n');
    const staged = (): string => git(repo, ['diff', '--cached', '--name-only']).trim();
    const held = vi.spyOn(daemonGitModule, 'daemonGit').mockImplementation((at, args, io) => (args[0] === 'reset' ? Promise.resolve(err(new Error(LOCKED))) : real(at, args, io)));
    const done = { brief: 'write LEFT.md', claimed: 'wrote LEFT.md' };
    try {
      const first = await roomDoneAt({ store, repo, branch: 'fix/room', base, ...done });
      expect(first.done).toEqual(err(`what the CLI left could not be committed: Briefy's own files could not be taken back out, so nothing is committed and everything is staged (${LOCKED}) — /done again commits without them`));
    } finally { held.mockRestore(); }
    expect([headSha(repo), staged()]).toEqual([base, 'LEFT.md\nnode_modules/x.js']);
    await roomDoneAt({ store, repo, branch: 'fix/room', base, ...done });
    expect([git(repo, ['show', '--name-only', '--format=', 'fix/room']).trim(), staged()]).toEqual(['LEFT.md', '']);
  });
});

/** The trailer's own token as Briefy's line spells it, and the way a CLI may spell it instead. */
const TOKEN = BRIEFY_COAUTHOR.slice(0, BRIEFY_COAUTHOR.indexOf(':'));
const SHOUTED = TOKEN.replace('-a', '-A').replace('-b', '-B');
/** An agent's own credit, as its CLI writes it, and a person's. */
const AGENT = `${TOKEN}: Codex <noreply@openai.com>`;
const ADA = `${SHOUTED}: Ada Lovelace <ada@example.com>`;
/** A GitHub App's bot as Briefy's identity, named in `.briefy.json` alone. */
const BOT = 'briefy[bot] <123456+briefy[bot]@users.noreply.github.com>';
const BOT_LINE = `${TOKEN}: ${BOT}`;

/** Each co-author line of a message, its token in lower case: one entry per line, so a person said twice is two. */
const coauthorsIn = (message: string): readonly string[] =>
  message.split('\n').filter((l) => l.toLowerCase().startsWith(COAUTHOR_WORD)).map((l) => `${COAUTHOR_WORD}${l.slice(COAUTHOR_WORD.length)}`).sort();

describe('Briefy’s co-author line beside the agent’s own credit', () => {
  const signed = `feat: x\n\nBriefy-Task: 7\nBriefy-Brief: abc.def\n${AGENT}\nSigned-off-by: Ada Lovelace <ada@example.com>`;

  it('is added once, last, with every other trailer and the task trace kept as they were', () => {
    expect(withCredit(signed, { coauthor: true, line: BOT_LINE })).toBe(`${signed}\n${BOT_LINE}`);
    expect(withCredit(signed, { coauthor: true })).toBe(`${signed}\n${BRIEFY_COAUTHOR}`);
  });

  it('is kept once where the message already carries it, however that line spells its token', () => {
    const shouted = `${signed}\n${BRIEFY_COAUTHOR.replace(TOKEN, SHOUTED)}`;
    expect(withCredit(shouted, { coauthor: true })).toBe(shouted);
    expect(withCredit(withCredit(signed, { coauthor: true, line: BOT_LINE }), { coauthor: true, line: BOT_LINE })).toBe(`${signed}\n${BOT_LINE}`);
  });

  it('adds nothing, and leaves the agent’s own credit as it was, with attribution off', () => {
    expect(withCredit(signed, { coauthor: false, line: BOT_LINE })).toBe(signed);
  });
});

/** The credit task #7's worker is leased with in `r`'s repo, and what the bus said on its row meanwhile. */
const leasedTold = async (r: Ready): Promise<{ readonly credit: object; readonly said: readonly string[] }> => {
  const { bus, said } = listening((e) => (e.type === 'task.alert' ? `#${e.taskId} ${e.kind}: ${e.detail}` : null));
  return { credit: await leasedCredit({ bus, repo: r.repo }, '7'), said };
};

describe('Briefy’s identity', () => {
  const credited = async (identity: string | undefined): Promise<Ready> => landable({ attribution: 'briefy', coauthor: ON, identity });

  it('uses Briefy’s App address where the repo names none', async () => {
    const r = await credited(undefined);
    expect(await creditOf(r.repo)).toEqual({ attribution: 'briefy', coauthor: true, line: BRIEFY_COAUTHOR });
    expect(await leasedTold(r)).toEqual({ credit: { attribution: 'briefy', coauthor: true, line: BRIEFY_COAUTHOR }, said: [] });
    // GitHub can show the App's logo with its bot address; the old address belonged to no GitHub account.
    await merged(r);
    expect(coauthorsIn(lastMessage(r.repo))).toEqual([`${COAUTHOR_WORD} Briefy <350147645+briefy-app[bot]@users.noreply.github.com>`]);
  });

  it('is the one the repo’s .briefy.json names — a GitHub App’s bot address too — on every landing', async () => {
    const r = await credited(BOT);
    expect(await creditOf(r.repo)).toEqual({ attribution: 'briefy', coauthor: true, line: BOT_LINE });
    await merged(r);
    expect(coauthorsIn(lastMessage(r.repo))).toEqual([`${COAUTHOR_WORD} ${BOT}`]);
  });

  it.each(['Briefy', '<briefy@briefy.sh>', 'Briefy <briefy.sh>', 'Briefy <a@b>\nSigned-off-by: x <x@y>'])('refuses %j: no line goes in, and the caller is told why', async (identity) => {
    const r = await credited(identity);
    const credit = await creditOf(r.repo);
    expect([credit.coauthor, credit.line, credit.refused]).toEqual([false, undefined, `.briefy.json identity ${JSON.stringify(identity)} is not one a co-author line can carry — write it as Name <address>`]);
    expect((await creditedWhereTaken({ git: inRepo, store: r.store, repo: r.repo }, 'Land task #7')).omitted).toBe(`without Briefy’s co-author line: ${credit.refused ?? ''}`);
    expect(await leasedTold(r)).toEqual({ credit: { attribution: 'briefy', coauthor: false }, said: [`#7 declared: without Briefy’s co-author line: ${credit.refused ?? ''}`] });
    const said = await merged(r);
    expect(coauthorsIn(lastMessage(r.repo))).toEqual([]);
    expect(times(said, 'without Briefy’s co-author line: .briefy.json identity')).toBe(1);
  });
});

/** Three more commits on the task's branch, each with these trailers. */
const threeCommits = (r: Ready, trailers: readonly (readonly string[])[]): void => {
  trailers.forEach((lines, n) => {
    writeFileSync(join(r.path, `PART${String(n)}.md`), `part ${String(n)}\n`);
    git(r.path, ['add', `PART${String(n)}.md`]);
    git(r.path, ['commit', '-q', '-m', `part ${String(n)}`, '-m', lines.join('\n')]);
  });
};

describe('a squash landing of three commits with overlapping co-authors', () => {
  const task = `Briefy-Task: 7`;
  /** The landed message of three such commits, squashed with your co-author setting; and these lines as `coauthorsIn` reads them. */
  const squashedWith = async (coauthor: Coauthor, trailers: readonly (readonly string[])[]): Promise<string> => {
    const r = await landable({ attribution: 'briefy', coauthor });
    threeCommits(r, trailers);
    await merged(r);
    return lastMessage(r.repo);
  };
  const read = (lines: readonly string[]): readonly string[] => lines.map((l) => `${COAUTHOR_WORD}${l.slice(COAUTHOR_WORD.length)}`).sort();

  it('keeps every distinct co-author once, the task trace once, and Briefy’s line once beside them', async () => {
    const message = await squashedWith(ON, [[task, AGENT, BRIEFY_COAUTHOR], [task, AGENT.replace(TOKEN, SHOUTED), ADA], [task, ADA.replace(SHOUTED, TOKEN), 'Signed-off-by: Ada Lovelace <ada@example.com>']]);
    expect(coauthorsIn(message)).toEqual(read([AGENT, ADA, BRIEFY_COAUTHOR]));
    expect(times(message, task)).toBe(1);
    expect(message.split('\n').at(-1)).toBe(BRIEFY_COAUTHOR);
  });

  it('with attribution off, keeps the commits’ own co-authors and adds no line of Briefy’s', async () => {
    const message = await squashedWith(OFF, [[task, AGENT], [task, ADA], [task, AGENT, ADA]]);
    expect(coauthorsIn(message)).toEqual(read([AGENT, ADA]));
    expect([times(message, task), times(message, 'Briefy <')]).toEqual([1, 0]);
  });
});
