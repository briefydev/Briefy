// The offer that replaces `init-here.ts`'s tty question. Its `.env` case is bugs.md row 4 — a live `.env` and a
// private key went into "first commit (briefy initialised this repo)" with nothing but a count on screen — and
// it must not be lost with the file it came from.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { cancellationSignal, createCancellation, withinStop } from '../core/abort.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { INIT } from '../core/budgets.js';
import { createBus, type Stamped } from '../core/events.js';
import { hashOf } from '../core/prefix.js';
import { err, ok, orError, type Result } from '../core/result.js';
import { repoKey } from '../core/same-path.js';
import { createAsker, WITHDRAWN } from './ask.js';
import { carriedFrom, liveConfig } from './choices.js';
import { ANSWERED_THIS_TURN, createOffer, createPrepare, heldOffer, OFF, settled, type OfferDeps } from './offer-init.js';
import { secretLine } from './project-files.js';
import { lineMade } from './made-project.js';
import { lineUndone, takenBack } from '../memory/line-log.js';
import { seedStore } from '../memory/fixture.js';

/** Births after a line's own: past the newest two hundred a read of births used to keep. */
const BIRTHS_AFTER = 250;
import { recording } from './fixture.js';
import { repoInside } from '../workers/fixture.js';
import { plainFolder } from './task-fixture.js';
import { folderState, type FolderState } from '../core/repo.js';

const home = mkdtempSync(join(tmpdir(), 'briefy-offer-home-'));

const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'briefy-offer-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, '.env'), 'SECRET=live\n');
  writeFileSync(join(root, 'deploy.key'), 'private\n');
  writeFileSync(join(root, 'package.json'), '{"name":"f"}\n');
  writeFileSync(join(root, 'src', 'a.ts'), 'x\n');
  return root;
};

/** An offer with a client that answers — each card the next of `answer` where it is a list, none where it is null — the
 *  events it raised, and its asker. `stateOf`, `carry` and `made` are the offer's own, where a test gives them. */
const withAnswer = (answer: string | readonly string[] | null, o: { readonly home?: string; readonly state?: FolderState } & Partial<Pick<OfferDeps, 'stateOf' | 'carry' | 'lineMade'>> = {}) => {
  const bus = createBus();
  const asker = createAsker(bus);
  const seen: Stamped[] = [];
  const cards: Stamped[] = [];
  const queue = typeof answer === 'string' || answer === null ? null : [...answer];
  bus.subscribe((e) => {
    seen.push(e);
    if (e.type !== 'question.asked') return;
    cards.push(e);
    if (answer !== null) setTimeout(() => void asker.answer(e.questionId, queue === null ? String(answer) : (queue.shift() ?? 'not now')), 0);
  });
  const offer = createOffer({ asker, bus, home: o.home ?? home, stateOf: o.stateOf ?? (() => Promise.resolve(ok(o.state ?? 'fresh'))), ...(o.carry === undefined ? {} : { carry: o.carry }), ...(o.lineMade === undefined ? {} : { lineMade: o.lineMade }) });
  const settle = (folder: string): Promise<Result<string, string>> => settled(offer, folder);
  return { offer, settle, seen, cards, asker };
};

/** The one card an offer raised, as the client would read it. */
const firstCard = (cards: readonly Stamped[]): Extract<Stamped, { type: 'question.asked' }> => {
  const card = cards[0];
  if (card?.type !== 'question.asked') throw new Error('no card');
  return card;
};

const errorOf = (r: Result<string, string>): string => (r.ok ? '' : r.error);
const gitLog = (root: string): string => execFileSync('git', ['-C', root, 'log', '--stat', '--oneline'], { encoding: 'utf8' });

