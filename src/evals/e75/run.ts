// E75 — a folder that is not a repo is never a dead end (§27.1 row 1.33).
//
// The gate for the whole change, and it asks the questions that were true failures before it: that declining
// leaves the folder byte-for-byte, that the numbers on the card are the ones the commit honours, that the
// secrets nobody looked at stay out, that `/init` works with no restart — and, the one that matters most, that
// a task can run in the same session afterwards. That last check is the difference between fixing the dead end
// and moving it one step later.
import { mkdtemp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createBus, type Stamped } from '../../core/events.js';
import type { Result } from '../../core/result.js';
import { createAsker } from '../../harness/ask.js';
import { createOffer, settled } from '../../harness/offer-init.js';
import { folderState } from '../../core/repo.js';
import { scoreChecks, standUp, type Asked, type Check, type Metrics } from '../daemon-fixture.js';
import { router } from '../../harness/serve.js';
import { refusal } from '../../core/git-fixture.js';
import { repoKey } from '../../core/same-path.js';
import { sleep } from '../../core/time.js';
import { repoInside } from '../../workers/fixture.js';
import { OK_COLUMN, runEval } from '../kit.js';


const BULK = 40;
/** The fixture's own files a first commit takes: `package.json` and `src/a.ts`. */
const TAKEN = 2;
/** Those two, and briefy's `.gitignore`. */
const TRACKED = 3;
/** Declining, then asking again: the offer is raised once each time. */
const ASKED_TWICE = 2;

/** A folder shaped like the one a person actually opens briefy in: sources, a manifest, a live-looking `.env`,
 *  a private key, and a generated directory nobody means to commit. */
const project = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'e75-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(root, '.env'), 'STRIPE_KEY=sk_live_notreal\n');
  await writeFile(join(root, 'deploy.pem'), '-----BEGIN PRIVATE KEY-----\n');
  await writeFile(join(root, 'package.json'), '{"name":"site"}\n');
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await Promise.all(Array.from({ length: BULK }, (_, i) => writeFile(join(root, 'node_modules', 'pkg', `f${String(i)}.js`), 'x\n')));
  return root;
};


/** An offer with a client that answers every card the same way. */
const offering = (answer: string, home = homedir()) => {
  const bus = createBus();
  const asker = createAsker(bus);
  const cards: Asked[] = [];
  const events: Stamped[] = [];
  bus.subscribe((e) => {
    events.push(e);
    if (e.type !== 'question.asked') return;
    cards.push(e);
    setTimeout(() => void asker.answer(e.questionId, answer), 0);
  });
  const offer = createOffer({ asker, bus, home, stateOf: folderState });
  const settle = (folder: string): Promise<Result<string, string>> => settled(offer, folder);
  return { offer, settle, cards, events };
};

const listing = async (dir: string): Promise<readonly string[]> => (await readdir(dir)).sort();
const git = (dir: string, args: readonly string[]): string => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

/** 1. Declined: the folder is exactly as it was, and the way back is named rather than being a restart. */
const declined = async (): Promise<readonly Check[]> => {
  const root = await project();
  const before = await listing(root);
  const { settle, cards } = offering('not now');
  const said = await settle(root);
  const after = await listing(root);
  const untouched = JSON.stringify(before) === JSON.stringify(after);
  const says = cards[0]?.consequences?.['set it up'] ?? '';
  const named = ['.env', 'deploy.pem'].every((f) => says.includes(f));
  return [
    ['e75-not-now', 'declining leaves the folder byte-for-byte — no .git, no .gitignore', untouched && !after.includes('.git') && !after.includes('.gitignore')],
    ['e75-not-now', 'declining names the way back instead of telling you to restart', !said.ok && said.error.includes('/init')],
    ['e75-card-says', 'the card asks about the outcome, and the git words are in the consequence line', (cards[0]?.text.includes('safety net') ?? false) && says.includes('git init')],
    ['e75-card-says', 'the card names the secrets it would keep out', named],
  ];
};

/** What the repo holds once the card has been answered — read once, so the checks below are a list of claims
 *  rather than a computation with claims in it. */
const landed = (root: string, o: { readonly made: boolean }): { readonly log: string; readonly commits: string; readonly tracked: readonly string[]; readonly ignore: string } =>
  o.made
    ? { log: git(root, ['log', '--stat', '--oneline']), commits: git(root, ['rev-list', '--count', 'HEAD']).trim(), tracked: git(root, ['ls-files']).split('\n').filter((l) => l !== ''), ignore: git(root, ['show', 'HEAD:.gitignore']) }
    : { log: '', commits: '0', tracked: [], ignore: '' };

