// Files a line names from outside a project, copied into it (Track 1, the owner 2026-11-29): each to the folder for what
// it is, a copy and never a move or a write over a file, the same bytes never twice, the free space said before a copy
// from another disk, and every word after naming the copies by their place in the project.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCancellation } from '../core/abort.js';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { paths } from '../core/paths.js';
import { createAsker, type Asker } from './ask.js';
import { droppedIn } from './dropped.js';
import { copiedInto, COPY_STOPPED, emptied } from './copied-in.js';
import { freeName, inProject, placedIn, roomFor, secretLine, takenInto } from './project-files.js';
import { tempDir, tempRepo } from '../workers/fixture.js';

/** A pid no process has: what a temporary of a daemon that is gone is named for. */
const GONE = 99_999_999;

type Card = { readonly text: string; readonly options: readonly string[]; readonly id: string | undefined };
/** An asker whose every card is answered `answer` — none at all where `answer` is null — and the cards it was asked. */
const answering = (answer: string | null, cards: Card[] = []): Asker => ({
  ...createAsker(createBus()),
  ask: (text, options, extra) => {
    cards.push({ text, options, id: extra?.id });
    return answer === null ? Promise.reject(new Error('no card was to be raised')) : Promise.resolve(answer);
  },
});

/** A person's home with Downloads in it, and a project of theirs. */
const world = async (): Promise<{ readonly home: string; readonly downloads: string; readonly repo: string }> => {
  const home = await tempDir();
  const downloads = join(home, 'Downloads');
  mkdirSync(downloads);
  writeFileSync(join(downloads, 'a.mov'), 'clip a');
  writeFileSync(join(downloads, 'Screen Recording 1.mov'), 'clip with spaces');
  writeFileSync(join(downloads, 'song.mp3'), 'a song');
  writeFileSync(join(downloads, 'brief.pdf'), 'a brief');
  return { home, downloads, repo: await tempRepo() };
};