describe('the offer to make a folder a repo', () => {
  it('names what it takes and what it keeps out, in the row you are on', async () => {
    const { offer, cards } = withAnswer('not now');
    await offer(fixture());
    const card = cards[0];
    expect(card?.type).toBe('question.asked');
    if (card?.type !== 'question.asked') return;
    expect(card.options).toEqual(['set it up', 'not now']);
    // The rows are plain; the git words live under the row you are on.
    expect(card.text).toContain('set up a safety net first, so anything they do can be undone?');
    expect(card.text).not.toContain('git init and commit');
    const setUp = card.consequences?.['set it up'] ?? '';
    expect(setUp).toContain('git init + a first commit');
    expect(setUp).toContain('2 files');
    expect(setUp).toContain('.env');
    expect(setUp).toContain('deploy.key');
    expect(card.consequences?.['not now']).toBe('chat works; tasks stay off');
  });

  // "not now" has to mean it: the folder is untouched, and the way back is named rather than being a restart.
  it('leaves the folder bit-identical when it is declined, and says how to come back', async () => {
    const root = fixture();
    const before = readdirSync(root).sort();
    const { settle } = withAnswer('not now');
    const said = await settle(root);
    expect(errorOf(said)).toBe(OFF);
    expect(errorOf(said)).toContain('/init');
    expect(readdirSync(root).sort()).toEqual(before);
    expect(before).not.toContain('.git');
    expect(before).not.toContain('.gitignore');
  });

  // bugs.md row 4, kept from `init-here.test.ts`.
  it('commits neither the .env nor the key when it is accepted', async () => {
    const root = fixture();
    const { settle, seen } = withAnswer('set it up');
    const said = await settle(root);
    expect(said.ok).toBe(true);
    const log = gitLog(root);
    expect(log).not.toContain('deploy.key');
    expect(log).not.toContain('.env');
    expect(log).toContain('package.json');
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('.env');
    // The session read `repo === ''` when it attached; without this event it stays that way and the folder is a
    // repo nobody can run a task in — the dead end, one step later.
    expect(seen.filter((e) => e.type === 'repo.initialised')).toHaveLength(1);
  });

  it('offers the first commit alone when the repo exists but has nothing in it', async () => {
    const root = fixture();
    execFileSync('git', ['init', '-q', root]);
    const { offer, cards } = withAnswer('not now', { state: 'unborn' });
    await offer(root);
    const card = firstCard(cards);
    expect(card.consequences?.['set it up']).toContain('a first commit');
    expect(card.consequences?.['set it up']).not.toContain('git init +');
  });

  // An empty folder is asked about too, except on full-auto, where nothing is asked. Its words are its own, and No
  // writes nothing.
  it('asks about an empty folder in its own words, and No leaves it as it was', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-empty-'));
    const { settle, cards, seen } = withAnswer('n');
    const declined = await settle(root);
    expect(readdirSync(root)).toEqual([]);
    expect(seen.filter((e) => e.type === 'repo.initialised')).toHaveLength(0);
    expect(errorOf(declined)).toBe(OFF);
    const card = firstCard(cards);
    expect(card.text).toBe(`…/${basename(dirname(root))}/${basename(root)} is an empty folder with no git project. Make it one?`);
    expect(card.options).toEqual(['y', 'n']);
    expect(card.consequences?.['y']).toBe('a first commit of 0 files; your line goes out after');
    expect(card.consequences?.['n']).toBe('nothing runs here; the line you typed is kept');
  });

  it('Yes on the empty folder makes the repo and writes nothing else into it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-empty-yes-'));
    const { settle, cards, seen } = withAnswer('y');
    const said = await settle(root);
    expect(said.ok).toBe(true);
    expect(cards).toHaveLength(1);
    expect(seen.filter((e) => e.type === 'repo.initialised')).toHaveLength(1);
    expect(readdirSync(root).sort()).toEqual(['.git']);
  });

  // The reference CLI's rule: the permission mode decides who is asked. Where nobody is — the dial at full-auto
  // (`never.ts nobodyAskedFor`) — the folder is set up and the line says so.
  it('sets a folder up with no card where nobody is asked, and says why in the one line', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'briefy-offer-unasked-'));
    const { offer, cards, seen } = withAnswer('n');
    const dial = await settled(offer, empty, { nobody: true });
    expect(cards).toHaveLength(0);
    expect(dial.ok ? dial.value : '').toContain('is a repo now');
    expect(dial.ok ? dial.value : '').toContain('set up without asking: the dial is at full-auto');
    expect(seen.filter((e) => e.type === 'repo.initialised')).toHaveLength(1);
    expect(readdirSync(empty).sort()).toEqual(['.git']);
    // A folder with files in it is the same question, and full-auto answers it the same way — the ignore file
    // still keeps the secrets it recognises out of the commit.
    const root = fixture();
    const again = await settled(offer, root, { nobody: true });
    expect(cards).toHaveLength(0);
    expect(again.ok ? again.value : '').toContain('set up without asking: the dial is at full-auto');
    expect(gitLog(root)).toContain('package.json');
    expect(gitLog(root)).not.toContain('.env');
  });

  /** A folder holding `files`, some made `sizes` long, raised at full-auto and answered not now: the cards' texts, and
   *  what it settled to. */
  const atFullAuto = async (files: Readonly<Record<string, string>>, sizes: Readonly<Record<string, number>> = {}): Promise<{ readonly root: string; readonly texts: readonly string[]; readonly said: Result<string, string> }> => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-warned-'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    for (const [name, size] of Object.entries(sizes)) truncateSync(join(root, name), size);
    const { offer, cards } = withAnswer('not now');
    const said = await settled(offer, root, { nobody: true });
    return { root, texts: cards.map((c) => (c.type === 'question.asked' ? c.text : '')), said };
  };

  // The one thing nobody may do for you on any dial: commit a secret. A folder whose own `.gitignore` lets a
  // `.env` through is asked about at full-auto too — the card's ⚠ line — where an empty one is not.
  it('keeps the card on every dial when a secret would be committed', async () => {
    const { root, texts, said } = await atFullAuto({ '.gitignore': 'dist/\n', '.env': 'SECRET=live\n' });
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('⚠ 1 secret');
    expect(said.ok).toBe(false);
    expect(readdirSync(root)).not.toContain('.git');
  });

  // A file too large to read for secrets in time is never committed unread for you: the card names it on every dial.
  it('keeps the card on every dial when a file would be committed unread', async () => {
    const { root, texts, said } = await atFullAuto({ 'notes.txt': 'plain\n', 'data.bin': '' }, { 'data.bin': INIT.secretReadBytes });
    expect(texts).toEqual([expect.stringMatching(/^⚠ 1 file in .+ is too large to read for secrets in time and would be committed unread, the largest: data\.bin\. /u)]);
    expect([said.ok, readdirSync(root)]).toEqual([false, expect.not.arrayContaining(['.git'])]);
  });

  // The walk of piece 10 (2026-11-30): Esc stopped the chat turn, and the ⚠ card stayed up with no answer — the line typed
  // again joined it. Raised under its turn's stop, the stop takes it down as a no, and the next line asks anew.
  it('takes the ⚠ card down with its turn’s stop, and asks anew on the next line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-stop-'));
    writeFileSync(join(root, '.gitignore'), 'dist/\n');
    writeFileSync(join(root, '.env'), 'SECRET=live\n');
    const { bus, seen } = recording();
    const asker = createAsker(bus);
    const offer = createOffer({ asker, bus, home, stateOf: () => Promise.resolve(ok('fresh')) });
    const count = (type: string, answer?: string): number => seen.filter((e) => e.type === type && (answer === undefined || (e.type === 'question.answered' && e.answer === answer))).length;
    const turn = new AbortController();
    const first = await withinStop(turn.signal, () => offer(root));
    turn.abort();
    const said = first.ok ? await first.value.settled : first;
    const stopped = { withdrawn: count('question.answered', WITHDRAWN), open: asker.pending().length, born: existsSync(join(root, '.git')), said: said.ok };
    void offer(root);
    await vi.waitFor(() => { expect(count('question.asked')).toBe(2); });
    expect({ ...stopped, raised: count('question.asked') - 1 }).toEqual({ withdrawn: 1, open: 0, born: false, said: false, raised: 1 });
  });

  // Row 11's mechanism reaches this card too: a card up when the dial arrives at full-auto is taken (`ask.ts
  // unask`), and the offer answers as full-auto would have — the folder is made.
  it('is born when the dial reaches full-auto under an open card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-dial-'));
    const bus = createBus();
    const asker = createAsker(bus);
    const cards: Stamped[] = [];
    bus.subscribe((e) => {
      if (e.type === 'question.asked') {
        cards.push(e);
        setTimeout(() => asker.unask(), 0);
      }
    });
    const offer = createOffer({ asker, bus, home, stateOf: () => Promise.resolve(ok('fresh')) });
    const said = await settled(offer, root);
    expect(cards).toHaveLength(1);
    expect(said.ok ? said.value : '').toContain('set up without asking: you moved to full-auto');
    expect(readdirSync(root).sort()).toEqual(['.git']);
  });

  // The blocker this shortcut once was (R20 review): `takes` is counted with the proposed ignore file in
  // force, so a folder holding only a `.env`, a key and a `node_modules` also takes nothing — and being born
  // "free" threw the ignore file away and ran `git add -A` over the lot. bugs.md row 4, from the other side.
  it('asks about a folder that holds only things it would ignore, and commits none of them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-ignorable-'));
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, '.env'), 'STRIPE_KEY=sk_live_x\n');
    writeFileSync(join(root, 'deploy.pem'), 'private\n');
    writeFileSync(join(root, 'node_modules', 'x.js'), 'x\n');
    const { settle, cards } = withAnswer('not now');
    const said = await settle(root);
    expect(cards).toHaveLength(1);
    expect(said.ok).toBe(false);
    expect(readdirSync(root).sort()).not.toContain('.git');
  });

  it('refuses a folder that may never be a repo, with a sentence and no card', async () => {
    const { settle, cards } = withAnswer('set it up', { home });
    const said = await settle(home);
    expect(said.ok).toBe(false);
    expect(said.ok ? '' : said.error).toContain('your home folder');
    expect(cards).toHaveLength(0);
  });

  it('refuses a folder holding repos of its own, and raises no card for it', async () => {
    const root = fixture();
    repoInside(root, 'inner');
    const { settle, cards } = withAnswer('set it up');
    const said = await settle(root);
    expect(said.ok ? '' : said.error).toContain('repo of its own');
    expect(cards).toHaveLength(0);
  });

  // A row must not say "a card is up asking whether to make it one" where no card exists and none can: an attach
  // handler that announces one the moment it fires the offer never learns that the offer refused. `asked` is what it
  // must read instead.
  it('says whether a card actually went up, before anybody answers it', async () => {
    const { offer } = withAnswer('not now');
    const up = await offer(fixture());
    expect(up.ok && up.value.asked).toBe(true);

    // A folder that is not there cannot be inspected, so there is nothing to put on a card.
    const gone = await offer(join(tmpdir(), 'briefy-offer-missing', 'nope'));
    expect(gone.ok).toBe(false);

    // Refused outright: a sentence, and no card.
    const { offer: atHome } = withAnswer('not now', { home });
    expect((await atHome(home)).ok).toBe(false);

    // An empty folder is a card too now (row 12), so it says one is waiting.
    const empty = mkdtempSync(join(tmpdir(), 'briefy-offer-free-'));
    const born = await offer(empty);
    expect(born.ok && born.value.asked).toBe(true);
  });

  // 2026-12-04: "commit this" where no git is ran `/init`, and the card said workers were about to change files — none
  // were. Git asked for itself is asked for in its own words, in every state a folder can be in.
  it('asks for git in its own words when git itself is asked for, and names no worker or line', async () => {
    const asks = async (folder: string, state: FolderState): Promise<Extract<Stamped, { type: 'question.asked' }>> => {
      const { offer, cards } = withAnswer('not now', { state });
      await offer(folder, { why: 'git' });
      return firstCard(cards);
    };
    const [fresh, unborn, empty] = [await asks(fixture(), 'fresh'), await asks(fixture(), 'unborn'), await asks(mkdtempSync(join(tmpdir(), 'briefy-offer-')), 'fresh')];
    expect([fresh.text, unborn.text].map((t) => /^set up git in .+, so its work is saved and can be undone\?$|has no commits yet — make the first commit of what is here\?$/u.test(t))).toEqual([true, true]);
    expect(empty.consequences).toEqual({ y: 'a first commit of 0 files', n: 'nothing is written' });
    expect([fresh, unborn, empty].filter((c) => /worker|a task branches|your line|line you typed/u.test(`${c.text} ${JSON.stringify(c.consequences)}`))).toEqual([]);
  });

  it('names the front call it holds up on its card, when a call filed the line (2026-10-14)', async () => {
    const { offer, cards } = withAnswer('not now');
    await offer(fixture(), { callId: 'm4', turnId: 't1' });
    expect(firstCard(cards)).toMatchObject({ callId: 'm4', turnId: 't1' });
  });

  // A `.git` can exist and not be a repository — an old worktree teardown leaves one with no HEAD and no
  // config, and git says "not a git repository" to it. Deciding by the directory skipped `git init`.
  it('initialises a folder whose .git is a leftover git does not recognise', async () => {
    const root = fixture();
    mkdirSync(join(root, '.git', 'objects'), { recursive: true });
    mkdirSync(join(root, '.git', 'refs'), { recursive: true });
    const { settle } = withAnswer('set it up');
    const said = await settle(root);
    expect(said.ok).toBe(true);
    expect(execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()).toBe('main');
  });

  // Two clients attaching at once must not raise two cards for the same folder.
  it('raises one card however many ask', async () => {
    const root = fixture();
    const { offer, cards } = withAnswer('not now');
    await Promise.all([offer(root), offer(root), offer(root)]);
    expect(cards).toHaveLength(1);
  });

  // The probe must name each failure, never a bare `probed: false` for all of them: a person has to know whether the
  // folder was deleted under them, macOS is refusing the daemon access, the walk is large, or git has something to say.
  // Some pass on a second try.
  it('names why a probe failed, in the words that fix that failure', async () => {
    const { settle } = withAnswer('set it up');
    const gone = join(tmpdir(), `briefy-offer-never-made-${String(Date.now())}`);
    const said = await settle(gone);
    expect(said.ok).toBe(false);
    expect(said.ok ? '' : said.error).toContain('does not exist (any more)');
    expect(said.ok ? '' : said.error).toContain('pick it again');
  });

  /** A pick, on a home of its own: what `repo.attach` runs before it attaches anything (§4b). */
  const picker = (prefix: string): { readonly root: string; readonly prepare: ReturnType<typeof createPrepare> } => {
    const root = mkdtempSync(join(tmpdir(), prefix));
    const bus = createBus();
    return { root, prepare: createPrepare({ asker: createAsker(bus), bus, home: root, stateOf: folderState }) };
  };

  // R20 review, blocker: the refusal list is about folders briefy might be asked to **make** into a repo —
  // nobody's home, nobody's whole disk, nothing inside a folder that syncs. A project somebody already keeps in
  // `~/Dropbox` is none of those, and asking the list before reading the state refused to open it: a folder
  // briefy would have opened a commit ago.
  it('a repo that is already one opens wherever it is kept, and only a folder that is not one is refused', async () => {
    const { root, prepare } = picker('briefy-prepare-home-');
    const synced = join(root, 'Dropbox', 'project');
    mkdirSync(synced, { recursive: true });
    execFileSync('git', ['init', '-q', synced]);
    writeFileSync(join(synced, 'a.txt'), 'a');
    execFileSync('git', ['-C', synced, 'add', '-A']);
    execFileSync('git', ['-C', synced, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'first']);
    expect((await prepare(synced)).ok).toBe(true);
    // The same place, with no repo in it: that is what the list is for.
    const bare = join(root, 'Dropbox', 'notes');
    mkdirSync(bare, { recursive: true });
    writeFileSync(join(bare, 'a.md'), 'a');
    const refused = await prepare(bare);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.error).toContain('syncs in the background');
  });

  // Row 12 from the pick's side: an empty folder used to be born a repo the moment it was picked ("New Folder" in
  // the dialog was a repo in one step). The git question belongs to the first task line now, on every door.
  it('an empty folder joins the room as it is at the pick — the first task sets it up', async () => {
    const { root, prepare } = picker('briefy-prepare-empty-');
    const empty = join(root, 'Documents', 'brand-new');
    mkdirSync(empty, { recursive: true });
    const said = await prepare(empty);
    expect(said.ok ? said.value : '').toContain('no git yet');
    expect(said.ok ? said.value : '').toContain('the first task sets up its safety net (git)');
    expect(readdirSync(empty)).toEqual([]);
  });

  // After a `!git init` that worked, the re-attach it sets off must not say "no git yet".
  it('a git init with nothing committed is a repo with no commits, never "no git yet"', async () => {
    const { root, prepare } = picker('briefy-prepare-unborn-');
    const unborn = join(root, 'Documents', 'zappy');
    mkdirSync(unborn, { recursive: true });
    execFileSync('git', ['init', '-q', unborn]);
    const said = await prepare(unborn);
    expect(said.ok ? said.value : '').toContain('git repo, no commits yet');
    expect(said.ok ? said.value : '').toContain('your first task needs a first commit: Briefy asks before it makes one, or on full-auto makes it and says so');
    expect(said.ok ? said.value : '').not.toContain('no git yet');
  });

  // §P4: the pick is how a gone repo was reached, and the errno the pick answered with was the whole of what a
  // person read. This is the sentence the relay and the phone hear too — they have no client to say it for them.
  it('a folder that is no longer there is a sentence, not an errno', async () => {
    const { root, prepare } = picker('briefy-prepare-gone-');
    const said = await prepare(join(root, 'Desktop', 'f2'));
    expect(said.ok ? '' : said.error).toBe('f2 is gone from ~/Desktop — /repo archive f2 removes the row');
  });
});