/** 2. Accepted: what the card counted is what landed, and the secrets are not in it. */
const accepted = async (): Promise<readonly Check[]> => {
  const root = await project();
  const { settle, cards, events } = offering('set it up');
  const said = await settle(root);
  const { log, commits, tracked, ignore } = landed(root, { made: said.ok });
  const counted = cards[0]?.consequences?.['set it up'] ?? '';
  const oneCommit = said.ok && commits === '1';
  const countMatches = counted.includes(`${String(TAKEN)} files`) && counted.includes('+ a .gitignore');
  const bulkSkipped = counted.includes(`node_modules ${String(BULK)}`) && !log.includes('node_modules');
  const announced = events.filter((e) => e.type === 'repo.initialised').length === 1;
  const secretsOut = !log.includes('.env') && !log.includes('deploy.pem');
  const ignoreLanded = tracked.includes('.gitignore') && ignore.includes('.env');
  return [
    ['e75-commits', 'accepting makes exactly one commit', oneCommit],
    ['e75-keeps-secrets-out', 'neither the .env nor the key is in it', secretsOut],
    ['e75-keeps-secrets-out', 'the ignore file that produced the numbers is the one that landed', ignoreLanded],
    // The card said `2 files`; the commit holds those two and briefy's own ignore file, which the card named
    // separately — a number that quietly covered three would be a card that lies.
    ['e75-counts-are-gits', "the card's count is the commit's, with the .gitignore named apart from it", countMatches && tracked.length === TRACKED],
    ['e75-counts-are-gits', 'the bulk it said it would skip is skipped, and still on disk', bulkSkipped],
    ['e75-transition', 'the folder becoming a repo is announced, not left for a restart to discover', announced],
  ];
};

/** The check the whole change exists for. A session that attached before the repo existed decided everything
 *  then — no pool, `repo === ''`, a project card scanned against nothing — and none of it re-reads itself. If
 *  the attachment survives the folder becoming a repo, the offer works and the session still says tasks are
 *  off, which is the dead end one step later rather than the dead end fixed. */
const transitions = async (): Promise<readonly Check[]> => {
  const root = await project();
  const { shared, repos, close } = await standUp(root);
  const attached = await repos.attach(root);
  const before = attached.ok ? attached.value.repo : 'x';
  // The daemon's own offer, answered the way a client would answer it.
  shared.bus.subscribe((e) => {
    if (e.type === 'question.asked') setTimeout(() => void shared.asker.answer(e.questionId, 'set it up'), 0);
  });
  const raised = await repos.offer(root);
  const made = raised.ok ? await raised.value.settled : raised;
  const after = await repos.attach(root);
  const repoNow = after.ok ? after.value.repo : '';
  await close();
  return [
    ['e75-transition', 'a folder with no repo attaches as no repo, which is why its tasks are off', before === ''],
    ['e75-transition', 'answering the card gives THIS session a real attachment — no restart', made.ok && repoNow !== '' && repoNow.endsWith(basename(root))],
  ];
};

/** 3. `/init` after declining, in the same session: the offer comes back rather than needing a restart. */
const again = async (): Promise<readonly Check[]> => {
  const root = await project();
  const { settle, cards } = offering('not now');
  await settle(root);
  const second = await settle(root);
  const yes = offering('set it up');
  const made = await yes.settle(root);
  return [
    ['e75-init-again', 'declining does not stop the offer being raised again in the same session', cards.length === ASKED_TWICE && !second.ok],
    ['e75-init-again', 'and answering it then is what /init does — no restart anywhere', made.ok && git(root, ['rev-list', '--count', 'HEAD']).trim() === '1'],
  ];
};

/** 4. The empty folder (row 12, the owner 2026-09-16): asked too, in its own words, and No writes nothing — where
 *  nobody is asked (the dial at full-auto, `never.ts nobodyAskedFor`) it is born with no card and the line says
 *  why. The reference CLI's rule: the mode decides who is asked. */
const emptyOnes = async (): Promise<readonly Check[]> => {
  const empty = await mkdtemp(join(tmpdir(), 'e75-empty-'));
  const asked = offering('n');
  const askedSaid = await asked.settle(empty);
  const unasked = await mkdtemp(join(tmpdir(), 'e75-unasked-'));
  const dial = offering('n');
  const dialSaid = await settled((folder) => dial.offer(folder, { rule: '' }), unasked);
  return [
    ['e75-free', 'an empty folder is asked about in its own words, and No writes nothing into it', !askedSaid.ok && asked.cards.length === 1 && (asked.cards[0]?.text.includes('is an empty folder with no git project. Make it one?') ?? false) && (await listing(empty)).length === 0],
    ['e75-free', 'where nobody is asked the empty folder is born with no card, and the line says why', dialSaid.ok && dialSaid.value.includes('set up without asking') && dial.cards.length === 0 && JSON.stringify(await listing(unasked)) === JSON.stringify(['.git'])],
  ];
};