const LINE = 'make a reel @~/Downloads/a.mov @~/Downloads/Screen Recording 1.mov with @~/Downloads/song.mp3 and @"~/Downloads/brief.pdf"';
const COPIED = 'make a reel @Footage/a.mov @Footage/Screen Recording 1.mov with @Music/song.mp3 and @Sources/brief.pdf';
const git = (repo: string, ...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
/** A pre-commit hook in `repo` that refuses every commit, and the way to take it out again. */
const refusingHook = (repo: string): (() => void) => {
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return () => { rmSync(hook); };
};
/** `cut @~/Downloads/a.mov` taken into a project Briefy made while git refuses every commit there: what it said, the way
 *  to let commits through, and the same line taken in again. */
const refusedThenAllowed = async (w: Awaited<ReturnType<typeof world>>) => {
  const allow = refusingHook(w.repo);
  const o = { repo: w.repo, home: w.home, asker: answering(null), made: true };
  const again = () => takenInto(o, ['cut @~/Downloads/a.mov']);
  return { allow, again, refused: await again() };
};
/** The files a line names from outside the project, as the person's home spells them. */
const namedIn = async (w: Awaited<ReturnType<typeof world>>, line: string): Promise<Parameters<typeof placedIn>[1]> => (await droppedIn([line], { cwd: w.repo, home: w.home, local: true })).named;

describe('a line naming files outside its project', () => {
  it('copies each to the folder for what it is, and names it there after, the originals as they were', async () => {
    const w = await world();
    const named = await namedIn(w, LINE);
    const placed = await placedIn(w.repo, named);
    expect(placed.map((p) => [p.at, p.copy])).toEqual([['Footage/a.mov', true], ['Footage/Screen Recording 1.mov', true], ['Music/song.mp3', true], ['Sources/brief.pdf', true]]);
    expect(await copiedInto(w.repo, placed)).toEqual(ok(4));
    expect(readFileSync(join(w.repo, 'Footage', 'Screen Recording 1.mov'), 'utf8')).toBe('clip with spaces');
    expect(readdirSync(w.downloads).sort()).toEqual(['Screen Recording 1.mov', 'a.mov', 'brief.pdf', 'song.mp3']);
    expect(inProject(named, placed)(LINE)).toBe(COPIED);
  });

  it('never copies the same bytes twice, and gives other bytes under a taken name a name of their own', async () => {
    const w = await world();
    const named = await namedIn(w, 'cut @~/Downloads/a.mov');
    await copiedInto(w.repo, await placedIn(w.repo, named));
    expect((await placedIn(w.repo, named)).map((p) => [p.at, p.copy])).toEqual([['Footage/a.mov', false]]);
    writeFileSync(join(w.downloads, 'a.mov'), 'another take');
    const again = await placedIn(w.repo, named);
    expect(again.map((p) => [p.at, p.copy])).toEqual([['Footage/a 2.mov', true]]);
    await copiedInto(w.repo, again);
    expect([readFileSync(join(w.repo, 'Footage', 'a.mov'), 'utf8'), readFileSync(join(w.repo, 'Footage', 'a 2.mov'), 'utf8')]).toEqual(['clip a', 'another take']);
  });

  // Step 4: the size and the free space are said before anything is copied. Git keeps a whole copy of each file it is given
  // (the review of 2026-11-29: 30 GB of clips cloned onto a disk with 20 GB free filled it at `git add`), and the task's
  // own checkout writes each once more (the review of 2026-11-29: git's checkout never clones), so a clone on the same disk
  // needs its size twice, and a copy from another disk three times. A copy is named only once it is whole.
  it('says what the copies, git and the task’s checkout need against the free space, and names each copy only once it is whole', async () => {
    const w = await world();
    const MB = 1_048_576;
    writeFileSync(join(w.downloads, 'a.mov'), Buffer.alloc(2 * MB, 1));
    writeFileSync(join(w.downloads, 'b.mov'), Buffer.alloc(MB, 2));
    const placed = await placedIn(w.repo, await namedIn(w, 'cut @~/Downloads/a.mov @~/Downloads/b.mov'));
    const stick = (free: number): NonNullable<Parameters<typeof roomFor>[2]> => ({ disk: (path) => Promise.resolve(path.startsWith(w.downloads) ? 1 : 2), free: () => Promise.resolve(free) });
    expect(await roomFor(w.repo, placed, stick(MB))).toBe('These 2 clips need 9.0 MB: 3.0 MB for the copies, 3.0 MB for their safety net (git) and 3.0 MB for the task’s own copy, and your disk has 1.0 MB free — free some space and drop them again; nothing was copied');
    expect(await roomFor(w.repo, placed, { ...stick(MB), disk: () => Promise.resolve(1) })).toBe('These 2 clips need 6.0 MB: 3.0 MB for their safety net (git) and 3.0 MB for the task’s own copy, and your disk has 1.0 MB free — free some space and drop them again; nothing was copied');
    expect(await roomFor(w.repo, placed, stick(8 * MB))).not.toBe(null);
    expect(await roomFor(w.repo, placed, stick(9 * MB))).toBe(null);
    // Briefy's checkouts on a disk of their own: the task's copy is weighed against that disk.
    const theirs = (path: string): boolean => path.startsWith(paths.home);
    const apart: NonNullable<Parameters<typeof roomFor>[2]> = { disk: (path) => Promise.resolve(theirs(path) ? 3 : 2), free: (path) => Promise.resolve(theirs(path) ? MB : 6 * MB) };
    expect(await roomFor(w.repo, placed, apart)).toBe('The task’s own copy of these files needs 3.0 MB on the disk Briefy keeps its work on, which has 1.0 MB free — free some space and drop them again; nothing was copied');
    // While the copy runs, no clip stands under its own name: only the hidden temporary beside it does.
    const said: string[] = [];
    const seen: (readonly string[])[] = [];
    const watched = (text: string): void => { said.push(text); seen.push(readdirSync(join(w.repo, 'Footage'))); };
    expect(await copiedInto(w.repo, placed, { disks: stick(6 * MB), progress: watched })).toEqual(ok(2));
    expect(said).toEqual(['copying a.mov · 1.0 MB of 3.0 MB', 'copying a.mov · 2.0 MB of 3.0 MB']);
    expect(seen.map((names) => names.map((n) => (/^\.briefy-\d+-[\da-f-]+\.part$/u.test(n) ? 'hidden' : n)))).toEqual([['hidden'], ['hidden']]);
    expect(readdirSync(join(w.repo, 'Footage')).sort()).toEqual(['a.mov', 'b.mov']);
    expect(readFileSync(join(w.repo, 'Footage', 'a.mov')).equals(Buffer.alloc(2 * MB, 1))).toBe(true);
  });

  // The owner, 2026-11-30: the copy hears the stop. Stopped after the first of three files, every copy goes, and the
  // originals stay as they were.
  it('takes back every copy when stopped between files', async () => {
    const w = await world();
    const placed = await placedIn(w.repo, await namedIn(w, 'cut @~/Downloads/a.mov @~/Downloads/Screen Recording 1.mov @~/Downloads/song.mp3'));
    const stop = new AbortController();
    const twoDisks: NonNullable<Parameters<typeof copiedInto>[2]>['disks'] = { disk: (path) => Promise.resolve(path.startsWith(w.downloads) ? 1 : 2), free: () => Promise.resolve(1024 ** 3) };
    const copied = await copiedInto(w.repo, placed, { disks: twoDisks, signal: stop.signal, progress: () => { stop.abort(); } });
    expect(copied).toEqual(err(COPY_STOPPED));
    expect([existsSync(join(w.repo, 'Footage')) ? readdirSync(join(w.repo, 'Footage')).length : 0, existsSync(join(w.repo, 'Music')) ? readdirSync(join(w.repo, 'Music')).length : 0, readdirSync(w.downloads).length]).toEqual([0, 0, 4]);
  });

  // The review of 2026-11-29: a copy that failed removed whatever stood at its name, trusting it was its own — a file put
  // there, and the original gone, between its look at the disks and its copy went with it. Only what a copy made goes.
  it('takes back nothing it did not make: a file put at the name since, and the folders of a project, stay', async () => {
    const w = await world();
    const source = join(w.downloads, 'a.mov');
    const placed = await placedIn(w.repo, await namedIn(w, 'cut @~/Downloads/a.mov'));
    const meanwhile = (path: string): Promise<number> => {
      if (path === source && existsSync(source)) {
        rmSync(source);
        writeFileSync(join(w.repo, 'Footage', 'a.mov'), 'yours, put here since');
      }
      return Promise.resolve(1);
    };
    expect(await copiedInto(w.repo, placed, { disks: { disk: meanwhile, free: () => Promise.resolve(Number.MAX_SAFE_INTEGER) } })).toEqual(err('a.mov could not be copied — it is not there any more; nothing was copied'));
    expect(readdirSync(join(w.repo, 'Footage'))).toEqual(['a.mov']);
    expect(readFileSync(join(w.repo, 'Footage', 'a.mov'), 'utf8')).toBe('yours, put here since');
    // A project folder Briefy made a moment ago goes only while it holds nothing else.
    const made = await tempDir();
    const copies = await placedIn(made, await namedIn(w, 'score it with @~/Downloads/song.mp3'));
    await copiedInto(made, copies);
    writeFileSync(join(made, 'Music', 'yours.txt'), 'put here while it copied');
    await emptied(made, copies, { copied: true });
    expect(readdirSync(join(made, 'Music'))).toEqual(['yours.txt']);
    rmSync(join(made, 'Music', 'yours.txt'));
    await emptied(made, copies, { copied: true });
    expect(existsSync(made)).toBe(false);
  });

  // The review of 2026-11-29: a quit mid-copy left its hidden temporary for good — and, in a new project, a folder holding
  // nothing else, so the next line was offered `Spring Sale 2`. A gone daemon's temporaries go before a copy-in; a living
  // one's, this one's, and anything else of anyone's, stay.
  it('clears what a copy cut short left, and takes back a project folder that holds nothing else', async () => {
    const w = await world();
    const [gone = '', mine = ''] = [GONE, process.pid].map((pid) => `.briefy-${String(pid)}-0f0e.part`);
    mkdirSync(join(w.repo, 'Footage'));
    for (const name of [gone, mine, 'yours.mov']) writeFileSync(join(w.repo, 'Footage', name), 'part of a clip');
    await copiedInto(w.repo, await placedIn(w.repo, await namedIn(w, 'cut @~/Downloads/a.mov')));
    expect(readdirSync(join(w.repo, 'Footage')).sort()).toEqual([mine, 'a.mov', 'yours.mov'].sort());
    const root = join(w.home, 'Movies', 'Briefy');
    for (const [name, temp] of [['Spring Sale', gone], ['Summer', mine], ['Autumn', '']] as const) {
      mkdirSync(join(root, name, 'Footage'), { recursive: true });
      if (temp !== '') writeFileSync(join(root, name, 'Footage', temp), 'half a clip');
    }
    expect([await freeName(root, 'Spring Sale'), await freeName(root, 'Summer'), await freeName(root, 'Autumn')]).toEqual(['Spring Sale', 'Summer 2', 'Autumn 2']);
    expect(readdirSync(root).sort()).toEqual(['Autumn', 'Summer']);
  });

  // `a.MOV` and `a.mov` from two folders are one name on a Mac's disk: the second was planned as free and failed.
  it('gives two files whose names differ only in case two names', async () => {
    const w = await world();
    const desktop = join(w.home, 'Desktop');
    mkdirSync(desktop);
    writeFileSync(join(desktop, 'A.MOV'), 'another clip');
    expect((await placedIn(w.repo, await namedIn(w, 'cut @~/Downloads/a.mov and @~/Desktop/A.MOV'))).map((p) => p.at)).toEqual(['Footage/a.mov', 'Footage/A 2.MOV']);
  });

  // Step 5: a phone's picture and a screenshot kept at the drop live in Briefy's drops, the one place under its home a
  // line may name; the rest of its home is never an input.
  it('copies a picture from Briefy’s drops, and nothing else of Briefy’s home', async () => {
    const w = await world();
    const sent = join(paths.home, 'drops');
    mkdirSync(sent, { recursive: true });
    const phone = join(mkdtempSync(join(sent, 'phone-')), 'IMG_0001.jpg');
    const own = join(mkdtempSync(join(paths.home, 'own-')), 'store.txt');
    for (const [file, bytes] of [[phone, 'a photo'], [own, 'kept by Briefy']] as const) writeFileSync(file, bytes);
    expect((await placedIn(w.repo, await namedIn(w, `match this @${phone} and ${own}`))).map((p) => p.at)).toEqual(['Sources/IMG_0001.jpg']);
  });
});

// The owner, 2026-11-30: in a repo Briefy made, dropped files are copied in with no card on every dial; in a repo the
// person made, nothing is copied or committed — the worker reads them where they are. Over 2 GB asks once.
describe('dropped files', () => {
  /** A copy-in in a repo Briefy made (`made`), or the person's own, its cards answered `answer`: the cards and what came back. */
  const filed = async (words: readonly string[] = [LINE], o: { readonly made?: boolean; readonly answer?: string | null } = {}) => {
    const w = await world();
    writeFileSync(join(w.repo, 'draft.txt'), 'not yours to commit');
    const cards: Card[] = [];
    const said = await takenInto({ repo: w.repo, home: w.home, asker: answering(o.answer ?? null, cards), made: o.made ?? true }, words);
    return { w, cards, said };
  };

  // The copies are kept in the safety net in one commit of exactly them, before the task forks: its checkout has them.
  it('copies them in with no card in a repo Briefy made, kept in one commit of them, the words naming the copies', async () => {
    const { w, cards, said } = await filed([LINE, 'Make a Reel from ~/Downloads/a.mov']);
    expect([cards, said]).toEqual([[], ok([COPIED, 'Make a Reel from Footage/a.mov'])]);
    expect(git(w.repo, 'show', '--name-only', '--format=%s', 'HEAD').split('\n')).toEqual(['Add 2 clips, 1 track and 1 file to Footage, Music and Sources', '', 'Footage/Screen Recording 1.mov', 'Footage/a.mov', 'Music/song.mp3', 'Sources/brief.pdf']);
    expect(git(w.repo, 'status', '--porcelain')).toBe('?? draft.txt');
  });

  // The owner, 2026-11-30: the copies kept are said once (`files.copied`); a stop after their commit keeps them, said,
  // and the work does not start.
  it('says the copies kept once, and a stop after their commit keeps them and starts nothing', async () => {
    const w = await world();
    const seen: { commit: string; files: readonly { readonly at: string }[] }[] = [];
    const quiet = { repo: w.repo, home: w.home, asker: answering(null), made: true, copied: (commit: string, files: readonly { readonly at: string }[]) => { seen.push({ commit, files }); } };
    expect(await takenInto(quiet, ['cut @~/Downloads/a.mov'])).toEqual(ok(['cut @Footage/a.mov']));
    expect([seen.length, seen[0]?.commit, seen[0]?.files.map((f) => f.at)]).toEqual([1, git(w.repo, 'rev-parse', 'HEAD'), ['Footage/a.mov']]);
    const scope = createCancellation();
    const stopped = await scope.enter(() => takenInto({ ...quiet, copied: (commit, files) => { seen.push({ commit, files }); scope.stop(); } }, ['score it with @~/Downloads/song.mp3']));
    expect(stopped.ok ? '' : stopped.error).toContain('the copies are kept in the project’s safety net (git), and nothing was started');
    expect([seen.length, existsSync(join(w.repo, 'Music', 'song.mp3')), git(w.repo, 'rev-list', '--count', 'HEAD')]).toEqual([2, true, '3']);
  });

  // The owner's answer 2: a crash log dropped into your own code repo is never copied, committed, or forced past `*.log`.
  it('copies and commits nothing in a repo the person made: the words go on as written', async () => {
    const { w, cards, said } = await filed(['why does it crash? see @~/Downloads/a.mov'], { made: false });
    expect([cards, said, readdirSync(w.repo).sort(), git(w.repo, 'rev-list', '--count', 'HEAD')]).toEqual([[], ok(['why does it crash? see @~/Downloads/a.mov']), ['.briefy.json', '.git', 'draft.txt'], '1']);
  });

  it('says a picture kept in Briefy’s own drops, which a worker in the person’s repo cannot read', async () => {
    const w = await world();
    const drops = join(paths.home, 'drops');
    mkdirSync(drops, { recursive: true });
    const picture = join(drops, `sent-${String(process.pid)}.png`);
    writeFileSync(picture, 'png');
    const said = await takenInto({ repo: w.repo, home: w.home, asker: answering(null), made: false }, [`what is this? @${picture}`]);
    rmSync(picture);
    expect(said.ok ? '' : said.error).toContain('kept in Briefy’s own drops');
  });

  it('copies nothing where every file’s bytes are in the project already, or where the line names none', async () => {
    const { w } = await filed();
    const quiet = { repo: w.repo, home: w.home, asker: answering(null), made: true };
    expect(await takenInto(quiet, [LINE])).toEqual(ok([COPIED]));
    expect(await takenInto(quiet, ['add a README', 'see /merge and src/a.ts'])).toEqual(ok(['add a README', 'see /merge and src/a.ts']));
  });

  // The review of 2026-11-29: a path typed in prose — `port the retry logic from ~/code/client.ts` — or one only the chat
  // wrote was copied and committed as if dropped. Only the person's own `@` mentions are; every spelling of those follows.
  it('copies only what the person dropped, and leaves a path in prose or one only the brief names as written', async () => {
    const { w, said } = await filed(['cut @~/Downloads/a.mov as ~/Downloads/brief.pdf says', 'Cut ~/Downloads/a.mov to @~/Downloads/song.mp3']);
    expect(said).toEqual(ok(['cut @Footage/a.mov as ~/Downloads/brief.pdf says', 'Cut Footage/a.mov to @~/Downloads/song.mp3']));
    expect(git(w.repo, 'show', '--name-only', '--format=%s', 'HEAD').split('\n')).toEqual(['Add 1 clip to Footage', '', 'Footage/a.mov']);
  });

  // A login the jail keeps from every worker, or a file a first commit names a secret, is never copied where they all read.
  it('copies no login or key, whatever its copy would be called', async () => {
    const w = await world();
    mkdirSync(join(w.home, '.config', 'gh'), { recursive: true });
    writeFileSync(join(w.home, '.config', 'gh', 'hosts.yml'), 'oauth_token: live');
    writeFileSync(join(w.downloads, 'service-account.json'), '{"private_key": "live"}');
    const quiet = { repo: w.repo, home: w.home, asker: answering(null), made: true };
    expect(await takenInto(quiet, ['my gh login broke, check @~/.config/gh/hosts.yml'])).toEqual(err(secretLine(['hosts.yml'])));
    expect(await takenInto(quiet, ['deploy the function with @~/Downloads/service-account.json'])).toEqual(err(secretLine(['service-account.json'])));
    expect(readdirSync(w.repo).sort()).toEqual(['.briefy.json', '.git']);
  });

  it('keeps a file the ignore file matches in a repo Briefy made, and only the files dropped, by their names as they are', async () => {
    const w = await world();
    writeFileSync(join(w.repo, '.gitignore'), '*.log\n');
    git(w.repo, 'add', '.gitignore');
    git(w.repo, 'commit', '-q', '-m', 'ignore logs');
    writeFileSync(join(w.downloads, 'app.log'), 'the crash');
    writeFileSync(join(w.downloads, 'Wedding [4K].mp4'), 'the dropped one');
    mkdirSync(join(w.repo, 'Footage'));
    writeFileSync(join(w.repo, 'Footage', 'Wedding 4.mp4'), 'the person’s own, never dropped');
    const o = { repo: w.repo, home: w.home, asker: answering(null), made: true };
    expect(await takenInto(o, ['find the crash in @~/Downloads/app.log, then cut @~/Downloads/Wedding [4K].mp4'])).toEqual(ok(['find the crash in @Sources/app.log, then cut @Footage/Wedding [4K].mp4']));
    expect(git(w.repo, 'show', '--name-only', '--format=%s', 'HEAD').split('\n')).toEqual(['Add 1 clip and 1 file to Footage and Sources', '', 'Footage/Wedding [4K].mp4', 'Sources/app.log']);
    expect(git(w.repo, 'status', '--porcelain')).toBe('?? "Footage/Wedding 4.mp4"');
  });

  // The review of 2026-11-29: "already in the project" meant the same bytes on disk, so a clip left there uncommitted got no
  // commit, and the task forked from a HEAD without it. It means in the safety net as it is.
  it('keeps the same bytes found there uncommitted, with no second copy, and on a failed commit leaves them and stages nothing', async () => {
    const w = await world();
    mkdirSync(join(w.repo, 'Footage'));
    writeFileSync(join(w.repo, 'Footage', 'a.mov'), 'clip a');
    const { allow, again, refused } = await refusedThenAllowed(w);
    expect([refused.ok, git(w.repo, 'status', '--porcelain', '--untracked-files=all'), readFileSync(join(w.repo, 'Footage', 'a.mov'), 'utf8')]).toEqual([false, '?? Footage/a.mov', 'clip a']);
    allow();
    const kept = await again();
    expect([kept, readdirSync(join(w.repo, 'Footage')), git(w.repo, 'show', '--name-only', '--format=%s', 'HEAD').split('\n')]).toEqual([ok(['cut @Footage/a.mov']), ['a.mov'], ['Add 1 clip to Footage', '', 'Footage/a.mov']]);
  });

  it('takes its copies back where git will not keep them, so the next try copies and keeps them', async () => {
    const w = await world();
    const { allow, again, refused } = await refusedThenAllowed(w);
    expect(refused.ok ? '' : refused.error).toContain('could not be kept in the project’s safety net (git)');
    expect([git(w.repo, 'status', '--porcelain'), readdirSync(join(w.repo, 'Footage'))]).toEqual(['', []]);
    allow();
    expect(await again()).toEqual(ok(['cut @Footage/a.mov']));
  });

  // Two delegate calls of one reply, each with a drop: one copy-in at a time, and every filing answered.
  it('copies one line at a time in a project, and answers every filing that asked', async () => {
    const w = await world();
    const o = { repo: w.repo, home: w.home, asker: createAsker(createBus()), made: true };
    const filings = await Promise.all([takenInto(o, ['cut @~/Downloads/a.mov']), takenInto(o, ['score it with @~/Downloads/song.mp3'])]);
    expect(filings).toEqual([ok(['cut @Footage/a.mov']), ok(['score it with @Music/song.mp3'])]);
  });
});