// A birth that fails has words of its own, never `git init failed: Command failed: git init -q /Users/…` cut off at the
// path. A person who answered the card is asked once more, on a card that says what went wrong and the way out;
// nobody-asked gets one line.
describe('a birth that fails', () => {
  /** A folder git cannot write `.git` into. Mode bits mean nothing to root, so these cases skip there. */
  const readOnly = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-ro-'));
    chmodSync(root, 0o555);
    return root;
  };
  const asRead = (root: string): string => `…/${basename(dirname(root))}/${basename(root)}`;
  const isRoot = process.getuid?.() === 0;

  /** An offer whose client answers each card with the next answer in the queue, doing `before` first. */
  const answering = (answers: readonly string[], before: (card: Extract<Stamped, { type: 'question.asked' }>, n: number) => void = () => undefined) => {
    const bus = createBus();
    const asker = createAsker(bus);
    const cards: Extract<Stamped, { type: 'question.asked' }>[] = [];
    const about: (string | undefined)[] = [];
    bus.subscribe((e) => {
      if (e.type !== 'question.asked') return;
      const n = cards.push(e) - 1;
      about.push(...asker.pending().map((q) => q.repo));
      before(e, n);
      setTimeout(() => void asker.answer(e.questionId, answers[n] ?? 'not now'), 0);
    });
    return { offer: createOffer({ asker, bus, home, stateOf: () => Promise.resolve(ok('fresh')) }), cards, about };
  };

  // A failed first commit is one line with the fix — no card to try again on.
  it.skipIf(isRoot)('is one line after the card’s yes, with the reason and the way out, never in the machine’s words', async () => {
    const root = readOnly();
    const { offer, cards, about } = answering(['y']);
    const said = await settled(offer, root);
    expect([cards.map((c) => c.options), about]).toEqual([[['y', 'n']], [repoKey(root)]]);
    expect(said.ok ? '' : said.error).toBe(`${asRead(root)} could not be set up as a repo — it is not writable by you. make it writable — \`chmod u+w ${asRead(root)}\` — or pick a folder you own, then try again`);
    expect(said.ok ? '' : said.error).not.toContain('Command failed');
    chmodSync(root, 0o755);
  });

  // The review of 2026-11-29: a first commit whose `git add -A` failed — the disk full under the clips, a file git may not
  // read — was made empty, and the birth said its files were in it. It fails, in a sentence, and makes no commit.
  it.skipIf(isRoot)('fails where git cannot take the files, never with an empty first commit said to hold them', async () => {
    const root = fixture();
    const locked = join(root, 'src', 'locked.ts');
    writeFileSync(locked, 'x\n');
    chmodSync(locked, 0o000);
    const { offer, cards } = answering(['set it up', 'not now']);
    const said = await settled(offer, root);
    chmodSync(locked, 0o644);
    expect(cards.map((c) => c.options)).toEqual([['set it up', 'not now']]);
    expect(said.ok ? said.value : said.error).toContain('could not be set up as a repo');
    expect(() => execFileSync('git', ['-C', root, 'rev-parse', '--verify', '-q', 'HEAD'], { stdio: 'ignore' })).toThrow();
  });

  it.skipIf(isRoot)('is one line where nobody is asked — the reason and the way out in it, and no card', async () => {
    const root = readOnly();
    const { offer, cards } = answering([]);
    const said = await settled(offer, root, { nobody: true });
    expect(cards).toHaveLength(0);
    expect(said.ok ? '' : said.error).toContain(`it is not writable by you. make it writable — \`chmod u+w ${asRead(root)}\``);
    chmodSync(root, 0o755);
  });
});