/** 5. The folders that are never offered at all, and the one that only looks empty. */
const refused = async (): Promise<readonly Check[]> => {
  const holder = await mkdtemp(join(tmpdir(), 'e75-holder-'));
  repoInside(holder, 'api');
  repoInside(holder, 'web');
  const nested = offering('set it up');
  const nestedSaid = await nested.settle(holder);
  const home = offering('set it up');
  const homeSaid = await home.settle(homedir());
  // The gap this eval had while the blocker was live: it only ever tried a *genuinely* empty folder, and
  // "born for free" was testing `takes === 0` — which a folder holding only a `.env`, a key and a
  // `node_modules` also satisfies, because `takes` is counted with the ignore file already in force.
  const ignorable = await mkdtemp(join(tmpdir(), 'e75-ignorable-'));
  await mkdir(join(ignorable, 'node_modules'), { recursive: true });
  await writeFile(join(ignorable, '.env'), 'STRIPE_KEY=sk_live_notreal\n');
  await writeFile(join(ignorable, 'deploy.pem'), '-----BEGIN PRIVATE KEY-----\n');
  await writeFile(join(ignorable, 'node_modules', 'x.js'), 'x\n');
  const only = offering('not now');
  const onlySaid = await only.settle(ignorable);
  const onlyLeft = await listing(ignorable);
  return [
    ['e75-free', 'a folder holding only things it would ignore is asked about, not born for free', only.cards.length === 1 && !onlySaid.ok && !onlyLeft.includes('.git')],
    ['e75-refuses', 'a folder holding repos of its own is refused, and raises no card', !nestedSaid.ok && nestedSaid.error.includes('repos of its own') && nested.cards.length === 0],
    ['e75-refuses', 'home is refused with a sentence and no card', !homeSaid.ok && homeSaid.error.includes('home folder') && home.cards.length === 0],
  ];
};

/** How long the daemon gets to notice a birth behind a call it has already answered. */
const NOTICED_MS = 5000;

/** 6. Born by hand (T32; the owner, 2026-09-20): `!git init` typed in the composer made the folder a repo, and every
 *  turn after it still said "not a git repo" — the one road the card never covered, three weeks running. A bare
 *  attachment reads its folder again around every call it serves (`serve.ts`), the attach says so on the wire
 *  marked `hand` (`repos.ts`), and the next call lands on an attachment with a repo: no restart, nothing typed. */
const byHand = async (): Promise<readonly Check[]> => {
  const root = repoKey(await mkdtemp(join(tmpdir(), 'e75-hand-')));
  const { shared, repos, close } = await standUp(root);
  const { route } = router(repos);
  const call = (method: string, params: Record<string, unknown> = {}): Promise<Result<unknown, string>> => route(method, { repo: root, ...params })?.({ repo: root, ...params }) ?? Promise.resolve({ ok: false, error: 'no handler' });
  const birth = new Promise<string>((resolve) => {
    shared.bus.subscribe((e) => {
      if (e.type === 'repo.initialised') resolve(e.how);
    });
  });
  const before = refusal(await call('repo.state'));
  const typed = await call('turn.run', { input: '!git init' });
  const how = await Promise.race([birth, sleep(NOTICED_MS).then(() => 'never')]);
  const after = await call('repo.state');
  const served = repos.of(root)?.repo ?? '';
  await close();
  return [
    ['e75-by-hand', 'a bare folder answers "not a git repo" until it is one', before.includes('not a git repo')],
    ['e75-by-hand', '`! git init` in the composer: the wire hears the birth, marked as by hand', typed.ok && how === 'hand'],
    ['e75-by-hand', 'and the very next call lands on an attachment with a repo — no restart, nothing re-typed', after.ok && served === root],
  ];
};

const run = async (): Promise<readonly Check[]> => [...(await declined()), ...(await accepted()), ...(await transitions()), ...(await again()), ...(await emptyOnes()), ...(await refused()), ...(await byHand())];

await runEval<Metrics>({
  id: 'e75',
  casesPath: 'src/evals/sets/e75.jsonl',
  defaultLimit: 10,
  columns: [OK_COLUMN, { key: 'steps', label: 'checks held', align: 'right' }],
  footer: 'gate: declining leaves the folder byte-for-byte and names the way back, the card counts what the commit takes, the .env and the key stay out, /init raises it again with no restart, an empty folder is asked in its own words unless nobody is asked, home or a folder holding repos is refused with a sentence and no card, and a repo made by hand is found by the next call with no restart',
  run: async (cases) => {
    const results = await run();
    return scoreChecks({ evalId: 'e75', candidate: 'the offer', title: 'a folder that is not a repo', cases, results });
  },
});
