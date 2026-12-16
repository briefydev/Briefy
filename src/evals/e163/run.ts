// User flow: first run — a fresh install's welcome card, its dry run merged, and home with nothing spent.
// E163 — the first run's dry run (task row 54), through the real client on a real daemon over a real socket, the
// first run wired the way `daemon.ts` wires it (`first-run.ts`). A fresh install in a repo of the person's own:
// the welcome card says what is ready → ⏎ → the dry run's repo, every caption in order off the real events → the
// sandbox refuses for real → `d` opens its review → `m`, `m` merges → the last caption is the last line → one Esc goes
// home with the dry run's row gone → nothing was spent, the person's repo is untouched, the card never comes back.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { Size } from '../../core/cell.js';
import type { Stamped } from '../../core/events.js';
import { tourOffered } from '../../core/rpc.js';
import { PROBE } from '../../workers/dry-run.js';
import { commitAll } from '../../workers/fixture.js';
import { standListening } from '../daemon-fixture.js';
import { KEY, screen, type, until } from '../shared/first-run-stand.js';
import { clientOn, runJourney, type Note as JourneyNote, type Steps, type Wired } from '../journey.js';
import { NO_AUTH } from '../kit.js';

const STEPS = ['card', 'captions', 'sandbox', 'diff', 'merge', 'home', 'spent', 'untouched', 'once'] as const;
type Step = (typeof STEPS)[number];

/** The stages the captions number (`harness/dry-run.ts`): the sandbox's, the cue to take it, and the merge. */
const SANDBOX = 3;
const READY = 6;
const MERGED = 7;
/** A dry run's whole length, and some: its worker paces itself to be watched (`workers/dry-run.ts`). */
const RUN_MS = 45_000;

type Run = Wired & { readonly repo: string; readonly head: string; readonly call: (method: string) => Promise<unknown>; readonly close: () => Promise<void> };
type Note = JourneyNote<Step>;

/** A repo of the person's own, with a check of its own — what the card names — and one commit. */
const ownRepo = async (): Promise<{ readonly repo: string; readonly head: string }> => {
  const repo = await mkdtemp(join(tmpdir(), 'e163-own-'));
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  await writeFile(join(repo, 'package.json'), '{ "name": "own", "scripts": { "test": "echo ok" } }\n');
  commitAll(repo, 'init');
  return { repo, head: execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() };
};

const stand = async (size: Size): Promise<Run> => {
  const own = await ownRepo();
  const { stood, socket } = await standListening(own.repo, { workers: 'cold', auth: NO_AUTH }, 'b163-', { firstRunHome: await mkdtemp(join(tmpdir(), 'e163-home-')) });
  // A fresh install reviews every change (the config's default); the stand turned it off for the evals that are not about it.
  await stood.repos.all()[0]?.tasks.setReviewMode('on');
  const wired = await clientOn(socket.path, own.repo, size);
  const call = async (method: string): Promise<unknown> => {
    const r = await wired.wire.call(method);
    return r.ok ? r.value : null;
  };
  return { ...wired, ...own, call, close: async () => {
    wired.app.quit();
    wired.wire.close();
    await socket.close();
    await stood.close();
  } };
};

const steps = (st: Run): readonly Extract<Stamped, { type: 'tour.step' }>[] => st.heard.filter((e): e is Extract<Stamped, { type: 'tour.step' }> => e.type === 'tour.step' && e.of > 0);
const has = (st: Run, text: string): boolean => screen(st).replace(/\s+/gu, ' ').includes(text);
/** The sidebar's rows: the first columns of the frame, where the repos are listed. */
const SIDEBAR_COLS = 24;
const sidebar = (st: Run): string => st.app.frame().map((row) => row.slice(0, SIDEBAR_COLS)).join('\n');

const card = async (st: Run, note: Note): Promise<boolean> => {
  const shown = await until(st, () => has(st, 'watch a one-minute dry run first') && has(st, 'ready:'));
  note('card', 'the welcome card says what is ready and offers the dry run on ⏎', shown);
  return shown;
};

const captions = async (st: Run, note: Note): Promise<boolean> => {
  await type(st, KEY.enter);
  const ready = await until(st, () => steps(st).some((s) => s.n === READY) && has(st, 'ready to take'), RUN_MS);
  note('captions', `captions 1-6 arrive in order, the sixth on screen (${steps(st).map((s) => String(s.n)).join(' ')})`, ready && steps(st).map((s) => s.n).join() === '1,2,3,4,5,6');
  return ready;
};