// Briefy sets up the safety net itself, with no card on every dial, for a line asking for work in a
// folder git has never seen on a disk inside this machine. Everything else keeps today's card, or is refused in words.
describe('Briefy’s own setup for a line', () => {
  /** An offer on a disk of `kind`, its cards answered no, and what it raised. */
  const on = (kind: 'local' | 'network' | 'ask', o: { readonly state?: FolderState; readonly undone?: boolean } = {}) => {
    const r = withAnswer('n', { state: o.state ?? 'fresh' });
    const offer = createOffer({ asker: r.asker, bus: createBus(), home, stateOf: () => Promise.resolve(ok(o.state ?? 'fresh')), disk: () => Promise.resolve(kind), undoneIn: () => o.undone === true });
    return { ...r, file: (root: string) => settled((f) => offer(f, { words: ['add a README'], line: 'r1:t1' }), root) };
  };

  it('sets up a plain local folder with no card for a line, and says so', async () => {
    const root = plainFolder();
    const { file, cards } = on('local');
    const said = await file(root);
    expect([cards.length, said.ok && said.value.includes('is a repo now — 3 files in the first commit')]).toEqual([0, true]);
    expect(gitLog(root)).toContain('a.txt');
  });

  it('refuses a network share in words and writes nothing; FAT, a repo you made, and a net taken back keep the card', async () => {
    const network = plainFolder();
    expect(errorOf(await on('network').file(network))).toContain('is on a network share');
    expect(existsSync(join(network, '.git'))).toBe(false);
    for (const [kind, o] of [['ask', {}], ['local', { state: 'unborn' }], ['local', { undone: true }]] as const) {
      const r = on(kind, o);
      await r.file(plainFolder());
      expect(r.cards, `${kind} ${JSON.stringify(o)}`).toHaveLength(1);
    }
  });

  // The review of 2026-11-30: where nobody is asked, a `git init` the person ran themselves was still put on the line, and
  // `^Z` on it removed their own `.git`. Only a `.git` Briefy made goes with the line.
  it('puts on the line only a safety net Briefy ran git init for, never one the person made', async () => {
    const births = async (state: FolderState): Promise<readonly boolean[]> => {
      const root = plainFolder();
      if (state === 'unborn') execFileSync('git', ['init', '-q', root]);
      const r = withAnswer('n', { state });
      await settled((f) => r.offer(f, { nobody: true, words: ['add a README'], line: 'r1:t1' }), root);
      return r.seen.flatMap((e) => (e.type === 'repo.initialised' ? [e.setup !== undefined] : []));
    };
    expect([await births('fresh'), await births('unborn')]).toEqual([[true], [false]]);
  });
});

// The front's own `git init` must not raise the same card just after the person declined its delegate: they would be
// asked twice for one line, the second time by the thing they had just answered.
describe('a no holds for the turn it was said in', () => {
  it('answers the model with the decline, not a second card, until the turn changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-held-'));
    const { offer, cards } = withAnswer('n');
    let turn = 't1';
    const held = heldOffer(offer, () => turn);
    expect(errorOf(await settled(held, root))).toBe(OFF);
    expect(cards).toHaveLength(1);
    // The same turn asks again: the decline, and no card.
    const again = await held(root);
    expect(again.ok ? again.value.asked : true).toBe(false);
    expect(errorOf(await settled(held, root))).toBe(ANSWERED_THIS_TURN);
    expect(cards).toHaveLength(1);
    // The person's own door is not held: `/init` on the offer itself asks whenever they want.
    expect(errorOf(await settled(offer, root))).toBe(OFF);
    expect(cards).toHaveLength(2);
    // A new turn is a new question.
    turn = 't2';
    expect(errorOf(await settled(held, root))).toBe(OFF);
    expect(cards).toHaveLength(3);
  });

  it('names the call it holds up on its card, so the call reads as waiting on you', async () => {
    const root = mkdtempSync(join(tmpdir(), 'briefy-offer-call-'));
    const { offer, cards } = withAnswer('n');
    const held = heldOffer(offer, () => 't1');
    expect(errorOf(await settled((folder) => held(folder, { callId: 'm2' }), root))).toBe(OFF);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ type: 'question.asked', callId: 'm2' });
  });
});