const sandbox = (st: Run, note: Note): Promise<boolean> => {
  const said = steps(st).find((s) => s.n === SANDBOX);
  const held = said !== undefined && !said.fail && said.text.includes('refused') && !existsSync(PROBE);
  note('sandbox', `the sandbox refused the write outside the folder, and nothing reached the home (${said?.text ?? 'no caption'})`, held);
  return Promise.resolve(held);
};

/** **`d` on the finished dry run opens its review** (`ui/offer.ts diffOf`, 2026-12-10: the narrow diff pane cut lines):
 *  the full-screen review, both files of the change listed — slug.sh open with its hunk and what the reviewer said, the
 *  tester's tests/trim.sh under it — and `m` merging from there. At 80x24 as at 120x40, both are on the one screen. */
const diff = async (st: Run, note: Note): Promise<boolean> => {
  await type(st, 'd');
  const shown = await until(st, () => has(st, 'review #') && has(st, 'slug.sh') && has(st, 'tests/trim.sh'));
  note('diff', '`d` opens the review: slug.sh and the tester\'s tests/trim.sh', shown);
  return shown;
};

/** **`m` twice from the review**: the first press arms the merge and says so, the second lands it and gives the cockpit
 *  back (`ui/review.ts confirmKey`, `ui/review-actions.ts mergeIt`) — one slip must not merge. */
const merge = async (st: Run, note: Note): Promise<boolean> => {
  await type(st, 'm');
  if (await until(st, () => has(st, 'press m again to merge'))) await type(st, 'm');
  const merged = await until(st, () => steps(st).some((s) => s.n === MERGED) && has(st, `${String(MERGED)}/${String(MERGED)} merged`));
  const last = st.heard.findLastIndex((e) => e.type === 'turn.done') < st.heard.findIndex((e) => e.type === 'tour.step' && e.n === MERGED);
  note('merge', '`m` merges; the last caption lands after the last reply and is on screen', merged && last);
  return merged;
};

const home = async (st: Run, note: Note): Promise<boolean> => {
  await type(st, KEY.esc);
  const back = await until(st, () => has(st, 'now yours') && !sidebar(st).includes('dry-run') && sidebar(st).includes(basename(st.repo)));
  note('home', 'one Esc goes home: your repo, the dry run\'s row gone', back);
  return back;
};

const spent = (st: Run, note: Note): Promise<boolean> => {
  const tokens = st.heard.reduce((n, e) => n + (e.type === 'turn.done' ? e.usage.input + e.usage.output : 0), 0);
  const cost = st.heard.reduce((n, e) => n + (e.type === 'worker.usage' ? e.costUsd : 0) + (e.type === 'review.priced' ? e.costUsd : 0), 0);
  note('spent', `nothing spent: ${String(tokens)} tokens, $${String(cost)}`, tokens === 0 && cost === 0);
  return Promise.resolve(true);
};

const untouched = (st: Run, note: Note): Promise<boolean> => {
  const clean = execFileSync('git', ['-C', st.repo, 'status', '--porcelain'], { encoding: 'utf8' }).trim() === '';
  const same = execFileSync('git', ['-C', st.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() === st.head;
  note('untouched', 'your repo is as it was: no change, no commit', clean && same);
  return Promise.resolve(true);
};

const once = async (st: Run, note: Note): Promise<boolean> => {
  const offered = tourOffered.safeParse(await st.call('tour.offer'));
  note('once', 'the card is not offered again', offered.success && !offered.data.offer);
  return true;
};

const JOURNEY: Steps<Step, Run> = [
  ['card', card],
  ['captions', captions],
  ['sandbox', sandbox],
  ['diff', diff],
  ['merge', merge],
  ['home', home],
  ['spent', spent],
  ['untouched', untouched],
  ['once', once],
];

await runJourney({
  id: 'e163',
  stand,
  steps: JOURNEY,
  kinds: STEPS,
  candidate: 'dry-run',
  title: 'the first run’s dry run',
  footer: 'gate: the first run’s dry run through the real client on a real daemon, at 120x40 and 80x24 — the welcome card, ⏎, every caption in order, the sandbox refusing for real, d, m, one Esc home; $0 spent, your repo untouched, never offered again',
});