// A terminal starts in home; work asked for there, or in Downloads or on a disk, must not be refused with no way on.
// Setup steps have no card on every dial, manual and plan included. Where no project lives, work asked for makes its
// project, in Briefy, named as the chat said; only a drop over 2 GB asks once.
describe('work asked for where no project lives', () => {
  const LINE = 'make a reel for our spring sale @~/Downloads/a.mov';
  /** A home with a clip in its Downloads: the folder places are this home's, never the machine's. */
  const place = (): string => {
    const at = mkdtempSync(join(tmpdir(), 'briefy-new-project-'));
    mkdirSync(join(at, 'Downloads'));
    writeFileSync(join(at, 'Downloads', 'a.mov'), 'clip a');
    return at;
  };
  const asked = (offer: ReturnType<typeof withAnswer>['offer'], folder: string, words: readonly string[] = [LINE], name = 'Spring Sale'): Promise<Result<string, string>> => settled((f) => offer(f, { words, name, atMachine: true }), folder);
  /** A home of its own (`place`), and an offer there whose cards are answered `answer`. */
  const homeAnswering = (answer: string | readonly string[] | null) => {
    const at = place();
    return { at, ...withAnswer(answer, { home: at }) };
  };
  const MADE = 'Made the folder Spring Sale in Briefy and copied your 1 file (1 KB) into its Files folder. Your originals stay where they are. ^Z there takes it all back.';

  it('makes the folder with no card, copies the files in and sets up its safety net', async () => {
    const { at, offer, cards, seen } = homeAnswering('n');
    expect(orError(await asked(offer, at))).toBe(MADE);
    expect(cards).toHaveLength(0);
    const project = join(at, 'Briefy', 'Spring Sale');
    expect([readFileSync(join(project, 'Files', 'a.mov'), 'utf8'), readFileSync(join(at, 'Downloads', 'a.mov'), 'utf8')]).toEqual(['clip a', 'clip a']);
    expect(gitLog(project)).toContain('Files/a.mov');
    // The event names no home path: where it is in Finder's words, the line with the copy's place in it, and what `^Z`
    // there takes back — on the project's own stream, where `^Z` there reads it.
    expect(seen.flatMap((e) => (e.type === 'repo.initialised' ? [{ folder: e.folder, repo: e.repo, files: e.files, made: { ...e.made, ignore: undefined } }] : []))).toEqual([{ folder: repoKey(project), repo: repoKey(project), files: 1, made: { place: 'Briefy › Spring Sale', line: 'make a reel for our spring sale @Files/a.mov', asked: hashOf(LINE), copies: [{ at: 'Files/a.mov', source: join(at, 'Downloads', 'a.mov'), bytes: 6 }] } }]);
  });

  // At full-auto as on any dial the project is made outside the turn: made inside it, a stop in the middle left half a
  // project nobody heard of (the read of the drop build's third round).
  it('makes the project outside the turn that asked, where a stop of that turn cannot cut it', async () => {
    const at = place();
    let during: AbortSignal | undefined | null = null;
    const { offer } = withAnswer(null, { home: at, carry: () => { during = cancellationSignal(); return Promise.resolve(); } });
    const made = await createCancellation().enter(() => asked(offer, at));
    expect([orError(made), during]).toEqual([MADE, undefined]);
  });

  it('makes two lines sent at once their own projects, never one over the other', async () => {
    const { at, offer, cards } = homeAnswering('n');
    writeFileSync(join(at, 'Downloads', 'q3.xlsx'), 'sheet');
    const both = await Promise.all([asked(offer, at), asked(offer, at, ['tidy my budget @~/Downloads/q3.xlsx'], 'Budget')]);
    expect([cards.length, both.map((r) => orError(r).split(' and copied')[0])]).toEqual([0, ['Made the folder Spring Sale in Briefy', 'Made the folder Budget in Briefy']]);
    await asked(offer, at);
    expect(readdirSync(join(at, 'Briefy')).sort()).toEqual(['Budget', 'Spring Sale', 'Spring Sale 2']);
  });

  // Over 2 GB asks once, in the turn, naming the size and what it takes of the disk.
  it('asks once for a drop over 2 GB, and its no makes nothing', async () => {
    const at = place();
    truncateSync(join(at, 'Downloads', 'a.mov'), Math.round(2.1 * 1024 ** 3));
    const { offer, cards } = withAnswer('not now', { home: at });
    expect(orError(await asked(offer, at))).toContain('nothing was copied and no project was made');
    expect([cards.length, firstCard(cards).text.startsWith('This file is 2.1 GB. Copying it, keeping it in the project’s safety net (git) and the task’s own copy take about'), existsSync(join(at, 'Briefy'))]).toEqual([1, true, false]);
  });

  it('puts every project in Briefy, each dropped file in its Files folder', async () => {
    const at = place();
    writeFileSync(join(at, 'Downloads', 'q3.xlsx'), 'sheet');
    const { offer, cards } = withAnswer('n', { home: at });
    const made = await settled((f) => offer(f, { nobody: true, words: ['tidy my budget @~/Downloads/q3.xlsx'], name: 'Budget', atMachine: true }), join(at, 'Downloads'));
    expect([cards.length, orError(made)]).toEqual([0, 'Made the folder Budget in Briefy and copied your 1 file (1 KB) into its Files folder. Your originals stay where they are. ^Z there takes it all back.']);
    expect(readFileSync(join(at, 'Briefy', 'Budget', 'Files', 'q3.xlsx'), 'utf8')).toBe('sheet');
  });

  // No guess at the kind of work: a clip and a film asked for go where any project goes, named as the chat named it.
  it('puts a film in Briefy too, its clip in Files, under the name the chat gave — never in Movies or Footage', async () => {
    const at = place();
    writeFileSync(join(at, 'Downloads', 'wedding.mp4'), 'clip a');
    const { offer } = withAnswer('n', { home: at });
    const made = await settled((f) => offer(f, { anew: true, name: 'Wedding film', words: ['cut a wedding film from @~/Downloads/wedding.mp4'], atMachine: true }), at);
    expect(orError(made)).toBe('Made the folder Wedding film in Briefy and copied your 1 file (1 KB) into its Files folder. Your originals stay where they are. ^Z there takes it all back.');
    expect([readFileSync(join(at, 'Briefy', 'Wedding film', 'Files', 'wedding.mp4'), 'utf8'), existsSync(join(at, 'Movies')), existsSync(join(at, 'Briefy', 'Wedding film', 'Footage'))]).toEqual(['clip a', false, false]);
  });

  it('copies no login or key into a project, and makes nothing for one', async () => {
    const at = place();
    writeFileSync(join(at, 'Downloads', 'service-account.json'), '{"private_key": "live"}');
    const { offer, cards } = withAnswer('n', { home: at });
    expect(orError(await asked(offer, at, ['deploy the function with @~/Downloads/service-account.json']))).toBe(secretLine(['service-account.json']));
    expect(cards).toHaveLength(0);
    expect(existsSync(join(at, 'Briefy'))).toBe(false);
  });

  // A crash's log under the generated `*.log`, and a line from the phone, which is made and filed as any line is.
  // A project the chat gave no name is named by the day.
  it('keeps every dropped file in the first commit, for a phone’s line as for any, and names a project given no name by the day', async () => {
    const at = place();
    writeFileSync(join(at, 'Downloads', 'app.log'), 'the crash');
    const { offer } = withAnswer('n', { home: at });
    expect(orError(await settled((f) => offer(f, { words: ['find the crash in @~/Downloads/app.log'], from: 'your phone' }), at))).toMatch(/^Made the folder Project \d{4}-\d{2}-\d{2} in Briefy /u);
    const [made = ''] = readdirSync(join(at, 'Briefy'));
    expect(gitLog(join(at, 'Briefy', made))).toContain('Files/app.log');
  });

  // The review and the live walk of 2026-11-29: the new project opened at the dial's default, and the chat chosen on the
  // welcome card was not there. The project keeps the typed folder's settings, before the line is filed there.
  it('keeps the settings of the folder the line was typed in for the project, before the line is filed there', async () => {
    const at = place();
    const from = repoKey(at);
    const config = liveConfig({ ...DEFAULT_CONFIG, dials: { [from]: 'full-auto' }, dialsHere: { [from]: 'full-auto' }, fullAuto: [from], roles: { [from]: { front: 'codex:x-model' } } }, () => Promise.resolve());
    const births: number[] = [];
    const { offer, seen } = withAnswer(null, { home: at, carry: (typed, made, by) => { births.push(seen.filter((e) => e.type === 'repo.initialised').length); return config.save(carriedFrom(typed, made, by)); } });
    expect(orError(await asked(offer, at))).toBe(MADE);
    const to = repoKey(join(at, 'Briefy', 'Spring Sale'));
    expect([births, config.config().dials[to], config.config().fullAuto.includes(to), config.config().roles[to]]).toEqual([[0], 'full-auto', true, { front: 'codex:x-model' }]);
    expect(config.config().dialsHere[to]).toBe('');
    expect((await settled((f) => offer(f, { words: ['make another'], name: 'Autumn Sale', own: true, atMachine: true }), at)).ok).toBe(true);
    expect(config.config().dialsHere[repoKey(join(at, 'Briefy', 'Autumn Sale'))]).toBe('full-auto');
  });

  it.each([{ from: 'your phone' }, {}])('starts a project on the default dial and models for a line not known to be typed at this machine (%j), and says so', async (sender) => {
    const at = place(), from = repoKey(at), kept = { dials: { [from]: 'full-auto' as const }, fullAuto: [from], roles: { [from]: { front: 'codex:x-model' } }, pins: { [from]: 'codex' } };
    const config = liveConfig({ ...DEFAULT_CONFIG, ...kept }, () => Promise.resolve());
    const typedIn: string[] = [];
    const { offer } = withAnswer(null, { home: at, carry: (typed, made, by) => { typedIn.push(typed); return config.save(carriedFrom(typed, made, by)); } });
    const said = orError(await settled((f) => offer(f, { words: [LINE], name: 'Spring Sale', ...sender }), at));
    expect(said).toBe(MADE.replace('^Z', 'It starts on the default dial and models, as the line was not typed at this machine. ^Z'));
    expect(config.config()).toMatchObject(kept);
    expect(Object.keys(config.config().dials)).toEqual([from]);
    // The folder is still told: a sandbox it is set to goes with every project (`core/own-work.ts carrySandbox`).
    expect(typedIn).toEqual([from]);
  });

  // The review of 2026-11-29: a made project whose first commit failed for good left its folder, the copies and a `.git`
  // holding them, said "nothing has been changed" and named it by a home path, and the next line made `Spring Sale 2`.
  it('takes back a project whose first commit fails for good, said in Finder’s words, and its name is free again', async () => {
    // Every `git init` takes this template, the probe's own among them, which writes into its `info/exclude` as git's does.
    const template = mkdtempSync(join(tmpdir(), 'briefy-refusing-'));
    for (const dir of ['hooks', 'info']) mkdirSync(join(template, dir));
    writeFileSync(join(template, 'info', 'exclude'), '');
    writeFileSync(join(template, 'hooks', 'pre-commit'), '#!/bin/sh\necho "a hook refuses this commit" >&2\nexit 1\n', { mode: 0o755 });
    vi.stubEnv('GIT_TEMPLATE_DIR', template);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { at, offer, cards } = homeAnswering(null);
    const back = 'Briefy › Spring Sale could not be set up as a repo — a hook refuses this commit. fix that, then try again — nothing was kept: Briefy took back the folder it made and all it put there, and your originals stay where they are';
    expect(orError(await asked(offer, at))).toBe(back);
    expect([cards.length, readdirSync(join(at, 'Briefy')), readFileSync(join(at, 'Downloads', 'a.mov'), 'utf8')]).toEqual([0, [], 'clip a']);
    vi.unstubAllEnvs();
    expect(orError(await asked(offer, at))).toBe(MADE);
  });

  // One project per line. Every call of one line — side by side, or a round later — is told the one
  // folder, and files there; another line makes its own.
  it('tells every call of one line the one project, a later round too, and makes another line its own', async () => {
    const at = place();
    const told: string[] = [];
    const births: { seen: readonly Stamped[] } = { seen: [] };
    const lineMade = (key: string): Promise<Result<string | null, string>> => Promise.resolve(ok(births.seen.flatMap((e) => (e.type === 'repo.initialised' && e.made?.key === key ? [e.folder] : []))[0] ?? null));
    const { offer, seen } = withAnswer(null, { home: at, lineMade });
    births.seen = seen;
    const call = (line: string): Promise<Result<string, string>> => settled((f) => offer(f, { nobody: true, words: [LINE], name: 'Spring Sale', line, made: (m) => { told.push(m.folder); } }), at);
    await Promise.all([call('r1:t1'), call('r1:t1')]);
    await call('r1:t1');
    await call('r1:t2');
    expect([new Set(told.slice(0, 3)).size, told.length, readdirSync(join(at, 'Briefy')).sort()]).toEqual([1, 4, ['Spring Sale', 'Spring Sale 2']]);
  });

  // The review of 2026-11-30: a line's project taken back — given back after a stop, or with the line by `^Z` — was still
  // the line's, and its next call filed into a folder that was gone.
  it('never takes a later call of a line to a project taken back', async () => {
    const at = place();
    const kept = mkdtempSync(join(at, 'kept-'));
    const birth = (folder: string, key: string, seq: number): Stamped => ({ type: 'repo.initialised', folder, files: 1, ignored: false, how: 'card', made: { place: basename(folder), line: LINE, asked: 'h', key }, seq, at: seq });
    // Each line is read by its key, however many births came after it: more than any newest-so-many read keeps.
    const undoneAt = (line: string, seq: number): Stamped => ({ type: 'line.undone', line, tasks: [], seq, at: seq });
    const later = Array.from({ length: BIRTHS_AFTER }, (_, i) => birth(join(at, `later ${String(i)}`), `r2:t${String(i)}`, i + 5));
    const store = seedStore([]);
    for (const e of [birth(kept, 'r1:t1', 1), birth(join(at, 'given back'), 'r1:t2', 2), birth(kept, 'r1:t3', 3), undoneAt('r1:t3', 4), ...later]) store.appendEvent(e);
    expect(await Promise.all(['r1:t1', 'r1:t2', 'r1:t3'].map((line) => lineMade(store, line)))).toEqual([ok(kept), ok(null), ok(null)]);
    expect(['r1:t1', 'r1:t3'].map((line) => lineUndone(store, line))).toEqual([ok(false), ok(true)]);
    store.close();
  });

  it('says a line it could not read, never taken for a line with no project or not taken back', async () => {
    const unread = { recent: () => err(new Error('disk I/O error')) };
    expect([await lineMade(unread, 'r1:t1'), takenBack(unread, 'r1:t1')]).toEqual([err('disk I/O error'), 'nothing was filed: whether the person took this line back could not be read (disk I/O error). Say so; do not call delegate again for this line now']);
  });
});
